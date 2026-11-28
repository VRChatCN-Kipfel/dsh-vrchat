/**
 * Put this plugin's `bin` directory in front of the HOST PROCESS PATH — never the
 * user's global environment.
 *
 * WHY NOT THE GLOBAL ENVIRONMENT: writing `HKCU\Environment\Path` or calling
 * `setx` is a machine-wide change that outlives the session, needs no consent, and
 * fails in ways that are genuinely hard to trace ("why is my terminal using a tool
 * I never installed?"). This plugin should not be the reason someone's PATH drifts.
 *
 * WHY NOT JUST USE ABSOLUTE PATHS: because the agent writes `vrc-get install …` in a
 * shell, and every caller would have to know where we put the binary. Prepending to
 * the host's own `process.env.Path` means every child the Host spawns — including
 * the agent's shell — resolves `vrc-get` without knowing anything.
 *
 * WHY THAT IS SAFE ENOUGH: the change lives in this process and dies with it. It
 * cannot leak to a new terminal, another app, or a reboot.
 *
 * THE TRAP THIS MODULE EXISTS TO AVOID: on Windows, `process.env` is case-insensitive
 * (`PATH` and `Path` are the same slot — verified), so there is no "two PATH keys,
 * only one of them works" bug. But there IS a subtler one: a second prepend of the
 * same directory silently produces `bin;bin;...` and a third produces `bin;bin;bin`.
 * That looks harmless and is not — the effective PATH grows with every plugin
 * reload, and `isPrepended` stops being able to answer "did I do this".
 *
 * AND THE REPORTING RULE: prepending makes OUR copy win, which means a system copy
 * that has a different version becomes invisible to anything that just asks
 * `where vrc-get`. So `describeToolResolution()` reports BOTH, with which one is
 * actually in effect. A tool that only reports the one it shadowed would be lying by
 * omission, in the same way as reporting "not installed" for something it could not
 * read.
 */
import fs from "node:fs";
import path from "node:path";

/** The marker comment is not stored anywhere — the state IS the PATH entry. */

/**
 * Is a path already listed in an environment PATH string?
 *
 * Comparison is Windows-aware: separators normalise, trailing separators drop, and
 * on Windows the comparison is case-insensitive (the filesystem is).
 */
export function pathListIncludes(pathList, dir, platform = process.platform) {
  if (typeof pathList !== "string" || typeof dir !== "string" || dir.length === 0) return false;
  const want = normalise(dir, platform);
  return pathList
    .split(path.delimiter)
    .filter((entry) => entry.trim().length > 0)
    .some((entry) => normalise(entry, platform) === want);
}

/** Normalise for comparison only — never for use as a real path. */
export function normalise(value, platform = process.platform) {
  let out = String(value).trim().replace(/[\\/]+/g, "/").replace(/\/+$/, "");
  if (platform === "win32") out = out.toLowerCase();
  return out;
}

/**
 * Which environment key carries PATH on this platform?
 *
 * `process.env` on Windows is case-insensitive, so reading any casing works. Writing
 * is the part that matters: assigning `PATH` when the existing key is `Path` updates
 * the same slot (verified — the key count stays at 1), so callers may use either.
 * What we must NOT do is assume a specific casing exists.
 */
export function pathKey(env) {
  const found = Object.keys(env).find((key) => /^path$/i.test(key));
  return found ?? (process.platform === "win32" ? "Path" : "PATH");
}

/**
 * Prepend a directory to the host process PATH.
 *
 * Refuses to prepend a directory that does not exist, or that does not contain the
 * expected executable: putting a phantom entry at the front of PATH makes every
 * later "not found" harder to diagnose, and the phantom outlives the mistake.
 *
 * @param options - `{ dir, exe, env, platform }`. `exe` is optional; when given, the
 *   directory is only prepended if that file is actually there.
 * @returns `{ added, reason, dir, key }` — `added: false` is not an error, it means
 *   "nothing needed doing or nothing could be done", with `reason` saying which.
 */
export function prependToHostPath(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dir = options.dir;

  if (typeof dir !== "string" || dir.length === 0) {
    return { added: false, reason: "no-dir", dir: null, key: null };
  }

  let stats = null;
  try {
    stats = fs.statSync(dir);
  } catch {
    return { added: false, reason: "dir-missing", dir, key: null };
  }
  if (!stats.isDirectory()) return { added: false, reason: "not-a-directory", dir, key: null };

  if (typeof options.exe === "string" && options.exe.length > 0) {
    try {
      if (!fs.statSync(path.join(dir, options.exe)).isFile()) {
        return { added: false, reason: "exe-missing", dir, key: null };
      }
    } catch {
      return { added: false, reason: "exe-missing", dir, key: null };
    }
  }

  const key = pathKey(env);
  const current = env[key] ?? "";
  if (pathListIncludes(current, dir, platform)) {
    return { added: false, reason: "already-present", dir, key };
  }

  // Prepending (not appending) is the point: our copy wins, so the agent's bare
  // `vrc-get` reaches the binary this plugin manages.
  env[key] = current.length === 0 ? dir : `${dir}${path.delimiter}${current}`;
  return { added: true, reason: "prepended", dir, key };
}

