/**
 * Install a Unity-side MCP bridge into a Unity project — plan, apply, doctor,
 * uninstall, with receipts.
 *
 * WHAT THIS OWNS, AND WHAT IT DELIBERATELY DOES NOT:
 *
 *   owns        the five pre-flight questions that decide whether the write is
 *               safe at all, the smallest possible edit of `Packages/manifest.json`,
 *               and a receipt that makes the change reversible.
 *   delegates   everything that already has a working command. A VPM package is
 *               resolved by `vrc-get`, not by a resolver written here; a UPM package
 *               is resolved by Unity itself. Re-implementing either would be a second
 *               source of truth for version resolution, and the second one is always
 *               the wrong one.
 *
 * SO NOTHING HERE IS "THE UNIVERSAL INSTALLER". The set of sources is a closed,
 * curated list (`SOURCES`). An agent picks a source and a package inside it; it never
 * supplies a URL. A tool that accepts an arbitrary URL is a downloader for arbitrary
 * editor code, and every package imported into a Unity project runs its
 * `[InitializeOnLoad]` code the moment it is imported.
 *
 * VPM IS NOT A SECOND PACKAGE FORMAT. A VPM package is a UPM package plus an index
 * entry whose `url` points at a zip of that package. So every road here writes the
 * SAME file — `Packages/manifest.json` — and the difference is only who resolves it:
 *
 *     local path / git url / zip url   Unity resolves on next open
 *     VPM registry                    `vrc-get` resolves, and the registry must
 *                                     already be registered on this machine
 *
 * WHY THE PRE-FLIGHT IS OURS AND NOT THE AGENT'S: an agent's ability to observe
 * starts after the install, because until the package is in the project it has no
 * Unity tools to observe WITH. The judgement before the write has to come from code.
 *
 * WHAT A RECEIPT IS FOR: not reproducibility — versions are allowed to track
 * upstream — but reversibility and diagnosis. Following "latest" without recording
 * what "latest" turned out to be leaves an install that cannot be explained later.
 *
 * Pure: no Unity, no network, no writes in `plan`. `apply` runs one external command
 * (VPM only) and writes files.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";

/**
 * The curated source list. Addresses only — no package ids, no versions.
 *
 * Pinning versions here would create a table that goes stale on its own: the day
 * upstream publishes a release this repo has not heard of, the preset's own list
 * becomes the reason an install "fails". Two of the three bridges in this space go
 * months between releases and the third ships patch-level tags, so tracking latest
 * is the low-risk direction, and the receipt below is what keeps it accountable.
 */
export const SOURCES = {
  tunasync: {
    url: "https://tunasync-studio.github.io/UnityMCP-VCC/vpm/index.json",
    kind: "vpm",
    label: "TunaSync Unity MCP",
    license: "MIT",
    // Deliberately recorded: this bridge fails loudly on an unsupported toolchain
    // rather than misbehaving, so the version check must happen here, before Unity
    // ever opens the project.
    unity: /^2022\.3\./,
    unityNote: "仅 2022.3（VRChat 钉死的版本）；Unity 6 明确不支持",
    needsRuntime: "另需 Node server：npx -y tunasync-unity-mcp",
    // Port = 47700 + fnv1a32(projectPath) % 64, and a discovery registry lives at
    // %LOCALAPPDATA%\UnityMCP\registry. Reported as a conflict class below.
    portBase: 47700,
    portSpan: 64,
    // Its assembly is `TunaSync.UnityMCP.Editor.asmdef`. Deliberately anchored on
    // `TunaSync.` and not on `UnityMCP.Editor`: the older swax fork of the same
    // lineage ships a bare `UnityMCP.Editor.asmdef`, and both living in one project
    // is the exact collision this tool exists to report — matching loosely would
    // instead mistake the fork for a TunaSync install and refuse the install for
    // the wrong reason.
    asmdefHint: /TunaSync\.UnityMCP/i,
    packageIds: ["com.tunasync.unity-mcp"],
  },
  dpwgc: {
    url: "https://github.com/dpwgc/vrchat-project-mcp",
    kind: "git",
    label: "VRChat Project MCP",
    license: "MIT",
    unity: /^(2022\.3|6000)\./,
    unityNote: "2022.3 与 Unity 6 均可（纯 C#，零第三方依赖）",
    needsRuntime: null,
    portBase: 8765,
    portSpan: 1,
    asmdefHint: /vrchat[-.]?project[-.]?mcp/i,
    packageIds: ["com.vrchat-project.mcp"],
  },
};

/**
 * Bridges this tool REFUSES to install, with the reason stated in the refusal.
 *
 * `swax/UnityMCP-VRC` is the upstream several other projects vendor or use. Its
 * licence is CC BY-NC 4.0, which does not permit the commercial redistribution a
 * packaged preset chain implies. Excluding it here is cheaper and more honest than
 * a licence note nobody reads.
 */
export const EXCLUDED = [
  {
    id: "swax",
    label: "swax/UnityMCP-VRC",
    reason: "许可是 CC BY-NC 4.0（非商业）。禁止进入本插件的安装选项与商业分发链。",
  },
];

/** Receipt file, kept OUTSIDE `Assets/` so Unity never imports it as project content. */
const RECEIPT_REL = ".dsh-vrchat/mcp-installed.json";

const UNITY_VERSION_LINE = /^m_EditorVersion:\s*(\S+)\s*$/m;

export class McpInstallError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail ?? {};
  }
}

