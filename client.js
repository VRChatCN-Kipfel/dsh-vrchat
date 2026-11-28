/**
 * Client half: one ambient line under the composer reporting the cost of the
 * VRChat KB injection.
 *
 * Deliberately additive — a fresh slot id sits BESIDE the shipped entries
 * (`stats`, `better-stats`, `dsh-ppt`) instead of replacing one, and this slot
 * is `replaceRisk: none`.
 *
 * It carries no transport of its own: the numbers reach it by the Host
 * declaring a `wire.view` on a session projection, which the Client reads
 * through `props.useProjection`. Until that projection is registered the line
 * simply renders nothing, so the dock never shows a wrong number.
 */
window.__ModuleLoader__.load({
  id: "dsh-vrchat",
  factory(require) {
    const React = require("react");
    const h = React.createElement;

    /** Theme tokens only — literal colors stay reserved for artwork. */
    const root = {
      display: "flex",
      alignItems: "center",
      gap: "6px",
      padding: "2px 8px",
      font: "var(--dsw-font-xxs-12)",
      color: "var(--dsw-alias-label-secondary)",
      whiteSpace: "nowrap",
      userSelect: "none",
    };
    const dot = {
      width: "5px",
      height: "5px",
      borderRadius: "50%",
      background: "var(--dsw-alias-state-business-primary)",
      flex: "0 0 auto",
    };

    /**
     * Compose the one-line summary, or null when this session has nothing to say.
     *
     * BOTH conditions must be empty for the row to stay hidden: nothing injected
     * AND no tool used. That is the point — the row is a cost report, so a session
     * that never opted into the preset pays nothing and asks nothing, and showing
     * it a figure would be inventing one.
     *
     * The previous version tested `blockTokensLite || blockTokensPreset`, and both
     * were ALWAYS non-zero: they held "what this tier would cost", not "what this
     * session received". So the row was permanently visible in every session,
     * quoting a number for an injection of zero. The comment above it claimed the
     * dock "never shows a wrong number"; the constants made that untrue.
     */
    function describe(view) {
      const calls =
        (view.digestCalls ?? 0) + (view.grepCalls ?? 0) + (view.readCalls ?? 0) + (view.scanCalls ?? 0);
      const injectedChars = typeof view.injectedChars === "number" ? view.injectedChars : 0;

      if (injectedChars === 0 && calls === 0) return null;

      const parts = [];
      if (injectedChars > 0) parts.push(`注入 ${injectedChars.toLocaleString()} 字符`);
      if (calls > 0) parts.push(`${calls} 次查询`);
      return `VRChat KB · ${parts.join(" · ")}`;
    }

    /**
     * @param props - slot props; `useProjection` selects one projection key.
     */
    function VrchatKbDock(props) {
      if (props.useProjection === undefined) return null;
      const view = props.useProjection("vrchatKb");
      if (view === null || view === undefined) return null;

      const label = describe(view);
      if (label === null) return null;

      const title =
        view.lastQuery === null || view.lastQuery === undefined
          ? "VRChat 知识库本会话的注入与查询（/vrchat stats 查看详情）"
          : `最近查询：${view.lastQuery}（/vrchat stats 查看详情）`;

      return h(
        "div",
        { style: root, title },
        h("span", { style: dot, "aria-hidden": true }),
        h("span", null, label),
      );
    }

    /**
     * The settings tab, plus the probe that proves the wire works.
     *
     * WHY THE PROBE IS SEPARATE FROM THE REAL PANEL: mounting a Remote contribution is
     * the one step that can only be tested in a live Client. If it fails, a panel that
     * renders nothing tells you nothing — you cannot tell "mount failed" from "no data
     * yet". So this tab always renders, and whatever happened is printed in it: the
     * descriptor list, whether `remote.dshVrchat` exists, and the exact error if the
     * mount threw.
     *
     * THE DESCRIPTOR IS WRITTEN BY HAND, not imported from `lib/wire.js`. The Client
     * module loader only seeds `react` and `react/jsx-runtime`; `zod` is not on that
     * list, so importing the shared wire module would throw at mount time. The Host
     * validates a codec by `mode === "strict"` plus a `create()` factory — it never
     * inspects the schema object — so `create: () => null` satisfies the contract
     * without a dependency the Client does not have.
     */
    const PROBE_TYPE = "dsh-vrchat/wire#Snapshot";

    function probeDescriptor() {
      return {
        id: "dsh-vrchat#dshVrchat/status",
        service: "dshVrchat",
        namespace: "dshVrchat",
        method: "status",
        invocation: { kind: "direct" },
        parameters: [],
        result: { mode: "strict", typeSymbol: PROBE_TYPE, schema: null, create: () => null },
        sourceLocation: { file: "lib/wire.js", line: 1, column: 1 },
      };
    }

    const panelStyles = {
      root: {
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        padding: "4px 2px",
        font: "var(--dsw-font-xxs-12)",
        color: "var(--dsw-alias-label-secondary)",
      },
      row: { display: "flex", alignItems: "baseline", gap: "8px" },
      key: { minWidth: "88px", color: "var(--dsw-alias-label-tertiary)" },
      value: { color: "var(--dsw-alias-label-primary)", wordBreak: "break-all" },
      mono: {
        fontFamily: "var(--dsw-font-mono, monospace)",
        fontSize: "11px",
        color: "var(--dsw-alias-label-primary)",
        whiteSpace: "pre-wrap",
        wordBreak: "break-all",
      },
      ok: { color: "var(--dsw-alias-state-business-primary)" },
      bad: { color: "var(--dsw-alias-state-error-primary, #d33)" },
      hr: { border: "none", borderTop: "1px solid var(--dsw-alias-separator-primary, #8883)", margin: "2px 0" },
    };

    /** One labelled line; `mono` renders a preformatted block instead. */
    function line(h, key, value, options = {}) {
      return h(
        "div",
        { style: panelStyles.row },
        h("span", { style: panelStyles.key }, key),
        h(
          "span",
          { style: options.mono ? { ...panelStyles.mono, ...(options.style ?? {}) } : { ...panelStyles.value, ...(options.style ?? {}) } },
          value,
        ),
      );
    }

    /**
     * The DSH-VRChat settings section.
     *
     * Renders in every state on purpose: mount still running, mount failed, namespace
     * missing, read error, and success all produce a visible, distinguishable panel. A
     * section that renders nothing on failure turns the next debugging step into
     * guesswork — which is exactly what happened while this was being built.
     *
     * WHY IT POLLS ITS OWN PROPS: `apply()` hands the slot a mutable `panelState` object
     * and keeps working on it after the injection. Mutating an object does not re-render
     * anything, and the Client has no subscription channel for "the mount finished". So
     * the component re-reads the object on a short interval until the mount settles and
     * the status reader arrives. 400 ms is faster than a person notices and cheap enough
     * to be honest about.
     */
    function DshVrchatTab(props) {
      const [probePhase, setProbePhase] = React.useState(() => props.probe?.phase ?? "unknown");
      const [probeError, setProbeError] = React.useState(() => props.probe?.error ?? null);
      const [namespacePresent, setNamespacePresent] = React.useState(() => props.probe?.namespacePresent === true);
      const [remoteAvailable, setRemoteAvailable] = React.useState(() => props.probe?.remoteAvailable === true);
      const [readStatus, setReadStatus] = React.useState(() =>
        typeof props.readStatus === "function" ? props.readStatus : null,
      );
      const [snapshot, setSnapshot] = React.useState(null);
      const [fetchError, setFetchError] = React.useState(null);

      React.useEffect(() => {
        const settled = readStatus !== null && probePhase !== "mounting";
        if (settled) return undefined;
        const timer = setInterval(() => {
          setProbePhase(props.probe?.phase ?? "unknown");
          setProbeError(props.probe?.error ?? null);
          setNamespacePresent(props.probe?.namespacePresent === true);
          setRemoteAvailable(props.probe?.remoteAvailable === true);
          if (typeof props.readStatus === "function") setReadStatus(() => props.readStatus);
        }, 400);
        return () => clearInterval(timer);
      }, [readStatus, probePhase, props.probe, props.readStatus]);

      React.useEffect(() => {
        if (readStatus === null) return undefined;
        let cancelled = false;
        readStatus()
          .then((value) => {
            if (!cancelled) setSnapshot(value);
          })
          .catch((error) => {
            if (!cancelled) setFetchError(String(error?.message ?? error));
          });
        return () => {
          cancelled = true;
        };
      }, [readStatus]);

      const rows = [];
      rows.push(
        line(
          h,
          "挂载",
          probePhase === "mounted" ? "✅ 成功" : probePhase === "failed" ? "❌ 失败" : "… 进行中",
          { style: probePhase === "mounted" ? panelStyles.ok : probePhase === "failed" ? panelStyles.bad : undefined },
        ),
      );
      // The `remote` service is looked up lazily (see the `inject` note in apply), so
      // whether it existed is a fact worth printing: it is the difference between "the
      // bridge is broken" and "this Client has no Remote bridge at all".
      rows.push(line(h, "remote 服务", remoteAvailable ? "可取到" : "不可用", {
        style: remoteAvailable ? panelStyles.ok : panelStyles.bad,
      }));
      rows.push(line(h, "命名空间", namespacePresent ? "remote.dshVrchat 可用" : "不存在"));
      if (probeError) rows.push(line(h, "错误", probeError, { mono: true, style: panelStyles.bad }));
      rows.push(h("hr", { style: panelStyles.hr }));

      if (readStatus === null) {
        rows.push(line(h, "状态", "读取函数未注入（命名空间不可用）", { mono: true }));
      } else if (fetchError !== null) {
        rows.push(line(h, "读取失败", fetchError, { mono: true, style: panelStyles.bad }));
      } else if (snapshot === null) {
        rows.push(line(h, "状态", "读取中…"));
      } else {
        rows.push(line(h, "DSH_HOME", snapshot.home ?? "?", { mono: true }));
        const vg = snapshot.vrcGet ?? {};

        // ── one row for the tool, one for where it lives ───────────────────
        //
        // This block used to be five rows plus a 「工具解析」 sub-report that rendered
        // `vg.text` — the SAME facts a second time in a monospace dump. It read as a
        // wall of near-duplicates:
        //
        //   vrc-get            v1.9.2  由外部环境管理
        //     位置             C:\...\vrc-get.exe
        //   工具解析            本插件副本    未安装
        //                     PATH 里        已安装 1 份（第一份生效）
        //                       C:\...\vrc-get.exe  v1.9.2  由外部环境管理
        //
        // Everything below the rule restated the two rows above it. The label that asks
        // the actual question is `PATH` — that is where the winner is, and its version
        // and owner are already on the row above.
        const owner = vg.inEffectManagedByUs ? "由 dsh-vrchat 管理" : "由外部环境管理";
        if (vg.inEffectPath) {
          rows.push(
            line(h, "vrc-get", `${vg.inEffectVersion ? `v${vg.inEffectVersion}` : "⚠ 版本未知"}   ${owner}`, {
              style: vg.inEffectManagedByUs ? panelStyles.ok : undefined,
            }),
          );
          rows.push(line(h, "PATH", vg.inEffectPath, { mono: true }));

          // Only deviations from the ordinary case are worth rows: more than one copy
          // means the winner shadows the rest, and silently hiding the others is the
          // omission this repository keeps refusing to make.
          const others = vg.copies.slice(1);
          if (others.length > 0) {
            rows.push(
              line(h, "  其余", `PATH 里还有 ${others.length} 份，生效的是上面那份`, { mono: true }),
            );
            for (const copy of others) {
              rows.push(
                line(
                  h,
                  "    ",
                  `${copy.path}  ${copy.version ? `v${copy.version}` : "⚠ 无法运行"}  ${copy.managedByUs ? "由 dsh-vrchat 管理" : "由外部环境管理"}`,
                  { mono: true },
                ),
              );
            }
          }
        } else {
          rows.push(line(h, "vrc-get", "PATH 里没有", { style: panelStyles.bad }));
          // "Not on PATH" is not the same as "we could not read PATH", and the plugin may
          // still own a copy that simply is not exported. Say so instead of dropping it.
          if (vg.ownedPresent === true) {
            rows.push(
              line(h, "  本插件副本", `v${vg.ownedVersion ?? "?"}（存在但不在 PATH）`, { mono: true }),
            );
          }
        }

        rows.push(h("hr", { style: panelStyles.hr }));
        // `resources` already contains the VPM repository list, so it is NOT rendered a
        // second time at the end. Two rows saying 「未下载」 about the same file read as
        // two broken things.
        for (const resource of snapshot.resources ?? []) {
          rows.push(
            line(h, resource.label, resource.installed ? `已就绪 ${resource.version ?? ""}` : "未下载", {
              style: resource.installed ? panelStyles.ok : undefined,
            }),
          );
        }
      }

      return h("div", { style: panelStyles.root }, ...rows);
    }

    return {
      /**
       * `inject` declares `remote` as a plugin-level service — the same shape
       * `dsh-mcp-panel` uses (`["slots", "locale", "remote", "sessions"]`).
       *
       * WHY THE PLUGIN LEVEL MATTERS: cordis resolves a service property ONLY for names
       * in this map and throws `cannot get property "remote" without inject` otherwise.
       * An earlier revision removed `remote` from here on the theory that it was a "hard
       * gate" that could stop `apply()` from running. That theory was wrong — the panel
       * itself proves `remote` is available (it printed 「remote 服务 可取到」), and the
       * real reason the sidebar was empty was a duplicate loader entry id from the older
       * `dsh-vrchat-kb` package. Removing the declaration did not fix anything; it only
       * moved the same error one level down, to
       * `cannot get property "remote.dshVrchat" without inject`.
       *
       * BOTH LEVELS ARE NEEDED, exactly as the reference plugin does it:
       *   plugin level  `remote`          → the parent service object
       *   scoped inject `remote.dshVrchat` → the mounted namespace
       */
      inject: ["slots", "remote"],
      async apply(ctx) {
        /**
         * MUTABLE state the section reads at render time.
         *
         * WHY A MUTABLE OBJECT AND NOT A RESOLVED VALUE: the sidebar entry must exist
         * before anything that can hang. `await ctx.remote.$mount(...)` is exactly such a
         * thing — if it never resolves, every `await`-then-register ordering leaves the
         * sidebar empty, and an empty sidebar says nothing about why.
         *
         * `inject()` is called by the slot system when the component mounts, and it reads
         * whatever this object holds AT THAT MOMENT. So the object is created first, the
         * registration happens immediately, and the mount fills the object in later. The
         * row is therefore always present, and always tells the truth about the current
         * step.
         */
        const panelState = {
          probe: { phase: "mounting", error: null, namespacePresent: false, remoteAvailable: false },
          readStatus: null,
        };

        // The dock line stays exactly as it was; the settings section is additive.
        ctx.slots.inject("conversation.composer.dock", () =>
          ctx.slots.register(
            { name: "conversation.composer.dock", id: "vrchat-kb", order: 30 },
            VrchatKbDock,
          ),
        );

        /**
         * ONE registration into `settings.section` — the Settings sidebar itself.
         *
         * WHY NOT `settings.plugins.tab`: that slot is the row of tabs INSIDE the
         * 「内置插件」page, one level deeper than asked for. The request was a sidebar
         * entry beside 技能 / 通知提醒 / 内置插件, and `settings.section` is that list
         * (`dsh-notify-me` registers there at order 45, `dsh-builtin-browser` and
         * `computer-user` likewise).
         *
         * REGISTERED BEFORE THE MOUNT, deliberately. An earlier version awaited
         * `$mount` and then registered; if that promise never settled, no row appeared
         * and the failure was invisible. Registering first means the row exists no
         * matter what happens next, and the component reports which step it reached.
         */
        ctx.slots.inject("settings.section", () =>
          ctx.slots.register(
            {
              name: "settings.section",
              id: "dsh-vrchat",
              order: 50,
              label: () => "DSH-VRChat",
              inject: () => panelState,
            },
            DshVrchatTab,
          ),
        );

        // ── everything below may hang; the sidebar row already exists ──────
        //
        // `ctx.remote` is readable because `remote` is declared in this plugin's `inject`
        // map. That declaration is the whole mechanism: cordis resolves these properties
        // from the inject map and throws for anything else.
        const remote = ctx.remote;

        if (remote === undefined || typeof remote.$mount !== "function") {
          panelState.probe.phase = "failed";
          panelState.probe.error = "ctx.remote 没有 $mount（本 Client 组合缺少 Remote 桥）";
          return;
        }
        panelState.probe.remoteAvailable = true;

        try {
          await remote.$mount({
            package: "dsh-vrchat",
            descriptors: [probeDescriptor()],
          });
          panelState.probe.phase = "mounted";
        } catch (error) {
          panelState.probe.phase = "failed";
          panelState.probe.error = String(error?.message ?? error);
        }

        // Ask the slot system for the namespace the Host service exposes. `remote.dshVrchat`
        // is registered as its own cordis service, so the SCOPED inject is what makes it
        // readable — and inside the callback it is reached through `scope.remote`, exactly
        // as `dsh-mcp-panel` does (`scope.remote.mcpPanel.status()`).
        //
        // Both levels are required and neither substitutes for the other:
        //   plugin-level `remote`            → gives the parent service object
        //   scoped      `remote.dshVrchat`   → gives the mounted namespace
        // Dropping the plugin-level declaration produced
        // `cannot get property "remote.dshVrchat" without inject` even though the namespace
        // existed — the error names the property you asked for, not the missing gate.
        if (typeof ctx.inject === "function") {
          ctx.inject(["remote.dshVrchat"], (scope) => {
            panelState.probe.namespacePresent = true;
            panelState.readStatus = async () => {
              const result = await scope.remote.dshVrchat.status();
              if (!result?.ok) {
                throw new Error(`${result?.error?.code ?? "unknown"}: ${result?.error?.message ?? "调用失败"}`);
              }
              return result.value;
            };
          });
        }
      },
    };
  },
});
