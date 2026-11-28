/**
 * Getting `vrc-get` onto the machine without depending on winget.
 *
 * WHY NOT WINGET: `winget install anatawa12.vrc-get` works, but it requires winget to
 * exist, may raise UAC, and gives us no control over where the binary lands. This
 * plugin wants one predictable location it can prepend to its own PATH and read back
 * later. So the binary is fetched from the same release winget fetches it from, and
 * verified against the digest GitHub publishes.
 *
 * THE DIGEST IS IN THE METADATA, which makes this simpler than expected:
 *
 *   { "name": "x86_64-pc-windows-msvc-vrc-get.exe",
 *     "size": 10750464,
 *     "digest": "sha256:99cb2e23…" }
 *
 * That value was cross-checked against the winget manifest for the same version and
 * they match, so skipping winget loses no integrity — both routes read the same
 * release.
 *
 * WHAT THIS MODULE IS NOT: it does not decide whether to install. It reports what is
 * present (all copies, with versions) and installs when told to. The judgement belongs
 * to the caller — the same split the rest of this repository uses.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  PHASE,
  binDir,
  createJob,
  downloadToFile,
  fetchLatestRelease,
  formatBytes,
  isFile,
  parseVersion,
  verifyOrDelete,
} from "./downloads.js";
import { findOnPath, prependToHostPath, removeFromHostPath, describeHostPathEntry } from "./host-path.js";

/** The upstream repository. Release assets are rust target triples, not platform names. */
export const VRC_GET_REPO = "anatawa12/vrc-get";

/** The executable name on this platform. */
export function vrcGetExeName(platform = process.platform) {
  return platform === "win32" ? "vrc-get.exe" : "vrc-get";
}

/**
 * Map `process.platform`/`process.arch` onto the rust target triple upstream uses.
 *
 * Kept as a small table rather than a computed string because the triples are not
 * derivable — `win32-x64` is `x86_64-pc-windows-msvc` while `linux-x64` is
 * `x86_64-unknown-linux-musl` (musl, not gnu). Guessing one from the other produces a
 * 404 that looks like "the release is missing".
 *
 * @returns the triple, or null when this platform has no published build.
 */
export function rustTriple(platform = process.platform, arch = process.arch) {
  const table = {
    "win32-x64": "x86_64-pc-windows-msvc",
    "win32-arm64": "aarch64-pc-windows-msvc",
    "darwin-x64": "x86_64-apple-darwin",
    "darwin-arm64": "aarch64-apple-darwin",
    "linux-x64": "x86_64-unknown-linux-musl",
    "linux-arm64": "aarch64-unknown-linux-musl",
  };
  return table[`${platform}-${arch}`] ?? null;
}

/**
 * Pick the release asset for this platform.
 *
 * Upstream ships a `.d` file next to each binary (debug/symbol info, ~4 KB). Those must
 * never be selected: they are not executable and a `.d` download would verify against
 * its own digest and still be useless.
 *
 * @returns the matching asset, or null.
 */
export function pickAsset(assets, options = {}) {
  const triple = rustTriple(options.platform ?? process.platform, options.arch ?? process.arch);
  if (triple === null) return null;
  const exe = vrcGetExeName(options.platform ?? process.platform);
  const wanted = `${triple}-${exe}`;
  return (Array.isArray(assets) ? assets : []).find((asset) => asset.name === wanted) ?? null;
}

/** Strip the `sha256:` prefix GitHub puts on `digest`, or null when absent. */
export function digestHex(asset) {
  const raw = typeof asset?.digest === "string" ? asset.digest.trim().toLowerCase() : "";
  if (raw.startsWith("sha256:")) return raw.slice("sha256:".length);
  // Some releases publish a bare hex digest; accept it, reject anything else.
  return /^[0-9a-f]{64}$/.test(raw) ? raw : null;
}

/**
 * Run `--version` on a candidate binary and return the dotted version, or null.
 *
 * A binary that exists but cannot run is a real state (wrong architecture, blocked by
 * policy, truncated). Reporting `null` here rather than throwing lets the caller say
 * "found at <path>, cannot run" instead of silently treating it as absent.
 */
export async function probeVersion(exePath, options = {}) {
  if (typeof exePath !== "string" || !isFile(exePath)) return null;
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 8000;

  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(exePath, ["--version"], { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    } catch {
      resolve(null);
      return;
    }
    let stdout = "";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* gone */
      }
      finish(null);
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 2048) stdout += chunk.toString();
    });
    child.on("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      // Shared with `lib/vcc.js`, because writing this twice produced the same bug
      // twice. A null here is not cosmetic — the caller deletes a binary it believes
      // cannot run.
      finish(parseVersion(stdout));
    });
  });
}

