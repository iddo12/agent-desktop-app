// ASK ATTACHMENTS, the drawing side (v1.156.0, Security, 2026-11-13). Shared by the waiting bar (waiting-queue.js), the inline cards (answer-once.js) and the THYRA
// dock rows (thyra-asks.js; the dock window loads this file too). src/askAttachments.js has the rules; the short version for THIS file:
//  - it never sees a path to open: a click sends only {askId, index} to main, which re-reads the ask file; thumbnails arrive as small data: URLs made in main
//  - only the owner's real click (isTrusted) does anything; every click gives instant feedback (busy text, then "Opened" or the reason it failed)
//  - 2 or more images are drawn side by side with A / B / C badges (the A/B preview); a click enlarges (lightbox: Esc / click outside / Close, arrows switch)
// textContent / img.src (data:) only, never innerHTML.
(function (root) {
  "use strict";
  var KIND = { file: "File", folder: "Folder", link: "Link", image: "Image" };
  var thumbs = {};   // askId|index|ref -> dataUrl (a repaint of the list must not reload every picture)
  var STYLE = [
    ".aa-wrap{margin:6px 0 4px;min-width:0;max-width:100%}",
    ".aa-imgs{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:6px}",
    ".aa-tile{flex:1 1 120px;max-width:100%;min-width:0;border:1px solid rgba(128,128,128,.45);border-radius:6px;padding:4px;background:rgba(128,128,128,.10);cursor:zoom-in;text-align:left;color:inherit;font:inherit}",
    ".aa-tile:hover,.aa-tile:focus-visible{border-color:#3b82f6;outline:2px solid rgba(59,130,246,.45)}",
    ".aa-tile img{display:block;width:100%;height:auto;max-height:190px;object-fit:contain;border-radius:3px;background:rgba(128,128,128,.15)}",
    ".aa-ph{display:flex;align-items:center;justify-content:center;min-height:70px;font-size:11px;opacity:.75;text-align:center;padding:4px;overflow-wrap:anywhere}",
    ".aa-cap{display:flex;gap:6px;align-items:baseline;font-size:11px;margin-top:3px;min-width:0;overflow-wrap:anywhere}",
    ".aa-badge{flex:none;font-weight:700;background:#3b82f6;color:#fff;border-radius:3px;padding:0 5px}",
    ".aa-chips{display:flex;flex-wrap:wrap;gap:6px}",
    ".aa-chip{max-width:100%;min-width:0;white-space:normal;overflow-wrap:anywhere;text-align:left;border:1px solid rgba(128,128,128,.5);border-radius:5px;background:rgba(59,130,246,.12);color:inherit;font:inherit;font-size:12px;padding:3px 8px;cursor:pointer}",
    ".aa-chip:hover,.aa-chip:focus-visible{border-color:#3b82f6;outline:2px solid rgba(59,130,246,.45)}",
    ".aa-chip[disabled]{opacity:.75;cursor:progress}",
    ".aa-chip b{font-weight:600;opacity:.8;margin-right:4px}",
    ".aa-ok{border-color:#16a34a}",
    ".aa-err{color:#dc2626;font-size:11px;margin-top:3px;overflow-wrap:anywhere}",
    ".aa-lb{position:fixed;inset:0;z-index:2147483000;background:rgba(0,0,0,.82);display:flex;flex-direction:column;align-items:center;justify-content:flex-start;overflow:auto;padding:16px;gap:8px;color:#fff;font:13px system-ui,sans-serif}",
    ".aa-lb img{max-width:100%;max-height:calc(100vh - 110px);object-fit:contain;background:#222;border-radius:4px}",
    ".aa-lb .aa-lbbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:center}",
    ".aa-lb button{font:inherit;color:#fff;background:#374151;border:1px solid #6b7280;border-radius:5px;padding:4px 12px;cursor:pointer}",
    ".aa-lb button:hover,.aa-lb button:focus-visible{background:#2563eb;outline:2px solid #93c5fd}",
  ].join("");
  function ensureStyle() {
    if (document.getElementById("aa-style")) return;
    var s = document.createElement("style"); s.id = "aa-style"; s.textContent = STYLE; (document.head || document.documentElement).appendChild(s);
  }
  function mk(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  var letter = function (n) { return String.fromCharCode(65 + n); };

  function loadThumb(api, askId, i, ref, big) {
    var key = askId + "|" + i + "|" + ref + (big ? "|big" : "");
    if (thumbs[key]) return Promise.resolve({ ok: true, dataUrl: thumbs[key] });
    if (!api || !api.askAttachThumb) return Promise.resolve({ ok: false, error: "not available here" });
    return Promise.resolve(api.askAttachThumb(askId, i, !!big)).then(function (r) {
      if (r && r.ok && r.dataUrl) thumbs[key] = r.dataUrl;
      return r || { ok: false, error: "no answer" };
    }, function (e) { return { ok: false, error: String(e && e.message || e) }; });
  }

  // an "open" click: instant busy state (the button text changes before anything is awaited), then the result in words.
  // textEl = the element whose text is the button's label (restored afterwards).
  function doOpen(api, askId, i, btn, textEl, errBox, asFolder) {
    if (!api || !api.askAttachOpen) { errBox.textContent = "Cannot open from this window."; return Promise.resolve(); }
    var label = textEl.textContent; btn.disabled = true; errBox.textContent = ""; textEl.textContent = "Opening...";
    var restore = function () { textEl.textContent = label; btn.disabled = false; btn.classList.remove("aa-ok"); };
    return Promise.resolve(api.askAttachOpen(askId, i, asFolder === true)).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
      if (r && r.ok) { textEl.textContent = "Opened"; btn.classList.add("aa-ok"); setTimeout(restore, 1600); }
      else { restore(); errBox.textContent = "Could not open: " + String((r && r.error) || "unknown error"); errBox.setAttribute("role", "alert"); }
    });
  }

  var lb = null;
  function closeLightbox() { if (lb) { document.removeEventListener("keydown", lb.key, true); lb.node.remove(); lb = null; } }
  function openLightbox(o) {
    closeLightbox();
    var imgs = o.images, pos = o.pos;
    var node = mk("div", "aa-lb"); node.setAttribute("role", "dialog"); node.setAttribute("aria-label", "Image preview");
    var img = mk("img"), cap = mk("div", "aa-lbcap", ""), bar = mk("div", "aa-lbbar"), err = mk("div", "aa-err", "");
    var prev = mk("button", "", "Previous"), next = mk("button", "", "Next"), opn = mk("button", "", "Open in viewer"), cls = mk("button", "", "Close");
    [prev, next, opn, cls].forEach(function (b) { b.type = "button"; });
    function show(p) {
      pos = (p + imgs.length) % imgs.length; var it = imgs[pos];
      cap.textContent = (imgs.length > 1 ? letter(pos) + ": " : "") + it.label; img.removeAttribute("src"); img.alt = it.label; err.textContent = "";
      var small = thumbs[o.askId + "|" + it.index + "|" + it.ref]; if (small) img.src = small;   // the small one at once, the big one when it arrives
      cap.dataset.state = "loading";
      loadThumb(o.api, o.askId, it.index, it.ref, true).then(function (r) {
        if (!lb || imgs[pos] !== it) return;
        if (r.ok) { img.src = r.dataUrl; cap.dataset.state = "ready"; } else { err.textContent = "Could not load the picture: " + (r.error || "unknown error"); cap.dataset.state = "error"; }
      });
    }
    prev.addEventListener("click", function (e) { if (e.isTrusted) show(pos - 1); });
    next.addEventListener("click", function (e) { if (e.isTrusted) show(pos + 1); });
    cls.addEventListener("click", function (e) { if (e.isTrusted) closeLightbox(); });
    opn.addEventListener("click", function (e) { if (e.isTrusted) doOpen(o.api, o.askId, imgs[pos].index, opn, opn, err); });
    node.addEventListener("click", function (e) { if (e.isTrusted && e.target.tagName !== "BUTTON") closeLightbox(); });
    var key = function (e) {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeLightbox(); }
      else if (e.key === "ArrowLeft" && imgs.length > 1) { e.preventDefault(); show(pos - 1); }
      else if (e.key === "ArrowRight" && imgs.length > 1) { e.preventDefault(); show(pos + 1); }
    };
    document.addEventListener("keydown", key, true);
    if (imgs.length > 1) bar.append(prev, next);
    var fld = mk("button", "", "Show folder"); fld.type = "button";   // v1.211.3
    fld.addEventListener("click", function (e) { if (e.isTrusted) doOpen(o.api, o.askId, imgs[pos].index, fld, fld, err, true); });
    bar.append(opn, fld, cls);
    node.append(bar, img, cap, err); document.body.appendChild(node); lb = { node: node, key: key };
    show(pos); cls.focus();
  }

  // opts = { api, askId, attachments:[{type,label,ref}] } -> a DOM node
  function render(opts) {
    ensureStyle();
    var api = opts.api, askId = opts.askId, list = Array.isArray(opts.attachments) ? opts.attachments : [];
    var wrap = mk("div", "aa-wrap"), images = [], others = [];
    list.forEach(function (a, i) { var x = { type: a.type, label: a.label, ref: a.ref, index: i }; (a.type === "image" ? images : others).push(x); });
    if (images.length) {
      var row = mk("div", "aa-imgs");
      images.forEach(function (it, n) {
        var tile = mk("button", "aa-tile"); tile.type = "button"; tile.title = "Click to enlarge: " + it.label; tile.setAttribute("aria-label", "Enlarge " + it.label);
        var ph = mk("div", "aa-ph", "Loading picture...");
        var cap = mk("div", "aa-cap"); if (images.length > 1) cap.appendChild(mk("span", "aa-badge", letter(n))); cap.appendChild(mk("span", "", it.label));
        tile.append(ph, cap);
        loadThumb(api, askId, it.index, it.ref, false).then(function (r) {
          if (r.ok) { var im = mk("img"); im.alt = it.label; im.src = r.dataUrl; if (ph.parentNode === tile) tile.replaceChild(im, ph); }
          else { ph.textContent = "No preview: " + (r.error || "unknown"); }
        });
        tile.addEventListener("click", function (e) { if (e.isTrusted) openLightbox({ api: api, askId: askId, images: images, pos: n }); });
        row.appendChild(tile);
      });
      wrap.appendChild(row);
    }
    if (others.length) {
      var chips = mk("div", "aa-chips"), err = mk("div", "aa-err", "");
      others.forEach(function (it) {
        var b = mk("button", "aa-chip"); b.type = "button"; b.appendChild(mk("b", "", KIND[it.type] || "Open"));
        var t = mk("span", "aa-t", it.label); b.appendChild(t);
        b.title = it.type === "link" ? "Opens " + it.ref + " in your browser" : "Opens " + it.ref;
        b.addEventListener("click", function (e) { if (e.isTrusted) doOpen(api, askId, it.index, b, t, err); });
        chips.appendChild(b);
        if (it.type === "file") {   // v1.211.3: always offer the folder too
          var fb = mk("button", "aa-chip"); fb.type = "button"; fb.appendChild(mk("b", "", "Folder"));
          var ft = mk("span", "aa-t", "Show folder"); fb.appendChild(ft); fb.title = "Opens the folder that holds this file";
          fb.addEventListener("click", function (e) { if (e.isTrusted) doOpen(api, askId, it.index, fb, ft, err, true); });
          chips.appendChild(fb);
        }
      });
      wrap.append(chips, err);
    }
    return wrap;
  }
  root.AskAttach = { render: render, closeLightbox: closeLightbox };
})(typeof window !== "undefined" ? window : globalThis);
