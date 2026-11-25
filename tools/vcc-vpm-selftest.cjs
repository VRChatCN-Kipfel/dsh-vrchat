/**
 * Self-test for `lib/vcc.js` and `lib/vpm.js` — the two read-only status modules.
 *
 * Every case runs against files this test creates, except the handful of real-machine
 * ones at the end which are skipped when the machine does not have what they need.
 * That split matters: a test that only passes on the author's machine is not a test.
 *
 * The properties that matter most here are the negative ones, so they get the most
 * cases:
 *
 *   · "could not read" must never become "zero" / "not installed" / "not claimed"
 *   · a lockfile that cannot be read is EVIDENCE of occupancy, not absence of it
 *   · a zero-byte lockfile is a placeholder, which means "not occupied", not "unknown"
 *
 * Usage: node tools/vcc-vpm-selftest.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

async function main() {
  const vcc = await import(pathToFileURL(path.join(__dirname, "..", "lib", "vcc.js")).href);
  const vpm = await import(pathToFileURL(path.join(__dirname, "..", "lib", "vpm.js")).href);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vcc-vpm-"));
  const at = (...parts) => path.join(base, ...parts);
  const cleanup = () => {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* Windows may hold a handle; the temp dir is disposable either way */
    }
  };

  /** Build a project skeleton; `vpmManifest` null means "no vpm-manifest.json". */
  const makeProject = (name, vpmManifest, options = {}) => {
    const dir = at(name);
    fs.mkdirSync(path.join(dir, "ProjectSettings"), { recursive: true });
    fs.mkdirSync(path.join(dir, "Packages"), { recursive: true });
    if (options.unityVersion !== null) {
      fs.writeFileSync(
        path.join(dir, "ProjectSettings", "ProjectVersion.txt"),
        `m_EditorVersion: ${options.unityVersion ?? "2022.3.22f1"}\n`,
      );
    }
    if (vpmManifest !== null) {
      fs.writeFileSync(path.join(dir, "Packages", "vpm-manifest.json"), JSON.stringify(vpmManifest, null, 2));
    }
    return dir;
  };

  try {
    // ══ vcc.js: paths ═══════════════════════════════════════════════════════
    check("vccHome 拼在 LOCALAPPDATA 下", vcc.vccHome({ LOCALAPPDATA: "C:\\X" }) === path.join("C:\\X", "VRChatCreatorCompanion"));
    check("vccHome 没有 LOCALAPPDATA 时返回 null", vcc.vccHome({}) === null);
    check("反斜杠与正斜杠等价", vcc.samePath("E:\\a\\b", "E:/a/b") === true);
    check("尾斜杠不影响", vcc.samePath("E:/a/b/", "E:/a/b") === true);
    check("Windows 下大小写不敏感", vcc.samePath("E:\\A\\B", "e:/a/b", "win32") === true);
    check("POSIX 下大小写敏感", vcc.samePath("/A/B", "/a/b", "linux") === false);
    check("不同路径不相等", vcc.samePath("E:/a/b", "E:/a/c") === false);

    // ══ vcc.js: project root discovery ══════════════════════════════════════
    const root = makeProject("proj", { dependencies: {} });
    check("工程根被认出", vcc.isProjectRoot(root) === true);
    check("子目录不是工程根", vcc.isProjectRoot(path.join(root, "Packages")) === false);
    check("从工程根找到自己", vcc.findProjectRoot(root) === root);
    fs.mkdirSync(path.join(root, "Assets", "Textures"), { recursive: true });
    check(
      "从深层子目录向上找到工程根",
      vcc.findProjectRoot(path.join(root, "Assets", "Textures")) === root,
      String(vcc.findProjectRoot(path.join(root, "Assets", "Textures"))),
    );
    check("无工程的目录返回 null", vcc.findProjectRoot(at("nothing-here")) === null);
    check("空路径安全", vcc.findProjectRoot("") === null);

    // ══ vcc.js: machine state ═══════════════════════════════════════════════
    const noAppData = vcc.readVccState({ env: { LOCALAPPDATA: at("nope"), PATH: "" } });
    check("配置缺失时 settings=missing", noAppData.settings === "missing", noAppData.settings);
    check("配置缺失时计数为 null 而不是 0", noAppData.counts.repos === null, String(noAppData.counts.repos));
    check("配置缺失时 vrc-get 为 null", noAppData.vrcGet.path === null);
    const renderedMissing = vcc.renderVccState(noAppData);
    check("渲染里计数是 ? 不是 0", /数量\s+—/.test(renderedMissing), renderedMissing.split("\n").find((l) => l.startsWith("数量")) ?? "");
    check("渲染里明说读不到不是 0", /不是 0/.test(renderedMissing));

    // A populated settings.json
    const fakeApp = at("appdata");
    fs.mkdirSync(path.join(fakeApp, "VRChatCreatorCompanion", "Repos"), { recursive: true });
    fs.writeFileSync(
      path.join(fakeApp, "VRChatCreatorCompanion", "settings.json"),
      JSON.stringify({ userRepos: [{}, {}], userPackageFolders: [{}], userProjects: ["E:/p1"], unityEditors: [] }),
    );
    fs.writeFileSync(path.join(fakeApp, "VRChatCreatorCompanion", "Repos", "a.json"), "{}");
    const full = vcc.readVccState({ env: { LOCALAPPDATA: fakeApp, PATH: "" } });
    check("读得到时 settings=ok", full.settings === "ok");
    check("仓库数正确", full.counts.repos === 2, String(full.counts.repos));
    check("用户软件包数正确", full.counts.userPackages === 1);
    check("工程数正确", full.counts.projects === 1);
    check("编辑器数是 0（真的 0，不是 null）", full.counts.unityEditors === 0, String(full.counts.unityEditors));
    check("仓库缓存文件数正确", full.repoCache.count === 1, String(full.repoCache.count));
    check("缓存最新时间是个 ISO 串", typeof full.repoCache.newest === "string" && full.repoCache.newest.includes("T"), String(full.repoCache.newest));

    // Corrupt settings must not read as "empty configuration"
    fs.writeFileSync(path.join(fakeApp, "VRChatCreatorCompanion", "settings.json"), "{not json");
    const corrupt = vcc.readVccState({ env: { LOCALAPPDATA: fakeApp, PATH: "" } });
    check("坏 JSON → settings=corrupt", corrupt.settings === "corrupt", corrupt.settings);
    check("坏 JSON → 计数仍为 null", corrupt.counts.repos === null);

    // ══ vcc.js: project context ═════════════════════════════════════════════
    const ctxSelf = vcc.readProjectContext({ startPath: root, userProjects: [root], processes: [] });
    check("relation=self", ctxSelf.relation === "self", ctxSelf.relation);
    check("claimed=true", ctxSelf.claimed === true, String(ctxSelf.claimed));
    check("无锁文件 → 未占用", ctxSelf.unity.occupying === false, String(ctxSelf.unity.occupying));
    check("无锁文件 → lockState=absent", ctxSelf.unity.lockState === "absent", String(ctxSelf.unity.lockState));

    const ctxInside = vcc.readProjectContext({ startPath: path.join(root, "Assets"), userProjects: [root], processes: [] });
    check("relation=inside", ctxInside.relation === "inside", ctxInside.relation);
    check("算得出层级", ctxInside.depthBelowRoot === 1, String(ctxInside.depthBelowRoot));
    check("inside 仍报出工程根", ctxInside.root === root, String(ctxInside.root));

    // settings unreadable → claimed must be null, not false
    const ctxUnknown = vcc.readProjectContext({ startPath: root, userProjects: null, processes: [] });
    check("userProjects 未知 → claimed=null", ctxUnknown.claimed === null, String(ctxUnknown.claimed));
    const renderedUnknown = vcc.renderProjectContext(ctxUnknown);
    check("渲染说「未知」而不是「否」", /未知/.test(renderedUnknown) && !/认领\s+否/.test(renderedUnknown), renderedUnknown);

    // Not a project at all
    const ctxNone = vcc.readProjectContext({ startPath: at("plain"), userProjects: [], processes: [] });
    check("非工程：root=null", ctxNone.root === null);
    check("非工程：claimed=null（不谎称未认领）", ctxNone.claimed === null, String(ctxNone.claimed));

    // ── projects at depth 1 and 2 (the monorepo layout)
    const mono = at("mono");
    makeProject("mono/unity/MyProject", { dependencies: {} });
    makeProject("mono/tools/HelperProj", { dependencies: {} });
    const ctxAbove = vcc.readProjectContext({ startPath: mono, userProjects: [], processes: [] });
    check("monorepo 根：relation=none", ctxAbove.relation === "none", ctxAbove.relation);
    check("monorepo 根：深度 2 的工程也找到", ctxAbove.projectsBelow.length === 2, String(ctxAbove.projectsBelow.length));
    const renderedAbove = vcc.renderProjectContext(ctxAbove);
    check("monorepo 渲染要求点名", /指明要改哪一个/.test(renderedAbove), renderedAbove.split("\n")[1] ?? "");

    // ── lockfile states
    fs.mkdirSync(path.join(root, "Temp"), { recursive: true });
    const lock = path.join(root, "Temp", "UnityLockfile");

    fs.writeFileSync(lock, Buffer.alloc(0));
    const placeholder = vcc.readProjectContext({ startPath: root, userProjects: [root], processes: [] });
    check("零字节锁 → placeholder", placeholder.unity.lockState === "placeholder", String(placeholder.unity.lockState));
    check("零字节锁 → 未占用（占位不是占用）", placeholder.unity.occupying === false, String(placeholder.unity.occupying));

    const pidBuf = Buffer.alloc(4);
    pidBuf.writeUInt32LE(4242, 0);
    fs.writeFileSync(lock, pidBuf);
    const withPid = vcc.readProjectContext({ startPath: root, userProjects: [root], processes: [] });
    check("锁里有 PID → 读出来", withPid.unity.pid === 4242, String(withPid.unity.pid));
    check("来源标为 lockfile", withPid.unity.source === "lockfile", String(withPid.unity.source));
    check("锁里有 PID → 占用", withPid.unity.occupying === true, String(withPid.unity.occupying));

    // Process table wins: on Windows the editor holds the lock exclusively, so the
    // lockfile cannot name the PID while the project is genuinely open.
    fs.writeFileSync(lock, Buffer.alloc(0));
    const fromProcess = vcc.readProjectContext({
      startPath: root,
      userProjects: [root],
      processes: [{ pid: 9999, projectPath: root.replace(/\\/g, "/") }],
    });
    check("进程表给 PID 时优先采用", fromProcess.unity.pid === 9999, String(fromProcess.unity.pid));
    check("进程表证据标为 process", fromProcess.unity.source === "process", String(fromProcess.unity.source));
    check("进程表说占用就占用", fromProcess.unity.occupying === true);

    // ══ vpm.js ══════════════════════════════════════════════════════════════
    check("sdkFlavour 识别 worlds", vpm.sdkFlavour({ "com.vrchat.worlds": {} }) === "com.vrchat.worlds");
    check("sdkFlavour 识别 avatars", vpm.sdkFlavour({ "com.vrchat.avatars": {} }) === "com.vrchat.avatars");
    check("sdkFlavour 空对象返回 null", vpm.sdkFlavour({}) === null);
    check("sdkFlavour null 返回 null", vpm.sdkFlavour(null) === null);

    const missingProj = makeProject("vpm-missing", { dependencies: { "com.vrchat.worlds": { version: "3.x" } } });
    const sMissing = vpm.readVpmState(missingProj);
    check("要求未装：present", sMissing.present === true);
    check("要求未装：进 missing", sMissing.missing.includes("com.vrchat.worlds"), JSON.stringify(sMissing.missing));
    check("要求未装：resolvedVersion 为 null", sMissing.required[0].resolvedVersion === null);
    const rMissing = vpm.renderVpmState(sMissing, missingProj);
    check("要求未装：渲染说「打开 Unity 会报缺包」", /打开 Unity 会报缺包/.test(rMissing));
    check("要求未装：渲染给修复命令", /vrc-get resolve -p/.test(rMissing));

    const resolvedProj = makeProject("vpm-resolved", {
      dependencies: { "com.vrchat.worlds": { version: "3.10.6" } },
      locked: {
        "com.vrchat.base": { version: "3.10.6", dependencies: {} },
        "com.vrchat.worlds": { version: "3.10.6", dependencies: { "com.vrchat.base": "3.10.6" } },
      },
    });
    fs.mkdirSync(path.join(resolvedProj, "Packages", "com.somebody.else"));
    const sResolved = vpm.readVpmState(resolvedProj);
    check("已装：读出版本", sResolved.required[0].resolvedVersion === "3.10.6", String(sResolved.required[0].resolvedVersion));
    check("已装：missing 为空", sResolved.missing.length === 0);
    check("已装：认出传递依赖", sResolved.transitive.includes("com.vrchat.base"), JSON.stringify(sResolved.transitive));
    check("已装：认出未锁定目录", sResolved.unlisted.includes("com.somebody.else"), JSON.stringify(sResolved.unlisted));
    const rResolved = vpm.renderVpmState(sResolved, resolvedProj);
    check("已装：不给修复命令", !/vrc-get resolve -p/.test(rResolved));
    check("已装：用 vrc-get 的原话", /Not Locked but installed/.test(rResolved));

    const noManifest = makeProject("vpm-none", null);
    const sNone = vpm.readVpmState(noManifest);
    check("无清单：present=false", sNone.present === false);
    check("无清单：字段齐全", sNone.sdk === null && Array.isArray(sNone.required) && Array.isArray(sNone.missing));
    check("无清单：渲染说实话", /无 Packages\/vpm-manifest\.json/.test(vpm.renderVpmState(sNone, noManifest)));

    // ── real machine: only when the thing being checked actually exists
    const machine = vcc.readVccState();
    if (machine.settings === "ok") {
      check("真机：settings 可读", true, machine.settingsPath ?? "");
    } else {
      console.log(`SKIP  真机检查（settings=${machine.settings}）`);
    }
    if (machine.vrcGet.path !== null) {
      const version = await vcc.probeVrcGetVersion(machine.vrcGet.path);
      check("真机：拿到 vrc-get 版本", typeof version === "string" && /^\d+\.\d+\.\d+/.test(version), String(version));
    } else {
      console.log("SKIP  真机 vrc-get 版本（PATH 里没有）");
    }
    check("不存在的可执行文件返回 null", (await vcc.probeVrcGetVersion(at("no-such.exe"))) === null);
  } finally {
    cleanup();
  }

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined ? "" : `  (${item.detail})`}`);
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