/** Read a small UTF-8 file, returning null when absent or unreadable. */
function readText(absPath) {
  try {
    return fs.readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

/** Parse JSON, returning null instead of throwing (a corrupt manifest is a finding). */
function readJson(absPath) {
  const text = readText(absPath);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Read `ProjectSettings/ProjectVersion.txt`.
 *
 * Two separate facts come out of it: the editor version, and a line break. Unity
 * writes CRLF on Windows, and this file is the one thing every other check depends
 * on, so a regex written for `\n` would silently fail on half the machines.
 *
 * @returns `{ version, crlf }` or `null` when the file is missing/blank.
 */
export function readUnityVersion(projectPath) {
  const text = readText(path.join(projectPath, "ProjectSettings", "ProjectVersion.txt"));
  if (text === null) return null;
  const match = UNITY_VERSION_LINE.exec(text);
  if (match === null) return null;
  return { version: match[1], crlf: /\r\n/.test(text) };
}

/**
 * Which bridges are ALREADY present in this project, found by fingerprint rather
 * than by asking the project to declare itself.
 *
 * WHY FINGERPRINT: `Packages/manifest.json` only knows about packages installed
 * through the package manager. A bridge copied into `Assets/` has no manifest entry
 * and still collides — two copies of the same Editor assembly do not compile
 * together. The asmdef sweep is the only thing that sees that case, so it is not
 * optional.
 *
 * WHY THE LOCATION MATTERS, NOT JUST THE MATCH: an asmdef under
 * `Packages/<package>/` belongs to a package the package manager owns — removable
 * by name, with a recorded version. The same file under `Assets/` is a bare copy:
 * no version, no lock, and the only way out is deleting a directory. A real run on
 * this machine showed the first version of this function calling a properly
 * installed VPM package "在 Assets/ 里，无版本、无 lock，卸载靠删目录" — advice that
 * would have had the user hand-delete a managed package. `road` is derived from
 * where the file actually sits, not from the fact that it matched.
 *
 * @returns `{ bySource: {id: {roads: []}}, asmdefs: [{source, path, road, package}] }`.
 */
export function detectExisting(projectPath) {
  const manifest = readJson(path.join(projectPath, "Packages", "manifest.json")) ?? {};
  const deps = manifest.dependencies ?? {};
  const bySource = {};
  for (const [id, source] of Object.entries(SOURCES)) {
    const roads = [];
    for (const packageId of source.packageIds) {
      if (Object.hasOwn(deps, packageId)) roads.push({ road: "manifest", packageId, spec: deps[packageId] });
    }
    if (roads.length > 0) bySource[id] = { roads };
  }

  const asmdefs = [];
  const stack = [path.join(projectPath, "Assets"), path.join(projectPath, "Packages")];
  while (stack.length > 0 && asmdefs.length < 40) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        // Skip the two directories Unity regenerates: scanning `Library` costs
        // seconds and can never contain a live package.
        if (entry.name !== "Library" && entry.name !== "Temp") stack.push(full);
        continue;
      }
      if (!entry.name.toLowerCase().endsWith(".asmdef")) continue;
      const rel = path.relative(projectPath, full);
      // POSIX separators so the road test does not depend on the host platform.
      const portable = rel.split(path.sep).join("/");
      const inPackages = portable.startsWith("Packages/");
      const packageName = inPackages ? portable.split("/")[1] ?? null : null;
      for (const [id, source] of Object.entries(SOURCES)) {
        if (source.asmdefHint.test(entry.name)) {
          asmdefs.push({
            source: id,
            path: rel,
            // `packages` = managed by the package manager; `assets` = bare copy.
            road: inPackages ? "packages" : "assets",
            package: packageName,
          });
        }
      }
    }
  }
  return { bySource, asmdefs };
}

/** Locate `vrc-get` on PATH without invoking it twice. */
export function findVrcGet() {
  const names = process.platform === "win32" ? ["vrc-get.exe", "vrc-get"] : ["vrc-get"];
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (dir.length === 0) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
        // Not here; keep looking.
      }
    }
  }
  return null;
}

/** The receipt path for a project. */
export function receiptPath(projectPath) {
  return path.join(projectPath, RECEIPT_REL);
}

/** Read a project's receipt, or `null`. */
export function readReceipt(projectPath) {
  return readJson(receiptPath(projectPath));
}

/**
 * Where TunaSync's editor plugin publishes its discovery registry.
 *
 * WHY READ THE REGISTRY INSTEAD OF COMPUTING THE PORT: that bridge picks its port as
 * `47700 + fnv1a32(projectPath) % 64`. Re-implementing the hash would put a second
 * implementation of someone else's format in this codebase, and the failure mode is
 * the worst kind — a confidently wrong number that looks like a measurement. The
 * registry is the plugin's own statement of which projects are live on which ports,
 * so it is evidence rather than a guess. Absent registry = no evidence, and that is
 * reported as "no evidence", never as "no conflict".
 *
 * @returns `{ dir, entries, error }` where `entries` is `[{ projectPath, port, raw }]`.
 */
export function readDiscoveryRegistry(options = {}) {
  const base =
    options.localAppData ??
    process.env.LOCALAPPDATA ??
    (process.env.HOME === undefined ? null : path.join(process.env.HOME, ".local", "share"));
  if (base === null) return { dir: null, entries: [], error: "找不到本机的应用数据目录" };

  const dir = path.join(base, "UnityMCP", "registry");
  let names;
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
  } catch {
    return { dir, entries: [], error: null };
  }

  const entries = [];
  for (const name of names) {
    const raw = readJson(path.join(dir, name));
    if (raw === null || typeof raw !== "object") continue;
    // Field names differ across bridge versions, so accept the shapes that carry
    // the two facts we need and skip anything else rather than inventing a mapping.
    const projectPath = raw.projectPath ?? raw.project ?? raw.path ?? null;
    const port = Number.isFinite(raw.port) ? raw.port : Number.isFinite(raw.listenerPort) ? raw.listenerPort : null;
    if (projectPath === null && port === null) continue;
    entries.push({ file: name, projectPath: typeof projectPath === "string" ? projectPath : null, port });
  }
  return { dir, entries, error: null };
}

/**
 * Do two sources' declared port ranges overlap?
 *
 * The ranges are facts the bridges publish about themselves; the exact port inside a
 * range is not, so this answers the coarse question only ("these two could collide")
 * and never claims a specific number.
 */
export function portRangesOverlap() {
  const pairs = [];
  const ids = Object.keys(SOURCES);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = SOURCES[ids[i]];
      const b = SOURCES[ids[j]];
      if (!Number.isFinite(a.portBase) || !Number.isFinite(b.portBase)) continue;
      const aEnd = a.portBase + (a.portSpan ?? 1) - 1;
      const bEnd = b.portBase + (b.portSpan ?? 1) - 1;
      if (a.portBase <= bEnd && b.portBase <= aEnd) {
        pairs.push({ a: ids[i], b: ids[j], aRange: [a.portBase, aEnd], bRange: [b.portBase, bEnd] });
      }
    }
  }
  return pairs;
}

/**
 * Fingerprint one file, or `null` when it does not exist.
 *
 * WHY A HASH AND NOT A TIMESTAMP: a receipt that says "we changed
 * `Packages/vpm-manifest.json`" cannot answer the only question that matters at
 * uninstall time — *is this still what we wrote?* Anyone can upgrade a package
 * afterwards, and `vrc-get` will happily rewrite that file. A content hash is the
 * difference between "ours to undo" and "someone else's, leave it alone".
 *
 * Directories are hashed as `dir:<entry count>`: a copied-in package is a tree,
 * and hashing every file inside it would cost more than it buys.
 */
