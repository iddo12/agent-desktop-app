// "Known problems" banner (v1.165.0). Shows one plain card per problem the main process recognised (src/knownProblemsMain.js),
// in the sidebar under #claude-cli-warning, with a Fix button (main opens a fixed address from its own allow-list) and Dismiss.
// textContent only (no innerHTML). The renderer only ever sends a catalog id. Words: known-problems-strings.js (en + he, RTL for he).
(function () {
  "use strict";
  const api = window.api && window.api.knownProblems;
  const KS = window.KnownProblemsStrings;
  const box = document.getElementById("known-problems");
  if (!api || !KS || !box) return;

  let code = "en";
  const shown = new Map();   // id -> card element
  const words = (id) => KS.pick(code).problems[id] || KS.lang.en.problems[id];
  const T = (k) => { const v = KS.pick(code)[k]; return v !== undefined ? v : KS.lang.en[k]; };
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; };

  function sync() { box.classList.toggle("hidden", shown.size === 0); }

  function add(p) {
    if (!p || typeof p.id !== "string" || shown.has(p.id)) return;
    const w = words(p.id);
    if (!w) return;   // an id this window has no words for: say nothing rather than something wrong
    const card = el("div", "kp-card");
    card.setAttribute("dir", KS.pick(code).dir); card.setAttribute("lang", code); card.dataset.id = p.id;
    card.appendChild(el("div", "kp-title", w.title));
    card.appendChild(el("div", "kp-text", w.text));
    const note = el("div", "kp-note hidden");
    const row = el("div", "kp-actions");
    if (p.fix === "open" && w.button) {
      const fix = el("button", "kp-fix", w.button); fix.type = "button";
      fix.addEventListener("click", async () => {
        fix.disabled = true;
        let r = null;
        try { r = await api.fix(p.id); } catch (e) { r = null; }
        fix.disabled = false;
        if (r && r.ok && r.stub) { note.textContent = T("stubbed"); note.classList.remove("hidden"); }
        else if (!r || !r.ok) { note.textContent = T("fixFailed"); note.classList.remove("hidden"); }
      });
      row.appendChild(fix);
    }
    const dis = el("button", "kp-dismiss", T("dismiss")); dis.type = "button";
    dis.addEventListener("click", async () => {
      try { await api.dismiss(p.id); } catch (e) { /* hide it here anyway */ }
      card.remove(); shown.delete(p.id); sync();
    });
    row.appendChild(dis);
    card.appendChild(row); card.appendChild(note);
    box.appendChild(card); shown.set(p.id, card); sync();
  }

  function detectLang(flags) {
    const f = flags && flags.setupLang;
    if (f && KS.lang[f]) return f;
    try { if (/^he\b/i.test(navigator.language || "")) return "he"; } catch (e) { /* default English */ }
    return "en";
  }

  api.onProblem(add);
  Promise.resolve(window.api.getUiFlags ? window.api.getUiFlags() : {})
    .catch(() => ({}))
    .then((flags) => { code = detectLang(flags); return api.current(); })
    .then((r) => { if (r && r.ok && Array.isArray(r.items)) r.items.forEach(add); })
    .catch(() => { /* nothing to show */ });
})();
