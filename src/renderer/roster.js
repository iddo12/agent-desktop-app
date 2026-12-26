// Roster view (v1.216.0). Loaded on first click of the Roster entry (roster-nav.js), not at startup.
// Shows: the automatic-waking switch (ON/OFF = the OFF file), per-agent rows (state, last dispatcher decision, woken by Roster yes/no), the dispatcher's recent
// decisions, and one note box per agent. A note goes through main (channel roster-note): main wraps it with a fixed header and the fixed UNSEALED line and sends
// it through the same chat path as THYRA Ideas > Send to. A Roster note approves nothing; the switch cannot raise the limit.
// LIGHT/PRIVACY: textContent only; no polling (read on open, on Refresh and after a switch or send); nothing stays in the page when the view closes.
(function () {
  "use strict";
  const api = window.api && window.api.roster;
  if (!api) return;
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(label, cls, onClick) { const b = el("button", cls || "ro-btn", label); b.type = "button"; b.addEventListener("click", (ev) => { ev.preventDefault(); onClick(ev); }); return b; }
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
  const SEAL_NOTE = "Every note carries a fixed line saying it is UNSEALED: it is direction only and approves nothing that needs a card.";

  const view = el("div"); view.id = "roster-view"; view.className = "hidden";
  const headHost = el("div"), switchHost = el("div"), body = el("div", "ro-body");
  view.append(headHost, switchHost, body);
  document.getElementById("main-panel").appendChild(view);

  const S = { data: null, error: "", loading: false, busy: false };
  const drafts = new Map();     // folder -> unsent text (kept across a refresh, dropped on close)
  const notices = new Map();    // folder -> { ok, text } result of the last send
  let open = false, navEl = null;

  function paintHead() {
    headHost.textContent = "";
    const h = el("div", "ro-head");
    h.append(el("b", "ro-title", "Roster"), el("span", "ro-sub", "automatic waking of agents with open tasks"), el("span", "ro-sp"));
    const rb = btn(S.loading ? "Refreshing..." : "Refresh", "ro-btn ro-pri", () => refresh()); rb.disabled = !!S.loading;
    h.appendChild(rb); headHost.appendChild(h);
  }
  function paintSwitch() {
    switchHost.textContent = "";
    const st = S.data && S.data.status;
    const box = el("div", "ro-switch");
    if (!st) { box.appendChild(el("span", "ro-sub", S.error || "Loading...")); switchHost.appendChild(box); return; }
    box.appendChild(el("span", "ro-badge " + (st.on ? "ro-on" : "ro-off"), st.on ? "ON" : "OFF"));
    const used = st.cap == null ? "slots unknown" : (st.held.length + " of " + st.cap + " slots used" + (st.free != null ? ", " + st.free + " free" : ""));
    box.appendChild(el("span", "ro-sub", used + (st.held.length ? " (" + st.held.join(", ") + ")" : "")));
    box.appendChild(el("span", "ro-sp"));
    const sw = btn(S.busy ? "Working..." : (st.on ? "Turn OFF" : "Turn ON"), "ro-btn ro-pri", () => flip(!st.on)); sw.disabled = S.busy;
    sw.title = st.on ? "Creates the OFF file: Roster stops waking agents at its next tick." : "Removes the OFF file: Roster may wake agents again (limit unchanged).";
    box.appendChild(sw);
    if (st.last) box.appendChild(el("div", "ro-meta", "Last decision: " + (st.last.agent || "?") + " - " + (st.last.decision || "?") + (st.last.reason ? " (" + st.last.reason + ")" : "") + (st.last.at ? "  " + when(st.last.at) : "")));
    switchHost.appendChild(box);
  }
  function sendNote(a, ta, b, msg) {
    const text = ta.value;
    b.disabled = true; msg.textContent = "Sending..."; msg.className = "ro-msg";
    Promise.resolve(api.note(a.folder, text)).then((r) => {
      if (r && r.ok) { drafts.delete(a.folder); ta.value = ""; notices.set(a.folder, { ok: true, text: "Sent " + when(new Date().toISOString()) }); }
      else notices.set(a.folder, { ok: false, text: (r && r.error) || "Not sent." });
    }).catch(() => notices.set(a.folder, { ok: false, text: "Not sent." })).then(() => {
      b.disabled = false; const n = notices.get(a.folder);
      if (n) { msg.textContent = n.text; msg.className = "ro-msg " + (n.ok ? "ro-ok" : "ro-bad"); }
    });
  }
  // v1.216.1 tasks: BLOCKED badge on a blocked task and on the agent's header. textContent only.
  function taskList(a) {
    const t = a.tasks || { open: 0, blocked: 0, items: [] };
    const box = el("div", "ro-tasks");
    const head = el("div", "ro-meta", t.unknown ? "Tasks: not available right now" : "Open tasks: " + t.open + (t.blocked ? " (" + t.blocked + " blocked)" : ""));
    box.appendChild(head);
    for (const it of t.items) {
      const r = el("div", "ro-task");
      if (it.status === "blocked") r.appendChild(el("span", "ro-chip ro-blocked", "BLOCKED"));
      r.appendChild(el("span", "ro-task-title", it.title));
      if (it.needsIddo) r.appendChild(el("span", "ro-chip", "needs you"));
      box.appendChild(r);
    }
    if (t.open > t.items.length) box.appendChild(el("div", "ro-meta", "+ " + (t.open - t.items.length) + " more"));
    return box;
  }
  // v1.216.1 "Waiting on you": answered through the SAME sealed path as the THYRA cards (window.api.dockAskAnswer -> main dock-ask-answer -> answer-once.js ->
  // sealedAnswers.js). The button carries exactly the card that was drawn (ThyraAsks.shownOfRow); main re-reads the ask file and refuses on any difference.
  // Only a real click (isTrusted) answers; nothing is answered on a timer; a card without quick answers gets no button (answer it in THYRA).
  // v1.216.2 (QA F1): the card draws everything the answer is checked and sealed against (question, context, attachments, "goes to"). A card whose attachments
  // cannot be drawn here gets no buttons (open it in THYRA). (QA F2): buttons stay disabled for ThyraAsks.SETTLE_MS (1 s) after the card list changes, like THYRA.
  const cardBusy = new Set(), cardMsg = new Map();
  let changedAt = 0, settleTimer = null;
  const SETTLE = () => (window.ThyraAsks && window.ThyraAsks.SETTLE_MS) || 1000;
  const settling = () => Date.now() - changedAt < SETTLE();
  let cardBtns = [];
  function enableSettled() { for (const x of cardBtns) x.b.disabled = cardBusy.has(x.c.id) || settling(); }
  // v1.216.4: runs on EVERY body rebuild that drew card buttons (not only when the card key changes): rows above can grow, so a click aimed at one card could land on another
  function startSettle() {
    changedAt = Date.now();
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = setTimeout(() => { settleTimer = null; if (open) enableSettled(); }, SETTLE() + 100);   // v1.216.3: enable only, never rebuild the body (a note box being typed in keeps focus)
  }
  const canDrawAttach = (c) => !(c.attachments && c.attachments.length) || !!window.AskAttach;
  function answerCard(ev, c, label, msg) {
    if (!ev || ev.isTrusted !== true || cardBusy.has(c.id) || settling()) return null;
    const TA = window.ThyraAsks, send = window.api && window.api.dockAskAnswer;
    if (!TA || !send) { cardMsg.set(c.id, { ok: false, text: "Answering is not available here. Use THYRA." }); msg.textContent = cardMsg.get(c.id).text; return null; }
    cardBusy.add(c.id); msg.textContent = "Sending..."; msg.className = "ro-msg";
    return Promise.resolve().then(() => send({ id: c.id, label: label, shown: TA.shownOfRow(c) })).catch((e) => ({ ok: false, error: String((e && e.message) || e) })).then((r) => {
      cardBusy.delete(c.id);
      cardMsg.set(c.id, r && r.ok ? { ok: true, text: "Answered: " + label } : { ok: false, text: "Not answered: " + String((r && r.error) || "unknown error") });
      return refresh();
    });
  }
  function cardsBox(a) {
    const cs = a.cards || [];
    if (!cs.length) return null;
    const box = el("div", "ro-cards");
    box.appendChild(el("div", "ro-meta ro-wait", "Waiting on you: " + (a.cardsTotal || cs.length)));
    for (const c of cs) {
      const card = el("div", "ro-card");
      const seq = window.ThyraAsks && c.seq ? window.ThyraAsks.seqText(c.seq) : "";
      const qEl = el("div", "ro-card-q", (seq ? seq + "  " : "") + String(c.question || "")); qEl.setAttribute("dir", "auto"); card.appendChild(qEl);   // v1.216.4: the FULL question (what is sealed as shown)
      if (c.context) card.appendChild(el("div", "ro-card-ctx", String(c.context)));
      if (c.alsoTo && c.alsoTo.length) card.appendChild(el("div", "ro-meta", "Your answer goes to " + [c.agent].concat(c.alsoTo).join(", ") + "."));
      let drawable = canDrawAttach(c);
      if (c.attachments && c.attachments.length && window.AskAttach) { try { card.appendChild(window.AskAttach.render({ api: window.api, askId: c.id, attachments: c.attachments, el: el })); } catch (e) { drawable = false; } }
      // v1.216.4: what THYRA does for these cards: a command card shows the command and is run in THYRA, a card without chat has no buttons; none gets Yes/No here
      const special = !!(c.command || c.commandBad || c.chat === false);
      if (c.commandBad) card.appendChild(el("div", "ro-msg ro-bad", "The command on this card was hidden (not plain ASCII). Ask the agent to resend it."));
      if (c.command) { card.appendChild(el("div", "ro-meta", (c.shell === "admin" ? "Run in Administrator PowerShell" : "Run in PowerShell") + ":")); card.appendChild(el("pre", "ro-card-cmd", c.command)); }
      if (c.maybeAnswered) card.appendChild(el("div", "ro-meta", "You messaged " + c.agent + " after this was asked. Answered already?"));
      const msg = el("span", "ro-msg"); const m = cardMsg.get(c.id); if (m) { msg.textContent = m.text; msg.classList.add(m.ok ? "ro-ok" : "ro-bad"); }
      const act = el("div", "ro-act");
      const quick = drawable && !special ? c.quick : [];
      for (const q of quick) { const b = btn(q, "ro-btn" + (q === c.recommend ? " ro-pri" : ""), (ev) => answerCard(ev, c, q, msg)); b.disabled = cardBusy.has(c.id) || settling(); cardBtns.push({ b: b, c: c }); act.appendChild(b); }
      if (special) act.appendChild(el("span", "ro-msg", c.chat === false ? "This agent has no chat: open it in THYRA." : "Command card: open it in THYRA."));
      else if (!drawable) act.appendChild(el("span", "ro-msg", "Attachments cannot be shown here: open it in THYRA."));
      else if (!c.quick.length) act.appendChild(el("span", "ro-msg", "No quick answers: open it in THYRA."));
      act.appendChild(msg); card.appendChild(act); box.appendChild(card);
    }
    if (a.cardsTotal > cs.length) box.appendChild(el("div", "ro-meta", "+ " + (a.cardsTotal - cs.length) + " more in THYRA"));
    return box;
  }
  function agentRow(a) {
    const r = el("div", "ro-row"); r.setAttribute("role", "listitem");
    const top = el("div", "ro-row-top");
    const nm = el("b", "ro-name", a.display); nm.title = a.folder;
    top.append(nm, el("span", "ro-chip" + (a.wokenByRoster ? " ro-chip-on" : ""), a.state), el("span", "ro-chip", "woken by Roster: " + (a.wokenByRoster ? "yes" : "no")));
    const last = el("div", "ro-meta", a.last ? "Last decision: " + a.last.decision + (a.last.reason ? " (" + a.last.reason + ")" : "") + (a.last.at ? "  " + when(a.last.at) : "") : "Last decision: none");
    const ta = el("textarea", "ro-note"); ta.rows = 2; ta.maxLength = 1500; ta.placeholder = "Note to " + a.display + " (direction only, approves nothing)"; ta.setAttribute("aria-label", "Note to " + a.display);
    ta.value = drafts.get(a.folder) || ""; ta.addEventListener("input", () => { drafts.set(a.folder, ta.value); });
    const msg = el("span", "ro-msg"); const n = notices.get(a.folder); if (n) { msg.textContent = n.text; msg.classList.add(n.ok ? "ro-ok" : "ro-bad"); }
    const send = btn("Send note", "ro-btn", () => sendNote(a, ta, send, msg));
    const act = el("div", "ro-act"); act.append(send, msg);
    if (a.tasks && a.tasks.blocked) top.appendChild(el("span", "ro-chip ro-blocked", "BLOCKED " + a.tasks.blocked));
    const cb = cardsBox(a);
    r.append(top, last);
    if (cb) r.appendChild(cb);
    r.append(taskList(a), ta, act);
    return r;
  }
  function paintBody() {
    body.textContent = ""; cardBtns = [];
    if (!S.data) { body.appendChild(el("p", "ro-text", S.loading ? "Loading..." : (S.error || ""))); return; }
    startSettle();   // v1.216.4: every rebuild restarts the 1 s guard; buttons drawn below start disabled
    body.appendChild(el("h3", "ro-h", "Agents"));
    const list = el("div", "ro-list"); list.setAttribute("role", "list");
    if (!S.data.agents.length) list.appendChild(el("p", "ro-text", "No agents in the list."));
    for (const a of S.data.agents) list.appendChild(agentRow(a));
    body.appendChild(list);
    body.appendChild(el("h3", "ro-h", "Recent dispatcher decisions"));
    const rec = el("div", "ro-list");
    if (!S.data.recent.length) rec.appendChild(el("p", "ro-text", "No decisions logged yet."));
    for (const d of S.data.recent) {
      const r = el("div", "ro-dec");
      r.append(el("span", "ro-when", when(d.at)), el("b", "ro-name", d.agent), el("span", "ro-chip", d.decision), el("span", "ro-sub", d.reason + (d.tasks.length ? " [" + d.tasks.join(", ") + "]" : "")));
      rec.appendChild(r);
    }
    body.appendChild(rec);
    body.appendChild(el("p", "ro-foot", SEAL_NOTE));
  }
  function render() { paintHead(); paintSwitch(); paintBody(); }

  function refresh() {
    if (S.loading) return Promise.resolve();
    S.loading = true; paintHead();
    return Promise.resolve(api.view()).then((r) => { if (r && r.ok) { S.data = r; S.error = ""; } else { S.data = null; S.error = (r && r.error) || "Could not read Roster."; } })
      .catch(() => { S.data = null; S.error = "Could not read Roster."; }).then(() => { S.loading = false; if (open) render(); });
  }
  function flip(on) {
    if (S.busy) return;
    S.busy = true; paintSwitch();
    Promise.resolve(api.set(on)).catch(() => null).then(() => { S.busy = false; return refresh(); });
  }

  const onDocKey = (e) => { if (e.key === "Escape" && !(e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.isContentEditable))) close(); };
  function openView() {
    if (open) return;
    open = true; document.body.classList.add("roster-open"); view.classList.remove("hidden");
    if (navEl) navEl.classList.add("active");
    document.addEventListener("keydown", onDocKey);
    render(); refresh();
  }
  function close() {
    if (!open) return;
    open = false; document.removeEventListener("keydown", onDocKey);
    document.body.classList.remove("roster-open"); view.classList.add("hidden");
    if (navEl) navEl.classList.remove("active");
    S.data = null; S.error = ""; changedAt = 0; if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; } drafts.clear(); notices.clear(); cardMsg.clear(); cardBusy.clear();
    headHost.textContent = ""; switchHost.textContent = ""; body.textContent = "";
  }
  window.rosterView = { toggle(nav) { if (nav) navEl = nav; open ? close() : openView(); }, close };
})();
