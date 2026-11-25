/**
 * Fetching remote resources into `%DSH_HOME%/dsh-vrchat` — with a job handle whose
 * state can be POLLED.
 *
 * WHY POLLED AND NOT STREAMED: this plugin's UI layer runs in the Client process, and
 * DSH's forwarded-event channel (`typertGateway.registerRemoteEvents`) accepts exactly
 * ONE source for the whole application — `dsh-api-remotes` already holds it, and its
 * event list is a fixed literal. So a stream is not available to us. Request/response
 * plus polling is what remains, and for a 47 MB download at ~286 KB/s (≈3 minutes) a
 * one-second poll is not a compromise: it is smoother than the eye needs.
 *
 * Polling also survives what a stream cannot: a panel that is closed and reopened
 * finds the job still there, because the state lives in the Host, not in a connection.
 *
 * THE RULE THAT SHAPES EVERYTHING ELSE: a file that fails verification is DELETED, not
 * left behind. A half-written or wrong-hash file that looks complete is worse than no
 * file at all — the next run would trust it, and the failure would move somewhere far
 * from its cause.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

/**
 * The plugin's own home, beside every other DSH plugin's.
 *
 * Resolved the same way the Host resolves it — `DSH_HOME` when set, `~/.dsh`
 * otherwise — so a portable install and a desktop install both land in the right
 * place without the caller knowing which it is.
 */
export function pluginHome(env = process.env) {
  const fromEnv = typeof env.DSH_HOME === "string" ? env.DSH_HOME.trim() : "";
  const base = fromEnv.length > 0 ? fromEnv : path.join(os.homedir(), ".dsh");
  return path.join(base, "dsh-vrchat");
}

/** Where managed executables live. Prepended to the host PATH by `lib/host-path.js`. */
export function binDir(env = process.env) {
  return path.join(pluginHome(env), "bin");
}

/**
 * Where downloaded archives and their extracted payloads live, one directory per
 * `kind@version/rid` so two versions can coexist and a downgrade needs no cleanup.
 */
export function downloadDir(kind, version, rid, env = process.env) {
  return path.join(pluginHome(env), "downloads", kind, `${version}`, rid);
}

/** Progress phases. `done` and `failed` are terminal; everything else is in flight. */
export const PHASE = {
  queued: "queued",
  fetching: "fetching",
  downloading: "downloading",
  verifying: "verifying",
  extracting: "extracting",
  done: "done",
  failed: "failed",
  cancelled: "cancelled",
};

/** Terminal phases — a job in one of these will never change again. */
const TERMINAL = new Set([PHASE.done, PHASE.failed, PHASE.cancelled]);

/**
 * Create a job handle around an async worker.
 *
 * The worker receives `{ report, signal }`: `report(partial)` merges into the snapshot,
 * and `signal` aborts when `cancel()` is called. Any throw becomes `failed` with the
 * message preserved — this is the only place a job's failure is recorded, so callers
 * that poll will always eventually see it.
 *
 * @returns `{ id, snapshot(), cancel(), done }` — `done` is a promise that never
 *   rejects (the failure is in the snapshot), so an unawaited job cannot produce an
 *   unhandled rejection.
 */
