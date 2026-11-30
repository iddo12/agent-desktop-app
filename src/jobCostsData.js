// Job Costs data (v1.180.0). Reads job_costs.json (schema job-costs/1, written weekly by the Optimization agent's SOLARIS job_costs.js, a local
// script with no AI) into a clean, bounded object. Pure Node, no electron. The file comes from the configuration (key jobCostsFile), never a built-in path.
// Everything from the file is untrusted: text is clipped, numbers must be finite and are clamped, lists are capped. The file holds names and numbers only
// (no prompts, no private text), so the renderer may show all of it.
"use strict";
const fs = require("fs");

const MAX_FILE = 2 * 1024 * 1024;
const MAX_PROJECTS = 500;
const MAX_JOBS = 200;
const DAY_RX = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").slice(0, n).trim();
const num = (v, max) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? Math.min(n, max == null ? 1e6 : max) : 0; };
const int = (v, max) => Math.round(num(v, max));
const day = (v) => (typeof v === "string" && DAY_RX.test(v) ? v : "");

function cleanProject(p) {
  if (!p || typeof p !== "object") return null;
  const name = clip(p.name, 120); if (!name) return null;
  return {
    name, kind: clip(p.kind, 40), owner: clip(p.owner, 80),
    pctOfWeek: num(p.pctOfWeek), sessions: int(p.sessions), helperSessions: int(p.helperSessions),
    activeDays: int(p.activeDays, 100000), calendarDays: int(p.calendarDays, 100000),
    firstDay: day(p.firstDay), lastDay: day(p.lastDay),
    topAgents: (Array.isArray(p.topAgents) ? p.topAgents : []).slice(0, 3)
      .map((a) => (a && typeof a === "object" ? { agent: clip(a.agent, 80), pctOfWeek: num(a.pctOfWeek) } : null)).filter((a) => a && a.agent),
    note: p.note == null ? "" : clip(p.note, 200),
  };
}

function cleanJob(j) {
  if (!j || typeof j !== "object") return null;
  const job = clip(j.job, 120); if (!job) return null;
  return {
    job, deliverables: int(j.deliverables), deliverableMeans: clip(j.deliverableMeans, 120),
    avgPctOfWeekEach: num(j.avgPctOfWeekEach), totalPctOfWeek: num(j.totalPctOfWeek),
    agents: (Array.isArray(j.agents) ? j.agents : []).slice(0, 10).map((a) => clip(a, 80)).filter(Boolean),
  };
}

// clean(doc) -> { ok:true, data } | { ok:false, reason:"unreadable" }   (exported for tests)
function clean(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc) || doc.schema !== "job-costs/1") return { ok: false, reason: "unreadable" };
  const w = doc.window && typeof doc.window === "object" ? doc.window : {};
  const t = doc.totals && typeof doc.totals === "object" ? doc.totals : {};
  const projects = (Array.isArray(doc.projects) ? doc.projects : []).slice(0, MAX_PROJECTS).map(cleanProject).filter(Boolean);
  const jobTypes = (Array.isArray(doc.jobTypes) ? doc.jobTypes : []).slice(0, MAX_JOBS).map(cleanJob).filter(Boolean);
  projects.sort((a, b) => b.pctOfWeek - a.pctOfWeek || a.name.localeCompare(b.name));
  jobTypes.sort((a, b) => b.avgPctOfWeekEach - a.avgPctOfWeekEach || a.job.localeCompare(b.job));
  const gen = typeof doc.generated === "string" && !Number.isNaN(Date.parse(doc.generated)) ? clip(doc.generated, 40) : "";
  return {
    ok: true,
    data: {
      generated: gen,
      window: { since: day(w.since), until: day(w.until), weeks: num(w.weeks, 1000) },
      unit: clip(doc.unit, 200),
      totals: { pctOfWeek: num(t.pctOfWeek), attributedPct: num(t.attributedPct, 100) },
      unattributedPctOfWeek: num(doc.unattributedPctOfWeek),
      method: clip(doc.method, 1200),
      projects, jobTypes,
    },
  };
}

// load(file) -> { ok:true, data } | { ok:false, reason:"needs-setup"|"missing"|"unreadable"|"too-big" }
function load(file) {
  if (!file || typeof file !== "string") return { ok: false, reason: "needs-setup" };
  let raw;
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return { ok: false, reason: "unreadable" };
    if (st.size > MAX_FILE) return { ok: false, reason: "too-big" };
    raw = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
  } catch (e) { return { ok: false, reason: e && e.code === "ENOENT" ? "missing" : "unreadable" }; }
  let doc;
  try { doc = JSON.parse(raw); } catch (e) { return { ok: false, reason: "unreadable" }; }
  return clean(doc);
}

module.exports = { load, clean, MAX_FILE };
