/**
 * Self-test for `lib/vrchat-service.js` and `lib/wire.js`.
 *
 * The service is driven directly — no Cordis, no bridge — by constructing it with a
 * `deps` bag. That is the point of the `deps` seam: the four methods are the whole
 * contract, and each can be exercised against a temp `DSH_HOME` and a local HTTP
 * server standing in for GitHub.
 *
 * Wire descriptors get their own cases because a malformed one fails at MOUNT time,
 * which is the hardest kind of failure to diagnose from a running app.
 *
 * Usage: node tools/vrchat-service-selftest.cjs
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { pathToFileURL } = require("node:url");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

async function main() {
  const base = path.dirname(__dirname);
  const wire = await import(pathToFileURL(path.join(base, "lib", "wire.js")).href);
  const svcMod = await import(pathToFileURL(path.join(base, "lib", "vrchat-service.js")).href);
  const downloads = await import(pathToFileURL(path.join(base, "lib", "downloads.js")).href);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vrchat-service-"));
  const env = { DSH_HOME: path.join(root, "home"), Path: "" };

  try {
    // ══ wire.js: descriptor shape ═══════════════════════════════════════
    check("导出 6 个 invocation", wire.INVOCATIONS.length === 6, String(wire.INVOCATIONS.length));
    const methods = wire.INVOCATIONS.map((d) => d.method);
    for (const wanted of ["status", "installVrcGet", "jobStatus", "cancelJob", "refreshRepositories", "checkUpdate"]) {
      check(`有 ${wanted} 的 descriptor`, methods.includes(wanted), methods.join(","));
    }
    check(
      "所有 descriptor 的 namespace 一致",
      wire.INVOCATIONS.every((d) => d.namespace === "dshVrchat" && d.service === "dshVrchat"),
    );
    check(
      "所有 descriptor 的 id 唯一",
      new Set(wire.INVOCATIONS.map((d) => d.id)).size === wire.INVOCATIONS.length,
    );
    check(
      "id 以 package# 开头",
      wire.INVOCATIONS.every((d) => d.id.startsWith("dsh-vrchat#")),
      wire.INVOCATIONS[0].id,
    );
    check(
      "每个 result 都是 strict codec 且两种形状都在",
      wire.INVOCATIONS.every(
        (d) => d.result?.mode === "strict" && d.result.schema !== undefined && typeof d.result.create === "function",
      ),
    );
    check(
      "每个 result 都有 typeSymbol",
      wire.INVOCATIONS.every((d) => typeof d.result.typeSymbol === "string" && d.result.typeSymbol.length > 0),
    );

    const paramCounts = wire.INVOCATIONS.map((d) => d.parameters.length);
    check("status 无参数", paramCounts[0] === 0, String(paramCounts[0]));
    check("installVrcGet 无参数", paramCounts[1] === 0, String(paramCounts[1]));
    check("jobStatus 有 1 个参数", paramCounts[2] === 1, String(paramCounts[2]));
    check("jobStatus 的参数名是 jobId", wire.INVOCATIONS[2].parameters[0].name === "jobId", wire.INVOCATIONS[2].parameters[0].name);

    check("HOST_MANIFEST.face 是 host", wire.HOST_MANIFEST.face === "host", wire.HOST_MANIFEST.face);
    check("HOST_MANIFEST 复用同一份 invocations", wire.HOST_MANIFEST.invocations === wire.INVOCATIONS);
    check("CLIENT_CONTRIBUTION 复用同一份 descriptors", wire.CLIENT_CONTRIBUTION.descriptors === wire.INVOCATIONS);
    check("两份的 package 名一致", wire.HOST_MANIFEST.package === wire.CLIENT_CONTRIBUTION.package);

    // Codecs must actually validate what the Host will send.
    const snapshotProbe = wire.SNAPSHOT_SCHEMA;
    check("SNAPSHOT_SCHEMA 可解析", typeof snapshotProbe.parse === "function");
    let snapshotOk = true;
    try {
      snapshotProbe.parse({
        vrcGet: {
          exe: "vrc-get.exe",
          ownedPresent: false,
          ownedVersion: null,
          onPath: false,
          onPathPosition: null,
          // The winner fields are required, and `null` is a value here, not an omission:
          // "no copy wins" is a fact the panel renders differently from "we could not tell".
          inEffectPath: null,
          inEffectVersion: null,
          inEffectManagedByUs: null,
          copies: [],
          text: "",
        },
        resources: [],
        repositories: { path: "/x", present: false, lines: null, updatedAt: null },
        home: "/x",
        activeJobs: 0,
      });
    } catch {
      snapshotOk = false;
    }
    check("SNAPSHOT_SCHEMA 接受合法快照", snapshotOk);

    // ══ service: status with a stubbed detector ═════════════════════════
    //
    // The fixture has to be internally consistent: `renderDetection` marks a copy as ours
    // by comparing its directory against `pluginBin`, so a fixture that names one path for
    // the copy and another for the bin produces no tag at all — and looks self-consistent
    // while doing it. The assertion on 「由 dsh-vrchat 管理」 in the rendered text is what
    // pins the two together.
    const pluginBin = path.join(root, "home", "dsh-vrchat", "bin");
    const oursPath = path.join(pluginBin, "vrc-get.exe");
    const fakeDetection = {
      exe: "vrc-get.exe",
      pluginBin,
      ownedPath: oursPath,
      ownedPresent: true,
      ownedVersion: "1.9.3",
      copies: [
        { path: oursPath, dir: pluginBin, index: 0, version: "1.9.3" },
        { path: "C:\\sys\\vrc-get.exe", dir: "C:\\sys", index: 3, version: "1.9.2" },
      ],
      inEffect: { dir: pluginBin },
      onPath: { present: true, position: "front", index: 0 },
    };
    // ── the registration itself ───────────────────────────────────────────
    //
    // These come FIRST because method assertions alone cannot see a missing registration:
    // a service that merely stores `ctx` in a field still answers every method call while
    // `ctx.get("dshVrchat")` returns undefined and the panel reports
    // `gateway/service-unavailable: active Service "dshVrchat" is unavailable`.
    //
    // A test that only exercises methods cannot see a missing `extends`. So the
    // construction is now asserted directly: the base class must have called
    // `ctx.reflect.provide`, and the wire binding must exist for the Gateway to validate.
    const { ctx: stubCtx, provided } = svcMod.testContext();
    const registration = new svcMod.DshVrchatService(stubCtx, { env });
    check(
      "构造时向 cordis 注册了 dshVrchat",
      provided.some(([name]) => name === "dshVrchat"),
      provided.map(([name]) => name).join(",") || "（什么都没注册）",
    );
    check("Service.name 是 dshVrchat", registration.name === "dshVrchat", String(registration.name));
    check(
      "typertRemote 绑定存在且指向自己",
      registration.typertRemote !== undefined && registration.typertRemote.service === registration,
      registration.typertRemote === undefined ? "（无绑定）" : "present",
    );
    check(
      "wire 命名空间是 dshVrchat",
      registration.typertRemote?.namespace === "dshVrchat",
      String(registration.typertRemote?.namespace),
    );
    const remoteMethods = ["status", "installVrcGet", "jobStatus", "cancelJob", "refreshRepositories", "checkUpdate"];
    check(
      "六个 Remote 方法都在原型上",
      remoteMethods.every((method) => typeof registration[method] === "function"),
      remoteMethods.filter((method) => typeof registration[method] !== "function").join(",") || "all",
    );

    // REGRESSION: the Typert Gateway invokes methods with a receiver that inherits the
    // service prototype but is NOT the exact constructed instance. A `#private` method
    // called from a Remote method brand-checks that receiver and throws
    // "Receiver must be an instance of class DshVrchatService". installVrcGet hit exactly
    // this via `#remember`, so every remote method must survive a prototype-inherited
    // receiver. Drive each method that way with a no-network deps bag.
    {
      const noNet = new svcMod.DshVrchatService(svcMod.testContext().ctx, {
        env,
        fetchImpl: async () => { throw new Error("NO_NETWORK_TEST"); },
      });
      const gatewayReceiver = Object.create(svcMod.DshVrchatService.prototype);
      gatewayReceiver.deps = noNet.deps;
      gatewayReceiver.env = noNet.env;
      gatewayReceiver.jobs = noNet.jobs;
      for (const method of ["status", "installVrcGet", "checkUpdate"]) {
        let err = null;
        try {
          const args = method === "checkUpdate" ? ["stable"] : [];
          await svcMod.DshVrchatService.prototype[method].call(gatewayReceiver, ...args);
        } catch (e) {
          err = String(e?.message ?? e);
        }
        check(
          `${method} 在网关式 receiver 下不触发 brand 错误`,
          err === null || !/Receiver must be an instance/.test(err),
          err ?? "ok",
        );
      }
      // installVrcGet must actually START a job under that receiver, not just avoid the throw.
      const started = await svcMod.DshVrchatService.prototype.installVrcGet.call(gatewayReceiver);
      check("网关式 receiver 下 installVrcGet 返回 jobId", typeof started?.jobId === "string", JSON.stringify(started));
    }

    const service = new svcMod.DshVrchatService(svcMod.testContext().ctx, { env, detect: async () => fakeDetection });

    const status = await service.status();
    check("status.vrcGet.exe", status.vrcGet.exe === "vrc-get.exe", status.vrcGet.exe);
    check("status 报 ownedPresent", status.vrcGet.ownedPresent === true);
    check("status 报 ownedVersion", status.vrcGet.ownedVersion === "1.9.3", status.vrcGet.ownedVersion);
    check("status 报 onPath", status.vrcGet.onPath === true);
    check("status 报 onPathPosition", status.vrcGet.onPathPosition === "front", status.vrcGet.onPathPosition);
    check("status 列出全部副本", status.vrcGet.copies.length === 2, String(status.vrcGet.copies.length));

    // ── who owns the winning copy ─────────────────────────────────────────
    //
    // This is the fact the panel got wrong: it rendered 「vrc-get 未安装」 from
    // `ownedVersion === null` while a working external copy was the one in effect. The
    // fixture below has ours first, so `inEffectManagedByUs` must be true — and a second
    // fixture with only the external copy must report false. Both directions, because a
    // field that is always true is as useless as one that is always false.
    check("inEffect 指向第一份", status.vrcGet.inEffectPath === oursPath, String(status.vrcGet.inEffectPath));
    check("inEffectVersion 是 1.9.3", status.vrcGet.inEffectVersion === "1.9.3", String(status.vrcGet.inEffectVersion));
    check("inEffectManagedByUs 为 true", status.vrcGet.inEffectManagedByUs === true, String(status.vrcGet.inEffectManagedByUs));
    check(
      "副本逐条标注归属",
      status.vrcGet.copies[0].managedByUs === true && status.vrcGet.copies[1].managedByUs === false,
      status.vrcGet.copies.map((copy) => `${copy.dir}=${copy.managedByUs}`).join(", "),
    );

    // The other direction: only an external copy exists. Ours is absent, but vrc-get IS
    // ── the double-mount guard ────────────────────────────────────────────
    //
    // `cordis.patch.yml` mounts this package twice (always-on + inside the preset), so
    // `apply()` runs twice with the same context. Constructing the service in both would
    // call `ctx.reflect.provide("dshVrchat", …)` twice, and cordis treats that as a hard
    // error — the real failure printed
    //
    //     error vrchat-kb: Error: service "dshVrchat" has been registered at <vrchat-kb>
    //
    // on every boot. The guard asserts BOTH halves: a duplicate is rejected by the stub
    // (so a permissive stub cannot hide a regression), and `apply()` gates on the tier.
    {
      const { ctx: sharedCtx } = svcMod.testContext();
      new svcMod.DshVrchatService(sharedCtx, { env });
      let duplicateRejected = false;
      try {
        new svcMod.DshVrchatService(sharedCtx, { env });
      } catch (error) {
        duplicateRejected = /has been registered/.test(String(error?.message));
      }
      check("同一 ctx 重复注册会被拒绝（stub 不比真 cordis 宽松）", duplicateRejected);

      const applySource = fs.readFileSync(path.join(base, "index.js"), "utf8");
      // The detail must describe the OUTCOME, not the failure mode: `check()` prints it on
      // PASS too, so a static 「找不到 tier 门」 appeared next to a green line and read as a
      // contradiction. The match is computed once and reported either way.
      const tierGateFound = /if \(tier !== "preset"\) \{\s*\n\s*new DshVrchatService\(ctx\);/.test(applySource);
      check(
        "apply() 只在非 preset 时构造 service",
        tierGateFound,
        tierGateFound ? "找到 tier 门" : "找不到 tier 门",
      );
    }

    // present and usable — the exact situation that produced the misleading panel.
    const externalOnly = new svcMod.DshVrchatService(svcMod.testContext().ctx, {
      env,
      detect: async () => ({
        ...fakeDetection,
        ownedPresent: false,
        ownedVersion: null,
        copies: [{ path: "C:\\sys\\vrc-get.exe", dir: "C:\\sys", index: 0, version: "1.9.2" }],
        inEffect: { path: "C:\\sys\\vrc-get.exe", dir: "C:\\sys", index: 0, version: "1.9.2" },
        onPath: { present: false, position: null, index: null },
      }),
    });
    const externalStatus = await externalOnly.status();
    check("外部副本在生效时 inEffectManagedByUs 为 false", externalStatus.vrcGet.inEffectManagedByUs === false, String(externalStatus.vrcGet.inEffectManagedByUs));
    check("外部副本版本仍报出来", externalStatus.vrcGet.inEffectVersion === "1.9.2", String(externalStatus.vrcGet.inEffectVersion));
    check("本插件未装时报 null 版本", externalStatus.vrcGet.ownedVersion === null, String(externalStatus.vrcGet.ownedVersion));

    // `vrcGet.text` is still produced — the `vcc_status` tool and anyone reading a log
    // wants one pasteable block — but the PANEL no longer renders it: it restated the
    // rows above it in monospace. The panel's own shape is checked by
    // `settings-wire-check` against `client.js`; these stay on the Host-side string.
    check("status 带渲染文本", /由 dsh-vrchat 管理/.test(status.vrcGet.text), status.vrcGet.text.slice(0, 120));
    // ONE LINE PER COPY, PREFIXED BY ITS SOURCE — and the two sources are kept apart.
    //
    // `copies` is the whole PROCESS PATH, and our `bin` is in it because
    // `prependToHostPath` put it there. Listing it under `PATH:` would report our own
    // process-scoped, non-persistent, self-inserted entry as something the environment
    // provides. So the fixture below (ours at index 0, one external) must yield exactly
    // ONE `PATH:` line plus a `LINK:` line for ours.
    check("PATH 组只有环境那一份", (status.vrcGet.text.match(/^PATH: /gm) ?? []).length === 1, status.vrcGet.text);
    check("我方那份走 LINK 行", /^LINK: .*由 dsh-vrchat 管理/m.test(status.vrcGet.text), status.vrcGet.text);
    check("PATH 组里没有我方那份", !/PATH: .*\\Temp\\.*\\bin\\./.test(status.vrcGet.text), status.vrcGet.text);
    check("外部副本标由外部环境管理", /PATH: .*由外部环境管理/.test(status.vrcGet.text), status.vrcGet.text);
    // One external copy cannot multiply, so this warning must NOT fire here. The next
    // fixture (two externals) is what proves it can.
    check("单份外部时不提示多重生效", !/PATH 多重生效/.test(status.vrcGet.text), status.vrcGet.text);

    // The other direction: TWO external copies must produce the warning. A field that can
    // only ever be absent (or only ever present) is indistinguishable from a broken one,
    // so both states are asserted.
    const twoExternal = new svcMod.DshVrchatService(svcMod.testContext().ctx, {
      env,
      detect: async () => ({
        ...fakeDetection,
        ownedPresent: false,
        ownedVersion: null,
        copies: [
          { path: "C:\\sys\\vrc-get.exe", dir: "C:\\sys", index: 0, version: "1.9.2" },
          { path: "C:\\other\\vrc-get.exe", dir: "C:\\other", index: 3, version: "1.9.0" },
        ],
      }),
    });
    const twoText = (await twoExternal.status()).vrcGet.text;
    check("两份外部时提示多重生效", /PATH 多重生效（首条优先）/.test(twoText), twoText);
    check("两份外部时各占一行", (twoText.match(/^PATH: /gm) ?? []).length === 2, twoText);
    check("status 报 home", status.home === path.join(root, "home", "dsh-vrchat"), status.home);
    check("status 资源有 2 行", status.resources.length === 2, String(status.resources.length));
    check(
      "资源行都带 kind/label/installed/detail",
      status.resources.every((r) => typeof r.kind === "string" && typeof r.installed === "boolean" && typeof r.detail === "string"),
    );
    check("未下载时仓库 present=false", status.repositories.present === false);

    // The snapshot must satisfy its own wire schema — a mismatch here is a mount-time
    // failure in the real app, which is exactly what this catches early.
    let statusValid = true;
    let statusError = "";
    try {
      wire.SNAPSHOT_SCHEMA.parse(status);
    } catch (error) {
      statusValid = false;
      statusError = String(error.message).slice(0, 160);
    }
    check("status() 的输出符合 SNAPSHOT_SCHEMA", statusValid, statusError);

    // ══ service: job lifecycle ═════════════════════════════════════════
    let releaseWorker;
    const gated = downloads.createJob({
      label: "假任务",
      worker: ({ report }) =>
        new Promise((resolve) => {
          report({ phase: downloads.PHASE.downloading, bytes: 10, total: 100 });
          releaseWorker = () => {
            report({ bytes: 100 });
            resolve(null);
          };
        }),
    });
    service.jobs.set(gated.id, gated);

    const started = await service.jobStatus(gated.id);
    check("jobStatus 读出 phase", started.phase === downloads.PHASE.downloading, started.phase);
    check("jobStatus 读出 percent", started.percent === 10, String(started.percent));
    check("jobStatus 带渲染文本", /下载中/.test(started.text), started.text);
    check("未完成时 finished=false", started.finished === false);

    let startedValid = true;
    try {
      wire.JOB_SCHEMA.parse(started);
    } catch {
      startedValid = false;
    }
    check("jobStatus 的输出符合 JOB_SCHEMA", startedValid);

    releaseWorker();
    await gated.done;
    const finished = await service.jobStatus(gated.id);
    check("完成后 finished=true", finished.finished === true);
    check("完成后 percent=100", finished.percent === 100, String(finished.percent));

    let unknownThrew = false;
    try {
      await service.jobStatus("nope");
    } catch {
      unknownThrew = true;
    }
    check("未知 jobId 抛错而不是返回空", unknownThrew);

    // ══ service: cancel ═════════════════════════════════════════════════
    const slow = downloads.createJob({
      label: "慢任务",
      worker: ({ signal }) =>
        new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        }),
    });
    service.jobs.set(slow.id, slow);
    await new Promise((r) => setTimeout(r, 20));
    const cancelled = await service.cancelJob(slow.id);
    check("cancelJob 返回终态", cancelled.finished === true);
    check("cancelJob 后 phase=cancelled", cancelled.phase === downloads.PHASE.cancelled, cancelled.phase);

    // ══ service: refreshRepositories ════════════════════════════════════
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, "http://localhost");
      if (url.pathname === "/repos") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end(["https://a.example/index.json", "https://b.example/vpm.json", "", "# comment", "https://c.example/x.json"].join("\n"));
        return;
      }
      if (url.pathname === "/empty") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("# 只有注释\n");
        return;
      }
      if (url.pathname === "/boom") {
        res.writeHead(500).end("nope");
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const port = server.address().port;

    // Point the module at the local server by overriding fetchImpl's URL handling.
    const localFetch = (url, init) => fetch(`http://127.0.0.1:${port}/repos`, init);

    const refreshed = await svcMod.refreshRepositories(env, { fetchImpl: localFetch });
    check("刷新成功", refreshed.ok === true, JSON.stringify(refreshed));
    check("刷新数出 3 个 URL", refreshed.lines === 3, String(refreshed.lines));
    check("刷新写了文件", fs.existsSync(refreshed.path));
    const afterRefresh = await service.status();
    check("刷新后 status 能看到", afterRefresh.repositories.present === true);
    check("刷新后行数一致", afterRefresh.repositories.lines === 3, String(afterRefresh.repositories.lines));

    let refreshedValid = true;
    try {
      wire.REFRESHED_SCHEMA.parse(refreshed);
    } catch {
      refreshedValid = false;
    }
    check("refreshRepositories 的输出符合 REFRESHED_SCHEMA", refreshedValid);

    // A response with no URLs must NOT overwrite a good file.
    const before = fs.readFileSync(refreshed.path, "utf8");
    const emptyResult = await svcMod.refreshRepositories(env, {
      fetchImpl: (url, init) => fetch(`http://127.0.0.1:${port}/empty`, init),
    });
    const after = fs.readFileSync(refreshed.path, "utf8");
    check("空内容时返回失败", emptyResult.ok === false, JSON.stringify(emptyResult));
    check("空内容不覆盖已有文件", before === after);

    const failResult = await svcMod.refreshRepositories(env, {
      fetchImpl: (url, init) => fetch(`http://127.0.0.1:${port}/boom`, init),
    });
    check("HTTP 500 时返回失败", failResult.ok === false, JSON.stringify(failResult));
    check("失败信息带 HTTP 状态", /HTTP 500/.test(failResult.message), failResult.message);

    // ══ resources reflect what is on disk ═══════════════════════════════
    const serverDir = path.join(env.DSH_HOME, "dsh-vrchat", "downloads", "gamedev-mcp-server", "v9.6.4", "win-x64");
    fs.mkdirSync(serverDir, { recursive: true });
    fs.writeFileSync(path.join(serverDir, "gamedev-mcp-server.exe"), "stub");
    const withServer = await service.status();
    const serverRow = withServer.resources.find((r) => r.kind === "gamedev-mcp-server");
    check("检测到已下载的服务端", serverRow.installed === true, JSON.stringify(serverRow));
    check("报出服务端版本目录", serverRow.version === "v9.6.4", String(serverRow.version));

    server.close();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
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
