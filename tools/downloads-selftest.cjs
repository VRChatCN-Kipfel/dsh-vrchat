/**
 * Self-test for `lib/downloads.js`.
 *
 * No network: every download runs against a local `http.createServer` that the test
 * starts itself. That matters beyond convenience — the interesting behaviours are
 * failure modes (short content-length, 404, abort mid-stream, hash mismatch), and
 * those cannot be provoked against a real CDN on demand.
 *
 * The one that gets the most attention is **hash mismatch**: the contract is that the
 * file is DELETED, not kept. A wrong file that looks complete is worse than no file,
 * because the next run trusts it.
 *
 * Usage: node tools/downloads-selftest.cjs
 */
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const { pathToFileURL } = require("node:url");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

/** Start a throwaway server; `routes` maps pathname → handler. */
function startServer(routes) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    const handler = routes[url.pathname];
    if (handler === undefined) {
      res.writeHead(404).end("nope");
      return;
    }
    handler(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}` });
    });
  });
}

async function main() {
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "lib", "downloads.js")).href);

  const base = fs.mkdtempSync(path.join(os.tmpdir(), "downloads-"));
  const payload = crypto.randomBytes(64 * 1024);
  const payloadHash = crypto.createHash("sha256").update(payload).digest("hex");

  const routes = {
    "/ok": (req, res) => {
      res.writeHead(200, { "content-length": String(payload.length), "content-type": "application/octet-stream" });
      // Chunked so the progress loop sees more than one chunk.
      let offset = 0;
      const step = 8192;
      const tick = () => {
        if (offset >= payload.length) return res.end();
        res.write(payload.subarray(offset, offset + step));
        offset += step;
        setImmediate(tick);
      };
      tick();
    },
    "/nolen": (req, res) => {
      res.writeHead(200, { "content-type": "application/octet-stream" }); // no content-length
      res.end(payload);
    },
    "/short": (req, res) => {
      // Promises more than it sends, then ends: the classic truncated download.
      res.writeHead(200, { "content-length": String(payload.length * 2) });
      res.end(payload);
    },
    "/slow": (req, res) => {
      res.writeHead(200, { "content-length": String(payload.length * 100) });
      res.write(payload.subarray(0, 1024));
      // Never ends; the test aborts.
    },
    "/release": (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          tag_name: "v9.6.4",
          assets: [
            { id: 111, name: "gamedev-mcp-server-win-x64.zip", size: 47444269, digest: "sha256:abc" },
            { id: 222, name: "SHA256SUMS", size: 689 },
          ],
        }),
      );
    },
  };

  const { server, base: baseUrl } = await startServer(routes);

  try {
    // ── pluginHome / binDir / downloadDir ───────────────────────────────
    const env = { DSH_HOME: path.join(base, "dshhome") };
    check("pluginHome 用 DSH_HOME", mod.pluginHome(env) === path.join(base, "dshhome", "dsh-vrchat"), mod.pluginHome(env));
    check("binDir 在 pluginHome 下", mod.binDir(env).endsWith(path.join("dsh-vrchat", "bin")), mod.binDir(env));
    check(
      "downloadDir 分层到 kind/version/rid",
      mod.downloadDir("mcp-server", "v9.6.4", "win-x64", env) ===
        path.join(base, "dshhome", "dsh-vrchat", "downloads", "mcp-server", "v9.6.4", "win-x64"),
      mod.downloadDir("mcp-server", "v9.6.4", "win-x64", env),
    );
    check("没设 DSH_HOME 时退到 ~/.dsh", mod.pluginHome({}).includes(`${path.sep}.dsh${path.sep}`), mod.pluginHome({}));

    // ── normal download ─────────────────────────────────────────────────
    const dest1 = path.join(base, "out", "ok.bin");
    const seen = [];
    const result1 = await mod.downloadToFile(`${baseUrl}/ok`, dest1, {
      report: (partial) => seen.push(partial),
    });
    check("下载完成", result1.bytes === payload.length, String(result1.bytes));
    check("文件内容一致", Buffer.compare(fs.readFileSync(dest1), payload) === 0);
    check("没有留下 .part", !fs.existsSync(`${dest1}.part`));
    check("进度被分多次报告", seen.length > 2, String(seen.length));
    check("报过 total", seen.some((s) => s.total === payload.length), JSON.stringify(seen[0]));

    // ── no content-length ───────────────────────────────────────────────
    const dest2 = path.join(base, "out", "nolen.bin");
    let sawTotal = "unset";
    await mod.downloadToFile(`${baseUrl}/nolen`, dest2, {
      report: (p) => {
        if (p.total !== undefined) sawTotal = p.total;
      },
    });
    check("没有 content-length 时 total 为 null 而不是猜", sawTotal === null, String(sawTotal));
    check("没有 content-length 也能下完", fs.statSync(dest2).size === payload.length);

    // ── truncated vs declared length ────────────────────────────────────
    //
    // undici itself refuses a body shorter than its declared content-length, so the
    // download throws rather than silently yielding a short file. That is the behaviour
    // worth pinning: the transport already refuses to pretend.
    const dest3 = path.join(base, "out", "short.bin");
    let truncated = null;
    try {
      await mod.downloadToFile(`${baseUrl}/short`, dest3, {});
    } catch (error) {
      truncated = String(error.message ?? error);
    }
    check("声明长度大于实际时下载会失败", truncated !== null, truncated ?? "（居然成功了）");
    check("截断失败后不留下文件", !fs.existsSync(dest3), "应当已删除");
    check("截断失败后不留下 .part", !fs.existsSync(`${dest3}.part`), "应当已删除");

    // …but a truncated file can still arrive from elsewhere (resumed transfer, disk
    // copy). Verification must be the thing that catches it, so test that directly.
    const truncatedFile = path.join(base, "out", "truncated.bin");
    fs.writeFileSync(truncatedFile, payload.subarray(0, 1024));
    const badVerify = await mod.verifyOrDelete(truncatedFile, payloadHash);
    check("截断的文件校验会失败", badVerify.ok === false, JSON.stringify(badVerify));
    check("校验失败后文件被删除", !fs.existsSync(truncatedFile), "应当已删除");

    // ── 404 ─────────────────────────────────────────────────────────────
    let four04 = null;
    try {
      await mod.downloadToFile(`${baseUrl}/missing`, path.join(base, "out", "404.bin"), {});
    } catch (error) {
      four04 = String(error.message);
    }
    check("404 会抛错", four04 !== null && /HTTP 404/.test(four04), String(four04));
    check("404 不留下 .part", !fs.existsSync(path.join(base, "out", "404.bin.part")));

    // ── cancel mid-stream ───────────────────────────────────────────────
    const controller = new AbortController();
    const cancelPromise = mod
      .downloadToFile(`${baseUrl}/slow`, path.join(base, "out", "slow.bin"), { signal: controller.signal })
      .then(() => "resolved")
      .catch((error) => error.message);
    setTimeout(() => controller.abort(), 120);
    const cancelOutcome = await cancelPromise;
    check("取消会抛错", cancelOutcome !== "resolved", String(cancelOutcome));
    check("取消后不留下文件", !fs.existsSync(path.join(base, "out", "slow.bin")), "应当已删除");
    check("取消后不留下 .part", !fs.existsSync(path.join(base, "out", "slow.bin.part")), "应当已删除");

    // ── sha256 + verifyOrDelete ─────────────────────────────────────────
    const goodFile = path.join(base, "out", "good.bin");
    fs.writeFileSync(goodFile, payload);
    check("sha256File 算得对", (await mod.sha256File(goodFile)) === payloadHash);
    const okVerify = await mod.verifyOrDelete(goodFile, payloadHash);
    check("正确哈希通过", okVerify.ok === true, JSON.stringify(okVerify));
    check("通过时不删文件", fs.existsSync(goodFile));

    const okUpper = await mod.verifyOrDelete(goodFile, payloadHash.toUpperCase());
    check("大写哈希也认", okUpper.ok === true);

    const missing = await mod.verifyOrDelete(goodFile, "0".repeat(64));
    check("错误哈希失败", missing.ok === false, JSON.stringify(missing));
    check("错误哈希删掉文件", missing.removed === true && !fs.existsSync(goodFile), JSON.stringify(missing));

    let noExpected = null;
    try {
      await mod.verifyOrDelete(goodFile, "");
    } catch (error) {
      noExpected = String(error.message);
    }
    check("没有期望哈希时抛错（不静默通过）", noExpected !== null && /required/.test(noExpected), String(noExpected));

    // ── createJob state machine ─────────────────────────────────────────
    const job = mod.createJob({
      label: "测试",
      worker: async ({ report }) => {
        report({ phase: mod.PHASE.downloading, bytes: 50, total: 100 });
        report({ bytes: 100 });
        return "ok";
      },
    });
    check("job 有 id", typeof job.id === "string" && job.id.length > 0);
    await job.done;
    const snap = job.snapshot();
    check("job 完成", snap.phase === mod.PHASE.done, snap.phase);
    check("job 百分比算对", snap.percent === 100, String(snap.percent));
    check("job 有 finishedAt", typeof snap.finishedAt === "string", String(snap.finishedAt));

    const failJob = mod.createJob({
      worker: async () => {
        throw new Error("boom");
      },
    });
    await failJob.done;
    const failSnap = failJob.snapshot();
    check("失败的 job 记下错误", failSnap.phase === mod.PHASE.failed && failSnap.error === "boom", JSON.stringify(failSnap.error));
    check("失败的 job 不算完成", failSnap.percent !== 100, String(failSnap.percent));

    const slowJob = mod.createJob({
      worker: ({ signal }) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        }),
    });
    await new Promise((r) => setTimeout(r, 30));
    check("取消前不是终态", slowJob.isTerminal() === false);
    check("cancel 返回 true", slowJob.cancel() === true);
    await slowJob.done;
    check("取消后是终态", slowJob.isTerminal() === true);
    check("取消后 phase=cancelled", slowJob.snapshot().phase === mod.PHASE.cancelled, slowJob.snapshot().phase);
    check("已终态再 cancel 返回 false", slowJob.cancel() === false);

    // A worker that never sets a phase must still end in `done`, not hang at `queued`.
    const lazyJob = mod.createJob({ worker: async () => 42 });
    await lazyJob.done;
    check("worker 未设 phase 也归为 done", lazyJob.snapshot().phase === mod.PHASE.done, lazyJob.snapshot().phase);

    // ── parseVersion ────────────────────────────────────────────────────
    //
    // The regression these pin: `\b(\d+\.\d+\.\d+)` does not match `v24.9.0` at all
    // (`v` and `2` are both word characters), and on `v9.6.4.0` it matches from
    // `6.4.0`. Both were live in two modules before this test existed.
    check("v 前缀能解析", mod.parseVersion("v24.9.0") === "24.9.0", String(mod.parseVersion("v24.9.0")));
    check("四段版本不取中段", mod.parseVersion("v9.6.4.0") === "9.6.4", String(mod.parseVersion("v9.6.4.0")));
    check("带预发布后缀", mod.parseVersion("v2.0.0-beta.1") === "2.0.0-beta.1", String(mod.parseVersion("v2.0.0-beta.1")));
    check("带前缀文字", mod.parseVersion("vrc-get 1.9.2") === "1.9.2", String(mod.parseVersion("vrc-get 1.9.2")));
    check("裸版本号", mod.parseVersion("1.9.3") === "1.9.3", String(mod.parseVersion("1.9.3")));
    check("没有版本时返回 null", mod.parseVersion("no version here") === null, String(mod.parseVersion("no version here")));
    check("空输入返回 null", mod.parseVersion("") === null);
    check("带换行也能解析", mod.parseVersion("v1.9.2\r\n") === "1.9.2", String(mod.parseVersion("v1.9.2\r\n")));

    // ── parseSha256Sums ─────────────────────────────────────────────────
    const sums = mod.parseSha256Sums(
      [
        "99cb2e23ab9903ca0d31f9bb6951b50fa855555f33d80679c5a656d6b52ec7ee  gamedev-mcp-server-win-x64.zip",
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef *starred.zip",
        "# a comment",
        "",
        "not a hash line",
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa  ./dotted.zip",
      ].join("\n"),
    );
    check("解析普通行", sums.get("gamedev-mcp-server-win-x64.zip")?.startsWith("99cb"), sums.get("gamedev-mcp-server-win-x64.zip"));
    check("解析带 * 的行", sums.has("starred.zip"), JSON.stringify([...sums.keys()]));
    check("剥离 ./ 前缀", sums.has("dotted.zip"), JSON.stringify([...sums.keys()]));
    check("跳过注释与垃圾行", sums.size === 3, String(sums.size));
    check("哈希转小写", sums.get("starred.zip") === "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");

    // ── fetchLatestRelease ──────────────────────────────────────────────
    // The impl rewrites the GitHub URL onto the local server; everything else (headers,
    // redirect handling, response parsing) is the real code path.
    const fetchImpl = (url, init) => fetch(`${baseUrl}/release`, init);
    const release = await mod.fetchLatestRelease("owner/repo", { fetchImpl });
    check("拿到 tag", release.tag === "v9.6.4", release.tag);
    check("拿到两个 asset", release.assets.length === 2, String(release.assets.length));
    check("asset 有 apiUrl", release.assets[0].apiUrl.includes("/releases/assets/111"), release.assets[0].apiUrl);
    check("asset 有 size", release.assets[0].size === 47444269, String(release.assets[0].size));
    check("digest 缺省为 null", release.assets[1].digest === null, String(release.assets[1].digest));

    // ── renderJob ───────────────────────────────────────────────────────
    check("渲染：下载中带百分比", /下载中 50%/.test(mod.renderJob({ phase: "downloading", bytes: 50, total: 100, percent: 50 })), mod.renderJob({ phase: "downloading", bytes: 50, total: 100, percent: 50 }));
    check("渲染：失败带原因", /失败：boom/.test(mod.renderJob({ phase: "failed", error: "boom" })), "");
    check("渲染：进度未知时不编百分比", /进度未知/.test(mod.renderJob({ phase: "downloading", bytes: 10, total: null, percent: null })), "");
    check("渲染：完整报告完成", /完成/.test(mod.renderJob({ phase: "done", message: "v9.6.4" })), "");

    // ── formatBytes ─────────────────────────────────────────────────────
    check("formatBytes 0", mod.formatBytes(0) === "0 B", mod.formatBytes(0));
    check("formatBytes KB", mod.formatBytes(2048) === "2 KB", mod.formatBytes(2048));
    check("formatBytes MB", /45\.2 MB/.test(mod.formatBytes(47444269)), mod.formatBytes(47444269));
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }

  for (const item of checks) {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined || item.detail === "" ? "" : `  (${item.detail})`}`);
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
