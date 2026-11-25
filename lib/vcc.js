/**
 * What this machine's VRChat package tooling looks like — read-only, and only
 * what can be read.
 *
 * THREE RULES, and they are the whole design:
 *
 *   1. **No permission probing.** This module never tries to find out whether it is
 *      "allowed" to write, spawn, or reach the network. It reads what it is asked to
 *      read and reports the outcome. A tool that first maps the sandbox boundary is
 *      doing reconnaissance on its own host; a tool that just fails and says so is
 *      telling the truth.
 *
 *   2. **Absence of a reading is not absence of the thing.** A configuration file it
 *      cannot open is `readable: false`, never `repos: []`. Every field distinguishes
 *      "I looked and there was nothing" from "I could not look".
 *
 *   3. **Numbers, not inventories.** The caller wants to know whether this machine is
 *      set up, not the full contents. Counts and the few identifiers that change the
 *      next step (`vrc-get` path, whether settings parsed) — everything else is a
 *      count.
 *
 * Deliberately NOT here: whether the agent may write, whether a subprocess is
 * permitted, whether the network works. Those are answered by trying, and a probe
 * would only be a guess that the real attempt can contradict.
 */
import fs from "node:fs";
import path from "node:path";
import { parseVersion } from "./downloads.js";

/** Where VCC / ALCOM / vrc-get all keep their shared configuration. */
export function vccHome(env = process.env) {
  const base = env.LOCALAPPDATA;
  if (typeof base !== "string" || base.length === 0) return null;
  return path.join(base, "VRChatCreatorCompanion");
}

/**
 * Locate `vrc-get` on PATH by scanning, without executing anything.
 *
 * @returns the absolute path, or null.
 */
