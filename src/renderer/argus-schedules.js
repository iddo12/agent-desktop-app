// ARGUS "Scheduled" tab (v1.191.0): a read-only list of what runs on a clock on this computer. No button here changes,
// runs or deletes anything; "Refresh" only reads again. Every string comes from files and task definitions, so all text
// goes in through textContent. argus.js owns the tab switch and calls show() / refresh().
(() => {
  "use strict";

  const STALE_MS = 10 * 60 * 1000;       // opening the tab reads again when the snapshot is older than this
  const OLD_HOURS = 36;
  const GROUPS = [
    ["attention", "Needs a look: gone, new, or failed last run", true],
    ["repeats", "Windows tasks that repeat on a clock", true],
    ["start", "Windows tasks that start at logon or startup", true],
    ["other", "Windows tasks: one-off, on an event or by hand", true],
    ["disabled", "Windows tasks that are switched off", false],
    ["agentdesktop", "Agent Desktop's own timers (the main ones)", true],
    ["claude", "Claude scheduled tasks on this PC", true],
    ["cloudflare", "Cloudflare Worker cron triggers (from local files)", true],
    ["github", "GitHub Actions schedules (from local files; they run only where that repository is hosted)", true],
  ];
  const FILTERS = [["all", "All"], ["attention", "Needs a look"], ["windows", "Windows"], ["agentdesktop", "Agent Desktop"], ["claude", "Claude"], ["cloudflare", "Cloudflare"], ["github", "GitHub"]];

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const when = (iso) => {
    if (!iso) return null;
    const d = new Date(iso);
    if (isNaN(d)) return null;
    const year = d.getFullYear() === new Date().getFullYear() ? undefined : "numeric";
    return d.toLocaleString("en-GB", { day: "numeric", month: "short", year, hour: "2-digit", minute: "2-digit" });
  };
  const needsLook = (r) => r.status !== "" || r.bad;
  const rank = (r) => (r.status === "missing" ? 0 : r.status === "new" ? 1 : 2);

  function create(host, api) {
    let last = null, busy = false, filter = "all", query = "";
    const open = new Map(GROUPS.map((g) => [g[0], g[2]]));

    const top = el("div", "sched-top");
    const info = el("div", "sched-info");
    const note = el("div", "sched-warn hidden");
    const tiles = el("div", "sched-tiles");
    const bar = el("div", "sched-bar");
    const search = el("input", "sched-search");
    search.type = "search";
    search.placeholder = "Find a task or program";
    search.setAttribute("aria-label", "Find a task or program");
    search.addEventListener("input", () => { query = search.value.trim().toLowerCase(); drawList(); });
    const chips = el("div", "sched-chips");
    FILTERS.forEach(([id, label]) => {
      const b = el("button", "sched-chip", label);
      b.dataset.filter = id;
      b.addEventListener("click", () => setFilter(id));
      chips.appendChild(b);
    });
    bar.append(search, chips);
    top.append(info, note, tiles, bar);
    const list = el("div", "sched-list");
    const foot = el("div", "sched-foot");
    host.classList.add("sched-wrap");
    host.append(top, list, foot);

    function setFilter(id) {
      filter = id;
      if (id === "attention") open.set("attention", true);
      drawList();
    }

    const allRows = () => ((last && last.data && last.data.rows) || []).concat((last && last.app) || []);

    function tile(label, value, previous, bad, target) {
      const k = el("button", "argus-kpi clickable" + (bad ? " bad" : ""));
      k.append(el("div", "argus-kpi-label", label), el("div", "argus-kpi-val", value == null ? "–" : String(value)),
        el("span", "argus-cmp", previous == null ? "(no earlier snapshot)" : "(previous " + previous + ")"));
      k.addEventListener("click", () => setFilter(target));
      tiles.appendChild(k);
    }

    function drawHead() {
      info.textContent = "";
      tiles.textContent = "";
      const warn = [];
      const d = last && last.data;
      if (busy) info.appendChild(el("span", "sched-busy", "Reading the task list… "));
      if (d) {
        const prev = d.prev && when(d.prev.at);
        info.appendChild(el("span", "", "Read " + when(d.at) + (prev ? " (previous " + prev + ")" : "") + ". Read only."));
        const hours = (Date.now() - new Date(d.at).getTime()) / 3600000;
        if (hours > OLD_HOURS) warn.push("This list is " + Math.round(hours) + " hours old.");
        if (d.cut) warn.push("The list is too long and has been cut.");
        d.sources.filter((s) => !s.ok).forEach((s) => warn.push(s.label + ": " + (s.note || "could not be read")));
        const c = d.counts || {}, p = d.prev || {};
        const winOk = d.sources.some((s) => s.id === "windows" && s.ok);
        tile("Windows tasks", c.windows, p.windows, !winOk, "windows");
        tile("Disappeared", winOk ? c.missing : null, p.missing, c.missing > 0, "attention");
        tile("New", winOk ? c.new : null, p.new, false, "attention");
        tile("Failed last run", c.failed, p.failed, c.failed > 0, "attention");
        tile("Other schedules in files", c.other, p.other, false, "all");
      }
      if (last && last.run && !last.run.ok) warn.push("Reading again did not work: " + last.run.error + (d ? ". Showing the saved list." : "."));
      if (last && !last.ok) {
        if (last.reason === "needs-setup") warn.push("The Scheduled list is not set up on this computer (Setup, ARGUS: schedule collector).");
        else if (last.reason === "missing") { if (!busy) warn.push(last.canRefresh ? "No list yet. Press Refresh." : "No list has been written yet and no collector is set up."); }
        else warn.push("The saved list could not be read.");
      }
      note.textContent = "";
      warn.forEach((w) => note.appendChild(el("div", "", w)));
      note.classList.toggle("hidden", !warn.length);
    }

    function rowNode(r) {
      const n = el("div", "sched-row" + (r.status === "missing" ? " gone" : ""));
      const main = el("div", "sched-cell sched-name");
      const title = el("div", "sched-title");
      if (r.status === "missing") title.appendChild(el("span", "argus-tag bad", "GONE"));
      if (r.status === "new") title.appendChild(el("span", "argus-tag sched-new", "NEW"));
      title.appendChild(el("span", "", r.name));
      main.appendChild(title);
      if (r.runs) main.appendChild(el("div", "sched-runs", r.runs));
      const cell = (label, text, cls) => {
        const c = el("div", "sched-cell" + (cls ? " " + cls : ""));
        c.append(el("span", "sched-label", label), el("span", "", text));
        return c;
      };
      const windows = r.source === "windows";
      const lastText = r.status === "missing" ? (r.lastSeen ? "last seen " + when(r.lastSeen) : "unknown") : when(r.last) || (windows ? "never" : "not recorded");
      const nextText = when(r.next) || (windows ? "none set" : "not recorded");
      let result = windows ? r.resultText || "unknown" : r.state;
      if (r.status === "missing") result = "no longer on this PC";
      else if (windows && r.state === "Disabled") result += " · off";
      else if (windows && r.state === "Running" && result !== "running now") result += " · running now";
      n.append(main, cell("Schedule", r.schedule, "sched-when"), cell("Last run", lastText), cell("Next run", nextText),
        cell(windows ? "Result" : "State", result, r.bad ? "sched-bad" : ""));
      return n;
    }

    function drawList() {
      chips.querySelectorAll(".sched-chip").forEach((b) => {
        b.classList.toggle("on", b.dataset.filter === filter);
        b.setAttribute("aria-pressed", String(b.dataset.filter === filter));
      });
      list.textContent = "";
      const rows = allRows().filter((r) => (filter === "all" || (filter === "attention" ? needsLook(r) : r.source === filter)) &&
        (!query || (r.name + " " + r.runs + " " + r.schedule).toLowerCase().includes(query)));
      let shown = 0;
      GROUPS.forEach(([id, heading]) => {
        const mine = rows.filter((r) => (id === "attention" ? needsLook(r) : !needsLook(r) && r.group === id));
        if (!mine.length) return;
        shown += mine.length;
        mine.sort((a, b) => (id === "attention" ? rank(a) - rank(b) : 0) || a.name.localeCompare(b.name));
        const box = el("details", "argus-card sched-group");
        box.dataset.group = id;
        box.open = !!query || open.get(id);
        const sum = el("summary", "sched-sum", heading + " · " + mine.length);
        sum.addEventListener("click", () => open.set(id, !box.open));
        box.appendChild(sum);
        mine.forEach((r) => box.appendChild(rowNode(r)));
        list.appendChild(box);
      });
      if (!shown && last) list.appendChild(el("p", "argus-quiet", query || filter !== "all" ? "Nothing matches." : "Nothing to show."));
    }

    function drawFoot() {
      foot.textContent = "";
      const d = last && last.data;
      if (!d) return;
      const section = (heading, lines) => {
        const box = el("section", "argus-card");
        box.appendChild(el("h3", "sched-h", heading));
        const ul = el("ul", "sched-ul");
        lines.forEach((t) => ul.appendChild(el("li", "", t)));
        box.appendChild(ul);
        foot.appendChild(box);
      };
      section("Where this looked", d.sources.map((s) => s.label + ": " + (s.count == null ? "?" : s.count) + " found" + (s.note ? " (" + s.note + ")" : ""))
        .concat("Gone and new are judged against " + (d.baselineTracked || 0) + " accepted Windows tasks. One-off tasks are not tracked."));
      section("Not covered", d.notCovered);
    }

    function draw() { drawHead(); drawList(); drawFoot(); }

    async function ask(refresh) {
      try { return await (refresh ? api.schedulesRefresh() : api.schedulesLoad()); }
      catch (e) { return { ok: false, reason: "unreadable", app: [], canRefresh: false }; }
    }

    async function refresh() {
      if (busy) return;
      busy = true;
      drawHead();
      const r = await ask(true);
      busy = false;
      last = r;
      draw();
    }

    async function show() {
      if (busy) return;
      last = await ask(false);
      draw();
      const age = last.data ? Date.now() - new Date(last.data.at).getTime() : Infinity;
      if (last.canRefresh && age > STALE_MS) await refresh();
    }

    return { show, refresh };
  }

  window.ArgusSchedules = { create };
})();
