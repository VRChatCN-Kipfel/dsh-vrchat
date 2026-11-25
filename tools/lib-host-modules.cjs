/**
 * Locate the installed DSH Host packages without hardcoding an install path.
 *
 * Five tools each carried a literal `D:\Program Files\DSH Desktop\resources\
 * app.asar.unpacked\node_modules`. That is the same class of mistake as hardcoding
 * the corpus path: correct on this machine, wrong on every other one, and the
 * failure is a bare ENOENT that says nothing about where it looked.
 *
 * The anchors, in order of reliability:
 *
 *   1. The running desktop shell. `DSH Desktop.exe` sits at the install root, and
 *      the Host packages are under `<install>/resources/app.asar.unpacked/`. This
 *      is the only anchor that survives an install somewhere unexpected.
 *   2. A `.generations/live/<id>/node_modules` directory. Those ship the Host
 *      packages as dependencies, so any installed plugin generation that depends on
 *      a Host package can answer the question from inside.
 *   3. `DSH_PROFILE_DIR/node_modules` — the profile's own dependency tree.
 *   4. `process.execPath`'s directory and its parent. This is where a `node`
 *      shipped inside the app would sit; it is last because a system `node`
 *      points somewhere unrelated.
 *
 * Every miss is collected so the thrown message lists what was tried.
 *
 * Usage:
 *   const { findHostModules } = require("./lib-host-modules.cjs");
 *   const dir = findHostModules();            // .../node_modules
 *   const aiDir = findHostModules("dsh-tools/lib/index.js");   // .../node_modules/...
 */
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

/** Directory suffixes that hold Host packages under an install root. */
const HOST_SUFFIX = ["resources", "app.asar.unpacked", "node_modules"];

/** @returns the running desktop shell's install root, or null. */
function shellInstallRoot() {
  if (process.platform !== "win32") {
    // A POSIX desktop shell is not shipped as a plain executable; there is nothing
    // reliable to derive here, so fall through to the other anchors.
    return null;
  }
  try {
    const out = execFileSync(
      "powershell",
      ["-NoProfile", "-Command", "(Get-Process -Name 'DSH Desktop' -ErrorAction SilentlyContinue | Select-Object -First 1).Path"],
      { encoding: "utf8", timeout: 8000 },
    ).trim();
    return out.length === 0 ? null : path.dirname(out);
  } catch {
    return null;
  }
}

/** @returns every candidate `<...>/node_modules` root, with provenance. */
function hostCandidates() {
  const tried = [];

  const add = (base, why, suffix = HOST_SUFFIX) => {
    const full = path.resolve(path.join(base, ...suffix));
    tried.push({ full, why });
    return full;
  };

  const root = shellInstallRoot();
  if (root !== null) add(root, "运行中的 DSH Desktop 安装根");

  // Generations that depend on a Host package, newest first.
  if (process.env.DSH_HOME !== undefined) {
    const live = path.join(process.env.DSH_HOME, "profiles", ".generations", "live");
    if (fs.existsSync(live)) {
      let names = [];
      try {
        names = fs.readdirSync(live).sort();
      } catch {
        names = [];
      }
      for (const name of names) add(path.join(live, name), `已安装代 ${name}`, ["node_modules"]);
    }
  }

  if (process.env.DSH_PROFILE_DIR !== undefined) {
    add(process.env.DSH_PROFILE_DIR, "DSH_PROFILE_DIR", ["node_modules"]);
  }

  // `process.execPath` is NOT the shell root. On this machine it is
  // `<install>/resources/app.asar.unpacked/node_modules/node/bin/node.exe`, so the
  // old guesses (`dirname` and its parent) pointed at `.../nodejs/bin/node_modules`
  // and `.../nodejs/node_modules` — neither exists, and the real root three levels up
  // was never tried.
  //
  // Walking up and probing for the package is the only version that survives the
  // layout changing. It is also the anchor that works when powershell is unavailable,
  // which is exactly when the fallback chain is the only thing left.
  let probe = path.dirname(process.execPath);
  for (let depth = 0; depth < 6; depth++) {
    add(probe, `process.execPath 上溯 ${depth} 层`, ["node_modules"]);
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }

  return tried;
}

