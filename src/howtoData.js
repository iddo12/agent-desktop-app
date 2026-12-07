// How-To library loader (main process, read only). Runs the shared tool "howto.py json" (path from the configuration: sharedTools + pythonExe, nothing
// hard-coded), validates and trims the JSON array. Any failure -> { ok:false, reason } and the Library keeps working.
"use strict";
const fs = require("fs");
const path = require("path");

const MAX_BYTES = 4 * 1024 * 1024;
const MAX_ITEMS = 2000;
const TIMEOUT_MS = 20000;

const str = (v, n) => (typeof v === "string" ? v : v == null ? "" : String(v)).slice(0, n);

// One raw entry -> the fields the page shows, all strings, tags as an array. Entries without a title are dropped.
function normalize(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = str(raw.title, 300).trim();
  if (!title) return null;
  const tags = (Array.isArray(raw.tags) ? raw.tags.map((t) => str(t, 60)) : str(raw.tags, 600).split(","))
    .map((t) => t.trim()).filter(Boolean).slice(0, 30);
  return {
    slug: str(raw.slug, 200), title, symptom: str(raw.symptom, 2000), tool: str(raw.tool, 300), tags,
    topic: str(raw.topic, 80).trim(), date: str(raw.date, 40), agent: str(raw.agent, 80), side: str(raw.side, 40), steps: str(raw.steps, 20000),
  };
}

function parse(stdout) {
  if (typeof stdout !== "string" || Buffer.byteLength(stdout, "utf8") > MAX_BYTES) return { ok: false, reason: "too-big" };
  let arr;
  try { arr = JSON.parse(stdout); } catch (e) { return { ok: false, reason: "unreadable" }; }
  if (!Array.isArray(arr)) return { ok: false, reason: "unreadable" };
  return { ok: true, items: arr.slice(0, MAX_ITEMS).map(normalize).filter(Boolean) };
}

function plan(cfg, exists) {
  const has = typeof exists === "function" ? exists : (p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } };
  let tools = null, py = null;
  try { tools = cfg.get("sharedTools"); py = cfg.get("pythonExe"); } catch (e) { return null; }
  if (!tools || !py) return null;
  const script = path.join(tools, "howto.py");
  return has(script) && has(py) ? { python: py, script } : null;
}

function load(cfg, execFile, exists) {
  const p = plan(cfg, exists);
  if (!p) return Promise.resolve({ ok: false, reason: "not-available" });
  const run = execFile || require("child_process").execFile;
  const env = Object.assign({}, process.env, { PYTHONIOENCODING: "utf-8", PYTHONUTF8: "1" });
  return new Promise((resolve) => {
    run(p.python, [p.script, "json"], { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: MAX_BYTES + 1024, env, encoding: "utf8", shell: false }, (err, stdout) => {
      if (err) { resolve({ ok: false, reason: err.killed ? "timeout" : "unreadable" }); return; }
      resolve(parse(stdout));
    });
  });
}

module.exports = { normalize, parse, plan, load, MAX_BYTES };
