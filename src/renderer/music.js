// My Music view (v1.206.0). Loaded on first click of the My Music entry (music-nav.js), not at startup.
// Tabs: Library (list, sort/filter, play, licence panel, "copy dispute pack"), Rating (one unrated track at a time), Generate / Preview (coming later).
// LIGHT/PRIVACY: textContent only; no polling; the list is read when the view opens and on Refresh and dropped on close.
// The renderer sends main only a track id (+ rating / favorite / note). Audio bytes come back through main into a Blob URL that is revoked on change / close.
(function () {
  "use strict";
  const api = window.api && window.api.music;
  const F = window.MusicFilter;
  if (!api || !F) return;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(label, cls, onClick) { const b = el("button", cls || "mu-btn", label); b.type = "button"; b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); onClick(ev); }); return b; }
  const TABS = { library: "Library", rating: "Rating", generate: "Generate", preview: "Preview" };
  const REASON = {
    "needs-setup": "My Music is not set up yet. Open Setup and choose the music library folder (the one that holds library.json).",
    missing: "The music library folder has no library.json yet.", unreadable: "library.json could not be read.", "too-big": "library.json is too big to open.",
  };

  const view = el("div"); view.id = "music-view"; view.className = "hidden";
  const headHost = el("div"), tabHost = el("div"), filterHost = el("div"), bodyHost = el("div", "mu-body"), panelHost = el("div", "mu-panel hidden");
  const main = el("div", "mu-main"); main.append(tabHost, filterHost, bodyHost);
  const split = el("div", "mu-split"); split.append(main, panelHost);
  view.append(headHost, split);
  document.getElementById("main-panel").appendChild(view);

  const S = { items: null, shown: null, reason: "", loading: false, openId: null, tab: "library", f: { q: "", favOnly: false, minRating: 0, sort: "file" }, playUrl: null, playId: null, msg: "", fresh: false, resume: null, draft: {} };
  let open = false, navEl = null, qTimer = null, playToken = 0;

  function dropAudio() { playToken++; if (S.playUrl) { try { URL.revokeObjectURL(S.playUrl); } catch (e) { /* ignore */ } } S.playUrl = null; S.playId = null; }
  function loadAudio(id, after) {
    const token = ++playToken; if (S.playUrl) { try { URL.revokeObjectURL(S.playUrl); } catch (e) { /* ignore */ } S.playUrl = null; }
    S.playId = id; S.msg = "Loading audio...";
    api.audio(id).then((r) => {
      if (token !== playToken || !open) return;
      if (!r || !r.ok) { S.msg = "This track has no playable audio file (" + ((r && r.reason) || "unknown") + ")."; paintPanel(); return; }
      S.playUrl = URL.createObjectURL(new Blob([r.data], { type: r.mime })); S.msg = ""; S.fresh = true; S.resume = null; if (after) after(); else paintPanel();
    }).catch(() => { if (token === playToken) { S.msg = "Audio could not be loaded."; paintPanel(); } });
  }
  function audioNode(id, autoplay) {
    const box = el("div");
    if (S.playId === id && S.playUrl) { const a = el("audio", "mu-audio"); a.controls = true; a.src = S.playUrl; box.appendChild(a);
      // autoplay only right after the user pressed Play; a later redraw (star, heart, note) keeps position and paused state instead
      if (S.fresh) { S.fresh = false; a.autoplay = true; }
      else if (S.resume && S.resume.id === id) { const rs = S.resume; S.resume = null; a.addEventListener("loadedmetadata", () => { try { a.currentTime = rs.t; } catch (e) { /* ignore */ } if (!rs.paused) { const p = a.play(); if (p && p.catch) p.catch(() => {}); } }); } }
    else { box.appendChild(btn("Play", "mu-btn", () => loadAudio(id, () => { paintPanel(); if (S.tab === "rating") paintBody(); }))); if (S.playId === id && S.msg) box.appendChild(el("div", "mu-sub", S.msg)); }
    return box;
  }
  function stars(e) {
    const w = el("span", "mu-stars");
    for (let i = 1; i <= 5; i++) { const s = el("button", "mu-star" + (i <= e.rating ? " mu-lit" : ""), "★"); s.type = "button"; s.setAttribute("aria-label", i + " stars"); s.addEventListener("click", (ev) => { ev.stopPropagation(); const p = { rating: e.rating === i ? 0 : i }; if (S.tab === "rating" && S.draft[e.id] !== undefined) p.note = S.draft[e.id]; setField(e, p); }); w.appendChild(s); }
    return w;
  }
  function snapAudio() { const a = document.querySelector("#music-view audio"); S.resume = a && S.playId ? { id: S.playId, t: a.currentTime || 0, paused: a.paused } : null; }
  function setField(e, patch) {
    api.set(e.id, patch).then((r) => {
      snapAudio();
      if (r && r.ok) { if (patch.rating !== undefined) e.rating = patch.rating; if (patch.favorite !== undefined) e.favorite = patch.favorite; if (patch.note !== undefined) { e.note = patch.note; delete S.draft[e.id]; } S.msg = ""; }
      else window.alert("Could not save (" + ((r && r.reason) || "unknown") + ").");
      render();
    }).catch(() => window.alert("Could not save."));
  }

  function paintHead() {
    headHost.textContent = ""; headHost.className = "mu-head";
    headHost.append(el("b", "mu-title", "My Music"));
    const c = S.items ? F.counts(S.items) : null;
    headHost.appendChild(el("span", "mu-sub", S.loading ? "Loading..." : c ? c.all + " tracks, " + c.rated + " rated, " + c.favorites + " favorites" : ""));
    headHost.appendChild(el("span", "mu-sp"));
    const r = btn("Refresh", "mu-btn", () => refresh()); r.disabled = S.loading; headHost.append(r, btn("Close", "mu-btn", close));
  }
  function paintTabs() {
    tabHost.textContent = ""; tabHost.className = "mu-tabs";
    Object.keys(TABS).forEach((k) => { const b = btn(TABS[k], "mu-btn" + (S.tab === k ? " mu-on" : ""), () => { S.tab = k; S.openId = null; render(); }); b.dataset.tab = k; tabHost.appendChild(b); });
  }
  function paintFilters() {
    filterHost.textContent = ""; filterHost.className = "mu-filters"; if (S.tab !== "library" || !S.items || !S.items.length) { filterHost.className = "hidden"; return; }
    const q = el("input", "mu-search"); q.type = "search"; q.placeholder = "Search title, kind, prompt..."; q.value = S.f.q; q.setAttribute("aria-label", "Search music");
    q.addEventListener("input", () => { S.f.q = q.value; clearTimeout(qTimer); qTimer = setTimeout(() => { recompute(); paintBody(); paintHead(); }, 120); });
    const fav = btn("Favorites only", "mu-btn" + (S.f.favOnly ? " mu-on" : ""), () => { S.f.favOnly = !S.f.favOnly; snapAudio(); render(); });
    const sort = el("select", "mu-search"); sort.setAttribute("aria-label", "Sort");
    [["file", "Sort: library order"], ["rating", "Sort: rating"], ["bpm", "Sort: BPM"], ["title", "Sort: title"]].forEach(([v, t]) => { const o = el("option", "", t); o.value = v; if (S.f.sort === v) o.selected = true; sort.appendChild(o); });
    sort.addEventListener("change", () => { S.f.sort = sort.value; snapAudio(); render(); });
    const min = el("select", "mu-search"); min.setAttribute("aria-label", "Minimum rating");
    [0, 1, 2, 3, 4, 5].forEach((n) => { const o = el("option", "", n ? "Rating " + n + "+" : "Any rating"); o.value = String(n); if (S.f.minRating === n) o.selected = true; min.appendChild(o); });
    min.addEventListener("change", () => { S.f.minRating = Number(min.value); snapAudio(); render(); });
    filterHost.append(q, fav, sort, min);
  }
  function renderRow(e) {
    const r = el("div", "mu-row" + (S.openId === e.id ? " mu-sel" : "")); r.tabIndex = 0; r.dataset.id = e.id;
    const fav = el("button", "mu-star" + (e.favorite ? " mu-lit" : ""), e.favorite ? "♥" : "♡"); fav.type = "button"; fav.setAttribute("aria-label", "Favorite");
    fav.addEventListener("click", (ev) => { ev.stopPropagation(); setField(e, { favorite: !e.favorite }); });
    r.append(fav, el("span", "mu-name", e.title), el("span", "mu-meta", [e.kind, e.bpm ? e.bpm + " BPM" : "", e.durationS ? Math.round(e.durationS) + " s" : ""].filter(Boolean).join(" · ")), stars(e));
    if (!e.playable) r.appendChild(el("span", "mu-meta mu-warn", "no audio"));
    const go = () => { S.openId = S.openId === e.id ? null : e.id; if (S.openId && S.playId !== e.id) dropAudio(); render(); };
    r.addEventListener("click", go); r.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); go(); } });
    return r;
  }
  function empty(title, text) { const c = el("section", "mu-empty"); c.append(el("b", "", title), el("p", "", text)); return c; }
  function paintBody() {
    bodyHost.textContent = "";
    if (!S.items) { bodyHost.appendChild(el("p", "mu-empty", S.loading ? "Loading..." : "")); return; }
    if (!S.items.length) { bodyHost.appendChild(empty("No music", REASON[S.reason] || "The library has no tracks yet.")); return; }
    if (S.tab === "generate" || S.tab === "preview") {
      bodyHost.appendChild(el("p", "mu-soon", S.tab === "generate" ? "Generate (coming later): ask the local ACE-Step music maker for a new track from here. For now agents generate tracks and add them to the library." : "Preview (coming later): try a track under a video clip before you use it."));
      return;
    }
    if (S.tab === "rating") { paintRating(); return; }
    if (!S.shown.length) { const c = empty("No track matches", "Change the search or the filters."); c.appendChild(btn("Clear filters", "mu-btn", () => { S.f = { q: "", favOnly: false, minRating: 0, sort: S.f.sort }; render(); })); bodyHost.appendChild(c); return; }
    const list = el("div", "mu-list"); S.shown.forEach((e) => list.appendChild(renderRow(e))); bodyHost.appendChild(list);
  }
  function paintRating() {
    const todo = S.items.filter((e) => !e.rating && e.playable);
    if (!todo.length) { bodyHost.appendChild(empty("Everything is rated", "Every playable track has a rating. Change one in the Library tab.")); return; }
    const e = todo[0], c = el("section", "mu-empty"); c.dataset.rating = e.id;
    c.append(el("b", "", e.title), el("p", "mu-sub", todo.length + " left to rate. " + [e.kind, e.bpm ? e.bpm + " BPM" : ""].filter(Boolean).join(" · ")));
    if (e.prompt) c.appendChild(el("p", "", e.prompt));
    c.appendChild(audioNode(e.id, true)); c.appendChild(stars(e));
    const note = el("textarea", "mu-note"); note.placeholder = "Optional note"; note.value = S.draft[e.id] !== undefined ? S.draft[e.id] : e.note; note.setAttribute("aria-label", "Note"); note.addEventListener("input", () => { S.draft[e.id] = note.value; }); c.appendChild(note);
    const row = el("div"); row.append(btn("Save note", "mu-btn", () => setField(e, { note: note.value })), btn("Skip", "mu-btn", () => { S.items.push(S.items.splice(S.items.indexOf(e), 1)[0]); dropAudio(); render(); }));
    c.appendChild(row); bodyHost.appendChild(c);
  }
  function paintPanel() {
    panelHost.textContent = "";
    const e = S.items && S.tab === "library" && S.openId != null ? S.items.find((x) => x.id === S.openId) : null;
    if (!e || (S.shown && !S.shown.includes(e))) { S.openId = null; panelHost.classList.add("hidden"); return; }
    const kv = (k, v, node) => { if (!v && !node) return; const r = el("div", "mu-kv"); r.append(el("span", "mu-k", k), node || el("span", "mu-v", v)); panelHost.appendChild(r); };
    panelHost.append(el("b", "mu-title", e.title), el("div", "mu-sub", e.id));
    panelHost.appendChild(audioNode(e.id, true));
    kv("Rating note", e.note); kv("Source", e.source); kv("Creator", e.creator); kv("Licence", e.licence); kv("Licence link", e.licenceUrl);
    kv("Attribution", e.attributionRequired ? (e.attributionText || "Required (text missing!)") : "Not required");
    kv("Licence proof file", e.hasProof ? "On file" : "None on file"); kv("Content-ID notes", e.contentIdNotes); kv("Made with", [e.model, e.prompt].filter(Boolean).join(": ")); kv("Added", e.downloadedOn);
    if (e.usedIn.length) kv("Used in", e.usedIn.join(", "));
    const msg = el("div", "mu-sub");
    panelHost.appendChild(btn("Copy dispute pack", "mu-btn", () => {
      api.dispute(e.id).then((r) => { if (!r || !r.ok) { msg.textContent = "Could not build the pack (" + ((r && r.reason) || "unknown") + ")."; return; }
        return navigator.clipboard.writeText(r.text).then(() => { msg.textContent = e.hasProof ? "Copied: licence, proof file and generation log row." : "Copied: licence and generation log row (no proof file on record)."; }, () => { msg.textContent = "The clipboard refused the text."; }); }).catch(() => { msg.textContent = "Could not build the pack."; });
    }));
    panelHost.append(msg, el("div", "mu-sub", S.playId === e.id ? S.msg : "")); panelHost.classList.remove("hidden");
  }
  function recompute() { S.shown = S.items ? F.apply(S.items, S.f) : null; }
  function render() {
    const a = document.activeElement, keep = a && a !== document.body && (tabHost.contains(a) || filterHost.contains(a)) && a.dataset && a.dataset.tab ? "[data-tab=\"" + a.dataset.tab + "\"]" : null;
    recompute(); paintHead(); paintTabs(); paintFilters(); paintBody(); paintPanel();
    if (keep) { const b = tabHost.querySelector(keep); if (b) b.focus(); }
  }
  function refresh() {
    if (S.loading) return Promise.resolve();
    S.loading = true; paintHead();
    return api.load().then((r) => { if (r && r.ok) { S.items = r.items; S.reason = ""; } else { S.items = []; S.reason = (r && r.reason) || "unreadable"; } })
      .catch(() => { S.items = []; S.reason = "unreadable"; }).then(() => { S.loading = false; if (open) render(); });
  }
  const onDocKey = (e) => { if (e.key === "Escape" && !(e.target && /INPUT|TEXTAREA|SELECT/.test(e.target.tagName))) { if (S.openId != null) { S.openId = null; render(); } else close(); } };
  function openView() {
    if (open) return; open = true;
    document.body.classList.add("music-open"); view.classList.remove("hidden"); if (navEl) navEl.classList.add("active");
    document.addEventListener("keydown", onDocKey); render(); refresh();
  }
  function close() {
    if (!open) return; open = false; clearTimeout(qTimer); dropAudio();
    document.removeEventListener("keydown", onDocKey);
    document.body.classList.remove("music-open"); view.classList.add("hidden"); if (navEl) navEl.classList.remove("active");
    S.items = null; S.shown = null; S.openId = null; S.reason = ""; S.msg = ""; S.draft = {}; S.resume = null; S.fresh = false;
    headHost.textContent = ""; tabHost.textContent = ""; filterHost.textContent = ""; bodyHost.textContent = ""; panelHost.textContent = "";
  }
  window.musicView = { toggle(nav) { if (nav) navEl = nav; open ? close() : openView(); }, close };
})();