export function findVrcGet(env = process.env, platform = process.platform) {
  const names = platform === "win32" ? ["vrc-get.exe", "vrc-get"] : ["vrc-get"];
  for (const dir of String(env.PATH ?? env.Path ?? "").split(path.delimiter)) {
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

/** Read and parse JSON, distinguishing "missing" from "unreadable" from "corrupt". */
function readJsonState(absPath) {
  let text;
  try {
    text = fs.readFileSync(absPath, "utf8");
  } catch (error) {
    return { state: error?.code === "ENOENT" ? "missing" : "unreadable", value: null };
  }
  try {
    return { state: "ok", value: JSON.parse(text) };
  } catch {
    return { state: "corrupt", value: null };
  }
}

/** Count entries in a directory, or report why it could not be counted. */
function countDir(absPath) {
  try {
    return { state: "ok", count: fs.readdirSync(absPath).length };
  } catch (error) {
    return { state: error?.code === "ENOENT" ? "missing" : "unreadable", count: null };
  }
}

/**
 * Collect the machine-level picture.
 *
 * Every field is present; `null` means "not read", never "zero". The caller renders
 * it and decides what to do; this function takes no action and starts no process.
 */
export function readVccState(options = {}) {
  const env = options.env ?? process.env;
  const home = vccHome(env);

  const vrcGetPath = findVrcGet(env, options.platform ?? process.platform);
  const settingsPath = home === null ? null : path.join(home, "settings.json");
  const settings = settingsPath === null ? { state: "missing", value: null } : readJsonState(settingsPath);

  const value = settings.value ?? {};
  const asCount = (field) => (Array.isArray(field) ? field.length : null);

  // Repository caches are files on disk; their count and newest timestamp say whether
  // anything has ever been fetched, without claiming what is inside.
  let repoCache = { state: "missing", count: null, newest: null };
  if (home !== null) {
    const dir = path.join(home, "Repos");
    const counted = countDir(dir);
    let newest = null;
    if (counted.state === "ok") {
      try {
        const files = fs.readdirSync(dir).filter((name) => name.endsWith(".json"));
        const times = files
          .map((name) => {
            try {
              return fs.statSync(path.join(dir, name)).mtime.toISOString();
            } catch {
              return null;
            }
          })
          .filter((iso) => iso !== null)
          .sort();
        newest = times.length === 0 ? null : times[times.length - 1];
      } catch {
        newest = null;
      }
    }
    repoCache = { state: counted.state, count: counted.count, newest };
  }

  return {
    vccHome: home,
    settingsPath,
    settings: settings.state,
    vrcGet: {
      path: vrcGetPath,
      // Presence on PATH is a fact this tool can establish by looking. The version
      // needs a process, so it stays null here and is filled in by the caller only
      // when it actually runs one.
      version: null,
    },
    counts: {
      repos: asCount(value.userRepos),
      userPackages: asCount(value.userPackageFolders),
      projects: asCount(value.userProjects),
      unityEditors: asCount(value.unityEditors),
    },
    repoCache,
  };
}

/**
 * Walk up from `startPath` until a Unity project root is found.
 *
 * A project root is recognised by `ProjectSettings/ProjectVersion.txt`, which every
 * real project has and no parent directory does. `Packages/vpm-manifest.json` is
 * accepted as a second signal because a VRChat project has it and a random Unity
 * project may not — but `ProjectVersion.txt` is checked first so a stray `Packages/`
 * folder higher up cannot hijack the answer.
 *
 * @returns the absolute root, or null when no ancestor looks like a project.
 */
export function findProjectRoot(startPath) {
  if (typeof startPath !== "string" || startPath.length === 0) return null;
  let current = path.resolve(startPath);
  for (;;) {
    if (isProjectRoot(current)) return current;
    const parent = path.dirname(current);
    if (parent === current) return null; // reached the volume root
    current = parent;
  }
}

/** Does this exact directory look like a Unity project root? */
export function isProjectRoot(dir) {
  if (typeof dir !== "string" || dir.length === 0) return false;
  try {
    if (fs.statSync(path.join(dir, "ProjectSettings", "ProjectVersion.txt")).isFile()) return true;
  } catch {
    // fall through to the weaker signal
  }
  try {
    return fs.statSync(path.join(dir, "Packages", "vpm-manifest.json")).isFile();
  } catch {
    return false;
  }
}

/** Compare two paths for identity: separators, trailing slashes and (on Windows) case. */
export function samePath(a, b, platform = process.platform) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const norm = (p) => {
    const n = path.resolve(p).replace(/[\\/]+/g, "/").replace(/\/+$/, "");
    return platform === "win32" ? n.toLowerCase() : n;
  };
  return norm(a) === norm(b);
}

/**
 * Is THIS project claimed by VCC, and is an editor holding it right now?
 *
 * Three answers, kept apart on purpose:
 *
 *   claimed   `true` / `false` when `settings.json` was read, `null` when it was not.
 *             A project missing from an unreadable list is not "unclaimed".
 *   unity     occupancy from the lockfile: `held` (open, PID unknown), `pid` (the
 *             lockfile named it), `placeholder`, `absent`, `unknown`.
 *   pid       from the process table when the caller supplies one, otherwise from
 *             the lockfile. On Windows the editor holds the lockfile exclusively, so
 *             the process table is the ONLY source that still answers while it runs.
 *
 * `relation` answers a fourth question the other three cannot: **is the workspace the
 * project, or somewhere inside it?**
 *
 * WHY THAT MATTERS: people point the agent at `MyProject/Assets/Textures`, believing
 * a narrow workspace narrows the blast radius. It does the opposite — the workspace
 * stops being a safety boundary while still LOOKING like one. Unity compiles and
 * imports the whole project regardless of which folder was edited, `.meta` GUIDs pair
 * with assets you never saw, and every file the agent writes (notes, receipts,
 * backups) lands inside `Assets/` and gets imported as project content. Meanwhile the
 * agent cannot see `ProjectSettings/`, `Packages/` or `.gitignore`, so it cannot tell
 * what VPM state or build configuration it is actually operating on.
 *
 * @param options - `{ startPath, userProjects, processes }`; `processes` is
 *   `[{ pid, projectPath }]` from whatever scan the caller already ran.
 */
export function readProjectContext(options = {}) {
  const platform = options.platform ?? process.platform;
  const searched = typeof options.startPath === "string" ? path.resolve(options.startPath) : null;
  const root = findProjectRoot(options.startPath);

  // ── relation between the workspace and the project root ────────────────
  let relation = "none";
  let depthBelowRoot = null;
  if (root !== null && searched !== null) {
    if (samePath(root, searched, platform)) {
      relation = "self";
      depthBelowRoot = 0;
    } else {
      relation = "inside";
      const rel = path.relative(root, searched);
      depthBelowRoot = rel === "" ? 0 : rel.split(path.sep).filter((part) => part.length > 0).length;
    }
  }

  // ── claimed by VCC? ────────────────────────────────────────────────────
  const list = Array.isArray(options.userProjects) ? options.userProjects : null;
  const claimed = root === null || list === null ? null : list.some((entry) => samePath(entry, root, platform));
  // Which registered path matched, so a caller can show the user the exact string
  // VCC holds (it may differ in separators from what the workspace looks like).
  const claimedAs = claimed === true ? list.find((entry) => samePath(entry, root, platform)) : null;

  // ── is an editor holding it? ────────────────────────────────────────────
  let unity = { occupying: null, pid: null, source: null, lockState: null };
  if (root !== null) {
    // Process table first: it is the only evidence that survives the exclusive lock.
    const fromProcesses = Array.isArray(options.processes)
      ? options.processes.find((p) => p?.projectPath != null && samePath(p.projectPath, root, platform))
      : undefined;
    if (fromProcesses !== undefined) {
      unity = { occupying: true, pid: fromProcesses.pid ?? null, source: "process", lockState: null };
    }

    // The lockfile adds the "file exists at all" fact, and names the PID when it can
    // be read — which only happens when the editor is NOT holding it.
    const lockPath = path.join(root, "Temp", "UnityLockfile");
    let lockState = "absent";
    try {
      if (fs.statSync(lockPath).isFile()) {
        try {
          const bytes = fs.readFileSync(lockPath);
          const pid = bytes.length >= 4 ? bytes.readUInt32LE(0) : 0;
          // A 0-byte (or PID-0) lockfile is the placeholder an editor leaves when it
          // is NOT holding the project — documented on `decodeLockfilePid` in
          // `unity-status.js`. So it answers "not occupied", it does not answer
          // "unknown": leaving the field null here is the same inversion as the
          // `未锁定` bug, just in the other direction.
          lockState = pid === 0 ? "placeholder" : "pid";
          if (unity.pid === null && pid !== 0) {
            unity = { occupying: true, pid, source: "lockfile", lockState };
          } else if (pid === 0 && unity.occupying === null) {
            unity = { occupying: false, pid: null, source: null, lockState };
          }
        } catch (error) {
          const code = String(error?.code ?? "");
          lockState = code === "EBUSY" || code === "EPERM" || code === "EACCES" ? "held" : "unknown";
          if (unity.occupying === null) {
            unity = {
              occupying: lockState === "held",
              pid: null,
              source: "lockfile",
              lockState,
            };
          }
        }
      } else if (unity.occupying === null) {
        unity = { occupying: false, pid: null, source: null, lockState: "absent" };
      }
    } catch {
      lockState = "absent";
      if (unity.occupying === null) {
        unity = { occupying: false, pid: null, source: null, lockState: "absent" };
      }
    }
    unity.lockState = lockState;
  }

  // ── projects at or below the workspace ─────────────────────────────────
  //
  // The mirror image of the "inside a project" mistake: a workspace one level too
  // high contains several projects at once, so the agent can reach into all of them
  // and cannot tell which one it was asked about.
  //
  // Depth 2, not 1: `repo/unity/MyProject` is the ordinary monorepo layout, and
  // stopping at one level would report nothing for exactly the case this exists to
  // name. Bounded so a workspace high up a drive does not walk the whole tree.
  let projectsBelow = [];
  if (searched !== null && relation === "none") {
    const found = [];
    const MAX_DEPTH = 2;
    const MAX_DIRS = 200;
    let visited = 0;
    const walk = (dir, depth) => {
      if (depth > MAX_DEPTH || visited > MAX_DIRS) return;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        // Unity's own generated directories never contain a project root.
        if (entry.name === "Library" || entry.name === "Temp" || entry.name === "node_modules") continue;
        visited++;
        if (visited > MAX_DIRS) return;
        const child = path.join(dir, entry.name);
        if (isProjectRoot(child)) {
          found.push(child);
          continue; // do not descend INTO a project looking for more
        }
        walk(child, depth + 1);
      }
    };
    walk(searched, 1);
    projectsBelow = found;
  }

  return {
    searched,
    root,
    relation,
    depthBelowRoot,
    projectsBelow,
    claimed,
    claimedAs,
    unity,
  };
}

