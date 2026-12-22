// Job Costs sidebar entry (v1.180.0). The ONLY job-costs code that runs at startup: one button. The view (jobcosts.js) and its stylesheet are
// fetched the first time the entry is clicked. No timers, no polling, no badge.
(function () {
  "use strict";
  if (!window.api || !window.api.jobCosts) return;
  const agentList = document.getElementById("agent-list");
  if (!agentList || !agentList.parentNode) return;

  const nav = document.createElement("button");
  nav.type = "button";
  nav.className = "jobcosts-nav";
  nav.dataset.systemNav = "jobcosts";          // the left pane turns an entry with this attribute into the Job Costs tile
  nav.title = "Job Costs - what each project and each kind of job cost so far, as a share of one week of the plan.";
  const name = document.createElement("span");
  name.className = "jobcosts-nav-name";
  name.textContent = "Job Costs";
  const short = document.createElement("span");
  short.className = "jobcosts-nav-short";      // shown instead of the full name in the narrow layout C tile
  short.textContent = "Costs";
  nav.append(name, short);
  const anchor = document.querySelector(".prompt-nav") || document.querySelector(".music-nav") || document.querySelector(".products-nav") || document.querySelector(".designs-nav") || document.querySelector(".tools-nav");
  if (anchor && anchor.parentNode === agentList.parentNode) agentList.parentNode.insertBefore(nav, anchor.nextSibling);
  else agentList.parentNode.insertBefore(nav, document.getElementById("library-nav") || agentList);

  let loading = null;
  function ensure() {
    if (window.jobCostsView) return Promise.resolve(window.jobCostsView);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      if (!document.querySelector('link[href="styles-jobcosts.css"]')) {
        const link = document.createElement("link");
        link.rel = "stylesheet"; link.href = "styles-jobcosts.css";
        document.head.appendChild(link);
      }
      const s = document.createElement("script");
      s.src = "jobcosts.js";
      s.onload = () => (window.jobCostsView ? resolve(window.jobCostsView) : reject(new Error("no view")));
      s.onerror = () => reject(new Error("load failed"));
      document.body.appendChild(s);
    }).catch((e) => { loading = null; throw e; });
    return loading;
  }
  nav.addEventListener("click", () => {
    ensure().then((v) => v.toggle(nav)).catch(() => { nav.title = "Job Costs could not load. Reload the window to try again."; });
  });
})();
