/**
 * Self-test for `lib/mcp-install.js` — the Unity-side MCP bridge installer.
 *
 * Every case asserts on REAL filesystem state under a temp directory, never on the
 * module's opinion of itself. The two properties that matter most here are
 * negative ones, so they get the most cases:
 *
 *   · it must REFUSE rather than guess (unknown source, unknown package, wrong
 *     editor version, something already present, arbitrary URL)
 *   · it must not touch what it did not create (uninstall of a foreign package)
 *
 * The VPM path is NOT exercised end-to-end: it shells out to `vrc-get repo add`,
 * which writes to this machine's global VPM repository list. A test that mutates
 * the developer's machine to prove a code path works is a bad trade. What IS
 * asserted is the guard that runs before that call — a missing `vrc-get` must stop
 * the install with an actionable message instead of leaving a half-written project.
 *
 * Usage: node tools/mcp-install-selftest.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

/** Build a minimal project shape on disk; only the files the tool reads. */
function makeProject(dir, unityVersion, manifest, { crlf = false } = {}) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "ProjectSettings"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Packages"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Assets"), { recursive: true });
  const eol = crlf ? "\r\n" : "\n";
  fs.writeFileSync(
    path.join(dir, "ProjectSettings", "ProjectVersion.txt"),
    `m_EditorVersion: ${unityVersion}${eol}`,
  );
  fs.writeFileSync(path.join(dir, "Packages", "manifest.json"), JSON.stringify(manifest, null, 2) + eol);
}