/**
 * Render the project context as a short block.
 *
 * STATES FACTS, MAKES NO DECISION. Whether work may proceed is a rule that lives in
 * the preset's prompt, not in a tool — a tool that refuses would be a second
 * permission system, and the two would eventually disagree. What this renders is the
 * one thing the prompt cannot compute for itself: where the workspace sits relative
 * to the project.
 *
 * The wording still distinguishes the two directions, because they carry different
 * risk and deserve different attention:
 *
 *   inside  — the agent cannot see `ProjectSettings/`, `Packages/` or `.gitignore`,
 *             so it is acting on a project it cannot see the whole of while believing
 *             the narrow workspace is a safety boundary. This one is a stop.
 *   above   — the agent CAN see everything, it just also sees sibling projects. That
 *             is an ordinary monorepo; it needs "which one?" not a refusal.
 */
export function renderProjectContext(context) {
  if (context.root === null) {
    if (context.projectsBelow.length > 1) {
      return `工程        工作区里找到 ${context.projectsBelow.length} 个工程：${context.projectsBelow.join("、")}\n工作区      不是工程根，开工前请指明要改哪一个`;
    }
    if (context.projectsBelow.length === 1) {
      return `工程        工作区下面有 1 个工程：${context.projectsBelow[0]}\n工作区      不是工程根（只差一层），不影响工作，但要指明改的是它`;
    }
    return `工程        未识别（从 ${context.searched ?? "?"} 向上没有找到 ProjectSettings/ProjectVersion.txt）`;
  }
  const lines = [`工程        ${context.root}`];
  if (context.relation === "inside") {
    lines.push(`工作区      在工程内（下 ${context.depthBelowRoot} 层）—— 看不到 ProjectSettings / Packages / .gitignore`);
  } else if (context.relation === "self") {
    lines.push("工作区      与工程根一致");
  }
  if (context.claimed === true) {
    lines.push(`VCC 认领    是（${context.claimedAs === context.root ? "路径一致" : `登记为 ${context.claimedAs}`}）`);
  } else if (context.claimed === false) {
    lines.push("VCC 认领    否（不在 userProjects 里；ALCOM 的项目列表看不到它）");
  } else {
    lines.push("VCC 认领    未知（settings.json 读不到，不能据此判断未认领）");
  }

  const u = context.unity;
  if (u.occupying === true) {
    const pidPart = u.pid === null ? "PID 未知" : `PID ${u.pid}`;
    const why =
      u.lockState === "held"
        ? "，UnityLockfile 被独占（读不出 PID，说明编辑器正在用）"
        : u.lockState === "pid"
          ? "，PID 来自 UnityLockfile"
          : u.lockState === "placeholder"
            ? "，UnityLockfile 是空占位"
            : "";
    lines.push(`Unity 占用  是（${pidPart}${why}）`);
  } else if (u.occupying === false) {
    lines.push("Unity 占用  否（没有 Temp/UnityLockfile）");
  } else {
    lines.push("Unity 占用  未知");
  }
  return lines.join("\n");
}

