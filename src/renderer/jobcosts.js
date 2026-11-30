// Job Costs view (v1.180.0, read only). Loaded on first click of the Job Costs entry (jobcosts-nav.js), not at startup.
// Two tabs: Price list (one row per kind of job: average cost per job as "% of a week", based on N jobs, total) and Projects (one row per tool or
// project: total so far, active days of calendar days, sessions + helper sessions, top 3 agents). Footer: data window, updated date, how it is counted.
// LIGHT/PRIVACY: textContent only; no polling; the file is read when the view opens and on Refresh, and dropped when the view closes.
(function () {
  "use strict";
  const api = window.api && window.api.jobCosts;
  if (!api) return;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(label, cls, onClick) { const b = el("button", cls || "jc-btn", label); b.type = "button"; b.addEventListener("click", (ev) => { ev.preventDefault(); onClick(ev); }); return b; }
  // "% of a week": 2 decimals under 1, 1 decimal under 10, whole numbers above
  const pct = (n) => (n < 1 ? n.toFixed(2) : n < 10 ? n.toFixed(1) : String(Math.round(n))) + "%";
  const hours = (n) => { const h = n / 100 * 168; return h < 1 ? Math.round(h * 60) + " min" : h < 48 ? (h < 10 ? h.toFixed(1) : String(Math.round(h))) + " h" : (h / 24).toFixed(1) + " days"; };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const dayText = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || ""); return m ? Number(m[3]) + " " + MONTHS[Number(m[2]) - 1] : ""; };
  const shortAgent = (a) => a.replace(/ Agent$/, "").replace(/^System Optimization & Maintenance$/, "Optimization");

  function bar(value, max) {
    const b = el("div", "jc-bar"); b.setAttribute("aria-hidden", "true");
    const f = el("div", "jc-bar-fill"); f.style.width = (max > 0 ? Math.max(1.5, Math.min(100, value / max * 100)) : 0) + "%";
    b.appendChild(f); return b;
  }

  function renderPriceList(D) {
    const list = el("div", "jc-list"); list.setAttribute("role", "list");
    const max = D.jobTypes.reduce((m, j) => Math.max(m, j.avgPctOfWeekEach), 0);
    if (!D.jobTypes.length) { list.appendChild(el("p", "jc-text jc-pad", "No job types in the file yet.")); return list; }
    for (const j of D.jobTypes) {
      const r = el("div", "jc-row"); r.setAttribute("role", "listitem");
      const top = el("div", "jc-row-top");
      const nm = el("b", "jc-name", j.job); nm.title = j.job;
      const v = el("span", "jc-val", pct(j.avgPctOfWeekEach)); v.title = "About " + hours(j.avgPctOfWeekEach) + " of a 7-day limit";
      top.append(nm, v, el("span", "jc-unit", "of a week, each"));
      const meta = el("div", "jc-meta");
      meta.append(el("span", "", "based on " + j.deliverables + " " + (j.deliverables === 1 ? "job" : "jobs") + (j.deliverableMeans ? " (" + j.deliverableMeans + ")" : "")),
        el("span", "", "total " + pct(j.totalPctOfWeek)));
      if (j.agents.length) meta.appendChild(el("span", "", j.agents.map(shortAgent).join(", ")));
      r.append(top, bar(j.avgPctOfWeekEach, max), meta);
      list.appendChild(r);
    }
    return list;
  }

  const jcAct = (p) => (typeof p.calendarDays === "number" && typeof p.activeDays === "number" && p.activeDays > p.calendarDays ? p.calendarDays : p.activeDays);
  function renderProjects(D) {
    const list = el("div", "jc-list"); list.setAttribute("role", "list");
    const max = D.projects.reduce((m, p) => Math.max(m, p.pctOfWeek), 0);
    if (!D.projects.length) { list.appendChild(el("p", "jc-text jc-pad", "No projects in the file yet.")); return list; }
    for (const p of D.projects) {
      const r = el("div", "jc-row"); r.setAttribute("role", "listitem");
      const top = el("div", "jc-row-top");
      const nm = el("b", "jc-name", p.name); nm.title = p.name;
      top.appendChild(nm);
      if (p.kind) top.appendChild(el("span", "jc-chip", p.kind));
      if (p.note) { const n = el("span", "jc-chip jc-chip-warn", "started before data"); n.title = p.note; top.appendChild(n); }
      const v = el("span", "jc-val", pct(p.pctOfWeek)); v.title = "About " + hours(p.pctOfWeek) + " of a 7-day limit";
      top.append(v, el("span", "jc-unit", "of a week so far"));
      const meta = el("div", "jc-meta");
      const range = p.firstDay && p.lastDay ? " (" + dayText(p.firstDay) + (p.firstDay !== p.lastDay ? " → " + dayText(p.lastDay) : "") + ")" : "";
      meta.append(el("span", "", jcAct(p) + " active " + (jcAct(p) === 1 ? "day" : "days") + " of " + p.calendarDays + range),
        el("span", "", p.sessions + " sessions" + (p.helperSessions ? " + " + p.helperSessions + " helpers" : "")));
      if (p.topAgents.length) meta.appendChild(el("span", "", p.topAgents.map((a) => shortAgent(a.agent) + " " + pct(a.pctOfWeek)).join(", ")));
      r.append(top, bar(p.pctOfWeek, max), meta);
      list.appendChild(r);
    }
    return list;
  }

  function renderFooter(D) {
    const f = el("footer", "jc-foot");
    const w = D.window;
    const upd = D.generated ? new Date(D.generated) : null;
    f.appendChild(el("p", "", "Data " + (w.since ? dayText(w.since) + " " + w.since.slice(0, 4) : "?") + " → " + (w.until ? dayText(w.until) + " " + w.until.slice(0, 4) : "?") +
      (w.weeks ? " (" + w.weeks + " weeks)" : "") + (upd && !Number.isNaN(upd.getTime()) ? "  ·  updated " + upd.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "") +
      "  ·  " + pct(D.totals.attributedPct).replace("%", "") + "% of all use is matched to a project; " + pct(D.unattributedPctOfWeek) + " of a week is not."));
    f.appendChild(el("p", "", "100% = one whole 7-day limit of the plan. Approximate for older work."));
    if (D.method) f.appendChild(el("p", "jc-method", D.method));
    return f;
  }

  function renderEmpty(reason) {
    const c = el("section", "jc-empty");
    if (reason === "needs-setup" && window.NeedsSetup) { c.appendChild(window.NeedsSetup.card("jobCosts")); return c; }
    if (reason === "missing") {
      c.append(el("b", "", "No cost figures yet"), el("p", "jc-text", "job_costs.json has not been written yet. The usage agent's weekly script writes it (SOLARIS job_costs.js, every Friday). Then click Refresh."));
      return c;
    }
    c.append(el("b", "", "The cost figures could not be read"), el("p", "jc-text", "job_costs.json exists but is not readable or is not the expected format (job-costs/1). Ask the usage agent to run job_costs.js again."));
    return c;
  }

  // ---------------------------------------------------------------- shell, state and data
  const view = el("div"); view.id = "jobcosts-view"; view.className = "hidden";
  const headHost = el("div"), tabHost = el("div"), bodyHost = el("div", "jc-body");
  view.append(headHost, tabHost, bodyHost);
  document.getElementById("main-panel").appendChild(view);

  const S = { data: null, reason: "", loading: false, tab: "price" };
  let open = false, navEl = null;
  try { const t = localStorage.getItem("jobcosts.tab"); if (t === "price" || t === "projects") S.tab = t; } catch (e) { /* no storage: default tab */ }

  function paintHead() {
    headHost.textContent = "";
    const h = el("div", "jc-head");
    h.append(el("b", "jc-title", "Job Costs"), el("span", "jc-sub", "what a job costs, start to finish, as a share of one week of the plan"), el("span", "jc-sp"));
    const rb = btn(S.loading ? "Refreshing..." : "Refresh", "jc-btn jc-pri", () => refresh()); rb.disabled = !!S.loading;
    h.appendChild(rb); headHost.appendChild(h);
  }
  function paintTabs() {
    tabHost.textContent = "";
    if (!S.data) return;
    const seg = el("div", "jc-seg"); seg.setAttribute("role", "tablist"); seg.setAttribute("aria-label", "Show");
    [["price", "Price list", S.data.jobTypes.length], ["projects", "Projects", S.data.projects.length]].forEach(([k, label, n]) => {
      const on = S.tab === k;
      const b = btn(label + " (" + n + ")", "jc-seg-b" + (on ? " jc-on" : ""), () => { if (on) return; S.tab = k; try { localStorage.setItem("jobcosts.tab", k); } catch (e) { /* ignore */ } render(); const nb = tabHost.querySelector('[data-tab="' + k + '"]') || tabHost.querySelector(".jc-on"); if (nb) nb.focus(); });
      b.setAttribute("role", "tab"); b.setAttribute("aria-selected", on ? "true" : "false"); b.dataset.tab = k; seg.appendChild(b);
    });
    const bar = el("div", "jc-tabs"); bar.appendChild(seg); tabHost.appendChild(bar);
  }
  function paintBody() {
    bodyHost.textContent = "";
    if (S.data) {
      bodyHost.appendChild(S.tab === "projects" ? renderProjects(S.data) : renderPriceList(S.data));
      bodyHost.appendChild(renderFooter(S.data));
    } else if (S.reason) bodyHost.appendChild(renderEmpty(S.reason));
    else bodyHost.appendChild(el("p", "jc-text jc-pad", S.loading ? "Loading..." : ""));
  }
  function render() { paintHead(); paintTabs(); paintBody(); }

  function refresh() {
    if (S.loading) return Promise.resolve();
    S.loading = true; paintHead(); if (!S.data) paintBody();
    return api.load().then((r) => {
      if (r && r.ok && r.data) { S.data = r.data; S.reason = ""; } else { S.data = null; S.reason = (r && r.reason) || "unreadable"; }
    }).catch(() => { S.data = null; S.reason = "unreadable"; }).then(() => { S.loading = false; if (open) render(); });
  }

  const onDocKey = (e) => { if (e.key === "Escape" && !(e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA" || e.target.isContentEditable))) close(); };
  function openView() {
    if (open) return;
    open = true;
    document.body.classList.add("jobcosts-open");
    view.classList.remove("hidden");
    if (navEl) navEl.classList.add("active");
    document.addEventListener("keydown", onDocKey);
    render(); refresh();
  }
  function close() {
    if (!open) return;
    open = false;
    document.removeEventListener("keydown", onDocKey);
    document.body.classList.remove("jobcosts-open");
    view.classList.add("hidden");
    if (navEl) navEl.classList.remove("active");
    S.data = null; S.reason = "";              // nothing from the file stays in the page
    headHost.textContent = ""; tabHost.textContent = ""; bodyHost.textContent = "";
  }
  window.jobCostsView = { toggle(nav) { if (nav) navEl = nav; open ? close() : openView(); }, close };
})();
