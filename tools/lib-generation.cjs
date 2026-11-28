/**
 * Resolve where the plugin is actually installed.
 *
 * TWO INSTALL SHAPES EXIST, and this helper used to know only one:
 *
 *   generation  `profiles/.generations/live/<name>+<version>+<hash>/node_modules/<pkg>`
 *               what `dsh plugin add <pkg>@<version>` produces
 *   link        `profiles/<profile>/node_modules/<pkg>` — a junction to wherever the
 *               source lives, what `dsh plugin add <pkg>@link:<path>` produces
 *
 * Only looking for a generation meant every `verify-installed-*` check reported
 * 「找不到已安装代」 the moment the plugin was installed by `link:` — a false alarm
 * that says the plugin is missing when it is installed and running. Worse, it invites
 * "just go back to a versioned install" as the fix, which is the opposite of what a
 * development loop needs.
 *
 * A `link:` install is detected by the junction existing at all; its target is
 * read through `realpathSync` so checks compare against the real source tree.
 *
 * Usage:
 *   const { resolveInstalled } = require("./lib-generation.cjs");
 *   const found = resolveInstalled("dsh-vrchat");   // { root, shape, version } | null
 */

const fs = require("node:fs");
const path = require("node:path");

/** Harness home, honouring DSH_HOME. */
function harnessHome() {
  return process.env.DSH_HOME ?? path.join(process.env.APPDATA ?? "", "dsh-desktop", "harness");
}

/** Directory holding every installed generation of every bundle. */
function liveRoot() {
  return path.join(harnessHome(), "profiles", ".generations", "live");
}

/** Newest installed generation whose name starts with `prefix`. */
function newestGeneration(prefix) {
  const root = liveRoot();
  if (!fs.existsSync(root)) return null;
  const candidates = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(prefix))
    .map((entry) => ({
      name: entry.name,
      mtime: fs.statSync(path.join(root, entry.name)).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);
  return candidates.length === 0 ? null : candidates[0].name;
}

/** Absolute path of the newest generation's package directory. */
function newestPackageDir(prefix, packageName) {
  const generation = newestGeneration(prefix);
  if (generation === null) return null;
  return path.join(liveRoot(), generation, "node_modules", packageName);
}

/**
 * Read a package's version from its manifest, or null.
 * @param pkgDir - absolute package directory.
 */
function versionOf(pkgDir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"));
    return typeof manifest.version === "string" ? manifest.version : null;
  } catch {
    return null;
  }
}

/**
 * Where is `packageName` installed for the given profile?
 *
 * Preference order: a `link:` install first (it is the deliberate development shape and
 * its version is the live one), then the newest generation. Returns `null` only when
 * neither shape exists.
 *
 * @param packageName - e.g. `"dsh-vrchat"`.
 * @param options - `{ profile }`, default `"web"`.
 * @returns `{ root, shape, version, linkTarget }` or null.
 */
function resolveInstalled(packageName, options = {}) {
  const profile = options.profile ?? "web";
  const linkedDir = path.join(harnessHome(), "profiles", profile, "node_modules", packageName);

  if (fs.existsSync(linkedDir)) {
    let linkTarget = null;
    try {
      linkTarget = fs.realpathSync(linkedDir);
    } catch {
      linkTarget = null;
    }
    return {
      root: linkedDir,
      realRoot: linkTarget ?? linkedDir,
      shape: "link",
      version: versionOf(linkedDir),
      linkTarget,
    };
  }

  const generation = newestGeneration(`${packageName}+`);
  if (generation === null) return null;
  const root = path.join(liveRoot(), generation, "node_modules", packageName);
  return {
    root,
    realRoot: root,
    shape: "generation",
    version: versionOf(root),
    linkTarget: null,
    generation,
  };
}

module.exports = { harnessHome, liveRoot, newestGeneration, newestPackageDir, resolveInstalled, versionOf };