function fingerprint(projectRoot, rel) {
  const abs = path.join(projectRoot, rel);
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return null;
  }
  if (stat.isDirectory()) {
    try {
      return `dir:${fs.readdirSync(abs).length}`;
    } catch {
      return "dir:unreadable";
    }
  }
  try {
    return `sha256:${createHash("sha256").update(fs.readFileSync(abs)).digest("hex")}`;
  } catch {
    return "unreadable";
  }
}

/** Fingerprint every file in `changedFiles`, keyed by the same relative path. */
function fingerprintAll(projectRoot, changedFiles) {
  const out = {};
  for (const rel of changedFiles) out[rel] = fingerprint(projectRoot, rel);
  return out;
}

/**
 * Plan an install. Every refusal happens HERE, so `apply` cannot fail on a
 * condition `plan` passed.
 *
 * The five checks mirror the order a human would ask them in, and each one is
 * cheap: version file, expected Unity minor, already-present fingerprint, name/port
 * collision, writability + git.
 *
 * @param options - `{ source, packageId, projectPath, version }`.
 * @returns the plan object consumed by `apply` and rendered to the agent.
 */
export function planInstall(options = {}) {
  const { source: sourceId, packageId, projectPath, version } = options;

  if (!Object.hasOwn(SOURCES, sourceId)) {
    const excluded = EXCLUDED.find((item) => item.id === sourceId);
    throw new McpInstallError(
      excluded === undefined ? "bad-source" : "source-excluded",
      excluded === undefined
        ? `source 只能取已收录的键：${Object.keys(SOURCES).join(", ")}。收到 ${JSON.stringify(sourceId)}。本工具不接受任意 URL。`
        : `${excluded.label} 不在可安装列表：${excluded.reason}`,
      excluded === undefined ? { sources: Object.keys(SOURCES) } : { excluded: excluded.id },
    );
  }
  const source = SOURCES[sourceId];

  if (typeof packageId !== "string" || packageId.trim().length === 0) {
    throw new McpInstallError("bad-package", "必须给出要安装的包名，例如 com.tunasync.unity-mcp", {
      accepted: source.packageIds,
    });
  }
  const wanted = packageId.trim();
  if (!source.packageIds.includes(wanted)) {
    throw new McpInstallError(
      "unknown-package",
      `${source.label} 只收录了 ${source.packageIds.join(", ")}，收到 ${JSON.stringify(wanted)}。` +
        "包名拼错时让它装进去，比提前拒绝更难收拾。",
      { accepted: source.packageIds },
    );
  }

  if (typeof projectPath !== "string" || projectPath.trim().length === 0) {
    throw new McpInstallError("bad-project", "必须给出 Unity 工程的目录");
  }
  const project = path.resolve(projectPath);

  // ── 1. Is this a Unity project at all?
  if (!fs.existsSync(project) || !fs.statSync(project).isDirectory()) {
    throw new McpInstallError("not-a-directory", `不是目录：${project}`);
  }
  const unity = readUnityVersion(project);
  if (unity === null) {
    throw new McpInstallError(
      "not-a-unity-project",
      `没有 ProjectSettings/ProjectVersion.txt：${project}。` +
        "这不是 Unity 工程，或工程从未被 Unity 打开过。装包要求工程已初始化。",
      { project },
    );
  }

  // ── 2. Is the editor version inside this bridge's supported range?
  if (!source.unity.test(unity.version)) {
    throw new McpInstallError(
      "unsupported-unity",
      `${source.label} 不支持 Unity ${unity.version}。${source.unityNote}。`,
      { unityVersion: unity.version, expected: String(source.unity) },
    );
  }

  // ── 3. Is a same-family bridge already here? Never overwrite one.
  const detected = detectExisting(project);
  const present = detected.bySource[sourceId]?.roads ?? [];
  const strayAsmdefs = detected.asmdefs.filter((row) => row.source === sourceId);
  if (present.length > 0 || strayAsmdefs.length > 0) {
    throw new McpInstallError(
      "already-present",
      `${source.label} 已在该工程中：` +
        [
          ...present.map((row) => `${row.packageId} = ${JSON.stringify(row.spec)}（${row.road}）`),
          ...strayAsmdefs.map((row) => `${row.path}（${row.road}）`),
        ].join("；") +
        "。本工具不覆盖已有安装——升级用 vrc-get upgrade，卸载用 action: uninstall。",
      { present, strayAsmdefs },
    );
  }

  // ── 4. Would it collide with a DIFFERENT bridge's assembly or port?
  const collisions = [];
  for (const [id, other] of Object.entries(SOURCES)) {
    if (id === sourceId) continue;
    const otherPresent = detected.bySource[id]?.roads ?? [];
    const otherAsmdefs = detected.asmdefs.filter((row) => row.source === id);
    if (otherPresent.length > 0 || otherAsmdefs.length > 0) {
      collisions.push({ id, label: other.label, roads: otherPresent.length + otherAsmdefs.length });
    }
  }

  // ── 5. Can we write, and is this tracked by git?
  const manifestRel = "Packages/manifest.json";
  const manifestAbs = path.join(project, manifestRel);
  const manifestText = readText(manifestAbs);
  if (manifestText === null) {
    throw new McpInstallError(
      "no-manifest",
      `缺少 ${manifestRel}：${manifestAbs}。Unity 工程没有包清单时无法按包安装。`,
      { project },
    );
  }
  const manifest = readJson(manifestAbs);
  if (manifest === null || typeof manifest.dependencies !== "object" || manifest.dependencies === null) {
    throw new McpInstallError(
      "corrupt-manifest",
      `${manifestRel} 不是合法 JSON，或没有 dependencies 对象。本工具不会尝试修复它——手改过的清单需要人先看一眼。`,
      { project },
    );
  }
  const isGit = fs.existsSync(path.join(project, ".git"));
  const registryNeeded = source.kind === "vpm";

  // The line ending is read from the file we are about to REWRITE, not from
  // `ProjectVersion.txt`. They are written by the same editor and normally agree,
  // but the one that matters is the one whose diff a reviewer will read: rendering
  // a CRLF manifest with `\n` rewrites every line of the file.
  const manifestCrlf = /\r\n/.test(manifestText);

  return {
    source: sourceId,
    label: source.label,
    packageId: wanted,
    version: typeof version === "string" && version.trim().length > 0 ? version.trim() : null,
    project,
    unityVersion: unity.version,
    crlf: manifestCrlf,
    manifestRel,
    manifestAbs,
    manifestBefore: manifestText,
    dependencies: { ...manifest.dependencies },
    isGit,
    collisions,
    registryNeeded,
    registryUrl: source.url,
    needsRuntime: source.needsRuntime,
    license: source.license,
    receiptRel: RECEIPT_REL,
    // The single line this tool will add. `dependencies` is the only object it
    // touches; every other key (scopedRegistries, testables, enableLockFile…) stays
    // byte-identical because the file is re-rendered from the parsed original.
    addedSpec:
      source.kind === "vpm"
        ? { spec: `"${String(version ?? "latest")}"`, note: "版本交给 vrc-get 解析" }
        : { spec: source.url, note: "git URL，Unity 下次打开工程时解析" },
  };
}

