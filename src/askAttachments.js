// ASK ATTACHMENTS (v1.156.0, Security, 2026-11-13). An ask filed with shared_tools\ask_iddo.py may carry "attachments": [{type, path|url, label}] so the
// owner can CLICK the file / folder / link and SEE image thumbnails instead of copying a path out of plain text. Shown in the waiting bar, the inline cards and the THYRA dock.
// Pure logic + the main-side open/thumbnail service; main.js wires the IPC, src/renderer/ask-attach.js draws it.
//
// RULES (read before changing):
//  1. The renderer NEVER passes a path or URL. It sends {askId, index}; main re-reads the ask file through a file descriptor (never the syncGuard cache), normalises the
//     list again and acts on the entry at that index. So only what is written in the ask file can be opened, and a changed file changes what a click does (the seal
//     binds the list the owner saw: sealedAnswers.qhash includes it, so an answer given after a change is refused).
//  2. link -> http/https only, opened with shell.openExternal. file/folder/image -> the existing openPath pipeline (plain local path, allowed roots, allow-listed
//     extension, realpath, rate limit). Nothing is ever executed.
//  3. Thumbnails are generated HERE (nativeImage), capped in source size and in the size of the data URL, and cached. The renderer only gets a data: URL.
"use strict";
const fs = require("fs"), path = require("path");

const MAX_ATTACH = 6, MAX_LABEL = 80, MAX_REF = 500, TYPES = ["image", "file", "folder", "link"];
const IMAGE_EXTS = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "tif", "tiff"];   // svg is never decoded (nativeImage cannot, and it can carry script)
const MAX_SRC_BYTES = 30 * 1024 * 1024, MAX_PIXELS = 40e6, MAX_DATA_URL = 1500 * 1024, THUMB_PX = 260, BIG_PX = 1500;

