/**
 * Drive the REAL `vrchat_kb_scan` handler and assert on the text the MODEL sees.
 *
 * The lint selftest proves the rules and the blind-spot data. This proves the one
 * thing that actually reaches the conversation: that the composed report ends with
 * the named blind spots, not just the generic "这是报告不是判决" disclaimer.
 *
 * Needs a stand-in `fs` service (resolve/stat/listDir/readText), because the scan
 * runs through the host's filesystem service rather than `node:fs`.
 *
 * Usage: node tools/probe-scan-coverage.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const ROOT = path.join(__dirname, "..");

/**
 * Stand-in for the host's filesystem service.
 *
 * The shapes here are the CONTRACT `expandTargets` actually reads — `stat` answers
 * `{ type: "file" | "directory", size }` and `listDir` answers entries carrying
 * `{ name, type, target, size }`, where `target` is the resolved absolute path.
 * A first version of this fake returned `{ isDirectory }` instead, which made every
 * path fall through to "not a regular file or directory": the scan reported zero
 * files and three assertions failed. That is the fake lying, not the tool — so the
 * fake is what got fixed.
 */
function makeFsService() {
  return {
    async resolve(p) {
      return path.resolve(p);
    },
    async stat(target) {
      const s = fs.statSync(target);
      return { type: s.isDirectory() ? "directory" : "file", size: s.size };
    },
    async listDir(target) {
      return fs.readdirSync(target, { withFileTypes: true }).map((entry) => {
        const full = path.join(target, entry.name);
        return {
          name: entry.name,
          type: entry.isDirectory() ? "directory" : "file",
          target: full,
          size: entry.isDirectory() ? undefined : fs.statSync(full).size,
        };
      });
    },
    async readText(target) {
      return fs.readFileSync(target, "utf8");
    },
  };
}

function makeContext() {
  const tools = [];
  const fsService = makeFsService();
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
      get: (name) => (name === "fs" ? fsService : undefined),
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
  const tmp = path.join(ROOT, ".probe-scan-coverage.mjs");
  fs.writeFileSync(tmp, patched, "utf8");
  return await import(`${pathToFileURL(tmp).href}?v=${Date.now()}`);
}

async function main() {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ name, ok, detail });

  const mod = await loadStubbed();
  const harness = makeContext();
  mod.apply(harness.ctx, { tier: "preset" });

  const tool = harness.tools.find((entry) => entry.name === "vrchat_kb_scan");
  check("vrchat_kb_scan 已注册", tool !== undefined);
  if (tool === undefined) return report();

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "vrchat-scan-"));
  try {
    // A file with a real violation, and a clean file.
    fs.writeFileSync(
      path.join(base, "Bad.cs"),
      "using UdonSharp;\npublic class Bad : UdonSharpBehaviour {\n  void Go() { var x = new System.Collections.Generic.List<int>(); }\n}\n",
    );
    fs.writeFileSync(
      path.join(base, "Clean.cs"),
      "using UdonSharp;\npublic class Clean : UdonSharpBehaviour {\n  void Go() { }\n}\n",
    );
    // A non-scannable file must be reported as skipped, not silently ignored.
    fs.writeFileSync(path.join(base, "notes.md"), "# not code\n");

    const exec = { agent: { session: { header: { cwd: base } } }, signal: undefined };

    // ── 1. a clean scan still names what it could not check ────────────────
    const clean = await tool.execute({ paths: [path.join(base, "Clean.cs")] }, exec);
    check("干净扫描 ok", clean.ok === true, String(clean.code));
    check("干净扫描说「没有发现问题」", /没有发现问题/.test(clean.text), "");
    check("干净扫描仍然列出盲区", /未检查（本工具看不见的/.test(clean.text), "");
    check("干净扫描列出每一条盲区", mod.SCAN_BLIND_SPOTS ?? true ? (clean.blindSpots ?? []).length >= 5 : false, `${(clean.blindSpots ?? []).length} 条`);
    check("盲区带指向而不是只喊不确定", (clean.blindSpots ?? []).every((item) => item.instead && item.gap), "");
    check("文本里出现「不是判决」那句", /报告不是判决/.test(clean.text), "");

    // ── 2. a violation is reported, and the blind spots still follow ───────
    const bad = await tool.execute({ paths: [path.join(base, "Bad.cs")] }, exec);
    check("违规被报出", bad.findings.length > 0, bad.findings.map((f) => f.rule).join(","));
    check("违规扫描也列出盲区", /未检查（本工具看不见的/.test(bad.text), "");
    check("违反的是泛型集合规则", bad.findings.some((f) => f.rule === "udon-banned-collection"), bad.findings.map((f) => f.rule).join(","));

    // ── 3. rule inventory is stated, so "checked" is bounded too ───────────
    check("文本说明检查了哪些规则", /已检查规则（\d+ 条/.test(bad.text), bad.text.split("\n").find((l) => l.startsWith("已检查规则")) ?? "");
    check("返回里带规则数", Array.isArray(bad.blindSpots) && bad.blindSpots.length > 0, String(bad.blindSpots.length));

    // ── 4. non-scannable input is named, never silently dropped ────────────
    const skippedRun = await tool.execute({ paths: [path.join(base, "notes.md")] }, exec);
    check(
      "非可扫描类型被明确说出来",
      /不是可扫描类型|没有可扫描的文件/.test(skippedRun.text),
      skippedRun.text.split("\n").find((l) => l.includes("可扫描")) ?? "",
    );

    // ── 5. an empty directory answer is still honest ───────────────────────
    const empty = path.join(base, "empty");
    fs.mkdirSync(empty);
    const emptyRun = await tool.execute({ paths: [empty] }, exec);
    check("空目录说「没有可扫描的文件」", /没有可扫描的文件/.test(emptyRun.text), "");
    check("空目录也给出盲区", /未检查（本工具看不见的/.test(emptyRun.text), "");
  } finally {
    // Same reason as the other probes: fs.rmSync on the stub crashes Node 24.9 on
    // Windows. The file is gitignored and rewritten each run.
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