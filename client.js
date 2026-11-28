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
      /**
       * FIXED width, not `minWidth`.
       *
       * The label column has to line up across every row — that is the whole point of a
       * key/value table. `minWidth` only sets a floor, so one longer label (「VCC 命令行
       * 管理器」 is wider than 「命名空间」) pushes ITS value to the right and breaks the
       * column for that row alone. A fixed width plus `flexShrink: 0` keeps every value on
       * the same x, and the width is chosen to fit the longest label actually used.
       */
      key: { width: "132px", minWidth: "132px", flexShrink: 0, color: "var(--dsw-alias-label-tertiary)" },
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
     * Renders in every state on purpose: mount running, mount failed, namespace missing,
     * read error, and success each produce a visible, distinguishable panel.
     *
     * IT POLLS ITS OWN PROPS. `apply()` hands the slot a mutable `panelState` object and
     * keeps working on it after the injection; mutating an object re-renders nothing, and
     * the Client has no subscription channel for "the mount finished". So the component
     * re-reads the object on a short interval until the mount settles and the status reader
     * arrives.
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
        // ── VCC 命令行管理器 ───────────────────────────────────────────────
        //
        // A key/value row like every other line here: the label sits in the left column and
        // the tool lines in the right, so it does not get a layout of its own. The value is
        // the monospace block from `renderDetection`, which keeps the `PATH:` / `LINK:`
        // prefixes and survives a copy-paste.
        //
        // No `DSH_HOME` row: that path is chosen by the Host (`%DSH_HOME%\dsh-vrchat`) and
        // is not something this panel decides or changes. A row that is only read back
        // verbatim is noise on a page whose job is "what state is the tool in".
        //
        // `resources` below already contains the VPM repository list, so it is not rendered
        // a second time — two rows saying 「未下载」 about one file read as two problems.
        rows.push(
          line(h, "VCC 命令行管理器", snapshot.vrcGet?.text ?? "（读不到）", { mono: true }),
        );

        rows.push(h("hr", { style: panelStyles.hr }));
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
       * Both levels are required, exactly as `dsh-mcp-panel` does it:
       *   plugin level   `remote`          → the parent service object
       *   scoped inject  `remote.dshVrchat` → the mounted namespace
       *
       * The plugin level is not optional: cordis resolves a service property only for
       * names in this map and throws `cannot get property "remote" without inject`
       * otherwise, and that error names the property asked for rather than the missing
       * declaration.
       */
      inject: ["slots", "remote"],
      async apply(ctx) {
        /**
         * Mutable state the panel reads at render time.
         *
         * The sidebar row must exist before anything that can hang. `$mount` is such a
         * thing, so this object is created first, the registration happens immediately, and
         * the mount fills the object in later. `inject()` is called by the slot system when
         * the component mounts and reads whatever the object holds AT THAT MOMENT — so the
         * row is always present, and always reports the step it reached.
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
         * ONE registration into `settings.section` — the Settings sidebar itself. That slot
         * is the list holding 技能 / 通知提醒 / 内置插件 (`dsh-notify-me` registers there at
         * order 45, `dsh-builtin-browser` and `computer-user` likewise).
         *
         * Registered BEFORE the mount: a row that only appears once `$mount` settles would
         * be missing precisely in the case where the mount never settles.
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
