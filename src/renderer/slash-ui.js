// v1.203.0 slash commands: pick-list, terminal note and clear-confirm for the chat box. Logic is in ../slashCommands.js.
/* global SlashCommands, document, navigator */
(function () {
  "use strict";
  const SC = SlashCommands;
  const lang = () => { try { return /^he\b/i.test(navigator.language || "") ? "he" : "en"; } catch (e) { return "en"; } };
  const T = () => SC.strings(lang());
  let input = null, listEl = null, noteEl = null, items = [], sel = 0, openTerminal = null;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; }
  function closeList() { if (listEl) listEl.classList.add("hidden"); items = []; sel = 0; }
  function isOpen() { return !!listEl && !listEl.classList.contains("hidden") && items.length > 0; }

  function paint() {
    listEl.textContent = "";
    items.forEach((c, i) => {
      const row = el("div", "slash-item" + (i === sel ? " sel" : ""));
      row.appendChild(el("span", "slash-name", c.name));
      row.appendChild(el("span", "slash-desc", c[lang()] || c.en));
      row.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); });
      row.dataset.cmd = c.name;
      listEl.appendChild(row);
    });
    const cur = listEl.children[sel]; if (cur && cur.scrollIntoView) cur.scrollIntoView({ block: "nearest" });
  }
  function refresh() {
    items = SC.filter(input.value);
    if (!items.length) { closeList(); return; }
    sel = Math.min(sel, items.length - 1);
    listEl.setAttribute("dir", T().dir); listEl.setAttribute("aria-label", T().pickLabel);
    listEl.classList.remove("hidden"); paint();
  }
  // Picking fills the box with the command and a trailing space is NOT added: Enter then sends it as typed.
  function pick(i) {
    const c = items[i]; if (!c) return;
    input.value = c.name; closeList();
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }

  // Capture phase: runs before the box's own Enter handler, and swallows only the keys the open list uses.
  function onKey(e) {
    if (!isOpen() || e.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { sel = SC.moveSelection(sel, items.length, e.key); paint(); }
    else if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
      // Enter on an exact, complete command just sends it; Enter/Tab on a partial word completes it first.
      if (e.key === "Enter" && SC.classify(input.value)) { closeList(); return; }
      pick(sel);
    }
    else if (e.key === "Escape") closeList();
    else return;
    e.preventDefault(); e.stopImmediatePropagation();
  }

  function hideNote() { if (noteEl) { noteEl.classList.add("hidden"); noteEl.dataset.agent = ""; } }
  function showTerminalNote(agentPath) {
    if (!noteEl) return;
    noteEl.textContent = "";
    noteEl.setAttribute("dir", T().dir);
    noteEl.dataset.agent = agentPath || "";
    noteEl.appendChild(el("span", "slash-note-text", T().terminalNote));
    const go = el("button", "primary", T().openTerminal); go.type = "button";
    go.addEventListener("click", () => { hideNote(); if (openTerminal) openTerminal(); });
    const x = el("button", "", T().dismiss); x.type = "button"; x.addEventListener("click", hideNote);
    noteEl.appendChild(go); noteEl.appendChild(x);
    noteEl.classList.remove("hidden");
  }

  // Resolves true only on an explicit Continue. Cancel has the focus, Esc and a click outside cancel.
  function confirmClear() {
    return new Promise((resolve) => {
      const t = T();
      const back = el("div"); back.id = "slash-confirm";
      const box = el("div", "slash-box"); box.setAttribute("role", "alertdialog"); box.setAttribute("dir", t.dir);
      box.appendChild(el("h3", "", t.confirmTitle)); box.appendChild(el("p", "", t.confirmText));
      const btns = el("div", "slash-btns");
      const cancelBtn = el("button", "primary", t.cancel); cancelBtn.type = "button";
      const okBtn = el("button", "", t.continue); okBtn.type = "button";
      btns.appendChild(okBtn); btns.appendChild(cancelBtn); box.appendChild(btns); back.appendChild(box);
      const done = (v) => { document.removeEventListener("keydown", onDlgKey, true); back.remove(); resolve(v); };
      const onDlgKey = (e) => {
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done(false); }
        else if (e.key === "Tab") { e.preventDefault(); (document.activeElement === cancelBtn ? okBtn : cancelBtn).focus(); }
        else if (e.key === "Enter") { e.stopPropagation(); }
      };
      document.addEventListener("keydown", onDlgKey, true);
      cancelBtn.addEventListener("click", () => done(false));
      okBtn.addEventListener("click", () => done(true));
      back.addEventListener("mousedown", (e) => { if (e.target === back) done(false); });
      document.body.appendChild(back);
      cancelBtn.focus();
    });
  }

  function init(opts) {
    input = opts.input; openTerminal = opts.openTerminal;
    const bar = opts.bar;
    listEl = el("div"); listEl.id = "slash-list"; listEl.className = "hidden"; listEl.setAttribute("role", "listbox");
    bar.insertBefore(listEl, bar.firstChild);
    noteEl = el("div"); noteEl.id = "slash-note"; noteEl.className = "hidden";
    const row = document.getElementById("chat-input-row");
    bar.insertBefore(noteEl, row);
    input.addEventListener("keydown", onKey, true);
    input.addEventListener("input", refresh);
    input.addEventListener("blur", () => setTimeout(closeList, 120));
  }
  window.slashUi = { init, confirmClear, showTerminalNote, hideNote, closeList };
})();