export function createJob(options = {}) {
  const id = options.id ?? `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const controller = new AbortController();
  const startedAt = new Date().toISOString();

  let state = {
    id,
    label: options.label ?? "",
    phase: PHASE.queued,
    bytes: 0,
    total: null,
    percent: null,
    message: "",
    error: null,
    startedAt,
    updatedAt: startedAt,
    finishedAt: null,
  };

  const report = (partial) => {
    if (partial === null || typeof partial !== "object") return;
    state = { ...state, ...partial, updatedAt: new Date().toISOString() };
    if (typeof state.bytes === "number" && typeof state.total === "number" && state.total > 0) {
      state.percent = Math.min(100, Math.round((state.bytes / state.total) * 1000) / 10);
    }
  };

  const finish = (phase, extra = {}) => {
    report({ phase, ...extra, finishedAt: new Date().toISOString() });
    if (phase === PHASE.done) state.percent = 100;
  };

  const done = (async () => {
    try {
      report({ phase: PHASE.fetching });
      const result = await options.worker({ report, signal: controller.signal });
      // A worker that returns without settling the phase is treated as success; the
      // alternative is a job stuck in `downloading` forever while the file is fine.
      if (!TERMINAL.has(state.phase)) finish(PHASE.done, { message: options.doneMessage ?? "" });
      return { ok: true, value: result ?? null };
    } catch (error) {
      if (controller.signal.aborted) {
        finish(PHASE.cancelled, { message: "已取消" });
        return { ok: false, value: null };
      }
      finish(PHASE.failed, { error: String(error?.message ?? error) });
      return { ok: false, value: null };
    }
  })();

  return {
    id,
    snapshot: () => ({ ...state }),
    isTerminal: () => TERMINAL.has(state.phase),
    cancel: (reason = "user") => {
      if (TERMINAL.has(state.phase)) return false;
      report({ message: `取消中（${reason}）` });
      controller.abort();
      return true;
    },
    done,
  };
}

/**
 * One HTTP request, streamed to disk, reporting progress.
 *
 * `fetch` is used rather than a stream API so the same function works against a local
 * file server in tests and against GitHub in production. `total` comes from
 * `content-length`; when a server omits it the job simply has no percentage, which is
 * reported as `null` rather than guessed.
 *
 * Writes to `<dest>.part` and renames on success, so an interrupted run never leaves a
 * file at the final path.
 */
export async function downloadToFile(url, dest, options = {}) {
  const report = options.report ?? (() => {});
  const signal = options.signal;
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = options.headers ?? {};

  await fsp.mkdir(path.dirname(dest), { recursive: true });
  const partial = `${dest}.part`;

  let response;
  try {
    response = await fetchImpl(url, { redirect: "follow", headers, signal });
  } catch (error) {
    if (signal?.aborted) throw new Error("已取消");
    throw new Error(
      `${url}\n  ${error?.message ?? error}\n` +
        "  需要代理时：undici 不读 HTTPS_PROXY，要额外设 NODE_USE_ENV_PROXY=1。",
    );
  }
  if (!response.ok) throw new Error(`${url}\n  HTTP ${response.status}`);

  const total = Number(response.headers.get("content-length"));
  report({ phase: PHASE.downloading, bytes: 0, total: Number.isFinite(total) && total > 0 ? total : null });

  const handle = await fsp.open(partial, "w");
  let written = 0;
  try {
    // `response.body` is a web ReadableStream; iterate it so progress is reported per
    // chunk rather than after the whole transfer.
    for await (const chunk of response.body) {
      if (signal?.aborted) throw new Error("已取消");
      await handle.write(chunk);
      written += chunk.length;
      report({ bytes: written });
    }
  } catch (error) {
    await handle.close().catch(() => {});
    await fsp.rm(partial, { force: true }).catch(() => {});
    throw error;
  }
  await handle.close();

  await fsp.rename(partial, dest);
  // `total` is deliberately NOT overwritten with `written` here. It means "what the
  // server declared", and inventing a value at the end would erase the difference
  // between "the server told us 47 MB" and "we got 47 MB and have no idea what was
  // expected" — which is exactly the distinction a truncated transfer hides behind.
  // The actual byte count is `bytes`, which is always real.
  report({ bytes: written, phase: PHASE.verifying });
  return { bytes: written, path: dest, declaredTotal: Number.isFinite(total) && total > 0 ? total : null };
}

/** SHA-256 of a file, read in chunks so a 47 MB archive does not sit in memory. */
export async function sha256File(absPath) {
  const hash = createHash("sha256");
  const handle = await fsp.open(absPath, "r");
  try {
    const buffer = Buffer.allocUnsafe(1024 * 256);
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

/**
 * Verify a file against an expected digest, deleting it when it does not match.
 *
 * The deletion is the point: a wrong-hash file left in place is a land mine that the
 * next run will happily reuse, moving the failure far from its cause.
 *
 * @returns `{ ok, actual, expected, removed }`
 */
export async function verifyOrDelete(absPath, expected, options = {}) {
  const wanted = String(expected ?? "").trim().toLowerCase();
  if (wanted.length === 0) throw new Error("verifyOrDelete: expected digest is required");

  const actual = await sha256File(absPath);
  if (actual.toLowerCase() === wanted) return { ok: true, actual, expected: wanted, removed: false };

  let removed = false;
  try {
    await fsp.rm(absPath, { force: true });
    removed = true;
  } catch {
    removed = false;
  }
  return { ok: false, actual, expected: wanted, removed };
}

/**
 * Parse a `SHA256SUMS` manifest (coreutils format: `<hex>  <name>` per line).
 *
 * Used for the MCP server release, which publishes one. Names may be prefixed with
 * `./` or `*`; both are stripped so a lookup by bare filename works.
 *
 * @returns `Map<filename, hex>` — filenames as they appear, normalised.
 */
export function parseSha256Sums(text) {
  const map = new Map();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    // Two spaces or a leading `*` both appear in the wild.
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(trimmed);
    if (match === null) continue;
    const name = match[2].trim().replace(/^\.\//, "");
    map.set(name, match[1].toLowerCase());
  }
  return map;
}

/**
 * Look up the newest release of a GitHub repository through the API.
 *
 * WHY THE API AND NOT THE WEB PAGE: `releases/download/<tag>/<file>` is unreliable on
 * mainland networks (measured: repeated `000`), while
 * `api.github.com/repos/.../releases/assets/<id>` answers. The asset id is what makes
 * the reliable endpoint reachable, so it is fetched here rather than constructed.
 *
 * @returns `{ tag, assets: [{ id, name, size, digest }] }`
 */
export async function fetchLatestRelease(repo, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const headers = { Accept: "application/vnd.github+json", ...(options.headers ?? {}) };
  const token = options.token;
  if (typeof token === "string" && token.length > 0) headers.Authorization = `Bearer ${token}`;

  const response = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers,
    redirect: "follow",
    signal: options.signal,
  });
  if (!response.ok) throw new Error(`GitHub API ${repo}: HTTP ${response.status}`);
  const body = await response.json();

  return {
    tag: String(body.tag_name ?? ""),
    assets: (Array.isArray(body.assets) ? body.assets : []).map((asset) => ({
      id: Number(asset.id),
      name: String(asset.name ?? ""),
      size: Number(asset.size ?? 0),
      digest: typeof asset.digest === "string" ? asset.digest : null,
      apiUrl: `https://api.github.com/repos/${repo}/releases/assets/${asset.id}`,
    })),
  };
}

