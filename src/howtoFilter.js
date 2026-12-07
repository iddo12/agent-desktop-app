// Pure helpers for the How-To tab (browser + node). Substring search over title/tags/symptom/steps, topic filter, newest first.
(function (root, factory) { if (typeof module === "object" && module.exports) module.exports = factory(); else root.HowToFilter = factory(); })(this, function () {
  "use strict";
  const hay = (e) => [e.title, e.tags.join(" "), e.symptom, e.steps, e.tool].join("\n").toLowerCase();
  function filter(items, query, topic) {
    const ws = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((e) => (!topic || e.topic === topic) && ws.every((w) => hay(e).indexOf(w) >= 0))
      .sort((a, b) => (b.date || "").localeCompare(a.date || "") || a.title.localeCompare(b.title));
  }
  function topics(items) {
    const m = new Map();
    items.forEach((e) => { if (e.topic) m.set(e.topic, (m.get(e.topic) || 0) + 1); });
    return Array.from(m.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }
  function sides(items) {
    const m = {};
    items.forEach((e) => { const s = e.side || "other"; m[s] = (m[s] || 0) + 1; });
    return m;
  }
  return { filter, topics, sides };
});
