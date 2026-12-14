// My Secrets (read only): sidebar entry with a pending-request badge, one line under the waiting bar, and the pane.
// Never shows or receives a secret value. Label, instructions and "requested by" are written by agents: textContent only,
// no links. Polls every 60 s while the pane is open, every 5 minutes otherwise. Unlock / add / delete stay in My Secrets itself.
(function () {
  "use strict";
  const api = window.api && window.api.secrets;
  const agentList = document.getElementById("agent-list");
  if (!api || !agentList || !agentList.parentNode) return;

  const OPEN_MS = 60000, IDLE_MS = 300000, SETUP_MS = 10000;
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(label, cls, onClick) { const b = el("button", cls, label); b.type = "button"; b.addEventListener("click", onClick); return b; }

  const nav = btn("", "secrets-nav", () => (open ? close() : openView()));
  nav.dataset.systemNav = "secrets";        // the left pane turns an entry with this attribute into a tile
  nav.hidden = true;                        // shown only once the vault tool is set up on this computer
  const badge = el("span", "secrets-badge"); badge.hidden = true;
  nav.append(el("span", "secrets-nav-name", "My Secrets"), el("span", "secrets-nav-short", "Secrets"), badge);
  const anchor = document.querySelector(".jobcosts-nav") || document.querySelector(".products-nav") || document.querySelector(".tools-nav");
  if (anchor && anchor.parentNode === agentList.parentNode) agentList.parentNode.insertBefore(nav, anchor.nextSibling);
  else agentList.parentNode.insertBefore(nav, document.getElementById("library-nav") || agentList);

  const waitLine = btn("", "secrets-waitline", () => openView());
  waitLine.hidden = true;
  function placeWaitLine() {
    const bar = document.querySelector(".wq-bar");
    if (bar) { if (bar.nextSibling !== waitLine) bar.parentNode.insertBefore(waitLine, bar.nextSibling); }
    else if (!waitLine.parentNode) agentList.parentNode.insertBefore(waitLine, agentList);
  }

  const view = el("div", "hidden"); view.id = "secrets-view";
  const headHost = el("div"), bodyHost = el("div", "sec-body");
  view.append(headHost, bodyHost);
  document.getElementById("main-panel").appendChild(view);

  let data = null, open = false, loading = false, opening = false, note = "", timer = null, painted = "";

  const pending = () => ((data && data.items) || []).filter((i) => i.status === "pending");
  const who = (i) => i.requestedBy || "an unnamed agent";

  function paintSignals() {
    const p = pending();
    nav.hidden = !data || data.reason === "needs-setup" || data.reason === "refused";
    badge.hidden = !p.length; badge.textContent = p.length ? String(p.length) : "";
    nav.title = p.length ? "My Secrets: " + p.length + " pending request" + (p.length === 1 ? "" : "s") : "My Secrets: the list of saved secrets (names only)";
    placeWaitLine();
    waitLine.hidden = !p.length || nav.hidden;
    waitLine.textContent = p.length ? "#" + p[0].number + " " + p[0].label + " - \"" + who(p[0]) + "\" (self-declared) is waiting" + (p.length > 1 ? " (+" + (p.length - 1) + " more)" : "") : "";
    waitLine.title = waitLine.textContent;
  }

  function chip() {
    const s = (data && data.state) || { state: "unknown" };
    if (s.state === "locked") return el("span", "sec-chip sec-chip-warn", "Locked - unlock in My Secrets");
    if (s.state === "unlocked") return el("span", "sec-chip sec-chip-ok", "Unlocked" + (s.expires ? " until " + new Date(s.expires * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : ""));
    return el("span", "sec-chip", s.state === "legacy" ? "Old vault format" : "State unknown");
  }

  function openApp(ev) {
    if (opening) return;
    opening = true; ev.currentTarget.disabled = true;
    const done = (r) => {
      note = r && r.ok ? "" : "My Secrets could not be started. Open it from its own shortcut.";
      setTimeout(() => { opening = false; paint(true); }, 5000);
      paint(true);
    };
    api.open().then(done, () => done(null));
  }

  function copyNumber(n, b) {
    const say = (t) => { b.textContent = t; setTimeout(() => { b.textContent = "Copy number"; }, 1500); };
    navigator.clipboard.writeText(String(n)).then(() => say("Copied"), () => say("Copy failed"));
  }

  function row(i) {
    const isPending = i.status === "pending";
    const r = el("div", "sec-row" + (isPending ? " sec-pending" : "")); r.setAttribute("role", "listitem");
    const top = el("div", "sec-top");
    const name = el("b", "sec-name", i.label || "(no name)"); name.title = i.label; name.dir = "auto";
    const copy = btn("Copy number", "sec-btn", () => copyNumber(i.number, copy));
    top.append(el("span", "sec-num", "#" + i.number), name, el("span", "sec-chip" + (isPending ? " sec-chip-warn" : ""), isPending ? "Waiting for you" : i.status || "?"), copy);
    const meta = el("div", "sec-meta");
    if (i.service) meta.appendChild(el("span", "", i.service));
    if (i.kind) meta.appendChild(el("span", "", i.kind));
    if (i.requestedBy) meta.appendChild(el("span", "", "Requested by (self-declared): " + i.requestedBy));
    if (i.created) meta.appendChild(el("span", "", "created " + i.created.slice(0, 10)));
    if (i.updated) meta.appendChild(el("span", "", "updated " + i.updated.slice(0, 10)));
    r.append(top, meta);
    if (isPending && i.instructions) { const t = el("div", "sec-instr", i.instructions); t.dir = "auto"; r.appendChild(t); }
    return r;
  }

  // force = false: repaint only when something changed, so a poll does not steal focus or scroll
  function paint(force) {
    paintSignals();
    if (!open) return;
    const sig = JSON.stringify([data, note]);
    if (!force && sig === painted) return;
    painted = sig;
    headHost.textContent = "";
    const h = el("div", "sec-head");
    h.append(el("b", "sec-title", "My Secrets"), el("span", "sec-sub", "names and numbers only, never the values"));
    const setUp = !data || data.reason !== "needs-setup";
    if (data && data.state && setUp) h.appendChild(chip());
    h.appendChild(el("span", "sec-sp"));
    h.appendChild(btn("Refresh", "sec-btn", () => refresh()));
    if (setUp) { const ob = btn("Open My Secrets", "sec-btn sec-pri", openApp); ob.disabled = opening; h.appendChild(ob); }
    headHost.appendChild(h);

    const top = bodyHost.scrollTop;
    bodyHost.textContent = "";
    const msg = (t) => bodyHost.appendChild(el("p", "sec-msg", t));
    if (note) msg(note);
    if (!data) msg("Loading...");
    else if (data.reason === "needs-setup") msg("My Secrets is not set up in Agent Desktop on this computer. In Setup, choose the My Secrets tool (kleis.py) and the Python program that runs it.");
    else {
      if (!data.ok) msg(data.items ? "The list could not be read just now (it may still be syncing). Showing the last good list." : "The list could not be read just now (it may still be syncing). It will be tried again.");
      if (data.items) {
        if (!data.items.length) msg("No secrets saved yet.");
        const list = el("div", "sec-list"); list.setAttribute("role", "list");
        for (const i of data.items) list.appendChild(row(i));
        bodyHost.appendChild(list);
      }
    }
    bodyHost.scrollTop = top;
  }

  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, open ? OPEN_MS : nav.hidden ? SETUP_MS : IDLE_MS); }
  function refresh() {
    if (loading) return;
    loading = true; clearTimeout(timer);
    api.load().then((r) => r, () => null).then((r) => {
      data = r || { ok: false, reason: "unreadable", items: data && data.items, state: data && data.state };
      loading = false; paint(false); schedule();
    });
  }

  const onDocKey = (e) => { if (e.key === "Escape") close(); };
  function openView() {
    if (open) return;
    open = true;
    document.body.classList.add("secrets-open");
    view.classList.remove("hidden");
    nav.classList.add("active");
    document.addEventListener("keydown", onDocKey);
    paint(true); refresh();
  }
  function close() {
    if (!open) return;
    open = false; note = "";
    document.removeEventListener("keydown", onDocKey);
    document.body.classList.remove("secrets-open");
    view.classList.add("hidden");
    nav.classList.remove("active");
    headHost.textContent = ""; bodyHost.textContent = "";
    schedule();
  }
  window.secretsView = { close };
  timer = setTimeout(refresh, 3000);
})();
