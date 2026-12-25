// How-To tab view for the Library (read only). Everything shown is set with textContent. Loaded before library.js; library.js calls HowToView.draw().
(() => {
  "use strict";
  const F = window.HowToFilter;
  let items = [], state = "idle", query = "", topic = "", open = null, onChange = () => {};
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  async function load(refresh) {
    state = "loading"; onChange();
    try {
      const r = await window.api.howto.load(refresh);
      if (r && r.ok) { items = r.items; state = "ok"; } else { items = []; state = "bad"; }
    } catch (e) { items = []; state = "bad"; }
    onChange();
  }

  function draw(body) {
    body.textContent = "";
    if (state === "idle") load(false);
    const bar = el("div", "howto-bar");
    const sides = F.sides(items);
    bar.appendChild(el("span", "howto-count", state === "ok" ? `${items.length} ${items.length === 1 ? "entry" : "entries"} (${Object.keys(sides).sort().map((k) => `${k} ${sides[k]}`).join(", ")})` : state === "loading" ? "Loading..." : ""));
    const s = el("input", "howto-search"); s.type = "search"; s.placeholder = "Search title, tags, symptom, steps"; s.value = query;
    s.addEventListener("input", () => { query = s.value; drawList(); });
    const rf = el("button", "library-btn", "Refresh"); rf.type = "button"; rf.addEventListener("click", () => load(true));
    bar.append(s, rf);
    body.appendChild(bar);
    if (state === "bad") { body.appendChild(el("p", "library-empty", "How-To library unavailable")); return; }
    if (state !== "ok") return;
    const tb = el("div", "howto-topics");
    const mk = (label, val) => { const b = el("button", "library-stage" + (topic === val ? " active" : ""), label); b.type = "button"; b.addEventListener("click", () => { topic = val; open = null; draw(body); }); tb.appendChild(b); };
    mk(`All (${items.length})`, "");
    F.topics(items).forEach(([t, n]) => mk(`${t} (${n})`, t));
    body.appendChild(tb);
    const list = el("div", "howto-list"); body.appendChild(list);
    function drawList() {
      list.textContent = "";
      const rows = F.filter(items, query, topic);
      if (!rows.length) { list.appendChild(el("p", "library-empty", items.length ? "Nothing matches these filters." : "No how-to entries yet.")); return; }
      rows.forEach((e) => {
        const c = el("div", "library-card howto-card" + (open === e ? " howto-open" : ""));
        const h = el("button", "howto-title", e.title); h.type = "button";
        h.addEventListener("click", () => { open = open === e ? null : e; drawList(); });
        c.appendChild(h);
        const meta = el("div", "howto-meta");
        meta.appendChild(el("span", "", [e.agent, e.date].filter(Boolean).join(" - ")));
        if (e.topic) meta.appendChild(el("span", "library-chip howto-topic", e.topic));
        e.tags.forEach((t) => meta.appendChild(el("span", "library-chip howto-tag", t)));
        c.appendChild(meta);
        if (open === e) {
          const r = el("div", "howto-reader");
          if (e.symptom) { r.appendChild(el("div", "howto-label", "Symptom")); r.appendChild(el("div", "howto-text", e.symptom)); }
          if (e.tool) { r.appendChild(el("div", "howto-label", "Tool")); r.appendChild(el("div", "howto-text", e.tool)); }
          r.appendChild(el("div", "howto-label", "Steps")); r.appendChild(el("pre", "howto-steps", e.steps));
          c.appendChild(r);
        }
        list.appendChild(c);
      });
    }
    drawList();
  }

  window.HowToView = { draw, count: () => (state === "ok" ? items.length : null), preload: () => { if (state === "idle") load(false); }, setOnChange: (f) => { onChange = f; } };
})();
