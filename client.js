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
     * The Remote descriptor for `status()`. Mount and read failures are logged to the
     * console, not shown in the panel.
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

    /** Same shape as the status descriptor, with one required string parameter. */
    function updateDescriptor() {
      return {
        id: "dsh-vrchat#dshVrchat/checkUpdate",
        service: "dshVrchat",
        namespace: "dshVrchat",
        method: "checkUpdate",
        invocation: { kind: "direct" },
        parameters: [
          {
            name: "channel",
            wire: "channel",
            source: "json",
            codec: { mode: "strict", typeSymbol: "dsh-vrchat/wire#UpdateChannel", schema: null, create: () => null },
          },
        ],
        result: { mode: "strict", typeSymbol: "dsh-vrchat/wire#UpdateResult", schema: null, create: () => null },
        sourceLocation: { file: "lib/wire.js", line: 1, column: 1 },
      };
    }

    /**
     * Design vocabulary borrowed from `dsh-notify-me` — the shipped settings page this one
     * sits beside in the sidebar. Mark + title + one-line purpose on top, small section
     * titles, and one rounded card per group whose rows share a hairline. The previous
     * version was a bare key/value table split by `<hr>`s, which read as a debug dump next
     * to that page.
     *
     * The numbers are copied rather than guessed, so switching between the two sections
     * does not change the rhythm under the cursor: 36px icon tile at a 10px radius, row
     * minimum height 46px with 10/14 padding, label 13/20 at weight 600, hint 12/18
     * tertiary, card radius 10.
     *
     * INJECTED AS A STYLESHEET, not as inline styles. The sibling hairline (`row + row`) is
     * a selector, which an inline object cannot express, and the update control needs
     * hover/focus states. The tag is namespaced and guarded, so a second mount cannot
     * duplicate it. It is deliberately never removed: the classes vanish with the DOM, and
     * a stale stylesheet for a section that no longer renders costs nothing.
     */
    const PAGE_CSS = [
      ".dvc-wrap{width:100%;max-width:820px;display:flex;flex-direction:column;gap:14px;color:var(--dsw-alias-label-primary,rgba(20,20,20,.9))}",
      ".dvc-head{display:flex;align-items:flex-start;gap:12px}",
      ".dvc-headSide{margin-left:auto;display:flex;align-items:center;gap:8px;flex:none;padding-top:2px}",
      ".dvc-dd{position:relative}",
      ".dvc-ddBtn{display:flex;align-items:center;gap:8px;border:1px solid rgba(59,130,246,.45);background:var(--dsw-alias-bg-layer-1,rgba(255,255,255,.03));color:var(--dsw-alias-state-business-primary,#3b82f6);border-radius:8px;padding:5px 8px;font-size:12px;font-family:inherit;cursor:pointer}",
      ".dvc-ddCaret{font-size:9px;opacity:.8;transition:transform .15s ease}",
      ".dvc-dd.open .dvc-ddCaret{transform:rotate(180deg)}",
      ".dvc-ddMenu{position:absolute;top:calc(100% + 4px);right:0;z-index:20;min-width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:2px;padding:4px;border:1px solid rgba(59,130,246,.35);border-radius:8px;background:var(--dsw-alias-bg-layer-3,#26282c);box-shadow:0 6px 18px rgba(0,0,0,.35)}",
      ".dvc-ddItem{border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary,rgba(20,20,20,.9));padding:5px 10px;font-size:12px;font-family:inherit;text-align:left;cursor:pointer;white-space:nowrap}",
      ".dvc-ddItem:hover{background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.12))}",
      ".dvc-ddItem.active{background:rgba(59,130,246,.2);color:var(--dsw-alias-state-business-primary,#3b82f6)}",
      ".dvc-btn{border:1px solid rgba(59,130,246,.45);background:rgba(59,130,246,.12);color:var(--dsw-alias-state-business-primary,#3b82f6);border-radius:8px;padding:5px 12px;font-size:12px;cursor:pointer;font-family:inherit}",
      ".dvc-btn:hover:not(:disabled){background:rgba(59,130,246,.22)}",
      ".dvc-btn:disabled{opacity:.45;cursor:default}",
      ".dvc-upd{margin:0;font-size:12px;line-height:18px}",
      ".dvc-upd a{color:var(--dsw-alias-state-business-primary,#3b82f6);text-decoration:none}",
      ".dvc-upd a:hover{text-decoration:underline}",
      ".dvc-headIcon{flex:none;width:36px;height:36px;border-radius:10px;display:grid;place-items:center;color:var(--dsw-alias-state-business-primary,#3b82f6);background:rgba(59,130,246,.12);border:1px solid rgba(59,130,246,.24)}",
      ".dvc-headText{flex:1;min-width:0;display:flex;flex-direction:column;gap:3px;padding-top:1px}",
      ".dvc-headTitle{font-size:15px;font-weight:600;line-height:21px}",
      ".dvc-headSub{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,rgba(120,120,120,.9))}",
      ".dvc-secTitle{margin:2px 0 -6px;padding:0 2px;font-size:12px;font-weight:600;line-height:18px;color:var(--dsw-alias-label-secondary,rgba(90,90,90,.9));letter-spacing:.02em}",
      ".dvc-card{border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-3,rgba(128,128,128,.05));border-radius:10px;overflow:hidden}",
      ".dvc-row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:10px 14px;min-height:46px;box-sizing:border-box}",
      ".dvc-row+.dvc-row{border-top:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35))}",
      ".dvc-rowStack{flex-direction:column;align-items:stretch;gap:8px}",
      ".dvc-rowText{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}",
      ".dvc-rowLabel{font-size:13px;font-weight:600;line-height:20px}",
      ".dvc-rowHint{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,rgba(120,120,120,.9))}",
      ".dvc-value{flex:none;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,rgba(120,120,120,.9));text-align:right;word-break:break-all}",
      ".dvc-mono{margin:0;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;line-height:17px;color:var(--dsw-alias-label-primary,rgba(20,20,20,.9));white-space:pre-wrap;word-break:break-all}",
      ".dvc-ok{color:var(--dsw-alias-state-business-primary,#3b82f6)}",
      ".dvc-bad{color:var(--dsw-alias-state-error-primary,#d33)}",
    ].join("");

    const STYLE_TAG_ID = "dsh-vrchat/settings";
    let styleReady = false;

    function ensureStyle() {
      if (styleReady) return;
      styleReady = true;
      try {
        if (typeof document === "undefined" || typeof document.createElement !== "function") return;
        if (document.querySelector(`style[data-plugin-css="${STYLE_TAG_ID}"]`)) return;
        const tag = document.createElement("style");
        tag.setAttribute("data-plugin-css", STYLE_TAG_ID);
        tag.textContent = PAGE_CSS;
        document.head.appendChild(tag);
      } catch {
        // A missing stylesheet degrades this page to unstyled markup. It must not take
        // the section down with it — the facts are the point, the styling is not.
      }
    }

    /** The VR-headset mark. Deliberately not the VRChat logo — that one is a trademark. */
    function headIcon() {
      return h(
        "svg",
        {
          viewBox: "0 0 24 24",
          width: 22,
          height: 22,
          fill: "none",
          stroke: "currentColor",
          "stroke-width": 1.6,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        },
        h("rect", { key: "body", x: 2.6, y: 7.7, width: 18.8, height: 8.8, rx: 4.4 }),
        h("circle", { key: "left", cx: 9.2, cy: 12.1, r: 1.6 }),
        h("circle", { key: "right", cx: 14.8, cy: 12.1, r: 1.6 }),
      );
    }

    /** Label on the left, one value hard right — the row shape every card in this page uses. */
    function row(label, value, options = {}) {
      // `key` is only supplied by the one caller that builds rows in a loop. React wants it
      // there, and `createElement` lifts it out of the props object by itself.
      const id = options.key === undefined ? {} : { key: options.key };
      const left = h(
        "div",
        { className: "dvc-rowText", key: "text" },
        h("div", { className: "dvc-rowLabel" }, label),
        options.hint === undefined ? null : h("div", { className: "dvc-rowHint" }, options.hint),
      );
      if (value === undefined || value === null) return h("div", { className: "dvc-row", ...id }, left);
      const tone = options.tone === undefined ? "" : ` ${options.tone}`;
      return h("div", { className: "dvc-row", ...id }, left, h("div", { className: `dvc-value${tone}` }, value));
    }

    /**
     * A row whose content is a block instead of a single value.
     *
     * The tool block is a list of long absolute paths; squeezing it into the right-hand
     * column would either force it to one word per line or push the label out of view. It
     * keeps the label and puts the block underneath, full width — the same "hang under the
     * row it belongs to" shape `dsh-notify-me` uses for the volume slider.
     */
    function stackRow(label, body, options = {}) {
      const tone = options.tone === undefined ? "" : ` ${options.tone}`;
      const id = options.key === undefined ? {} : { key: options.key };
      return h(
        "div",
        { className: "dvc-row dvc-rowStack", ...id },
        h("div", { className: "dvc-rowLabel" }, label),
        h("pre", { className: `dvc-mono${tone}` }, body),
      );
    }

    /** Section title + its card, as the two nodes a flex column wants. Keys are per-section. */
    function section(id, title, rows) {
      return [
        h("div", { className: "dvc-secTitle", key: `${id}-title` }, title),
        h("div", { className: "dvc-card", key: `${id}-card` }, ...rows),
      ];
    }

    /**
     * The DSH-VRChat settings section.
     *
     * Mount and read failures go to the console; this page reports tool state only.
     */
    function DshVrchatTab(props) {
      const [readStatus, setReadStatus] = React.useState(() =>
        typeof props.readStatus === "function" ? props.readStatus : null,
      );
      const [checkUpdate, setCheckUpdate] = React.useState(() =>
        typeof props.checkUpdate === "function" ? props.checkUpdate : null,
      );
      const [snapshot, setSnapshot] = React.useState(null);
      const [channel, setChannel] = React.useState("stable");
      const [updateResult, setUpdateResult] = React.useState(null);
      const [checking, setChecking] = React.useState(false);
      const [ddOpen, setDdOpen] = React.useState(false);

      React.useEffect(() => {
        if (readStatus !== null && checkUpdate !== null) return undefined;
        const timer = setInterval(() => {
          if (typeof props.readStatus === "function") setReadStatus(() => props.readStatus);
          if (typeof props.checkUpdate === "function") setCheckUpdate(() => props.checkUpdate);
        }, 400);
        return () => clearInterval(timer);
      }, [readStatus, checkUpdate, props.readStatus, props.checkUpdate]);

      React.useEffect(() => {
        if (readStatus === null) return undefined;
        let cancelled = false;
        readStatus()
          .then((value) => {
            if (!cancelled) setSnapshot(value);
          })
          .catch((error) => {
            console.error("[dsh-vrchat] status() failed", error);
          });
        return () => {
          cancelled = true;
        };
      }, [readStatus]);

      // Explicit click only. A mount must never fire a network request on its own — that is
      // how a settings page turns into a background traffic source on every app start.
      function runCheck() {
        if (checkUpdate === null || checking) return;
        setChecking(true);
        checkUpdate(channel)
          .then((value) => setUpdateResult(value))
          .catch((error) => setUpdateResult({ channel, current: null, latest: null, upToDate: null, unreleased: false, url: "", error: String(error?.message ?? error) }))
          .finally(() => setChecking(false));
      }

      // Changing the channel clears the old channel's answer: showing a stable tag next to a
      // "preview" dropdown is precisely the two-truths mix-up the Host function avoids.
      function chooseChannel(value) {
        setChannel(value);
        setUpdateResult(null);
        setDdOpen(false);
      }

      // Close the menu on an outside click. Scoped to `document` and cleaned up on unmount,
      // so no listener leaks into the next page.
      React.useEffect(() => {
        if (!ddOpen) return undefined;
        const close = (event) => {
          if (!event.target.closest(".dvc-dd")) setDdOpen(false);
        };
        document.addEventListener("click", close);
        return () => document.removeEventListener("click", close);
      }, [ddOpen]);

      // A stylesheet that fails to load only costs looks, so it is requested from the
      // component rather than from `apply()`: a section that is never opened never pays
      // for it, and the guard inside makes a second call free.
      ensureStyle();

      // One line under the header, only after an explicit check. A mount must never fire a
      // network request on its own — that would turn a settings page into background traffic
      // on every app start.
      const updateLine = () => {
        if (updateResult === null) return null;
        const r = updateResult;
        if (r.error) return h("p", { className: "dvc-upd dvc-bad", key: "upd" }, `检查失败：${r.error}`);
        if (r.unreleased) {
          return h(
            "p",
            { className: "dvc-upd", key: "upd" },
            `未知的本地版本 ${r.current ?? "？"}…开发态？`,
            " · ",
            h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer" }, "查看标签"),
          );
        }
        let verdict;
        if (r.upToDate === true) verdict = "已是最新";
        else if (r.upToDate === false) verdict = `有更新（当前 ${r.current}，最新 ${r.latest ?? "未知"}）`;
        else verdict = `${r.channel === "preview" ? "主分支 HEAD" : "最新标签"} ${r.latest ?? "未知"}`;
        return h(
          "p",
          { className: "dvc-upd", key: "upd" },
          verdict,
          " · ",
          h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer" }, r.channel === "preview" ? "查看提交" : "查看标签"),
        );
      };

      const wrap = [
        h(
          "div",
          { className: "dvc-head", key: "head" },
          h("span", { className: "dvc-headIcon" }, headIcon()),
          h(
            "div",
            { className: "dvc-headText" },
            h("div", { className: "dvc-headTitle" }, "DSH-VRChat"),
            h("p", { className: "dvc-headSub" }, "本机 vrc-get 与内置组件的准备情况。"),
          ),
          h(
            "div",
            { className: "dvc-headSide" },
            h(
              "div",
              { className: `dvc-dd${ddOpen ? " open" : ""}` },
              h(
                "button",
                {
                  type: "button",
                  className: "dvc-ddBtn",
                  "aria-label": "更新渠道",
                  "aria-expanded": ddOpen,
                  onClick: () => setDdOpen((v) => !v),
                },
                channel === "stable" ? "正式版" : "预览版",
                h("span", { className: "dvc-ddCaret" }, "▾"),
              ),
              ddOpen
                ? h(
                    "div",
                    { className: "dvc-ddMenu" },
                    h(
                      "button",
                      { type: "button", className: `dvc-ddItem${channel === "stable" ? " active" : ""}`, onClick: () => chooseChannel("stable") },
                      "正式版",
                    ),
                    h(
                      "button",
                      { type: "button", className: `dvc-ddItem${channel === "preview" ? " active" : ""}`, onClick: () => chooseChannel("preview") },
                      "预览版",
                    ),
                  )
                : null,
            ),
            h(
              "button",
              { type: "button", className: "dvc-btn", onClick: runCheck, disabled: checkUpdate === null || checking },
              checking ? "检查中…" : "检查更新",
            ),
          ),
        ),
      ];
      const upd = updateLine();
      if (upd !== null) wrap.push(upd);

      // No status rows: a broken wire logs to the console instead of reporting its own
      // heartbeat here. Until the reader arrives there is simply nothing to show.
      if (snapshot !== null) {
        // ── VCC 命令行管理器 ───────────────────────────────────────────────
        //
        // Still one labelled row inside a card, not a banner of its own: that exact label
        // is what was asked for, and it stays a label. What changed is that the content
        // now hangs UNDER it at full width (`stackRow`) instead of sitting in the
        // right-hand column — the tool block is a list of long absolute paths, and a
        // right-hand column can only render those one word per line.
        //
        // The block is `renderDetection`'s text verbatim, `PATH:` / `LINK:` prefixes and
        // all. Nothing here reformats it: the Host renderer is the single source of those
        // lines, and re-wrapping them in the Client is how the two drift apart.
        //
        // No `DSH_HOME` row: that path is chosen by the Host (`%DSH_HOME%\dsh-vrchat`) and
        // is not something this panel decides or changes. A row that is only read back
        // verbatim is noise on a page whose job is "what state is the tool in".
        wrap.push(
          ...section("tool", "工具链", [stackRow("VCC 命令行管理器", snapshot.vrcGet?.text ?? "（读不到）")]),
        );

        // `resources` below already contains the VPM repository list, so it is not rendered
        // a second time — two rows saying 「未下载」 about one file read as two problems.
        const resourceRows = [];
        for (const resource of snapshot.resources ?? []) {
          resourceRows.push(
            row(resource.label, resource.installed ? `已就绪 ${resource.version ?? ""}`.trim() : "未下载", {
              key: resource.label,
              tone: resource.installed ? "dvc-ok" : undefined,
            }),
          );
        }
        if (resourceRows.length > 0) wrap.push(...section("res", "内置组件", resourceRows));
      }

      return h("div", { className: "dvc-wrap" }, ...wrap);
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
        // Register first: everything below can hang on $mount, and the sidebar row must
        // already exist by then. The component polls this object until readStatus appears.
        const panelState = { readStatus: null, checkUpdate: null };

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
          console.error("[dsh-vrchat] ctx.remote 没有 $mount（本 Client 组合缺少 Remote 桥）");
          return;
        }
        try {
          await remote.$mount({
            package: "dsh-vrchat",
            descriptors: [probeDescriptor(), updateDescriptor()],
          });
        } catch (error) {
          console.error("[dsh-vrchat] remote.$mount failed", error);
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
            panelState.readStatus = async () => {
              const result = await scope.remote.dshVrchat.status();
              if (!result?.ok) {
                throw new Error(`${result?.error?.code ?? "unknown"}: ${result?.error?.message ?? "调用失败"}`);
              }
              return result.value;
            };
            panelState.checkUpdate = async (channel) => {
              const result = await scope.remote.dshVrchat.checkUpdate(channel);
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
