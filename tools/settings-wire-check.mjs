/**
 * Wiring check for the settings tab.
 *
 * `index.js` and `client.js` cannot be imported as-is outside DSH: their
 * `@deepseek-ai/*` imports only resolve inside the Host's loader. So each is copied to
 * a scratch directory with those imports patched out, then driven with a stub context.
 *
 * EVERY TEMPORARY FILE LIVES UNDER D:\.cache, NOT THE WORKSPACE. That is not tidiness —
 * on this machine, deleting a file inside `D:\新建文件夹 (2)` kills the process with
 * `0xC0000409` (STATUS_STACK_BUFFER_OVERRUN), reproducibly, while the identical
 * write+delete under an ASCII path exits cleanly. Keeping scratch files out of the CJK
 * path removes the confound entirely, so a non-zero exit here can only mean the check
 * itself failed.
 *
 * Usage: node tools/settings-wire-check.mjs
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
/** Scratch root: ASCII path, no CJK — see the header note. */
const SCRATCH = path.join("D:" + path.sep + ".cache", "settings-wire");

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

fs.rmSync(SCRATCH, { recursive: true, force: true });
fs.mkdirSync(SCRATCH, { recursive: true });

try {
  // ══ 1. index.js in a child process ═════════════════════════════════════
  //
  // Run in a child so a crash in the module graph cannot take this checker down, and
  // so the exit status is observable separately from the printed result.
  const indexSource = fs.readFileSync(path.join(ROOT, "index.js"), "utf8");
  const indexPatched = indexSource
    .replace(/import z from "@deepseek-ai\/schemastery";/, "const z = globalThis.__z;")
    .replace(/import \{ defineTool \} from "@deepseek-ai\/dsh-tools";/, "const defineTool = (d) => d;");

  // The patched copy has to sit beside the real `lib/` so its relative imports resolve.
  //
  // Copied FILE BY FILE rather than with `cpSync`. `fs.cpSync` on this machine dies with
  // `0xC0000409` when the source tree lives under `D:\新建文件夹 (2)` — a path whose name
  // combines CJK, a space and parentheses. Individual `readdirSync` + `copyFileSync`
  // over the same tree exits cleanly, so the recursive helper is what breaks, not the
  // path or the operation. Using the primitives avoids the copier entirely.
  const copyTree = (from, to) => {
    fs.mkdirSync(to, { recursive: true });
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      const target = path.join(to, entry.name);
      if (entry.isDirectory()) copyTree(source, target);
      else fs.copyFileSync(source, target);
    }
  };
  copyTree(path.join(ROOT, "lib"), path.join(SCRATCH, "lib"));
  copyTree(path.join(ROOT, "data"), path.join(SCRATCH, "data"));

  // The scratch copy lives under `D:\.cache`, which has no `node_modules`, so its bare
  // imports (`zod`, `yaml`) would not resolve. Copy those two packages across rather
  // than pointing NODE_PATH at the workspace: the whole reason the scratch copy exists
  // is to keep this check's file operations off the CJK path, and a NODE_PATH back into
  // it would reintroduce exactly the traversal that crashes.
  //
  // `@deepseek-ai/*` now needs the same treatment. `index.js` reaches
  // `lib/vrchat-service.js`, which imports `@deepseek-ai/dsh-typert-protocol`, which
  // imports `@deepseek-ai/cordis`, which imports `@deepseek-ai/cosmokit`. Those are
  // peerDependencies supplied by the Host at runtime, so they resolve from the
  // workspace — but the scratch copy is outside it. It is the whole subtree (1.9 MB) or
  // nothing: copying only the leaf fails on the next link of the chain, and a partial
  // copy is how this check silently reported 「注册了 0 个工具」 instead of saying why.
  for (const dep of ["zod", "yaml"]) {
    const from = path.join(ROOT, "node_modules", dep);
    if (fs.existsSync(from)) copyTree(from, path.join(SCRATCH, "node_modules", dep));
  }
  const scopedFrom = path.join(ROOT, "node_modules", "@deepseek-ai");
  if (fs.existsSync(scopedFrom)) copyTree(scopedFrom, path.join(SCRATCH, "node_modules", "@deepseek-ai"));

  fs.writeFileSync(path.join(SCRATCH, "index.mjs"), indexPatched, "utf8");

  const runner = `
import { pathToFileURL } from "node:url";
const noop = new Proxy({}, { get: (_t, k) => (k === "default" ? () => noop : () => noop) });
globalThis.__z = noop;
const mod = await import(pathToFileURL(${JSON.stringify(path.join(SCRATCH, "index.mjs"))}).href);
const tools = [];
const stubs = {
  logger: { warn() {}, info() {}, debug() {}, error() {} },
  systemPrompt: { section: () => () => {} },
  tools: { register: (d) => (tools.push(d.name), () => {}) },
  effect: (fn) => { fn(); return () => {}; },
  get: () => undefined,
  inject: (n, cb) => { cb(stubs); return () => {}; },
  on: () => () => {},
  // \`apply()\` constructs the Typert Remote service, whose base constructor calls
  // \`ctx.reflect.provide(name, instance)\`. Without this the whole apply throws before it
  // registers a single tool, and the tool count silently reads 0.
  reflect: { provide: () => {} },
};
mod.apply(stubs, { tier: "lite" });
process.stdout.write("RESULT:" + JSON.stringify({ tools }) + "\\n");
process.exit(0);
`;
  fs.writeFileSync(path.join(SCRATCH, "run-index.mjs"), runner, "utf8");
  const child = spawnSync(process.execPath, [path.join(SCRATCH, "run-index.mjs")], {
    cwd: SCRATCH,
    encoding: "utf8",
  });

  const line = String(child.stdout ?? "")
    .split("\n")
    .find((l) => l.startsWith("RESULT:"));
  check("index.js 的 apply() 跑出了结果", line !== undefined, String(child.stderr ?? "").slice(0, 200) || "(无输出)");
  check("子进程正常退出（0）", child.status === 0, `exit=${child.status}`);

  let tools = [];
  if (line !== undefined) {
    try {
      tools = JSON.parse(line.slice("RESULT:".length)).tools ?? [];
    } catch {
      tools = [];
    }
  }
  check("注册了 11 个工具", tools.length === 11, String(tools.length));
  check("含 vcc_status", tools.includes("vcc_status"), tools.join(","));
  check("含 vpm_status", tools.includes("vpm_status"));
  check("不再有 install_mcp", !tools.includes("install_mcp"));

  // ══ 2. Host service ═══════════════════════════════════════════════════
  const svc = await import(pathToFileURL(path.join(ROOT, "lib", "vrchat-service.js")).href);
  check("vrchat-service 可导入", typeof svc.DshVrchatService === "function");
  // `DshVrchatService` extends `TypertRemoteService`, whose constructor calls `Service`'s,
  // which calls `ctx.reflect.provide(...)`. Passing `null` now throws before the instance
  // exists — so the stub comes from the module itself, which also RECORDS what got
  // provided. That record is the assertion that was missing while the service silently
  // was not registered at all.
  const { ctx: serviceCtx, provided } = svc.testContext();
  const instance = new svc.DshVrchatService(serviceCtx, {
    env: { DSH_HOME: path.join(SCRATCH, "home"), Path: "" },
  });
  check(
    "构造时注册了 cordis service dshVrchat",
    provided.some(([name]) => name === "dshVrchat"),
    provided.map(([name]) => name).join(",") || "（什么都没注册）",
  );
  check(
    "实例带 typertRemote 绑定",
    instance.typertRemote?.serviceKey === "dshVrchat",
    String(instance.typertRemote?.serviceKey),
  );
  for (const method of ["status", "installVrcGet", "jobStatus", "cancelJob", "refreshRepositories"]) {
    check(`有 ${method} 方法`, typeof instance[method] === "function");
  }

  // ══ 2b. renderDetection ══════════════════════════════════════════════
  //
  // NO ASSERTION ABOUT HOW THE PANEL LOOKS, and none that a given sentence is still on it.
  // Those can only fail when the wording or the style is edited on purpose, and they cannot
  // fail while the page is actually broken — the human reading the panel is the observer
  // for that. Keeping them only teaches everyone to ignore a red run.
  //
  // What IS pinned below is `renderDetection`, because it COMPUTES an ordering: which copy
  // wins can be wrong in a way nobody notices until they run the wrong binary.

  // The per-copy rendering lives in ONE place — `lib/vrcget.js` — so the panel and
  // `vcc_status` cannot drift apart.
  const renderSource = fs.readFileSync(path.join(ROOT, "lib", "vrcget.js"), "utf8");

  // 「首条优先」 is kept as a string assertion on purpose: it is the exact wording the user
  // asked for, so the check guards a specification rather than a description of the code.
  check("多条时提示首条优先", /首条优先/.test(renderSource));

  // PRIORITY ORDER, NOT SOURCE GROUPS.
  //
  // `copies` comes from `findOnPath`, which walks the process PATH front to back, so the
  // array is already in resolution order and `copies[0]` is the copy that runs. Grouping
  // it into "ours, then the environment" threw that away — and since `prependToHostPath`
  // inserts our `bin` at the FRONT, ours is usually index 0, so printing it last said the
  // opposite of the truth.
  //
  // The prefix records WHERE a copy came from; its position records WHEN it wins. Two
  // questions, two axes. These assertions hold them apart:
  check(
    "遍历的是原始 copies（保留 PATH 顺序）",
    /for \(const copy of inPath\)/.test(renderSource),
  );
  check(
    "每行按归属选前缀，而不是分组重排",
    /ours \? "LINK" : "PATH"/.test(renderSource),
  );
  check(
    "PATH 顺序不做二次排序",
    !/\.sort\(/.test(renderSource.slice(renderSource.indexOf("export function renderDetection"))),
  );
  // Ours-but-not-on-PATH is the one case that is NOT in priority order, because it is not
  // in the race at all. It must say so rather than silently looking like the winner.
  check(
    "不在 PATH 的本插件副本会标注出来",
    /未在 PATH/.test(renderSource),
  );
  check(
    "未装时打印 内置管理器 未安装",
    /if \(!detection\.ownedPresent\)[\s\S]{0,120}内置管理器 未安装/.test(renderSource),
  );

  // ══ 3. client.js with a fake loader ═══════════════════════════════════
  const clientSource = fs.readFileSync(path.join(ROOT, "client.js"), "utf8");
  const clientCopy = path.join(SCRATCH, "client.mjs");
  fs.writeFileSync(
    clientCopy,
    clientSource.replace("window.__ModuleLoader__.load({", "globalThis.__LOADED__ = ({").replace(/\n\}\);\s*$/, "\n});\n"),
    "utf8",
  );

  let clientError = null;
  try {
    await import(`${pathToFileURL(clientCopy).href}?v=${Date.now()}`);
  } catch (error) {
    clientError = error;
  }
  // ── ordering: the section must be registered before anything that can hang ──
  //
  // A source-order assertion is the only way to guard this: registering after an `await`
  // means a mount that never settles produces no row at all, and no unit test of the
  // component can observe a failure that lives in `apply()`'s statement order.
  {
    const stripped = clientSource
      .slice(clientSource.indexOf("async apply(ctx)"))
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const registerAt = stripped.indexOf('ctx.slots.inject("settings.section"');
    const awaitAt = stripped.indexOf("await ");
    check(
      "settings.section 在任何 await 之前注册",
      registerAt > 0 && (awaitAt === -1 || registerAt < awaitAt),
      `注册 offset ${registerAt}，首个 await offset ${awaitAt}`,
    );
  }

  check("client.js 能被求值", clientError === null, clientError === null ? "" : String(clientError.message).slice(0, 260));

  const loaded = globalThis.__LOADED__;
  check("client.js 调用了 load()", loaded !== undefined && typeof loaded?.factory === "function");

  if (loaded !== undefined && typeof loaded.factory === "function") {
    const fakeReact = {
      createElement: (...args) => ({ args }),
      useState: () => [null, () => {}],
      useEffect: () => {},
    };
    const plugin = loaded.factory((spec) => {
      if (spec === "react") return fakeReact;
      throw new Error(`unexpected require: ${spec}`);
    });

    check("inject 含 slots", plugin.inject.includes("slots"), JSON.stringify(plugin.inject));
    // `remote` must NOT be a declared inject entry: a cordis inject entry is a HARD GATE,
    // so declaring a service this composition may not provide means apply() never runs —
    // which is what hid the sidebar row for six rounds. It is looked up lazily instead.
    // Both levels are required, exactly as `dsh-mcp-panel` does it:
    //   plugin-level `remote`          → gives the parent service object
    //   scoped      `remote.dshVrchat` → gives the mounted namespace
    // Dropping the plugin-level declaration produced
    // `cannot get property "remote.dshVrchat" without inject` even though the namespace
    // existed — the error names the property asked for, not the missing gate.
    check("inject 含 remote（cordis 只解析注入过的服务属性）", plugin.inject.includes("remote"), JSON.stringify(plugin.inject));
    check("命名空间走 scoped inject 的 scope.remote", clientSource.includes("scope.remote.dshVrchat.status()"));

    /** Drive one apply() pass; `withNamespace` decides whether `ctx.inject` fires. */
    const run = async (withNamespace) => {
      const slots = [];
      const injectTargets = [];
      const mounts = [];
      const ctx = {
        slots: {
          inject: (name, cb) => {
            injectTargets.push(name);
            cb();
            return () => {};
          },
          register: (options) => {
            slots.push(options);
            return () => {};
          },
        },
        remote: { $mount: async (c) => (mounts.push(c), async () => {}) },
        get: (name) => (name === "remote" ? { $mount: async (c) => (mounts.push(c), async () => {}) } : undefined),
        inject: (names, cb) => {
          if (withNamespace) cb({ remote: { dshVrchat: { status: async () => ({ ok: true, value: {} }) } } });
          return () => {};
        },
      };
      let error = null;
      try {
        await plugin.apply(ctx);
      } catch (e) {
        error = e;
      }
      return { slots, injectTargets, mounts, error };
    };

    // ── pass 1: namespace absent → fallback tab must still appear ───────
    const without = await run(false);
    check("apply() 不抛错（命名空间不存在）", without.error === null, String(without.error?.message ?? "").slice(0, 200));
    check("注册了 composer.dock", without.injectTargets.includes("conversation.composer.dock"), without.injectTargets.join(","));
    check(
      "注册进 settings.section（设置侧边栏，不是内置插件页里的 tab）",
      without.injectTargets.includes("settings.section"),
      without.injectTargets.join(","),
    );
    check("dock slot 仍在", without.slots.some((s) => s.name === "conversation.composer.dock"));

    // ONE registration, unconditionally: this slot has no children, so a second
    // fallback entry would claim a second sidebar row. The component reports the
    // failure instead of the row being absent.
    const section = without.slots.find((s) => s.id === "dsh-vrchat");
    check("命名空间缺失时侧边栏项仍然注册", section !== undefined, without.slots.map((s) => s.id ?? s.name).join(","));
    check("只有一个 DSH-VRChat 侧边栏项（没有兜底重复）", without.slots.filter((s) => String(s.id ?? "").startsWith("dsh-vrchat")).length === 1, String(without.slots.filter((s) => String(s.id ?? "").startsWith("dsh-vrchat")).length));
    if (section !== undefined) {
      let label = null;
      try { label = section.label(); } catch { label = null; }
      check("侧边栏项 label 是 DSH-VRChat", label === "DSH-VRChat", String(label));
      check("注册在 settings.section 而不是 settings.plugins.tab", section.name === "settings.section", String(section.name));
      const props = typeof section.inject === "function" ? section.inject() : {};
      check("命名空间缺失时 readStatus 为 null", props.readStatus === null, String(props.readStatus));
    }

    check("调用了 $mount", without.mounts.length === 1, String(without.mounts.length));
    if (without.mounts.length === 1) {
      const c = without.mounts[0];
      check("contribution.package 是 dsh-vrchat", c.package === "dsh-vrchat", String(c.package));
      const methods = c.descriptors.map((d) => d.method);
      check("六个 descriptor 都在", ["status", "checkUpdate", "refreshRepositories", "installVrcGet", "jobStatus", "cancelJob"].every((m) => methods.includes(m)), methods.join(","));
      const d = c.descriptors.find((x) => x.method === "status");
      if (d) {
        check("codec 是 strict", d.result.mode === "strict", String(d.result.mode));
        check("codec 有 create()", typeof d.result.create === "function");
        check("codec 不依赖 zod（schema 为 null）", d.result.schema === null, String(d.result.schema));
      }
      const u = c.descriptors.find((x) => x.method === "checkUpdate");
      if (u) {
        check("checkUpdate 带 channel 参数", u.parameters.length === 1 && u.parameters[0].name === "channel", JSON.stringify(u.parameters.map((p) => p.name)));
      }
    }

    // ── pass 2: namespace present → real tab with readStatus ────────────
    const withNs = await run(true);
    check("apply() 不抛错（命名空间存在）", withNs.error === null, String(withNs.error?.message ?? "").slice(0, 200));
    const real = withNs.slots.find((s) => s.id === "dsh-vrchat");
    check("命名空间存在时侧边栏项已注册", real !== undefined, withNs.slots.map((s) => s.id ?? s.name).join(","));
    if (real !== undefined) {
      check("侧边栏项有 inject 函数", typeof real.inject === "function");
      const props = typeof real.inject === "function" ? real.inject() : {};
      check("inject 提供 readStatus", typeof props.readStatus === "function");
      check("inject 提供 checkUpdate（否则按钮永远 disabled）", typeof props.checkUpdate === "function");
      check("inject 提供 refreshRepositories（否则刷新按钮永远 disabled）", typeof props.refreshRepositories === "function");
      check("inject 提供 installVrcGet/jobStatus/cancelJob（否则下载按钮永远 disabled）", ["installVrcGet", "jobStatus", "cancelJob"].every((m) => typeof props[m] === "function"));
    }
  }
} finally {
  fs.rmSync(SCRATCH, { recursive: true, force: true });
}

for (const item of checks) {
  console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}${item.detail === undefined || item.detail === "" ? "" : `  (${item.detail})`}`);
}
const failed = checks.filter((item) => !item.ok);
console.log("");
console.log(failed.length === 0 ? `全部 ${checks.length} 条通过` : `${failed.length} / ${checks.length} 条未通过`);
process.exitCode = failed.length === 0 ? 0 : 1;
