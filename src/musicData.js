// My Music data (v1.206.0). Reads <musicLibrary>/library.json (schema my-music/1: free / own-generated music with its licence proof) into a clean, bounded list.
// Pure Node, no electron. The folder comes from the configuration (key musicLibrary), never from a built-in path. Everything from the file is untrusted:
// text is clipped, an audio file must be a known audio type that sits really inside the library folder (no "..", no symlink escape, no UNC / \\?\ path).
// The ONLY writes are setFields (rating 0-5, favorite, rating note) into library.json itself, atomically (temp file + rename), other fields untouched.
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_FILE = 8 * 1024 * 1024;       // library.json larger than this is refused
const MAX_ITEMS = 5000;
const MAX_AUDIO = 60 * 1024 * 1024;     // an audio file larger than this is not offered
const AUDIO_EXTS = { ".mp3": "audio/mpeg", ".wav": "audio/wav", ".flac": "audio/flac", ".ogg": "audio/ogg" };
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, n);
const isInside = (parent, child) => { const rel = path.relative(parent, child); return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel); };
const badPath = (p) => typeof p !== "string" || !p || p.length > 400 || p.startsWith("\\\\") || p.startsWith("//") || p.includes("\0") || /^[\\/]{2}[?.][\\/]/.test(p);

// -> { abs, mime, size } of an audio file really inside the library, or null. rel is relative to the library folder.
function resolveAudio(dir, rel) {
  if (badPath(rel) || path.isAbsolute(rel)) return null;
  const mime = AUDIO_EXTS[path.extname(rel).toLowerCase()];
  if (!mime) return null;
  try {
    const realDir = fs.realpathSync.native(dir);
    const abs = path.resolve(dir, rel);
    if (!isInside(path.resolve(dir), abs)) return null;
    const real = fs.realpathSync.native(abs); const st = fs.statSync(real);
    if (!st.isFile() || st.size < 1 || st.size > MAX_AUDIO || !isInside(realDir, real)) return null;
    return { abs: real, mime, size: st.size };
  } catch (e) { return null; }
}
// -> real path of a licence proof file (any text-ish file) inside the library, or null
function resolveProof(dir, rel) {
  if (badPath(rel) || path.isAbsolute(rel)) return null;
  try {
    const realDir = fs.realpathSync.native(dir); const abs = path.resolve(dir, rel);
    if (!isInside(path.resolve(dir), abs)) return null;
    const real = fs.realpathSync.native(abs); const st = fs.statSync(real);
    return st.isFile() && st.size <= 1024 * 1024 && isInside(realDir, real) ? real : null;
  } catch (e) { return null; }
}
const bpmOf = (id, title) => { const m = /(?:^|[_\s-])(\d{2,3})[a-z]?$/.exec(String(id || "")) || /\b(\d{2,3})\s*bpm\b/i.exec(String(title || "")); const n = m ? Number(m[1]) : 0; return n >= 40 && n <= 220 ? n : 0; };

function cleanEntry(s, dir) {
  if (!s || typeof s !== "object" || typeof s.id !== "string" || !/^[A-Za-z0-9_.-]{1,120}$/.test(s.id)) return null;
  const g = s.generated_with && typeof s.generated_with === "object" ? s.generated_with : null;
  const rating = Number.isInteger(s.rating) && s.rating >= 1 && s.rating <= 5 ? s.rating : 0;
  return {
    id: s.id, title: clip(s.title, 200).trim() || s.id, kind: clip(s.kind, 40), bpm: bpmOf(s.id, s.title),
    playable: !!resolveAudio(dir, s.file),
    source: clip(s.source, 200), sourceUrl: clip(s.source_url, 400), creator: clip(s.creator, 200),
    licence: clip(s.licence, 300), licenceUrl: clip(s.licence_url, 400), hasProof: !!resolveProof(dir, s.licence_proof_file),
    attributionRequired: s.attribution_required === true, attributionText: clip(s.attribution_text, 500),
    downloadedOn: clip(s.downloaded_on, 40), contentIdNotes: clip(s.content_id_notes, 800),
    prompt: g ? clip(g.prompt, 1000) : "", model: g ? clip(g.model, 100) : "", durationS: g && Number.isFinite(g.duration_s) ? g.duration_s : 0,
    favorite: s.favorite === true, rating, note: clip(s.rating_note, 500),
    usedIn: (Array.isArray(s.used_in) ? s.used_in : []).map((x) => clip(x, 120)).filter(Boolean).slice(0, 30),
  };
}
function readDoc(dir) {
  if (!dir || typeof dir !== "string") return { ok: false, reason: "needs-setup" };
  let raw;
  try {
    fs.realpathSync.native(dir);
    const file = path.join(dir, "library.json");
    if (fs.statSync(file).size > MAX_FILE) return { ok: false, reason: "too-big" };
    raw = fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "");
  } catch (e) { return { ok: false, reason: e && e.code === "ENOENT" ? "missing" : "unreadable" }; }
  let doc;
  try { doc = JSON.parse(raw); } catch (e) { return { ok: false, reason: "unreadable" }; }
  if (!doc || !Array.isArray(doc.tracks)) return { ok: false, reason: "unreadable" };
  return { ok: true, doc };
}
// load(dir) -> { ok:true, items:[...in file order], dir } | { ok:false, reason }
function load(dir) {
  const r = readDoc(dir); if (!r.ok) return r;
  const seen = new Set(), items = [];
  for (const s of r.doc.tracks.slice(0, MAX_ITEMS)) { const e = cleanEntry(s, dir); if (e && !seen.has(e.id)) { seen.add(e.id); items.push(e); } }
  return { ok: true, items, dir };
}
// raw track record (for audio path / dispute pack), or null
function rawTrack(dir, id) { const r = readDoc(dir); return r.ok ? r.doc.tracks.find((t) => t && t.id === id) || null : null; }