/**
 * Render a plan for the agent. Written as a list of decisions already made, not as
 * prose, because the agent's job here is to relay it, not to re-derive it.
 */
export function renderPlan(plan) {
  const lines = [
    `[plan] ${plan.label} → ${plan.project}`,
    `  包        ${plan.packageId}`,
    `  工程 Unity ${plan.unityVersion}${plan.crlf ? "（CRLF 清单）" : ""}`,
    `  许可      ${plan.license}`,
    `  写入点    ${plan.manifestRel}（+1 个依赖键，其余字节不变）`,
    `  新增      ${JSON.stringify(plan.dependencies[plan.packageId] ?? plan.addedSpec.spec)}`,
  ];
  if (plan.registryNeeded) {
    lines.push(`  委托      vrc-get install ${plan.packageId}${plan.version === null ? "" : ` ${plan.version}`} -p "${plan.project}"`);
    lines.push(`  注册表    ${plan.registryUrl}`);
    lines.push("            ↑ 跨项目副作用：这一条写进本机的 VPM 仓库列表，不是这个工程");
  } else {
    lines.push(`  解析      由 Unity 在下次打开工程时完成（本工具不调用任何命令）`);
  }
  if (plan.collisions.length > 0) {
    lines.push(
      "  同名冲突  " +
        plan.collisions.map((row) => `${row.label}（${row.roads} 处）`).join("、") +
        " —— 两套 Editor 程序集可能无法同时编译，建议先移除其中一个",
    );
  }
  lines.push(plan.isGit ? "  回退点    是 git 仓库，提交后可用 git checkout 回退" : "  回退点    非 git 仓库，只能靠 receipt 手动卸载");
  if (plan.needsRuntime !== null) lines.push(`  外置依赖  ${plan.needsRuntime}（不在本工具范围）`);
  lines.push(
    "  警告      该包是 Editor 代码，导入瞬间就会执行；只在愿意被修改的工程上安装",
  );
  return lines.join("\n");
}

/**
 * Run one `vrc-get` subcommand without ever handing it a TTY, and without blocking
 * the host.
 *
 * **Why this is `async` and not `spawnSync`.** `vrc-get install` reaches the network
 * and resolves a repository index; on a cold cache that is seconds, and it used to
 * hold the ENTIRE host event loop for that whole duration. In DSH the tool runner
 * is one process shared by every session, so a blocking child does not merely make
 * this call slow — it stalls every other session's tool dispatch too. Measured
 * rather than assumed: `tools/async-blocking-check.cjs` shows a synchronous child
 * allows 0 event-loop ticks during its run and an awaited one allows ~20.
 *
 * **Why the signal matters.** `@deepseek-ai/dsh-tool-call-timeout-policy` is
 * cooperative: it swaps `exec.signal` for one with a deadline and expects the tool
 * to listen. With `spawnSync` no timer could ever fire, so a `timeoutMs` on this
 * tool would have been a lie. Awaiting a real child makes cancellation (and a
 * deadline, if one is ever declared) actually reach the process.
 *
 * **Why `--yes` is still required.** `vrc-get remove` ends with an interactive
 * `Do you want to apply those changes? [y/n]` prompt; with a piped stdin and no
 * `--yes` it does not fail, it loops forever. A real run of `uninstall` against
 * this machine's `vrc-get` 1.9.2 produced 200 KB of that question and never exited.
 * The confirmation this tool owes the user was already collected by `plan`/`dryRun`,
 * so re-asking inside a non-interactive child is not a safety feature, it is a hang.
 *
 * `stdio` stdin is pinned to "ignore" for the same reason in the other direction:
 * inherited, the child would take the terminal's stdin and block on a human who is
 * not there.
 *
 * @param args - argv for `vrc-get`.
 * @param signal - optional cancellation from the tool runner.
 * @returns `{ status, stdout, stderr, cancelled }`.
 */
function runVrcGet(args, signal) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let stdout = "";
    let stderr = "";
    let child;
    try {
      child = spawn("vrc-get", args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (error) {
      finish({ status: null, stdout: "", stderr: String(error?.message ?? error), cancelled: false });
      return;
    }

    child.stdout?.on("data", (chunk) => {
      // Cap the transcript: a chatty child must not accumulate megabytes in memory
      // just so we can report the last few lines.
      if (stdout.length < 65536) stdout += chunk.toString();
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 65536) stderr += chunk.toString();
    });

    let cancelled = false;
    const onAbort = () => {
      cancelled = true;
      try {
        child.kill();
      } catch {
        /* already gone */
      }
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });

    const cleanup = () => signal?.removeEventListener?.("abort", onAbort);

    child.on("error", (error) => {
      cleanup();
      finish({ status: null, stdout, stderr: `${stderr}${String(error?.message ?? error)}`, cancelled });
    });
    child.on("close", (status) => {
      cleanup();
      finish({ status, stdout, stderr, cancelled });
    });
  });
}

/**
 * Turn an uninstall request into a plan, so `uninstall` gets the same
 * plan-then-apply shape as `install` — including a dry run that changes nothing.
 */
