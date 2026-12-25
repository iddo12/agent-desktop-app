// v1.153.0 APPROVALS POP-UP: one panel listing every agent that waits on a permission prompt, with Approve all / Deny all and per-agent Approve / Deny.
// Only the owner's real click sends anything (isTrusted), and each click carries exactly what was drawn; main re-checks every prompt (src/approvalsPopup.js).
// Nothing is approved automatically and a prompt that appears after the panel was drawn is never covered by "Approve all".
(function () {
  if (!window.api || !window.api.approvalsList) return;
  const WIN = !!(document.body && document.body.dataset.thyraWindow === "1");   // the dock window: always shown, compact, own preload
  let docked = false, onTop = true, collapsed = false;
  let box = null, items = [], hidden = false, hiddenKey = "", busy = false, lastDraw = "", changedAt = 0, shownKey = "";
  const msgs = new Map(), dismissed = new Set();   // dismissed: "agentPath|since" of rows the owner hid (v1.211.3)
  let drawnAskIds = [];   // v1.200.5 the asks on screen: one that is gone (answered, resolved) must leave even while text is selected
  const STR = { title: (n) => (n === 1 ? "1 agent is waiting for your approval" : n + " agents are waiting for your approval"), all: (n) => "Approve all " + n, denyAll: "Deny all", yes: "Approve", no: "Deny", hide: "Hide",
    notYet: "The prompt is not on this agent's screen yet; it cannot be answered from here.", note: "Your click goes into each agent's prompt. Nothing is approved on its own. Every answer is logged." };
  const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
  const fmt = (ms) => { const s = Math.round(ms / 1000); return s < 90 ? s + " s" : s < 5400 ? Math.round(s / 60) + " min" : s < 172800 ? (s / 3600).toFixed(1) + " h" : Math.round(s / 86400) + " d"; };
  // v1.154.0 "Questions for you": the open asks under the permission prompts (src/renderer/thyra-asks.js); absent when that script or its IPC is missing
  const asks = window.ThyraAsks && window.api.dockAsksList && window.api.dockAskAnswer ? window.ThyraAsks.create({ api: window.api, el, fmt, onChange: () => draw() }) : null;
  // v1.156.0 THYRA tabs: Approvals (this list) | Task list | Ideas, in the dock window only; the two new tabs read their data when first opened (src/renderer/thyra-tabs.js)
  let tab = "approvals", lastCounts = "", tabs = null, listScroll = 0;
  if (WIN && window.ThyraTabs && window.api.thyraTasksLoad && window.api.thyraIdeasLoad) tabs = window.ThyraTabs.create({ api: window.api, el, onChange: () => { const c = tabs.counts(), k = c.tasks + "|" + c.ideas; if (k !== lastCounts) { lastCounts = k; lastDraw = ""; draw(); } } });
  const waiting = () => items.length + (asks ? asks.recentCount() : 0);   // what the chip and the collapsed tab count: prompts + recent asks
  function ensure() {
    if (box) return box;
    if (WIN) { box = document.getElementById("approvals-popup"); return box; }
    box = el("div"); box.id = "approvals-popup"; box.className = "hidden"; box.setAttribute("role", "dialog"); box.setAttribute("aria-label", "Agents waiting for approval");
    document.body.appendChild(box); return box;
  }
  const keyOf = (list) => list.map((i) => i.agentPath + "|" + i.since + "|" + (i.answerable ? 1 : 0)).join("\n");
  function draw() {
    const b = ensure(), k = keyOf(items);
    if (!WIN && (docked || !items.length || (hidden && hiddenKey === k))) { b.classList.add("hidden"); b.textContent = ""; lastDraw = ""; return; }
    if (hidden && hiddenKey !== k) hidden = false;     // something new arrived: show again
    if (k !== shownKey) { shownKey = k; changedAt = Date.now(); setTimeout(draw, 1100); }   // buttons stay disabled for 1 s after the list changes, so a click cannot land on a different set than the one the owner was looking at
    const sig = tab + "|" + lastCounts + "|" + k + "|" + (asks ? asks.sig() : "") + "|" + collapsed + "|" + onTop + "|" + busy + "|" + (Date.now() - changedAt < 1000) + "|" + Array.from(msgs.entries()).join(",");
    if (sig === lastDraw) { b.querySelectorAll(".ap-wait").forEach((w, i) => { if (items[i]) w.textContent = fmt(Date.now() - items[i].since); }); return; }
    const askIds = asks ? asks.ids() : [], askGone = drawnAskIds.some((id) => !askIds.includes(id));
    try { const sl = window.getSelection(); if (!askGone && sl && !sl.isCollapsed && b.contains(sl.anchorNode)) return; } catch (e) { }   // v1.162.1: never repaint under a text selection (it would wipe it before Ctrl+C)
    lastDraw = sig; drawnAskIds = askIds;
    const settling = Date.now() - changedAt < 1000;
    const ae = document.activeElement, keepRid = ae && ae.classList && ae.classList.contains("ap-reply-in") && ae.dataset ? ae.dataset.rid : "", keepSel = keepRid ? [ae.selectionStart, ae.selectionEnd] : null;   // typing must survive a repaint (critic S6)
    const aeTab = ae && ae.closest && ae.closest(".tt-pane") ? ae : null;   // v1.156.0 typing in a tab's search box survives a repaint of the frame around it
    // v1.195.2: the list is rebuilt on every repaint, so remember where the owner was (scroll offset + focused answer button) and put both back after
    const oldList = b.querySelector(".ap-list"); if (oldList) listScroll = oldList.scrollTop;
    const focus = window.ThyraAsks ? window.ThyraAsks.captureFocus(b) : null;
    b.textContent = "";
    const act = items.filter((i) => i.answerable);
    if (WIN) document.body.dataset.collapsed = collapsed ? "1" : "";
    const head = el("div", "ap-head"); head.append(el("span", "", collapsed ? "Approvals" + (waiting() ? " " + waiting() : "") : (items.length ? STR.title(items.length) : (asks && asks.recentCount() ? "Questions for you" : "Approvals"))));
    const x = el("button", "ap-x", "×"); x.title = STR.hide; x.addEventListener("click", (ev) => { if (!ev.isTrusted) return; hidden = true; hiddenKey = keyOf(items); draw(); });
    if (WIN) {
      const pin = el("button", "ap-x", onTop ? "Top: on" : "Top: off"); pin.title = "Keep this window above all others"; pin.addEventListener("click", async (ev) => { if (!ev.isTrusted) return; const r = await window.api.approvalsWindow("ontop-toggle").catch(() => null); if (r) { onTop = !!r.onTop; lastDraw = ""; draw(); } });
      const cl = el("button", "ap-x", "Close"); cl.addEventListener("click", (ev) => { if (ev.isTrusted) window.api.approvalsWindow("close"); });
      const toggle = async () => { const r = await window.api.approvalsWindow("collapse-toggle").catch(() => null); if (r) { collapsed = !!r.collapsed; lastDraw = ""; draw(); } };
      const col = el("button", "ap-x", collapsed ? "Expand" : "Collapse"); col.title = "Shrink to a small tab, or expand again"; col.addEventListener("click", (ev) => { if (ev.isTrusted) toggle(); });
      const mn = el("button", "ap-x", "Min"); mn.title = "Minimize (restore from the amber tray icon or Ctrl+Alt+A; it has no taskbar button)"; mn.addEventListener("click", (ev) => { if (ev.isTrusted) window.api.approvalsWindow("minimize"); });
      if (collapsed) head.append(col); else head.append(pin, col, mn, cl);
    } else head.append(x);
    if (WIN && collapsed) { b.append(head); b.classList.remove("hidden"); return; }
    if (WIN && tabs) {
      const bar = el("div", "ap-tabs"); bar.setAttribute("role", "tablist");
      const c = tabs.counts(), mk = (id, label, n, hot) => { const t = el("button", "ap-tab" + (tab === id ? " ap-tab-on" : ""), label); t.type = "button"; t.setAttribute("role", "tab"); t.setAttribute("aria-selected", tab === id ? "true" : "false"); if (n) { const nb = el("span", "ap-tab-n" + (hot ? " ap-tab-hot" : ""), String(n)); t.append(nb); } t.addEventListener("click", (ev) => { if (!ev.isTrusted || tab === id) return; tab = id; lastDraw = ""; draw(); }); return t; };
      bar.append(mk("approvals", "Approvals", waiting(), waiting() > 0), mk("tasks", "Task list", c.tasks, c.tasks > 0), mk("ideas", "Ideas", c.ideas, false));
      b.append(head, bar);
      if (tab !== "approvals") { b.append(tabs.show(tab)); b.classList.remove("hidden"); if (aeTab && aeTab.isConnected) { try { aeTab.focus(); } catch (e) { /* gone */ } } return; }
    }
    const list = el("div", "ap-list");
    for (const it of items) {
      const row = el("div", "ap-item"), top = el("div", "ap-top");
      top.append(el("span", "ap-name", it.name));
      if (it.tool) top.append(el("span", "ap-tool", it.tool));
      if (it.risk === "read" || it.risk === "write" || it.risk === "destructive") top.append(el("span", "ap-risk ap-risk-" + it.risk, it.risk));
      top.append(el("span", "ap-wait", fmt(Date.now() - it.since)));
      if (window.ApprovalPlain) row.append(top, el("div", "ap-plain", window.ApprovalPlain.plain(it))); else row.append(top);
      row.append(el("div", "ap-act", it.action || it.needs));
      const btns = el("div", "ap-btns");
      if (it.answerable) {
        const mk = (label, cls, ans) => { const bt = el("button", cls, label); bt.disabled = busy || settling; bt.addEventListener("click", (ev) => { if (ev.isTrusted) decide([it], ans, "item"); }); return bt; };
        btns.append(mk(STR.yes, "ap-yes", "approve"), mk(STR.no, "ap-no", "deny"));
      } else {
        // v1.211.3: a row that cannot be answered here always has a way out: go to the agent, or dismiss this one row (view only, never an approval)
        btns.append(el("span", "ap-msg", STR.notYet));
        const op = el("button", "ap-no", "Open agent"); op.type = "button"; op.addEventListener("click", (ev) => { if (ev.isTrusted && window.api.approvalsOpenAgent) window.api.approvalsOpenAgent(it.agentPath).catch(() => null); });
        const ds = el("button", "ap-no", "Dismiss"); ds.type = "button"; ds.title = "Remove this row from the list (does not approve or deny anything)"; ds.addEventListener("click", (ev) => { if (!ev.isTrusted) return; dismissed.add(it.agentPath + "|" + it.since); items = items.filter((x) => x !== it); lastDraw = ""; draw(); });
        btns.append(op, ds);
      }
      const m = msgs.get(it.agentPath); if (m) btns.append(el("span", "ap-msg", m));
      row.append(btns); list.append(row);
    }
    if (asks) asks.render(list);
    const foot = el("div", "ap-foot");
    if (act.length) {
      const all = el("button", "ap-all", STR.all(act.length)); all.disabled = busy || settling; all.addEventListener("click", (ev) => { if (ev.isTrusted) decide(act, "approve", "all"); });
      const da = el("button", "ap-denyall", STR.denyAll); da.disabled = busy || settling; da.addEventListener("click", (ev) => { if (ev.isTrusted) decide(act, "deny", "all"); });
      foot.append(all, da);
    }
    if (WIN && !list.children.length) list.append(el("div", "ap-empty", "Nothing waiting"));
    if (WIN && tabs) b.append(list, foot, el("div", "ap-note", STR.note)); else b.append(head, list, foot, el("div", "ap-note", STR.note));
    b.classList.remove("hidden");
    if (window.ThyraAsks) window.ThyraAsks.restore(b.querySelector(".ap-list"), listScroll, b, focus);
    if (keepRid) { const again = Array.from(b.querySelectorAll(".ap-reply-in")).find((x) => x.dataset.rid === keepRid); if (again && !again.disabled) { again.focus(); try { again.setSelectionRange(keepSel[0], keepSel[1]); } catch (e) { /* not selectable */ } } }
  }
  async function decide(list, answer, via) {
    if (busy) return;
    busy = true; draw();
    const decisions = list.map((i) => ({ agentPath: i.agentPath, since: i.since, needs: i.needs, answer }));
    let r;
    try { r = await window.api.approvalsDecide(decisions, via); } catch (e) { r = { ok: false, error: e.message, results: [] }; }
    for (const d of decisions) msgs.delete(d.agentPath);
    if (!r || !r.ok) for (const d of decisions) msgs.set(d.agentPath, "Could not answer: " + ((r && r.error) || "unknown"));
    else for (const x of r.results) msgs.set(x.agentPath, x.ok ? (answer === "approve" ? "Approved" : "Denied") : "Not answered: " + x.reason);
    busy = false; await refresh();
    setTimeout(() => { msgs.clear(); lastDraw = ""; draw(); }, 6000);
  }
  async function refresh() {
    try { const r = await window.api.approvalsList(); items = r && r.ok ? r.items.filter((i) => i.answerable || !dismissed.has(i.agentPath + "|" + i.since)) : []; docked = !!(r && r.docked); } catch (e) { items = []; }
    if (asks) { try { await asks.refresh(); } catch (e) { /* asks are optional */ } }
    draw();
  }
  // the always-there entry point in the main window (v1.155.4): the THYRA tile in the SYSTEMS grid (src/renderer/leftpane.js picks it up
  // by data-system-nav); count badge + hot border when something waits; opens the dock window
  if (!WIN && window.api.approvalsWindow) {
    const chip = el("button", "thyra-nav"); chip.id = "approvals-chip"; chip.dataset.systemNav = "thyra";
    chip.title = "THYRA: open the approvals window (Ctrl+Alt+A): small, movable, can stay on top of everything";
    const nm = el("span", "iris-nav-name"); nm.append(el("span", "iris-nav-title", "THYRA"), el("span", "iris-nav-sub", "Approvals"));
    const badge = el("span", "iris-nav-badge hidden"); chip.append(nm, badge);
    chip.addEventListener("click", (ev) => { if (ev.isTrusted) window.api.approvalsWindow("open"); });
    const sb = document.getElementById("sidebar"); (sb || document.body).appendChild(chip);
    const upd = () => { const n = waiting(); badge.textContent = n ? String(n) : ""; badge.classList.toggle("hidden", !n); chip.classList.toggle("thyra-hot", n > 0); };
    const oldDraw = draw; draw = function () { oldDraw(); upd(); };
  }
  window.api.onApprovalsChanged(() => refresh());
  setInterval(() => { if (!document.hidden) refresh(); }, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  if (WIN && window.api.approvalsWindow) window.api.approvalsWindow("state").then((r) => { if (r) { onTop = !!r.onTop; collapsed = !!r.collapsed; } lastDraw = ""; draw(); }).catch(() => {});
  refresh();
})();