// setFields(dir, id, {rating?:0-5, favorite?:bool, note?:string}) -> { ok } | { ok:false, reason }. Re-reads the file, changes ONE track, writes atomically, keeps a one-time backup.
function setFields(dir, id, patch) {
  const r = readDoc(dir); if (!r.ok) return r;
  const t = r.doc.tracks.find((x) => x && x.id === id);
  if (!t) return { ok: false, reason: "no-such-track" };
  if (patch && patch.rating !== undefined) { if (!Number.isInteger(patch.rating) || patch.rating < 0 || patch.rating > 5) return { ok: false, reason: "bad-input" }; t.rating = patch.rating === 0 ? null : patch.rating; }
  if (patch && patch.favorite !== undefined) { if (typeof patch.favorite !== "boolean") return { ok: false, reason: "bad-input" }; t.favorite = patch.favorite; }
  if (patch && patch.note !== undefined) { if (typeof patch.note !== "string") return { ok: false, reason: "bad-input" }; t.rating_note = clip(patch.note, 500); }
  try {
    const file = path.join(dir, "library.json"), tmp = file + ".tmp_" + process.pid;
    const bak = file + ".bak_adnew"; if (!fs.existsSync(bak)) fs.copyFileSync(file, bak);
    fs.writeFileSync(tmp, JSON.stringify(r.doc, null, 2) + "\n", "utf8"); fs.renameSync(tmp, file);
    return { ok: true };
  } catch (e) { return { ok: false, reason: "write-failed:" + String((e && e.code) || e) + " " + String((e && e.syscall) || "") + " " + String((e && e.path) || "") }; }
}
// disputePack(dir, id) -> plain text: licence, proof file text, generation row. Everything bounded.
function disputePack(dir, id) {
  const t = rawTrack(dir, id); if (!t) return null;
  const L = [], add = (k, v) => { if (v !== undefined && v !== null && v !== "") L.push(k + ": " + clip(typeof v === "object" ? JSON.stringify(v) : v, 1500)); };
  L.push("DISPUTE PACK - " + clip(t.title, 200) + " (" + t.id + ")");
  add("File", t.file); add("Kind", t.kind); add("Source", t.source); add("Source URL", t.source_url); add("Creator", t.creator);
  add("Licence", t.licence); add("Licence URL", t.licence_url); add("Attribution required", t.attribution_required === true ? "yes" : "no"); add("Attribution text", t.attribution_text);
  add("Downloaded / generated on", t.downloaded_on); add("Content-ID notes", t.content_id_notes);
  if (t.generated_with && typeof t.generated_with === "object") { L.push("Generation log row:"); for (const k of Object.keys(t.generated_with).slice(0, 12)) add("  " + clip(k, 40), t.generated_with[k]); }
  const proof = resolveProof(dir, t.licence_proof_file);
  if (proof) { try { L.push("Licence proof file (" + path.basename(proof) + "):"); L.push(fs.readFileSync(proof, "utf8").slice(0, 8000)); } catch (e) { /* skip */ } }
  else if (t.licence_proof_file) L.push("Licence proof file: " + clip(t.licence_proof_file, 200) + " (not found inside the library)");
  return L.join("\n");
}
module.exports = { load, rawTrack, resolveAudio, resolveProof, setFields, disputePack, isInside, AUDIO_EXTS, MAX_AUDIO };
