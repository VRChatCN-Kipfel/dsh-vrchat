/**
 * The wire vocabulary shared by the Host service and the Client settings panel.
 *
 * WHY ONE MODULE FOR BOTH SIDES: a remote invocation has two halves that must agree
 * exactly — the Host's method signature and the Client's hand-written descriptor. DSH
 * validates both against the same codec at mount time, so a mismatch is a mount-time
 * failure rather than a mysterious runtime error. Keeping the descriptors in a single
 * source that both faces import is how the reference plugin (`dsh-mcp-panel`) does it,
 * and the comment over there explains why: "one canonical source for both faces keeps
 * the host and client codecs from ever drifting apart".
 *
 * WHY HAND-WRITTEN: DSH's Typert generator produces these from TypeScript source. This
 * plugin ships plain JS, so the descriptors are written by hand in the exact shape the
 * generator emits. That shape was read off a live installation rather than guessed —
 * `dsh-mcp-panel` ships hand-written descriptors too, with the same rationale.
 */
import { z } from "zod";

/**
 * A strict codec, in the dual shape DSH accepts.
 *
 * The reference plugin carries both `schema` (a zod instance, read by published
 * harness lines) and `create()` (a factory, read by current master) for the same
 * reason: the two codec generations must both work. Carrying only one makes the
 * plugin mount on some harness versions and fail on others.
 */
export function strictCodec(typeSymbol, schema) {
  return Object.freeze({
    mode: "strict",
    typeSymbol,
    schema,
    create: () => schema,
  });
}

/**
 * Where a managed executable stands. `copies` is every one PATH can reach, in order.
 *
 * `managedByUs` is the one distinction a reader cannot make from the path alone, and the
 * one that was previously left to the UI to guess: a copy under this plugin's `bin\` is
 * installed by us, and any other copy is installed by the machine (WinGet, a package
 * manager, a manual unzip). Rendering both as the same "vrc-get" is how a panel ends up
 * saying 未安装 about a tool that is clearly present and working.
 */
export const TOOL_COPY_SCHEMA = z.object({
  path: z.string(),
  dir: z.string(),
  index: z.number(),
  version: z.string().nullable(),
  managedByUs: z.boolean(),
});

/** One downloadable resource and whether it is already here. */
export const RESOURCE_SCHEMA = z.object({
  kind: z.string(),
  label: z.string(),
  installed: z.boolean(),
  version: z.string().nullable(),
  detail: z.string(),
});

/**
 * The snapshot the settings page renders.
 *
 * Deliberately flat: nested optionals are where `INVALID_TOOL_OUTPUT`-style failures
 * come from. Every field is present, `null` means "not known", and no field means both
 * "absent" and "could not read".
 */
export const SNAPSHOT_SCHEMA = z.object({
  vrcGet: z.object({
    exe: z.string(),
    ownedPresent: z.boolean(),
    ownedVersion: z.string().nullable(),
    onPath: z.boolean(),
    onPathPosition: z.string().nullable(),
    // WHICH COPY WINS, named directly. The panel needs the winner and its owner, not a
    // list it has to sort by `index` and compare against `pluginBin` itself — that
    // duplication is where 「未安装」 came from while a working v1.9.2 sat on PATH.
    inEffectPath: z.string().nullable(),
    inEffectVersion: z.string().nullable(),
    inEffectManagedByUs: z.boolean().nullable(),
    copies: z.array(TOOL_COPY_SCHEMA),
    text: z.string(),
  }),
  resources: z.array(RESOURCE_SCHEMA),
  repositories: z.object({
    path: z.string(),
    present: z.boolean(),
    lines: z.number().nullable(),
    updatedAt: z.string().nullable(),
  }),
  home: z.string(),
  activeJobs: z.number(),
});

/** Progress snapshot of one long-running job. Polled by the panel. */
export const JOB_SCHEMA = z.object({
  id: z.string(),
  label: z.string(),
  phase: z.string(),
  bytes: z.number(),
  total: z.number().nullable(),
  percent: z.number().nullable(),
  message: z.string(),
  error: z.string().nullable(),
  text: z.string(),
  finished: z.boolean(),
});

/** Start an install and get its job id back immediately. */
export const STARTED_SCHEMA = z.object({
  jobId: z.string(),
  label: z.string(),
});

/** Outcome of refreshing the repository list. */
export const REFRESHED_SCHEMA = z.object({
  ok: z.boolean(),
  path: z.string(),
  lines: z.number().nullable(),
  message: z.string(),
});

/**
 * Result of a channel-aware update check. Flat and fully-present for the strict codec.
 *
 * `upToDate` is three-state on purpose: `null` means "not comparable" (preview returns a
 * commit sha, not a version) and must never be rendered as either 有更新 or 已是最新.
 * `latest` is the short human-readable ref; the full ref lives only in `url`.
 */