/**
 * Ask `vrc-get` for its version.
 *
 * This is the ONE process this module runs, and it is not a permission probe: it is
 * a question about the tool itself (`vrc-get --version`), whose answer the agent
 * needs in order to know whether the CLI it is about to drive matches what the skill
 * documents. A missing binary or a failed spawn is reported as `null` — never as a
 * version, and never as "no CLI" when the CLI merely refused to answer.
 *
 * @returns the version string (e.g. `1.9.2`), or null.
 */
export async function probeVrcGetVersion(vrcGetPath, options = {}) {
  if (typeof vrcGetPath !== "string" || vrcGetPath.length === 0) return null;
  const { spawn } = await import("node:child_process");
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 5000;

  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    let child;
    try {
      child = spawn(vrcGetPath, ["--version"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch {
      done(null);
      return;
    }

    let stdout = "";
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 4096) stdout += chunk.toString();
    });
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* already gone */
      }
      done(null);
    }, timeoutMs);

    child.on("error", () => {
      clearTimeout(timer);
      done(null);
    });
    child.on("close", () => {
      clearTimeout(timer);
      // The parsing lives in `parseVersion` — see the note there for why `\b` was wrong
      // and what it cost. It is shared with `lib/vrcget.js` precisely because writing
      // this twice produced the same bug twice.
      done(parseVersion(stdout));
    });
  });
}

