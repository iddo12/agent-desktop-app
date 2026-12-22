// Prompt Maker view (v1.208.0). Loaded on the first click of the entry (prompt-nav.js). Two inputs (tasks, hours away), a live preview and a Copy button.
// textContent only; the text lives in the page and in localStorage on this PC (never sent anywhere). No IPC, no polling.
(function () {
  "use strict";
  const PM = window.PromptMaker;
  if (!PM) return;
  const KEY = "promptMaker.v1";
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  let saved = {}; try { saved = JSON.parse(localStorage.getItem(KEY) || "{}") || {}; } catch (e) { saved = {}; }

  const view = el("div"); view.id = "prompt-view"; view.className = "hidden";
  const head = el("div", "pm-head");
  const closeBtn = el("button", "pm-btn", "Close"); closeBtn.type = "button";
  head.append(el("strong", "pm-title", "Prompt Maker"), el("span", "pm-sub", "Tasks + hours away. Copy, then paste into any agent."), el("span", "pm-sp"), closeBtn);
  const body = el("div", "pm-body");
  const tl = el("label", "pm-label", "Tasks (one per line)"); tl.htmlFor = "pm-tasks";
  const tasks = el("textarea", "pm-tasks"); tasks.id = "pm-tasks"; tasks.rows = 8; tasks.maxLength = PM.MAX_TASK_CHARS + 500; tasks.placeholder = "1. First task\n2. Second task\n3. ...";
  tasks.value = typeof saved.tasks === "string" ? saved.tasks : "";
  const row = el("div", "pm-row");
  const hl = el("label", "pm-label", "Hours away"); hl.htmlFor = "pm-hours";
  const hours = el("input", "pm-hours"); hours.id = "pm-hours"; hours.type = "text"; hours.inputMode = "decimal"; hours.maxLength = 5;
  hours.value = typeof saved.hours === "string" ? saved.hours : "8";
  const copy = el("button", "pm-btn pm-primary", "Copy prompt"); copy.type = "button";
  const status = el("span", "pm-status"); status.setAttribute("role", "status");
  row.append(hl, hours, copy, status);
  const pl = el("div", "pm-label", "Prompt to paste");
  const preview = el("pre", "pm-preview");
  body.append(tl, tasks, row, pl, preview);
  view.append(head, body);
  document.getElementById("main-panel").appendChild(view);

  let open = false, navEl = null, timer = null;
  function ownerName() { try { return window.AppCfg && window.AppCfg.owner ? window.AppCfg.owner() : ""; } catch (e) { return ""; } }
  function current() { return PM.build(tasks.value, hours.value, new Date(), ownerName()); }
  function paint() {
    const r = current();
    copy.disabled = !r.ok;
    preview.textContent = r.ok ? r.prompt : "";
    status.textContent = r.ok ? "" : (tasks.value.trim() || hours.value.trim() !== "8" ? r.reason : "");
    try { localStorage.setItem(KEY, JSON.stringify({ tasks: tasks.value, hours: hours.value })); } catch (e) { /* ignore */ }
  }
  function onInput() { clearTimeout(timer); timer = setTimeout(paint, 150); }
  tasks.addEventListener("input", onInput); hours.addEventListener("input", onInput);
  copy.addEventListener("click", () => {
    const r = current(); if (!r.ok) { status.textContent = r.reason; return; }
    const done = () => { status.textContent = "Copied (ends about " + r.until + ")."; };
    const fail = () => { status.textContent = "The clipboard refused the text. Select the prompt below and press Ctrl+C."; };
    try { navigator.clipboard.writeText(r.prompt).then(done, fail); } catch (e) { fail(); }
  });
  const onKey = (e) => { if (e.key === "Escape" && !(e.target && /INPUT|TEXTAREA/.test(e.target.tagName))) close(); };
  function openView() { if (open) return; open = true; document.body.classList.add("prompt-open"); view.classList.remove("hidden"); if (navEl) navEl.classList.add("active"); document.addEventListener("keydown", onKey); paint(); }
  function close() { if (!open) return; open = false; document.removeEventListener("keydown", onKey); document.body.classList.remove("prompt-open"); view.classList.add("hidden"); if (navEl) navEl.classList.remove("active"); }
  closeBtn.addEventListener("click", close);
  const agentList = document.getElementById("agent-list");
  if (agentList) agentList.addEventListener("click", (e) => { if (e.target.closest(".agent-item")) close(); }, true);
  if (window.AppCfg && window.AppCfg.ready) window.AppCfg.ready.then(paint, () => {});
  window.promptView = { toggle(nav) { navEl = nav || navEl; if (open) close(); else openView(); }, close };
})();
