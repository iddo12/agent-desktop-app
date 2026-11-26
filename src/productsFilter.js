// Products filter logic (v1.165.0). Pure functions, no DOM. Loaded in the renderer as window.ProductsFilter and by tests via require().
// Tabs: "all" = everything; one tab per stage: ideas (idea), cad, prototype, released.
(function (root) {
  "use strict";
  const words = (q) => String(q || "").toLowerCase().split(/[\s,]+/).map((w) => w.trim()).filter(Boolean);
  const hay = (e) => [e.name, e.summary, e.notes, e.stage, (e.tags || []).join(" ")].filter(Boolean).join(" \u0001 ").toLowerCase();
  const TABS = ["all", "ideas", "cad", "prototype", "released"];
  const TAB_STAGE = { ideas: "idea", cad: "cad", prototype: "prototype", released: "released" };
  const kindOf = (e) => (e && e.kind === "personal" ? "personal" : "product");   // no kind = a normal product (old files)
  const inTab = (e, tab) => (TAB_STAGE[tab] ? e.stage === TAB_STAGE[tab] : true);

  // f = { scope:"product|personal" (default product), tab:"all|ideas|cad|prototype|released", q:"" }. Search words are ANDed; "#3" or "3" also matches id 3 exactly.
  function apply(list, f) {
    f = f || {}; const ws = words(f.q);
    return (list || []).filter((e) => {
      if (kindOf(e) !== (f.scope === "personal" ? "personal" : "product")) return false;
      if (!inTab(e, f.tab)) return false;
      if (!ws.length) return true;
      const h = hay(e);
      return ws.every((w) => { const m = /^#?(\d+)$/.exec(w); return h.includes(w) || (!!m && e.id === Number(m[1])); });
    }).sort((a, b) => a.id - b.id);
  }
  const inScope = (list, scope) => (list || []).filter((e) => kindOf(e) === (scope === "personal" ? "personal" : "product"));
  const counts = (list, scope) => { const o = {}, l = inScope(list, scope); TABS.forEach((t) => { o[t] = l.filter((e) => inTab(e, t)).length; }); return o; };

  const api = { apply, counts, inTab, inScope, kindOf, words, TABS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.ProductsFilter = api;
})(typeof window !== "undefined" ? window : this);
