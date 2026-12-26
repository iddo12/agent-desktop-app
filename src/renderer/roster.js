// Roster view (v1.217.0, the approved "B2" design). Loaded on first click of the Roster entry (roster-nav.js), not at startup.
// Shows: six count tiles, the slots (who is working), who is next, the ranked queue and one selected agent with what waits on the owner. Every number
// comes from main ("roster-view"); a number with no source is shown as "-", never made up.
// Writes: the ON/OFF switch; a note through main (channel roster-note: fixed header + fixed UNSEALED line, approves nothing); and card answers ONLY
// through the existing sealed card path (window.api.dockAskAnswer / dockAskReply). There is no Roster answer channel.
// LIGHT/PRIVACY: textContent only; no polling (read on open, on Refresh and after a switch or send); nothing stays in the page when the view closes.
(function () {
  "use strict";
  const api = window.api && window.api.roster;
  if (!api) return;
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function add(parent) { for (let i = 1; i < arguments.length; i++) if (arguments[i]) parent.appendChild(arguments[i]); return parent; }
  function box(cls, ...kids) { return add(el("div", cls), ...kids); }
  function btn(label, cls, onClick) { const b = el("button", cls || "ro-btn", label); b.type = "button"; b.addEventListener("click", (ev) => { ev.preventDefault(); onClick(ev); }); return b; }
  const when = (iso) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }); };
  const SEAL_NOTE = "Every note carries a fixed line saying it is UNSEALED: it is direction only and approves nothing that needs a card.";
  const NOTE_MAX = 1200;   // main refuses over 1500; the rest is the task reference

  const view = el("div"); view.id = "roster-view"; view.className = "hidden";
  const headHost = el("div"), body = el("div", "ro-body");
  view.append(headHost, body);
  document.getElementById("main-panel").appendChild(view);

  const S = { data: null, error: "", loading: false, busy: false, sel: "", switchErr: "" };
  const NO_TASKS = "Tasks are not available right now.";
  const drafts = new Map();     // key -> unsent text (kept across a rebuild, dropped on close)
  const notices = new Map();    // key -> { ok, text } result of the last send
  const shown = new Map();      // folder|section -> how many items are listed
  const typing = new Set();     // keys whose text box is open
  let open = false, navEl = null;

  // ---- numbers and small parts ----
  const T = (a) => a.tasks || { open: 0, blocked: 0, items: [] };
  const num = (a, k) => Number(T(a)[k]) || 0;
  const running = (a) => a.live === "busy" || a.live === "shell";
  const holds = (a) => !!a.wokenByRoster && a.live !== "idle" && a.live !== "" && !running(a);
  const cardsN = (a) => a.cardsTotal || (a.cards || []).length;
  const top = (a) => (T(a).readyItems && T(a).readyItems[0] ? T(a).readyItems[0].title : "");
  const hasBar = (a) => num(a, "ready") + num(a, "you") + num(a, "blocked") + num(a, "done") > 0;
  function bar(a) {
    if (T(a).unknown || !hasBar(a)) return null;
    const b = el("div", "ro-bar"); b.setAttribute("aria-hidden", "true");
    for (const [k, c] of [["ready", "rdy"], ["you", "you"], ["blocked", "blk"], ["done", "done"]]) {
      if (!num(a, k)) continue;
      const i = el("i", "ro-c-" + c); if (i.style) i.style.flexGrow = String(num(a, k)); b.appendChild(i);
    }
    return b;
  }
  const tag = (cls, text) => el("span", "ro-tag ro-c-" + cls, text);
  function tags(a) {
    if (T(a).unknown) return box("ro-tags", el("span", "ro-mut", "Tasks: not available right now"));
    const b = box("ro-tags", tag("rdy", num(a, "ready") + " ready"), tag("you", num(a, "you") + " need you"), tag("blk", num(a, "blocked") + " blocked"), tag("done", "\u2713 " + num(a, "done") + " done (" + num(a, "donePrev") + ")"));
    if (cardsN(a)) b.appendChild(tag("you", cardsN(a) + (cardsN(a) === 1 ? " card" : " cards") + " to answer"));
    return b;
  }
  function chip(a) {
    if (running(a)) return tag("run", "\u25B6 running");
    if (holds(a)) return tag("run", "paused, holds a slot");
    if (T(a).unknown) return el("span", "ro-tag ro-c-idle", "tasks unknown");
    if (num(a, "ready")) return tag("rdy", "\u25CF ready");
    if (num(a, "blocked")) return tag("blk", "\u23F8 blocked");
    return el("span", "ro-tag ro-c-idle", "no ready work");
  }
  // the dispatcher's own order: top priority, then longest since Roster woke it, then name (dispatcher.py choose)
  const queue = (agents) => agents.filter((a) => !running(a) && !holds(a) && num(a, "ready"))
    .sort((x, y) => (x.neverWake ? 1 : 0) - (y.neverWake ? 1 : 0) || (num(x, "topPriority") || 9) - (num(y, "topPriority") || 9) || String((x.last && x.last.at) || "").localeCompare(String((y.last && y.last.at) || "")) || String(x.display).localeCompare(String(y.display)));
  const selected = () => {
    const ag = (S.data && S.data.agents) || [];
    const q = queue(ag);   // default: whoever is "1st in line", as the Starting next tiles rank it
    return ag.find((a) => a.folder === S.sel) || q.find((a) => !a.neverWake && a.live === "idle") || q[0] || ag.find((a) => cardsN(a)) || ag[0] || null;
  };
  function select(a) {
    S.sel = a.folder; paintBody();
    const side = sideEl;
    if (side && side.scrollIntoView && view.clientWidth && view.clientWidth < 960) side.scrollIntoView({ block: "start" });
  }

  // ---- header: the switch ----
  function paintHead() {
    headHost.textContent = "";
    const h = box("ro-head", el("span", "ro-logo", "R"), el("b", "ro-title", "ROSTER"));
    const st = S.data && S.data.status;
    if (st) {
      h.appendChild(el("span", "ro-badge " + (st.on ? "ro-on" : "ro-off"), st.on ? "ON" : "OFF"));
      const sw = btn(S.busy ? "Working..." : (st.on ? "Turn OFF" : "Turn ON"), "ro-btn", () => flip(!st.on)); sw.disabled = S.busy;
      sw.title = st.on ? "Creates the OFF file: Roster stops waking agents at its next tick." : "Removes the OFF file: Roster may wake agents again (limit unchanged).";
      h.appendChild(sw);
      if (S.switchErr) { const er = el("span", "ro-msg ro-bad", S.switchErr); er.setAttribute("role", "alert"); h.appendChild(er); }
      h.appendChild(el("span", "ro-mut ro-last", st.last ? "Last check: " + (st.last.agent && st.last.agent !== "*" ? st.last.agent + " - " : "") + (st.last.decision || "?") + (st.last.reason ? " (" + st.last.reason + ")" : "") + (st.last.at ? "  " + when(st.last.at) : "") : "No check logged yet"));
    } else h.appendChild(el("span", "ro-mut", S.error || "Loading..."));
    h.appendChild(el("span", "ro-sp"));
    const rb = btn(S.loading ? "Refreshing..." : "Refresh", "ro-btn", () => refresh()); rb.disabled = !!S.loading;
    h.appendChild(rb); headHost.appendChild(h);
  }

  // ---- notes (UNSEALED) ----
  const sending = new Set();   // by draft key: a rebuild draws new buttons, which must not send the same note again
  function sendNote(a, key, text, ta, b, msg) {
    if (sending.has(key)) return;
    sending.add(key); b.disabled = true; msg.textContent = "Sending..."; msg.className = "ro-msg";
    Promise.resolve(api.note(a.folder, text)).then((r) => {
      if (r && r.ok) { drafts.delete(key); if (ta) ta.value = ""; notices.set(key, { ok: true, text: "Sent " + when(new Date().toISOString()) }); }
      else notices.set(key, { ok: false, text: (r && r.error) || "Not sent." });
    }).catch(() => notices.set(key, { ok: false, text: "Not sent." })).then(() => {
      sending.delete(key); b.disabled = false; showNotice(msg, key);
      if (b.isConnected === false) paintBody();
    });
  }
  function showNotice(msg, key) { const n = notices.get(key); if (n) { msg.textContent = n.text; msg.className = "ro-msg " + (n.ok ? "ro-ok" : "ro-bad"); } }
  function textBox(key, placeholder, max) {
    const ta = el("textarea", "ro-note"); ta.rows = 2; ta.maxLength = max; ta.placeholder = placeholder; ta.setAttribute("aria-label", placeholder);
    ta.value = drafts.get(key) || ""; ta.addEventListener("input", () => { drafts.set(key, ta.value); });
    return ta;
  }
  const openBox = (key) => { if (typing.has(key)) typing.delete(key); else typing.add(key); paintBody(); };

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
  function cardEl(c) {
      const card = el("div", "ro-card");
      const seq = window.ThyraAsks && c.seq ? window.ThyraAsks.seqText(c.seq) : "";
      const qEl = el("div", "ro-card-q", (seq ? seq + "  " : "") + String(c.question || "")); qEl.setAttribute("dir", "auto"); card.appendChild(qEl);   // v1.216.4: the FULL question (what is sealed as shown)
      if (c.context) { const cx = el("div", "ro-card-ctx", String(c.context)); cx.setAttribute("dir", "auto"); card.appendChild(cx); }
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
      // an asker's own "4 Talk to me" beside the automatic "Talk to me": show the built-in one only (as THYRA does)
      const bare = c.quick.some((q) => String(q).toLowerCase() === "talk to me");
      const quick = drawable && !special ? c.quick.filter((q) => !(bare && String(q).toLowerCase() !== "talk to me" && /^\s*(?:\d{1,2}|[a-d])\s*[.):=-]?\s+talk to me[.!]?\s*$/i.test(q))) : [];
      for (const q of quick) { const b = btn(q, "ro-btn" + (q === c.recommend ? " ro-pri" : ""), (ev) => answerCard(ev, c, q, msg)); b.disabled = cardBusy.has(c.id) || settling(); cardBtns.push({ b: b, c: c }); act.appendChild(b); }
      const key = "card:" + c.id, canReply = drawable && !special && !!(window.api && window.api.dockAskReply);
      if (canReply) act.appendChild(btn("Answer", "ro-btn", () => openBox(key)));
      if (special) act.appendChild(el("span", "ro-msg", c.chat === false ? "This agent has no chat: open it in THYRA." : "Command card: open it in THYRA."));
      else if (!drawable) act.appendChild(el("span", "ro-msg", "Attachments cannot be shown here: open it in THYRA."));
      else if (!c.quick.length && !canReply) act.appendChild(el("span", "ro-msg", "No quick answers: open it in THYRA."));
      act.appendChild(msg); card.appendChild(act);
      if (canReply && typing.has(key)) {
        const ta = textBox(key, "Your answer to " + c.agent, 600);
        const send = btn("Send answer (closes the card)", "ro-btn ro-pri", (ev) => replyCard(ev, c, ta, msg)); send.disabled = cardBusy.has(c.id) || settling(); cardBtns.push({ b: send, c: c });
        add(card, ta, box("ro-act", send));
      }
      return card;
  }
  // free text on a card: the same sealed path as THYRA's reply box (dockAskReply -> main "dock-ask-reply"), with the text of the card that was drawn
  function replyCard(ev, c, ta, msg) {
    if (!ev || ev.isTrusted !== true || cardBusy.has(c.id) || settling()) return null;
    const TA = window.ThyraAsks, send = window.api && window.api.dockAskReply, text = String(ta.value || "").trim();
    if (!TA || !send) return null;
    if (!text) { msg.textContent = "Type something first"; msg.className = "ro-msg ro-bad"; return null; }
    cardBusy.add(c.id); msg.textContent = "Sending..."; msg.className = "ro-msg";
    return Promise.resolve().then(() => send({ id: c.id, text: text, keep: false, shown: TA.shownOfRow(c) })).catch((e) => ({ ok: false, error: String((e && e.message) || e) })).then((r) => {
      cardBusy.delete(c.id);
      if (r && r.ok) { drafts.delete("card:" + c.id); typing.delete("card:" + c.id); }
      cardMsg.set(c.id, r && r.ok ? { ok: true, text: "Sent" } : { ok: false, text: "Not answered: " + String((r && r.error) || "unknown error") });
      return refresh();
    });
  }

  // ---- one task line with its buttons. None of these answers a card: they send the owner's words as an UNSEALED note ----
  function taskItem(a, it, kind) {
    const li = el("li", "ro-item");
    li.appendChild(el("div", "ro-item-t", it.title));
    if (kind !== "you" && kind !== "blk") return li;
    const key = a.folder + "|" + kind + "|" + it.id, ref = 'About task ' + it.id + ' ("' + it.title + '")';
    const msg = el("span", "ro-msg"); showNotice(msg, key);
    const tell = btn(kind === "you" ? "Answer" : "Tell the agent", "ro-btn", () => openBox(key));
    const put = btn("Put on THYRA", "ro-btn", (ev) => { if (ev && ev.isTrusted === true && !put.disabled) sendNote(a, key, ref + ": please put it on THYRA as a card, with the question and buttons.", null, put, msg); });
    put.disabled = sending.has(key);
    put.title = "Asks the agent to open a THYRA card for this task (an unsealed note)";
    add(li, box("ro-act", tell, put, msg));
    if (typing.has(key)) {
      const ta = textBox(key, kind === "you" ? "Your answer (sent as an unsealed note)" : "How should the agent get past this?", NOTE_MAX);
      const send = btn("Send", "ro-btn ro-pri", (ev) => { const x = ta.value.trim(); if (ev && ev.isTrusted === true && x) sendNote(a, key, ref + ":\n" + x, ta, send, msg); });
      send.disabled = sending.has(key);
      add(li, ta, box("ro-act", send));
    }
    return li;
  }
  function section(a, kind, title, items, total, first, empty, lead) {
    const id = a.folder + "|" + kind, n = shown.get(id) || first, all = items || [];
    if (T(a).unknown) return box("ro-sec", el("h3", "ro-sec-h ro-c-" + (kind === "open" ? "rdy" : kind), title + " (-)"), el("div", "ro-mut", NO_TASKS));
    const s = box("ro-sec", el("h3", "ro-sec-h ro-c-" + (kind === "open" ? "rdy" : kind), title + " (" + total + ")"), lead);
    if (all.length) { const ul = el("ul", "ro-ul"); for (const it of all.slice(0, n)) ul.appendChild(taskItem(a, it, kind)); s.appendChild(ul); }
    else if (empty) s.appendChild(el("div", "ro-mut", empty));
    if (all.length > n) s.appendChild(btn("Show " + Math.min(45, all.length - n) + " more (" + (total - n) + " left)", "ro-btn ro-more", () => { shown.set(id, n + 45); paintBody(); }));
    else if (total > all.length) s.appendChild(el("div", "ro-mut", "+ " + (total - all.length) + " more in the task list"));
    return s;
  }
  function sidePanel(a) {
    const t = T(a), side = box("ro-side", box("ro-side-h", el("h3", "ro-side-n", a.display), chip(a)));
    add(side, bar(a), tags(a));
    side.appendChild(el("div", "ro-mut", a.weekPct == null ? "Week used: no reading for this agent" : "Week used: " + (a.weekPct < 0.1 ? "under 0.1" : a.weekPct.toFixed(1)) + "%"));
    side.appendChild(el("div", "ro-mut", (a.wokenByRoster ? "Woken by Roster, holds a slot. " : "") + (a.neverWake ? "Roster never wakes this agent. " : "") + (a.last ? "Last decision: " + a.last.decision + (a.last.reason ? " (" + a.last.reason + ")" : "") + (a.last.at ? "  " + when(a.last.at) : "") : "Last decision: none")));

    const cs = a.cards || [];
    const you = box("ro-sec", el("h3", "ro-sec-h ro-c-you", "Waiting on you (" + (t.unknown ? "-" : num(a, "you")) + (cardsN(a) ? " tasks, " + cardsN(a) + (cardsN(a) === 1 ? " card" : " cards") : "") + ")"));
    for (const c of cs) you.appendChild(cardEl(c));
    if (cardsN(a) > cs.length) you.appendChild(el("div", "ro-mut", "+ " + (cardsN(a) - cs.length) + " more cards in THYRA"));
    side.appendChild(you);
    if (!S.data.cardsKnown) you.appendChild(el("div", "ro-mut", "Cards are not available right now."));
    if (t.unknown) you.appendChild(el("div", "ro-mut", NO_TASKS));
    if (num(a, "you")) {
      const sub = section(a, "you", "Tasks that need you", t.youItems, num(a, "you"), 5, "", el("div", "ro-mut ro-small", "Yes / No buttons appear only on a card an agent asked. For a task without a card, your answer goes as an unsealed note."));
      side.appendChild(sub);
    } else if (!cs.length && !t.unknown && S.data.cardsKnown) you.appendChild(el("div", "ro-mut", "Nothing waits on you."));

    side.appendChild(section(a, "blk", "Blocked", t.blockedItems, num(a, "blocked"), 5, "Nothing blocked."));
    side.appendChild(section(a, "open", "Open, in order", t.readyItems, num(a, "ready"), 3, "Nothing ready: the list is thin."));
    side.appendChild(section(a, "done", "Finished, last 7 days", t.doneItems, num(a, "done"), 3, "Nothing yet."));

    const key = a.folder, ta = textBox(key, "Note to " + a.display + " (direction only, approves nothing)", 1500);
    const msg = el("span", "ro-msg"); showNotice(msg, key);
    const send = btn("Send note", "ro-btn", () => sendNote(a, key, ta.value, ta, send, msg));
    send.disabled = sending.has(key);
    side.appendChild(box("ro-sec", ta, box("ro-act", send, msg)));
    return side;
  }

  // ---- the tiles ----
  function kpi(cls, value, label) { return box("ro-kpi ro-c-" + cls, el("strong", null, String(value)), el("span", null, label)); }
  function kpis(d) {
    const known = d.tasksKnown, sum = (k) => (known ? d.agents.reduce((n, a) => n + num(a, k), 0) : "-");
    const cards = d.cardsKnown ? d.agents.reduce((n, a) => n + cardsN(a), 0) : null;
    const w = d.week, used = w ? Math.round(w.usedPct) : null;
    const wk = kpi("wk", w ? used + "%" : "-", w ? "of the week used" + (w.resetsAt ? " \u00B7 resets " + new Date(w.resetsAt).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "") : "week used: no reading");
    if (w) { const m = box("ro-meter", el("i")); m.setAttribute("aria-hidden", "true"); if (m.children[0].style) m.children[0].style.width = Math.max(0, Math.min(100, w.usedPct)) + "%"; wk.appendChild(m); }
    return box("ro-kpis",
      kpi("run", d.liveKnown ? d.agents.filter(running).length : "-", d.liveKnown ? "running now" : "running now: not readable"),
      kpi("rdy", sum("ready"), "tasks ready, none need you"),
      kpi("you", sum("you"), "waiting on you" + (cards ? " \u00B7 " + cards + (cards === 1 ? " card" : " cards") + " to answer" : "")),
      kpi("blk", sum("blocked"), "blocked"),
      kpi("done", sum("done"), "finished in the last 7 days" + (known ? " (week before: " + sum("donePrev") + ")" : "")),
      wk);
  }
  const legend = () => box("ro-legend", tag("run", "\u25B6 Running now (green)"), tag("rdy", "\u25CF Ready to start (blue)"), tag("you", "\u270B Needs you (amber)"), tag("blk", "\u23F8 Blocked (red)"), tag("done", "\u2713 Done, 7 days (purple)"));

  function slotTile(a) {
    const t = btn("", "ro-slot" + (running(a) ? "" : " ro-slot-wait"), () => select(a));
    add(t, box("ro-slot-hd", el("strong", null, a.display), el("span", null, running(a) ? "\u25B6 running" : "paused")),
      box("ro-slot-bd", el("div", "ro-slot-p", T(a).unknown ? NO_TASKS : (T(a).working || "In a chat or a job with no open task")), bar(a), tags(a)));
    return t;
  }
  function slots(d) {
    const act = d.agents.filter((a) => running(a) || holds(a));
    const held = d.agents.filter((a) => a.wokenByRoster && a.live !== "idle" && a.live !== "").length;
    const g = el("div", "ro-slots");
    for (const a of act) g.appendChild(slotTile(a));
    if (!d.liveKnown) {   // unknown is shown as unknown, never as free slots
      g.appendChild(box("ro-slot ro-free", el("strong", null, "Slots: -"), el("p", null, "Cannot tell which slots are held: the session list is not readable."),
        d.status && !d.status.on ? el("p", null, "Automatic waking is OFF.") : null));
      return g;
    }
    const free = d.limit == null ? null : Math.max(0, d.limit - held);
    g.appendChild(box("ro-slot ro-free", el("strong", null, free === 0 ? "No free slot" : (free == null ? "Free slot" : (free === 1 ? "Free slot" : free + " free slots"))),
      el("p", null, d.limit == null ? "How many Roster may wake at once is not set." : "Roster may wake " + d.limit + " at once and holds " + held + " now. Agents you started yourself do not count."),
      d.status && !d.status.on ? el("p", null, "Automatic waking is OFF.") : null));
    return g;
  }
  function starting(d) {
    const g = el("div", "ro-next");
    const can = queue(d.agents).filter((a) => !a.neverWake && a.live === "idle").slice(0, 4);
    can.forEach((a, i) => { const t = btn("", "ro-nx", () => select(a)); add(t, el("strong", null, ["1st", "2nd", "3rd", "4th"][i] + " in line"), el("b", null, a.display), el("span", "ro-one", top(a))); g.appendChild(t); });
    if (!can.length) g.appendChild(el("div", "ro-mut", !d.tasksKnown ? NO_TASKS : (d.liveKnown ? "No agent with ready work has an idle chat right now." : "Cannot tell who is idle: the session list is not readable.")));
    return g;
  }
  function queueRow(a, i, sel) {
    const r = btn("", "ro-q" + (i ? "" : " ro-q-off"), () => select(a)); r.setAttribute("aria-pressed", a === sel ? "true" : "false");
    const first = box("ro-q-t", el("b", null, a.display), el("span", "ro-mut", " \u00B7 " + (T(a).unknown ? "tasks unknown" : num(a, "ready") + " ready") + (a.neverWake ? " \u00B7 not woken by Roster" : "")));
    add(r, el("i", "ro-q-n", i ? String(i) : "\u00B7"), box("ro-q-b", first, el("div", "ro-one", top(a)), bar(a), tags(a)));
    return r;
  }
  let sideEl = null;
  function paintBody() {
    const y = body.scrollTop;
    body.textContent = ""; cardBtns = []; sideEl = null;
    if (!S.data) { body.appendChild(el("p", "ro-mut", S.loading ? "Loading..." : (S.error || ""))); return; }
    startSettle();   // v1.216.4: every rebuild restarts the 1 s guard; buttons drawn below start disabled
    const d = S.data, main = el("div", "ro-main");
    add(main, kpis(d), legend(), el("h2", "ro-h", "Slots"), slots(d), el("h2", "ro-h", "Starting next"), starting(d),
      el("p", "ro-how", "How a slot works: Roster checks every 5 minutes and wakes at most one agent per check, with up to 3 tasks. Only an agent with an open chat that has been idle for 15 minutes is woken. There is no start time: a turn ends when it ends."));
    const sel = selected(), q = queue(d.agents), list = el("div", "ro-queue");
    q.forEach((a, i) => list.appendChild(queueRow(a, a.neverWake ? 0 : i + 1, sel)));   // never-wake agents sort last and get no rank
    if (!q.length) list.appendChild(el("p", "ro-mut ro-pad", !d.tasksKnown ? NO_TASKS : (d.agents.length ? "No idle agent has ready work." : "No agents in the list.")));
    const left = box("ro-col", el("h2", "ro-h", "Next up"), list, el("p", "ro-mut", "Order: top priority first, then the agent Roster has not woken for longest."));
    const rest = d.agents.filter((a) => !running(a) && !holds(a) && !num(a, "ready")).sort((x, y2) => cardsN(y2) - cardsN(x) || num(y2, "you") - num(x, "you") || String(x.display).localeCompare(String(y2.display)));
    if (rest.length) { const other = el("div", "ro-queue"); for (const a of rest) other.appendChild(queueRow(a, 0, sel)); add(left, el("h2", "ro-h", (d.tasksKnown ? "Nothing ready (" : "All agents (") + rest.length + ")"), other); }
    const cols = box("ro-cols", left);
    if (sel) { sideEl = box("ro-col", el("h2", "ro-h", "Selected agent"), sidePanel(sel)); cols.appendChild(sideEl); }
    main.appendChild(cols);
    const det = box("ro-details-w"), dl = el("details", "ro-details");
    dl.appendChild(el("summary", "ro-h", "Recent dispatcher decisions"));
    if (!d.recent.length) dl.appendChild(el("p", "ro-mut", "No decisions logged yet."));
    for (const x of d.recent) dl.appendChild(box("ro-dec", el("span", "ro-mut", when(x.at)), el("b", null, x.agent), el("span", "ro-tag ro-c-idle", x.decision), el("span", "ro-mut", x.reason + (x.tasks.length ? " [" + x.tasks.join(", ") + "]" : ""))));
    det.appendChild(dl);
    add(main, det, el("p", "ro-mut", SEAL_NOTE));
    body.appendChild(main);
    body.scrollTop = y;
  }
  function render() { paintHead(); paintBody(); }

  function refresh() {
    if (S.loading) return Promise.resolve();
    S.loading = true; paintHead();
    return Promise.resolve(api.view()).then((r) => { if (r && r.ok) { S.data = r; S.error = ""; } else { S.data = null; S.error = (r && r.error) || "Could not read Roster."; } })
      .catch(() => { S.data = null; S.error = "Could not read Roster."; }).then(() => { S.loading = false; if (open) render(); });
  }
  function flip(on) {
    if (S.busy) return;
    S.busy = true; S.switchErr = ""; paintHead();
    const failed = (why) => { S.switchErr = "Could not turn Roster " + (on ? "ON" : "OFF") + (why ? ": " + why : "") + "."; };
    Promise.resolve().then(() => api.set(on)).then((r) => { if (!r || !r.ok || r.on !== on) failed(r && r.error); }, (e) => failed(String((e && e.message) || e)))
      .then(() => { S.busy = false; return refresh(); });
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
    S.data = null; S.error = ""; changedAt = 0; if (settleTimer) { clearTimeout(settleTimer); settleTimer = null; } drafts.clear(); notices.clear(); shown.clear(); typing.clear(); cardMsg.clear(); cardBusy.clear(); S.switchErr = ""; S.sel = ""; sideEl = null;
    headHost.textContent = ""; body.textContent = "";
  }
  window.rosterView = { toggle(nav) { if (nav) navEl = nav; open ? close() : openView(); }, close };
})();
