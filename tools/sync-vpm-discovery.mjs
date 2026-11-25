/**
 * Keep the vendored `vpm-discovery` skill and its data current.
 *
 * WHAT THIS IS: a fetch-and-store step, nothing more. It downloads two files from
 * `kurotu/vpm-catalog` and writes them under `vendor/vpm-discovery/`:
 *
 *   SKILL.md            the skill itself (Apache-2.0, upstream authorship preserved)
 *   repositories.txt    the list of ALREADY-KNOWN repository URLs
 *
 * WHY `repositories.txt` IS NOT SHIPPED AS A SNAPSHOT: it is 371 lines of URLs that
 * upstream keeps growing, and a frozen copy would go stale silently — the exact
 * anti-pattern this repository has been deleting elsewhere (a hand-maintained list
 * sitting beside a generated one). Fetching it keeps "known" meaning "known as of
 * now".
 *
 * WHY NOTHING IS FETCHED AT RUNTIME BY THE AGENT: the skill is explicitly cold
 * (upstream says "explicit invocation only"), and a skill that only works online is
 * worse than one that is out of date. So the refresh happens HERE, at build time, and
 * the agent reads local files.
 *
 * Usage:
 *   node tools/sync-vpm-discovery.mjs          # fetch and write
 *   node tools/sync-vpm-discovery.mjs --check  # report drift, exit 1 if stale
 *
 * Network: honours HTTPS_PROXY (github raw is unreachable from some networks
 * without it). When the fetch fails the existing files are LEFT ALONE — a broken
 * network must not wipe a working skill.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, "..");
const OUT_DIR = path.join(ROOT, "vendor", "vpm-discovery");

/** Upstream: `kurotu/vpm-catalog`, Apache-2.0. Pinned to `master`, not a tag — the
 *  repository has no releases, and the skill travels with the data it filters. */
const SOURCES = [
  {
    file: "SKILL.md",
    url: "https://raw.githubusercontent.com/kurotu/vpm-catalog/master/.claude/skills/vpm-discovery/SKILL.md",
  },
  {
    file: "repositories.txt",
    url: "https://raw.githubusercontent.com/kurotu/vpm-catalog/master/repositories.txt",
  },
];

/**
 * Fetch one file.
 *
 * Uses the global `fetch` (undici). That runtime does NOT read `HTTPS_PROXY` unless
 * `NODE_USE_ENV_PROXY=1` is set — the opposite of `vrc-get`, which reads it directly.
 * The error message says so, because "fetch failed" alone sends people looking in
 * the wrong place.
 */
async function fetchText(url) {
  let response;
  try {
    response = await fetch(url, { redirect: "follow" });
  } catch (error) {
    throw new Error(
      `${url}\n  ${error?.message ?? error}\n` +
        "  如果这台机器需要代理：undici 不读 HTTPS_PROXY，要额外设 NODE_USE_ENV_PROXY=1。",
    );
  }
  if (!response.ok) throw new Error(`${url}\n  HTTP ${response.status}`);
  return await response.text();
}

const checkOnly = process.argv.includes("--check");
fs.mkdirSync(OUT_DIR, { recursive: true });

let drift = 0;
let failed = 0;

for (const source of SOURCES) {
  const target = path.join(OUT_DIR, source.file);
  const before = fs.existsSync(target) ? fs.readFileSync(target, "utf8") : null;

  let next;
  try {
    next = await fetchText(source.url);
  } catch (error) {
    // Leave the existing file untouched: a network failure must not delete a
    // working skill.
    console.log(`FAIL  ${source.file}  (${String(error.message).split("\n")[0]})`);
    failed++;
    continue;
  }

  const changed = before !== next;
  const verb = checkOnly ? (changed ? "STALE" : "ok   ") : changed ? "写入 " : "未变 ";
  if (changed) drift++;
  if (changed && !checkOnly) fs.writeFileSync(target, next, "utf8");

  const summary =
    source.file === "repositories.txt"
      ? `${next.split("\n").filter((line) => /^https?:/i.test(line)).length} 个仓库 URL`
      : `${next.length} 字符`;
  console.log(`${verb} ${source.file}  (${summary})`);
}

// Attribution lives beside the data, not in a commit message nobody reads later.
// Apache-2.0 requires the licence and the changes to be stated.
const NOTICE = `# 来源与许可

本目录下的文件来自上游，**未经修改地逐字复制**：

- 上游：https://github.com/kurotu/vpm-catalog
- 主管：Apache License 2.0（见同目录 LICENSE-APACHE-2.0）
- 取用路径：\`master\` 分支（该仓库没有 release，技能与它过滤的数据是一起演进的）

| 文件 | 上游路径 | 说明 |
|---|---|---|
| \`SKILL.md\` | \`.claude/skills/vpm-discovery/SKILL.md\` | 技能本体，日文原文 |
| \`repositories.txt\` | \`repositories.txt\` | **已收录**的 VPM 仓库 URL 清单，技能用它做「排除」而非「发现」 |

## 本仓库做了什么改动

**对文件内容：没有改动。** 逐字复制，包括日文原文与格式。

**对使用方式：改了。** 上游技能默认在同仓库里跑、直接读相对路径下的
\`repositories.txt\`；本仓库把它作为**冷技能**分发，并额外提供
\`tools/sync-vpm-discovery.mjs\` 负责拉取更新。刷新命令：

\`\`\`bash
node tools/sync-vpm-discovery.mjs          # 拉取并写入
node tools/sync-vpm-discovery.mjs --check  # 只报告是否过期
\`\`\`

不随包冻结这份快照，是因为它是 371 行且还在增长的清单：冻结的副本会静默过期，
而这正是本仓库在别处一直删掉的那类问题（一份手工维护的清单紧挨着一份生成的清单）。
`;

const noticePath = path.join(OUT_DIR, "SOURCE.md");
if (!checkOnly) fs.writeFileSync(noticePath, NOTICE, "utf8");

console.log("");
if (failed > 0) {
  console.log(`${failed} 个文件拉取失败；已有文件未改动。`);
  process.exitCode = 1;
} else if (checkOnly && drift > 0) {
  console.log(`${drift} 个文件与上游不一致（跑一次不带 --check 的即可更新）。`);
  process.exitCode = 1;
} else {
  console.log(checkOnly ? "与上游一致。" : "完成。");
}
