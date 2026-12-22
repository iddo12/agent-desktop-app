// Products data (v1.165.0). Reads <productsLibrary>/products.json (the physical products we are developing, with pictures of the product or its
// CAD design) into a clean, bounded list. Pure Node, no electron. The folder comes from the configuration (key productsLibrary), never from a built-in path.
// Everything from the file is untrusted: text is clipped, the stage is one of three words, an image must be a known picture type that sits really
// inside the library folder (no ".." and no symlink escape); the renderer only ever receives checked absolute image paths.
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_FILE = 4 * 1024 * 1024;     // products.json larger than this is refused
const MAX_ITEMS = 2000;
const MAX_IMAGES = 30;
const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif"]);
const MODEL_EXTS = { ".stl": "stl", ".glb": "glb" };
const MAX_MODEL = 80 * 1024 * 1024;   // a 3D model file larger than this is not offered
const STAGES = ["idea", "cad", "prototype", "released"];   // idea = concept only; cad = design exists only as CAD; prototype = a physical prototype exists; released = on sale
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, n);

function isInside(parent, child) { const rel = path.relative(parent, child); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); }

// -> absolute real path of a picture inside the library, or null
function resolveImage(dir, rel, realDir) {
  if (typeof rel !== "string" || !rel || rel.length > 300) return null;
  if (!IMAGE_EXTS.has(path.extname(rel).toLowerCase())) return null;
  const abs = path.resolve(dir, rel);
  if (!isInside(path.resolve(dir), abs)) return null;
  let real;
  try { real = fs.realpathSync.native(abs); if (!fs.statSync(real).isFile()) return null; } catch (e) { return null; }
  return isInside(realDir, real) ? real : null;
}

const MAX_GLB_JSON = 8 * 1024 * 1024;
// A .glb is offered only when it carries everything itself: any buffer or image "uri" that is not "data:" would make the viewer fetch something else.
function glbSelfContained(file) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(12);
    if (fs.readSync(fd, head, 0, 12, 0) !== 12 || head.toString("latin1", 0, 4) !== "glTF" || head.readUInt32LE(4) !== 2 || head.readUInt32LE(8) !== size) return false;
    // Walk every chunk: the viewer's loader uses the LAST JSON chunk it finds, so exactly one is allowed and it must come first.
    let doc, at = 12, chunks = 0;
    while (at < size) {
      const ch = Buffer.alloc(8);
      if (++chunks > 16 || fs.readSync(fd, ch, 0, 8, at) !== 8) return false;
      const len = ch.readUInt32LE(0), isJson = ch.toString("latin1", 4, 8) === "JSON";
      if (at + 8 + len > size || isJson !== (chunks === 1)) return false;
      if (isJson) {
        if (len < 2 || len > MAX_GLB_JSON) return false;
        const buf = Buffer.alloc(len);
        if (fs.readSync(fd, buf, 0, len, at + 8) !== len) return false;
        doc = JSON.parse(buf.toString("utf8"));
      }
      at += 8 + len;
    }
    const lists = [doc.buffers, doc.images];
    if (!lists.every((l) => l === undefined || Array.isArray(l))) return false;
    return [].concat(...lists.map((l) => l || [])).every((x) => !x || x.uri === undefined || (typeof x.uri === "string" && x.uri.startsWith("data:")));
  } catch (e) { return false; } finally { if (fd !== undefined) fs.closeSync(fd); }
}

// -> { abs, kind, size, name } of an optional 3D model (STL or GLB) that sits really inside one of the allowed roots (the library folder first, then
// e.g. the workspace root: roots are passed in by the caller, never built in), or null. The path in products.json is relative to a root.
function resolveModel(roots, rel) {
  if (typeof rel !== "string" || !rel || rel.length > 300 || path.isAbsolute(rel)) return null;
  const kind = MODEL_EXTS[path.extname(rel).toLowerCase()];
  if (!kind) return null;
  for (const root of roots || []) {
    try {
      const realRoot = fs.realpathSync.native(root);
      const abs = path.resolve(root, rel);
      if (!isInside(path.resolve(root), abs)) continue;
      const real = fs.realpathSync.native(abs); const st = fs.statSync(real);
      if (!st.isFile() || st.size > MAX_MODEL || st.size < 1 || !isInside(realRoot, real)) continue;
      if (kind === "glb" && !glbSelfContained(real)) continue;
      return { abs: real, kind, size: st.size, name: path.basename(real) };
    } catch (e) { /* try the next root */ }
  }
  return null;
}

function cleanEntry(s, dir, realDir, roots) {
  if (!s || typeof s !== "object" || !Number.isInteger(s.id) || s.id < 1) return null;
  const images = [];
  for (const r of (Array.isArray(s.images) ? s.images : []).slice(0, MAX_IMAGES)) { const f = resolveImage(dir, r, realDir); if (f && !images.includes(f)) images.push(f); }
  return {
    id: s.id, name: clip(s.name, 200).trim() || ("Product " + s.id),
    kind: s.kind === "personal" ? "personal" : "product",   // "personal" = Iddo's own things, shown on their own tab and never counted as products
    stage: s.stage === "product" ? "released" : STAGES.includes(s.stage) ? s.stage : "idea",   // "product" is the old name of released     // an unknown or missing stage counts as an idea, it never hides the entry
    summary: clip(s.summary, 300).trim(), notes: clip(s.notes, 3000),
    images, tags: (Array.isArray(s.tags) ? s.tags : []).map((t) => clip(t, 40).trim()).filter(Boolean).slice(0, 30),
    added: clip(s.added, 40), demo: s.demo === true,
    sharedSmallRig: Array.isArray(s.shared_with) && s.shared_with.some((x) => String(x).toLowerCase() === "smallrig"),   // manual switch for the private SmallRig page (v1.201.0)
    model: resolveModel(roots, s.model), modelMissing: typeof s.model === "string" && s.model !== "" && !resolveModel(roots, s.model),   // main keeps .abs; the renderer only gets kind / name / size
  };
}

// load(dir, extraRoots?) -> { ok:true, items:[...sorted by id], dir } | { ok:false, reason:"needs-setup"|"missing"|"unreadable"|"too-big" }
function load(dir, extraRoots) {
  if (!dir || typeof dir !== "string") return { ok: false, reason: "needs-setup" };
  let raw, realDir;
  try {
    realDir = fs.realpathSync.native(dir);
    const file = path.join(dir, "products.json");
    if (fs.statSync(file).size > MAX_FILE) return { ok: false, reason: "too-big" };
    raw = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (e) { return { ok: false, reason: e && e.code === "ENOENT" ? "missing" : "unreadable" }; }
  let doc;
  try { doc = JSON.parse(raw); } catch (e) { return { ok: false, reason: "unreadable" }; }
  const list = Array.isArray(doc) ? doc : doc && Array.isArray(doc.products) ? doc.products : null;
  if (!list) return { ok: false, reason: "unreadable" };
  const roots = [dir].concat((Array.isArray(extraRoots) ? extraRoots : []).filter((r) => typeof r === "string" && r));
  const seen = new Set(), items = [];
  for (const s of list.slice(0, MAX_ITEMS)) { const e = cleanEntry(s, dir, realDir, roots); if (e && !seen.has(e.id)) { seen.add(e.id); items.push(e); } }
  items.sort((a, b) => a.id - b.id);
  return { ok: true, items, dir };
}

module.exports = { load, resolveImage, resolveModel, isInside, STAGES, MAX_MODEL };
