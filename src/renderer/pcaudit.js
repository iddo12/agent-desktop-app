// Monthly PC audit: a tab inside My Research. Loaded on first use by research.js (window.pcauditView.mount(host)), never at startup.
// Newest month first: the headline, three numbers compared with the month before, what waits for the owner, what was fixed automatically
// (with how to undo it), what can start without the owner, and a button that opens the full PDF.
// PRIVACY/LIGHT: textContent only, one load on open (and on Refresh), no timers, nothing kept once the tab closes; the renderer sends only a
// month name (main fixes the folder). Look: styles-pcaudit.css (tokens --rs-*, prefix pa-).
(function () {
  "use strict";
  const api = window.api && window.api.research;
  if (!api || !api.pcAuditLoad) return;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(label, cls, onClick) { const b = el("button", cls || "pa-btn", label); b.type = "button"; b.addEventListener("click", onClick); return b; }
  const monthName = (m) => new Date(m + "-15T12:00:00").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  const when = (ms) => { const d = new Date(ms); return d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }) + ", " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }); };

  const MAX_TEXT = 4000;
  const S = { data: null, loading: false, msg: "", boxes: new Map(), sending: new Set(), state: new Map() };   // per-item answer drafts / progress / result (kept while the tab is open)
  let bodyEl = null, epoch = 0, loadSeq = 0;   // epoch changes on unmount, loadSeq on every load: a late answer from an old tab or an older Refresh is ignored

  function num(n, label, prev) {
    const b = el("div", "pa-num");
    b.append(el("span", "pa-num-n", n == null ? "-" : String(n)), el("span", "pa-num-l", label), el("span", "pa-num-s", prev == null ? "(no earlier month to compare)" : "(month before: " + prev + ")"));
    return b;
  }
  function list(title, items, line) {
    const s = el("section", "pa-list"); s.appendChild(el("h3", null, title + " (" + items.length + ")"));
    if (!items.length) { s.appendChild(el("p", "pa-muted", "Nothing here.")); return s; }
    const ul = el("ul");
    items.forEach((it) => { const li = el("li"); line(li, it); ul.appendChild(li); });
    s.appendChild(ul);
    return s;
  }
  function openPdf(month) {
    api.pcAuditOpen(month).then((r) => { S.msg = r && r.ok ? "" : (r && r.reason) || "The report could not be opened."; render(); }).catch(() => { S.msg = "The report could not be opened."; render(); });
  }
  // answer box for one open item: the SAME writer as the other My Research tabs (agent gets it live, or in its pending notes if not running)
  function answerBox(m, it) {
    const k = m.month + ":" + it.id, d = el("details", "pa-ans");
    d.open = S.boxes.has(k);
    d.addEventListener("toggle", () => { if (d.open && !S.boxes.has(k)) S.boxes.set(k, ""); });
    d.appendChild(el("summary", null, "Answer " + it.owner));
    const ta = el("textarea", "pa-ta"); ta.rows = 3; ta.maxLength = MAX_TEXT; ta.value = S.boxes.get(k) || ""; ta.setAttribute("dir", "auto");
    ta.placeholder = "Your answer or question"; ta.setAttribute("aria-label", "Answer to " + it.owner);
    ta.addEventListener("input", () => S.boxes.set(k, ta.value));
    const send = btn(S.sending.has(k) ? "Sending..." : "Send", "pa-btn pa-main", () => doSend(m, it, k, ta.value));
    if (S.sending.has(k)) send.disabled = true;
    const st = el("p", "pa-state"); st.setAttribute("role", "status");
    const r = S.state.get(k); if (r) { st.textContent = r.text; st.classList.add(r.ok ? "pa-good" : "pa-bad"); }
    d.append(ta, send, st);
    return d;
  }
  function doSend(m, it, k, text) {
    if (!String(text || "").trim()) { S.state.set(k, { ok: false, text: "Write your answer first." }); render(); return; }
    const ep = epoch;
    S.sending.add(k); S.state.delete(k); render();
    api.pcAuditWrite(m.month, it.id, it.owner, text).then((r) => {
      if (ep !== epoch) return;
      S.sending.delete(k);
      if (r && r.ok) { S.state.set(k, { ok: true, text: r.hidden ? "Saved for " + it.owner + " (they read it in the Claude desktop app)." : r.delivery === "pending" ? "Saved for " + it.owner + " (not running: read at their next start)." : "Sent to " + it.owner + "." }); S.boxes.set(k, ""); }
      else S.state.set(k, { ok: false, text: (r && r.reason) || "Not sent." });
      render();
    }).catch(() => { if (ep !== epoch) return; S.sending.delete(k); S.state.set(k, { ok: false, text: "Not sent." }); render(); });
  }
  function card(m, prev, isNewest) {
    const d = el("details", "pa-month"); d.open = isNewest;
    const waiting = m.needsOwner.filter((x) => !x.done);
    const sum = el("summary"); sum.append(el("span", "pa-title", monthName(m.month)), el("span", "pa-muted", waiting.length ? waiting.length + " waiting for you" : "nothing waiting for you"));
    d.appendChild(sum);
    if (m.headline) { const p = el("p", "pa-head", m.headline); p.setAttribute("dir", "auto"); d.appendChild(p); }
    const nums = el("div", "pa-nums");
    nums.append(num(m.counts.open, "open findings", prev ? prev.counts.open : null), num(m.counts.fixed, "fixed", prev ? prev.counts.fixed : null), num(m.counts.back, "back again", prev ? prev.counts.back : null));
    d.appendChild(nums);
    if (m.hasPdf) d.appendChild(btn("Open the full report (PDF)", "pa-btn pa-main", () => openPdf(m.month)));
    else d.appendChild(el("p", "pa-muted", "The PDF of this report is missing."));
    d.appendChild(list("Needs you", m.needsOwner, (li, it) => {
      li.setAttribute("dir", "auto");
      if (it.done) li.className = "pa-done";
      li.appendChild(el("span", null, it.text));
      li.appendChild(el("span", "pa-muted", it.done ? " - answered" : it.askId ? " - or answer on its THYRA card (" + it.askId + ")" : ""));
      if (!it.done && it.owner && api.pcAuditWrite) li.appendChild(answerBox(m, it));
    }));
    d.appendChild(list("Fixed automatically", m.fixed, (li, it) => { li.appendChild(el("span", null, it.text)); if (it.undo) li.appendChild(el("span", "pa-undo", "To undo: " + it.undo)); }));
    d.appendChild(list("Can start without you", m.canStart, (li, it) => li.appendChild(el("span", null, it.text))));
    return d;
  }
  function render() {
    if (!bodyEl) return;
    bodyEl.textContent = "";
    const d = S.data;
    if (!d) { bodyEl.appendChild(el("p", "pa-muted", "Reading the audit reports...")); return; }
    if (!d.ok) {
      if (d.needsSetup && window.NeedsSetup) bodyEl.appendChild(window.NeedsSetup.card("research"));
      else bodyEl.appendChild(el("p", "pa-note", d.reason || "The audit reports could not be read."));
      return;
    }
    bodyEl.appendChild(el("p", "pa-head", "Once a month the whole computer and the NAS are checked. Safe, reversible fixes are applied on their own; everything else waits for you."));
    if (d.nextRunAt) bodyEl.appendChild(el("p", "pa-muted", "Next run: " + when(d.nextRunAt) + " (waits for a later night if the weekly budget is short)."));
    bodyEl.appendChild(btn(S.loading ? "Reading..." : "Refresh", "pa-btn", () => load()));
    if (S.msg) bodyEl.appendChild(el("p", "pa-note", S.msg));
    if (!d.months.length) bodyEl.appendChild(el("p", "pa-note", "No audit report has been published yet."));
    d.months.forEach((m, i) => bodyEl.appendChild(card(m, d.months[i + 1] || null, i === 0)));
    if (d.skipped) bodyEl.appendChild(el("p", "pa-muted", d.skipped + " month folder(s) without a readable summary were skipped."));
  }
  function load() {
    S.loading = true; S.msg = ""; if (S.data) render();
    const ep = epoch, seq = ++loadSeq;
    return api.pcAuditLoad().then((r) => { if (ep !== epoch || seq !== loadSeq) return; S.loading = false; S.data = r; render(); })
      .catch(() => { if (ep !== epoch || seq !== loadSeq) return; S.loading = false; S.data = { ok: false, reason: "The audit reports could not be read." }; render(); });
  }

  window.pcauditView = {
    mount(h) { bodyEl = el("div", "pa-root"); h.appendChild(bodyEl); render(); if (!S.data) load(); },
    unmount() { if (bodyEl && bodyEl.parentNode) bodyEl.parentNode.removeChild(bodyEl); bodyEl = null; epoch++; S.data = null; S.loading = false; S.msg = ""; S.boxes.clear(); S.sending.clear(); S.state.clear(); },
  };
})();
