// ARGUS "Scheduled" tab (v1.192.0): the data side. Read only.
//
// A local collector script writes one snapshot file (schema "schedule-inventory/1"): the computer's scheduled tasks with
// their last / next run and result, whether one disappeared or is new against the accepted baseline, and the schedules
// found in local files (Claude scheduled tasks, Cloudflare Worker and GitHub Actions cron). This module reads that file
// and, when asked, runs the collector again. Everything is asynchronous: nothing here may block the main process.
// It never creates, changes, runs or deletes a scheduled task, and offers no way to ask for that.
"use strict";
const nodeFs = require("fs");
const path = require("path");
const childProcess = require("child_process");

const SCHEMA = "schedule-inventory/1";
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 3000;
const TIMEOUT_MS = 100 * 1000;
const SOURCES = new Set(["windows", "claude", "cloudflare", "github", "agentdesktop"]);
const GROUPS = new Set(["missing", "repeats", "start", "other", "disabled", "claude", "cloudflare", "github", "agentdesktop"]);

const str = (v, n) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, " ").trim().slice(0, n || 300) : "");
const when = (v) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?/.test(v) ? v.slice(0, 19) : null);
const num = (v) => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);

function cleanRow(r) {
  if (!r || typeof r !== "object" || !SOURCES.has(r.source) || !str(r.name)) return null;
  return {
    source: r.source,
    group: GROUPS.has(r.group) ? r.group : "other",
    name: str(r.name, 200), schedule: str(r.schedule), runs: str(r.runs, 200), state: str(r.state, 40),
    last: when(r.last), next: when(r.next), lastSeen: when(r.lastSeen),
    resultText: str(r.resultText, 60), bad: r.bad === true,
    status: r.status === "missing" || r.status === "new" ? r.status : "",
  };
}

function cleanCounts(c) {
  if (!c || typeof c !== "object") return null;
  const out = {};
  for (const k of ["windows", "missing", "new", "failed", "other"]) out[k] = num(c[k]);
  out.at = when(c.at);
  return out;
}

function clean(j) {
  if (!j || j.schema !== SCHEMA || !Array.isArray(j.rows) || !when(j.at)) return null;
  const rows = j.rows.slice(0, MAX_ROWS).map(cleanRow).filter(Boolean);
  const list = (v) => (Array.isArray(v) ? v.slice(0, 40) : []);
  return {
    at: when(j.at), counts: cleanCounts(j.counts), prev: cleanCounts(j.prev), baselineTracked: num(j.baselineTracked),
    rows, cut: j.rows.length > MAX_ROWS,
    sources: list(j.sources).filter((s) => s && SOURCES.has(s.id)).map((s) => ({ id: s.id, label: str(s.label, 100), count: num(s.count), ok: s.ok === true, note: str(s.note, 600) })),
    notCovered: list(j.notCovered).map((s) => str(s, 400)).filter(Boolean),
  };
}

// ctx = { file, script, python } from featureCtx.schedules(); any of them may be null.
async function load(ctx, deps) {
  const fs = (deps && deps.fs) || nodeFs;
  if (!ctx || !ctx.file) return { ok: false, reason: "needs-setup" };
  let handle = null;
  try {
    handle = await fs.promises.open(ctx.file, "r");
    const st = await handle.stat();
    if (!st.isFile() || st.size > MAX_BYTES) return { ok: false, reason: "unreadable" };
    const text = await handle.readFile("utf8");
    const data = clean(JSON.parse(text.replace(/^\ufeff/, "")));
    return data ? { ok: true, data } : { ok: false, reason: "unreadable" };
  } catch (e) {
    return { ok: false, reason: e && e.code === "ENOENT" ? "missing" : "unreadable" };
  } finally {
    if (handle) await handle.close().catch(() => {});
  }
}

let running = null; // one collection at a time: a second request waits for the first

function collect(ctx, deps) {
  if (running) return running;
  const d = deps || {};
  const fs = d.fs || nodeFs;
  const exec = d.execFile || childProcess.execFile;
  const job = (async () => {
    if (!ctx || !ctx.file || !ctx.script) return { ok: false, error: "no collector is set up" };
    if (d.flowsEnabled && !d.flowsEnabled()) return { ok: false, error: "test mode: the collector is not run" };
    try { await fs.promises.access(ctx.script); } catch (e) { return { ok: false, error: "the collector script was not found" }; }
    return new Promise((resolve) => {
      try {
        exec(ctx.python || "python", ["-I", "-X", "utf8", ctx.script, "--out", ctx.file],
          { cwd: path.dirname(ctx.script), windowsHide: true, timeout: d.timeoutMs || TIMEOUT_MS, maxBuffer: 1024 * 1024 },
          (err) => resolve(!err ? { ok: true } : { ok: false, error: err.killed ? "the collector took too long and was stopped" : "the collector failed" }));
      } catch (e) { resolve({ ok: false, error: "the collector could not be started" }); }
    });
  })();
  running = job.finally(() => { running = null; });
  return running;
}

// Agent Desktop's own clocks: main passes the real interval constants, so this list cannot drift from them in value.
// They keep no "last run" record, so none is shown.
function appRows(timers) {
  const every = (ms) => {
    const s = Math.round(ms / 1000);
    return s >= 3600 && s % 3600 === 0 ? "every " + s / 3600 + " h" : s >= 60 && s % 60 === 0 ? "every " + s / 60 + " min" : "every " + s + " s";
  };
  return (timers || []).filter((t) => t && t.ms > 0).map((t) => cleanRow({
    source: "agentdesktop", group: "agentdesktop", name: t.name, schedule: every(t.ms), runs: t.what,
    state: t.state || "while the app is open",
  }));
}

module.exports = { load, collect, appRows, clean, SCHEMA, MAX_BYTES };