/**
 * Remove a directory from the host process PATH.
 *
 * Only removes exact matches (Windows-aware). Used on uninstall and when the plugin
 * swaps to a different bin directory — leaving a stale entry in front would send
 * every later `vrc-get` to a directory nobody is maintaining any more.
 *
 * @returns `{ removed, count, dir, key }`
 */
export function removeFromHostPath(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dir = options.dir;

  if (typeof dir !== "string" || dir.length === 0) {
    return { removed: false, count: 0, dir: null, key: null };
  }

  const key = pathKey(env);
  const current = env[key];
  if (typeof current !== "string" || current.length === 0) {
    return { removed: false, count: 0, dir, key };
  }

  const want = normalise(dir, platform);
  const kept = [];
  let count = 0;
  for (const entry of current.split(path.delimiter)) {
    if (entry.trim().length === 0) continue;
    if (normalise(entry, platform) === want) {
      count++;
      continue;
    }
    kept.push(entry);
  }

  if (count === 0) return { removed: false, count: 0, dir, key };

  env[key] = kept.join(path.delimiter);
  return { removed: true, count, dir, key };
}

/**
 * Is this directory currently in effect, and where does it sit?
 *
 * `position` matters: an entry that is present but buried behind a system directory
 * does not actually win the lookup, so "it is in PATH" and "it is the one being used"
 * are different facts.
 */
export function describeHostPathEntry(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const dir = options.dir;
  const key = pathKey(env);
  const current = env[key] ?? "";

  if (typeof dir !== "string" || dir.length === 0) {
    return { present: false, position: null, index: null, key };
  }
  const want = normalise(dir, platform);
  const entries = current.split(path.delimiter).filter((entry) => entry.trim().length > 0);
  for (let index = 0; index < entries.length; index++) {
    if (normalise(entries[index], platform) === want) {
      return {
        present: true,
        index,
        position: index === 0 ? "front" : "behind",
        aheadOf: index === 0 ? [] : entries.slice(0, index),
        key,
      };
    }
  }
  return { present: false, position: null, index: null, key };
}

/**
 * Every copy of one executable that PATH can reach, in lookup order.
 *
 * WHY THIS EXISTS: after prepending, asking "where is vrc-get" answers with ours and
 * silently omits the system copy. That omission is the problem — a version skew
 * becomes invisible, and the user's own `vrc-get --version` in a terminal disagrees
 * with what the agent reports. Both facts belong in the answer.
 *
 * @param options - `{ exe, env, platform, stat? }`. `stat` is injectable for tests.
 * @returns `[{ path, dir, index }]` in PATH order.
 */
export function findOnPath(options = {}) {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exe = options.exe;
  const stat = options.stat ?? ((p) => fs.statSync(p));
  const candidates = [];
  if (typeof exe !== "string" || exe.length === 0) return candidates;

  const key = pathKey(env);
  const entries = String(env[key] ?? "")
    .split(path.delimiter)
    .filter((entry) => entry.trim().length > 0);

  // On Windows an executable is found by bare name too (`PATHEXT`), so both spellings
  // are probed rather than only the `.exe` one.
  const names = platform === "win32" ? [exe, `${exe}.exe`] : [exe];

  for (let index = 0; index < entries.length; index++) {
    for (const name of names) {
      const full = path.join(entries[index], name);
      try {
        if (stat(full).isFile()) {
          candidates.push({ path: full, dir: entries[index], index });
          break; // one hit per directory is enough
        }
      } catch {
        // Not in this directory.
      }
    }
  }
  return candidates;
}

/**
 * Render a tool-resolution block. Used by `tools/host-path-selftest.cjs`; the settings
 * panel and `vcc_status` use `renderDetection` in `lib/vrcget.js`, which knows about the
 * `LINK:` vs `PATH:` split.
 *
 * SAME SPLIT APPLIES HERE. `entries` is the whole process PATH, which contains our own
 * `bin` directory because `prependToHostPath` put it there. Reporting that entry under a
 * generic list would present a process-scoped, self-inserted link back as something the
 * environment provides — so ours is filtered out and printed on its own `LINK:` line.
 */
export function renderToolResolution(options = {}) {
  const exe = options.exe;
  const ours = options.ours;
  const entries = options.entries ?? [];
  const lines = [];
  const isOurs = (entry) => relations(entry, ours);
  const external = entries.filter((entry) => !isOurs(entry));

  if (external.length === 0) {
    lines.push(`${exe}: 环境缺失（查过 ${options.checkedDirs ?? "?"} 个目录）`);
  } else {
    for (const entry of external) lines.push(`PATH: ${entry.path}  由外部环境管理`);
  }

  if (ours !== undefined) {
    // A caller that passes `ours` is describing a copy this plugin owns; `entries` may or
    // may not contain it, and either way it belongs on the LINK: line.
    const own = entries.find(isOurs);
    lines.push(`LINK: ${own?.path ?? ours}  由 dsh-vrchat 管理`);
  }

  if (external.length > 1) lines.push(`⚠ PATH 多重生效（首条优先）`);
  return lines.join("\n");
}

/** Windows-aware "is this entry our directory?" comparison. */
function relations(entry, ours) {
  if (typeof ours !== "string" || ours.length === 0) return false;
  return path.resolve(entry.dir) === path.resolve(ours);
}