export const UPDATE_RESULT_SCHEMA = z.object({
  channel: z.string(),
  current: z.string(),
  latest: z.string().nullable(),
  upToDate: z.boolean().nullable(),
  // True when the stable channel has no release to compare against (GitHub 404), which
  // means this installed version is not a published release — a development build. It is
  // a valid answer, not an error, so `error` is null in that case.
  unreleased: z.boolean(),
  url: z.string(),
  error: z.string().nullable(),
});

/** The two channels the panel offers. Kept here as well so the descriptor can validate. */
export const UPDATE_CHANNELS = Object.freeze(["stable", "preview"]);

/**
 * The invocation descriptors, shared verbatim by the Host manifest and the Client
 * contribution.
 *
 * `invocation: { kind: "direct" }` means a plain request/response call. There is no
 * streaming invocation in this shape — progress is polled through `jobStatus`, which
 * is also why the panel survives being closed and reopened mid-download.
 */
export const INVOCATIONS = Object.freeze([
  Object.freeze({
    id: "dsh-vrchat#dshVrchat/status",
    service: "dshVrchat",
    namespace: "dshVrchat",
    method: "status",
    invocation: Object.freeze({ kind: "direct" }),
    parameters: Object.freeze([]),
    result: strictCodec("dsh-vrchat/wire#Snapshot", SNAPSHOT_SCHEMA),
    sourceLocation: Object.freeze({ file: "lib/wire.js", line: 1, column: 1 }),
  }),
  Object.freeze({
    id: "dsh-vrchat#dshVrchat/installVrcGet",
    service: "dshVrchat",
    namespace: "dshVrchat",
    method: "installVrcGet",
    invocation: Object.freeze({ kind: "direct" }),
    parameters: Object.freeze([]),
    result: strictCodec("dsh-vrchat/wire#Started", STARTED_SCHEMA),
    sourceLocation: Object.freeze({ file: "lib/wire.js", line: 1, column: 1 }),
  }),
  Object.freeze({
    id: "dsh-vrchat#dshVrchat/jobStatus",
    service: "dshVrchat",
    namespace: "dshVrchat",
    method: "jobStatus",
    invocation: Object.freeze({ kind: "direct" }),
    parameters: Object.freeze([
      Object.freeze({
        name: "jobId",
        wire: "jobId",
        source: "json",
        codec: strictCodec("dsh-vrchat/wire#JobId", z.string()),
      }),
    ]),
    result: strictCodec("dsh-vrchat/wire#Job", JOB_SCHEMA),
    sourceLocation: Object.freeze({ file: "lib/wire.js", line: 1, column: 1 }),
  }),
  Object.freeze({
    id: "dsh-vrchat#dshVrchat/cancelJob",
    service: "dshVrchat",
    namespace: "dshVrchat",
    method: "cancelJob",
    invocation: Object.freeze({ kind: "direct" }),
    parameters: Object.freeze([
      Object.freeze({
        name: "jobId",
        wire: "jobId",
        source: "json",
        codec: strictCodec("dsh-vrchat/wire#JobId", z.string()),
      }),
    ]),
    result: strictCodec("dsh-vrchat/wire#Job", JOB_SCHEMA),
    sourceLocation: Object.freeze({ file: "lib/wire.js", line: 1, column: 1 }),
  }),
  Object.freeze({
    id: "dsh-vrchat#dshVrchat/refreshRepositories",
    service: "dshVrchat",
    namespace: "dshVrchat",
    method: "refreshRepositories",
    invocation: Object.freeze({ kind: "direct" }),
    parameters: Object.freeze([]),
    result: strictCodec("dsh-vrchat/wire#Refreshed", REFRESHED_SCHEMA),
    sourceLocation: Object.freeze({ file: "lib/wire.js", line: 1, column: 1 }),
  }),
  Object.freeze({
    id: "dsh-vrchat#dshVrchat/checkUpdate",
    service: "dshVrchat",
    namespace: "dshVrchat",
    method: "checkUpdate",
    invocation: Object.freeze({ kind: "direct" }),
    parameters: Object.freeze([
      Object.freeze({
        name: "channel",
        wire: "channel",
        source: "json",
        codec: strictCodec("dsh-vrchat/wire#UpdateChannel", z.enum(UPDATE_CHANNELS)),
      }),
    ]),
    result: strictCodec("dsh-vrchat/wire#UpdateResult", UPDATE_RESULT_SCHEMA),
    sourceLocation: Object.freeze({ file: "lib/wire.js", line: 1, column: 1 }),
  }),
]);

/** The Host Typert manifest. Validated by `@deepseek-ai/dsh-typert-loader` on mount. */
export const HOST_MANIFEST = Object.freeze({
  package: "dsh-vrchat",
  face: "host",
  schemas: Object.freeze([]),
  invocations: INVOCATIONS,
  model: Object.freeze({
    services: Object.freeze([]),
    events: Object.freeze([]),
    objects: Object.freeze([]),
  }),
});

/** The Client Remote contribution. Passed to `ctx.remote.$mount`. */
export const CLIENT_CONTRIBUTION = Object.freeze({
  package: "dsh-vrchat",
  descriptors: INVOCATIONS,
});
