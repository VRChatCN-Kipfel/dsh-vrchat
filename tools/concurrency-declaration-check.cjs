/**
 * Guard: every declared `isConcurrencySafe` / `timeoutMs` must be a real decision,
 * not decoration.
 *
 * WHY THIS EXISTS: `dsh-tools` fails CLOSED — a tool with no `isConcurrencySafe`
 * is scheduled `exclusive`, and a classifier that returns anything but an exact
 * `true` is also treated as exclusive. So declaring the wrong thing is worse than
 * declaring nothing: it silently serialises calls the author believed were
 * parallel, and there is no error to notice.
 *
 * What this asserts:
 *   1. every read-only tool declares concurrency safety
 *   2. no writing tool declares an unconditional `true`
 *   3. `timeoutMs` is only declared where the handler actually honours `exec.signal`
 *
 * Usage: node tools/concurrency-declaration-check.cjs
 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const source = fs.readFileSync(path.join(root, "index.js"), "utf8");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

/** Per-tool block, same split the dependency check uses. */
function toolBlocks(text) {
  const markers = [...text.matchAll(/^      name: "((?:vrchat_kb|install_mcp)[a-z_]*)",$/gmu)];
  const blocks = new Map();
  for (let index = 0; index < markers.length; index++) {
    const start = markers[index].index;
    const next = index + 1 < markers.length ? markers[index + 1].index : text.indexOf("commands.register(", start);
    blocks.set(markers[index][1], text.slice(start, next === -1 ? undefined : next));
  }
  return blocks;
}

const blocks = toolBlocks(source);

// Which tools touch the disk or another process' state. Anything here must NOT
// claim unconditional parallel safety.
const WRITERS = {
  vrchat_kb_project_new: "创建工程目录与文件",
  install_mcp: "改 Packages/manifest.json、调 vrc-get、写 receipt",
};

const READ_ONLY = [
  "vrchat_kb",
  "vrchat_kb_grep",
  "vrchat_kb_read",
  "vrchat_kb_api",
  "vrchat_kb_filter",
  "vrchat_kb_list",
  "vrchat_kb_scan",
  "vrchat_kb_unity",
];

for (const tool of READ_ONLY) {
  const block = blocks.get(tool);
  check(`${tool} 存在`, block !== undefined);
  if (block === undefined) continue;
  check(
    `${tool} 声明了并发安全`,
    /isConcurrencySafe:\s*\(\)\s*=>\s*true/.test(block),
    block.match(/isConcurrencySafe:.+/)?.[0] ?? "未声明 → 会被 fail-closed 判成 exclusive",
  );
}

for (const [tool, why] of Object.entries(WRITERS)) {
  const block = blocks.get(tool);
  check(`${tool} 存在`, block !== undefined);
  if (block === undefined) continue;
  // An unconditional `() => true` on a writer is the dangerous case: two calls
  // could run at once against the same manifest.
  check(
    `${tool} 没有无条件并行声明（${why}）`,
    !/isConcurrencySafe:\s*\(\)\s*=>\s*true/.test(block),
    block.match(/isConcurrencySafe:.+/)?.[0] ?? "未声明 → exclusive（正确）",
  );
}

// install_mcp may still be parallel for its two read-only actions, but only via an
// argument predicate — never unconditionally.
const installBlock = blocks.get("install_mcp") ?? "";
check(
  "install_mcp 的并行声明按 action 收窄",
  /isConcurrencySafe:\s*\(args\)\s*=>/.test(installBlock) && /args\?\.action/.test(installBlock),
  installBlock.match(/isConcurrencySafe:.+/)?.[0] ?? "无谓词",
);

// `.timeoutMs` on a tool is a promise to honour `exec.signal`. Assert it is only
// declared on a tool whose code path actually wires a signal to a cancellation.
const timeoutTools = [...blocks.entries()]
  .filter(([, block]) => /\n      timeoutMs:\s*\d+/.test(block))
  .map(([tool]) => tool);
check("timeoutMs 只声明在少数工具上", timeoutTools.length <= 2, timeoutTools.join(", ") || "none");

for (const tool of timeoutTools) {
  const block = blocks.get(tool) ?? "";
  // Either the block forwards the signal itself, or the lib it calls does.
  // `install_mcp` is the second shape: `runVrcGet` listens on the signal and
  // kills the child, and the handler passes `exec.signal` through.
  check(
    `${tool} 会转发 exec.signal`,
    /exec\.signal/.test(block) || /signal:\s*exec\?\.signal/.test(block),
    `${(block.match(/exec\.signal/g) ?? []).length} 处`,
  );
  check(`${tool} 的 handler 是 async`, /async execute\(/.test(block));
}

// The runner that replaced `spawnSync` must still be a NON-blocking child, or the
// timeout above goes back to being decorative.
const lib = fs.readFileSync(path.join(root, "lib", "mcp-install.js"), "utf8");
// Strip comments first: the doc block legitimately NAMES `spawnSync` to explain why
// it was replaced, and a bare grep would fail on that explanation forever.
const libCode = lib.replace(/^\s*\*.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
check("mcp-install 代码里不再有 spawnSync", !/spawnSync/.test(libCode), libCode.match(/spawnSync[\s\S]{0,20}/)?.[0] ?? "");
check("mcp-install 用异步 spawn", /from "node:child_process"/.test(lib) && /spawn\("vrc-get"/.test(lib));
check("runVrcGet 监听 signal 并 kill", /addEventListener\?\.?\("abort"/.test(lib) && /child\.kill\(\)/.test(lib));
check("runVrcGet 把 signal 接到 vrc-get 子进程", /runVrcGet\([\s\S]*?,\s*signal\)/.test(lib));

// The helper that made the timeout defensible must still kill the child on abort —
// if someone rewrites it to ignore the signal, the declaration above becomes a lie.
// `signal?.addEventListener?.(...)` is the real spelling on this codebase (the
// optional-call form), so the pattern allows both `?.` and `.`.
const helper = /function runPwshJson\(([\s\S]*?)\n}/.exec(source);
check("runPwshJson 存在", helper !== null);
if (helper !== null) {
  check("runPwshJson 监听 abort", /addEventListener\?\.?\("abort"/.test(helper[1]), helper[1].match(/addEventListener[\s\S]{0,24}/)?.[0]?.trim());
  check("runPwshJson 在 abort 时 kill 子进程", /child\.kill\(\)/.test(helper[1]));
}

for (const item of checks) {
  console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined ? "" : `  (${item.detail})`}`);
}
const failed = checks.filter((item) => !item.ok);
console.log("");
console.log(failed.length === 0 ? `全部 ${checks.length} 条通过` : `${failed.length} / ${checks.length} 条未通过`);
if (failed.length > 0) process.exitCode = 1;