function cleanText(s, max) { return Array.from(String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]+/g, " ").replace(/\s+/g, " ").trim()).slice(0, max).join(""); }   // slice by code points: shared_tools\sealed_verify.py counts the same way
function extOf(p) { const m = /\.([A-Za-z0-9]{1,5})$/.exec(String(p)); return m ? m[1].toLowerCase() : ""; }
// A link is valid ONLY in its canonical form (the form the browser URL class returns AND sealed_verify.py builds): both sides refuse anything they would rewrite,
// so the ref hashed by JS and by Python is always the identical string (a rewrite on one side only broke the seal).
const URL_OK = /^[A-Za-z0-9._~:\/?#@!$&()*+,;=%\[\]-]+$/;
function hostOk(h) {
  if (/^\[[0-9a-f:.]+\]$/.test(h)) return true;
  if (!/^[a-z0-9.-]+$/.test(h)) return false;
  if (/^[0-9.]+$/.test(h) || /^[0-9]/.test(h.split(".").pop())) return /^(\d{1,3}\.){3}\d{1,3}$/.test(h) && h.split(".").every((x) => Number(x) <= 255 && String(Number(x)) === x);
  return !h.split(".").some((l) => !l || l[0] === "-" || l[l.length - 1] === "-");
}
function safeUrl(u) {
  u = String(u).replace(/^ +| +$/g, "");
  if (u.length > MAX_REF || !URL_OK.test(u) || /\?(#|$)|#$/.test(u)) return null;
  let x; try { x = new URL(u); } catch (e) { return null; }
  if (x.protocol !== "http:" && x.protocol !== "https:") return null;
  if (x.username || x.password) return null;   // user:pass@host is a phishing shape, never opened
  if (!hostOk(x.hostname) || x.href !== u) return null;
  return u;
}
// Accepts the file form {type, path|url, label} AND the normalised form {type, label, ref}. Returns [{type, label, ref}] (invalid entries dropped, max 6),
// or [] when there is nothing valid. Idempotent: normalize(normalize(x)) equals normalize(x).
function normalize(list) {
  const out = [];
  for (const a of Array.isArray(list) ? list : []) {
    if (out.length >= MAX_ATTACH) break;
    if (!a || typeof a !== "object") continue;
    const type = String(a.type || "").toLowerCase();
    if (TYPES.indexOf(type) < 0) continue;
    let ref = String(a.ref != null ? a.ref : type === "link" ? (a.url != null ? a.url : a.path) : (a.path != null ? a.path : a.url) || "").replace(/^ +| +$/g, "");
    if (!ref || ref.length > MAX_REF || /[\u0000-\u001f]/.test(ref)) continue;
    if (type === "link") { ref = safeUrl(ref); if (!ref) continue; }
    else if (type === "image" && IMAGE_EXTS.indexOf(extOf(ref)) < 0) continue;
    const label = cleanText(a.label, MAX_LABEL) || (type === "link" ? ref.replace(/^https?:\/\//, "").slice(0, 60) : path.basename(ref.replace(/[\\/]+$/, "")) || ref);
    out.push({ type, label, ref });
  }
  return out;
}
// what the seal binds: type, label, ref in a fixed order (an empty list contributes NOTHING, so asks without attachments hash exactly as before)
function canonical(list) { return normalize(list).map((a) => [a.type, a.label, a.ref]); }
function sameList(a, b) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }

// Pixel size from the file header only (no decode): nativeImage decodes in the main process, so a tiny file that DECLARES 30000x30000 pixels must be refused first.
// Returns {w,h} or null (unknown format / unreadable -> no preview, the click still opens the viewer).
function readDims(buf) {
  try {
    if (buf.length > 24 && buf.toString("latin1", 1, 4) === "PNG") return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
    if (buf.length > 10 && buf.toString("latin1", 0, 3) === "GIF") return { w: buf.readUInt16LE(6), h: buf.readUInt16LE(8) };
    if (buf.length > 26 && buf.toString("latin1", 0, 2) === "BM") { const hs = buf.readUInt32LE(14); return hs === 12 ? { w: buf.readUInt16LE(18), h: buf.readUInt16LE(20) } : { w: Math.abs(buf.readInt32LE(18)), h: Math.abs(buf.readInt32LE(22)) }; }
    if (buf.length > 30 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") {
      const f = buf.toString("latin1", 12, 16);
      if (f === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
      if (f === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
      if (f === "VP8L") { const b = buf.readUInt32LE(21); return { w: (b & 0x3fff) + 1, h: ((b >> 14) & 0x3fff) + 1 }; }
      return null;
    }
    if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2;
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) { i++; continue; }
        const m = buf[i + 1];
        if (m === 0xff) { i++; continue; }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
        if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01) { i += 2; continue; }
        i += 2 + buf.readUInt16BE(i + 2);
      }
    }
  } catch (e) { /* fall through */ }
  return null;
}
function fileDims(real) {
  let fd = -1; try { fd = fs.openSync(real, "r"); const b = Buffer.alloc(262144), n = fs.readSync(fd, b, 0, b.length, 0); return readDims(b.subarray(0, n)); } catch (e) { return null; } finally { if (fd >= 0) try { fs.closeSync(fd); } catch (e) { /* ignore */ } }
}

// deps = { readOne(id)->ask|null, opener:{check(path)->{ok,real,kind,why}, open(path)->Promise<{ok,error?}>}, openExternal(url)->Promise, image:{load(real)->{w,h,dataUrl(maxPx,quality)}|null}, statSize(real)->number, dims(real)->{w,h}|null }
function createService(deps) {
  const cache = new Map();   // key real|size|px -> dataUrl (small LRU)
  function pick(askId, index) {
    const ask = deps.readOne(askId);
    if (!ask) return { ok: false, error: "that question is already answered or withdrawn" };
    const list = normalize(ask.attachments), i = Number(index);
    if (!Number.isInteger(i) || i < 0 || i >= list.length) return { ok: false, error: "no such attachment" };
    return { ok: true, att: list[i] };
  }
  // asFolder (v1.211.3, Iddo 2026-12-24): open the FOLDER that holds a file/image attachment (the same opener checks apply to the folder path)
  async function open(askId, index, asFolder) {
    const p = pick(askId, index); if (!p.ok) return p;
    const a = p.att;
    try {
      if (a.type === "link") { await deps.openExternal(a.ref); return { ok: true, what: "link" }; }
      let target = a.ref;
      if (asFolder === true && a.type !== "folder") {
        const i = Math.max(target.lastIndexOf("\\"), target.lastIndexOf("/"));
        if (i < 3) return { ok: false, error: "no folder to show" };
        target = target.slice(0, i);
      }
      const r = await deps.opener.open(target);
      return r && r.ok ? { ok: true, what: a.type } : { ok: false, error: String(r && r.error || "could not open").slice(0, 160) };
    } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 160) }; }
  }
  // big=false -> a small thumbnail; big=true -> the enlarged view. Returns { ok, dataUrl, w, h } (w,h = original size).
  async function thumb(askId, index, big) {
    const p = pick(askId, index); if (!p.ok) return p;
    const a = p.att; if (a.type !== "image") return { ok: false, error: "not an image" };
    const c = deps.opener.check(a.ref);
    if (!c.ok) return { ok: false, error: c.why || "cannot open" };
    if (c.kind !== "file" || IMAGE_EXTS.indexOf(extOf(c.real)) < 0) return { ok: false, error: "not an image file" };
    let size = 0; try { size = deps.statSize(c.real); } catch (e) { return { ok: false, error: "cannot read" }; }
    if (!(size > 0) || size > MAX_SRC_BYTES) return { ok: false, error: "image too large for a preview (" + Math.round(size / 1048576) + " MB)" };
    const dm = deps.dims ? deps.dims(c.real) : null;
    if (!dm || !(dm.w > 0) || !(dm.h > 0)) return { ok: false, error: "no preview for this picture format (use Open in viewer)" };
    if (dm.w * dm.h > MAX_PIXELS) return { ok: false, error: "picture too large for a preview (" + dm.w + "x" + dm.h + ")" };
    const px = big ? BIG_PX : THUMB_PX, key = c.real + "|" + size + "|" + px;
    if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
    let img = null; try { img = deps.image.load(c.real); } catch (e) { img = null; }
    if (!img) return { ok: false, error: "cannot decode this image" };
    let dataUrl = "";
    try { dataUrl = img.dataUrl(px, big ? 85 : 78); } catch (e) { return { ok: false, error: "cannot make a preview" }; }
    if (!/^data:image\/(jpeg|png);base64,/.test(dataUrl) || dataUrl.length > MAX_DATA_URL) {
      try { dataUrl = img.dataUrl(big ? 900 : 160, 60); } catch (e) { return { ok: false, error: "cannot make a preview" }; }
      if (dataUrl.length > MAX_DATA_URL) return { ok: false, error: "preview too large" };
    }
    const v = { ok: true, dataUrl, w: img.w, h: img.h };
    cache.set(key, v); if (cache.size > 40) cache.delete(cache.keys().next().value);
    return v;
  }
  return { open, thumb };
}
// the nativeImage-backed loader main.js passes in (kept here so the pure part above stays testable without electron)
function electronImage(nativeImage) {
  return {
    load(real) {
      const img = nativeImage.createFromPath(real); if (!img || img.isEmpty()) return null;
      const s = img.getSize();
      return { w: s.width, h: s.height, dataUrl(maxPx, q) {
        const k = Math.min(1, maxPx / Math.max(s.width, s.height)), r = k < 1 ? img.resize({ width: Math.max(1, Math.round(s.width * k)), quality: "good" }) : img;
        return "data:image/jpeg;base64," + r.toJPEG(q).toString("base64");
      } };
    },
  };
}
module.exports = { readDims, fileDims, normalize, canonical, sameList, createService, electronImage, safeUrl, MAX_ATTACH, TYPES, IMAGE_EXTS, THUMB_PX, BIG_PX };