/** Render a job snapshot as one line for the panel and for tool output. */
export function renderJob(snapshot) {
  const s = snapshot;
  if (s === null || s === undefined) return "无任务";
  const pct = typeof s.percent === "number" ? `${s.percent}%` : s.total === null ? "进度未知" : "0%";
  const size =
    typeof s.bytes === "number" && s.bytes > 0
      ? `${formatBytes(s.bytes)}${typeof s.total === "number" && s.total > 0 ? ` / ${formatBytes(s.total)}` : ""}`
      : "";

  switch (s.phase) {
    case PHASE.done:
      return `完成${s.message ? `：${s.message}` : ""}`;
    case PHASE.failed:
      return `失败：${s.error ?? "未知原因"}`;
    case PHASE.cancelled:
      return "已取消";
    case PHASE.verifying:
      return "校验中…";
    case PHASE.extracting:
      return "解压中…";
    case PHASE.fetching:
      return "正在获取下载地址…";
    case PHASE.downloading:
      return `下载中 ${pct}${size ? ` · ${size}` : ""}`;
    default:
      return `排队中（${s.phase}）`;
  }
}

/** Bytes to a short human form. Deliberately coarse — this is a progress readout. */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${Math.round(value * 10) / 10} ${units[unit]}`;
}

/**
 * Pull a dotted version out of a tool's `--version` output.
 *
 * THE ONE PLACE THIS LIVES, because it was written twice with the same bug in it:
 *
 *   /\b(\d+\.\d+\.\d+)/   ← wrong
 *
 * `\b` asks for a word boundary, and in `v24.9.0` both `v` and `2` are word
 * characters, so there is no boundary between them and the pattern does not match at
 * all. On `v9.6.4.0` it does worse: it matches from `6.4.0`, producing a plausible
 * wrong answer. `vrc-get 1.9.2` matched only because a space happens to precede the
 * digits — the code looked correct because the one binary it was tried against
 * printed a space.
 *
 * The lookbehind asks the question that was actually intended: "does a version start
 * here?" — i.e. the preceding character is not another digit or dot.
 *
 * @returns the version string, or null when the output has none.
 */
export function parseVersion(text) {
  const match = /(?<![\d.])(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/.exec(String(text ?? ""));
  return match === null ? null : match[1];
}

/** Does this path exist as a regular file? */
export function isFile(absPath) {
  try {
    return fs.statSync(absPath).isFile();
  } catch {
    return false;
  }
}
