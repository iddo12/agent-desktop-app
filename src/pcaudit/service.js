// MONTHLY PC AUDIT tab inside My Research (main process, read-only, no electron import: everything is injected so tests can drive it).
// FOLDER CONVENTION (documented in agent-desktop\CLAUDE.md): the monthly audit job publishes one folder per month:
//   <shared reports>\pc_audit\<YYYY-MM>\PC_audit_<YYYY-MM-DD>.pdf   the full report (if summary.json names no pdf, the newest PC_audit_*.pdf is used)
//   <shared reports>\pc_audit\<YYYY-MM>\summary.json                optional: { month, date, headline, pdf, counts{open,fixed,back},
//        needsOwner[{ id, text, askId, owner, done }], fixed[{ text, undo }], canStart[{ text }] }   (owner = the agent who answers him)
// LEGACY: the first audit (2 Dec 2026) lives where it was made, shared_reports\use_the_week_2026-12-02\PC_audit\PC_audit_2026-12-02.pdf. Main passes it
// as legacy [{ month: "2026-12", dir }]; it is used only while pc_audit\2026-12 does not exist. Nothing in the shared reports is ever written or moved.
// The renderer only ever sends a month name (+ an item id); folders are fixed in main. Strings are clipped and type-checked; a bad or oversized
// file is counted and skipped, never fatal. Async on purpose (the files live in a synced folder).
"use strict";
const fsp = require("fs").promises;
const path = require("path");

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const REPORT_RE = /^PC_audit_\d{4}-\d{2}-\d{2}\.pdf$/i;
const PDF_RE = /^[^\\/:*?"<>|\u0000-\u001f]{1,120}\.pdf$/i;
const MAX_FILE_BYTES = 256 * 1024, MAX_MONTHS = 36, MAX_ROWS = 60;
const FIRST_RUN = [2027, 0];   // the 2 Dec 2026 audit counts as December; the first scheduled run is January 2027

const clip = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const count = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const rows = (v, f) => (Array.isArray(v) ? v.slice(0, MAX_ROWS).map((x, i) => (x && typeof x === "object" ? f(x, i) : null)).filter((x) => x && x.text) : []);

// first Friday of the month, 03:00 local, never before the first scheduled month
function nextRun(nowMs) {
  const n = new Date(nowMs);
  let y = n.getFullYear(), m = n.getMonth();
  if (y < FIRST_RUN[0] || (y === FIRST_RUN[0] && m < FIRST_RUN[1])) { y = FIRST_RUN[0]; m = FIRST_RUN[1]; }
  for (let i = 0; i < 3; i++, m++) {
    const first = new Date(y, m, 1, 3, 0, 0, 0);
    first.setDate(1 + ((5 - first.getDay() + 7) % 7));
    if (first.getTime() > nowMs) return first.getTime();
  }
  return 0;
}

function createService({ dir, legacy, now, log }) {
  const say = typeof log === "function" ? log : () => {};
  const clock = typeof now === "function" ? now : () => Date.now();
  const legacyDirs = Array.isArray(legacy) ? legacy.filter((l) => l && typeof l.month === "string" && MONTH_RE.test(l.month) && typeof l.dir === "string") : [];

  async function isFile(f) { try { return (await fsp.lstat(f)).isFile(); } catch (e) { return false; } }

  // the folder of one month: pc_audit\<month>, else a legacy folder; null when neither is a real folder (a link or junction is not one)
  async function monthDirs(month) {
    const out = [];
    for (const c of [dir ? path.join(dir, month) : null].concat(legacyDirs.filter((l) => l.month === month).map((l) => l.dir))) {
      if (!c) continue;
      try { if ((await fsp.lstat(c)).isDirectory()) out.push(c); } catch (e) { /* not there */ }
    }
    return out;
  }
  async function newestReportPdf(d) {
    try {
      const names = (await fsp.readdir(d)).filter((n) => REPORT_RE.test(n)).sort().reverse();
      for (const n of names) if (await isFile(path.join(d, n))) return n;
    } catch (e) { /* none */ }
    return "";
  }

  // the first candidate folder that holds a readable report wins (an empty or broken pc_audit month falls back to the legacy folder)
  async function readMonth(month) {
    for (const mdir of await monthDirs(month)) { const r = await readIn(month, mdir); if (r) return r; }
    return null;
  }
  async function readIn(month, mdir) {
    let j = null;
    try {
      const file = path.join(mdir, "summary.json");
      const st = await fsp.lstat(file);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return null;
      j = JSON.parse((await fsp.readFile(file, "utf8")).replace(/^﻿/, ""));
      if (!j || typeof j !== "object" || Array.isArray(j)) return null;
    } catch (e) { if (!e || e.code !== "ENOENT") return null; j = null; }   // no summary.json is fine (PDF only); a broken one is skipped
    const hasSummary = j !== null;
    j = j || {};
    let pdf = typeof j.pdf === "string" && PDF_RE.test(j.pdf) ? j.pdf : "";
    if (!pdf || !(await isFile(path.join(mdir, pdf)))) pdf = (await newestReportPdf(mdir)) || pdf;
    if (!hasSummary && !pdf) return null;   // a folder with neither is not a report
    const c = j.counts && typeof j.counts === "object" ? j.counts : {};
    const seen = new Set();
    const res = {
      month, date: clip(j.date, 10), headline: clip(j.headline, 600),
      pdf, hasPdf: !!pdf && (await isFile(path.join(mdir, pdf))), hasSummary,
      counts: { open: count(c.open), fixed: count(c.fixed), back: count(c.back) },
      needsOwner: rows(j.needsOwner, (x, i) => ({
        id: clip(x.id, 40).replace(/[^A-Za-z0-9_.-]/g, "") || "n" + (i + 1), text: clip(x.text, 600), askId: clip(x.askId, 40),
        owner: clip(x.owner, 80), done: x.done === true,
      })),
      fixed: rows(j.fixed, (x) => ({ text: clip(x.text, 600), undo: clip(x.undo, 600) })),
      canStart: rows(j.canStart, (x) => ({ text: clip(x.text, 600) })),
    };
    // ids are unique within a month: a repeated id gets a numbered suffix, so one id always means one item
    res.needsOwner.forEach((x, i) => { let id = x.id, n = 2; while (seen.has(id)) id = x.id + "_" + n++; seen.add(id); x.id = id; });
    Object.defineProperty(res, "mdir", { value: mdir, enumerable: false });   // internal: which folder it came from (never sent to the renderer)
    return res;
  }

  async function load() {
    if (!dir) return { ok: false, reason: "No shared reports folder is set up on this computer." };
    let names = [];
    try { names = (await fsp.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory() && MONTH_RE.test(d.name)).map((d) => d.name); }
    catch (e) { if (e.code !== "ENOENT") { say("pcaudit load: code=" + e.code); return { ok: false, reason: "The audit folder could not be read." }; } }
    names = Array.from(new Set(names.concat(legacyDirs.map((l) => l.month)))).sort().reverse().slice(0, MAX_MONTHS);
    const months = []; let skipped = 0;
    for (const m of names) { const r = await readMonth(m); if (r) months.push(r); else skipped++; }
    return { ok: true, months, skipped, nextRunAt: nextRun(clock()) };
  }

  // the full path of one month's PDF, or null; only a month name comes from outside
  async function pdfPath(month) {
    if (!dir || typeof month !== "string" || !MONTH_RE.test(month)) return null;
    const r = await readMonth(month);
    return r && r.hasPdf ? path.join(r.mdir, r.pdf) : null;
  }

  // one "needs him" item by month + item id, for the shared reply writer (My Research "Write to <agent>"); null when it is not there
  async function findItem(month, id) {
    if (typeof month !== "string" || !MONTH_RE.test(month) || typeof id !== "string") return null;
    const r = await readMonth(month);
    const it = r && r.needsOwner.find((x) => x.id === id);
    return it ? { month, id: it.id, text: it.text, owner: it.owner, askId: it.askId, done: it.done } : null;
  }

  return { load, pdfPath, findItem };
}

module.exports = { createService, nextRun, MONTH_RE };