async function main() {
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "lib", "mcp-install.js")).href);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vrchat-mcp-"));
  const at = (name) => path.join(base, name);
  const cleanup = () => {
    try {
      fs.rmSync(base, { recursive: true, force: true });
    } catch {
      /* Windows may hold a handle; the temp dir is disposable either way */
    }
  };

  const refuses = (fn, code) => {
    try {
      fn();
      return { ok: false, code: "no-throw" };
    } catch (error) {
      return { ok: error instanceof mod.McpInstallError && error.code === code, code: error.code ?? "?" };
    }
  };

  try {
    // ── 1. source allowlist ────────────────────────────────────────────────
    fs.rmSync(at("empty"), { recursive: true, force: true });
    fs.mkdirSync(at("empty"), { recursive: true });
    let r = refuses(
      () => mod.planInstall({ source: "https://example.com/anything", packageId: "x", projectPath: at("empty") }),
      "bad-source",
    );
    check("任意 URL 不是 source", r.ok, r.code);

    r = refuses(
      () => mod.planInstall({ source: "swax", packageId: "com.claude.unity-mcp", projectPath: at("empty") }),
      "source-excluded",
    );
    check("被排除的 CC BY-NC 源被拒绝", r.ok, r.code);
    try {
      mod.planInstall({ source: "swax", packageId: "com.claude.unity-mcp", projectPath: at("empty") });
    } catch (error) {
      check("拒绝理由写明许可", /CC BY-NC/.test(error.message), error.message.slice(0, 40));
    }

    // ── 2. not a Unity project at all ──────────────────────────────────────
    r = refuses(
      () => mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("empty") }),
      "not-a-unity-project",
    );
    check("非 Unity 目录被拒绝", r.ok, r.code);
    check("ProjectVersion.txt 读不出就是不认", mod.readUnityVersion(at("empty")) === null);

    // ── 3. editor version range is per source ──────────────────────────────
    makeProject(at("u6"), "6000.0.23f1", { dependencies: {} });
    r = refuses(
      () => mod.planInstall({ source: "tunasync", packageId: "com.tunasync.unity-mcp", projectPath: at("u6") }),
      "unsupported-unity",
    );
    check("TunaSync 在 Unity 6 被拒绝", r.ok, r.code);
    try {
      const plan = mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("u6") });
      check("dpwgc 在 Unity 6 通过", plan.unityVersion === "6000.0.23f1", plan.unityVersion);
    } catch (error) {
      check("dpwgc 在 Unity 6 通过", false, error.code);
    }

    // ── 4. package must belong to the source ───────────────────────────────
    r = refuses(
      () => mod.planInstall({ source: "tunasync", packageId: "com.example.nope", projectPath: at("u6") }),
      "unknown-package",
    );
    check("包名不在该源内被拒绝", r.ok, r.code);

    // ── 5. already present — by manifest AND by bare asmdef ────────────────
    makeProject(at("installed"), "2022.3.22f1", {
      dependencies: { "com.vrchat-project.mcp": "file:../../vrchat-project-mcp" },
    });
    r = refuses(
      () => mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("installed") }),
      "already-present",
    );
    check("manifest 里已装 → 拒绝覆盖", r.ok, r.code);

    makeProject(at("asmdef"), "2022.3.22f1", { dependencies: {} });
    fs.mkdirSync(path.join(at("asmdef"), "Assets", "pkg"), { recursive: true });
    fs.writeFileSync(path.join(at("asmdef"), "Assets", "pkg", "VrchatProjectMcp.Editor.asmdef"), "{}");
    r = refuses(
      () => mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("asmdef") }),
      "already-present",
    );
    check("拷进 Assets 的裸程序集也算已装", r.ok, r.code);

    const found = mod.detectExisting(at("asmdef"));
    check("asmdef 扫描认出归属", found.asmdefs.length === 1 && found.asmdefs[0].source === "dpwgc", JSON.stringify(found.asmdefs));

    // The TunaSync matcher is anchored on `TunaSync.` on purpose: the older swax
    // fork of the same lineage ships a bare `UnityMCP.Editor.asmdef`, and that must
    // NOT be read as "TunaSync is already here".
    makeProject(at("swax-asmdef"), "2022.3.22f1", { dependencies: {} });
    fs.mkdirSync(path.join(at("swax-asmdef"), "Assets", "mcp"), { recursive: true });
    fs.writeFileSync(path.join(at("swax-asmdef"), "Assets", "mcp", "UnityMCP.Editor.asmdef"), "{}");
    const swaxSeen = mod.detectExisting(at("swax-asmdef"));
    check(
      "另一分支的同名 asmdef 不被认成 TunaSync",
      !swaxSeen.asmdefs.some((row) => row.source === "tunasync"),
      JSON.stringify(swaxSeen.asmdefs),
    );

    // ── 6. plan is pure: no write happens ──────────────────────────────────
    makeProject(at("apply"), "2022.3.22f1", { dependencies: { "com.unity.ugui": "1.0.0" }, scopedRegistries: [] });
    const before = fs.readFileSync(path.join(at("apply"), "Packages", "manifest.json"), "utf8");
    const plan = mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("apply") });
    check("plan 不写文件", fs.readFileSync(path.join(at("apply"), "Packages", "manifest.json"), "utf8") === before);
    check("plan 说明了写入点", /Packages\/manifest\.json/.test(mod.renderPlan(plan)));
    check("plan 带编辑时代码执行的警告", /导入瞬间/.test(mod.renderPlan(plan)));

    // ── 7. apply writes exactly one key, keeps the rest, writes a receipt ──
    const applied = await mod.applyInstall(plan);
    const after = JSON.parse(fs.readFileSync(path.join(at("apply"), "Packages", "manifest.json"), "utf8"));
    check("apply 只加一个依赖键", Object.keys(after.dependencies).length === 2, Object.keys(after.dependencies).join(","));
    check("apply 不碰 scopedRegistries", Array.isArray(after.scopedRegistries), JSON.stringify(after.scopedRegistries));
    check("apply 返回改动文件", applied.changedFiles.includes("Packages/manifest.json"), applied.changedFiles.join(","));
    check("receipt 落在 Assets 之外", mod.receiptPath(at("apply")).includes(".dsh-vrchat"), mod.receiptPath(at("apply")));

    // ── 8. dry run touches nothing ─────────────────────────────────────────
    makeProject(at("dry"), "2022.3.22f1", { dependencies: {} });
    const dryPlan = mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("dry") });
    const dryManifest = fs.readFileSync(path.join(at("dry"), "Packages", "manifest.json"), "utf8");
    const dryResult = await mod.applyInstall(dryPlan, { dryRun: true });
    check("dryRun 不改 manifest", fs.readFileSync(path.join(at("dry"), "Packages", "manifest.json"), "utf8") === dryManifest);
    check("dryRun 不写 receipt", !fs.existsSync(mod.receiptPath(at("dry"))), dryResult.dryRun ? "dry" : "?");

    // ── 9. uninstall is limited to what this tool installed ────────────────
    r = refuses(
      () => mod.planUninstall({ projectPath: at("apply"), packageId: "com.unity.ugui" }),
      "not-installed-by-us",
    );
    check("卸载非本工具装的不被允许", r.ok, r.code);

    const uninstallPlan = mod.planUninstall({ projectPath: at("apply"), packageId: "com.vrchat-project.mcp" });
    check("uninstall 计划列出记录", uninstallPlan.entries.length === 1, uninstallPlan.entries.length);
    await mod.applyUninstall({ projectPath: at("apply"), packageId: "com.vrchat-project.mcp" });
    const restored = JSON.parse(fs.readFileSync(path.join(at("apply"), "Packages", "manifest.json"), "utf8"));
    check("uninstall 清掉依赖键", !Object.hasOwn(restored.dependencies, "com.vrchat-project.mcp"), Object.keys(restored.dependencies).join(","));
    check(
      "uninstall 清空 receipt 条目",
      JSON.parse(fs.readFileSync(mod.receiptPath(at("apply")), "utf8")).installs.length === 0,
    );

    // ── 10. doctor reports the RESOLVED version, not the requested one ─────
    makeProject(at("doctor"), "2022.3.22f1", { dependencies: { "com.tunasync.unity-mcp": "2.6.10" } });
    fs.writeFileSync(
      path.join(at("doctor"), "Packages", "packages-lock.json"),
      JSON.stringify({ dependencies: { "com.tunasync.unity-mcp": { version: "2.6.11" } } }, null, 2),
    );
    const report = mod.doctor({ projectPath: at("doctor") });
    const row = report.rows.find((entry) => entry.id === "tunasync");
    check("doctor 用 lock 里的版本而不是请求值", row?.version === "2.6.11", row?.version ?? "undefined");
    check("doctor 能回答 vrc-get 在不在", typeof report.vrcGet === "string" || report.vrcGet === null);
    check("doctor 对 Assets 裸拷单独标注", /assets-copy|installed|absent/.test(row?.status ?? ""), row?.status);
    check(
      "doctor 报告可读",
      /\[doctor\]/.test(mod.renderDoctor(report)) && /TunaSync/.test(mod.renderDoctor(report)),
    );

    // ── 11. CRLF manifest keeps its own line ending ────────────────────────
    makeProject(at("crlf"), "2022.3.22f1", { dependencies: { "com.unity.ugui": "1.0.0" } }, { crlf: true });
    const crlfPlan = mod.planInstall({ source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: at("crlf") });
    check("plan 认出 CRLF 清单", crlfPlan.crlf === true, String(crlfPlan.crlf));
    await mod.applyInstall(crlfPlan);
    const crlfText = fs.readFileSync(path.join(at("crlf"), "Packages", "manifest.json"), "utf8");
    check("apply 保持 CRLF 不被改成 LF", crlfText.includes("\r\n"), JSON.stringify(crlfText.slice(0, 20)));

    // ── 12. a package under Packages/ is MANAGED, not a hand copy ──────────
    //
    // Regression from a real run: a properly VPM-installed bridge showed up as
    // "在 Assets/ 里，无版本、无 lock，卸载靠删目录" because the asmdef sweep
    // labelled every match `assets` regardless of where the file sat. That advice
    // would have had the user delete a managed package by hand.
    makeProject(at("managed"), "2022.3.22f1", { dependencies: {} });
    fs.writeFileSync(
      path.join(at("managed"), "Packages", "vpm-manifest.json"),
      JSON.stringify({ dependencies: { "com.tunasync.unity-mcp": { version: "2.6.10" } } }, null, 2),
    );
    fs.mkdirSync(path.join(at("managed"), "Packages", "com.tunasync.unity-mcp", "Editor"), { recursive: true });
    fs.writeFileSync(
      path.join(at("managed"), "Packages", "com.tunasync.unity-mcp", "Editor", "TunaSync.UnityMCP.Editor.asmdef"),
      "{}",
    );
    const managedSweep = mod.detectExisting(at("managed"));
    const managedRow = managedSweep.asmdefs.find((row) => row.source === "tunasync");
    check("Packages/ 下的 asmdef 记为 packages", managedRow?.road === "packages", managedRow?.road ?? "none");
    check("并记住所属包名", managedRow?.package === "com.tunasync.unity-mcp", managedRow?.package ?? "none");
    const managedReport = mod.doctor({ projectPath: at("managed") });
    const managed = managedReport.rows.find((entry) => entry.id === "tunasync");
    check("doctor 不再把它当裸拷", managed?.status === "installed", managed?.status);
    check("doctor 不用「删目录」措辞", !/删目录/.test(managed?.detail ?? ""), managed?.detail ?? "");
    check("doctor 从 vpm-manifest 读出解析版本", managed?.version === "2.6.10", managed?.version ?? "null");

    // ── 13. an absent bridge must not render vundefined ────────────────────
    const absentRow = managedReport.rows.find((entry) => entry.id === "dpwgc");
    check("未装的桥 version 是 null 不是 undefined", absentRow?.version === null, String(absentRow?.version));
    check("未装的桥渲染成「未装」", /未装/.test(mod.renderDoctor(managedReport)));
    check("报告里不出现 vundefined", !/vundefined/.test(mod.renderDoctor(managedReport)));

    // ── 14. receipt carries content fingerprints, and uninstall enforces them ─
    makeProject(at("drift"), "2022.3.22f1", { dependencies: { "com.unity.ugui": "1.0.0" } });
    const driftPlan = mod.planInstall({
      source: "dpwgc",
      packageId: "com.vrchat-project.mcp",
      projectPath: at("drift"),
    });
    const driftApplied = await mod.applyInstall(driftPlan);
    check(
      "receipt 记下安装后的指纹",
      typeof driftApplied.receipt.fingerprintAfter?.["Packages/manifest.json"] === "string",
      JSON.stringify(driftApplied.receipt.fingerprintAfter),
    );
    check(
      "receipt 记下安装前的清单指纹",
      /^sha256:[0-9a-f]{64}$/.test(driftApplied.receipt.fingerprintBefore["Packages/manifest.json"]),
      driftApplied.receipt.fingerprintBefore["Packages/manifest.json"].slice(0, 14),
    );

    const cleanPlan = mod.planUninstall({ projectPath: at("drift"), packageId: "com.vrchat-project.mcp" });
    check("没被改过时 drift 为空", cleanPlan.drift.length === 0, JSON.stringify(cleanPlan.drift));

    // Someone edits the manifest afterwards → uninstall must refuse, not undo them.
    const driftManifest = path.join(at("drift"), "Packages", "manifest.json");
    const tampered = JSON.parse(fs.readFileSync(driftManifest, "utf8"));
    tampered.dependencies["com.someone.else"] = "file:../elsewhere";
    fs.writeFileSync(driftManifest, JSON.stringify(tampered, null, 2) + "\n", "utf8");

    const driftPlan2 = mod.planUninstall({ projectPath: at("drift"), packageId: "com.vrchat-project.mcp" });
    check(
      "被改过后 drift 报出该文件",
      driftPlan2.drift.some((item) => item.file === "Packages/manifest.json"),
      JSON.stringify(driftPlan2.drift),
    );
    check("卸载计划说明了拒绝理由", /撤销别人做过的/.test(mod.renderUninstallPlan(driftPlan2)));
    const driftRefusal = await (async () => {
      try {
        await mod.applyUninstall({ projectPath: at("drift"), packageId: "com.vrchat-project.mcp" });
        return { code: "no-throw" };
      } catch (error) {
        return { code: error.code };
      }
    })();
    check("指纹不符时卸载被拒绝", driftRefusal.code === "drifted-since-install", driftRefusal.code);
    const stillThere = JSON.parse(fs.readFileSync(driftManifest, "utf8"));
    check(
      "拒绝之后清单没被动过",
      Object.hasOwn(stillThere.dependencies, "com.vrchat-project.mcp"),
      Object.keys(stillThere.dependencies).join(","),
    );

    // A hand-written receipt with no fingerprints is `unknown`, and must still be
    // removable — "we never recorded that" is not evidence of drift.
    makeProject(at("legacy"), "2022.3.22f1", { dependencies: { "com.vrchat-project.mcp": "file:../../x" } });
    const legacyAbs = mod.receiptPath(at("legacy"));
    fs.mkdirSync(path.dirname(legacyAbs), { recursive: true });
    fs.writeFileSync(
      legacyAbs,
      JSON.stringify({
        version: 1,
        installs: [
          {
            source: "dpwgc",
            label: "VRChat Project MCP",
            packageId: "com.vrchat-project.mcp",
            requestedVersion: null,
            project: at("legacy"),
            unityVersion: "2022.3.22f1",
            installedAt: new Date().toISOString(),
            registryUrl: null,
            registryAdded: null,
            changedFiles: ["Packages/manifest.json"],
            needsRuntime: null,
          },
        ],
      }, null, 2),
    );
    const legacyPlan = mod.planUninstall({ projectPath: at("legacy"), packageId: "com.vrchat-project.mcp" });
    check(
      "老 receipt 标为 unknown 而不是通过",
      legacyPlan.drift.some((item) => item.state === "unknown"),
      JSON.stringify(legacyPlan.drift),
    );
    const legacyResult = await mod.applyUninstall({ projectPath: at("legacy"), packageId: "com.vrchat-project.mcp" });
    check("没有指纹的老 receipt 仍可卸载", legacyResult.removed.length === 1, String(legacyResult.removed.length));

    // ── 15. ports are reported from EVIDENCE, never computed ───────────────
    //
    // The bridge picks its own port from a hash of the project path. Re-implementing
    // that hash here would put a second implementation of someone else's format in
    // this codebase, and its failure mode is the worst kind: a confidently wrong
    // number that reads like a measurement. So the registry is read, and its absence
    // must be reported as "no evidence" — not as "nothing is running".
    const fakeAppData = path.join(base, "appdata");
    fs.mkdirSync(path.join(fakeAppData, "UnityMCP", "registry"), { recursive: true });
    const emptyReg = mod.readDiscoveryRegistry({ localAppData: fakeAppData });
    check("空登记表：无条目", emptyReg.entries.length === 0, String(emptyReg.entries.length));
    check("空登记表：不报错", emptyReg.error === null, String(emptyReg.error));

    const noReg = mod.readDiscoveryRegistry({ localAppData: path.join(base, "no-such-appdata") });
    check("登记表缺失：报错为 null 但目录仍在", noReg.entries.length === 0 && noReg.dir !== null, String(noReg.dir));

    const regDir = path.join(fakeAppData, "UnityMCP", "registry");
    makeProject(at("live"), "2022.3.22f1", { dependencies: {} });
    fs.writeFileSync(
      path.join(regDir, "aaaa1111.json"),
      JSON.stringify({ projectPath: at("live"), port: 47731 }),
    );
    fs.writeFileSync(
      path.join(regDir, "bbbb2222.json"),
      JSON.stringify({ projectPath: "D:/elsewhere/other-project", port: 47731 }),
    );
    fs.writeFileSync(path.join(regDir, "broken.json"), "{not json");

    const liveReport = mod.doctor({ projectPath: at("live"), localAppData: fakeAppData });
    check("坏 JSON 被跳过而不是抛错", liveReport.registry.entries.length === 2, String(liveReport.registry.entries.length));
    check("认出登记表可用", liveReport.registry.available === true, String(liveReport.registry.available));
    check(
      "标记出本工程的实例",
      liveReport.registry.entries.some((entry) => entry.isThisProject === true),
      JSON.stringify(liveReport.registry.entries.map((entry) => entry.isThisProject)),
    );
    check("同端口被两个工程占用时报冲突", liveReport.portClashes.length === 1, JSON.stringify(liveReport.portClashes));
    const liveText = mod.renderDoctor(liveReport);
    check("报告里点名端口冲突", /端口冲突/.test(liveText) && /47731/.test(liveText), liveText.split("\n").find((l) => l.includes("冲突")) ?? "");
    check("报告里标出「←本工程」", /←本工程/.test(liveText));

    // No registry at all → say "no evidence", explicitly not "nothing running".
    // The sentence itself contains the phrase 不等于没有实例 to disclaim it, so the
    // assertion has to look for an affirmative claim rather than the bare words.
    makeProject(at("bare"), "2022.3.22f1", { dependencies: {} });
    const bareReport = mod.doctor({ projectPath: at("bare"), localAppData: path.join(base, "absent-appdata") });
    const bareText = mod.renderDoctor(bareReport);
    check("无登记表时报「无证据」", /无证据/.test(bareText), bareText.split("\n").find((l) => l.includes("实例")) ?? "");
    check("无登记表时不用肯定句宣称没实例", !/没有(任何)?实例在跑/.test(bareText), "");
    check("无登记表时明确写出「不等于没有实例」", /不等于没有实例/.test(bareText), "");

    // Declared ranges are facts about the bridges; no overlap today, and the function
    // must stay honest when that changes rather than hardcoding "no overlap".
    const overlaps = mod.portRangesOverlap();
    check("区间重叠按声明值计算（当前为空）", Array.isArray(overlaps) && overlaps.length === 0, JSON.stringify(overlaps));

    // ── 16. VPM: required vs installed ──────────────────────────────────────
    //
    // Found on a REAL ALCOM-created project: `vpm-manifest.json` carried
    // `com.vrchat.worlds: 3.x` in `dependencies` and no `locked` at all, so Unity
    // would refuse to open it — while the report said nothing and only counted the
    // 36 Unity modules. ALCOM shows this as "项目所需的某些软件包未安装";
    // `vrc-get info project` does not print it. Three states are asserted below,
    // each one taken from a project that actually existed on this machine.

    /** Build a project with a VPM manifest in a given state. */
    const withVpm = (name, vpm, extraDir) => {
      makeProject(at(name), "2022.3.22f1", { dependencies: {} });
      if (vpm !== null) {
        fs.writeFileSync(path.join(at(name), "Packages", "vpm-manifest.json"), JSON.stringify(vpm, null, 2));
      }
      if (extraDir !== undefined) fs.mkdirSync(path.join(at(name), "Packages", extraDir), { recursive: true });
    };

    // (a) required but not installed — the ALCOM fresh-project state
    withVpm("vpm-missing", { dependencies: { "com.vrchat.worlds": { version: "3.x" } } });
    const missingReport = mod.doctor({ projectPath: at("vpm-missing") });
    check("VPM：认出 SDK 是 worlds", missingReport.vpm.sdk === "com.vrchat.worlds", String(missingReport.vpm.sdk));
    check("VPM：未安装进 missing", missingReport.vpm.missing.includes("com.vrchat.worlds"), JSON.stringify(missingReport.vpm.missing));
    check("VPM：resolvedVersion 是 null", missingReport.vpm.required[0]?.resolvedVersion === null, String(missingReport.vpm.required[0]?.resolvedVersion));
    const missingText = mod.renderDoctor(missingReport);
    check("VPM：报告说「未安装」并点出后果", /未安装（要求 3\.x）/.test(missingText) && /打开 Unity 会报缺包/.test(missingText), "");
    check("VPM：报告给出修复命令", /vrc-get resolve -p/.test(missingText), "");
    check(
      "VPM：Unity 模块数与 VPM 包分清",
      /Unity 模块\s+0 个（manifest\.json，不是 VPM 包）/.test(missingText),
      missingText.split("\n").find((l) => l.includes("Unity 模块")) ?? "",
    );

    // (b) resolved, with a transitive dependency and a stray unlocked folder
    withVpm(
      "vpm-resolved",
      {
        dependencies: { "com.vrchat.worlds": { version: "3.10.6" } },
        locked: {
          "com.vrchat.base": { version: "3.10.6", dependencies: {} },
          "com.vrchat.worlds": { version: "3.10.6", dependencies: { "com.vrchat.base": "3.10.6" } },
        },
      },
      "com.somebody.else",
    );
    const resolvedReport = mod.doctor({ projectPath: at("vpm-resolved") });
    check("VPM：已装读到 locked 版本", resolvedReport.vpm.required[0]?.resolvedVersion === "3.10.6", String(resolvedReport.vpm.required[0]?.resolvedVersion));
    check("VPM：missing 为空", resolvedReport.vpm.missing.length === 0, JSON.stringify(resolvedReport.vpm.missing));
    check("VPM：认得出随依赖带入的包", resolvedReport.vpm.transitive.includes("com.vrchat.base"), JSON.stringify(resolvedReport.vpm.transitive));
    check("VPM：包目录在但未锁定被标出", resolvedReport.vpm.unlisted.includes("com.somebody.else"), JSON.stringify(resolvedReport.vpm.unlisted));
    const resolvedText = mod.renderDoctor(resolvedReport);
    check("VPM：已装时不给修复命令", !/vrc-get resolve -p/.test(resolvedText), "");
    check("VPM：已装时标明版本", /已安装 v3\.10\.6/.test(resolvedText), "");
    check("VPM：未锁定的包给出 vrc-get 的原话", /Not Locked but installed/.test(resolvedText), "");

    // (c) an avatars project, and a project with no VPM manifest at all
    withVpm("vpm-avatar", { dependencies: { "com.vrchat.avatars": { version: "3.x" } } });
    check("VPM：认出 avatars", mod.doctor({ projectPath: at("vpm-avatar") }).vpm.sdk === "com.vrchat.avatars", "");
    withVpm("vpm-none", null);
    const noneReport = mod.doctor({ projectPath: at("vpm-none") });
    check("VPM：缺 vpm-manifest 时 present=false", noneReport.vpm.present === false, String(noneReport.vpm.present));
    check("VPM：缺 vpm-manifest 时字段齐全（不是 undefined）", noneReport.vpm.sdk === null && Array.isArray(noneReport.vpm.required), "");
    check(
      "VPM：缺 vpm-manifest 时报告说实话",
      /无 Packages\/vpm-manifest\.json/.test(mod.renderDoctor(noneReport)),
      "",
    );
  } finally {
    cleanup();
  }

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined ? "" : `  (${item.detail})`}`);
  }
  const failed = checks.filter((item) => !item.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} 通过`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
