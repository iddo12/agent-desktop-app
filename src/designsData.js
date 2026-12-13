// My Designs data (v1.125.0). Reads the shared style library (styles.json + its preview files) and turns it into a clean, bounded list
// for the page. Pure Node, no electron. The library folder comes from the configuration (key styleLibrary), never from a built-in path.
// Everything from the file is untrusted: text is clipped, colours are checked, a preview must be a known media type that sits really
// inside the library folder (no ".." and no symlink escape); the renderer only ever receives the checked absolute preview path.
"use strict";
const fs = require("fs");
const path = require("path");
const { cleanSlideNames } = require("./designsFilter");

const MAX_FILE = 8 * 1024 * 1024;     // styles.json larger than this is refused
const MAX_ITEMS = 5000;
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const VIDEO_EXTS = new Set([".mp4", ".webm"]);
const PARTNER_KEY = "partner";           // folder + origin tag the sync tool uses for the other side's designs (<library>/<PARTNER_KEY>/styles.json)
const PARTNER_ID_BASE = 100000;       // partner design "M-N" gets the internal integer id 100000+N so every IPC keeps taking an integer
const PARTNER_ID = /^M-(\d{1,5})$/;
const HEX = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/;
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, n);

function isInside(parent, child) { const rel = path.relative(parent, child); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); }

// -> { file, kind:"image"|"video" } or null
function resolvePreview(dir, rel, realDir) {
  if (typeof rel !== "string" || !rel || rel.length > 300) return null;
  const ext = path.extname(rel).toLowerCase();
  const kind = IMAGE_EXTS.has(ext) ? "image" : VIDEO_EXTS.has(ext) ? "video" : null;
  if (!kind) return null;
  const abs = path.resolve(dir, rel);
  if (!isInside(path.resolve(dir), abs)) return null;
  let real;
  try { real = fs.realpathSync.native(abs); if (!fs.statSync(real).isFile()) return null; } catch (e) { return null; }
  if (!isInside(realDir, real)) return null;
  return { file: real, kind };
}

function inferType(s, kind) {
  if (s.type === "motion" || s.type === "still" || s.type === "transition" || s.type === "effect" || s.type === "carousel") return s.type;
  const ext = path.extname(String(s.preview || "")).toLowerCase();
  return kind === "video" || ext === ".gif" ? "motion" : "still";
}

// Carousel slides: bare safe image names (see designsFilter.cleanSlideNames), each resolved inside slidesDir and checked like a preview.
// -> list of absolute real paths (unreadable / escaping / non-image names are dropped).
const MAX_SLIDE_BYTES = 3 * 1024 * 1024;   // same cap as the partner pull
const fileSize = (f) => { try { return fs.statSync(f).size; } catch (e) { return Infinity; } };
function resolveSlides(slidesDir, names, realDir) {
  const out = [];
  for (const n of cleanSlideNames(names)) {
    const r = resolvePreview(slidesDir, n, realDir);
    if (r && r.kind === "image" && fileSize(r.file) <= MAX_SLIDE_BYTES) out.push(r.file);
  }
  return out;
}

// opt = { id, label, origin } overrides the id for the partner list (already validated by the caller)
function cleanEntry(s, dir, realDir, opt) {
  if (!s || typeof s !== "object") return null;
  if (!opt && (!Number.isInteger(s.id) || s.id < 1)) return null;
  const id = opt ? opt.id : s.id;
  let pv = resolvePreview(dir, s.preview, realDir);
  const slides = resolveSlides(path.join(dir, opt && opt.origin === PARTNER_KEY ? PARTNER_KEY : "", "previews"), s.slides, realDir);
  if (!pv && slides.length) pv = { file: slides[0], kind: "image" };   // a carousel with no contact sheet shows slide 1 as its card thumbnail
  const palette = (Array.isArray(s.palette) ? s.palette : []).map((c) => String(c).trim()).filter((c) => HEX.test(c)).slice(0, 12);
  const ref = clip(s.reference, 500).trim();
  return {
    id, label: opt ? opt.label : "#" + id, origin: opt ? opt.origin : "",
    name: clip(s.name, 200) || ("Design " + (opt ? opt.label : id)), group: clip(s.group, 120),
    type: inferType(s, pv && pv.kind), slides, kind: clip(s.kind, 40),
    tags: (Array.isArray(s.tags) ? s.tags : []).map((t) => clip(t, 40).trim()).filter(Boolean).slice(0, 30),
    status: s.status === "approved" ? "approved" : "draft",
    previewFile: pv ? pv.file : "", previewKind: pv ? pv.kind : "none",
    source: clip(s.source, 500), reference: ref, referenceIsUrl: /^https?:\/\/\S+$/i.test(ref),
    palette, notes: clip(s.notes, 1000), addedBy: clip(s.added_by, 80), added: clip(s.added, 40),
    durationS: Number.isFinite(s.duration_s) && s.duration_s > 0 ? s.duration_s : 0,
  };
}