export function planUninstall(options = {}) {
  const { projectPath, packageId } = options;
  if (typeof projectPath !== "string" || projectPath.trim().length === 0) {
    throw new McpInstallError("bad-project", "必须给出 Unity 工程的目录");
  }
  if (typeof packageId !== "string" || packageId.trim().length === 0) {
    throw new McpInstallError("bad-package", "必须给出要卸载的包名");
  }
  const project = path.resolve(projectPath);
  const receipt = readReceipt(project);
  const entries = Array.isArray(receipt?.installs) ? receipt.installs : [];
  const wanted = packageId.trim();
  const found = entries.filter((row) => row.packageId === wanted);
  if (found.length === 0) {
    throw new McpInstallError(
      "not-installed-by-us",
      `receipt 里没有 ${JSON.stringify(wanted)} 的安装记录：${receiptPath(project)}。` +
        "本工具只卸载自己装的包——用户自己装的那个不能由它替你判断。" +
        (entries.length === 0
          ? ""
          : `该工程现有记录：${entries.map((row) => row.packageId).join(", ")}。`),
      { receipt: receiptPath(project), recorded: entries.map((row) => row.packageId) },
    );
  }

  // Has anything changed since we wrote it?
  //
  // A receipt older than the fingerprint field cannot answer this at all, so it is
  // reported as `unknown` rather than silently accepted — and `applyUninstall`
  // treats `drifted` (but not `unknown`) as a refusal, because "someone upgraded it
  // after us" is a real stop and "we never recorded that" is not.
  const drift = [];
  for (const entry of found) {
    const after = entry.fingerprintAfter ?? null;
    if (after === null || typeof after !== "object") {
      drift.push({ file: null, state: "unknown", expected: null, actual: null });
      continue;
    }
    for (const [rel, expected] of Object.entries(after)) {
      const actual = fingerprint(project, rel);
      if (actual !== expected) drift.push({ file: rel, state: "drifted", expected, actual });
    }
  }

  return {
    project,
    packageId: wanted,
    entries: found,
    drift,
    registryNeeded: found.some((row) => row.registryUrl !== null && row.registryUrl !== undefined),
    changedFiles: found.some((row) => row.registryUrl !== null && row.registryUrl !== undefined)
      ? ["Packages/manifest.json", "Packages/vpm-manifest.json"]
      : ["Packages/manifest.json"],
  };
}

/** Render an uninstall plan. */
export function renderUninstallPlan(plan) {
  const lines = [`[plan] 卸载 ${plan.packageId} ← ${plan.project}`];
  for (const row of plan.entries) {
    lines.push(`  记录      ${row.source} 于 ${row.installedAt}（请求版本 ${row.requestedVersion ?? "latest"}）`);
  }
  lines.push(`  将改动    ${plan.changedFiles.join("、")}`);
  if (plan.drift.length > 0) {
    lines.push("  ⚠ 之后有变动：");
    for (const item of plan.drift) {
      lines.push(
        item.file === null
          ? "    （这份记录没有留下指纹，无法判断是否被改过）"
          : `    ${item.file}：安装时 ${String(item.expected).slice(0, 12)}… 现在 ${String(item.actual).slice(0, 12)}…`,
      );
    }
    lines.push("    拒绝执行：那不是「撤销我们做过的」，那是「撤销别人做过的」。");
  }
  lines.push(
    plan.registryNeeded
      ? "  委托      vrc-get remove（仓库注册保留：它可能是别的工程也在用的）"
      : "  本地删除  manifest.json 里的这一个依赖键",
  );
  return lines.join("\n");
}

/**
 * Carry out a plan.
 *
 * For VPM the registry is registered first and then `vrc-get install` runs, because
 * `vrc-get` can only install what a registered repository offers. For every other
 * kind the manifest is edited here and Unity resolves it later — no subprocess, so
 * this path cannot half-run.
 *
 * @returns `{ changedFiles, receipt, stdout }`.
 */
