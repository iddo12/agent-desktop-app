// My Designs filter logic (v1.125.0). Pure functions, no DOM. Loaded in the renderer as window.DesignsFilter and by tests via require().
(function (root) {
  "use strict";
  const words = (q) => String(q || "").toLowerCase().split(/[\s,]+/).map((w) => w.trim()).filter(Boolean);
  const hay = (e) => [e.label, e.origin, e.name, e.group, e.kind, e.type, e.status, (e.tags || []).join(" "), e.notes, e.reference, e.addedBy, e.collection, e.creator].filter((x) => x !== undefined && x !== null && x !== "").join(" \u0001 ").toLowerCase();
  const cmpText = (a, b) => String(a || "").localeCompare(String(b || ""), undefined, { sensitivity: "base", numeric: true });

  // f = { type:"all|motion|still|transition|effect|carousel", group:"" , tag:"", status:"all|draft|approved", q:"" }. Search words are ANDed; "#58" or "58" also matches id 58.
  function apply(list, f) {
    f = f || {};
    const ws = words(f.q);
    const out = (list || []).filter((e) => {
      if (f.type && f.type !== "all" && e.type !== f.type) return false;
      if (f.src && f.src !== "all" && (f.src === "mine" ? !!e.origin : f.src === "partner" ? e.origin !== "partner" : e.origin !== "collection")) return false;
      if (f.collection && e.collection !== f.collection) return false;
      if (f.group && e.group !== f.group) return false;
      if (f.tag && !(e.tags || []).includes(f.tag)) return false;
      if (f.status && f.status !== "all" && e.status !== f.status) return false;
      if (!ws.length) return true;
      const h = hay(e);
      return ws.every((w) => { const m = /^#?(\d+)$/.exec(w); const pm = /^m-?(\d+)$/.exec(w); return h.includes(w) || (!!m && !e.origin && e.id === Number(m[1])) || (!!pm && !!e.origin && String(e.label || "").toLowerCase() === "m-" + Number(pm[1])); });   // a number matches the id exactly (not 158 / 580) and still matches text
    });
    return out.sort((a, b) => a.id - b.id);
  }

  // Carousel slides (v1.198.0): an entry may list up to MAX_SLIDES image file names. Only bare, safe names with a png/jpg/webp extension count;
  // anything with a path separator, "..", a drive colon or another extension is dropped. Returns the clean list (never throws).
  const MAX_SLIDES = 12;
  // Allowed: letters/digits of any language (Hebrew too) and underscore; after the first character also marks, space . , & ( ) - . Mirrors sync_designs_with_partner.py.
  const SLIDE_NAME = /^[\p{L}\p{N}_][\p{L}\p{N}\p{M}_ .,&()-]{0,119}\.(png|jpe?g|webp)$/iu;
  const isSafeSlideName = (n) => typeof n === "string" && SLIDE_NAME.test(n) && !n.includes("..");
  const cleanSlideNames = (list) => (Array.isArray(list) ? list : []).filter(isSafeSlideName).slice(0, MAX_SLIDES);
  const slideLabel = (i, total) => "Slide " + (i + 1) + " of " + total;

  // distinct values with counts for the dropdowns, A to Z
  function facets(list, field) {
    const m = new Map();
    for (const e of list || []) for (const v of field === "tags" ? e.tags || [] : [e[field]]) { if (!v) continue; m.set(v, (m.get(v) || 0) + 1); }
    return [...m.entries()].sort((a, b) => cmpText(a[0], b[0])).map(([value, count]) => ({ value, count }));
  }

  // After a reload: a filter value that no longer exists (removed group or tag) goes back to All, so the grid is never empty by accident.
  function sanitize(list, f) {
    const g = new Set((list || []).map((e) => e.group)), tg = new Set();
    for (const e of list || []) for (const v of e.tags || []) tg.add(v);
    const out = Object.assign({}, f);
    const cs = new Set((list || []).map((e) => e.collection)); if (out.collection && !cs.has(out.collection)) out.collection = "";
    if (out.src === "collections" && !(list || []).some((e) => e.origin === "collection")) out.src = "all";
    if (out.group && !g.has(out.group)) out.group = "";
    if (out.tag && !tg.has(out.tag)) out.tag = "";
    return out;
  }

  // own design: "use my design #58"; partner's design (item with origin): "use <partner>'s design M-3" (partner name comes from the configuration)
const useText = (x, partner) => (x && typeof x === "object" && x.origin === "collection" ? "use design " + (x.label || "") + " from the " + (x.collection || "collection") + " collection" : x && typeof x === "object" && x.origin ? "use " + (partner || "partner") + "'s design " + (x.label || "") : "use my design #" + (x && typeof x === "object" ? x.id : x));

  const api = { apply, facets, words, useText, sanitize, isSafeSlideName, cleanSlideNames, slideLabel, MAX_SLIDES };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.DesignsFilter = api;
})(typeof window !== "undefined" ? window : this);