/**
 * Everything we know about `vrc-get` on this machine.
 *
 * Reports ALL copies found on PATH in lookup order, each with its version, and marks
 * which one belongs to this plugin. Reporting only ours would hide a system copy of a
 * different version — the same omission this repository keeps refusing to make.
 *
 * @returns `{ exe, pluginBin, ours, copies, inEffect, managedPresent }`
 */
export async function detectVrcGet(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exe = vrcGetExeName(platform);
  const own = binDir(env);
  const ownPath = path.join(own, exe);

  const entries = findOnPath({ exe: "vrc-get", env, platform, stat: options.stat });
  const copies = [];
  for (const entry of entries) {
    copies.push({ path: entry.path, dir: entry.dir, index: entry.index, version: await probeVersion(entry.path, options) });
  }

  // The managed copy may exist without being on PATH (prepend refused, or a previous
  // session ended). It still counts as "installed".
  const managedPresent = isFile(ownPath);
  const managedVersion = managedPresent ? await probeVersion(ownPath, options) : null;

  const inEffect = copies.length === 0 ? null : copies[0];
  return {
    exe,
    pluginBin: own,
    ownedPath: ownPath,
    ownedPresent: managedPresent,
    ownedVersion: managedVersion,
    copies,
    inEffect,
    onPath: describeHostPathEntry({ dir: own, env, platform }),
  };
}

/**
 * Render the detection result for a tool or the settings page.
 *
 * ONE LINE PER COPY, prefixed by where it came from, in the order PATH resolves them:
 *
 *     PATH: C:\Users\...\WinGet\Links\vrc-get.exe  v1.9.2  由外部环境管理
 *     LINK: C:\...\harness\dsh-vrchat\bin\vrc-get.exe  v1.9.3  由 dsh-vrchat 管理
 *     内置管理器 未安装
 *
 * The prefix is part of the value rather than a column beside it: it survives copy-paste,
 * it names the source, and it cannot be read as a heading over unrelated rows. `LINK:` is
 * this plugin's own `bin` directory — `attachVrcGet` links it into the process PATH, which
 * is why that word describes how it gets there rather than where it was found.
 *
 * 内置管理器 is printed in BOTH cases, because "we did not install one" and "none exists"
 * are different facts.
 */
export function renderDetection(detection) {
  const lines = [];
  const pluginBin = path.resolve(detection.pluginBin);
  const isOurs = (copy) => path.resolve(copy.dir) === pluginBin;

  // ORDER IS PRIORITY. `detection.copies` comes from `findOnPath`, which walks the process
  // PATH front to back, so the array is already in resolution order and `copies[0]` is the
  // copy that runs. The prefix records WHERE a copy came from; its position records WHEN it
  // wins — two axes, and collapsing them misreports ours (which `prependToHostPath` usually
  // puts first) as the last resort.
  const inPath = detection.copies;
  const ownInPath = inPath.find(isOurs);

  if (inPath.length === 0) {
    lines.push("PATH: 环境缺失 vrc-get");
  } else {
    for (const copy of inPath) {
      const version = copy.version === null ? "⚠ 无法运行" : `v${copy.version}`;
      const ours = isOurs(copy);
      lines.push(`${
        ours ? "LINK" : "PATH"
      }: ${copy.path}  ${version}  ${ours ? "由 dsh-vrchat 管理" : "由外部环境管理"}`);
    }
  }

  // Ours, when PATH does not reach it. Reported AFTER the group, because it is not the
  // copy that runs — position keeps meaning priority.
  if (!detection.ownedPresent) {
    lines.push("内置管理器 未安装");
  } else if (ownInPath === undefined) {
    const version = detection.ownedVersion === null ? "⚠ 存在但异常失败" : `v${detection.ownedVersion}`;
    lines.push(`LINK: ${detection.ownedPath}  ${version}  由 dsh-vrchat 管理  未在 PATH`);
  }

  const external = inPath.filter((copy) => !isOurs(copy));
  if (external.length > 1) {
    lines.push(`⚠ PATH 多重生效（首条优先）`);
  }

  // Version skew matters whenever two copies are reachable, including when ours wins: a
  // stale external copy is exactly what the agent hits once ours is gone.
  const ownVersion = ownInPath !== undefined ? ownInPath.version : detection.ownedVersion;
  const other = external[0];
  if (
    ownVersion !== null &&
    ownVersion !== undefined &&
    other !== undefined &&
    other.version !== null &&
    ownVersion !== other.version
  ) {
    lines.push(`⚠ 版本不一致：本插件 v${ownVersion}，系统里还有 v${other.version}`);
  }
  return lines.join("\n");
}