export async function applyInstall(plan, options = {}) {
  const { dryRun = false, signal } = options;
  const changedFiles = [];

  let registryAdded = null;
  let vrcGetOutput = "";

  if (plan.registryNeeded) {
    if (dryRun) {
      registryAdded = "（dry-run）未注册仓库";
      vrcGetOutput = "（dry-run）未执行 vrc-get";
    } else {
      const vrcGet = findVrcGet();
      if (vrcGet === null) {
        throw new McpInstallError(
          "vrc-get-missing",
          "PATH 里没有 vrc-get。VPM 包的解析由它完成，本工具不自己实现。" +
            "先装 vrc-get（https://github.com/vrc-get/vrc-get/releases），再重跑；" +
            "只想绕过依赖它的步骤，改用 dpwgc 源（直接写 manifest，由 Unity 解析）。",
          { source: plan.source },
        );
      }
      // `vrc-get repo add` is NOT idempotent: a second add of the same URL exits 1
      // with `error adding repository: already repository added`. Verified on this
      // machine. Treating that as a failure would block the second project in
      // exactly the state we are trying to reach, so "already there" is success —
      // with `registryAdded` left null so the receipt records that this call did
      // not touch the global list.
      const repo = await runVrcGet(["repo", "add", plan.registryUrl, plan.label], signal);
      const repoMessage = `${(repo.stdout ?? "").trim()}\n${(repo.stderr ?? "").trim()}`.trim();
      if (repo.status !== 0) {
        if (/already\s+repository\s+added/i.test(repoMessage)) {
          registryAdded = null;
        } else {
          throw new McpInstallError(
            "repo-add-failed",
            `vrc-get repo add 失败（exit=${repo.status}）：${repoMessage}`,
            { url: plan.registryUrl },
          );
        }
      } else {
        registryAdded = plan.registryUrl;
      }

      // `-y` is not decoration: see `runVrcGet`. `install` prints the same
      // confirmation prompt when it would add a dependency, and without `--yes`
      // it spins on stdin instead of exiting.
      const args = ["install", plan.packageId];
      if (plan.version !== null) args.push(plan.version);
      args.push("-p", plan.project, "-y");
      const install = await runVrcGet(args, signal);
      vrcGetOutput = `${(install.stdout ?? "").trim()}\n${(install.stderr ?? "").trim()}`.trim();
      if (install.cancelled) {
        throw new McpInstallError(
          "cancelled",
          "vrc-get install 被取消。工程状态可能已变（vrc-get 会先写再回报），先跑一次 doctor 再决定。",
          { packageId: plan.packageId },
        );
      }
      if (install.status !== 0) {
        throw new McpInstallError(
          "vrc-get-install-failed",
          `vrc-get install 失败（exit=${install.status}）。工程清单未改动。\n${vrcGetOutput}`,
          { packageId: plan.packageId, version: plan.version },
        );
      }

      // What the VPM path actually changed. `vrc-get install` writes
      // `Packages/vpm-manifest.json` and the package folder while leaving
      // `Packages/manifest.json` untouched — a real run confirmed both. Recording
      // "无" here made the receipt claim the install changed nothing, which is
      // exactly the receipt that cannot be used to undo anything later.
      changedFiles.push("Packages/vpm-manifest.json", `Packages/${plan.packageId}`);
      // It only touches manifest.json when the dependency had to be added there;
      // checking rather than assuming keeps the list honest on a second install
      // into the same project.
      if (readText(plan.manifestAbs) !== plan.manifestBefore) changedFiles.push(plan.manifestRel);
    }
  } else {
    // Unity-side only: edit the manifest. Re-render from the parsed original so
    // key order and unrelated entries survive verbatim, and keep the file's own
    // line ending so the diff is one line.
    const next = JSON.parse(plan.manifestBefore);
    next.dependencies = {
      ...(next.dependencies ?? {}),
      [plan.packageId]: plan.addedSpec.spec,
    };
    const eol = plan.crlf ? "\r\n" : "\n";
    const rendered = JSON.stringify(next, null, 2).replace(/\n/g, eol) + eol;
    if (!dryRun) fs.writeFileSync(plan.manifestAbs, rendered, "utf8");
    changedFiles.push(plan.manifestRel);
  }

  // The receipt is written LAST, and only after the write succeeded. A receipt
  // that exists for a failed install is worse than no receipt at all.
  //
  // `fingerprintAfter` is what makes `uninstall` answerable. Without it the receipt
  // only records WHICH files were touched, so an uninstall cannot tell "still what
  // we wrote" from "upgraded by someone else since" — and the safe answer to that
  // ambiguity is to refuse, which is exactly what `planUninstall` now does.
  const receipt = {
    source: plan.source,
    label: plan.label,
    packageId: plan.packageId,
    // `null` means "not resolved here" — for VPM the real version is whatever
    // vrc-get wrote, and `doctor` reads it back from the lock instead of trusting
    // this field. Recording the requested version is still useful for uninstall.
    requestedVersion: plan.version,
    project: plan.project,
    unityVersion: plan.unityVersion,
    installedAt: new Date().toISOString(),
    registryUrl: plan.registryNeeded ? plan.registryUrl : null,
    registryAdded,
    changedFiles,
    // `manifestBefore` was read in `plan`, so the "before" side is exact even for
    // the VPM path where vrc-get did the writing.
    fingerprintBefore: {
      [plan.manifestRel]: `sha256:${createHash("sha256").update(plan.manifestBefore, "utf8").digest("hex")}`,
    },
    fingerprintAfter: fingerprintAll(plan.project, changedFiles),
    needsRuntime: plan.needsRuntime,
  };
  if (!dryRun) {
    const abs = receiptPath(plan.project);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    // Merge with any earlier receipt so two bridges in one project both survive.
    // `version` here is the CONTAINER's schema version, not an installed package
    // version — the per-entry `requestedVersion` is the package one, and
    // `doctor` reads the resolved version from the lock instead of trusting it.
    const previous = readJson(abs);
    const entries = [...(Array.isArray(previous?.installs) ? previous.installs : []), receipt];
    fs.writeFileSync(abs, JSON.stringify({ version: 1, installs: entries }, null, 2) + "\n", "utf8");
  }

  return { changedFiles, receipt, registryAdded, vrcGetOutput, dryRun };
}

/**
 * Remove an install this tool recorded.
 *
 * Refuses when the file no longer matches what the receipt says it wrote, because
 * "the receipt says we added this" and "someone has since upgraded it" are different
 * situations and only the first one is ours to undo. The comparison is on CONTENT
 * HASHES recorded at install time — a `changedFiles` list alone cannot tell those
 * two apart, which is why the fingerprint exists.
 */