// The other side's synced designs: <dir>/<PARTNER_KEY>/styles.json. Any problem = an empty list (the main list never fails because of it).
function loadPartner(dir, realDir) {
  try {
    const file = path.join(dir, PARTNER_KEY, "styles.json");
    if (fs.statSync(file).size > MAX_FILE) return [];
    const doc = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
    const list = doc && Array.isArray(doc.styles) ? doc.styles : [];
    const out = [], seen = new Set();
    for (const s of list.slice(0, MAX_ITEMS)) {
      const m = s && typeof s === "object" && typeof s.id === "string" ? PARTNER_ID.exec(s.id) : null;
      if (!m || Number(m[1]) < 1) continue;
      const id = PARTNER_ID_BASE + Number(m[1]);
      if (seen.has(id)) continue;
      const e = cleanEntry(s, dir, realDir, { id, label: "M-" + Number(m[1]), origin: PARTNER_KEY });
      if (e) { seen.add(id); out.push(e); }
    }
    return out.sort((a, b) => a.id - b.id);
  } catch (e) { return []; }
}

// Third-party collections: <collectionsDir>/<name>/styles.json (schema lensvid.style_library.collection), each with its own collection/creator/licence
// and its own previews folder. An entry's number is its integer "num" (200001+, above the partner range) and its label is its own id (e.g. "MD-001").
// Any problem with one collection skips only that collection; the main list never fails because of it.
const COLLECTION_NUM_MIN = 200000, COLLECTION_MAX = 20, COLLECTION_ID = /^[A-Za-z0-9_-]{1,12}$/;
function loadCollections(root) {
  const out = [];
  if (!root || typeof root !== "string") return out;
  let names;
  try { names = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().slice(0, COLLECTION_MAX); } catch (e) { return out; }
  const seen = new Set();
  for (const name of names) {
    try {
      const dir = path.join(root, name), file = path.join(dir, "styles.json");
      const realDir = fs.realpathSync.native(dir);
      if (fs.statSync(file).size > MAX_FILE) continue;
      const doc = JSON.parse(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
      if (!doc || !Array.isArray(doc.styles)) continue;
      const meta = { collection: clip(doc.collection, 80) || name, creator: clip(doc.creator, 80), licence: clip(doc.licence, 40) };
      for (const s of doc.styles.slice(0, MAX_ITEMS)) {
        if (!s || typeof s !== "object" || !Number.isInteger(s.num) || s.num <= COLLECTION_NUM_MIN || s.num > COLLECTION_NUM_MIN + 99999 || seen.has(s.num)) continue;
        const label = typeof s.id === "string" && COLLECTION_ID.test(s.id) ? s.id : "C-" + (s.num - COLLECTION_NUM_MIN);
        const e = cleanEntry(s, dir, realDir, { id: s.num, label, origin: "collection" });
        if (e) { seen.add(s.num); out.push(Object.assign(e, meta)); }
      }
    } catch (e) { /* skip this collection */ }
  }
  return out.sort((a, b) => a.id - b.id);
}

// load(dir, collectionsDir?) -> { ok:true, items:[...sorted by id], dir } | { ok:false, reason:"needs-setup"|"missing"|"unreadable"|"too-big" }
function load(dir, collectionsDir) {
  if (!dir || typeof dir !== "string") return { ok: false, reason: "needs-setup" };
  const file = path.join(dir, "styles.json");
  let raw, realDir;
  try {
    realDir = fs.realpathSync.native(dir);
    const st = fs.statSync(file);
    if (st.size > MAX_FILE) return { ok: false, reason: "too-big" };
    raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (e) { return { ok: false, reason: e && e.code === "ENOENT" ? "missing" : "unreadable" }; }
  let doc;
  try { doc = JSON.parse(raw); } catch (e) { return { ok: false, reason: "unreadable" }; }
  const list = doc && Array.isArray(doc.styles) ? doc.styles : null;
  if (!list) return { ok: false, reason: "unreadable" };
  const seen = new Set(), items = [];
  for (const s of list.slice(0, MAX_ITEMS)) {
    const e = cleanEntry(s, dir, realDir);
    if (e && !seen.has(e.id)) { seen.add(e.id); items.push(e); }
  }
  items.sort((a, b) => a.id - b.id);
  for (const e of loadPartner(dir, realDir)) if (!seen.has(e.id)) { seen.add(e.id); items.push(e); }   // after the own list, by number
  for (const e of loadCollections(collectionsDir)) if (!seen.has(e.id)) { seen.add(e.id); items.push(e); }
  return { ok: true, items, dir };
}

// What the renderer gets: no filesystem facts beyond the preview path; the source path is shown as text only.
const publicItem = (e) => ({ id: e.id, label: e.label, origin: e.origin, name: e.name, group: e.group, type: e.type, kind: e.kind, tags: e.tags, status: e.status, slides: e.slides || [], preview: e.previewFile, previewKind: e.previewKind, source: e.source, reference: e.reference, referenceIsUrl: e.referenceIsUrl, palette: e.palette, notes: e.notes, addedBy: e.addedBy, added: e.added, durationS: e.durationS, collection: e.collection || "", creator: e.creator || "", licence: e.licence || "" });

function findById(dir, id, collectionsDir) { const r = load(dir, collectionsDir); if (!r.ok) return null; return r.items.find((e) => e.id === id) || null; }

module.exports = { resolveSlides, load, loadCollections, publicItem, findById, resolvePreview, isInside, HEX };
