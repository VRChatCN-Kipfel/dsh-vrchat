/**
 * Validate our Typert manifest against the REAL loader before touching the running app.
 *
 * WHY THIS EXISTS: a malformed manifest fails at MOUNT time — the plugin either does not
 * load or its namespace never appears, and the error surfaces far from the descriptor
 * that caused it. The loader's validator is a plain function inside
 * `@deepseek-ai/dsh-typert-loader`, so it can be called directly against a candidate
 * manifest. That turns "restart and hope" into a sub-second check.
 *
 * This is the same principle the rest of the repo uses: borrow the Host's own
 * implementation rather than re-deriving its rules from a document.
 *
 * Usage: node tools/typert-manifest-check.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// `fileURLToPath` rather than decoding `import.meta.url` by hand: the workspace path
// contains Chinese characters and a space, and a manual `%20`-style decode produced a
// double-encoded path (`%25E6%25...`) on this very machine.
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const HOST = "D:/Program Files/DSH Desktop/resources/app.asar.unpacked/node_modules/@deepseek-ai";

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

/**
 * Pull `validateTypertManifest` out of the loader bundle.
 *
 * It is not exported by the package, so the function source is located and evaluated in
 * isolation. That is a deliberate reading of the implementation rather than a copy: if
 * the loader's rules change, this check changes with them — a hand-copied rule set would
 * silently go stale and start passing manifests the real loader rejects.
 */
