"use strict";
// Stall watch (2026-12-11). Always on (AD_STALLWATCH=0 turns it off). Answers "when did the window stop answering, for how long, and
// what was the main thread doing?" without a restart with AD_PERF=1.
//
// WHY. Windows writes "(Not Responding)" in the title bar when the window's thread has not handled messages for ~5 s. In Electron
// that thread is the MAIN process's only JavaScript thread, so any long synchronous piece of work there freezes typing and clicks,
// with CPU and memory looking normal. The load governor only logs lag at its own 2 s samples and names no cause; the sync guard
// names only readFileSync/exec calls. This module records every freeze of 500 ms or more, with the piece of work that was running.
//
// HOW (all of it cheap):
//   1. BEAT     a 200 ms timer on the main thread writes the time into shared memory (two array writes).
//   2. LABELS   ipcMain.handle / ipcMain.on handlers and setInterval callbacks are wrapped: while one runs, its label id sits in
//               shared memory ("ipc:<channel>", "timer:<file>:<line>"). Costs two Date.now() and four array writes per call.
//               Only the synchronous part of a handler is labelled; work after an await shows as "last" (the most recent labelled
//               piece that took 50 ms or more) or as no label.
//   3. WATCHER  a worker thread looks at the beat every 200 ms. Beat older than STALL_MS = the main thread is frozen: when it comes
//               back, one line goes to <userData>\stall-watch.jsonl. A freeze still running after 5 s gets an "ongoing" line at
//               once, so even a freeze that never ends leaves a trace. The worker also measures its OWN lateness: when it was late
//               too, the whole process was paused (sleep, or the PC starving every thread), not just the main thread.
//   4. CONTEXT  every 15 s the main thread hands the worker a few numbers (open terminals, memory); the newest set is added to each line.
//   5. RENDERER the page reports its own timer drift (src/renderer/stall-beat.js) through note(); written by the same worker.
// The log rolls at 1 MB (one .old copy). The main thread never touches the log file.
//
// Line: {"t":ISO,"kind":"stall"|"ongoing"|"renderer"|"start","ms":N,"during":label|null,"duringMs":N,"mark":label|null,"last":{label,ms,agoMs}|null,
//        "sync":"readFileSync ..."|null,"workerLateMs":N,"ctx":{...}}. Read it with tools/stall-summary.js.

const { Worker, isMainThread } = require("worker_threads");

const ON = isMainThread && process.env.AD_STALLWATCH !== "0";
const BEAT_MS = 200;
const STALL_MS = Math.max(250, Number(process.env.AD_STALLWATCH_MS) || 500);
const ONGOING_MS = 5000;        // the "(Not Responding)" mark
const LAST_MIN_MS = 50;         // a labelled piece this long is remembered as "last"
const MAX_LOG_BYTES = 1024 * 1024;
const MAX_LABELS = 2000;
const CONTEXT_MS = 15000;

// [0] beat (ms since epoch) [1] running label id (0 = none) [2] its start [3] last long label id [4] its end [5] its duration
// [6] mark id (set by mark(), cleared by the next beat) [7] its time
const sab = new SharedArrayBuffer(8 * 8);
const meta = new Float64Array(sab);

const labelIds = new Map();
const pendingLabels = [];
let worker = null, installed = false, started = false;
const origSetInterval = global.setInterval;

function labelId(name) {
  let id = labelIds.get(name);
  if (id) return id;
  if (labelIds.size >= MAX_LABELS) return 1; // id 1 = "other"
  id = labelIds.size + 1;
  labelIds.set(name, id);
  const msg = { label: { id, name } };
  if (worker) { try { worker.postMessage(msg); } catch (e) { /* diagnostics only */ } } else pendingLabels.push(msg);
  return id;
}
labelId("other");

// Runs fn under a label. Nested labels restore the outer one on the way out.
function wrap(name, fn) {
  if (!ON || typeof fn !== "function") return fn;
  const id = labelId(String(name).slice(0, 160));
  const wrapped = function (...args) {
    const outerId = meta[1], outerT = meta[2], t0 = Date.now();
    meta[2] = t0; meta[1] = id;
    try { return fn.apply(this, args); }
    finally {
      const t1 = Date.now();
      if (t1 - t0 >= LAST_MIN_MS) { meta[3] = id; meta[4] = t1; meta[5] = t1 - t0; }
      meta[1] = outerId; meta[2] = outerT;
    }
  };
  return wrapped;
}
function run(name, fn) { return wrap(name, fn)(); }
// For work that runs after an await (no handler label there): "this is what runs now". Stays until the next beat, so a freeze that
// starts in the same turn of the event loop is recorded with it (field "mark"); softer than a label, never nested.
function mark(name) { if (!ON) return; meta[7] = Date.now(); meta[6] = labelId(String(name).slice(0, 160)); }

