// Header controls, the Tasks panel, and session-state avatar rings.
// Live since v1.37.0; built and reviewed first as sandbox-only proposals
// (v1.35.x-v1.36.x), where the panel and rings ran on sample data. They were
// graduated only once overview.js could feed them real state.
//
// SAFETY RULE FOR EVERYTHING IN HERE: never re-implement behaviour. The
// original header controls stay in the DOM, hidden, and every new control
// forwards its click to the real button via .click(). A failure here is
// cosmetic, not functional - and reverting is removing one <script> and one
// <link> from index.html.
//
//   1. The header, restructured. the owner: "square and round buttons next to each
//      other with different strange spacing - it just doesn't look like a
//      proper UI." Ten peer buttons become a view switcher, a Tasks button
//      and one Session menu.
//   2. The task panel he asked for: a right-side slide-out showing that
//      agent's open work as two stacked sets - Telegram tasks awaiting his
//      approval, and the agent's own OPEN NOW list - plus an all-agents view.
//   3. Session state (working / open / not running) as the avatar ring.

(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  // --- 1. Header ------------------------------------------------------------
  // The ten buttons are not peers. Four are view switches (mutually exclusive,
  // so they belong in a segmented control that also shows which view you are
  // in - today nothing does). Six are session actions, several destructive,
  // which have no business sitting one stray click from Reset Session.
  const VIEWS = [
    { label: "Chat", btn: null, icon: "chat", tip: "Chat: the normal message view (the default)." },
    { label: "Terminal", btn: "raw-terminal-toggle-btn", icon: "terminal", tip: "Terminal: the plain text terminal Claude Code actually runs in (the old Raw Terminal button)." },
    { label: "Chats", btn: "chats-toggle-btn", icon: "chats", tip: "Chats: this agent's other past and parallel conversations; switch, start or rename." },
    { label: "History", btn: "history-toggle-btn", icon: "history", tip: "History: this agent's full message history, day by day." },
  ];
  const SESSION_ACTIONS = [
    "handoff-reset-btn",
    "handoff-all-btn",
    "reset-session-btn",
    "restart-session-btn",
    "pause-agent-btn",
    "model-picker-btn",
    "save-to-master-btn",
    "restart-all-btn", // v1.80.0: fleet-wide "Restart agents..." lives here too (same button, same picker and confirmation); the compact left pane hides the sidebar copy
  ];

  // --- v1.71.0 helpers: one line-icon set, and the meter readings -------------
  // 16px, stroke 1.75, currentColor (UI rules 2). Built as SVG nodes, no innerHTML, no emoji.
  const ICONS = {
    bell: [["path", { d: "M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" }], ["path", { d: "M10.3 21a1.94 1.94 0 0 0 3.4 0" }]],
    chat: [["path", { d: "M7.9 20A9 9 0 1 0 4 16.1L2 22Z" }]],
    terminal: [["rect", { x: "3", y: "4", width: "18", height: "16", rx: "2" }], ["path", { d: "m7 9 3 3-3 3" }], ["path", { d: "M13 15h4" }]],
    chats: [["path", { d: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" }]],
    history: [["circle", { cx: "12", cy: "12", r: "9" }], ["path", { d: "M12 7v5l3 2" }]],
    check: [["path", { d: "M20 6 9 17l-5-5" }]],
    dots: [["path", { d: "M5 12h.01M12 12h.01M19 12h.01" }]],
    chevron: [["path", { d: "m6 9 6 6 6-6" }]],
  };
  function icon(name, cls) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("width", "16");
    svg.setAttribute("height", "16");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.75");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", "xp-ico" + (cls ? " " + cls : ""));
    (ICONS[name] || []).forEach(([tag, attrs]) => {
      const n = document.createElementNS(NS, tag);
      Object.keys(attrs).forEach((k) => n.setAttribute(k, attrs[k]));
      svg.appendChild(n);
    });
    return svg;
  }
  window.xpIcon = icon;

  // Meter level: green under 50, amber 50 to 80, red over 80 - the same rule for all three (UI rules 3).
  function meterLevel(pct) { return pct > 80 ? "crit" : pct >= 50 ? "warn" : "ok"; }
  window.xpMeterLevel = meterLevel;

  const METERS = [
    ["five-hour-usage", "5h", "5-hour usage"],
    ["weekly-usage", "7d", "7-day usage"],
    ["context-usage", "Context", "Context window used"],
  ];
  // renderer.js keeps writing "27% (5h)" / "125K tokens (63%)" with textContent. This re-dresses the same element as
  // label + number + bar. It reads the percent from the text, never computes usage itself.
  function wrapMeter(el, label, name) {
    if (el.querySelector(":scope > .xp-m-l")) return;                 // already dressed, text not rewritten since
    const raw = el.textContent;
    const m = /(\d+(?:\.\d+)?)\s*%/.exec(raw);
    if (!m) {                                                          // estimate fallback with no percent: plain muted text
      el.classList.remove("xp-meter");
      delete el.dataset.xpPct; delete el.dataset.xpLevel;
      el.removeAttribute("role");
      return;
    }
    const pct = Math.min(100, Math.round(parseFloat(m[1])));
    el.dataset.xpRaw = raw;
    el.dataset.xpPct = String(pct);
    el.dataset.xpLevel = meterLevel(pct);
    el.classList.add("xp-meter");
    el.style.setProperty("--pct", pct + "%");
    el.setAttribute("role", "meter");
    el.setAttribute("aria-valuemin", "0");
    el.setAttribute("aria-valuemax", "100");
    el.setAttribute("aria-valuenow", String(pct));
    el.setAttribute("aria-label", name + " " + pct + " percent");
    const l = document.createElement("span"); l.className = "xp-m-l"; l.textContent = label;
    const n = document.createElement("span"); n.className = "xp-m-n"; n.textContent = pct + "%";
    const bar = document.createElement("span"); bar.className = "xp-m-bar";
    const fill = document.createElement("i"); bar.appendChild(fill);
    el.textContent = "";
    el.append(l, n, bar);
    decorateReset(el);
    if (el.id === "context-usage") {
      const t = $("xp-tokens");
      if (t) { t.textContent = raw.split("(")[0].trim(); t.classList.toggle("hidden", !t.textContent); }
    }
  }
  let meterObs = null;

  // --- v1.124.0: reset time on the 5h / 7d meters ------------------------------------------------------------
  // renderer.js hands over getUsageWindows().resetInfo (see archive.js buildResetInfo) with setResetInfo(); the maths and the wording
  // are in ../usageReset.js (pure, unit-tested). Here: a thin tick on the bar at the share of the window already gone, a small label
  // under it, and one shared tooltip (a native title never shows on keyboard focus, and the status row would clip a local one).
  const RESET_KINDS = { "five-hour-usage": "5h", "weekly-usage": "7d" };
  const UR = window.UsageReset || null;
  let resetInfo = window.__usageResetInfo || null;
  let resetTip = null;
  function ensureTip() {
    if (resetTip) return resetTip;
    resetTip = document.createElement("div");
    resetTip.id = "xp-reset-tip";
    resetTip.setAttribute("role", "tooltip");
    resetTip.hidden = true;
    document.body.appendChild(resetTip);
    return resetTip;
  }
  function tipText(el) {
    const first = document.createElement("div"); first.className = "xp-tip-main"; first.textContent = el.dataset.xpSentence || "";
    const frag = document.createDocumentFragment();
    if (el.dataset.xpPaceE) {
      const u = el.dataset.xpPaceU, e = el.dataset.xpPaceE, st = el.dataset.xpPaceS;
      const head = document.createElement("div"); head.className = "xp-tip-main";
      head.textContent = "7d usage: " + u + "% used / expected " + e + "% by now";
      frag.appendChild(head);
      const gap = document.createElement("div"); gap.className = "xp-tip-more";
      gap.textContent = st === "on" ? "On pace: use and time elapsed match." : el.dataset.xpPaceD.replace("\u2212", "-") + " points " + (st === "over" ? "ahead of" : "under") + " an even week (about " + el.dataset.xpPaceH + " h of use). An even week is about 14.3% per day, 0.6% per hour.";
      frag.appendChild(gap);
      [["should be", e, "xp-pc-exp"], ["used", u, "xp-pc-use " + st]].forEach(([lab, v, cls]) => {
        const row = document.createElement("div"); row.className = "xp-pc-row";
        const l = document.createElement("span"); l.className = "xp-pc-l"; l.textContent = lab;
        const tr = document.createElement("span"); tr.className = "xp-pc-tr";
        const f = document.createElement("i"); f.className = cls; f.style.width = v + "%"; tr.appendChild(f);
        const num = document.createElement("span"); num.className = "xp-pc-n"; num.textContent = v + "%";
        row.append(l, tr, num); frag.appendChild(row);
      });
    }
    if (el.dataset.xpPaceE) first.className = "xp-tip-more xp-tip-reset";
    frag.appendChild(first);
    if (el.dataset.xpTitle) { const more = document.createElement("div"); more.className = "xp-tip-more"; more.textContent = el.dataset.xpTitle; frag.appendChild(more); }
    return frag;
  }
  function showTip(el) {
    if (!el.dataset.xpSentence) return;
    const tip = ensureTip();
    tip.textContent = "";
    tip.appendChild(tipText(el));
    tip.hidden = false;
    const r = el.getBoundingClientRect();
    const tw = tip.offsetWidth;
    let left = document.dir === "rtl" || getComputedStyle(el).direction === "rtl" ? r.right - tw : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - tw - 8));
    tip.style.left = left + "px";
    tip.style.top = Math.min(r.bottom + 6, window.innerHeight - tip.offsetHeight - 8) + "px";
  }
  function hideTip() { if (resetTip) resetTip.hidden = true; }
  function setText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function decorateReset(el) {
    const kind = RESET_KINDS[el.id];
    if (!kind || !UR || !resetInfo || !el.classList.contains("xp-meter")) return;
    const bar = el.querySelector(":scope > .xp-m-bar"), n = el.querySelector(":scope > .xp-m-n");
    if (!bar || !n) return;
    const now = Date.now();
    const d = UR.describe(resetInfo[kind] || {}, kind, now);
    const lab = UR.label(d, now);
    const sentence = UR.sentence(d, now);
    // native title is replaced by the shared tooltip (its text is kept and shown under the sentence)
    if (el.hasAttribute("title") && el.title) { el.dataset.xpTitle = el.title; el.removeAttribute("title"); }
    let tick = bar.querySelector(":scope > .xp-m-tick");
    if (!tick) { tick = document.createElement("b"); tick.className = "xp-m-tick"; tick.setAttribute("aria-hidden", "true"); bar.appendChild(tick); }
    if (d.known) { tick.hidden = false; bar.style.setProperty("--tick", (d.fraction * 100).toFixed(1) + "%"); }
    else tick.hidden = true;
    bar.dataset.xpReset = d.known ? "known" : "unknown";
    let rt = el.querySelector(":scope > .xp-m-rt");
    if (!rt) {
      rt = document.createElement("span"); rt.className = "xp-m-rt";
      const ic = document.createElement("span"); ic.className = "xp-m-ic"; ic.setAttribute("aria-hidden", "true"); ic.textContent = "\u21BB";
      const tx = document.createElement("span"); tx.className = "xp-m-rtx";
      const ex = document.createElement("span"); ex.className = "xp-m-rin";
      rt.append(ic, tx, ex); el.appendChild(rt);
    }
    setText(rt.querySelector(".xp-m-rtx"), lab.text);
    setText(rt.querySelector(".xp-m-rin"), lab.extra);
    rt.classList.toggle("warn", lab.warn);
    rt.classList.toggle("unknown", lab.unknown);
    // a reading older than the window itself says nothing about it: "?" instead of a percentage
    const aged = d.readingTooOld;
    // pace chip (7d only): used % against the share of the window already gone; hidden when the reset or the reading is unusable
    const lab7 = el.querySelector(":scope > .xp-m-l");
    let chip = lab7 && lab7.querySelector(".xp-m-pace");
    const pc = kind === "7d" && !aged && UR.pace ? UR.pace(d, parseFloat(el.dataset.xpPct)) : null;
    if (pc) {
      if (!chip) { chip = document.createElement("span"); chip.className = "xp-m-pace"; lab7.appendChild(chip); }
      chip.hidden = false; chip.className = "xp-m-pace " + pc.state;
      setText(chip, pc.text);
      el.dataset.xpPaceU = String(Math.round(pc.used)); el.dataset.xpPaceE = String(Math.round(pc.expected)); el.dataset.xpPaceS = pc.state; el.dataset.xpPaceD = pc.text; el.dataset.xpPaceH = String(pc.hours);
    } else {
      if (chip) chip.hidden = true;
      delete el.dataset.xpPaceU; delete el.dataset.xpPaceE; delete el.dataset.xpPaceS; delete el.dataset.xpPaceD; delete el.dataset.xpPaceH;
    }
    setText(n, aged ? "?" : (el.dataset.xpPct || "") + "%");
    el.dataset.xpAged = aged ? "1" : "";
    const name = (METERS.find((m) => m[0] === el.id) || [])[2] || kind;
    el.setAttribute("aria-label", name + (aged ? " unknown. " : " " + el.dataset.xpPct + " percent. ") + (pc ? (pc.state === "on" ? "on pace. " : Math.abs(pc.delta) + " percentage points " + (pc.state === "over" ? "over" : "under") + " the pace for this point in the week. ") : "") + sentence);
    if (aged) el.removeAttribute("aria-valuenow"); else el.setAttribute("aria-valuenow", el.dataset.xpPct || "0");
    el.dataset.xpSentence = sentence;
    el.setAttribute("tabindex", "0");
    if (!el.dataset.xpTipBound) {
      el.dataset.xpTipBound = "1";
      el.addEventListener("mouseenter", () => showTip(el));
      el.addEventListener("mouseleave", hideTip);
      el.addEventListener("focus", () => showTip(el));
      el.addEventListener("blur", hideTip);
      el.addEventListener("keydown", (e) => { if (e.key === "Escape") hideTip(); });
    }
  }
  function refreshReset() {
    Object.keys(RESET_KINDS).forEach((id) => { const el = $(id); if (el) decorateReset(el); });
    if (resetTip && !resetTip.hidden) { const a = document.activeElement; if (a && a.dataset && a.dataset.xpSentence) showTip(a); }
  }
  function setResetInfo(info) { resetInfo = info || null; window.__usageResetInfo = resetInfo; refreshReset(); }
  window.xpUsageReset = { set: setResetInfo, refresh: refreshReset };
  // one timer for both labels (text only, no header re-render); stopped when the page goes away
  const resetTimer = setInterval(() => { if (!document.hidden) refreshReset(); }, 30000);
  window.addEventListener("pagehide", () => clearInterval(resetTimer));
  function watchMeters() {
    if (meterObs) return;
    const run = () => {
      METERS.forEach(([id, label, name]) => { const el = $(id); if (el) { wrapMeter(el, label, name); decorateReset(el); } });
      const ctx = $("context-usage"), t = $("xp-tokens");
      if (ctx && t && ctx.classList.contains("hidden")) t.classList.add("hidden");
    };
    meterObs = new MutationObserver(() => { run(); meterObs.takeRecords(); });
    METERS.forEach(([id]) => { const el = $(id); if (el) meterObs.observe(el, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["class"] }); });
    run();
    meterObs.takeRecords();
  }
  // Always-visible key to the colours (the owner will not remember encodings). Dropped first on a narrow window.
  function buildMeterLegend() {
    const lg = document.createElement("span");
    lg.className = "xp-legend";
    lg.title = "Meter colours (5h, 7d, Context): green under 50%, amber 50 to 80%, red over 80%. Every meter also shows its number. " +
      "Blue 'Needs you' = decisions waiting for you. The Keep going switch is the only control in this row.";
    [["ok", "<50%"], ["warn", "50-80%"], ["crit", ">80%"], ["old", "old"]].forEach(([lvl, txt]) => {
      const it = document.createElement("span");
      it.className = "xp-lg-item";
      const sw = document.createElement("i");
      sw.className = "xp-lg-sw " + lvl;
      it.append(sw, txt);
      lg.appendChild(it);
    });
    return lg;
  }

  function buildHeader() {
    const header = $("chat-header");
    if (!header || header.dataset.xpDone) return;

    // The five status readings go in their own box that is allowed to clip.
    // Without this the header overflowed at 1266px wide and pushed the Session
    // menu clean off the right edge - present in the DOM, unreachable on
    // screen, which is how the owner noticed buttons were "missing". Status is the
    // right thing to sacrifice when space runs out; controls are not.
    // 2026-09-29: order here IS clip priority - .xp-status's overflow:hidden
    // clips from the end of this list first when the window is narrow (the owner's
    // normal, non-fullscreen case - see memory owner-not-fullscreen-ui-must-be-
    // legible-small). context-usage used to sit second-to-last, so the one
    // reading the owner explicitly asked to always have on screen ("just a number
    // on top", 2026-09-28) was the very first thing this app hid from him.
    // Reordered so the two he actually watches moment-to-moment (rate-limit
    // %, and now token count) survive longest; the rougher monthly estimate
    // and the cache-status debug reading are now what gets sacrificed first.
    // v1.71.0 Option B: TWO rows. Row 1 = identity (avatar, name, role) on the left and the actions on the right.
    // Row 2 (.xp-status) = status only: Keep going, the 5h / 7d / Context meters, model chip, a muted detail line, a legend.
    // Order inside row 2 is also clip priority (the detail line and legend are dropped first on a narrow window).
    // Every id is kept and moved, never recreated, so renderer.js keeps writing to the same elements.
    const row1 = document.createElement("div");
    row1.className = "xp-row1";
    ["chat-avatar-slot", "chat-header-text"].forEach((id) => { const el = $(id); if (el) row1.appendChild(el); });
    header.appendChild(row1);

    const status = document.createElement("div");
    status.className = "xp-status";
    const kg = $("keepgoing-btn");           // keepgoing.js may not have created it yet; it docks itself later
    if (kg) status.appendChild(kg);
    const vdiv = document.createElement("span");
    vdiv.className = "xp-vdiv";
    vdiv.setAttribute("aria-hidden", "true");
    status.appendChild(vdiv);
    ["five-hour-usage", "weekly-usage", "context-usage", "model-badge"].forEach((id) => {
      const el = $(id);
      if (el) status.appendChild(el);
    });
    // The muted detail line: token count (taken from the Context reading), messages this month, cache timer.
    const detail = document.createElement("span");
    detail.className = "xp-detail";
    const tokens = document.createElement("span");
    tokens.id = "xp-tokens";
    tokens.className = "xp-detail-item hidden";
    detail.appendChild(tokens);
    ["monthly-usage", "cache-status"].forEach((id) => {
      const el = $(id);
      if (el) detail.appendChild(el);
    });
    status.appendChild(detail);
    status.appendChild(buildMeterLegend());
    header.appendChild(status);
    try { watchMeters(); } catch (e) { console.error("[header-tasks] meters", e); }

    const controls = document.createElement("div");
    controls.className = "xp-controls";

    // Segmented view switcher (icon + word; words drop away on a narrow window, icons stay).
    const seg = document.createElement("div");
    seg.className = "xp-seg";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "View");
    VIEWS.forEach((v, i) => {
      const b = document.createElement("button");
      b.className = "xp-seg-btn" + (i === 0 ? " active" : "");
      b.setAttribute("aria-label", v.label + " view");
      b.title = v.tip;
      b.setAttribute("aria-pressed", i === 0 ? "true" : "false");
      b.appendChild(icon(v.icon));
      const lbl = document.createElement("span");
      lbl.className = "xp-lbl";
      lbl.textContent = v.label;
      b.appendChild(lbl);
      b.addEventListener("click", () => {
        seg.querySelectorAll(".xp-seg-btn").forEach((x) => { x.classList.remove("active"); x.setAttribute("aria-pressed", "false"); });
        b.classList.add("active");
        b.setAttribute("aria-pressed", "true");
        // "Chat" is the absence of the other views; the real Raw Terminal
        // button is a toggle, so leaving it is clicking it again.
        // v1.150.1: decide from the REAL raw-terminal state (the button's "active" class), not from what this
        // control last showed. Raw mode survives an agent switch / restart, so the control could say "Chat"
        // while the terminal was showing and every click then did the opposite of its label.
        const raw = $("raw-terminal-toggle-btn");
        const rawOn = !!(raw && raw.classList.contains("active"));
        if (v.label === "Chat") { if (rawOn) raw.click(); }
        else if (v.label === "Terminal") { if (!rawOn) raw.click(); }
        else {
          if (rawOn) raw.click();
          if (v.btn) { const t = $(v.btn); if (t) t.click(); }
        }
        document.body.dataset.xpView = v.label;
      });
      seg.appendChild(b);
    });
    // v1.150.1: keep the highlighted segment true to the real raw-terminal state (it changes without a click on
    // this control: agent switch, Restart Session, the old toggle button).
    const rawBtn = $("raw-terminal-toggle-btn");
    if (rawBtn && typeof MutationObserver === "function") {
      const syncSeg = () => {
        const label = rawBtn.classList.contains("active") ? "Terminal" : "Chat";
        const cur = document.body.dataset.xpView;
        if ((cur === "Chats" || cur === "History") && label === "Chat") return;
        document.body.dataset.xpView = label;
        seg.querySelectorAll(".xp-seg-btn").forEach((x) => {
          const on = x.querySelector(".xp-lbl").textContent === label;
          x.classList.toggle("active", on);
          x.setAttribute("aria-pressed", on ? "true" : "false");
        });
      };
      new MutationObserver(syncSeg).observe(rawBtn, { attributes: true, attributeFilter: ["class"] });
      syncSeg();
    }
    controls.appendChild(seg);

    // Tasks toggle, with a count so waiting work is visible without opening it.
    const tasksBtn = document.createElement("button");
    tasksBtn.className = "xp-tasks-btn";
    tasksBtn.title = "Open the Tasks panel: this agent's open work and anything waiting for your approval. The number is how many open items there are.";
    tasksBtn.setAttribute("aria-label", "Tasks");
    tasksBtn.appendChild(icon("check"));
    // Built from nodes rather than innerHTML throughout this file: the task
    // text these controls will eventually carry comes from dictated voice
    // notes and from other agents, i.e. not content this code authored.
    const tlbl = document.createElement("span");
    tlbl.className = "xp-lbl";
    tlbl.textContent = "Tasks";
    tasksBtn.appendChild(tlbl);
    const count = document.createElement("span");
    count.className = "xp-count";
    count.textContent = "0";
    count.classList.add("xp-count-zero");
    tasksBtn.appendChild(count);
    tasksBtn.addEventListener("click", () => document.body.classList.toggle("xp-panel-open"));
    controls.appendChild(tasksBtn);

    // One menu for everything that changes or ends the session (Reset, Restart, Pause, Model, Save to master file, handoff).
    const wrap = document.createElement("div");
    wrap.className = "xp-menu-wrap";
    const menuBtn = document.createElement("button");
    menuBtn.className = "xp-menu-btn";
    menuBtn.title = "Session actions: handoff and reset, restart, pause, choose the model, save to the master file.";
    menuBtn.setAttribute("aria-label", "Session menu");
    menuBtn.setAttribute("aria-haspopup", "true");
    menuBtn.appendChild(icon("dots"));
    const slbl = document.createElement("span");
    slbl.className = "xp-lbl";
    slbl.textContent = "Session";
    menuBtn.appendChild(slbl);
    menuBtn.appendChild(icon("chevron", "xp-chev"));
    const menu = document.createElement("div");
    menu.className = "xp-menu";
    SESSION_ACTIONS.forEach((id) => {
      const orig = $(id);
      if (!orig) return;
      const item = document.createElement("button");
      item.className = "xp-menu-item" + (id === "handoff-reset-btn" ? " accent" : "");
      item.textContent = orig.textContent;
      item.title = orig.title || "";
      item.addEventListener("click", () => { menu.classList.remove("open"); orig.click(); });
      menu.appendChild(item);
    });
    menuBtn.addEventListener("click", (e) => { e.stopPropagation(); menu.classList.toggle("open"); menuBtn.setAttribute("aria-expanded", menu.classList.contains("open") ? "true" : "false"); });
    document.addEventListener("click", () => { menu.classList.remove("open"); menuBtn.setAttribute("aria-expanded", "false"); });
    wrap.appendChild(menuBtn);
    wrap.appendChild(menu);
    controls.appendChild(wrap);

    row1.appendChild(controls);

    header.dataset.xpDone = "1";
    // Publish the real header height so the drawer can sit below it rather
    // than guessing a number that breaks when the header wraps or the banner
    // changes size.
    const setH = () => document.documentElement.style.setProperty("--xp-header-h", header.offsetHeight + "px");
    setH();
    new ResizeObserver(setH).observe(header);
    document.body.dataset.xpView = "Chat";
    document.body.classList.add("xp-header");
  }


  // --- 2. Task panel --------------------------------------------------------
  // Real data since v1.37.0 (main.js "get-agent-overview", see overview.js):
  // the Telegram queue, each agent's own OPEN NOW list, and live session
  // state. The layout is the one the owner saw in the sandbox - two stacked sets
  // per agent, and a triage view across all agents that leads with what is
  // waiting on him rather than concatenating every list.
  const POLL_MS = 10000;
  let overview = null;
  let scopeKey = "agent";
  let body = null;

  function activeFolder() {
    // activeAgentPath is renderer.js's top-level `let` - shared global scope.
    if (typeof activeAgentPath === "undefined" || !activeAgentPath || !overview) return null;
    return overview.agents.find((a) => a.path === activeAgentPath) || null;
  }

  function contextAttention(a) {
    if (!a.context) return null;
    if (typeof window.guardUsageIsStale === "function" && window.guardUsageIsStale(a.path, a.context)) return null;
    return `${Math.round(a.context.contextTokens / 1000)}K context - needs a handoff`;
  }

  function emptyNote(text) {
    const p = document.createElement("p");
    p.className = "xp-empty";
    p.textContent = text;
    return p;
  }

  function section(title, note, items, opts = {}) {
    const sec = document.createElement("section");
    sec.className = "xp-sec";
    const h = document.createElement("div");
    h.className = "xp-sec-head";
    const hLabel = document.createElement("span");
    hLabel.textContent = title;
    const hCount = document.createElement("span");
    hCount.className = "xp-sec-count";
    hCount.textContent = String(items.length);
    h.appendChild(hLabel);
    h.appendChild(hCount);
    sec.appendChild(h);
    if (note) {
      const n = document.createElement("p");
      n.className = "xp-sec-note";
      n.textContent = note;
      sec.appendChild(n);
    }
    if (!items.length) {
      sec.appendChild(emptyNote(opts.empty || "Nothing here."));
      return sec;
    }
    const ul = document.createElement("ul");
    ul.className = "xp-list";
    // Items are { text, taskId? }. The text is dictated or agent-written, so
    // it only ever goes in via textContent.
    items.forEach((it) => {
      const li = document.createElement("li");
      if (opts.approvable && it.taskId) {
        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.dataset.taskId = it.taskId;
        li.appendChild(cb);
      }
      const span = document.createElement("span");
      span.textContent = it.text;
      li.appendChild(span);
      ul.appendChild(li);
    });
    sec.appendChild(ul);
    const ids = items.map((it) => it.taskId).filter(Boolean);
    if (opts.approvable && ids.length) {
      const row = document.createElement("div");
      row.className = "xp-actions";
      const status = document.createElement("span");
      status.className = "xp-approve-status";
      const run = async (chosen) => {
        if (!chosen.length) { status.textContent = "Tick a task first."; return; }
        status.textContent = "Approving…";
        const r = await window.api.approveTelegramTasks(chosen).catch((e) => ({ ok: false, output: String(e) }));
        status.textContent = r.ok ? `Approved ${chosen.length}.` : r.reason === "needs-setup" ? (r.output || "").slice(0, 160) : "Failed: " + (r.output || "").slice(0, 120);
        refresh();
      };
      const sel = document.createElement("button");
      sel.className = "xp-approve";
      sel.textContent = "Approve selected";
      sel.addEventListener("click", () =>
        run([...sec.querySelectorAll("input[type=checkbox]:checked")].map((c) => c.dataset.taskId)));
      const all = document.createElement("button");
      all.className = "xp-approve-all";
      all.textContent = "Approve all";
      all.addEventListener("click", () => run(ids));
      row.appendChild(sel);
      row.appendChild(all);
      row.appendChild(status);
      sec.appendChild(row);
    }
    return sec;
  }

  function stateLabel(a) {
    if (a.state === "working") return `working now (${Math.max(1, Math.round(a.sinceMs / 60000))} min)`;
    return a.state === "ready" ? "open, waiting" : "not running";
  }

  function render() {
    if (!body) return;
    // Keep ticks across the 10s refresh - rebuilding would silently clear a
    // half-made selection.
    const ticked = new Set([...body.querySelectorAll("input[type=checkbox]:checked")].map((c) => c.dataset.taskId));
    body.textContent = "";
    if (!overview) { body.appendChild(emptyNote("Loading…")); return; }
    if (scopeKey === "agent") {
      const a = activeFolder();
      if (!a) { body.appendChild(emptyNote("Select an agent to see its open tasks.")); return; }
      const pending = a.telegram.filter((t) => t.status === "pending").map((t) => ({ text: t.body, taskId: t.id }));
      const approved = a.telegram.filter((t) => t.status === "approved").map((t) => ({ text: "Approved: " + t.body }));
      body.appendChild(section("From Telegram", "Dictated while away - not acted on until you approve.",
        pending.concat(approved), { approvable: true, empty: "No Telegram tasks for this agent." }));
      body.appendChild(section("Agreed with this agent",
        a.openFile ? `This agent's OPEN NOW list (${a.openFile}).` : "This agent keeps no OPEN NOW list yet.",
        a.openItems.map((t) => ({ text: t })), { empty: "Its OPEN NOW list is empty." }));
    } else {
      const waiting = [];
      overview.unassigned.forEach((t) => waiting.push({ text: "Unassigned - " + t.body }));
      // v1.140.0: agents in the hiddenAgents setting are left out of the all-agents view (unless "Show hidden agents" is on)
      const shownA = overview.agents.filter((a) => !a.hidden || (window.hiddenAgentsView && window.hiddenAgentsView.shown()));
      shownA.forEach((a) => a.telegram.filter((t) => t.status === "pending")
        .forEach((t) => waiting.push({ text: `${a.displayName} - approve: ${t.body}`, taskId: t.id })));
      const attention = [];
      shownA.forEach((a) => {
        const ctx = contextAttention(a);
        a.attention.concat(ctx ? [ctx] : []).forEach((x) => attention.push({ text: `${a.displayName} - ${x}` }));
      });
      const inprog = shownA.map((a) => ({
        text: `${a.displayName} - ${stateLabel(a)} - ${a.openItems.length} on its list`,
      }));
      body.appendChild(section("Waiting on you", "Telegram approvals and unplaced tasks, across every agent.",
        waiting, { approvable: true, empty: "Nothing waiting on you." }));
      body.appendChild(section("Needs attention", "Halted, paused, long-running, or out of room.",
        attention, { empty: "Nothing needs attention." }));
      body.appendChild(section("In progress", "What each agent is doing now, and how much is on its list.", inprog));
    }
    body.querySelectorAll("input[type=checkbox]").forEach((c) => { if (ticked.has(c.dataset.taskId)) c.checked = true; });
  }

  function updateCount() {
    const count = document.querySelector(".xp-tasks-btn .xp-count");
    if (!count) return;
    const a = activeFolder();
    count.textContent = String(a ? a.openItems.length + a.telegram.filter((t) => t.status === "pending").length : 0);
    count.classList.toggle("xp-count-zero", count.textContent === "0");   // UI-UX 2026-10-04: a zero is muted grey, only a non-zero count uses the accent
    const waiting = overview ? overview.unassigned.length +
      overview.agents.reduce((s, x) => s + x.telegram.filter((t) => t.status === "pending").length, 0) : 0;
    count.classList.toggle("xp-count-alert", waiting > 0);
    count.title = waiting ? `${waiting} Telegram task(s) waiting for your approval` : "";
  }

  function buildPanel() {
    if ($("xp-panel")) return;
    const panel = document.createElement("aside");
    panel.id = "xp-panel";

    const head = document.createElement("div");
    head.className = "xp-panel-head";
    const headLabel = document.createElement("span");
    headLabel.textContent = "Open tasks";
    head.appendChild(headLabel);
    const close = document.createElement("button");
    close.className = "xp-panel-close";
    close.textContent = "×";
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => document.body.classList.remove("xp-panel-open"));
    head.appendChild(close);
    panel.appendChild(head);

    const scope = document.createElement("div");
    scope.className = "xp-scope";
    body = document.createElement("div");
    body.className = "xp-body";
    [["This agent", "agent"], ["All agents", "global"]].forEach(([label, key], i) => {
      const b = document.createElement("button");
      b.className = "xp-scope-btn" + (i === 0 ? " active" : "");
      b.textContent = label;
      b.addEventListener("click", () => {
        scope.querySelectorAll(".xp-scope-btn").forEach((x) => x.classList.remove("active"));
        b.classList.add("active");
        scopeKey = key;
        render();
      });
      scope.appendChild(b);
    });

    panel.appendChild(scope);
    panel.appendChild(body);
    document.body.appendChild(panel);
    render();
  }

  // --- 3. Session state, shown by colour ------------------------------------
  // the owner: colour agents that are live, actively working, and idle differently.
  // Deliberately NOT by recolouring the existing sidebar dot: that dot means
  // HEALTH (from each agent's own state file), a different question from "is
  // it running right now". Session state gets the avatar ring instead.
  // 2026-10-02 (UI-UX design v4, the owner): one bold run-state icon on the avatar
  // (play = working, pause = open/waiting, stop = not running) plus a needs-you
  // badge in two severities. RED "!" = blocked: the session is halted and cannot
  // progress until the owner acts. ORANGE "..." = pending: a decision is queued but the
  // agent keeps working. Red wins if both are true. A blocked session never shows
  // the working icon (it is halted by definition).
  function needsOf(a) {
    if (!a) return { kind: null, why: "" };
    if (a.dialogOpen) return { kind: "blocked", why: "Blocked: waiting on a permission prompt - open its tab and answer it" };
    const halt = (a.attention || []).find((t) => /^halted/.test(t));
    if (halt) return { kind: "blocked", why: "Blocked: " + halt };
    // v1.69.0 keep-going: the agent stopped although nobody blocked it. Amber, like "pending" (needs a look, not red).
    try { const ks = window.keepGoingStopped && window.keepGoingStopped(a.path); if (ks) return { kind: "stopped", why: ks }; } catch (e) { /* cosmetic */ }
    const pend = (a.telegram || []).filter((t) => t.status === "pending");
    if (pend.length) return { kind: "pending", why: "Pending: " + pend.length + " decision" + (pend.length > 1 ? "s" : "") + " queued - the agent keeps working" };
    return { kind: null, why: "" };
  }

  function applyAgentStates() {
    if (!overview) return;
    const byFolder = new Map(overview.agents.map((a) => [a.folderName, a]));
    document.querySelectorAll("#agent-list .agent-item").forEach((row) => {
      const a = byFolder.get(row.dataset.folderName);
      const needs = needsOf(a);
      let state = a ? a.state : "idle";
      if (needs.kind === "blocked" && state === "working") state = "ready";
      // v1.162.0: "busy, N queued" so a long command with messages waiting behind it does not look like a stuck agent
      let qLabel = "";
      try {
        const ses = typeof terminals !== "undefined" && terminals.get(row.dataset.agentPath);
        if (ses && window.LeftPane && window.LeftPane.queuedLabel) {
          const n = (ses.sendQueue ? ses.sendQueue.length : 0) + (ses.pendingSent || []).filter((p) => p && !p.received && !p.failed).length;
          qLabel = window.LeftPane.queuedLabel(!!(ses.busy || ses.transcriptWorking), n, ses.busyStartedAt ? Date.now() - ses.busyStartedAt : 0);
        }
        // v1.181.5: the count comes from the overview poll (every agent); the on-screen session value is only a fallback
        const bgN = a && a.bgRunning != null ? a.bgRunning : (ses ? ses.bgRunning : 0);
        const bgl = window.LeftPane && window.LeftPane.bgLabel ? window.LeftPane.bgLabel(bgN) : "";   // v1.165.0
        if (bgl) qLabel = qLabel ? qLabel + " · " + bgl : bgl;
      } catch (e) { /* cosmetic */ }
      // v1.174.0 heartbeat: a working agent with nothing queued shows its current tool and the time since its last step
      let hbLabel = "", hbQuiet = false;
      try {
        if (!qLabel && a && window.LeftPane && window.LeftPane.heartbeatLabel) {
          hbLabel = window.LeftPane.heartbeatLabel(state, a.lastToolName, a.quietMs, a.pendingTool);
          hbQuiet = !!hbLabel && window.LeftPane.heartbeatQuiet(a.quietMs, a.pendingTool);
        }
      } catch (e) { /* cosmetic */ }
      const key = state + "|" + needs.kind + "|" + needs.why + "|" + qLabel + "|" + hbLabel + "|" + hbQuiet;
      if (row.dataset.xpState === key) return;
      row.dataset.xpState = key;
      { const tw = row.querySelector(".agent-item-text"); let q = tw && tw.querySelector(".xp-queued"); if (tw && qLabel) { if (!q) { q = document.createElement("div"); q.className = "xp-queued"; tw.appendChild(q); } q.textContent = qLabel; q.title = /^busy, /.test(qLabel) ? "This agent is working and " + qLabel.replace(/^busy, /, "") + ". Messages are delivered when its current step ends; it is not stuck." : "This agent's own step is done but it started work that is still running (a sub-agent, background job or monitor). It is waiting for it, not stopped."; } else if (q) q.remove(); }
      { const tw = row.querySelector(".agent-item-text"); let h = tw && tw.querySelector(".xp-heartbeat"); if (tw && hbLabel) { if (!h) { h = document.createElement("div"); h.className = "xp-heartbeat"; tw.appendChild(h); } h.textContent = hbLabel; h.classList.toggle("quiet", hbQuiet); h.title = hbQuiet ? "No new step for a while. A long command may still be running; check the agent if this keeps growing." : "Read from the agent's transcript every few seconds (no AI call)."; } else if (h) h.remove(); }
      row.classList.remove("xp-working", "xp-ready", "xp-idle", "xp-needs-blocked", "xp-needs-pending", "xp-needs-stopped");
      row.classList.add("xp-" + state);
      if (needs.kind) row.classList.add("xp-needs-" + needs.kind);
      const wrap = row.querySelector(".avatar-wrap");
      if (!wrap) return;
      let icon = wrap.querySelector(".xp-state-icon");
      if (!icon) { icon = document.createElement("span"); wrap.appendChild(icon); }
      icon.className = "xp-state-icon " + (state === "working" ? "working" : state === "ready" ? "ready" : "off");
      icon.title = state === "working" ? "Working now" : state === "ready" ? "Open, waiting" : "Not running";
      // v1.83.2: the state in words for screen readers (shape + words, never colour alone); strings come from the pure helper
      icon.setAttribute("role", "img");
      icon.setAttribute("aria-label", window.LeftPane ? "Run state: " + window.LeftPane.stateWord(state) : icon.title);
      let badge = wrap.querySelector(".xp-needs-badge");
      if (!needs.kind) { if (badge) badge.remove(); return; }
      if (!badge) { badge = document.createElement("span"); wrap.appendChild(badge); }
      badge.className = "xp-needs-badge " + needs.kind;
      badge.textContent = needs.kind === "blocked" ? "!" : needs.kind === "stopped" ? "\u25CB" : "\u2026";
      badge.title = needs.why;
      badge.setAttribute("role", "img");
      badge.setAttribute("aria-label", window.LeftPane ? window.LeftPane.needsWord(needs.kind, needs.why) : needs.why);
    });
    updateNeedChips();
  }

  // Count chips above the agent list: how many agents are blocked / pending. A click goes to the first such agent.
  function updateNeedChips() {
    const list = document.getElementById("agent-list");
    if (!list) return;
    let box = document.getElementById("xp-need-chips");
    if (!box) { box = document.createElement("div"); box.id = "xp-need-chips"; list.parentNode.insertBefore(box, list); }
    for (const [kind, glyph, word] of [["blocked", "!", "blocked"], ["pending", "\u2026", "pending"]]) {
      let chip = box.querySelector(".xp-need-chip." + kind);
      if (!chip) {
        chip = document.createElement("button");
        chip.type = "button";
        chip.className = "xp-need-chip " + kind;
        chip.addEventListener("click", () => { const row = list.querySelector(".agent-item.xp-needs-" + kind); if (row) row.scrollIntoView({ block: "center" }); });
        box.appendChild(chip);
      }
      const n = list.querySelectorAll(".agent-item.xp-needs-" + kind).length;
      const text = glyph + " " + n + " " + word;
      if (chip.textContent !== text) { chip.textContent = text; chip.title = n + (n === 1 ? " agent " : " agents ") + word + ". Click to show the first."; }
      chip.hidden = !n;
    }
  }

  function buildLegend() {
    const list = document.getElementById("agent-list");
    if (!list || document.querySelector(".xp-legend")) return;
    const legend = document.createElement("div");
    legend.className = "xp-legend";
    legend.title = "Icon on the avatar = session state. The small dot at the right is the agent's own health reading, a separate thing.";
    const add = (cls, glyph, label) => {
      const item = document.createElement("span");
      const sw = document.createElement("i");
      sw.className = cls;
      if (glyph) sw.textContent = glyph;
      item.appendChild(sw);
      item.append(label);
      legend.appendChild(item);
    };
    add("xp-lg xp-lg-off", "", "not running");
    add("xp-lg xp-lg-ready", "", "open, waiting");
    add("xp-lg xp-lg-working", "", "working now");
    add("xp-lg-need blocked", "!", "blocked: can't progress, act now");
    add("xp-lg-need pending", "\u2026", "pending: queued, still working");
    add("xp-lg-need stopped", "\u25CB", "stopped: nobody blocked it, look");
    list.parentNode.insertBefore(legend, list.nextSibling);
  }

  window.xpApplyAgentStates = () => { try { applyAgentStates(); } catch (e) { /* cosmetic */ } };

  async function refresh() {
    try {
      overview = await window.api.getAgentOverview();
    } catch (e) {
      console.error("[header-tasks] overview", e);
      return;
    }
    applyAgentStates();
    updateCount();
    renderIfOpen();
  }

  // v1.77.3: the panel DOM is rebuilt every 10 s only when the panel is open; while it is closed the data is kept and the
  // panel is rendered from it the moment it opens (observer below), so nothing shown is ever older than the last poll.
  let panelDirty = false;
  function renderIfOpen() {
    if (document.body.classList.contains("xp-panel-open")) { panelDirty = false; render(); }
    else panelDirty = true;
  }
  new MutationObserver(() => { if (panelDirty && document.body.classList.contains("xp-panel-open")) renderIfOpen(); })
    .observe(document.body, { attributes: true, attributeFilter: ["class"] });

  let lastActive = null;
  function apply() {
    try { buildHeader(); } catch (e) { console.error("[header-tasks] header", e); }
    try { buildPanel(); } catch (e) { console.error("[header-tasks] panel", e); }
    try { applyAgentStates(); } catch (e) { console.error("[header-tasks] states", e); }
    try { buildLegend(); } catch (e) { console.error("[header-tasks] legend", e); }
    // Agent switch: re-render from the data already in hand, no extra IPC.
    const cur = typeof activeAgentPath === "undefined" ? null : activeAgentPath;
    if (cur !== lastActive) { lastActive = cur; updateCount(); renderIfOpen(); }
  }

  // The chat header and the sidebar are rebuilt on agent selection and every
  // list refresh, so re-apply rather than assuming a single pass is enough.
  // Guarded against re-entry: render() itself mutates the DOM this observes.
  // v1.68.0: was document.body + subtree, i.e. apply() (four builders and a querySelectorAll over every sidebar
  // row) ran after ANY mutation anywhere - every chat re-render, every 1 Hz indicator tick. Now only the two places
  // it manages are watched (sidebar, chat header), one apply per animation frame, and the records caused by apply()
  // itself are discarded instead of re-triggering it.
  let applying = false, applyQueued = false;
  apply();
  const mo = new MutationObserver(() => {
    if (applying || applyQueued) return;
    applyQueued = true;
    requestAnimationFrame(() => {
      applyQueued = false;
      applying = true;
      try { apply(); } finally { applying = false; mo.takeRecords(); }
    });
  });
  for (const id of ["sidebar", "chat-header"]) {
    const el = document.getElementById(id);
    if (el) mo.observe(el, { childList: true, subtree: true });
  }
  refresh();
  // v1.77.3: skipped while the window is hidden/minimized (it costs main-thread time for nobody); one refresh when shown again
  setInterval(() => { if (!document.hidden) refresh(); }, POLL_MS);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
})();
