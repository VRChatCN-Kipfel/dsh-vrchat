/**
 * Self-test for `lib/host-path.js`.
 *
 * The important cases are the negative ones and the state-machine ones — prepending
 * twice, removing what was never there, a directory that exists but is empty. Each of
 * those produces a plausible-looking PATH that is quietly wrong, which is the failure
 * class this module exists to prevent.
 *
 * Every environment used here is a fresh object, so the test never touches the real
 * PATH.
 *
 * Usage: node tools/host-path-selftest.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

async function main() {
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "lib", "host-path.js")).href);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "host-path-"));
  const bin = path.join(base, "dsh-vrchat", "bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "vrc-get.exe"), "stub", "utf8");
  const emptyDir = path.join(base, "empty");
  fs.mkdirSync(emptyDir, { recursive: true });

  try {
    // ── pathListIncludes ───────────────────────────────────────────────────
    const delim = path.delimiter;
    check("包含判断：命中", mod.pathListIncludes(`a${delim}${bin}${delim}b`, bin, "win32"));
    check("包含判断：未命中", !mod.pathListIncludes(`a${delim}b`, bin, "win32"));
    check(
      "包含判断：反斜杠与正斜杠等价",
      mod.pathListIncludes(`a${delim}${bin.replace(/\\/g, "/")}${delim}b`, bin, "win32"),
    );
    check("包含判断：尾分隔符不影响", mod.pathListIncludes(`${bin}${delim}`, bin, "win32"));
    check("包含判断：Windows 大小写不敏感", mod.pathListIncludes(bin.toUpperCase(), bin, "win32"));
    check("包含判断：POSIX 大小写敏感", !mod.pathListIncludes("/A/B", "/a/b", "linux"));
    check("包含判断：空字符串安全", !mod.pathListIncludes("", bin, "win32"));

    // ── pathKey ───────────────────────────────────────────────────────────
    check("找到已有的 Path 键", mod.pathKey({ Path: "x" }) === "Path", mod.pathKey({ Path: "x" }));
    check("找到已有的 PATH 键", mod.pathKey({ PATH: "x" }) === "PATH", mod.pathKey({ PATH: "x" }));
    check("没有时给平台默认值", mod.pathKey({}) === (process.platform === "win32" ? "Path" : "PATH"));

    // ── prependToHostPath ─────────────────────────────────────────────────
    const env1 = { Path: "C:\\Windows;C:\\Other" };
    const r1 = mod.prependToHostPath({ dir: bin, exe: "vrc-get.exe", env: env1, platform: "win32" });
    check("首次前置成功", r1.added === true, r1.reason);
    check("前置后排在第一位", env1.Path.startsWith(bin), env1.Path.split(";")[0]);
    check("前置保留了原有内容", env1.Path.endsWith("C:\\Windows;C:\\Other"));

    const r2 = mod.prependToHostPath({ dir: bin, exe: "vrc-get.exe", env: env1, platform: "win32" });
    check("重复前置被拒绝", r2.added === false, r2.reason);
    check("重复前置的原因正确", r2.reason === "already-present", r2.reason);
    check(
      "重复前置不会造成重复条目",
      env1.Path.split(";").filter((p) => p.toLowerCase() === bin.toLowerCase()).length === 1,
      env1.Path,
    );

    // 目录存在但没有目标可执行文件 → 不许前置
    const env2 = { Path: "C:\\Windows" };
    const r3 = mod.prependToHostPath({ dir: emptyDir, exe: "vrc-get.exe", env: env2, platform: "win32" });
    check("空目录不前置", r3.added === false, r3.reason);
    check("空目录的原因正确", r3.reason === "exe-missing", r3.reason);
    check("空目录时 PATH 未变", env2.Path === "C:\\Windows", env2.Path);

    // 目录不存在
    const r4 = mod.prependToHostPath({ dir: path.join(base, "nope"), env: { Path: "" }, platform: "win32" });
    check("不存在的目录不前置", r4.added === false && r4.reason === "dir-missing", r4.reason);

    // 传的是文件不是目录
    const r5 = mod.prependToHostPath({ dir: path.join(bin, "vrc-get.exe"), env: { Path: "" }, platform: "win32" });
    check("文件不是目录", r5.added === false && r5.reason === "not-a-directory", r5.reason);

    // 空 PATH 时的拼接（不能以分隔符开头）
    const env3 = { Path: "" };
    mod.prependToHostPath({ dir: bin, env: env3, platform: "win32" });
    check("空 PATH 拼接后不以分隔符开头", env3.Path === bin, env3.Path);

    // ── removeFromHostPath ────────────────────────────────────────────────
    const env4 = { Path: `x${path.delimiter}${bin}${path.delimiter}y` };
    const rm1 = mod.removeFromHostPath({ dir: bin, env: env4, platform: "win32" });
    check("移除成功", rm1.removed === true && rm1.count === 1, JSON.stringify(rm1));
    check("移除后不留空段", !env4.Path.includes(`${path.delimiter}${path.delimiter}`), env4.Path);
    check("移除后其余条目保留", env4.Path === "x" + path.delimiter + "y", env4.Path);

    const rm2 = mod.removeFromHostPath({ dir: bin, env: env4, platform: "win32" });
    check("移除不存在的条目不报错", rm2.removed === false && rm2.count === 0);

    // 重复条目要全部清掉
    const env5 = { Path: [bin, "z", bin].join(path.delimiter) };
    const rm3 = mod.removeFromHostPath({ dir: bin, env: env5, platform: "win32" });
    check("重复条目全部移除", rm3.count === 2, String(rm3.count));
    check("只剩无关条目", env5.Path === "z", env5.Path);

    // ── describeHostPathEntry ─────────────────────────────────────────────
    const env6 = { Path: [bin, "a"].join(path.delimiter) };
    const d1 = mod.describeHostPathEntry({ dir: bin, env: env6, platform: "win32" });
    check("在第一位时 position=front", d1.present && d1.position === "front", String(d1.position));
    check("排在前面时 aheadOf 为空", Array.isArray(d1.aheadOf) && d1.aheadOf.length === 0);

    const env7 = { Path: ["a", bin].join(path.delimiter) };
    const d2 = mod.describeHostPathEntry({ dir: bin, env: env7, platform: "win32" });
    check("排在后面时 position=behind", d2.present && d2.position === "behind", String(d2.position));
    check("报出挡在前面的目录", d2.aheadOf.includes("a"), JSON.stringify(d2.aheadOf));

    const d3 = mod.describeHostPathEntry({ dir: path.join(base, "absent"), env: env7, platform: "win32" });
    check("不在 PATH 时 present=false", d3.present === false);

    // ── findOnPath ────────────────────────────────────────────────────────
    const fakeStat = (map) => (p) => {
      const key = p.replace(/\\/g, "/").toLowerCase();
      if (map.has(key)) return { isFile: () => true };
      throw new Error("ENOENT");
    };
    const d1n = bin.replace(/\\/g, "/").toLowerCase();
    const other = path.join(base, "other").replace(/\\/g, "/").toLowerCase();
    const env8 = { Path: [bin, path.join(base, "other")].join(path.delimiter) };
    const found = mod.findOnPath({
      exe: "vrc-get",
      env: env8,
      platform: "win32",
      stat: fakeStat(new Map([[`${d1n}/vrc-get.exe`, true], [`${other}/vrc-get.exe`, true]])),
    });
    check("找到两份", found.length === 2, String(found.length));
    check("按 PATH 顺序排", found[0].index === 0 && found[1].index === 1, JSON.stringify(found.map((f) => f.index)));
    check("第一份是前置的那份", found[0].dir === bin, found[0].dir);

    const none = mod.findOnPath({ exe: "vrc-get", env: env8, platform: "win32", stat: fakeStat(new Map()) });
    check("一个都没有时返回空数组", none.length === 0);

    // ── renderToolResolution ──────────────────────────────────────────────
    const text = mod.renderToolResolution({
      exe: "vrc-get",
      ours: bin,
      entries: [{ path: path.join(bin, "vrc-get.exe"), dir: bin, index: 0 }],
    });
    check("渲染标出由 dsh-vrchat 管理", /由 dsh-vrchat 管理/.test(text), text);
  check("只有我方一份时不出现 PATH 组", (text.match(/^PATH: /gm) ?? []).length === 0, text);

    const text2 = mod.renderToolResolution({
      exe: "vrc-get",
      ours: bin,
      entries: [
        { path: path.join(bin, "vrc-get.exe"), dir: bin, index: 0 },
        { path: "C:\\WinGet\\Links\\vrc-get.exe", dir: "C:\\WinGet\\Links", index: 5 },
      ],
    });
    check("两份都报出来", /WinGet/.test(text2) && /由 dsh-vrchat 管理/.test(text2), text2);
    // THE SPLIT: our own directory sits in the process PATH because `prependToHostPath`
    // put it there, so reporting it under the generic PATH list would present our own
    // process-scoped injection back as something the environment provides. It gets its
    // own `LINK:` line, and the `PATH:` group excludes it.
    check("我方那份不混进 PATH 组", (text2.match(/^PATH: /gm) ?? []).length === 1, text2);
    check("我方那份单独一行 LINK:", /^LINK: /m.test(text2), text2);
    check("外部副本标由外部环境管理", /PATH: .*由外部环境管理/.test(text2), text2);
    check("我方副本标由 dsh-vrchat 管理", /LINK: .*由 dsh-vrchat 管理/.test(text2), text2);

    const text3 = mod.renderToolResolution({ exe: "vrc-get", entries: [], checkedDirs: "12" });
    // 文案改成了「未安装（PATH 里没有，查过 N 个目录）」——原来的「不在 PATH 里」是一句
  // 只讲位置的话，读者仍不知道到底有没有。现在一句话同时给出结论（未安装）和依据。
  check("全无时说实话", /环境缺失/.test(text3) && /12/.test(text3), text3);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined ? "" : `  (${item.detail})`}`);
  }
  const failed = checks.filter((item) => !item.ok);
  console.log("");
  console.log(failed.length === 0 ? `全部 ${checks.length} 条通过` : `${failed.length} / ${checks.length} 条未通过`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
