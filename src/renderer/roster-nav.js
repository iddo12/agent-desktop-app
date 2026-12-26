// Roster sidebar entry (v1.216.0). The ONLY Roster code that runs at startup: one button. The view (roster.js) and its stylesheet are fetched the first
// time the entry is clicked. No timers, no polling, no badge.
(function () {
  "use strict";
  if (!window.api || !window.api.roster) return;
  const agentList = document.getElementById("agent-list");
  if (!agentList || !agentList.parentNode) return;

  const nav = document.createElement("button");
  nav.type = "button"; nav.className = "roster-nav"; nav.dataset.systemNav = "roster";
  nav.title = "Roster - the on/off switch for automatic waking, who Roster woke, its recent decisions, and a note box per agent.";
  const name = document.createElement("span"); name.className = "roster-nav-name"; name.textContent = "Roster";
  const short = document.createElement("span"); short.className = "roster-nav-short"; short.textContent = "Roster";
  nav.append(name, short);
  const anchor = document.querySelector(".jobcosts-nav") || document.querySelector(".prompt-nav") || document.querySelector(".music-nav") || document.querySelector(".tools-nav");
  if (anchor && anchor.parentNode === agentList.parentNode) agentList.parentNode.insertBefore(nav, anchor.nextSibling);
  else agentList.parentNode.insertBefore(nav, document.getElementById("library-nav") || agentList);

  let loading = null;
  function ensure() {
    if (window.rosterView) return Promise.resolve(window.rosterView);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      if (!document.querySelector('link[href="styles-roster.css"]')) {
        const link = document.createElement("link"); link.rel = "stylesheet"; link.href = "styles-roster.css"; document.head.appendChild(link);
      }
      const s = document.createElement("script");
      s.src = "roster.js";
      s.onload = () => (window.rosterView ? resolve(window.rosterView) : reject(new Error("no view")));
      s.onerror = () => reject(new Error("load failed"));
      document.body.appendChild(s);
    }).catch((e) => { loading = null; throw e; });
    return loading;
  }
  nav.addEventListener("click", () => { ensure().then((v) => v.toggle(nav)).catch(() => { nav.title = "Roster could not load. Reload the window to try again."; }); });
})();