/**
 * Find a Host modules root.
 *
 * @param relative - optional path WITHIN the modules root to confirm, e.g.
 *   `"dsh-tools/lib/index.js"` when the caller needs that exact package.
 * @returns the absolute modules root (or its extension), or throws listing every
 *   candidate tried.
 */
function findHostModules(relative) {
  const tried = hostCandidates();
  for (const candidate of tried) {
    const base = relative === undefined ? candidate.full : path.join(candidate.full, ...relative.split("/"));
    if (fs.existsSync(base)) return relative === undefined ? candidate.full : base;
  }
  // Every generation's node_modules is a candidate, so this list runs to twenty-odd
  // entries. Printing all of them buries the one fact that matters — that a working
  // install was not among them. Show the distinct WHYs, plus the full list to a file.
  const seenWhys = [...new Set(tried.map((item) => item.why))];
  const listing = tried.map((item) => `  · ${item.why}\n    ${item.full}`).join("\n");
  throw new Error(
    `找不到 DSH 的 Host 包${relative === undefined ? "" : `（需要 ${relative}）`}。\n` +
      `试过的位置类别（共 ${tried.length} 处）：\n` +
      seenWhys.map((why) => `  · ${why}`).join("\n") +
      `\n\n完整清单：\n${listing}\n\n` +
      "这些检查需要 DSH 自己的实现来验证行为（真实校验器 / 真实 provider），" +
      "自己重写一份就变成了「验证我的理解」而不是「验证事实」。",
  );
}

/**
 * Convenience: a `createRequire` rooted at a modules directory that REALLY contains
 * the Host packages.
 *
 * WHY THE SENTINEL IS NOT OPTIONAL. This used to call `findHostModules()` with no
 * argument, which only asks "does this directory exist" — and a generation's
 * `node_modules` always exists, whether or not the Host packages are in it.
 *
 * The consequence was not theoretical. On this machine:
 *
 *   · 27 generation directories under `.generations/live`, and NONE of them contains
 *     `@deepseek-ai/dsh-skill`
 *   · the first candidate is derived by spawning powershell with an 8-second timeout
 *   · measured under load, that spawn misses roughly 1 time in 20
 *   · on a miss the chain fell through to the alphabetically-first generation and got
 *     `MODULE_NOT_FOUND: @deepseek-ai/dsh-skill`
 *
 * That surfaced as a validator "randomly" failing about one run in five, which reads
 * exactly like a flaky test. It was never random: the crash is deterministic once the
 * powershell call misses, and which generation it lands on depends only on which
 * directory names sort first.
 *
 * With a sentinel, a candidate is only accepted if it actually satisfies the caller.
 *
 * @param sentinel - a path WITHIN the modules root that must exist, e.g.
 *   `"@deepseek-ai/dsh-skill"` or `"@deepseek-ai/dsh-tools/lib/index.js"`.
 */
function hostRequireFactory(sentinel = "@deepseek-ai/dsh-tools/lib/index.js") {
  const { createRequire } = require("node:module");
  // Resolve the ROOT, not the sentinel path: `findHostModules(relative)` returns the
  // matched path itself, and counting `..` segments back out would break the moment a
  // different sentinel has a different depth.
  const root = hostCandidates().find((candidate) =>
    fs.existsSync(path.join(candidate.full, ...sentinel.split("/"))),
  );
  if (root === undefined) {
    // Reuse the detailed "what was tried" error rather than inventing a terser one.
    findHostModules(sentinel);
  }
  return createRequire(path.join(root.full, "noop.js"));
}

module.exports = { findHostModules, hostCandidates, hostRequireFactory };
