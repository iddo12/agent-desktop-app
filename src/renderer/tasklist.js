// Task List view (Option A of the UI-UX mockup: one list grouped by what needs attention, agent filter, big counts, Live dot,
// "Clear finished" with a 10 s Undo). All text is set with textContent (agents write the task text). Rules live in src/tasklist/.
(function () {
  "use strict";
  const api = window.api && window.api.tasklist;
  if (!api) return;
  const G = [["needs_you", "⚠ Needs you", "Needs you"], ["stuck", "◼ Stuck", "Stuck"], ["working", "▶ Working on it", "Working"], ["not_started", "○ Not started", "Not started"], ["finished", "✓ Finished", "Finished"]];
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // The standalone Task List app runs this same file: it sets window.TASKLIST_STANDALONE (no Escape-to-close) and may add ?compact=1 (second-monitor layout).
  const standalone = !!window.TASKLIST_STANDALONE;
  const view = el("div"); view.id = "tasklist-view"; view.className = "hidden" + (/[?&]compact=1\b/.test(String(location.search)) ? " tl-compact" : "");
  const head = el("div", "tl-head"), stats = el("div", "tl-stats"), body = el("div", "tl-body"), undoBar = el("div", "tl-undo hidden");
  undoBar.setAttribute("role", "status");
  view.append(head, stats, body, undoBar);
  // The "Options" drop-down is built once and only updated by render(): a new <details> on every refresh would close it (and drop keyboard focus).
  const opts = el("details", "tl-opts"), lab = el("label", "tl-auto"), cb = el("input"), labText = el("span"); cb.type = "checkbox";
  lab.append(cb, labText); opts.append(el("summary", "", "Options"), lab);
  lab.title = "When on, an agent that fills its memory and restarts goes straight on to its next task without waiting for you. Tasks that need you are skipped.";
  document.getElementById("main-panel").appendChild(view);

  const S = { data: null, agent: "all", err: "", live: false, lastAt: 0, busy: false, undoTimer: null, undoAgent: null, show: {} };
  let open = false, navEl = null, poll = null, tick = null;

  // The "Which agent" select is built once too (same reason): render() only refreshes its options when the agent list changes.
  const sel = el("select", "tl-pick"); sel.setAttribute("aria-label", "Which agent"); let pickKey = null;
  sel.addEventListener("change", () => { S.agent = sel.value; S.show = {}; refresh(); });

  cb.addEventListener("change", () => { cb.disabled = true; api.auto(S.agent, cb.checked).then((r) => { if (!r || !r.ok) say((r && r.reason) || "That did not work."); refresh(); }).catch(() => refresh()); });

  const TILES = [["needs_you", "Need you", "amber"], ["stuck", "Stuck", "red"], ["working", "Working", "blue"], ["not_started", "Not started", "grey"]], TILE_GROUPS = TILES.map((t) => t[0]), tiles = {};

  let loadSeq = 0;
  function refresh() {
    const mine = ++loadSeq;
    return api.load(S.agent).then((r) => {
      if (!open || mine !== loadSeq) return;   // a newer load is on its way: this answer may predate a just-saved move
      if (!r || !r.ok) { S.err = (r && r.reason) || "The task list could not load."; S.data = null; S.live = false; }
      else { S.err = ""; S.data = r; S.live = true; S.lastAt = Date.now(); if (window.tasklistNavCount) window.tasklistNavCount(r.counts.needs_you); }
      if (S.drag || S.moving) { S.late = true; return; }   // a drag (or its save) is in progress: redrawing now would destroy the lifted row / flash the old order (agents change task files all the time)
      render();
    }).catch(() => { S.live = false; S.err = "The task list could not load."; render(); });
  }
  const ago = () => { const s = Math.max(0, Math.round((Date.now() - S.lastAt) / 1000)); return s < 5 ? "just now" : s < 90 ? s + " s ago" : Math.round(s / 60) + " min ago"; };

  // Pointer drag with a lifted row: the row follows the pointer, the others slide apart to open a gap, it settles into the gap on release.
  // The new order is shown at once (optimistic) and saved in the background; refresh() is held back until the save is done.
  function scroller(n) { for (let p = n.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowY; if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p; } return document.scrollingElement; }
  function beginPress(e, row, sec, gid, r) {
    const x0 = e.clientX, y0 = e.clientY; let started = false, ghost = null, grab = 0, lastY = y0, raf = 0, sc = null;
    const isRow = (n) => n && n.classList && n.classList.contains("tl-row") ? n : null;
    const orig = { prev: isRow(row.previousElementSibling), next: isRow(row.nextElementSibling) };
    const sibs = () => [...sec.querySelectorAll(".tl-row")].filter((n) => n !== row);
    const place = () => {   // slide the gap to where the pointer is; the other rows animate to their new spots (FLIP)
      const s = sibs(); const before = new Map(s.map((n) => [n, n.getBoundingClientRect().top]));
      let target = null; for (const n of s) { const q = n.getBoundingClientRect(); if (lastY < q.top + q.height / 2) { target = n; break; } }
      if (target) { if (row.nextElementSibling !== target) sec.insertBefore(row, target); } else if (s.length && s[s.length - 1].nextElementSibling !== row) s[s.length - 1].after(row);
      for (const n of s) { const dy = before.get(n) - n.getBoundingClientRect().top; if (dy) { n.style.transition = "none"; n.style.transform = "translateY(" + dy + "px)"; n.getBoundingClientRect(); n.style.transition = "transform 160ms ease"; n.style.transform = ""; } }
    };
    const loop = () => {   // scroll the list when the lifted row is near its top or bottom edge
      if (!started) return;
      const q = sc.getBoundingClientRect(), top = sc === document.scrollingElement ? 0 : q.top, bot = sc === document.scrollingElement ? innerHeight : q.bottom;
      const v = lastY < top + 50 ? -Math.ceil((top + 50 - lastY) / 4) : lastY > bot - 50 ? Math.ceil((lastY - (bot - 50)) / 4) : 0;
      if (v) { sc.scrollTop += v; ghost.style.top = (lastY - grab) + "px"; place(); }
      raf = requestAnimationFrame(loop);
    };
    const start = () => {
      started = true; S.drag = { id: r.id, g: gid }; const q = row.getBoundingClientRect(); grab = y0 - q.top; sc = scroller(row);
      ghost = row.cloneNode(true); ghost.classList.add("tl-ghost");
      ghost.style.cssText = "left:" + q.left + "px;top:" + q.top + "px;width:" + q.width + "px;height:" + q.height + "px";
      document.body.appendChild(ghost); row.classList.add("tl-placeholder"); document.body.classList.add("tl-dragging-body"); raf = requestAnimationFrame(loop);
    };
    const mv = (ev) => {
      lastY = ev.clientY;
      if (!started) { if (Math.abs(ev.clientX - x0) + Math.abs(ev.clientY - y0) < 6) return; start(); }
      ghost.style.top = (lastY - grab) + "px"; place();
    };
    const done = (cancel) => {
      window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", cx);
      if (!started) return;
      cancelAnimationFrame(raf); document.body.classList.remove("tl-dragging-body");
      const q = row.getBoundingClientRect(); ghost.style.transition = "top 160ms ease, box-shadow 160ms ease, transform 160ms ease"; ghost.style.top = q.top + "px"; ghost.classList.add("tl-landing");
      const prev = isRow(row.previousElementSibling), next = isRow(row.nextElementSibling);
      const moved = !cancel && (prev !== orig.prev || next !== orig.next);
      setTimeout(() => {
        ghost.remove(); row.classList.remove("tl-placeholder"); S.drag = null;
        if (!moved) { say(cancel ? "Drag was cancelled by the system, nothing changed." : "Dropped back in the same place."); if (S.late) { S.late = false; refresh(); } return; }
        S.moving = (S.moving || 0) + 1;
        const call = next ? api.move(S.agent, r.id, "before", next.dataset.id) : api.move(S.agent, r.id, "after", prev.dataset.id);
        call.then((res) => { if (!res || !res.ok) say((res && res.reason) || "The new order could not be saved."); else if (res.changed === false) say("That move was not possible here."); }, () => say("The new order could not be saved.")).then(() => { S.moving--; S.late = false; refresh(); });
      }, 170);
    };
    const up = () => done(false), cx = () => done(true);
    window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", cx);
  }

  // Remove ("cancel") a task nobody needs any more: asks first, keeps it in the archive, and the bar offers Undo.
  function removeBtns(r, acts) {
    acts.textContent = "";
    if (S.confirm && S.confirm.id === r.id && S.confirm.agent === r.agent) {
      const q = el("span", "tl-ask", "Remove this task?"), y = el("button", "tl-btn tl-yes", "Yes, remove"), n = el("button", "tl-btn", "No");
      y.type = n.type = "button";
      n.addEventListener("click", () => { S.confirm = null; render(); });
      y.addEventListener("click", () => { S.confirm = null; y.disabled = true; api.cancel(r.agent, r.id).then((res) => { if (res && res.ok && res.batch) showUndo(res.batch, "Task removed. "); else say((res && res.reason) || "That did not work."); refresh(); }).catch(() => refresh()); });
      acts.append(q, y, n); return true;
    }
    return false;
  }

  function render() {
    for (const n of [...head.children]) if (n !== sel) n.remove();   // everything except the "Which agent" select is rebuilt; the select is kept so an open drop-down and its focus survive a refresh
    const ae = document.activeElement, keepSel = ae && ae.classList && ae.classList.contains("tl-replybox") ? [ae.selectionStart, ae.selectionEnd] : null;   // a refresh must not take the box away while Iddo types
    for (const n of [...stats.children]) n.remove();   // the clickable tiles are detached here and put back below, not rebuilt
    body.textContent = "";
    const lead = [el("h2", "tl-title", "Task List")];
    const dot = el("span", "tl-live " + (S.live ? "on" : "off"), S.live ? "● Live" : "○ Paused"); dot.title = S.live ? "Updated " + ago() : "Not updating. Close and open the Task List.";
    lead.push(dot, el("span", "tl-ago", S.live ? "updated " + ago() : ""), el("span", "tl-sp"));
    if (S.err || !S.data) { sel.remove(); head.append(...lead); body.append(el("p", "tl-note", S.err || "Loading…")); return; }
    const d = S.data, c = d.counts;
    const key = d.agents.map((a) => a.agent).join("\n");
    if (key !== pickKey) { pickKey = key; sel.textContent = ""; const all = el("option", "", "All agents"); all.value = "all"; sel.append(all); for (const a of d.agents) { const o = el("option", "", a.agent); o.value = a.agent; sel.append(o); } }
    sel.value = S.agent;
    if (sel.parentElement === head) { for (const n of lead) sel.before(n); } else head.append(...lead, sel);
    const clr = el("button", "tl-btn", "Clear finished" + (c.finished ? " (" + c.finished + ")" : "")); clr.type = "button"; clr.disabled = !c.finished || S.busy || !d.canWrite;
    clr.addEventListener("click", () => {
      S.busy = true; api.clear(S.agent).then((r) => { S.busy = false; if (r && r.ok && r.batch) showUndo(r.batch); else if (r && r.ok) say("Nothing to clear."); else say((r && r.reason) || "That did not work."); refresh(); }).catch(() => { S.busy = false; });
    });
    head.append(clr);
    const isAll = S.agent === "all", autoOn = isAll ? d.auto.global : !!(d.auto.agent || d.auto.global);
    cb.checked = autoOn; cb.disabled = !d.canWrite || (!isAll && d.auto.global);
    labText.textContent = isAll ? " Every agent always continues to its next task, even after a handoff" : " This agent always continues to its next task, even after a handoff" + (d.auto.global ? " (on for everyone)" : "");
    if (!opts.parentElement) stats.before(opts);
    // The count tiles are built once (like the select) so a focused tile keeps focus across a refresh. Need you / Stuck / Working / Not started
    // are buttons: a click shows only that group below, a second click (or "Show all") clears it. Done today is a plain counter.
    if (S.group && !TILE_GROUPS.includes(S.group)) S.group = null;
    for (const [gid, label, cls] of TILES) {
      let t = tiles[gid];
      if (!t) {
        t = tiles[gid] = { b: el("button", "tl-stat tl-tile " + cls), n: el("b", "tl-n"), l: el("span", "tl-l", label) }; t.b.type = "button"; t.b.append(t.n, t.l);
        t.b.addEventListener("click", () => { S.group = S.group === gid ? null : gid; render(); });
      }
      t.n.textContent = String(c[gid]); t.b.setAttribute("aria-pressed", S.group === gid ? "true" : "false");
      t.b.setAttribute("aria-label", label + ": " + c[gid] + (S.group === gid ? ". Showing only this group. Press to show all." : ". Press to show only this group."));
      t.b.title = S.group === gid ? "Press to show all tasks again" : "Show only: " + label;
      if (S.group === gid) t.b.classList.add("on"); else t.b.classList.remove("on");
      if (t.b.parentElement !== stats) stats.append(t.b);
    }
    { const b = el("div", "tl-stat green"); b.append(el("b", "tl-n", String(c.doneToday)), el("span", "tl-l", "Done today" + (c.doneYesterday != null ? " (yesterday " + c.doneYesterday + ")" : ""))); stats.append(b); }
    if (S.group) { const all = el("button", "tl-btn tl-showall", "Show all"); all.type = "button"; all.addEventListener("click", () => { S.group = null; render(); }); stats.append(all); }
    if (!d.rows.length) { body.append(el("p", "tl-note", "Nothing here. When an agent starts a task, it appears in this list.")); return; }
    if (S.group && !d.rows.some((r) => r.group === S.group)) body.append(el("p", "tl-note", "Nothing in \"" + G.find((g) => g[0] === S.group)[2] + "\" right now."));
    for (const [gid, label] of G) {
      if (S.group && gid !== S.group) continue;
      const rows = d.rows.filter((r) => r.group === gid); if (!rows.length) continue;
      const lim = gid === "finished" && !S.show.finished ? 15 : 500;
      const sec = el("section", "tl-group tl-" + gid); sec.append(el("h3", "tl-gh", label + " " + rows.length));
      rows.slice(0, lim).forEach((r, k) => {
        const row = el("div", "tl-row"); const txt = el("div", "tl-txt");
        const rt = el("div", "tl-rt", r.title || "(no title)"); rt.dir = "auto"; txt.append(rt);
        const sub = [r.line, d.canReorder ? "" : r.agent].filter(Boolean).join(" · "); if (sub) { const rs = el("div", "tl-rs", sub); rs.dir = "auto"; txt.append(rs); }
        row.append(txt, el("span", "tl-chip tl-c-" + gid, G.find((g) => g[0] === gid)[2]));
        row.dataset.id = r.id; row.dataset.g = gid;
        if (gid !== "finished" && d.canWrite) {
          const acts = el("div", "tl-acts");
          if (!removeBtns(r, acts)) {
            // Needs-you rows show the actions at once; Stuck / Working / Not started rows keep them behind a small "⋯" button
            if (gid === "needs_you" || (S.menu && S.menu === rowKey(r))) { acts.classList.add("tl-has-acts"); actionButtons(r, acts); }
            if (gid !== "needs_you") {
              const m = el("button", "tl-mv tl-more", "⋯"); m.type = "button"; m.title = "More actions"; m.setAttribute("aria-label", "More actions: " + (r.title || "task")); m.setAttribute("aria-expanded", S.menu === rowKey(r) ? "true" : "false");
              m.addEventListener("click", () => { S.menu = S.menu === rowKey(r) ? null : rowKey(r); render(); }); acts.append(m);
            }
            if (d.canReorder) {
              const mk = (sym, dir, lab) => { const b = el("button", "tl-mv", sym); b.type = "button"; b.setAttribute("aria-label", lab); b.disabled = S.busy; b.addEventListener("click", () => { S.busy = true; api.move(S.agent, r.id, dir).then(() => { S.busy = false; refresh(); }).catch(() => { S.busy = false; }); }); return b; };
              acts.append(mk("⤒", "top", "Move to top"), mk("▲", "up", "Move up"), mk("▼", "down", "Move down"));
            }
            const x = el("button", "tl-mv tl-x", "✕"); x.type = "button"; x.title = "Remove this task"; x.setAttribute("aria-label", "Remove this task");
            x.addEventListener("click", () => { S.confirm = { agent: r.agent, id: r.id }; clearTimeout(S.confirmTimer); S.confirmTimer = setTimeout(() => { S.confirm = null; if (open && !S.drag && !S.moving) render(); }, 10000); render(); });
            acts.append(x);
          }
          row.append(acts);
          if (S.reply && S.reply.agent === r.agent && S.reply.id === r.id) row.append(replyBox(r));
          if (d.canReorder) { row.classList.add("tl-drag"); row.addEventListener("pointerdown", (e) => { if (e.button !== 0 || e.target.closest("button, textarea, .tl-reply")) return; beginPress(e, row, sec, gid, r); }); }
        }
        sec.append(row);
      });
      if (rows.length > lim) { const m = el("button", "tl-btn", "Show " + (rows.length - lim) + " more"); m.type = "button"; m.addEventListener("click", () => { S.show[gid] = true; render(); }); sec.append(m); }
      body.append(sec);
    }
    if (c.snoozed) body.append(el("p", "tl-note", c.snoozed + (c.snoozed === 1 ? " task is" : " tasks are") + " snoozed and hidden until their day. They come back by themselves."));
    const rb = S.reply && body.querySelector(".tl-replybox");
    if (rb && (S.reply.focus || keepSel)) { S.reply.focus = false; try { rb.focus(); if (keepSel && rb.setSelectionRange) rb.setSelectionRange(keepSel[0], keepSel[1]); } catch (e) { /* not focusable yet */ } }
    if (!d.canReorder) body.append(el("p", "tl-note", "To change the order, pick one agent in the list above."));
    if (d.truncated) body.append(el("p", "tl-note", "Only the first rows are shown. Pick one agent to see the rest."));
  }

  function say(t) { undoBar.textContent = t; undoBar.classList.remove("hidden"); clearTimeout(S.undoTimer); S.undoTimer = setTimeout(() => undoBar.classList.add("hidden"), 6000); }
  // A toast with an Undo button for 10 s. undoFn() returns a promise; a failed undo says so instead of staying silent.
  function toast(msg, undoFn) {
    undoBar.textContent = msg; const u = el("button", "tl-btn", "Undo"); u.type = "button";
    u.addEventListener("click", () => { clearTimeout(S.undoTimer); undoBar.classList.add("hidden"); Promise.resolve().then(undoFn).then((r) => { if (r && r.ok === false) say(r.reason || "Undo did not work."); refresh(); }).catch(() => { say("Undo did not work."); refresh(); }); });
    undoBar.append(u); undoBar.classList.remove("hidden"); clearTimeout(S.undoTimer); S.undoTimer = setTimeout(() => undoBar.classList.add("hidden"), 10000);
  }
  function showUndo(batch, msg) { toast(msg || "Finished tasks cleared from this list. ", () => api.undo(batch)); }

  // Row actions Iddo can press: Reply (inline box), Done, Snooze 1 week, Not needed. Done / Not needed / Snooze have an Undo toast; a sent Reply cannot be taken back.
  const rowKey = (r) => r.agent + "\n" + r.id;
  function act(r, call, okMsg, undoFn) {
    if (S.busy) return; S.busy = true; render();
    Promise.resolve().then(call).then((res) => {
      S.busy = false;
      if (res && res.ok) { S.menu = null; if (S.reply && rowKey(S.reply) === rowKey(r)) S.reply = null; if (undoFn) toast(okMsg(res), () => undoFn(res)); else say(okMsg(res)); }
      else say((res && res.reason) || "That did not work.");
      refresh();
    }).catch(() => { S.busy = false; say("That did not work."); refresh(); });
  }
  function actionButtons(r, acts) {
    const mk = (label, cls, fn) => { const b = el("button", "tl-btn tl-act " + cls, label); b.type = "button"; b.disabled = !!S.busy; b.setAttribute("aria-label", label + ": " + (r.title || "task")); b.addEventListener("click", fn); acts.append(b); return b; };
    mk("Reply", "tl-a-reply", () => { S.reply = S.reply && rowKey(S.reply) === rowKey(r) ? null : { agent: r.agent, id: r.id, text: "", focus: true }; render(); });
    mk("Done", "tl-a-done", () => act(r, () => api.done(r.agent, r.id), () => "Marked done. ", (res) => api.reopen(r.agent, r.id, res.was, res.asks)));
    mk("Snooze 1 week", "tl-a-snooze", () => act(r, () => api.snooze(r.agent, r.id), (res) => "Hidden until " + res.until + ". ", () => api.unsnooze(r.agent, r.id)));
    mk("Not needed", "tl-a-no", () => act(r, () => api.cancel(r.agent, r.id), () => "Marked not needed. ", (res) => api.undo(res.batch)));
  }
  function replyBox(r) {
    const box = el("div", "tl-reply"), ta = el("textarea", "tl-replybox"); ta.rows = 3; ta.value = S.reply.text; ta.maxLength = 1500; ta.placeholder = "Your answer. It is sent to " + r.agent + " and saved as a note on the task.";
    ta.setAttribute("aria-label", "Your answer to " + r.agent); ta.dir = "auto";
    const send = el("button", "tl-btn tl-yes2", "Send reply"); send.type = "button"; send.disabled = !!S.busy || !S.reply.text.trim();
    const cancel = el("button", "tl-btn", "Cancel"); cancel.type = "button";
    ta.addEventListener("input", () => { if (S.reply) S.reply.text = ta.value; send.disabled = !!S.busy || !ta.value.trim(); });
    const go = () => { const text = ta.value.trim(); if (!text || S.busy) return; S.reply.text = ta.value; act(r, () => api.reply(r.agent, r.id, text), (res) => res.noteSaved === false ? "Reply WAS delivered to " + r.agent + " but the note was NOT saved on the task, and it may still show as needing you. " : res.sent ? "Reply sent to " + r.agent + " and saved on the task. " : "Saved on the task as a note only: " + r.agent + " was not messaged. "); };   // no Undo: a sent message cannot be taken back
    send.addEventListener("click", go); cancel.addEventListener("click", () => { S.reply = null; render(); });
    ta.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); S.reply = null; render(); } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); go(); } });
    box.append(ta, send, cancel); return box;
  }

  let off = null;
  const onKey = (e) => { if (e.key === "Escape" && open && !standalone) { close(); e.preventDefault(); } };
  function openView() {
    if (open) return;
    if (window.viewManager) window.viewManager.closeAll();
    open = true; document.body.classList.add("tasklist-open"); view.classList.remove("hidden");
    if (navEl) navEl.classList.add("active");
    document.addEventListener("keydown", onKey);
    off = api.onChanged(refresh);                 // live: the main process tells us when a task file changed
    poll = setInterval(() => { if (!document.hidden) refresh(); }, 15000);   // safety net only
    tick = setInterval(() => { if (S.live) { const a = head.querySelector(".tl-ago"); if (a) a.textContent = "updated " + ago(); } }, 5000);
    S.data = null; S.agent = "all"; S.group = null; S.reply = null; S.menu = null; render(); refresh();
  }
  function close() {
    if (!open) return;
    open = false; document.removeEventListener("keydown", onKey); if (off) off(); off = null; clearInterval(poll); clearInterval(tick);
    document.body.classList.remove("tasklist-open"); view.classList.add("hidden");
    if (navEl) navEl.classList.remove("active");
    S.data = null; opts.open = false; opts.remove(); clearTimeout(S.undoTimer); head.textContent = ""; stats.textContent = ""; body.textContent = ""; undoBar.textContent = ""; undoBar.classList.add("hidden");
  }
  window.tasklistView = { toggle(nav) { if (nav) navEl = nav; open ? close() : openView(); }, close };
})();
