/**
 * Drive the REAL `install_mcp` handler and assert on the filesystem.
 *
 * The lib self-test proves `planInstall` / `applyInstall` behave; this proves the
 * WIRING: that the registered tool surfaces the plan, refuses to write on the first
 * call of a turn, honours `dryRun`, and reports refusal codes instead of throwing.
 *
 * Uses the same stub-the-imports trick as `probe-project-new.cjs`, because the two
 * host packages (`schemastery`, `dsh-tools`) only exist inside a running DSH.
 *
 * Usage: node tools/probe-install-mcp.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");

function makeContext() {
  const tools = [];
  return {
    tools,
    ctx: {
      logger: { warn: () => {}, info: () => {}, debug: () => {} },
      systemPrompt: { section: () => () => {} },
      tools: { register: (def) => (tools.push(def), () => {}) },
      effect: (fn) => {
        fn();
        return () => {};
      },
      get: () => undefined,
    },
  };
}

async function loadStubbed() {
  const source = fs.readFileSync(path.join(ROOT, "index.js"), "utf8");
  const noop = new Proxy({}, { get: (_t, key) => (key === "default" ? () => noop : () => noop) });
  const patched = source
    .replace(/import z from "@deepseek-ai\/schemastery";/, "const z = globalThis.__z;")
    .replace(/import \{ z as zod \} from "zod";/, "const zod = globalThis.__z;")
    .replace(/import \{ defineTool \} from "@deepseek-ai\/dsh-tools";/, "const defineTool = (d) => d;");
  globalThis.__z = noop;
  const tmp = path.join(ROOT, ".probe-install-mcp.mjs");
  fs.writeFileSync(tmp, patched, "utf8");
  return await import(`${pathToFileURL(tmp).href}?v=${Date.now()}`);
}

/** A project whose only interesting property is that the tool can install into it. */
function makeProject(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.join(dir, "ProjectSettings"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Packages"), { recursive: true });
  fs.mkdirSync(path.join(dir, "Assets"), { recursive: true });
  fs.writeFileSync(path.join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 2022.3.22f1\n");
  fs.writeFileSync(
    path.join(dir, "Packages", "manifest.json"),
    JSON.stringify({ dependencies: { "com.unity.ugui": "1.0.0" } }, null, 2) + "\n",
  );
}

async function main() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  const mod = await loadStubbed();
  const harness = makeContext();
  mod.apply(harness.ctx, { tier: "preset" });

  const tool = harness.tools.find((entry) => entry.name === "install_mcp");
  check("install_mcp 已注册", tool !== undefined);
  if (tool === undefined) return report();

  check("工具声明了 6 个参数", Object.keys(tool.parameters ?? {}).length === 6, Object.keys(tool.parameters ?? {}).join(","));
  check("action 是必填", tool.parameters?.action?.required === true);
  check("projectPath 是必填", tool.parameters?.projectPath?.required === true);
  check("source 不是必填（doctor 用不到）", tool.parameters?.source?.required !== true);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vrchat-mcp-probe-"));
  try {
    const project = path.join(base, "Proj");
    makeProject(project);

    // A stand-in agent with no projection: the friction must still fire exactly once.
    const exec = { agent: undefined, signal: undefined };

    // ── 1. first apply in a turn: no write, a plan comes back instead ───────
    const first = await tool.execute(
      { action: "apply", source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: project },
      exec,
    );
    check("首次 apply 被拦", first.ok === false && first.code === "dry-run-required", first.code);
    check("拦下来时给了计划", /\[plan\]/.test(first.text));
    check("拦下来时说明了下一步", /再调一次/.test(first.text));
    const untouched = JSON.parse(fs.readFileSync(path.join(project, "Packages", "manifest.json"), "utf8"));
    check("首次 apply 真的没写文件", Object.keys(untouched.dependencies).length === 1, Object.keys(untouched.dependencies).join(","));

    // ── 2. explicit dryRun: same plan, still no write, and ok ────────────────
    const dry = await tool.execute(
      { action: "apply", source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: project, dryRun: true },
      exec,
    );
    check("dryRun 返回 ok", dry.ok === true, String(dry.code));
    check("dryRun 标注未改动", /未改动任何文件/.test(dry.text));
    check("dryRun 也没写文件", !fs.existsSync(path.join(project, ".dsh-vrchat")));

    // ── 3. second apply in the same turn goes through ───────────────────────
    const applied = await tool.execute(
      { action: "apply", source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: project },
      exec,
    );
    check("第二轮 apply 放行", applied.ok === true, String(applied.code));
    check("返回改了哪个文件", applied.changedFiles?.includes("Packages/manifest.json"), JSON.stringify(applied.changedFiles));
    check("文本给出下一步", /vrchat_kb_unity/.test(applied.text));
    const after = JSON.parse(fs.readFileSync(path.join(project, "Packages", "manifest.json"), "utf8"));
    check("依赖真的落盘", Object.hasOwn(after.dependencies, "com.vrchat-project.mcp"));

    // ── 4. doctor sees it, and is never gated ───────────────────────────────
    const doc = await tool.execute({ action: "doctor", projectPath: project }, exec);
    check("doctor 不被摩擦门拦", doc.ok === true, String(doc.code));
    check("doctor 报告里认出已装", /VRChat Project MCP/.test(doc.text));
    check("doctor 报告里有 receipt 段", /安装记录/.test(doc.text));

    // ── 5. refusals come back as codes, not thrown errors ───────────────────
    const badSource = await tool.execute(
      { action: "plan", source: "swax", packageId: "com.claude.unity-mcp", projectPath: project },
      exec,
    );
    check("被排除的源返回 code", badSource.ok === false && badSource.code === "source-excluded", badSource.code);

    const already = await tool.execute(
      { action: "plan", source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: project },
      exec,
    );
    check("已装时 plan 报 already-present", already.ok === false && already.code === "already-present", already.code);

    const badAction = await tool.execute({ action: "nope", projectPath: project }, exec);
    check("非法 action 返回 code", badAction.ok === false && badAction.code === "bad-action", badAction.code);

    const badProject = await tool.execute(
      { action: "plan", source: "dpwgc", packageId: "com.vrchat-project.mcp", projectPath: path.join(base, "nope") },
      exec,
    );
    check("不存在的工程返回 code", badProject.ok === false, String(badProject.code));

    // ── 6. uninstall refuses what it did not install, removes what it did ────
    const foreignRemoval = await tool.execute(
      { action: "uninstall", projectPath: project, packageId: "com.unity.ugui" },
      exec,
    );
    check("卸载别人的包被拒绝", foreignRemoval.ok === false && foreignRemoval.code === "not-installed-by-us", foreignRemoval.code);

    const removal = await tool.execute(
      { action: "uninstall", projectPath: project, packageId: "com.vrchat-project.mcp" },
      exec,
    );
    check("卸载自己装的通过", removal.ok === true, String(removal.code));
    const restored = JSON.parse(fs.readFileSync(path.join(project, "Packages", "manifest.json"), "utf8"));
    check("清单回到原始状态", !Object.hasOwn(restored.dependencies, "com.vrchat-project.mcp"));
  } finally {
    // Same reason as probe-project-new.cjs: rmSync on the stub crashes Node 24.9 on
    // Windows with 0xC0000409. The file is gitignored and rewritten each run.
  }

  return report();

  function report() {
    let failed = 0;
    for (const item of checks) {
      if (!item.ok) failed++;
      console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail ? `  (${item.detail})` : ""}`);
    }
    console.log("");
    console.log(failed === 0 ? `全部 ${checks.length} 条通过` : `${failed} / ${checks.length} 条未通过`);
    if (failed > 0) process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("PROBE FAILED:", error?.stack ?? error);
  process.exit(1);
});
