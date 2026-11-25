/**
 * What a VRChat project REQUIRES versus what it HAS — read from files, no process.
 *
 * WHY THIS EXISTS AT ALL: `vrc-get info project --json-format 1` on a project that
 * declares `com.vrchat.worlds: 3.x` and has nothing installed answers
 *
 *     {"unity_version":"2022.3.22f1","packages":[]}
 *
 * The unmet requirement is not in the output. `vrc-get` prints `Locked Packages` and
 * `Not Locked but installed Packages` and nothing about "you depend on X and X is not
 * here". ALCOM shows that as 「项目所需的某些软件包未安装」 — it computes it by
 * comparing two fields of one file, and so does this module.
 *
 * That comparison is NOT package resolution: resolution needs repository indexes and
 * belongs to `vrc-get resolve`. This only reports the difference between what the
 * manifest asks for and what the manifest says was installed.
 *
 * Pure: reads `Packages/vpm-manifest.json` and lists `Packages/`, starts no process.
 */
import fs from "node:fs";
import path from "node:path";

/** Read and parse JSON, or null. */
function readJson(absPath) {
  try {
    return JSON.parse(fs.readFileSync(absPath, "utf8"));
  } catch {
    return null;
  }
}

/**
 * The SDK flavour a project declares, from the two ids VRChat publishes.
 * Both pull `com.vrchat.base`; only one of the two top-level ids should be present.
 */
export function sdkFlavour(dependencies) {
  if (dependencies === null || typeof dependencies !== "object") return null;
  if (Object.hasOwn(dependencies, "com.vrchat.worlds")) return "com.vrchat.worlds";
  if (Object.hasOwn(dependencies, "com.vrchat.avatars")) return "com.vrchat.avatars";
  return null;
}

/**
 * Compare required against installed for one project.
 *
 * Every field is always present; `null` means "not read", never "none".
 *
 * @returns `{ present, sdk, required, missing, transitive, unlisted }`
 */
export function readVpmState(projectPath) {
  const project = path.resolve(projectPath ?? "");
  const vpm = readJson(path.join(project, "Packages", "vpm-manifest.json"));
  if (vpm === null || typeof vpm !== "object") {
    return { present: false, sdk: null, required: [], missing: [], transitive: [], unlisted: [] };
  }
  const required = vpm.dependencies ?? {};
  const locked = vpm.locked ?? {};

  const requiredRows = Object.entries(required).map(([id, value]) => ({
    id,
    requested: typeof value?.version === "string" ? value.version : null,
    resolvedVersion: typeof locked[id]?.version === "string" ? locked[id].version : null,
  }));
  const missing = requiredRows.filter((row) => row.resolvedVersion === null).map((row) => row.id);
  // Present in `locked` but not asked for directly: pulled in as someone's dependency.
  const transitive = Object.keys(locked).filter((id) => !Object.hasOwn(required, id));

  // Package folders on disk that are absent from `locked` — the state vrc-get calls
  // "Not Locked but installed". A directory listing is the only source; there is no
  // lock entry to consult.
  let unlisted = [];
  try {
    const onDisk = fs
      .readdirSync(path.join(project, "Packages"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.includes("."))
      .map((entry) => entry.name);
    unlisted = onDisk.filter((name) => !Object.hasOwn(locked, name));
  } catch {
    unlisted = [];
  }

  return {
    present: true,
    sdk: sdkFlavour(required),
    required: requiredRows,
    missing,
    transitive,
    unlisted,
  };
}

/** Render the VPM half as the short block the agent asked for. */
export function renderVpmState(state, projectPath) {
  if (state.present !== true) {
    return `VPM         无 Packages/vpm-manifest.json（不是 VRChat 工程，或包清单缺失）`;
  }
  const lines = [];
  lines.push(`VPM SDK     ${state.sdk ?? "未声明（既非 worlds 也非 avatars）"}`);
  if (state.required.length === 0) {
    lines.push("VPM 需求    空（没有声明任何 VPM 依赖）");
  } else {
    for (const row of state.required) {
      lines.push(
        row.resolvedVersion === null
          ? `  ${row.id}  未安装（要求 ${row.requested ?? "?"}）← 打开 Unity 会报缺包`
          : `  ${row.id}  已安装 v${row.resolvedVersion}`,
      );
    }
  }
  if (state.transitive.length > 0) {
    lines.push(`  随依赖带入  ${state.transitive.join("、")}（不在 dependencies 里，正常）`);
  }
  if (state.unlisted.length > 0) {
    lines.push(`  ⚠ 包目录在但未锁定  ${state.unlisted.join("、")}（vrc-get 称 "Not Locked but installed"）`);
  }
  if (state.missing.length > 0) {
    lines.push(`修复        vrc-get resolve -p "${projectPath}"`);
  }
  return lines.join("\n");
}
