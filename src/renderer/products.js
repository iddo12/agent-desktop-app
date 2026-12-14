// Products view (v1.165.0, read only). Loaded on first click of the Products entry (products-nav.js), not at startup.
// A gallery of the physical products we are developing: cards with the cover picture (loads when scrolled into view), name, stage chip and summary.
// Tabs: All / Ideas / CAD / Prototype / Released (one per stage, all shown even when empty). Click a card for the side panel: all pictures, notes, tags.
// LIGHT/PRIVACY: textContent only; no polling; the list is read when the view opens and when Refresh is clicked, and is dropped when the view closes.
// The renderer sends main only "load" and, for a product that has a 3D model, that product's numeric id (the model bytes come back through main, never a path).
// A product with a model opens in a 3D viewer (modules/products-viewer.js, loaded on demand): drag to orbit, wheel to zoom. Picture/3D buttons switch; any failure keeps the picture.
(function () {
  "use strict";
  const api = window.api && window.api.products;
  const F = window.ProductsFilter;
  if (!api || !F) return;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function btn(label, cls, onClick) { const b = el("button", cls || "pd-btn", label); b.type = "button"; b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); onClick(ev); }); return b; }
  const fileUrl = (p) => { const q = String(p).replace(/\\/g, "/"); const enc = (x) => x.split("/").map(encodeURIComponent).join("/").replace(/^([A-Za-z])%3A/, "$1:"); return q.startsWith("//") ? "file://" + enc(q.slice(2)) : "file:///" + enc(q); };
  const STAGE_LABEL = { idea: "Idea", cad: "CAD", prototype: "Prototype", released: "Released" };
  const TAB_LABEL = { all: "All", ideas: "Ideas", cad: "CAD", prototype: "Prototype", released: "Released" };
  const TAB_EMPTY = {
    ideas: "No ideas right now. A product that is only a concept shows up here.",
    cad: "Nothing is at the CAD stage right now. A product whose design exists only as CAD (no physical part yet) shows up here.",
    prototype: "No prototypes right now. A product with a physical prototype or sample shows up here.",
    released: "Nothing is released yet. A product that is on sale shows up here.",
  };
  // Stage icons: small line drawings built with createElementNS (text and SVG nodes only, no markup strings). Change the shapes here to restyle.
  const ICON_PATHS = {
    idea: ["M9 18h6", "M10 21h4", "M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z"],
    cad: ["M12 2l8 4.5v9L12 20l-8-4.5v-9z", "M12 11.5L4 7", "M12 11.5L20 7", "M12 11.5V20"],
    prototype: ["M14.7 6.3a4 4 0 0 0-5.4 5.1L3 17.7 6.3 21l6.3-6.3a4 4 0 0 0 5.1-5.4l-2.6 2.6-2.4-.6-.6-2.4z"],
    released: ["M5 12.5l4.5 4.5L19 7.5"],
  };
  function stageIcon(stage, size) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", String(size || 12)); svg.setAttribute("height", String(size || 12));
    svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true");
    (ICON_PATHS[stage] || ICON_PATHS.idea).forEach((d) => { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.appendChild(p); });
    return svg;
  }

  // ---------------------------------------------------------------- lazy loading (one observer, created on first need, no polling)
  let io = null;
  let bodyHost = null;
  function lazy(n) {
    if (!("IntersectionObserver" in window)) { n.src = n.dataset.src; return; }
    if (!io) io = new IntersectionObserver((entries) => {
      for (const en of entries) if (en.isIntersecting) { if (en.target.dataset.src && !en.target.src) en.target.src = en.target.dataset.src; io.unobserve(en.target); }
    }, { root: bodyHost, rootMargin: "200px" });
    io.observe(n);
  }

  // ---------------------------------------------------------------- render functions
  function renderNoImage(e) {   // same-height placeholder: big stage icon + words, never a broken box
    const w = el("span", "pd-noprev pd-noprev-" + e.stage); w.append(stageIcon(e.stage, 44), el("span", "pd-noprev-t", "No image yet"));
    return w;
  }
  function renderCover(e) {
    const box = el("div", "pd-prev");
    if (e.images.length) { const im = el("img"); im.alt = e.name; im.decoding = "async"; im.dataset.src = fileUrl(e.images[0]); lazy(im); box.appendChild(im); }
    else box.appendChild(renderNoImage(e));
    return box;
  }
  // "3D" badge: shown on every product that has a model (can be turned in the viewer). Small cube outline + the word, so it reads without colour.
  function badge3d() {
    const NS = "http://www.w3.org/2000/svg", b = el("span", "pd-3dbadge"); b.title = "3D model: drag to turn it";
    const svg = document.createElementNS(NS, "svg"); svg.setAttribute("viewBox", "0 0 24 24"); svg.setAttribute("width", "13"); svg.setAttribute("height", "13");
    svg.setAttribute("fill", "none"); svg.setAttribute("stroke", "currentColor"); svg.setAttribute("stroke-width", "2"); svg.setAttribute("stroke-linecap", "round"); svg.setAttribute("stroke-linejoin", "round"); svg.setAttribute("aria-hidden", "true");
    ["M12 2l8 4.5v9L12 20l-8-4.5v-9z", "M12 11.5L4 7", "M12 11.5L20 7", "M12 11.5V20"].forEach((d) => { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d); svg.appendChild(p); });
    b.append(svg, el("span", "", "3D")); return b;
  }
  function stageChip(e) { const c = el("span", "pd-chip pd-chip-" + e.stage); c.append(stageIcon(e.stage, 12), el("span", "", STAGE_LABEL[e.stage] || e.stage)); return c; }

  function renderCard(e, S) {
    const c = el("button", "pd-card" + (S.openId === e.id ? " pd-sel" : "")); c.type = "button"; c.dataset.id = String(e.id);
    c.setAttribute("aria-label", "Product " + e.name + ", " + (STAGE_LABEL[e.stage] || e.stage) + (e.model ? ", has a 3D model" : ""));
    const top = el("div", "pd-card-top");
    top.append(renderCover(e), el("span", "pd-num", "#" + e.id));
    if (e.model) top.appendChild(badge3d());
    if (e.images.length > 1) top.appendChild(el("span", "pd-count", e.images.length + " pictures"));
    const body = el("div", "pd-card-body");
    const line = el("div", "pd-card-line"); const nm = el("b", "pd-name", e.name); nm.title = e.name; line.append(nm, stageChip(e));
    if (e.demo) line.appendChild(el("span", "pd-chip pd-chip-demo", "demo"));
    body.appendChild(line);
    if (e.summary) body.appendChild(el("div", "pd-summary", e.summary));
    c.append(top, body);
    c.addEventListener("click", () => S.onOpen(e.id));
    return c;
  }

  function renderPanel(e, S) {
    const p = el("aside", "pd-panel"); p.setAttribute("aria-label", "Product " + e.name + " details");
    const head = el("div", "pd-panel-head");
    head.append(el("b", "pd-panel-name", e.name), stageChip(e), el("span", "pd-sp"), btn("Close", "pd-btn", S.onClosePanel));
    const big = el("div", "pd-prev pd-prev-big");
    const sel = Math.min(S.imgIdx || 0, Math.max(0, e.images.length - 1));
    const want3d = !!e.model && S.mode !== "pic" && !S.model3dFail[e.id];
    if (want3d) { big.classList.add("pd-3d"); big.dataset.model = String(e.id); big.appendChild(el("span", "pd-3d-load", "Loading 3D model...")); }
    else if (e.images.length) { const im = el("img"); im.alt = e.name + ", picture " + (sel + 1); im.src = fileUrl(e.images[sel]); big.appendChild(im); }
    else big.appendChild(renderNoImage(e));
    p.append(head, big);
    if (e.modelMissing && !e.model) p.appendChild(el("div", "pd-3d-bar")).appendChild(el("span", "pd-3d-note", "The 3D model file was not found, so only the picture is shown."));
    if (e.model) {
      const bar = el("div", "pd-3d-bar"); bar.appendChild(badge3d());
      if (want3d) { bar.appendChild(el("span", "pd-3d-hint", "Drag to turn, scroll to zoom")); if (e.images.length) bar.appendChild(btn("Show picture", "pd-btn", () => S.onMode("pic"))); }
      else {
        if (S.model3dFail[e.id]) bar.appendChild(el("span", "pd-3d-note", "The 3D model could not be shown, so the picture is shown."));
        else bar.appendChild(btn("Show 3D model", "pd-btn", () => S.onMode("3d")));
      }
      p.appendChild(bar);
    }
    if (e.images.length > 1 && !want3d) {
      const th = el("div", "pd-thumbs");
      e.images.forEach((f, i) => {
        const b = el("button", "pd-thumb" + (i === sel ? " pd-on" : "")); b.type = "button"; b.setAttribute("aria-label", "Picture " + (i + 1));
        const im = el("img"); im.alt = ""; im.loading = "lazy"; im.src = fileUrl(f); b.appendChild(im);
        b.addEventListener("click", () => S.onPick(i)); th.appendChild(b);
      });
      p.appendChild(th);
    }
    const row = (label, node) => { const r = el("div", "pd-kv"); r.append(el("span", "pd-k", label), node); return r; };
    const facts = el("div", "pd-facts");
    facts.appendChild(row("Stage", stageChip(e)));
    if (e.summary) facts.appendChild(row("Summary", el("span", "pd-v", e.summary)));
    if (e.notes) facts.appendChild(row("Notes", el("span", "pd-v", e.notes)));
    if (e.tags.length) { const t = el("div", "pd-tags"); e.tags.forEach((x) => t.appendChild(el("span", "pd-tag", x))); facts.appendChild(row("Tags", t)); }
    if (e.added) facts.appendChild(row("Added", el("span", "pd-v", e.added.slice(0, 10))));
    p.appendChild(facts);
    if (S.canShare && e.kind !== "personal") {   // v1.201.0: manual switch for the private SmallRig page; nothing is ever shared automatically
      const box = el("div", "pd-share"); const on = !!e.sharedSmallRig;
      box.appendChild(el("span", "pd-k", "SmallRig page"));
      box.appendChild(el("span", "pd-v", on ? "Shown on the private SmallRig page" : "Not on the SmallRig page"));
      const sb = btn(S.sharing ? "Working..." : (on ? "Remove from SmallRig page" : "Send to SmallRig page"), "pd-btn", () => S.onShare(e.id, !on)); sb.disabled = !!S.sharing;
      box.appendChild(sb);
      p.appendChild(box);
    }
    return p;
  }

  function renderHeader(S) {
    const head = el("div", "pd-head");
    const personal = S.f.scope === "personal", word = personal ? " personal items" : " products";
    const other = S.items ? F.inScope(S.items, personal ? "product" : "personal").length : 0;
    const n = S.items ? F.inScope(S.items, S.f.scope).length : 0, shown = S.shown ? S.shown.length : 0;
    head.append(el("b", "pd-title", "My Products"), el("span", "pd-sub", S.items ? (shown === n ? n + word : shown + " of " + n + word) + (other ? "  ·  " + other + (personal ? " products" : " personal items") + " in the other list" : "") : ""), el("span", "pd-sp"));
    const rb = btn(S.loading ? "Refreshing..." : "Refresh", "pd-btn pd-pri", S.onRefresh); rb.disabled = !!S.loading;
    head.appendChild(rb);
    return head;
  }

  function renderFilters(S) {
    const bar = el("div", "pd-filters");
    const sc = el("div", "pd-scope"); sc.setAttribute("role", "group"); sc.setAttribute("aria-label", "List");   // two separate lists: real products and Iddo's personal things
    [["product", "Products"], ["personal", "Personal use"]].forEach(([k, label]) => {
      const on = (S.f.scope || "product") === k, c = F.inScope(S.items, k).length;
      const b = btn(label + " (" + c + ")", "pd-scope-b" + (on ? " pd-on" : ""), () => { if (on) return; S.f = { scope: k, tab: "all", q: "" }; S.tabPicked = false; S.openId = null; S.onFilter(false); }); b.dataset.scope = k; b.setAttribute("aria-pressed", on ? "true" : "false"); sc.appendChild(b);
    });
    bar.appendChild(sc);
    const seg = el("div", "pd-seg"); seg.setAttribute("role", "group"); seg.setAttribute("aria-label", "Show");
    const cn = F.counts(S.items, S.f.scope);
    F.TABS.forEach((k) => {
      const on = (S.f.tab || "all") === k;
      const b = btn(TAB_LABEL[k] + " (" + cn[k] + ")", "pd-seg-b" + (on ? " pd-on" : ""), () => { S.f.tab = k; S.tabPicked = true; S.onFilter(false); }); b.dataset.tab = k; b.setAttribute("aria-pressed", on ? "true" : "false"); seg.appendChild(b);
    });
    const q = el("input", "pd-search"); q.type = "search"; q.placeholder = "Search name, tag, #number..."; q.value = S.f.q || ""; q.setAttribute("aria-label", (S.f.scope === "personal") ? "Search personal items" : "Search products");
    q.addEventListener("input", () => { S.f.q = q.value; S.onFilter(true); });
    const row2 = el("div", "pd-filters-row"); row2.append(seg, q); bar.appendChild(row2);
    return bar;
  }

  function renderEmpty(reason) {
    const c = el("section", "pd-empty");
    if (reason === "needs-setup" && window.NeedsSetup) { c.appendChild(window.NeedsSetup.card("products")); return c; }
    if (reason === "unreadable" || reason === "too-big") { c.append(el("b", "", "The products list could not be read"), el("p", "pd-text", "products.json exists but is not readable. Ask an agent to run: python products.py list")); return c; }
    c.appendChild(el("b", "", reason === "missing" ? "No products yet - the library has no products.json" : "No products yet"));
    c.appendChild(el("p", "pd-text", "READ FIRST: this page only shows what is in <products library>/products.json (the folder is set in Setup). Agents add products with the shared tool:"));
    c.appendChild(el("pre", "pd-code", "python shared_tools/products/products.py add --name \"...\" --stage idea --summary \"...\" --image <picture file>\npython shared_tools/products/products.py set-stage 3 cad"));
    c.appendChild(el("p", "pd-text", "Stages: idea (concept only), cad (design exists only as CAD), prototype (a physical prototype exists), released (on sale); each has its own tab. Then click Refresh."));
    return c;
  }

  // ---------------------------------------------------------------- shell, state and data
  const view = el("div"); view.id = "products-view"; view.className = "hidden";
  const headHost = el("div"), filterHost = el("div");
  bodyHost = el("div", "pd-body");
  const panelHost = el("div", "pd-panel-host hidden");
  const main = el("div", "pd-main"); main.append(filterHost, bodyHost);
  const split = el("div", "pd-split"); split.append(main, panelHost);
  view.append(headHost, split);
  document.getElementById("main-panel").appendChild(view);

  const S = { items: null, shown: null, reason: "", loading: false, openId: null, imgIdx: 0, mode: "3d", model3dFail: {}, viewer: null, viewerToken: 0, f: { tab: "all", q: "" } };
  let open = false, navEl = null, qTimer = null;

  function paintBody() {
    if (io) { io.disconnect(); io = null; }
    bodyHost.textContent = "";
    if (!S.items) { bodyHost.appendChild(el("p", "pd-text pd-pad", S.loading ? "Loading..." : "")); return; }
    if (!S.items.length) { bodyHost.appendChild(renderEmpty(S.reason)); return; }
    if (!S.shown.length) {
      const c = el("section", "pd-empty");
      const tabOnly = !(S.f.q || "").trim() && TAB_EMPTY[S.f.tab];
      const emptyPersonal = !tabOnly && S.f.scope === "personal" && !(S.f.q || "").trim();
      const noProducts = !tabOnly && S.f.scope !== "personal" && !(S.f.q || "").trim() && !F.inScope(S.items, "product").length;
      c.append(el("b", "", noProducts ? "No products yet" : tabOnly ? "Nothing in " + TAB_LABEL[S.f.tab] + " yet" : emptyPersonal ? "No personal items yet" : "No product matches"));
      if (emptyPersonal) c.appendChild(el("p", "pd-text", "This list is for your own things that are not LensVid products. An agent adds one with: python shared_tools/products/products.py add --kind personal --name \"...\" --model file.stl"));
      if (noProducts) c.appendChild(el("p", "pd-text", "Everything in the library is in the Personal use list. Switch to it with the button above."));
      if (tabOnly) c.appendChild(el("p", "pd-text", TAB_EMPTY[S.f.tab]));
      if (!noProducts) c.appendChild(btn(tabOnly ? "Show all" : "Clear filters", "pd-btn", () => { S.f = { scope: S.f.scope, tab: "all", q: "" }; render(); }));
      bodyHost.appendChild(c); return;
    }
    const grid = el("div", "pd-grid"), frag = document.createDocumentFragment();
    S.shown.forEach((e) => frag.appendChild(renderCard(e, S)));
    grid.appendChild(frag); bodyHost.appendChild(grid);
  }
  function dropViewer() { S.viewerToken++; if (S.viewer) { try { S.viewer.dispose(); } catch (x) { /* ignore */ } S.viewer = null; } }
  function mount3d(e) {
    const host = panelHost.querySelector(".pd-3d"); if (!host) return;
    const token = S.viewerToken;
    const fail = () => { if (token !== S.viewerToken) return; S.model3dFail[e.id] = true; paintPanel(); };
    Promise.all([api.model(e.id), import("./modules/products-viewer.js")]).then(([r, mod]) => {
      if (token !== S.viewerToken) return null;
      if (!r || !r.ok) throw new Error("no model");
      return mod.mount(host, { kind: r.kind, data: r.data }).then((v) => {
        if (token !== S.viewerToken) { v.dispose(); return; }
        S.viewer = v; const ld = host.querySelector(".pd-3d-load"); if (ld) ld.remove();
      });
    }).catch(() => fail());
  }
  function paintPanel() {
    dropViewer();
    panelHost.textContent = "";
    const e = S.items && S.openId != null ? S.items.find((x) => x.id === S.openId) : null;
    if (!e || (S.shown && !S.shown.some((x) => x.id === e.id))) { S.openId = null; panelHost.classList.add("hidden"); return; }
    panelHost.appendChild(renderPanel(e, S)); panelHost.classList.remove("hidden");
    if (e.model && S.mode !== "pic" && !S.model3dFail[e.id]) mount3d(e);
  }
  function paintHead() { headHost.textContent = ""; headHost.appendChild(renderHeader(S)); }
  function paintFilters() { filterHost.textContent = ""; if (S.items && S.items.length) filterHost.appendChild(renderFilters(S)); }
  function recompute() { S.shown = S.items ? F.apply(S.items, S.f) : null; }
  function render() {
    const a = document.activeElement, keep = a && filterHost.contains(a) && (a.dataset.scope || a.dataset.tab) ? (a.dataset.scope ? "[data-scope=\"" + a.dataset.scope + "\"]" : "[data-tab=\"" + a.dataset.tab + "\"]") : null;   // keep keyboard focus on the pressed button
    recompute(); paintHead(); paintFilters(); paintBody(); paintPanel();
    if (keep) { const b = filterHost.querySelector(keep); if (b) b.focus(); }
  }
  function markSel() { bodyHost.querySelectorAll(".pd-card").forEach((c) => c.classList.toggle("pd-sel", c.dataset.id === String(S.openId))); }

  S.onFilter = (typing) => {
    if (typing) { clearTimeout(qTimer); qTimer = setTimeout(() => { recompute(); paintHead(); paintBody(); }, 120); return; }   // typing: redraw cards only, the search box keeps focus
    render();
  };
  S.onOpen = (id) => { S.imgIdx = 0; S.mode = "3d"; S.openId = S.openId === id ? null : id; markSel(); paintPanel(); };
  S.onClosePanel = () => { S.openId = null; markSel(); paintPanel(); };
  S.onShare = (id, on) => {
    const it = S.items && S.items.find((x) => x.id === id); if (!it || !api.share || S.sharing) return;
    S.sharing = true; paintPanel();
    api.share(id, on).then((r) => { if (r && r.ok) it.sharedSmallRig = on; else window.alert("Could not change the SmallRig page switch (" + ((r && r.reason) || "unknown") + ")."); S.sharing = false; paintPanel(); }).catch(() => { S.sharing = false; window.alert("Could not change the SmallRig page switch."); paintPanel(); });
  };
  S.onPick = (i) => { S.imgIdx = i; paintPanel(); };
  S.onMode = (m) => { S.mode = m; paintPanel(); };

  function refresh() {
    if (S.loading) return Promise.resolve();
    S.loading = true; paintHead();
    return api.load().then((r) => {
      if (r && r.ok) { S.items = r.items; S.canShare = !!r.canShare; S.reason = ""; S.model3dFail = {}; } else { S.items = []; S.reason = (r && r.reason) || "unreadable"; }
    }).catch(() => { S.items = []; S.reason = "unreadable"; }).then(() => {
      S.loading = false;
      // a remembered stage tab that is empty for this list falls back to All (an explicit click on an empty tab is kept)
      if (S.items && S.items.length && !S.tabPicked && S.f.tab && S.f.tab !== "all" && !F.counts(S.items, S.f.scope)[S.f.tab]) S.f.tab = "all";
      if (open) render();
    });
  }
  S.onRefresh = () => refresh();

  const onDocKey = (e) => {
    if (e.key === "Escape") { if (S.openId != null) S.onClosePanel(); else close(); return; }
    if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && S.openId != null && S.items && !(e.target && e.target.tagName === "INPUT")) {   // arrows switch pictures while the panel is open
      const it = S.items.find((x) => x.id === S.openId);
      if (it && it.images.length > 1 && !(it.model && S.mode !== "pic" && !S.model3dFail[it.id])) { e.preventDefault(); const n = it.images.length; S.imgIdx = (S.imgIdx + (e.key === "ArrowRight" ? 1 : n - 1)) % n; paintPanel(); }
    }
  };
  function openView() {
    if (open) return;
    open = true;
    document.body.classList.add("products-open");
    view.classList.remove("hidden");
    if (navEl) navEl.classList.add("active");
    document.addEventListener("keydown", onDocKey);
    render(); refresh();
  }
  function close() {
    if (!open) return;
    open = false; clearTimeout(qTimer);
    document.removeEventListener("keydown", onDocKey);
    document.body.classList.remove("products-open");
    view.classList.add("hidden");
    if (navEl) navEl.classList.remove("active");
    if (io) { io.disconnect(); io = null; }
    dropViewer(); S.model3dFail = {};
    S.items = null; S.shown = null; S.openId = null; S.reason = "";    // nothing from the library stays in the page
    headHost.textContent = ""; filterHost.textContent = ""; bodyHost.textContent = ""; panelHost.textContent = "";
  }
  window.productsView = { toggle(nav) { if (nav) navEl = nav; open ? close() : openView(); }, close };
})();
