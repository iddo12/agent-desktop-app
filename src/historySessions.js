"use strict";
// v1.185.0 History: days -> sessions -> the same blocks the live chat draws.
//
// Before, History was the per-day markdown archive (archive.js formatDayMarkdown): text only, one flat wall per day,
// newest first, no tool lines, no marker for who is talking. Now History reads the same transcript files and the same
// blocksFromEntries() the live chat uses, so a replay is made of identical blocks; renderer/history-chat.js draws them
// with the live chat's own CSS classes. This module is the main-process half:
//   historyIndex(sessionCwd)            -> days, newest first, each with its sessions ("14:05-15:32")
//   historySession(sessionCwd, ref)     -> the blocks of one session (ref = {file, startMs, endMs}; no paths cross IPC)
// A SESSION is a run of blocks of ONE transcript file (= one Claude conversation; /clear and a handoff reset start a
// new file) that is not interrupted by an idle gap of GAP_MS or by local midnight.
const fs = require("fs");
const path = require("path");
const archive = require("./archive");

const GAP_MS = 30 * 60 * 1000;
const FILE_ID_RX = /^[A-Za-z0-9_-]{1,80}$/;
const HIDDEN_ROLES = new Set(["queued", "queued-removed"]);

const pad = (n) => (n < 10 ? "0" : "") + n;
function dayKeyLocal(ms) {
  const d = new Date(ms);
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}
function hhmm(ms) {
  const d = new Date(ms);
  return pad(d.getHours()) + ":" + pad(d.getMinutes());
}

// rows: [{ts: ms, role}] of ONE file, any order. Returns sessions oldest first.
function splitSessions(rows, opts = {}) {
  const gapMs = opts.gapMs || GAP_MS;
  const sorted = rows.filter((r) => r && Number.isFinite(r.ts) && !HIDDEN_ROLES.has(r.role)).sort((a, b) => a.ts - b.ts);
  const out = [];
  let cur = null;
  for (const r of sorted) {
    const day = dayKeyLocal(r.ts);
    // a handoff-reset marker opens a new session (it is the first block of the fresh conversation)
    if (!cur || r.ts - cur.endMs > gapMs || day !== cur.day || r.role === "reset") {
      cur = { day, startMs: r.ts, endMs: r.ts, users: 0, agents: 0, tools: 0 };
      out.push(cur);
    }
    cur.endMs = r.ts;
    if (r.role === "user") cur.users++;
    else if (r.role === "agent") cur.agents++;
    else if (r.role === "status") cur.tools++;
  }
  for (const s of out) s.label = hhmm(s.startMs) + "-" + hhmm(s.endMs);
  return out;
}

// sessions of several files -> days newest first, sessions inside a day newest first
function groupDays(sessionsWithFile) {
  const byDay = new Map();
  for (const s of sessionsWithFile) {
    if (!byDay.has(s.day)) byDay.set(s.day, []);
    byDay.get(s.day).push(s);
  }
  return Array.from(byDay.keys()).sort().reverse().map((day) => ({
    day,
    sessions: byDay.get(day).sort((a, b) => b.startMs - a.startMs),
  }));
}

function blocksInRange(blocks, startMs, endMs) {
  const out = [];
  for (const b of blocks) {
    if (HIDDEN_ROLES.has(b.role)) continue;
    const t = new Date(b.timestamp).getTime();
    if (Number.isFinite(t) && t >= startMs && t <= endMs) out.push(b);
  }
  return out;
}

// ---- reading one transcript file into blocks (async, yields between 8 MB chunks so a 200 MB file never freezes the app) ----
const cache = new Map(); // path -> { sig, blocks, rows }   (LRU of 3: a 200 MB file is ~10 MB of blocks)
const CACHE_MAX = 3;
const inflight = new Map(); // path+sig -> promise

