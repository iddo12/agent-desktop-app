// Stall profile (2026-12-25): WHICH FUNCTION held the main thread during a freeze. stallWatch names only labelled work, and most
// frozen time had no label (code running after an await). This samples the main thread with V8's own CPU profiler and, after a
// freeze of 500 ms or more, writes the functions that ran during it to <userData>\stall-profile.jsonl. AD_STALLPROFILE=0 turns it off.
const fs = require("fs");
const inspector = require("inspector");

const BEAT_MS = 200;
const FREEZE_MS = 500;
// a gap this long is the PC sleeping, not a freeze: log nothing for it
const SLEEP_MS = 5 * 60 * 1000;
const SAMPLE_US = 10000;        // 100 samples a second
const ROTATE_MS = 30000;        // a profile never holds more than this
const MAX_LOG_BYTES = 1024 * 1024;

const frame = (cf) => `${cf.functionName || "(anonymous)"} ${String(cf.url || "").split(/[\\/]/).slice(-2).join("/")}:${(cf.lineNumber || 0) + 1}`;
const ours = (cf) => /[\\/]src[\\/]/.test(cf.url || "");

// profile = Profiler.stop result; windowMs = how far back from the profile's end to look. Returns the top functions by own time,
// each with the nearest caller (or itself) that lives in our src folder.
function summarize(profile, windowMs, top = 5) {
  const byId = new Map(profile.nodes.map((n) => [n.id, n]));
  const parent = new Map();
  for (const n of profile.nodes) for (const c of n.children || []) parent.set(c, n.id);
  const deltas = profile.timeDeltas || [], samples = profile.samples || [];
  const sums = new Map();
  let back = 0;
  for (let i = samples.length - 1; i >= 0 && back <= windowMs * 1000; i--) {
    const us = Math.max(0, deltas[i] || 0);
    back += us;
    const node = byId.get(samples[i]);
    if (!node || node.callFrame.functionName === "(idle)") continue;
    let id = node.id, src = null;
    while (id !== undefined && !src) { const n = byId.get(id); if (ours(n.callFrame)) src = frame(n.callFrame); id = parent.get(id); }
    const key = frame(node.callFrame) + "|" + (src || "");
    const e = sums.get(key) || { fn: frame(node.callFrame), src, ms: 0 };
    e.ms += us / 1000;
    sums.set(key, e);
  }
  return [...sums.values()].sort((a, b) => b.ms - a.ms).slice(0, top).map((e) => ({ ...e, ms: Math.round(e.ms) }));
}

function write(logPath, o) {
  try {
    let size = 0;
    try { size = fs.statSync(logPath).size; } catch (e) { /* first line */ }
    if (size > MAX_LOG_BYTES) fs.renameSync(logPath, logPath + ".old");
    fs.appendFileSync(logPath, JSON.stringify(o) + "\n");
  } catch (e) { /* diagnostics only */ }
}

// Returns a stop function, or null when off / the profiler is unavailable.
function start(opts) {
  if (process.env.AD_STALLPROFILE === "0" || !opts || !opts.logPath) return null;
  let session;
  try {
    session = new inspector.Session();
    session.connect();
  } catch (e) { return null; }
  // an in-process session answers before post() returns
  const post = (method, params) => { let out = null; session.post(method, params || {}, (err, r) => { if (!err) out = r || {}; }); return out; };
  if (!post("Profiler.enable") || !post("Profiler.setSamplingInterval", { interval: SAMPLE_US }) || !post("Profiler.start")) return null;
  let last = Date.now(), since = last;
  const timer = setInterval(() => {
    try {
      const now = Date.now(), gap = now - last - BEAT_MS;
      if (gap >= FREEZE_MS || now - since >= ROTATE_MS) {
        const r = post("Profiler.stop");
        if (gap >= FREEZE_MS && gap < SLEEP_MS && r && r.profile) write(opts.logPath, { t: new Date(now - gap).toISOString(), ms: gap, version: opts.version || null, top: summarize(r.profile, gap + BEAT_MS) });
        post("Profiler.start");
        since = Date.now();
      }
      last = Date.now();
    } catch (e) { /* diagnostics only */ }
  }, BEAT_MS);
  timer.unref();
  return () => { clearInterval(timer); try { session.disconnect(); } catch (e) { /* gone */ } };
}

module.exports = { start, summarize };
