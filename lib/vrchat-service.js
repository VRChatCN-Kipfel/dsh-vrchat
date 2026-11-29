/**
 * The Host half of the settings page: a Typert Remote service named `dshVrchat`.
 *
 * WHAT THIS IS: four plain methods the Client calls over the Host↔Client bridge. It
 * does the work the panel cannot do for itself — downloading into `%DSH_HOME%`,
 * running `--version` probes, reading files — and reports state as JSON.
 *
 * WHY JOBS ARE POLLED, NOT STREAMED: DSH's forwarded-event channel takes exactly one
 * application-wide source and it is already claimed, so there is no stream to push
 * progress through. A job id plus `jobStatus` is what remains, and it has a property
 * a stream lacks: a panel that closes and reopens mid-download still finds the job.
 *
 * WHY NOTHING HERE DELETES UNEXPECTEDLY: `installVrcGet` verifies the digest and
 * deletes on mismatch (in `lib/vrcget.js`), and `cancelJob` aborts cleanly. A file is
 * only ever removed when we just wrote it and it failed its own check.
 */
import fs from "node:fs";
import path from "node:path";

import { TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";

import { createJob, fetchLatestRelease, formatBytes, renderJob, PHASE } from "./downloads.js";
import { attachVrcGet, detectVrcGet, installVrcGet, renderDetection, VRC_GET_REPO } from "./vrcget.js";
import { pluginHome } from "./downloads.js";
import { checkUpdate as checkUpdateFor } from "./updates.js";

/**
 * A Cordis context stub, for tests.
 *
 * `TypertRemoteService`'s constructor calls `super(ctx, name)`, and cordis's `Service`
 * constructor calls `ctx.reflect.provide(...)` on that context. Passing `null` throws
 * before the instance is usable, so the selftest needs SOMETHING with the shape `Service`
 * touches.
 *
 * It records what was provided, so a test can assert the registration actually happened
 * instead of assuming it — an assumption that a missing `extends` survives indefinitely.
 *
 * IT ALSO REFUSES A DUPLICATE NAME, because real cordis does. A stub more permissive than
 * the real thing is worse than no stub: without this, a test can construct the service
 * twice and pass while the Host throws
 * `service "dshVrchat" has been registered at <vrchat-kb>`.
 *
 * Deliberately minimal otherwise: anything else the class needs at construction time
 * should be passed through `deps`, not invented here.
 *
 * @returns `{ ctx, provided }` where `provided` collects `[name, instance]` pairs.
 */
export function testContext() {
  const provided = [];
  const ctx = {
    reflect: {
      provide: (name, instance) => {
        if (provided.some(([existing]) => existing === name)) {
          throw new Error(`service "${name}" has been registered at <test>`);
        }
        provided.push([name, instance]);
      },
    },
  };
  return { ctx, provided };
}

/** How many finished jobs to keep around for a panel that re-reads an old id. */
const MAX_JOB_HISTORY = 20;

/** Where the runtime copy of the VPM repository list lives. */
export function repositoriesPath(env = process.env) {
  return path.join(pluginHome(env), "repositories.txt");
}

/** Upstream of the repository list — the same file the build-time sync script fetches. */
export const REPOSITORIES_URL =
  "https://raw.githubusercontent.com/kurotu/vpm-catalog/master/repositories.txt";

/**
 * Read the runtime repository list, if it is there.
 *
 * `lines` counts only URL lines rather than all lines, because the file is a plain
 * list of URLs and a trailing blank line would otherwise make "371" and "372" both
 * defensible.
 */
export function readRepositories(env = process.env) {
  const file = repositoriesPath(env);
  try {
    const text = fs.readFileSync(file, "utf8");
    const lines = text.split(/\r?\n/).filter((line) => /^https?:\/\//i.test(line.trim())).length;
    return {
      path: file,
      present: true,
      lines,
      updatedAt: fs.statSync(file).mtime.toISOString(),
    };
  } catch {
    return { path: file, present: false, lines: null, updatedAt: null };
  }
}

/**
 * Download the repository list into the plugin's own home.
 *
 * Deliberately a SEPARATE copy from `vendor/vpm-discovery/repositories.txt`: that one
 * is checked into the repository by the build-time sync script and describes what the
 * preset shipped with. This one is the current machine's copy, refreshed on demand.
 * Two different lifetimes should not share a file — a runtime refresh that overwrote
 * the vendored copy would dirty the working tree on every click.
 */
export async function refreshRepositories(env = process.env, options = {}) {
  const target = repositoriesPath(env);
  const fetchImpl = options.fetchImpl ?? fetch;
  await fs.promises.mkdir(path.dirname(target), { recursive: true });

  let text;
  try {
    const response = await fetchImpl(REPOSITORIES_URL, { redirect: "follow", signal: options.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    text = await response.text();
  } catch (error) {
    return {
      ok: false,
      path: target,
      lines: null,
      message:
        `${REPOSITORIES_URL}\n  ${error?.message ?? error}\n` +
        "  需要代理时：undici 不读 HTTPS_PROXY，要额外设 NODE_USE_ENV_PROXY=1。",
    };
  }

  const lines = text.split(/\r?\n/).filter((line) => /^https?:\/\//i.test(line.trim())).length;
  if (lines === 0) {
    // A page that parsed but contains no URLs is a wrong response, not an empty list.
    // Writing it would replace a working file with a useless one.
    return { ok: false, path: target, lines: 0, message: "上游返回的内容里没有任何仓库 URL，未写入" };
  }

  await fs.promises.writeFile(target, text, "utf8");
  return { ok: true, path: target, lines, message: `已更新 ${lines} 个仓库 URL` };
}

/** The MCP server binary this plugin knows how to fetch, for the panel's list. */
const MCP_SERVER_REPO = "IvanMurzak/GameDev-MCP-Server";

/** Where a managed download of one resource lives. */
function resourceDir(kind, env = process.env) {
  return path.join(pluginHome(env), "downloads", kind);
}

/**
 * Describe the downloadable resources and whether they are already present.
 *
 * This reads the filesystem only. It does not hit the network: a settings page that
 * could not render without connectivity would be useless exactly when connectivity is
 * what broke.
 */
export function listResources(env = process.env) {
  const rows = [];

  const serverDir = resourceDir("gamedev-mcp-server", env);
  let serverVersions = [];
  try {
    serverVersions = fs
      .readdirSync(serverDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
  } catch {
    serverVersions = [];
  }
  rows.push({
    kind: "gamedev-mcp-server",
    label: "Unity MCP 服务端",
    installed: serverVersions.length > 0,
    version: serverVersions.length > 0 ? serverVersions[serverVersions.length - 1] : null,
    detail:
      serverVersions.length > 0
        ? `已下载 ${serverVersions.length} 个版本：${serverVersions.join("、")}`
        : `未下载。点「下载」会从 ${MCP_SERVER_REPO} 取当前版本并校验 sha256。`,
  });

  const repos = readRepositories(env);
  rows.push({
    kind: "repositories",
    label: "VPM 仓库清单",
    installed: repos.present,
    version: repos.present ? `${repos.lines} 个 URL` : null,
    detail: repos.present
      ? `${repos.path}（更新于 ${repos.updatedAt?.slice(0, 16).replace("T", " ") ?? "未知"}）`
      : "未下载。清单用于 VPM 仓库发现，不含任何包内容。",
  });

  return rows;
}

/**
 * The Host-side service.
 *
 * EXTENDS `TypertRemoteService` — that base class IS the registration. Its constructor is
 * only two lines:
 *
 *     super(ctx, serviceKey);                                   // cordis registration
 *     this.typertRemote = bindTypertRemote(this, this.name, options);   // wire binding
 *
 * `super(ctx, serviceKey)` is what calls `ctx.reflect.provide(name, this)`, and the
 * `typertRemote` property is what the Gateway's `validateBinding` reads. Skip the base
 * class and both are missing: `ctx.get("dshVrchat")` returns undefined, and the Gateway
 * answers
 *
 *     gateway/service-unavailable: typert gateway: dshVrchat/status:
 *     active Service "dshVrchat" is unavailable
 *
 * Accepts a `deps` bag so the selftest can drive it without a real Cordis context; see
 * {@link testContext}.
 */
export class DshVrchatService extends TypertRemoteService {
  /**
   * @param ctx - Cordis context. Tests pass a stub from {@link testContext}.
   * @param deps - optional overrides: `env`, `fetchImpl`, `detect`, `install`.
   */
  constructor(ctx, deps = {}) {
    super(ctx, "dshVrchat");
    this.deps = deps;
    this.env = deps.env ?? process.env;
    /** Jobs by id, newest last. Trimmed to {@link MAX_JOB_HISTORY}. */
    this.jobs = new Map();
  }

  /** The snapshot the panel renders: tool state, resources, repository file, home. */
  async status() {
    const detect = this.deps.detect ?? detectVrcGet;
    const detection = await detect({ env: this.env });
    const pluginBin = path.resolve(detection.pluginBin);

    const copies = detection.copies.map((copy) => ({
      path: copy.path,
      dir: copy.dir,
      index: copy.index,
      version: copy.version,
      managedByUs: path.resolve(copy.dir) === pluginBin,
    }));

    // WHICH COPY WINS. `detectVrcGet` defines `inEffect` as `copies[0]` — the first entry
    // PATH reaches — so the winner is resolved from the LIST rather than read off
    // `detection.inEffect` separately. Two sources for one fact let a fixture (and, in
    // principle, a future detector change) report a winner whose path and version came
    // from nowhere; deriving it keeps the answer consistent with what is displayed.
    const winner = copies.length === 0 ? null : copies[0];

    return {
      vrcGet: {
        exe: detection.exe,
        ownedPresent: detection.ownedPresent,
        ownedVersion: detection.ownedVersion,
        onPath: detection.onPath?.present === true,
        onPathPosition: detection.onPath?.position ?? null,
        inEffectPath: winner?.path ?? null,
        inEffectVersion: winner?.version ?? null,
        inEffectManagedByUs: winner === null ? null : winner.managedByUs,
        copies,
        text: renderDetection(detection),
      },
      resources: listResources(this.env),
      repositories: readRepositories(this.env),
      home: pluginHome(this.env),
      activeJobs: [...this.jobs.values()].filter((job) => !job.isTerminal()).length,
    };
  }

  /**
   * Start downloading `vrc-get` and return immediately.
   *
   * The install itself takes minutes on a slow link (measured: 271 s for 10.7 MB), so
   * a synchronous call would sit on the bridge long enough to look hung. The job is
   * registered before it starts so a `jobStatus` arriving immediately after cannot
   * miss it.
   */
  async installVrcGet() {
    const install = this.deps.install ?? installVrcGet;
    const job = install({ env: this.env, fetchImpl: this.deps.fetchImpl });
    this.remember(job);
    return { jobId: job.id, label: job.snapshot().label };
  }

  /** Progress of one job. Unknown ids are an error, not an empty row. */
  async jobStatus(jobId) {
    const job = this.jobs.get(String(jobId ?? ""));
    if (job === undefined) throw new Error(`没有这个任务：${jobId}`);
    const snapshot = job.snapshot();
    return {
      id: snapshot.id,
      label: snapshot.label,
      phase: snapshot.phase,
      bytes: snapshot.bytes ?? 0,
      total: snapshot.total ?? null,
      percent: snapshot.percent ?? null,
      message: snapshot.message ?? "",
      error: snapshot.error ?? null,
      text: renderJob({ ...snapshot, phase: snapshot.phase }),
      finished: job.isTerminal(),
    };
  }

  /** Abort a running job. Returns the job's state after the request. */
  async cancelJob(jobId) {
    const job = this.jobs.get(String(jobId ?? ""));
    if (job === undefined) throw new Error(`没有这个任务：${jobId}`);
    job.cancel("面板");
    // Wait for the worker to observe the abort so the returned state is settled; a
    // snapshot taken before that would still read `downloading`.
    await job.done;
    return this.jobStatus(jobId);
  }

  /** Re-fetch the repository list. Synchronous by design: it is 18 KB. */
  async refreshRepositories() {
    return refreshRepositories(this.env, { fetchImpl: this.deps.fetchImpl });
  }

  /**
   * Compare this installed copy with one update channel. Never installs anything: the
   * result gives the panel a link, and the user decides what to do with it.
   *
   * `fetchImpl` is forwarded from deps so the selftest can drive both channels offline.
   */
  async checkUpdate(channel) {
    return checkUpdateFor(channel, { fetchImpl: this.deps.fetchImpl });
  }

  /** Attach an already-present binary to the host PATH without re-downloading. */
  async attachVrcGet() {
    const result = attachVrcGet({ env: this.env });
    return { ...result, status: await this.status() };
  }

  /**
   * Keep the newest {@link MAX_JOB_HISTORY} jobs, dropping the oldest finished ones.
   *
   * PUBLIC, NOT #private: the Typert Gateway invokes remote methods with a receiver that
   * carries the service's state but is not the exact constructed instance. A `#private`
   * method brand-checks its receiver and throws "Receiver must be an instance of class
   * DshVrchatService" under that call — which is why installVrcGet failed while status,
   * which touches only ordinary fields, succeeded. Plain properties and methods have no
   * brand check and work with either receiver.
   */
  remember(job) {
    this.jobs.set(job.id, job);
    if (this.jobs.size <= MAX_JOB_HISTORY) return;
    for (const [id, entry] of this.jobs) {
      if (entry.isTerminal()) {
        this.jobs.delete(id);
        if (this.jobs.size <= MAX_JOB_HISTORY) break;
      }
    }
  }
}

/** Re-exported so the client manifest and this module describe the same phases. */
export { PHASE, VRC_GET_REPO, MCP_SERVER_REPO, fetchLatestRelease, formatBytes };
