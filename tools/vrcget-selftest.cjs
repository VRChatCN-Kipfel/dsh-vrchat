/**
 * Self-test for `lib/vrcget.js`.
 *
 * No network and no real vrc-get: the release API is faked through an injected
 * `fetchImpl`, and the "binary" is a small Node script that answers `--version`. That
 * is enough to exercise the decisions that matter — asset selection, the digest
 * requirement, running the job to completion, and refusing to install an unverifiable
 * executable.
 *
 * The refusal case gets its own attention: installing an executable whose digest we
 * cannot check is the one outcome this module must never produce, even when every
 * other step succeeded.
 *
 * Usage: node tools/vrcget-selftest.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

const isWindows = process.platform === "win32";

/** A stand-in "binary": a shell/node script that prints a version. */
function writeFakeBinary(target, version) {
  const body = isWindows
    ? `@echo off\r\necho vrc-get ${version}\r\n`
    : `#!/bin/sh\necho vrc-get ${version}\n`;
  fs.writeFileSync(target, body, "utf8");
  if (!isWindows) fs.chmodSync(target, 0o755);
  return body;
}

async function main() {
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "lib", "vrcget.js")).href);
  const downloads = await import(pathToFileURL(path.join(__dirname, "..", "lib", "downloads.js")).href);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vrcget-"));
  const env = { DSH_HOME: path.join(base, "dshhome"), Path: "C:\\Windows;C:\\Other" };

  // ── rustTriple / exe name ─────────────────────────────────────────────
  check("win32-x64 → msvc triple", mod.rustTriple("win32", "x64") === "x86_64-pc-windows-msvc", mod.rustTriple("win32", "x64"));
  check("linux-x64 是 musl 不是 gnu", mod.rustTriple("linux", "x64") === "x86_64-unknown-linux-musl", mod.rustTriple("linux", "x64"));
  check("darwin-arm64", mod.rustTriple("darwin", "arm64") === "aarch64-apple-darwin", mod.rustTriple("darwin", "arm64"));
  check("未知平台返回 null", mod.rustTriple("sunos", "sparc") === null);
  check("Windows 的 exe 名带后缀", mod.vrcGetExeName("win32") === "vrc-get.exe", mod.vrcGetExeName("win32"));
  check("POSIX 的 exe 名不带后缀", mod.vrcGetExeName("linux") === "vrc-get", mod.vrcGetExeName("linux"));

  // ── pickAsset ─────────────────────────────────────────────────────────
  const assets = [
    { name: "x86_64-pc-windows-msvc-vrc-get.d", id: 1, size: 3351, digest: "sha256:aa" },
    { name: "x86_64-pc-windows-msvc-vrc-get.exe", id: 2, size: 10750464, digest: "sha256:bb" },
    { name: "aarch64-pc-windows-msvc-vrc-get.exe", id: 3, size: 9165824, digest: "sha256:cc" },
    { name: "x86_64-unknown-linux-musl-vrc-get", id: 4, size: 14915464, digest: "sha256:dd" },
  ];
  const picked = mod.pickAsset(assets, { platform: "win32", arch: "x64" });
  check("选中正确的资产", picked?.name === "x86_64-pc-windows-msvc-vrc-get.exe", picked?.name);
  check("不会选中 .d 符号文件", picked?.name.endsWith(".exe") === true, picked?.name);
  check("arm64 选另一个", mod.pickAsset(assets, { platform: "win32", arch: "arm64" })?.id === 3);
  check("linux 选无后缀那个", mod.pickAsset(assets, { platform: "linux", arch: "x64" })?.id === 4);
  check("没有匹配时返回 null", mod.pickAsset(assets, { platform: "darwin", arch: "x64" }) === null);
  check("空资产列表安全", mod.pickAsset([], { platform: "win32", arch: "x64" }) === null);

  // ── digestHex ─────────────────────────────────────────────────────────
  check("剥离 sha256: 前缀", mod.digestHex({ digest: "sha256:ABC123" }) === "abc123", mod.digestHex({ digest: "sha256:ABC123" }));
  check("裸十六进制也接受", mod.digestHex({ digest: "a".repeat(64) }) === "a".repeat(64));
  check("没有 digest 时返回 null", mod.digestHex({}) === null);
  check("非 sha256 前缀返回 null", mod.digestHex({ digest: "sha512:xx" }) === null, mod.digestHex({ digest: "sha512:xx" }));

  try {
    // ── detectVrcGet on a machine with nothing ──────────────────────────
    const empty = await mod.detectVrcGet({ env: { DSH_HOME: path.join(base, "empty-home"), Path: "" }, platform: "win32" });
    check("什么都没装时 copies 为空", empty.copies.length === 0, String(empty.copies.length));
    check("什么都没装时 ownedPresent=false", empty.ownedPresent === false);
    check("什么都没装时 inEffect=null", empty.inEffect === null);
    const emptyText = mod.renderDetection(empty);
    check("渲染说实话：未安装", /未安装/.test(emptyText), emptyText);
    check("渲染说实话：环境缺失 vrc-get", /^PATH: 环境缺失 vrc-get$/m.test(emptyText), emptyText);
  check("空 PATH 时仍报内置管理器状态", /内置管理器/.test(emptyText), emptyText);

    // ── a managed copy that exists but is NOT on PATH ───────────────────
    const bin = path.join(env.DSH_HOME, "dsh-vrchat", "bin");
    fs.mkdirSync(bin, { recursive: true });
    const ownedTarget = path.join(bin, isWindows ? "vrc-get.exe" : "vrc-get");
    writeFakeBinary(ownedTarget, "1.9.3");

    const managedOnly = await mod.detectVrcGet({ env, platform: "win32" });
    check("有文件就认 ownedPresent", managedOnly.ownedPresent === true);
    check("不在 PATH 时 copies 仍为空", managedOnly.copies.length === 0, String(managedOnly.copies.length));
    check("onPath.present=false", managedOnly.onPath.present === false);

    // ── attach makes it visible ─────────────────────────────────────────
    const attached = mod.attachVrcGet({ env, platform: "win32" });
    check("attach 成功", attached.added === true, attached.reason);
    check("attach 后 PATH 首位是 bin", env.Path.startsWith(bin), env.Path.split(";")[0]);

    const secondAttach = mod.attachVrcGet({ env, platform: "win32" });
    check("重复 attach 被拒", secondAttach.added === false && secondAttach.reason === "already-present", secondAttach.reason);

    const afterAttach = await mod.detectVrcGet({ env, platform: "win32" });
    check("attach 后 PATH 里能看到", afterAttach.copies.length === 1, String(afterAttach.copies.length));
    check("attach 后 inEffect 是本插件那份", afterAttach.inEffect.dir === bin, afterAttach.inEffect.dir);
    check("onPath.position=front", afterAttach.onPath.position === "front", String(afterAttach.onPath.position));

    // ── detach / uninstall ──────────────────────────────────────────────
    const detached = mod.detachVrcGet({ env, platform: "win32" });
    check("detach 生效", detached.removed === true, JSON.stringify(detached));
    const afterDetach = await mod.detectVrcGet({ env, platform: "win32" });
    check("detach 后 PATH 里没有了", afterDetach.copies.length === 0, String(afterDetach.copies.length));
    check("detach 不删文件", fs.existsSync(ownedTarget));

    mod.attachVrcGet({ env, platform: "win32" });
    const un = await mod.uninstallVrcGet({ env, platform: "win32" });
    check("uninstall 删了文件", un.removed === true && !fs.existsSync(ownedTarget), JSON.stringify(un));
    check("uninstall 也解绑了 PATH", un.detached.removed === true, JSON.stringify(un.detached));
    check("uninstall 后 PATH 干净", !env.Path.includes(bin), env.Path);

    // ── install: happy path against a fake release ──────────────────────
    //
    // The "binary" served here is the same fake script, so the digest is computed from
    // it rather than hardcoded — the check is that the pipeline compares, not that a
    // specific constant is right.
    const binaryBody = isWindows
      ? `@echo off\r\necho vrc-get 9.9.9\r\n`
      : `#!/bin/sh\necho vrc-get 9.9.9\n`;
    const binaryHash = crypto.createHash("sha256").update(Buffer.from(binaryBody, "utf8")).digest("hex");
    const triple = mod.rustTriple(process.platform, process.arch);
    const assetName = `${triple}-${mod.vrcGetExeName(process.platform)}`;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/release") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            tag_name: "v9.9.9",
            assets: [{ id: 42, name: assetName, size: Buffer.byteLength(binaryBody), digest: `sha256:${binaryHash}` }],
          }),
        );
        return;
      }
      if (url.pathname === "/asset") {
        res.writeHead(200, { "content-length": String(Buffer.byteLength(binaryBody)) });
        res.end(binaryBody);
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;
    const fetchImpl = (url) => {
      const target = String(url).includes("/releases/assets/") ? `http://127.0.0.1:${port}/asset` : `http://127.0.0.1:${port}/release`;
      return fetch(target);
    };

    const installEnv = { DSH_HOME: path.join(base, "install-home"), Path: "C:\\Windows" };
    //
    // `probeImpl` is stubbed ONLY here, and for a reason worth stating: on Windows a
    // stand-in executable cannot be a script with an `.exe` name, so the honest choices
    // were (a) copy the 85 MB node.exe per test case, or (b) test the pipeline with a
    // stubbed probe and test the real probe separately against `process.execPath`.
    // (b) does both jobs properly; see the probeVersion cases below.
    const job = mod.installVrcGet({
      env: installEnv,
      fetchImpl,
      probeImpl: async () => "9.9.9",
    });
    const settled = await job.done;
    const snap = job.snapshot();
    check("安装成功", settled.ok === true, JSON.stringify({ phase: snap.phase, error: snap.error }));
    check("安装后 phase=done", snap.phase === downloads.PHASE.done, snap.phase);
    check("安装后文件在 bin 里", fs.existsSync(path.join(installEnv.DSH_HOME, "dsh-vrchat", "bin", mod.vrcGetExeName(process.platform))));
    check("安装后 PATH 已前置", installEnv.Path.startsWith(path.join(installEnv.DSH_HOME, "dsh-vrchat", "bin")), installEnv.Path.split(";")[0]);
    check("返回值带 tag", settled.value?.tag === "v9.9.9", JSON.stringify(settled.value?.tag));
    check("返回值带版本", settled.value?.version === "9.9.9", JSON.stringify(settled.value?.version));

    // ── probeVersion against a REAL executable ──────────────────────────
    check("probeVersion 对真实可执行文件拿到版本", (await mod.probeVersion(process.execPath, { timeoutMs: 15000 })) === process.versions.node, `${await mod.probeVersion(process.execPath, { timeoutMs: 15000 })} vs ${process.versions.node}`);
    check("probeVersion 对不存在的路径返回 null", (await mod.probeVersion(path.join(base, "nope.exe"))) === null);

    // ── install: digest missing → refuse ────────────────────────────────
    const noDigestImpl = () =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: "v9.9.9",
          assets: [{ id: 43, name: assetName, size: 100 }],
        }),
      });
    const refuseEnv = { DSH_HOME: path.join(base, "refuse-home"), Path: "" };
    const refuseJob = mod.installVrcGet({ env: refuseEnv, fetchImpl: noDigestImpl });
    await refuseJob.done;
    const refuseSnap = refuseJob.snapshot();
    check("没有 digest 时拒绝安装", refuseSnap.phase === downloads.PHASE.failed, refuseSnap.phase);
    check("拒绝理由提到 digest", /digest/.test(String(refuseSnap.error)), String(refuseSnap.error));
    check("拒绝时没有落盘", !fs.existsSync(path.join(refuseEnv.DSH_HOME, "dsh-vrchat", "bin", mod.vrcGetExeName(process.platform))));

    // ── install: digest mismatch → delete ───────────────────────────────
    const badDigestImpl = (url) => {
      if (String(url).includes("/releases/assets/")) return fetch(`http://127.0.0.1:${port}/asset`);
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({
          tag_name: "v9.9.9",
          assets: [{ id: 44, name: assetName, size: Buffer.byteLength(binaryBody), digest: `sha256:${"0".repeat(64)}` }],
        }),
      });
    };
    const badEnv = { DSH_HOME: path.join(base, "bad-home"), Path: "" };
    const badJob = mod.installVrcGet({ env: badEnv, fetchImpl: badDigestImpl });
    await badJob.done;
    const badSnap = badJob.snapshot();
    check("校验失败时 job 失败", badSnap.phase === downloads.PHASE.failed, badSnap.phase);
    check("校验失败时文件被删除", !fs.existsSync(path.join(badEnv.DSH_HOME, "dsh-vrchat", "bin", mod.vrcGetExeName(process.platform))));
    check("失败信息带上期望与实际的前缀", /期望/.test(String(badSnap.error)) && /实际/.test(String(badSnap.error)), String(badSnap.error));

    // ── install: unsupported platform ───────────────────────────────────
    const unsupported = mod.installVrcGet({ env: { DSH_HOME: path.join(base, "x"), Path: "" }, platform: "sunos", arch: "sparc", fetchImpl: noDigestImpl });
    await unsupported.done;
    check("不支持的平台直接失败", unsupported.snapshot().phase === downloads.PHASE.failed, unsupported.snapshot().phase);
    check("提到平台名", /sunos/.test(String(unsupported.snapshot().error)), String(unsupported.snapshot().error));

    server.close();

    // ── renderDetection with two copies ─────────────────────────────────
    const text = mod.renderDetection({
      ownedPresent: true,
      ownedPath: "C:\\mine\\vrc-get.exe",
      ownedVersion: "1.9.3",
      pluginBin: "C:\\mine",
      copies: [
        { path: "C:\\mine\\vrc-get.exe", dir: "C:\\mine", index: 0, version: "1.9.3" },
        { path: "C:\\WinGet\\Links\\vrc-get.exe", dir: "C:\\WinGet\\Links", index: 4, version: "1.9.2" },
      ],
      inEffect: { dir: "C:\\mine" },
      onPath: { present: true, position: "front", index: 0 },
    });
    check("两份都列出来", /WinGet/.test(text) && /由 dsh-vrchat 管理/.test(text), text);
  check("每条副本都有归属", (text.match(/由\s*(?:外部环境|dsh-vrchat)\s*管理/g) ?? []).length >= 2, text);
  // 我方副本在进程 PATH 里时，它仍然只以 `LINK:` 出现；`PATH:` 组只列环境提供的。
  // 这是刻意的分工：我们的注入是进程级、不持久的，混进「环境给了什么」会把自注入
  // 回报成外部供给。
  check("我方那份走 LINK 而不是 PATH", /LINK: C:\\mine\\vrc-get\.exe.*由 dsh-vrchat 管理/.test(text), text);
  check("PATH 组里没有我方那份", !/PATH: C:\\mine\\/.test(text), text);
    check("报出版本不一致", /版本不一致/.test(text), text);

    const brokenText = mod.renderDetection({
      ownedPresent: true,
      ownedPath: "C:\\mine\\vrc-get.exe",
      ownedVersion: null,
      pluginBin: "C:\\mine",
      copies: [{ path: "C:\\mine\\vrc-get.exe", dir: "C:\\mine", index: 0, version: null }],
      inEffect: { dir: "C:\\mine" },
      onPath: { present: true, position: "front", index: 0 },
    });
    check("运行不起来要说出来", /存在但异常失败|无法运行/.test(brokenText), brokenText);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined || item.detail === "" ? "" : `  (${item.detail})`}`);
  }
  const failed = checks.filter((item) => !item.ok);
  console.log("");
  console.log(failed.length === 0 ? `全部 ${checks.length} 条通过` : `${failed.length} / ${checks.length} 条未通过`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
