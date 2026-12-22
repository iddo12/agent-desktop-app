// Prompt Maker sidebar entry (v1.208.0). The ONLY Prompt Maker code that runs at startup: one button. A click opens the separate Prompt Maker window (v1.210.0, src/promptMakerWindow.js). No timers, no polling.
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

  nav.addEventListener("click", () => { Promise.resolve(window.api && window.api.promptMakerOpen && window.api.promptMakerOpen()).catch(() => { nav.title = "Prompt Maker could not open. Reload the window to try again."; }); });
})();
