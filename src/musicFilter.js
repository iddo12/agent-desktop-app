// My Music filter logic (v1.206.0). Pure functions, no DOM. Loaded in the renderer as window.MusicFilter and by tests via require().
(function (root) {
  "use strict";
  const words = (q) => String(q || "").toLowerCase().split(/[\s,]+/).map((w) => w.trim()).filter(Boolean);
  const hay = (e) => [e.title, e.id, e.kind, e.source, e.creator, e.prompt, e.note].filter(Boolean).join(" \u0001 ").toLowerCase();
  const SORTS = ["file", "rating", "bpm", "title"];
  // f = { q:"", favOnly:bool, minRating:0-5, sort:"file|rating|bpm|title" }. Search words are ANDed.
  function apply(list, f) {
    f = f || {}; const ws = words(f.q), min = Number(f.minRating) || 0;
    const out = (list || []).filter((e) => (!f.favOnly || e.favorite) && e.rating >= min && (!ws.length || ws.every((w) => hay(e).includes(w))));
    const idx = new Map((list || []).map((e, i) => [e, i]));
    const cmp = { file: (a, b) => idx.get(a) - idx.get(b), rating: (a, b) => b.rating - a.rating || idx.get(a) - idx.get(b), bpm: (a, b) => (a.bpm || 999) - (b.bpm || 999) || idx.get(a) - idx.get(b), title: (a, b) => a.title.localeCompare(b.title) };
    return out.sort(cmp[SORTS.includes(f.sort) ? f.sort : "file"]);
  }
  const counts = (list) => ({ all: (list || []).length, favorites: (list || []).filter((e) => e.favorite).length, rated: (list || []).filter((e) => e.rating > 0).length, unrated: (list || []).filter((e) => !e.rating).length });
  const api = { apply, counts, words, SORTS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.MusicFilter = api;
})(typeof window !== "undefined" ? window : this);