/**
 * Download the current release into the plugin's own `bin` directory.
 *
 * Runs as a pollable job: a 10.7 MB binary took 271 s on a measured mainland network
 * (≈40 KB/s), and the speed varies by an order of magnitude between attempts. Any UI
 * built on this therefore has to show progress and offer cancel, so job state is the
 * contract rather than a callback.
 *
 * The digest comes from release metadata; a file that fails it is deleted by
 * `verifyOrDelete` rather than left for the next run to trust.
 */
export function installVrcGet(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const exe = vrcGetExeName(platform);
  const target = path.join(binDir(env), exe);

  return createJob({
    id: options.id,
    label: `安装 ${exe}`,
    doneMessage: target,
    worker: async ({ report, signal }) => {
      const triple = rustTriple(platform, arch);
      if (triple === null) {
        throw new Error(`上游没有为 ${platform}-${arch} 发布构建（${VRC_GET_REPO}）`);
      }

      report({ phase: PHASE.fetching, message: "查询最新版本" });
      const release = await fetchLatestRelease(VRC_GET_REPO, {
        fetchImpl: options.fetchImpl,
        headers: options.headers,
        token: options.token,
        signal,
      });
      const asset = pickAsset(release.assets, { platform, arch });
      if (asset === null) {
        throw new Error(
          `${release.tag} 里没有 ${triple}-${exe}。` +
            `现有资产：${release.assets.map((a) => a.name).join("、") || "（空）"}`,
        );
      }

      const expected = digestHex(asset);
      if (expected === null) {
        // Refusing is the point: without a digest we cannot tell a truncated download
        // from a complete one, and this is an executable we are about to run.
        throw new Error(
          `${asset.name} 没有可用的 sha256 digest（上游元数据未提供）。` +
            "拒绝安装一个无法校验的可执行文件——请升级到提供 digest 的版本，或手动安装。",
        );
      }

      report({
        phase: PHASE.downloading,
        message: `${release.tag} · ${asset.name} · ${formatBytes(asset.size)}`,
        bytes: 0,
        total: asset.size > 0 ? asset.size : null,
      });

      const downloaded = await downloadToFile(asset.apiUrl, target, {
        signal,
        fetchImpl: options.fetchImpl,
        report,
        headers: { Accept: "application/octet-stream", ...(options.headers ?? {}) },
      });

      report({ phase: PHASE.verifying, message: "校验 sha256" });
      const verified = await verifyOrDelete(target, expected);
      if (!verified.ok) {
        throw new Error(
          `校验失败，文件已删除。期望 ${expected.slice(0, 12)}…，实际 ${verified.actual.slice(0, 12)}…` +
            `（下载 ${formatBytes(downloaded.bytes)}）`,
        );
      }

      // Only now is it worth asking whether the binary runs: an unverified file that
      // failed to exec would produce a misleading "broken build" report.
      //
      // `probeImpl` is injectable for tests. On Windows a stand-in "binary" cannot be a
      // shell script with an `.exe` name, so a pipeline test that insisted on really
      // executing one would have to ship an 85 MB copy of node.exe to be honest. The
      // real probe is exercised directly against `process.execPath` in the selftest
      // instead, which tests the thing itself rather than through a mock.
      const probe = options.probeImpl ?? probeVersion;
      const version = await probe(target, { timeoutMs: options.probeTimeoutMs });
      if (version === null) {
        await fsp.rm(target, { force: true }).catch(() => {});
        throw new Error("下载并校验通过，但无法运行（架构不符或被策略拦截）。文件已删除。");
      }

      const attached = prependToHostPath({ dir: binDir(env), exe, env, platform });
      report({ phase: PHASE.done, message: `v${version} → ${target}`, percent: 100 });
      return { path: target, version, tag: release.tag, hostPath: attached };
    },
  });
}

/**
 * Attach an already-installed copy to the host PATH.
 *
 * Separate from installation because the two can diverge: a binary may be present from
 * an earlier session while PATH was reset, and re-downloading to fix that would be
 * wasteful.
 */
export function attachVrcGet(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  return prependToHostPath({ dir: binDir(env), exe: vrcGetExeName(platform), env, platform });
}

/** Detach the plugin's bin directory from the host PATH. Does not delete the binary. */
export function detachVrcGet(options = {}) {
  const env = options.env ?? process.env;
  return removeFromHostPath({ dir: binDir(env), env, platform: options.platform ?? process.platform });
}

/**
 * Remove the managed binary and detach it.
 *
 * Both halves matter: deleting the file while its directory remains at the front of
 * PATH is the worst of both states — a phantom entry that makes every later lookup
 * slower and every "not found" harder to explain.
 */
export async function uninstallVrcGet(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const target = path.join(binDir(env), vrcGetExeName(platform));
  const detached = detachVrcGet({ env, platform });

  let removed = false;
  if (fs.existsSync(target)) {
    try {
      await fsp.rm(target, { force: true });
      removed = true;
    } catch {
      removed = false;
    }
  }
  return { detached, removed, path: target };
}
