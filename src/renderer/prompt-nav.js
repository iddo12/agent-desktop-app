// Prompt Maker sidebar entry (v1.208.0). The ONLY Prompt Maker code that runs at startup: one button. The view (prompt.js), the builder
// (../promptMaker.js) and the stylesheet load on the first click. No timers, no polling, no IPC.
(function () {
  "use strict";
  const agentList = document.getElementById("agent-list");
  if (!agentList || !agentList.parentNode) return;
  const nav = document.createElement("button");
  nav.type = "button"; nav.className = "prompt-nav"; nav.dataset.systemNav = "prompt";
  nav.title = "Prompt Maker - type your tasks and the hours you are away; copy a prompt that makes any agent work on its own.";
  const name = document.createElement("span"); name.className = "prompt-nav-name"; name.textContent = "Prompt Maker";
  const short = document.createElement("span"); short.className = "prompt-nav-short"; short.textContent = "Prompt";
  nav.append(name, short);
  const anchor = document.querySelector(".jobcosts-nav") || document.querySelector(".music-nav") || document.querySelector(".tools-nav");
  if (anchor && anchor.parentNode === agentList.parentNode) agentList.parentNode.insertBefore(nav, anchor.nextSibling);
  else agentList.parentNode.insertBefore(nav, document.getElementById("library-nav") || agentList);

  let loading = null;
  function addScript(src) { return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = () => res(); s.onerror = () => rej(new Error("load failed")); document.body.appendChild(s); }); }
  function ensure() {
    if (window.promptView) return Promise.resolve(window.promptView);
    if (loading) return loading;
    loading = (async () => {
      if (!document.querySelector('link[href="styles-prompt.css"]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "styles-prompt.css"; document.head.appendChild(l); }
      if (!window.PromptMaker) await addScript("../promptMaker.js");
      await addScript("prompt.js");
      if (!window.promptView) throw new Error("no view");
      return window.promptView;
    })().catch((e) => { loading = null; throw e; });
    return loading;
  }
  nav.addEventListener("click", () => { ensure().then((v) => v.toggle(nav)).catch(() => { nav.title = "Prompt Maker could not load. Reload the window to try again."; }); });
})();