// "main.js:1369" of whoever called setInterval (taken once, when the timer is created)
function callSite() {
  const lines = String(new Error().stack || "").split("\n");
  for (let i = 2; i < lines.length; i++) {
    if (lines[i].includes("stallWatch.js")) continue;
    const m = /([^\\/()\s]+\.js):(\d+):\d+\)?\s*$/.exec(lines[i]);
    if (m) return m[1] + ":" + m[2];
  }
  return "?";
}

function install(opts) {
  if (!ON || installed) return false;
  installed = true;
  const ipcMain = opts && opts.ipcMain;
  if (ipcMain) {
    const origHandle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, fn) => origHandle(channel, wrap("ipc:" + channel, fn));
    // ipcMain.on keeps listener identity for removeListener/off: the wrapped function is remembered per original
    const wrappedOf = new WeakMap();
    const origOn = ipcMain.on.bind(ipcMain);
    ipcMain.on = (channel, fn) => {
      if (typeof fn !== "function") return origOn(channel, fn);
      const w = wrap("ipc:" + channel, fn);
      let byCh = wrappedOf.get(fn); if (!byCh) { byCh = new Map(); wrappedOf.set(fn, byCh); } byCh.set(channel, w);
      return origOn(channel, w);
    };
    for (const k of ["removeListener", "off"]) {
      if (typeof ipcMain[k] !== "function") continue;
      const orig = ipcMain[k].bind(ipcMain);
      ipcMain[k] = (channel, fn) => { const m = fn && wrappedOf.get(fn); return orig(channel, (m && m.get(channel)) || fn); };
    }
  }
  global.setInterval = function (fn, ms, ...args) {
    if (typeof fn !== "function") return origSetInterval(fn, ms, ...args);
    return origSetInterval(wrap("timer:" + callSite() + (fn.name ? " " + fn.name : ""), fn), ms, ...args);
  };
  return true;
}

// ---- the decision, pure (also the worker's source: injected with toString(), so there is one copy) ----
// step(now, beat, labelId, labelStart) -> null | { kind: "ongoing"|"stall", since, ms, id, idMs }
function createDetector(o) {
  const stallMs = o.stallMs, ongoingMs = o.ongoingMs;
  let ep = null;
  return function step(now, beat, id, idStart) {
    if (!(beat > 0)) return null; // not beating yet
    const age = now - beat;
    if (age >= stallMs) {
      if (!ep) ep = { since: beat, id: id || 0, idStart: id ? idStart : 0, maxAge: age, ongoing: false };
      ep.maxAge = age;
      if (!ep.ongoing && age >= ongoingMs) {
        ep.ongoing = true;
        return { kind: "ongoing", since: ep.since, ms: age, id: ep.id, idMs: ep.id ? Math.max(0, now - ep.idStart) : 0 };
      }
      return null;
    }
    if (!ep) return null;
    const e = ep; ep = null;
    return { kind: "stall", since: e.since, ms: e.maxAge, id: e.id, idMs: e.id ? Math.max(0, e.since + e.maxAge - e.idStart) : 0 };
  };
}

