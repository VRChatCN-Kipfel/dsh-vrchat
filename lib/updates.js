/**
 * Channel-aware update check for this plugin.
 *
 * TWO CHANNELS, TWO TRUTHS:
 *   stable  → the newest git TAG, from `tags.atom`
 *   preview → the main branch HEAD commit, from `commits/main.atom`
 *
 * WHY ATOM, NOT THE API: both feeds are served from github.com rather than api.github.com,
 * so they are not subject to the unauthenticated API rate limit (60/hour). That matters for
 * a button a person may click repeatedly. This repository publishes TAGS, not GitHub
 * Releases — the stable channel has nothing to do with `/releases/latest`.
 *
 * PURE + INJECTED. Every network bound and the local version come in through `deps`, so the
 * selftest can drive both channels without touching the network and without depending on
 * what version happens to be in package.json at test time.
 */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const PLUGIN_REPO = "VRChatCN-Kipfel/dsh-vrchat";
export const CHANNELS = Object.freeze(["stable", "preview"]);

const require = createRequire(import.meta.url);
const FEEDS = Object.freeze({
  stable: `https://github.com/${PLUGIN_REPO}/tags.atom`,
  preview: `https://github.com/${PLUGIN_REPO}/commits/main.atom`,
});

/** The version this installed copy was built from. Read live, never cached at module load. */
export function localVersion(pkgPath = fileURLToPath(new URL("../package.json", import.meta.url))) {
  return String(require(pkgPath).version ?? "");
}

/** Tag page / commit page the panel links out to. The user decides what to do there. */
export function targetUrl(channel, ref) {
  const base = `https://github.com/${PLUGIN_REPO}`;
  if (channel === "stable") return ref ? `${base}/tree/${encodeURIComponent(ref)}` : `${base}/tags`;
  return ref ? `${base}/commit/${encodeURIComponent(ref)}` : `${base}/commits/main`;
}

/** Minimal semver read: `1.0.1-alpha.2` → `[1,0,1,"alpha.2"]`. `null` if unparseable. */
function parseVersion(input) {
  const s = String(input ?? "").replace(/^v/, "");
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(s);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] ?? null };
}

/** Semver prerelease comparison, fully numeric where digits appear (`alpha.2` < `alpha.10`). */
function comparePre(a, b) {
  const left = a.split(".");
  const right = b.split(".");
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const x = left[i];
    const y = right[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) {
      const d = Number(x) - Number(y);
      if (d !== 0) return d;
    } else if (nx !== ny) return nx ? -1 : 1; // numeric identifier sorts below alphanumeric
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

/** -1 / 0 / 1. A release sorts above its own prerelease; otherwise plain numeric compare. */
function compareVersions(a, b) {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.pre === b.pre) return 0;
  if (a.pre === null) return 1;
  if (b.pre === null) return -1;
  return comparePre(a.pre, b.pre);
}

function atomEntries(xml) {
  const out = [];
  const re = /<entry\b[^>]*>([\s\S]*?)<\/entry>/g;
  let m;
  while ((m = re.exec(xml)) !== null) out.push(m[1]);
  return out;
}

/** Tag names from tags.atom, taken from each entry's `<id>` (not the commit-time order). */
function tagNames(xml) {
  return atomEntries(xml)
    .map((entry) => /<id>\s*tag:github\.com,2008:Repository\/[^/<]+\/([^<\/]+)<\/id>/.exec(entry)?.[1] ?? null)
    .filter(Boolean);
}

/** The first entry of commits/main.atom is HEAD; its full sha lives in the `<id>`. */
function headSha(xml) {
  const first = atomEntries(xml)[0];
  return first === undefined ? null : (/Grit::Commit\/([0-9a-f]{40})/.exec(first)?.[1] ?? null);
}

/** Fetch one feed and reduce it to the ref(s) the panel needs. */
async function resolveTarget(channel, deps) {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const response = await fetchImpl(FEEDS[channel], { redirect: "follow", signal: deps.signal });
  if (!response.ok) throw new Error(`GitHub ${FEEDS[channel]}: HTTP ${response.status}`);
  const xml = await response.text();

  if (channel === "stable") {
    const refs = tagNames(xml);
    const parsed = refs.map((raw) => ({ raw, v: parseVersion(raw) })).filter((x) => x.v !== null);
    parsed.sort((a, b) => compareVersions(b.v, a.v)); // highest semantic version first
    const top = parsed[0] ?? null;
    return {
      refs,
      ref: top?.raw ?? null,
      label: top ? top.raw.replace(/^v/, "") : null,
      url: targetUrl("stable", top?.raw ?? null),
    };
  }

  // Keep the full sha for the link, but show only 7 chars — a full commit hash must not be
  // pasted into reports, and the short form is enough to tell two commits apart.
  const sha = headSha(xml);
  return {
    refs: null,
    ref: sha,
    label: sha ? sha.slice(0, 7) : null,
    url: targetUrl("preview", sha),
  };
}

/**
 * Compare the installed copy with one channel's target.
 *
 * Returns a FLAT, fully-present result so a strict codec never sees an omitted field:
 *   { channel, current, latest, upToDate, unreleased, url, error }
 *
 * `unreleased` is true when the installed version is not reachable from any remote tag —
 * either no tags exist, or this copy is ahead of them. That is a valid answer ("development
 * build"), not a failure, so `error` stays null. `upToDate` is null in that case too, and
 * the panel never renders it as either 有更新 or 已是最新.
 */
export async function checkUpdate(channel, deps = {}) {
  const selected = CHANNELS.includes(channel) ? channel : "stable";
  const current = deps.version ?? localVersion();

  let target;
  try {
    target = await resolveTarget(selected, deps);
  } catch (error) {
    return {
      channel: selected,
      current,
      latest: null,
      upToDate: null,
      unreleased: false,
      url: targetUrl(selected, null),
      error: String(error?.message ?? error),
    };
  }

  let upToDate = null;
  let unreleased = false;
  if (selected === "stable") {
    const local = parseVersion(current);
    const tags = (target.refs ?? []).map(parseVersion).filter((v) => v !== null);
    if (tags.length === 0 || local === null) {
      unreleased = true;
    } else {
      const highest = tags.reduce((a, b) => (compareVersions(b, a) > 0 ? b : a));
      const cmp = compareVersions(local, highest);
      if (cmp === 0) upToDate = true;
      else if (cmp < 0) upToDate = false;
      else unreleased = true; // local is ahead of every published tag → development build
    }
  }

  return {
    channel: selected,
    current,
    latest: target.label,
    upToDate,
    unreleased,
    url: target.url,
    error: null,
  };
}