function extractValidator() {
  const file = path.join(HOST, "dsh-typert-loader/lib/index.js");
  const source = fs.readFileSync(file, "utf8");

  const start = source.indexOf("function validateTypertManifest(");
  if (start === -1) throw new Error("找不到 validateTypertManifest —— loader 结构已变，这个检查需要更新");

  // Walk braces from the opening `{` of the function body to its matching close.
  let depth = 0;
  let began = false;
  let end = -1;
  for (let i = start; i < source.length; i++) {
    const ch = source[i];
    if (ch === "{") {
      depth++;
      began = true;
    } else if (ch === "}") {
      depth--;
      if (began && depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  if (end === -1) throw new Error("无法确定 validateTypertManifest 的范围");

  // The helpers it calls live beside it; take the whole span from the function to the
  // last helper and evaluate it as one unit.
  const tail = source.slice(start, end);
  const helperNames = ["requireObject", "requireArray", "requireString", "requireDocumentation", "requireMembers", "requireTypes", "requireInvocation", "requireStrictCodec"];
  let combined = tail;
  for (const helper of helperNames) {
    const at = source.indexOf(`function ${helper}(`);
    if (at === -1) continue;
    let d = 0;
    let b = false;
    let close = -1;
    for (let i = at; i < source.length; i++) {
      const ch = source[i];
      if (ch === "{") {
        d++;
        b = true;
      } else if (ch === "}") {
        d--;
        if (b && d === 0) {
          close = i + 1;
          break;
        }
      }
    }
    if (close !== -1) combined += `\n${source.slice(at, close)}`;
  }

  const memberKinds = source.match(/const MEMBER_KINDS = new Set\(\[[\s\S]*?\]\);/);
  if (memberKinds !== null) combined = `${memberKinds[0]}\n${combined}`;

  const factory = new Function(`${combined}\nreturn validateTypertManifest;`);
  return factory();
}

async function main() {
  const wire = await import(pathToFileURL(path.join(ROOT, "lib", "wire.js")).href);

  // ── the manifest passes the real loader ──────────────────────────────
  const validate = extractValidator();
  let error = null;
  try {
    validate("dsh-vrchat", wire.HOST_MANIFEST);
  } catch (e) {
    error = e;
  }
  check("HOST_MANIFEST 通过真实 loader 校验", error === null, error === null ? "" : String(error.message).slice(0, 200));

  // ── negative controls: prove the validator is live ───────────────────
  //
  // A check that only ever says "pass" is not evidence. Each of these breaks one rule
  // the loader enforces, so a green run means the validation actually ran.
  const breakPackage = { ...wire.HOST_MANIFEST, package: "someone-else" };
  check(
    "package 名不符会被拒",
    throws(() => validate("dsh-vrchat", breakPackage)),
    errText(() => validate("dsh-vrchat", breakPackage)),
  );

  const breakFace = { ...wire.HOST_MANIFEST, face: "client" };
  check("face 不是 host 会被拒", throws(() => validate("dsh-vrchat", breakFace)), errText(() => validate("dsh-vrchat", breakFace)));

  const breakSchemas = { ...wire.HOST_MANIFEST, schemas: "nope" };
  check("schemas 不是数组会被拒", throws(() => validate("dsh-vrchat", breakSchemas)));

  const breakCodec = JSON.parse(JSON.stringify({ ...wire.HOST_MANIFEST, invocations: [] }));
  const noCreate = {
    ...wire.HOST_MANIFEST,
    invocations: [{ ...wire.INVOCATIONS[0], result: { mode: "strict", typeSymbol: "x" } }],
  };
  check("codec 缺 create() 会被拒", throws(() => validate("dsh-vrchat", noCreate)), errText(() => validate("dsh-vrchat", noCreate)));

  const looseCodec = {
    ...wire.HOST_MANIFEST,
    invocations: [{ ...wire.INVOCATIONS[0], result: { mode: "loose", typeSymbol: "x", create: () => null } }],
  };
  check("codec 不是 strict 会被拒", throws(() => validate("dsh-vrchat", looseCodec)), errText(() => validate("dsh-vrchat", looseCodec)));

  const badParamSource = {
    ...wire.HOST_MANIFEST,
    invocations: [
      {
        ...wire.INVOCATIONS[2],
        parameters: [{ name: "jobId", wire: "jobId", source: "query", codec: wire.INVOCATIONS[2].parameters[0].codec }],
      },
    ],
  };
  check("参数 source 非法会被拒", throws(() => validate("dsh-vrchat", badParamSource)));

  const dupWire = {
    ...wire.HOST_MANIFEST,
    invocations: [
      {
        ...wire.INVOCATIONS[2],
        parameters: [
          { name: "a", wire: "jobId", source: "json", codec: wire.INVOCATIONS[2].parameters[0].codec },
          { name: "b", wire: "jobId", source: "json", codec: wire.INVOCATIONS[2].parameters[0].codec },
        ],
      },
    ],
  };
  check("重复的 wire 字段会被拒", throws(() => validate("dsh-vrchat", dupWire)));

  check("空 invocations 也合法（清单可以没有方法）", !throws(() => validate("dsh-vrchat", { ...wire.HOST_MANIFEST, invocations: [] })));

  // ── the REAL typert.js must import cleanly ───────────────────────────
  //
  // THE GAP THIS CLOSES: every check above imported `lib/wire.js` directly and
  // validated its `HOST_MANIFEST` object. None of them ever imported `typert.js` — the
  // file the loader actually loads. So a wrong relative specifier inside it
  // (`"./wire.js"` when wire lives in `lib/`) sailed through: the manifest was valid,
  // the export was declared, the file existed, and DSH still refused to boot with
  //
  //     typert-loader: dsh-vrchat exports "./typert" but importing …\typert.js failed:
  //     Cannot find module …\wire.js
  //
  // A tool that checks everything EXCEPT the thing under test is the same failure this
  // repository keeps finding: the assertion was adjacent to the defect, not on it.
  let realTypert = null;
  let realError = null;
  try {
    realTypert = await import(pathToFileURL(path.join(ROOT, "typert.js")).href);
  } catch (error) {
    realError = error;
  }
  check("typert.js 能被真实 import（不只是文件存在）", realError === null, String(realError?.message ?? "").slice(0, 200));
  check("typert.js 导出 TYPERT", realTypert?.TYPERT !== undefined);
  if (realTypert?.TYPERT !== undefined) {
    check("typert.js 的 TYPERT 就是 wire 里那份", realTypert.TYPERT === wire.HOST_MANIFEST);
    let typertValid = true;
    let typertErr = "";
    try {
      validate("dsh-vrchat", realTypert.TYPERT);
    } catch (error) {
      typertValid = false;
      typertErr = String(error.message).slice(0, 160);
    }
    check("typert.js 导出的清单通过 loader 校验", typertValid, typertErr);
  }

  // ── package.json must point at the manifest ──────────────────────────
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const typertExport = pkg.exports?.["./typert"];
  check("package.json 声明了 ./typert 导出", typertExport !== undefined, JSON.stringify(typertExport));
  if (typertExport !== undefined) {
    const target = typeof typertExport === "string" ? typertExport : typertExport.default;
    check("导出目标是个相对路径", typeof target === "string" && target.startsWith("./"), String(target));
    check("导出目标文件存在", typeof target === "string" && fs.existsSync(path.join(ROOT, target)), String(target));
  }

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined || item.detail === "" ? "" : `  (${item.detail})`}`);
  }
  const failed = checks.filter((item) => !item.ok);
  console.log("");
  console.log(failed.length === 0 ? `全部 ${checks.length} 条通过` : `${failed.length} / ${checks.length} 条未通过`);
  if (failed.length > 0) process.exitCode = 1;
}

function throws(fn) {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

function errText(fn) {
  try {
    fn();
    return "";
  } catch (error) {
    return String(error.message).slice(0, 120);
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