const WORKER_SRC = `
const { parentPort, workerData } = require("worker_threads");
const fs = require("fs");
const W = workerData;
const meta = new Float64Array(W.sab);
const syncMeta = W.syncSab ? new Float64Array(W.syncSab, 0, 4) : null;
const syncLbl = W.syncSab ? new Uint8Array(W.syncSab, 32, 240) : null;
const step = (${createDetector.toString()})({ stallMs: W.stallMs, ongoingMs: W.ongoingMs });
const names = new Map();
let ctx = null, bytes = 0;
try { bytes = fs.statSync(W.logPath).size; } catch (e) {}
function write(o) {
  try {
    const line = JSON.stringify(o) + "\\n";
    if (bytes + line.length > W.maxBytes) { try { fs.renameSync(W.logPath, W.logPath + ".old"); } catch (e) { try { fs.writeFileSync(W.logPath, ""); } catch (e2) {} } bytes = 0; }
    fs.appendFileSync(W.logPath, line); bytes += line.length;
  } catch (e) {}
}
function syncNow() {
  if (!syncMeta || syncMeta[2] !== 1) return null;
  return Buffer.from(syncLbl).toString("utf8").replace(/\\0+$/, "").slice(0, 200) || null;
}
parentPort.on("message", (m) => {
  if (m.label) names.set(m.label.id, m.label.name);
  else if (m.ctx) ctx = m.ctx;
  else if (m.note) write(Object.assign({ t: new Date().toISOString() }, m.note, { ctx }));
});
write({ t: new Date().toISOString(), kind: "start", pid: process.pid, stallMs: W.stallMs, version: W.version || null });
let lastTick = Date.now(), lateMax = 0, syncSeen = null, markSeen = null, frozen = false;
setInterval(() => {
  const now = Date.now();
  const late = Math.max(0, now - lastTick - W.checkMs); lastTick = now;
  const beat = meta[0];
  if (beat > 0 && now - beat >= W.stallMs) {
    if (!frozen) { frozen = true; lateMax = 0; syncSeen = null; markSeen = meta[6] ? (names.get(meta[6]) || null) : null; }
    if (late > lateMax) lateMax = late;
    if (!syncSeen) syncSeen = syncNow();
  }
  const ev = step(now, beat, meta[1], meta[2]);
  if (!ev) return;
  const lastId = meta[3];
  write({
    t: new Date(ev.since).toISOString(), kind: ev.kind, ms: Math.round(ev.ms),
    during: ev.id ? (names.get(ev.id) || "label " + ev.id) : null, duringMs: Math.round(ev.idMs),
    last: lastId ? { label: names.get(lastId) || "label " + lastId, ms: Math.round(meta[5]), agoMs: Math.round(now - meta[4]) } : null,
    mark: markSeen, sync: syncSeen, workerLateMs: Math.round(lateMax), ctx,
  });
  if (ev.kind === "stall") frozen = false;
}, W.checkMs);
`;

// opts: { logPath, syncSlot (the sync guard's shared slot, optional), context: () => object, version }
function start(opts) {
  if (!ON || started || !opts || !opts.logPath) return false;
  started = true;
  try {
    worker = new Worker(WORKER_SRC, {
      eval: true,
      workerData: { sab, syncSab: opts.syncSlot || null, logPath: opts.logPath, stallMs: STALL_MS, ongoingMs: ONGOING_MS, checkMs: BEAT_MS, maxBytes: MAX_LOG_BYTES, version: opts.version || null },
    });
    worker.unref();
    worker.on("error", () => { worker = null; });
    for (const m of pendingLabels.splice(0)) worker.postMessage(m);
  } catch (e) { worker = null; return false; }
  meta[0] = Date.now();
  origSetInterval(() => { meta[0] = Date.now(); meta[6] = 0; }, BEAT_MS).unref();
  if (typeof opts.context === "function") {
    const send = () => { try { if (worker) worker.postMessage({ ctx: opts.context() }); } catch (e) { /* diagnostics only */ } };
    origSetInterval(send, CONTEXT_MS).unref();
    setTimeout(send, 3000).unref();
  }
  return true;
}

// A line from elsewhere (the page's own freeze report). Only plain numbers and short strings are kept.
let lastNoteAt = 0;
function note(kind, fields) {
  if (!worker) return false;
  const now = Date.now();
  if (now - lastNoteAt < 1000) return false; // at most one a second
  lastNoteAt = now;
  const o = { kind: String(kind).slice(0, 20) };
  for (const [k, v] of Object.entries(fields || {})) {
    if (typeof v === "number" && Number.isFinite(v)) o[k] = Math.round(v);
    else if (typeof v === "string") o[k] = v.slice(0, 80);
    else if (typeof v === "boolean") o[k] = v;
  }
  try { worker.postMessage({ note: o }); } catch (e) { return false; }
  return true;
}

module.exports = { ON, STALL_MS, ONGOING_MS, install, start, wrap, run, mark, note, createDetector, _meta: meta, _labelIds: labelIds, _origSetInterval: origSetInterval };
