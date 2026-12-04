// v1.190.0 ONE COPY PER AGENT: the bar shown when the agent whose tab is open is live in another chat (main.js foreignOwnerNow).
// It never locks him out: "Take over" is one click. textContent only.
(function () {
  "use strict";
  var bar = null, shownFor = null;
  function hide() { if (bar) bar.remove(); bar = null; shownFor = null; }
  function isActive(p) {
    var row = document.querySelector("#agent-list .agent-item.active");
    return !row || row.dataset.agentPath === p;
  }
  function button(text, primary, fn) {
    var b = document.createElement("button");
    b.type = "button"; b.textContent = text;
    b.style.cssText = "font:inherit;padding:6px 14px;border-radius:6px;cursor:pointer;border:1px solid #e0a52c;" + (primary ? "background:#e0a52c;color:#1b1b1b;font-weight:600;" : "background:transparent;color:inherit;");
    b.addEventListener("click", fn);
    return b;
  }
  // onTakeOver: what to run after he chose to take over (null = the tab is already attached here)
  function show(agent, info, onTakeOver) {
    if (!isActive(agent.path)) return;
    hide();
    shownFor = agent.path;
    bar = document.createElement("div");
    bar.id = "foreign-owner-bar";
    bar.setAttribute("role", "alert");
    bar.style.cssText = "position:fixed;z-index:9000;left:50%;transform:translateX(-50%);top:64px;width:min(620px,calc(100vw - 40px));box-sizing:border-box;padding:14px 16px;border-radius:10px;border:1px solid #e0a52c;background:#2a2418;color:#f3ead6;box-shadow:0 8px 28px rgba(0,0,0,.45);display:flex;flex-wrap:wrap;gap:10px;align-items:center;";
    var text = document.createElement("div");
    text.style.cssText = "flex:1 1 100%;line-height:1.45;";
    text.textContent = String(info && info.message || "This agent is live in another chat.").replace(/^ONE-COPY: /, "").replace(/ Open this agent's tab and choose Take over to use it here\.$/, " Messages you send here stay queued.");
    bar.appendChild(text);
    var go = button("Take over here", true, function () {
      go.disabled = true;
      window.api.foreignOwnerTakeOver(agent.path).then(function (ok) {
        if (!ok) { go.disabled = false; return; }
        hide();
        if (onTakeOver) onTakeOver();
      });
    });
    bar.appendChild(go);
    bar.appendChild(button("Not now", false, hide));
    document.body.appendChild(bar);
  }
  // resolves true when the agent is live elsewhere (the bar is then shown)
  function check(agent, onTakeOver) {
    if (!window.api || !window.api.foreignOwnerCheck) return Promise.resolve(false);
    return window.api.foreignOwnerCheck(agent.path).then(function (info) {
      if (info) { show(agent, info, onTakeOver); return true; }
      if (shownFor === agent.path) hide();
      return false;
    }, function () { return false; });
  }
  document.addEventListener("click", function (e) {
    var row = e.target && e.target.closest ? e.target.closest("#agent-list .agent-item") : null;
    if (row && shownFor && row.dataset.agentPath !== shownFor) hide();
  }, true);
  window.ForeignOwner = { check: check, show: show, hide: hide };
})();