async function readBlocks(jsonlPath) {
  let st;
  try { st = fs.statSync(jsonlPath); } catch (e) { return null; }
  const sig = st.size + ":" + st.mtimeMs;
  const hit = cache.get(jsonlPath);
  if (hit && hit.sig === sig) { cache.delete(jsonlPath); cache.set(jsonlPath, hit); return hit; }
  const key = jsonlPath + "\x01" + sig;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const entries = [];
    let carry = Buffer.alloc(0);
    let fd;
    try {
      fd = fs.openSync(jsonlPath, "r");
      const CHUNK = 8 * 1024 * 1024;
      let offset = 0;
      while (offset < st.size) {
        const len = Math.min(CHUNK, st.size - offset);
        const buf = Buffer.alloc(len);
        const n = fs.readSync(fd, buf, 0, len, offset);
        if (n <= 0) break;
        offset += n;
        const data = Buffer.concat([carry, buf.subarray(0, n)]);
        const nl = data.lastIndexOf(10);
        if (nl < 0) { carry = data; continue; }
        carry = Buffer.from(data.subarray(nl + 1));
        for (const line of data.subarray(0, nl).toString("utf-8").split("\n")) {
          if (!line.trim()) continue;
          let obj;
          try { obj = archive.parseJsonLine(line); } catch (e) { continue; }
          if (!obj.timestamp) continue;
          const e = archive.slimEntry(obj);
          if (e) entries.push(e);
        }
        await new Promise((r) => setImmediate(r));
      }
      if (carry.length) { // last line without a trailing newline (an in-flight write): still part of the session
        try { const obj = archive.parseJsonLine(carry.toString("utf-8")); const e = obj.timestamp && archive.slimEntry(obj); if (e) entries.push(e); } catch (e) { /* half-written */ }
      }
    } catch (e) {
      /* keep what was read */
    } finally {
      if (fd != null) try { fs.closeSync(fd); } catch (e) {}
    }
    const blocks = archive.blocksFromEntries(entries);
    // automated user-role lines (handoff/wake nudges, IRIS pointers) are not things the owner typed: kept out of "N from you"
    const AUTO_RX = /^\[(Agent Desktop|hid:|IRIS\])/;
    const rows = blocks.map((b) => ({ ts: new Date(b.timestamp).getTime(), role: b.role === "user" && AUTO_RX.test(b.lines.join(" ").trim()) ? "auto" : b.role }));
    const val = { sig, blocks, rows };
    cache.set(jsonlPath, val);
    while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
    return val;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

// The index keeps only compact rows per file (cheap to hold for every file; the blocks LRU above is separate).
const indexCache = new Map(); // path -> { sig, sessions }
async function historyIndex(sessionCwd, opts = {}) {
  const files = archive.findJsonlFiles(sessionCwd);
  const all = [];
  for (const f of files) {
    const id = path.basename(f, ".jsonl");
    if (!FILE_ID_RX.test(id)) continue;
    let st;
    try { st = fs.statSync(f); } catch (e) { continue; }
    const sig = st.size + ":" + st.mtimeMs;
    let ent = indexCache.get(f);
    if (!ent || ent.sig !== sig) {
      const r = await readBlocks(f);
      if (!r) continue;
      ent = { sig, sessions: splitSessions(r.rows, opts) };
      indexCache.set(f, ent);
    }
    for (const s of ent.sessions) all.push(Object.assign({ file: id }, s));
  }
  return { days: groupDays(all) };
}

async function historySession(sessionCwd, ref) {
  if (!ref || !FILE_ID_RX.test(String(ref.file))) return null;
  const startMs = Number(ref.startMs), endMs = Number(ref.endMs);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  const f = archive.findJsonlFiles(sessionCwd).find((p) => path.basename(p, ".jsonl") === ref.file);
  if (!f) return null;
  const r = await readBlocks(f);
  if (!r) return null;
  return { blocks: blocksInRange(r.blocks, startMs, endMs) };
}

module.exports = { GAP_MS, splitSessions, groupDays, blocksInRange, dayKeyLocal, hhmm, historyIndex, historySession, __resetForTest: () => { cache.clear(); indexCache.clear(); } };
