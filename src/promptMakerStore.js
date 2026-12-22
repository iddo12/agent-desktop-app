// Prompt Maker run log (v1.210.0). Append-only JSON lines: one "run" line when a prompt is made, later "outcome" lines the agent adds
// (via shared_tools\prompt_maker\report_outcome.py). Nothing is ever rewritten. The Optimization agent reads the same file.
// Pure Node (fs/path only), no Electron, so tests and the AD 2.0 plugin can use it.
"use strict";
const fs = require("fs"), path = require("path");

const STATUSES = ["done", "partial", "stuck", "stopped", "blocked"];
const MAX_TEXT = 20000;

function newId(now) {
  const d = now instanceof Date && !isNaN(now) ? now : new Date();
  const p = (n, w) => String(n).padStart(w || 2, "0");
  return "pm-" + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + "-" + Math.random().toString(36).slice(2, 6);
}
function clip(s, n) { return String(s == null ? "" : s).slice(0, n || MAX_TEXT); }
function appendLine(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8");
}
// rec: { id, created(ISO), target_agent, hours, lang, tasks_text, prompt_text, prompt_version, until }
function appendRun(file, rec) {
  const r = {
    type: "run", id: clip(rec.id, 80), created: rec.created || new Date().toISOString(), target_agent: clip(rec.target_agent, 120),
    hours: Number(rec.hours) || 0, lang: rec.lang === "he" ? "he" : "en", tasks_text: clip(rec.tasks_text), prompt_text: clip(rec.prompt_text),
    prompt_version: clip(rec.prompt_version || "1", 20), until: clip(rec.until, 40), source: rec.source === "voice" ? "voice" : "typed",
  };
  if (!r.id) throw new Error("run needs an id");
  appendLine(file, r);
  return r;
}
// o: { id, status, items_done, items_total, minutes, turns, stuck_reason, quality_note, partial }
function appendOutcome(file, o) {
  if (!o || !o.id) throw new Error("outcome needs an id");
  const num = (v) => (v === undefined || v === null || v === "" || !isFinite(Number(v)) ? null : Number(v));
  const status = STATUSES.indexOf(o.status) >= 0 ? o.status : "stopped";
  const r = {
    type: "outcome", id: clip(o.id, 80), at: o.at || new Date().toISOString(), partial: !!o.partial, status,
    items_done: num(o.items_done), items_total: num(o.items_total), minutes: num(o.minutes), turns: num(o.turns),
    stuck_reason: clip(o.stuck_reason, 500), quality_note: clip(o.quality_note, 1000),
  };
  appendLine(file, r);
  return r;
}
function readLines(file) {
  let txt = "";
  try { txt = fs.readFileSync(file, "utf8"); } catch (e) { return []; }
  const out = [];
  for (const l of txt.split("\n")) { if (!l.trim()) continue; try { const j = JSON.parse(l); if (j && j.id) out.push(j); } catch (e) { /* a torn line is skipped */ } }
  return out;
}
// Merge: one record per run with its LAST non-partial outcome (or the last partial one), newest run first.
// A run with no outcome after hours + 1 h gets status "no report" (itself a signal for the analysis).
function readRuns(file, nowMs, limit) {
  const runs = new Map(), outs = new Map();
  for (const j of readLines(file)) {
    if (j.type === "run") runs.set(j.id, j);
    else if (j.type === "outcome") { const a = outs.get(j.id) || []; a.push(j); outs.set(j.id, a); }
  }
  const now = typeof nowMs === "number" ? nowMs : Date.now();
  const list = [];
  for (const r of runs.values()) {
    const os = outs.get(r.id) || [], fin = os.filter((x) => !x.partial), outcome = (fin.length ? fin[fin.length - 1] : os[os.length - 1]) || null;
    const dueMs = new Date(r.created).getTime() + (Number(r.hours) + 1) * 3600000;
    const state = outcome ? (outcome.partial ? "running" : outcome.status) : (now > dueMs ? "no report" : "running");
    list.push(Object.assign({}, r, { outcome, state }));
  }
  list.sort((a, b) => (a.created < b.created ? 1 : -1));
  return list.slice(0, limit || 200);
}
module.exports = { newId, appendRun, appendOutcome, readRuns, STATUSES };