/** Render the machine picture as the short statistical block the agent asked for. */
export function renderVccState(state) {
  const lines = [];
  const missing = [];

  lines.push(
    state.vrcGet.path === null
      ? `vrc-get     未找到（PATH 里没有）${state.vrcGet.version === null ? "" : `，版本 ${state.vrcGet.version}`}`
      : `vrc-get     ${state.vrcGet.path}${state.vrcGet.version === null ? "" : `  v${state.vrcGet.version}`}`,
  );

  if (state.settings === "ok") {
    lines.push(`VCC 配置    可读（${state.settingsPath}）`);
    const c = state.counts;
    lines.push(
      `数量        仓库 ${fmt(c.repos)} · 用户软件包 ${fmt(c.userPackages)} · 工程 ${fmt(c.projects)} · 编辑器 ${fmt(c.unityEditors)}`,
    );
    if (state.repoCache.state === "ok") {
      lines.push(
        `仓库缓存    ${state.repoCache.count} 个文件${state.repoCache.newest === null ? "" : `，最新 ${state.repoCache.newest.slice(0, 16).replace("T", " ")}`}`,
      );
    } else {
      lines.push(`仓库缓存    ${state.repoCache.state === "missing" ? "没有 Repos 目录" : "无法读取"}`);
    }
  } else {
    // The distinction that matters: not-set-up vs not-visible.
    lines.push(`VCC 配置    ${describeSettings(state.settings)}（${state.settingsPath ?? "路径未知"}）`);
    lines.push("数量        —（配置读不到，因此下面所有计数都没有意义，不是 0）");
    missing.push(state.settings);
  }

  if (state.vrcGet.path === null) missing.push("vrc-get");

  if (missing.length > 0) {
    lines.push("");
    lines.push("⚠ 以上「读不到」与「不存在」是两件事：缺少读权限时，这些数字不能当作 0。");
  }
  return lines.join("\n");
}

/** `null` is rendered as `?` — never as `0`. */
function fmt(value) {
  return value === null ? "?" : String(value);
}

function describeSettings(state) {
  if (state === "missing") return "不存在";
  if (state === "corrupt") return "存在但不是合法 JSON";
  return "无法读取";
}
