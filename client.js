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

    /** No-parameter descriptor for the repository refresh; result is `Refreshed`. */
    function refreshRepositoriesDescriptor() {
      return {
        id: "dsh-vrchat#dshVrchat/refreshRepositories",
        service: "dshVrchat",
        namespace: "dshVrchat",
        method: "refreshRepositories",
        invocation: { kind: "direct" },
        parameters: [],
        result: { mode: "strict", typeSymbol: "dsh-vrchat/wire#Refreshed", schema: null, create: () => null },
        sourceLocation: { file: "lib/wire.js", line: 1, column: 1 },
      };
    }

    /** The three endpoints behind the vrc-get download job: start, poll, cancel. */
    const JOB_ID_CODEC = { mode: "strict", typeSymbol: "dsh-vrchat/wire#JobId", schema: null, create: () => null };
    function jobCallDescriptor(method, resultType, withJobId) {
      return {
        id: `dsh-vrchat#dshVrchat/${method}`,
        service: "dshVrchat",
        namespace: "dshVrchat",
        method,
        invocation: { kind: "direct" },
        parameters: withJobId ? [{ name: "jobId", wire: "jobId", source: "json", codec: JOB_ID_CODEC }] : [],
        result: { mode: "strict", typeSymbol: resultType, schema: null, create: () => null },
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
      ".dvc-rowRight{display:flex;align-items:center;gap:10px;flex:none}",
      ".dvc-miniBtn{display:inline-flex;align-items:center;gap:6px;border:1px solid rgba(59,130,246,.5);background:rgba(59,130,246,.14);color:var(--dsw-alias-state-business-primary,#3b82f6);border-radius:7px;padding:5px 12px;font-size:12px;font-weight:600;line-height:18px;font-family:inherit;cursor:pointer;white-space:nowrap}",
      ".dvc-miniBtn:hover:not(:disabled){background:rgba(59,130,246,.24)}",
      ".dvc-miniBtn:disabled{opacity:1;cursor:default;background:transparent;border-color:var(--dsw-alias-border-l2,rgba(128,128,128,.35));color:var(--dsw-alias-label-tertiary,rgba(120,120,120,.9))}",
      ".dvc-miniIcon{width:13px;height:13px;flex:none}",
      ".dvc-toolLine{display:flex;align-items:center;gap:10px;margin-top:6px}",
      ".dvc-toolLine>.dvc-mono{margin-right:auto;flex:none}",
      ".dvc-toolText{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;text-align:right;font-family:var(--dsw-font-mono,ui-monospace,monospace);font-size:11px;line-height:17px;color:var(--dsw-alias-label-tertiary,rgba(120,120,120,.9));white-space:nowrap}",
      ".dvc-toolLine>.dvc-miniBtn{flex:none}",
      ".dvc-progTrack{flex:0 0 90px;height:5px;border-radius:3px;background:var(--dsw-alias-bg-layer-1,rgba(128,128,128,.25));overflow:hidden}",
      ".dvc-progFill{height:100%;border-radius:3px;background:var(--dsw-alias-state-business-primary,#3b82f6);transition:width .3s ease}",
      ".dvc-labelAsk{font-size:11px;font-weight:400;line-height:20px;color:var(--dsw-alias-label-tertiary,rgba(120,120,120,.9))}",
      ".dvc-tip{position:relative;display:inline-flex;align-items:center;margin-left:5px;outline:none;cursor:help}",
      ".dvc-tipMark{font-size:12px;line-height:1;color:var(--dsw-alias-state-business-primary,#3b82f6);opacity:.75}",
      ".dvc-tip:hover .dvc-tipMark,.dvc-tip:focus .dvc-tipMark{opacity:1}",
      // ONE bubble style for every tip. Default opens upward + rightward; the Tip component
      // measures itself against the viewport on mount and adds `.flip-x` / `.below` when an
      // edge would be crossed. Fixed directions always fail for a tip near one edge or the
      // other — measuring once at mount handles both with no call-site argument.
      ".dvc-tipBubble{position:absolute;bottom:calc(100% + 8px);left:0;transform:translateY(4px);z-index:30;width:max-content;max-width:min(280px,60vw);box-sizing:border-box;padding:8px 11px;border:1px solid var(--dsw-alias-border-l2,rgba(128,128,128,.35));border-radius:8px;background:var(--dsw-alias-bg-layer-3,#26282c);color:var(--dsw-alias-label-secondary,rgba(90,90,90,.9));font-family:var(--dsw-font-sans,inherit);font-size:12px;line-height:18px;text-align:left;white-space:normal;box-shadow:0 6px 18px rgba(0,0,0,.35);opacity:0;pointer-events:none;transition:opacity .12s ease,transform .12s ease}",
      ".dvc-tipBubble.flip-x{left:auto;right:0}",
      ".dvc-tipBubble.below{top:calc(100% + 8px);bottom:auto;transform:translateY(-4px)}",
      ".dvc-tip:hover .dvc-tipBubble,.dvc-tip:focus .dvc-tipBubble{opacity:1;transform:translateY(0)}",
      // The VCC card clips overflow for its rounded corners. Let this one card show its tip;
      // its children already stay inside the radius, so the visual corner is unchanged.
      ".dvc-card:has(.dvc-tip){overflow:visible}",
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

    /** Small download / refresh glyph for the repository button. */
    function repoIcon(refreshing) {
      return h(
        "svg",
        {
          className: "dvc-miniIcon",
          viewBox: "0 0 24 24",
          fill: "none",
          stroke: "currentColor",
          "stroke-width": 2,
          "stroke-linecap": "round",
          "stroke-linejoin": "round",
          "aria-hidden": "true",
        },
        refreshing
          ? h("path", { d: "M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6" })
          : h("path", { d: "M12 3v12m0 0 4-4m-4 4-4-4M4 19h16" }),
      );
    }

    /**
     * An ⓘ marker with a hover tooltip. ONE implementation for every tip on this page.
     *
     * Visibility is pure CSS (:hover/:focus), but DIRECTION is measured once on mount. The
     * bubble is compared against the nearest CLIPPING ancestor — the settings panel scrolls
     * and clips, so using the viewport was wrong: a bubble can be inside the window yet cut
     * off by the panel. `.dvc-card` is overflow:visible (see CSS), so the search skips it and
     * lands on the real clipper. Measuring beats a fixed direction — tips near opposite
     * edges need opposite choices, and hardcoding one just moves the clipping.
     */
    function Tip({ text, trigger }) {
      const ref = React.useRef(null);
      React.useEffect(() => {
        const el = ref.current;
        if (el === null || typeof el.getBoundingClientRect !== "function") return;
        const bubble = el.querySelector(".dvc-tipBubble");
        if (bubble === null) return;
        // Nearest ancestor that actually clips overflow (the panel's scroll box).
        let clip = el.parentElement;
        while (clip !== null) {
          const ov = getComputedStyle(clip).overflowX;
          if (ov === "hidden" || ov === "auto" || ov === "scroll") break;
          clip = clip.parentElement;
        }
        const bounds = clip !== null ? clip.getBoundingClientRect() : { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
        // Measure with the bubble laid out but invisible.
        bubble.style.visibility = "hidden";
        const r = bubble.getBoundingClientRect();
        const pad = 6;
        if (r.right > bounds.right - pad) bubble.classList.add("flip-x");
        if (r.left < bounds.left + pad) bubble.classList.remove("flip-x");
        // Opening upward would cross the clipper's top — drop it below the marker instead.
        if (r.top < bounds.top + pad) bubble.classList.add("below");
        bubble.style.visibility = "";
      }, []);
      return h(
        "span",
        { className: "dvc-tip", tabIndex: 0, ref },
        trigger === undefined
          ? h("span", { className: "dvc-tipMark", "aria-hidden": "true" }, "ⓘ")
          : trigger,
        h("span", { className: "dvc-tipBubble", role: "tooltip" }, text),
      );
    }

    /** Convenience wrapper so call sites stay terse. */
    function tip(text, trigger) {
      return h(Tip, { text, trigger });
    }

    /** ISO timestamp → local `YYYY-MM-DD HH:mm`. Invalid input returns null. */
    function formatLocalTime(iso) {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return null;
      const p = (n) => String(n).padStart(2, "0");
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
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
      const right = h("div", { className: "dvc-rowRight" }, h("span", { className: `dvc-value${tone}` }, value), options.aside ?? null);
      return h("div", { className: "dvc-row", ...id }, left, right);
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
        h("div", { className: "dvc-rowLabel" }, label, options.labelAside ?? null),
        h("pre", { className: `dvc-mono${tone}` }, body),
        options.after ?? null,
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
      const [refreshRepositories, setRefreshRepositories] = React.useState(() =>
        typeof props.refreshRepositories === "function" ? props.refreshRepositories : null,
      );
      const [installVrcGet, setInstallVrcGet] = React.useState(() =>
        typeof props.installVrcGet === "function" ? props.installVrcGet : null,
      );
      const [jobStatus, setJobStatus] = React.useState(() =>
        typeof props.jobStatus === "function" ? props.jobStatus : null,
      );
      const [cancelJob, setCancelJob] = React.useState(() =>
        typeof props.cancelJob === "function" ? props.cancelJob : null,
      );
      const [snapshot, setSnapshot] = React.useState(null);
      const [channel, setChannel] = React.useState("stable");
      const [updateResult, setUpdateResult] = React.useState(null);
      const [checking, setChecking] = React.useState(false);
      const [repoRefreshing, setRepoRefreshing] = React.useState(false);
      const [jobId, setJobId] = React.useState(null);
      const [job, setJob] = React.useState(null);
      const [ddOpen, setDdOpen] = React.useState(false);

      const readers = [readStatus, checkUpdate, refreshRepositories, installVrcGet, jobStatus, cancelJob];
      React.useEffect(() => {
        if (readers.every((r) => r !== null)) return undefined;
        const timer = setInterval(() => {
          if (typeof props.readStatus === "function") setReadStatus(() => props.readStatus);
          if (typeof props.checkUpdate === "function") setCheckUpdate(() => props.checkUpdate);
          if (typeof props.refreshRepositories === "function") setRefreshRepositories(() => props.refreshRepositories);
          if (typeof props.installVrcGet === "function") setInstallVrcGet(() => props.installVrcGet);
          if (typeof props.jobStatus === "function") setJobStatus(() => props.jobStatus);
          if (typeof props.cancelJob === "function") setCancelJob(() => props.cancelJob);
        }, 400);
        return () => clearInterval(timer);
        // `readers` is rebuilt each render; depend on the props, which are stable.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [props.readStatus, props.checkUpdate, props.refreshRepositories, props.installVrcGet, props.jobStatus, props.cancelJob]);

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

      // Refresh the repository list on click. The Host writes the file; once it is done we
      // re-read status so the 更新时间 and 行数 on this row reflect the new file rather than
      // staying stale until the page is reopened.
      function runRepoRefresh() {
        if (refreshRepositories === null || repoRefreshing) return;
        setRepoRefreshing(true);
        refreshRepositories()
          .then((result) => {
            if (result?.ok === false) console.error("[dsh-vrchat] refreshRepositories:", result.message);
            if (readStatus !== null) return readStatus().then((v) => setSnapshot(v));
            return undefined;
          })
          .catch((error) => {
            console.error("[dsh-vrchat] refreshRepositories failed", error);
          })
          .finally(() => setRepoRefreshing(false));
      }

      function startInstall() {
        if (installVrcGet === null || jobId !== null) return;
        setJob(null);
        installVrcGet()
          .then((started) => {
            console.log("[dsh-vrchat] installVrcGet started", started);
            setJobId(String(started?.jobId));
          })
          .catch((error) => {
            // Show the ORIGINAL error text. An earlier version guessed "old host" from a
            // keyword regex and hid the real cause — do not do that again.
            console.error("[dsh-vrchat] installVrcGet failed", error);
            const msg = String(error?.message ?? error);
            setJob({ phase: "failed", error: msg, text: `启动失败：${msg}`, finished: true });
          });
      }

      function cancelInstall() {
        if (cancelJob === null || jobId === null) return;
        cancelJob(jobId)
          .then((final) => setJob(final))
          .catch((error) => console.error("[dsh-vrchat] cancelJob failed", error));
      }

      // Poll the active job once a second until it reaches a terminal phase. The result is
      // kept in `job` after finishing so the user sees 完成 / 失败 rather than a button that
      // silently resets; the next download click clears it.
      React.useEffect(() => {
        if (jobId === null || jobStatus === null) return undefined;
        let stopped = false;
        let timer = null;
        const tick = () => {
          jobStatus(jobId)
            .then((s) => {
              if (stopped) return;
              setJob(s);
              if (s?.finished) {
                if (readStatus !== null) readStatus().then((v) => setSnapshot(v)).catch(() => {});
                return;
              }
              timer = setTimeout(tick, 1000);
            })
            .catch((error) => {
              if (stopped) return;
              console.error("[dsh-vrchat] jobStatus failed", error);
              timer = setTimeout(tick, 1000);
            });
        };
        tick();
        return () => {
          stopped = true;
          if (timer !== null) clearTimeout(timer);
        };
      }, [jobId, jobStatus, readStatus]);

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
        // The managed-download control lives at the end of the same mono block, right below
        // the 「内置管理器」 line, so it reads as part of the VCC toolchain rather than a
        // second labelled row. The system may already have a vrc-get on PATH; this button is
        // about installing OUR copy (which the plugin then puts first on PATH).
        const busy = job !== null && job.finished !== true;
        const pct = typeof job?.percent === "number" ? job.percent : null;
        const vg = snapshot.vrcGet ?? {};

        // The "本插件副本" status line stays the Host's own words, but it is pulled out of
        // the mono block so the download control can sit on the SAME row as it: left side
        // 「内置管理器 未安装」, right side state + button. Which line to pull is decided by
        // its wording, which renderDetection owns; no status is reconstructed here.
        const textLines = (snapshot.vrcGet?.text ?? "（读不到）").split("\n");
        const managedIdx = textLines.findIndex((l) => /^内置管理器 /.test(l) || /由 dsh-vrchat 管理\s+未在 PATH$/.test(l));
        // Detected copies are the list items here; mark each with a bullet so the block
        // reads as a list rather than a wall of raw paths. Host text is left untouched —
        // `vcc_status` prints the same lines and must stay byte-identical.
        const bullet = (line) => (/^(LINK|PATH):/.test(line) ? ` · ${line}` : line);
        const managedLine = managedIdx >= 0 ? bullet(textLines.splice(managedIdx, 1)[0]) : "";
        const displayText = textLines.map(bullet).join("\n");

        let statusText;
        let statusTone = "";
        if (job !== null) {
          statusText = job.text || job.phase;
          statusTone = job.phase === "failed" ? " dvc-bad" : job.phase === "done" ? " dvc-ok" : "";
        } else {
          statusText = vg.ownedPresent ? `已装本插件副本 v${vg.ownedVersion ?? "?"}` : "为什么我们需要它";
        }
        const bar = job !== null && pct !== null
          ? h("div", { className: "dvc-progTrack" }, h("div", { className: "dvc-progFill", style: { width: `${pct}%` } }))
          : null;
        const whyTip = "上面若已有可用的 vrc-get，一般不用下载；遇到版本问题、或上面显示「环境缺失」时才需要。下载后插件会优先用自己这份，并校验文件安全。";
        const managedTip = "这里显示当前可调用的 vrc-get：PATH 里第一个生效的副本。它可能来自系统，也可能来自插件自己。";
        const installLine = h(
          "div",
          { className: "dvc-toolLine" },
          h("span", { key: "managed", className: "dvc-mono" }, managedLine, tip(managedTip)),
          h("span", { key: "bar" }, bar),
          h("span", { key: "status", className: `dvc-toolText${statusTone}`, title: statusText }, statusText,
            !busy && !vg.ownedPresent ? tip(whyTip) : null),
          h(
            "button",
            {
              type: "button",
              className: "dvc-miniBtn",
              onClick: busy ? cancelInstall : startInstall,
              disabled: installVrcGet === null || (busy && cancelJob === null),
            },
            repoIcon(busy),
            busy ? "取消" : vg.ownedPresent ? "更新" : "下载 vrc-get",
          ),
        );
        const vccTip =
          "你可以把它理解成 VCC 或 ALCOM 的命令行版本。VCC 是图形界面，点按钮装包、建工程；vrc-get 是同一件事的命令行方式，脚本和自动化都能用。下面显示的是这台机器上实际能调用到的那一份。";
        wrap.push(...section("tool", "工具链", [
          stackRow("VCC 命令行管理器", displayText, {
            labelAside: tip(vccTip, h("span", { className: "dvc-labelAsk" }, "这是什么？")),
            after: installLine,
          }),
        ]));

        const resourceRows = [];
        for (const resource of snapshot.resources ?? []) {
          // The VPM repository list is the one resource with a real refresh action. Its
          // "version" is the local file's mtime rather than a semantic version — showing
          // that timestamp is more honest than inventing a version number for a URL list.
          if (resource.kind === "repositories") {
            const repos = snapshot.repositories ?? {};
            const when = repos.updatedAt ? formatLocalTime(repos.updatedAt) : null;
            const value = repos.present
              ? `${repos.lines ?? "?"} 个 URL · 更新于 ${when ?? "未知"}`
              : "未下载";
            resourceRows.push(
              row(resource.label, value, {
                key: resource.label,
                tone: repos.present ? "dvc-ok" : undefined,
                aside: h(
                  "button",
                  { type: "button", className: "dvc-miniBtn", onClick: runRepoRefresh, disabled: refreshRepositories === null || repoRefreshing },
                  repoIcon(repoRefreshing),
                  repoRefreshing ? "刷新中…" : repos.present ? "刷新" : "下载",
                ),
              }),
            );
            continue;
          }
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
        const panelState = {
          readStatus: null,
          checkUpdate: null,
          refreshRepositories: null,
          installVrcGet: null,
          jobStatus: null,
          cancelJob: null,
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
          console.error("[dsh-vrchat] ctx.remote 没有 $mount（本 Client 组合缺少 Remote 桥）");
          return;
        }
        try {
          await remote.$mount({
            package: "dsh-vrchat",
            descriptors: [
              probeDescriptor(),
              updateDescriptor(),
              refreshRepositoriesDescriptor(),
              jobCallDescriptor("installVrcGet", "dsh-vrchat/wire#Started", false),
              jobCallDescriptor("jobStatus", "dsh-vrchat/wire#Job", true),
              jobCallDescriptor("cancelJob", "dsh-vrchat/wire#Job", true),
            ],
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
            panelState.refreshRepositories = async () => {
              const result = await scope.remote.dshVrchat.refreshRepositories();
              if (!result?.ok) {
                throw new Error(`${result?.error?.code ?? "unknown"}: ${result?.error?.message ?? "调用失败"}`);
              }
              return result.value;
            };
            // Unwrap the `{ok, value}` envelope for the three job calls, so the component
            // sees a plain `Started` / `Job` object or a thrown error.
            const call = async (method, ...args) => {
              const result = await scope.remote.dshVrchat[method](...args);
              if (!result?.ok) {
                throw new Error(`${result?.error?.code ?? "unknown"}: ${result?.error?.message ?? "调用失败"}`);
              }
              return result.value;
            };
            panelState.installVrcGet = () => call("installVrcGet");
            panelState.jobStatus = (jobId) => call("jobStatus", jobId);
            panelState.cancelJob = (jobId) => call("cancelJob", jobId);
          });
        }
      },
    };
  },
});
