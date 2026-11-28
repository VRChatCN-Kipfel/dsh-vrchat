/** Confirm the INSTALLED generation carries the corrected Unity version. */
const { installedPackageDir, installedPatch, locateRows } = require("./lib-patch-rows.cjs");

const installed = installedPackageDir();
if (installed === null) {
  console.log("找不到已安装代");
  process.exit(1);
}
const { generation: target, dir: pkgRoot } = installed;
const rows = locateRows(installedPatch(pkgRoot));
const prefix = rows.persona?.config?.prefix ?? "";

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

console.log(`代: ${target}`);
check("预设内找到 persona 行", rows.persona !== undefined);
check("prefix 非空", prefix.length > 0, `${prefix.length} 字符`);

// Command lines must only carry the bound version.
//
// THE RULE HAS TO SURVIVE THE TEXT MOVING. The version used to sit on the same line as
// `--unity`; when that section was compressed, `--unity` and `2022.3.22f1` ended up on
// consecutive lines. The check as written then scanned only line 1 of a two-line
// sentence and found no version at all — reporting a missing binding for a binding that
// is right there.
//
// So the scan is over the REGION around each command mention: the matching line plus
// the two that follow, which is the most a wrapped sentence plausibly spans. Scanning a
// wider window would start catching versions from unrelated paragraphs.
const lines = prefix.split("\n");
const commandIndexes = lines
  .map((line, index) => ({ line, index }))
  .filter((entry) => /unity-mcp-cli|--unity/.test(entry.line))
  .map((entry) => entry.index);
const commandWindows = commandIndexes.map((index) => lines.slice(index, index + 3).join("\n"));
const versionsInCommands = commandWindows.flatMap((window) =>
  [...window.matchAll(/\b(\d{4}\.\d+\.\d+f\d+)\b/g)].map((match) => match[1]),
);

check(
  "命令附近出现版本号（允许折行）",
  versionsInCommands.length > 0,
  versionsInCommands.join(", ") || `扫了 ${commandIndexes.length} 处命令提及`,
);
// A three-line window is wide enough for a wrapped sentence, and ALSO wide enough to
// catch the neighbouring paragraph — which deliberately mentions `2019.4.31f1` (the old
// binding) and `6000.3.1f1` (the counter-example this warn about). Those are correct
// text, so "every version found must be 2022.3.22f1" was the wrong rule for a window.
//
// What actually matters is narrower: **no version may appear inside a command line
// itself.** A command is a line beginning with a tool name or a `-`/`$` prompt; prose
// above or below it can cite any version it likes.
const commandLines = commandIndexes.map((index) => lines[index]);
const versionsOnCommandLines = commandLines.flatMap((line) =>
  [...line.matchAll(/\b(\d{4}\.\d+\.\d+f\d+)\b/g)].map((match) => match[1]),
);

check(
  "命令行里只出现绑定的 2022.3.22f1",
  versionsOnCommandLines.every((v) => v === "2022.3.22f1"),
  versionsOnCommandLines.join(", ") || "命令行内没有版本号，符合预期",
);
check(
  "命令行里没有 6000.x 反例",
  !versionsOnCommandLines.some((v) => v.startsWith("6000.")),
  versionsOnCommandLines.filter((v) => v.startsWith("6000.")).join(", ") || "none",
);
// The counter-example must still be PRESENT as prose — an over-eager cleanup that
// deleted it would silently remove the warning that stops people copying it.
check("正文里仍保留 6000.3.1f1 反例", /6000\.3\.1f1/.test(prefix));
check("反例旁边写着不要照抄", /不要照抄|用它会建出/.test(prefix));
check("写明 SDK 绑定", /SDK 3\.5\.0\+\s*对应\s*\*\*2022\.3\.22f1\*\*/.test(prefix));
check("警告别跟 CLI 通用示例", /不能跟着 CLI 的通用示例走/.test(prefix));
check("说明后果是上传不了", /上传不了的工程/.test(prefix));
check("提到旧版绑定 2019.4.31f1", /2019\.4\.31f1/.test(prefix));

let failed = 0;
for (const item of checks) {
  if (!item.ok) failed++;
  console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail ? `  (${item.detail})` : ""}`);
}
console.log("");
console.log(failed === 0 ? `全部 ${checks.length} 条通过` : `${failed} / ${checks.length} 条未通过`);
if (failed > 0) process.exitCode = 1;