export async function applyUninstall(options = {}) {
  const { projectPath, packageId, dryRun = false, signal } = options;
  const project = path.resolve(projectPath ?? "");

  // Re-use the planner so `apply` cannot run on a condition `plan` rejected.
  const plan = planUninstall({ projectPath: project, packageId });
  const drifted = plan.drift.filter((item) => item.state === "drifted");
  if (drifted.length > 0) {
    throw new McpInstallError(
      "drifted-since-install",
      `拒绝卸载：以下文件在安装之后被改过，撤掉它们等于撤销别人的改动 —— ${drifted
        .map((item) => item.file)
        .join("、")}。确认要连那些改动一起撤，就手动处理；本工具不替你做这个判断。`,
      { drift: drifted },
    );
  }
  const found = plan.entries;

  const changedFiles = [];
  for (const entry of found) {
    if (entry.registryUrl !== null && entry.registryUrl !== undefined) {
      const vrcGet = findVrcGet();
      if (vrcGet === null) {
        if (dryRun) continue;
        throw new McpInstallError(
          "vrc-get-missing",
          "PATH 里没有 vrc-get，无法按 VPM 规则移除。装回 vrc-get 再试。",
          {},
        );
      }
      if (!dryRun) {
        // `-y` is required, not cosmetic: without it this exact call looped on
        // `Do you want to apply those changes? [y/n]` for 200 KB and never exited.
        const result = await runVrcGet(["remove", entry.packageId, "-p", project, "-y"], signal);
        if (result.cancelled) {
          throw new McpInstallError(
            "cancelled",
            "vrc-get remove 被取消。先跑一次 doctor 确认包还在不在，再决定是否重试。",
            { packageId: entry.packageId },
          );
        }
        if (result.status !== 0) {
          throw new McpInstallError(
            "vrc-get-remove-failed",
            `vrc-get remove 失败（exit=${result.status}）：${(result.stderr ?? "").trim()}`,
            { packageId: entry.packageId },
          );
        }
      }
      changedFiles.push("Packages/manifest.json", "Packages/vpm-manifest.json");
    } else {
      const manifestAbs = path.join(project, "Packages", "manifest.json");
      const manifest = readJson(manifestAbs);
      if (manifest?.dependencies === null || manifest?.dependencies === undefined) {
        continue;
      }
      delete manifest.dependencies[entry.packageId];
      if (!dryRun) {
        fs.writeFileSync(manifestAbs, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      }
      changedFiles.push("Packages/manifest.json");
    }
  }

  if (!dryRun) {
    const abs = receiptPath(project);
    const receipt = readReceipt(project);
    const entries = Array.isArray(receipt?.installs) ? receipt.installs : [];
    const remaining = entries.filter((row) => row.packageId !== packageId);
    fs.writeFileSync(abs, JSON.stringify({ version: 1, installs: remaining }, null, 2) + "\n", "utf8");
  }

  return { changedFiles, removed: found, dryRun };
}

/**
 * What this project's VPM side actually requires versus what it has.
 *
 * WHY THIS EXISTS: `vrc-get info project` prints `Locked Packages` and `Not Locked
 * but installed Packages` — it does NOT print the packages the project REQUIRES but
 * has not installed. ALCOM does compute that (it shows "项目所需的某些软件包未安装"),
 * and a real ALCOM-created project proved the gap: `vpm-manifest.json` carried
 * `com.vrchat.worlds: 3.x` in `dependencies` with no `locked` section at all, while
 * this doctor's report said nothing about it and only counted Unity modules.
 *
 * The comparison is two fields of one file — `dependencies` (required) against
 * `locked` (installed). That is not package resolution; resolution needs the
 * repository indexes and belongs to `vrc-get resolve`, which we delegate to.
 *
 * @returns `{ sdk, required, missing, transitive, unlisted }`; every field present.
 */
function readVpmState(project) {
  const vpm = readJson(path.join(project, "Packages", "vpm-manifest.json"));
  if (vpm === null || typeof vpm !== "object") {
    return { present: false, sdk: null, required: [], missing: [], transitive: [], unlisted: [] };
  }
  const required = vpm.dependencies ?? {};
  const locked = vpm.locked ?? {};

  const requiredRows = Object.entries(required).map(([id, value]) => ({
    id,
    requested: typeof value?.version === "string" ? value.version : null,
    resolvedVersion: typeof locked[id]?.version === "string" ? locked[id].version : null,
  }));
  const missing = requiredRows.filter((row) => row.resolvedVersion === null).map((row) => row.id);
  // Present in `locked` but not asked for directly: pulled in as someone's dependency.
  const transitive = Object.keys(locked).filter((id) => !Object.hasOwn(required, id));

  // Package folders that exist on disk but are absent from `locked` — the state
  // vrc-get calls "Not Locked but installed". Read as a directory listing, because
  // there is no lock entry to consult.
  let unlisted = [];
  try {
    const onDisk = fs
      .readdirSync(path.join(project, "Packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.includes("."))
      .map((entry) => entry.name);
    unlisted = onDisk.filter((name) => !Object.hasOwn(locked, name));
  } catch {
    unlisted = [];
  }

  // Which SDK flavour the project declares. Worlds and avatars both pull
  // `com.vrchat.base`; only one of the two top-level ids should be present.
  const sdk = Object.hasOwn(required, "com.vrchat.worlds")
    ? "com.vrchat.worlds"
    : Object.hasOwn(required, "com.vrchat.avatars")
      ? "com.vrchat.avatars"
      : null;

  return { present: true, sdk, required: requiredRows, missing, transitive, unlisted };
}

/**
 * Report the state of every bridge this tool knows about, in one project.
 *
 * This is the DSH-side counterpart of `vrchat_kb_unity`: it answers "what is in
 * THIS project" using only files, so it also works with Unity closed — which is
 * exactly when a broken install needs diagnosing.
 */
export function doctor(options = {}) {
  const project = path.resolve(options.projectPath ?? "");
  const unity = readUnityVersion(project);
  const detected = detectExisting(project);
  const receipt = readReceipt(project);
  const manifest = readJson(path.join(project, "Packages", "manifest.json")) ?? {};
  const lock = readJson(path.join(project, "Packages", "packages-lock.json")) ?? {};
  const vpmLock = readJson(path.join(project, "Packages", "vpm-manifest.json")) ?? {};
  const deps = manifest.dependencies ?? {};

  const rows = [];
  for (const [id, source] of Object.entries(SOURCES)) {
    const present = detected.bySource[id]?.roads ?? [];
    const stray = detected.asmdefs.filter((row) => row.source === id);
    if (present.length === 0 && stray.length === 0) {
      // Every field is spelled out, including the ones that are "nothing": an
      // `undefined` anywhere in the output makes `dsh-tools` reject the whole call
      // as INVALID_TOOL_OUTPUT before `render` runs, so the model would see an
      // error code instead of "this bridge is not installed".
      rows.push({ id, label: source.label, status: "absent", road: null, version: null, requested: null, unityOk: null, detail: "" });
      continue;
    }
    // Resolved version comes from the lock, not from what we asked for: that is
    // the whole point of following latest — the answer is only knowable afterwards.
    const locked =
      lock?.dependencies?.[source.packageIds[0]]?.version ??
      vpmLock?.dependencies?.[source.packageIds[0]]?.version ??
      null;
    // `manifest` = declared as a dependency (vanilla UPM / git URL),
    // `packages` = a package directory the package manager owns (VPM resolves here
    //            and writes `vpm-manifest.json`; `manifest.json` stays empty),
    // `assets`   = a bare copy with no version and no lock.
    //
    // A VPM install lands on `packages` + an empty `manifest.json`, which is why
    // "not in manifest" must NOT be read as "not installed" — the first version of
    // this function did exactly that and reported a healthy install as a hand
    // copy.
    const road = present.length > 0 ? present[0].road : stray[0].road;
    const versionOk = road !== "assets" && unity !== null ? source.unity.test(unity.version) : null;
    const bareCopy = road === "assets";
    rows.push({
      id,
      label: source.label,
      status: bareCopy ? "assets-copy" : "installed",
      road,
      version: locked ?? null,
      requested: present[0]?.spec ?? null,
      unityOk: versionOk,
      // Never leave a field undefined: `dsh-tools` validates the JSON value before
      // `render` and one `undefined` turns the whole call into INVALID_TOOL_OUTPUT,
      // which the model reads as an error code instead of a report. `version: null`
      // is the honest "not resolved yet".
      detail: bareCopy
        ? "在 Assets/ 里，无版本、无 lock，卸载靠删目录"
        : locked === null
          ? road === "packages"
            ? "包目录存在但 lock 里没有版本：Unity 尚未打开该工程，或解析失败"
            : "已列出但未解析：Unity 尚未打开该工程，或解析失败"
          : road === "packages"
            ? "由包管理器解析（vpm-manifest.json），不在 manifest.json 里"
            : "",
    });
  }

  // Live evidence: which projects this machine's bridge registry says are running.
  const registry = readDiscoveryRegistry(options);
  const mine = registry.entries.filter(
    (entry) => entry.projectPath !== null && path.resolve(entry.projectPath) === project,
  );
  const claimedPorts = registry.entries
    .filter((entry) => entry.port !== null)
    .map((entry) => ({ port: entry.port, projectPath: entry.projectPath, file: entry.file }));
  const portClashes = [];
  for (let i = 0; i < claimedPorts.length; i++) {
    for (let j = i + 1; j < claimedPorts.length; j++) {
      if (claimedPorts[i].port === claimedPorts[j].port) {
        portClashes.push({ port: claimedPorts[i].port, a: claimedPorts[i].projectPath, b: claimedPorts[j].projectPath });
      }
    }
  }

  return {
    project,
    unityVersion: unity?.version ?? null,
    vrcGet: findVrcGet(),
    receipt: receipt === null ? null : receipt.installs ?? [],
    rows,
    collisions: detected.asmdefs.map((row) => row.path),
    // Renamed from `dependenciesCount`: that number was the UNITY module set from
    // `manifest.json` (36 on a fresh project), and reporting it as "依赖键 36 个"
    // next to a VPM manifest with zero installed packages read as "36 packages
    // installed". Two different dependency worlds, two different names.
    unityModuleCount: Object.keys(deps).length,
    vpm: readVpmState(project),
    // Every field present, `null` where there is no evidence — the output validator
    // rejects a single `undefined` and the whole report becomes an error code.
    registry: {
      dir: registry.dir,
      available: registry.error === null && registry.entries.length > 0,
      entries: registry.entries.map((entry) => ({
        file: entry.file,
        projectPath: entry.projectPath,
        port: entry.port,
        isThisProject: mine.includes(entry),
      })),
    },
    claimedPorts,
    portClashes,
    portRangeOverlaps: portRangesOverlap(),
  };
}

/** Render the doctor report. */
export function renderDoctor(report) {
  const lines = [`[doctor] ${report.project}`];
  lines.push(`  工程 Unity  ${report.unityVersion ?? "未识别"}`);
  lines.push(`  vrc-get     ${report.vrcGet ?? "未找到（VPM 安装不可用）"}`);
  lines.push(`  Unity 模块  ${report.unityModuleCount} 个（manifest.json，不是 VPM 包）`);

  // ── VPM: required vs installed ──────────────────────────────────────────
  //
  // This is the comparison ALCOM shows as "项目所需的某些软件包未安装" and that
  // `vrc-get info project` does not print. Without it a freshly created project
  // reads as healthy right up until Unity refuses to open it.
  const vpm = report.vpm;
  if (vpm.present !== true) {
    lines.push("  VPM         无 Packages/vpm-manifest.json（不是 VRChat 工程，或包清单缺失）");
  } else {
    const sdkLabel = vpm.sdk === null ? "未声明 SDK（既非 worlds 也非 avatars）" : vpm.sdk;
    lines.push(`  VPM SDK     ${sdkLabel}`);
    if (vpm.required.length === 0) {
      lines.push("  VPM 需求    空（没有声明任何 VPM 依赖）");
    } else {
      for (const row of vpm.required) {
        const state =
          row.resolvedVersion === null
            ? `未安装（要求 ${row.requested ?? "?"}）← 打开 Unity 会报缺包`
            : `已安装 v${row.resolvedVersion}`;
        lines.push(`    ${row.id}  ${state}`);
      }
    }
    if (vpm.transitive.length > 0) {
      lines.push(`    随依赖带入：${vpm.transitive.join("、")}（不在 dependencies 里，正常）`);
    }
    if (vpm.unlisted.length > 0) {
      lines.push(`    ⚠ 包目录在但未锁定：${vpm.unlisted.join("、")}——vrc-get 称 "Not Locked but installed"`);
    }
    if (vpm.missing.length > 0) {
      lines.push(`  修复        vrc-get resolve -p "${report.project}"（会把 ${vpm.missing.join("、")} 解析并安装）`);
    }
  }

  if (report.rows.length === 0) lines.push("  未收录任何桥");
  for (const row of report.rows) {
    const mark = row.status === "absent" ? "·" : row.status === "assets-copy" ? "!" : "✓";
    const parts = [`${mark} ${row.label}`, `(${row.id})`, row.status];
    if (row.version !== null && row.version !== undefined) parts.push(`v${row.version}`);
    else if (row.requested !== null && row.requested !== undefined) parts.push(`请求 ${JSON.stringify(row.requested)}`);
    // `absent` rows carry no version at all, and printing `vundefined` there is
    // how the first real run read: a report that looks like a broken field rather
    // than "this bridge is not installed".
    if (row.status === "absent") parts.push("未装");
    if (row.unityOk === false) parts.push("⚠ 与当前 Unity 版本不兼容");
    if (row.detail.length > 0) parts.push(`— ${row.detail}`);
    lines.push(`  ${parts.join("  ")}`);
  }
  if (report.collisions.length > 0) {
    lines.push("  同名程序集：");
    for (const row of report.collisions) lines.push(`    ${row}`);
  }

  // Ports are reported only from evidence. The registry is the bridge plugin's own
  // statement of what is live, so it can be quoted; a declared range can only be
  // quoted as a range.
  if (report.portClashes.length > 0) {
    lines.push("  端口冲突（来自登记表）：");
    for (const row of report.portClashes) {
      lines.push(`    ${row.port} 同时被 ${row.a ?? "?"} 与 ${row.b ?? "?"} 占用`);
    }
  }
  for (const pair of report.portRangeOverlaps) {
    lines.push(
      `  端口区间重叠：${pair.a} ${pair.aRange[0]}-${pair.aRange[1]} 与 ${pair.b} ${pair.bRange[0]}-${pair.bRange[1]}`,
    );
  }
  if (report.registry.available) {
    lines.push("  在跑的实例（登记表）：");
    for (const entry of report.registry.entries) {
      const mark = entry.isThisProject ? "←本工程" : "";
      lines.push(`    ${entry.projectPath ?? "(无路径)"}  端口 ${entry.port ?? "未知"} ${mark}`.trimEnd());
    }
  } else {
    // Absence of the registry is absence of EVIDENCE, not proof that nothing runs.
    lines.push(
      `  在跑的实例：无登记表，无证据（${report.registry.dir ?? "目录未知"}）——这不等于没有实例，` +
        "只表示本工具没有可以引用的记录。",
    );
  }
  if (report.receipt !== null && report.receipt.length > 0) {
    lines.push("  本工具安装记录：");
    for (const row of report.receipt) {
      lines.push(`    ${row.packageId} ← ${row.source} @ ${row.installedAt}`);
    }
  } else {
    lines.push("  本工具安装记录：无（现存安装都不是本工具装的，卸载请手动处理）");
  }
  return lines.join("\n");
}
