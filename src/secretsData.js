// My Secrets (read only): the only code in Agent Desktop that talks to the vault tool (kleis.py), and only with `list`, `state`
// and `open`. None of them prints a secret value; this module never reads the vault folder itself and never logs tool output.
// `list` returns whole entries (including the free-text `note`), so every entry is rebuilt from a whitelist before it leaves here.
"use strict";
const fs = require("fs");
const path = require("path");
const childProcess = require("child_process");

const TIMEOUT_MS = 5000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS = 500;
const OPEN_DEBOUNCE_MS = 5000;
// field -> longest string kept. label / service / requestedBy / instructions are written by agents: untrusted text.
const TEXT_FIELDS = { label: 120, service: 80, kind: 24, status: 16, requestedBy: 60, instructions: 500, created: 32, updated: 32 };

// control characters and the bidi overrides that can make a text read as something else
const UNSAFE_CHARS = /[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u2028-\u202e\u2066-\u2069\ufeff]+/g;
function cleanText(v, max) {
  if (typeof v !== "string") return "";
  const s = v.replace(UNSAFE_CHARS, " ").trim();
  return s.length > max ? s.slice(0, max - 3) + "..." : s;
}

// stdout of `list` -> whitelisted entries, pending first. null = not a usable answer.
function parseList(stdout) {
  let j;
  try { j = JSON.parse(String(stdout)); } catch (e) { return null; }
  if (!Array.isArray(j)) return null;
  const out = [];
  for (const e of j.slice(0, MAX_ITEMS)) {
    if (!e || typeof e !== "object" || !Number.isInteger(e.number) || e.number < 0) continue;
    const item = { number: e.number };
    for (const k of Object.keys(TEXT_FIELDS)) item[k] = cleanText(e[k], TEXT_FIELDS[k]);
    if (!item.status) item.status = "stored";   // entries added in the My Secrets window carry no status
    out.push(item);
  }
  const rank = (x) => (x.status === "pending" ? 0 : 1);
  return out.sort((a, b) => rank(a) - rank(b) || a.number - b.number);
}

function parseState(stdout) {
  try {
    const j = JSON.parse(String(stdout));
    if (["legacy", "locked", "unlocked"].indexOf(j && j.state) < 0) return null;
    return { state: j.state, expires: Number.isFinite(j.unlock_expires_epoch) ? j.unlock_expires_epoch : null };
  } catch (e) { return null; }
}

// Both paths come from the configuration. Python must have been set by the person or the environment: a value the app found on
// PATH is not accepted here, so a planted "python" on PATH is never run next to the vault. null = not set up.
function plan(cfg, exists) {
  const has = exists || ((p) => { try { return fs.statSync(p).isFile(); } catch (e) { return false; } });
  try {
    if (cfg.feature && (cfg.feature("secrets") || {}).state === "off") return null;
    const script = cfg.get("secretsTool"), python = cfg.get("pythonExe");
    if (!script || !python || cfg.source("pythonExe") === "auto") return null;
    if (/\.(cmd|bat)$/i.test(python) || !has(script) || !has(python)) return null;
    return { python, script };
  } catch (e) { return null; }
}

function run(p, command, execFile) {
  return new Promise((resolve) => {
    try {
      execFile(p.python, [p.script, command], { shell: false, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: MAX_BYTES, encoding: "utf8", cwd: path.dirname(p.script) },
        (err, stdout) => resolve(err ? { ok: false, reason: err.killed ? "timeout" : "unreadable" } : { ok: true, stdout }));
    } catch (e) { resolve({ ok: false, reason: "unreadable" }); }
  });
}

// deps: { cfg, execFile, spawn, exists, now }. Keeps the last good list: a half-synced or broken index must not empty the pane.
function createStore(deps) {
  const execFile = deps.execFile || childProcess.execFile;
  const spawn = deps.spawn || childProcess.spawn;
  const now = deps.now || Date.now;
  let lastGood = null, busy = null, openedAt = -Infinity;

  async function read() {
    const p = plan(deps.cfg, deps.exists);
    if (!p) { lastGood = null; return { ok: false, reason: "needs-setup" }; }
    const [l, s] = await Promise.all([run(p, "list", execFile), run(p, "state", execFile)]);
    const state = (s.ok && parseState(s.stdout)) || { state: "unknown", expires: null };
    const items = l.ok ? parseList(l.stdout) : null;
    if (items) { lastGood = items; return { ok: true, items, state }; }
    return { ok: false, reason: l.ok ? "unreadable" : l.reason, items: lastGood, state };
  }
  function load() {
    if (!busy) busy = read().finally(() => { busy = null; });
    return busy;
  }

  // Starts the My Secrets window through `kleis.py open`, detached, with no pipes back to this app.
  function open() {
    const p = plan(deps.cfg, deps.exists);
    if (!p) return { ok: false, reason: "needs-setup" };
    if (now() - openedAt < OPEN_DEBOUNCE_MS) return { ok: true, debounced: true };
    try {
      // pythonw beside the configured python = no console window
      const w = path.join(path.dirname(p.python), "pythonw.exe");
      const exe = /python\.exe$/i.test(p.python) && (deps.exists || fs.existsSync)(w) ? w : p.python;
      const child = spawn(exe, [p.script, "open"], { detached: true, stdio: "ignore", shell: false, windowsHide: true, cwd: path.dirname(p.script) });
      child.on("error", () => { openedAt = -Infinity; });
      child.unref();
      openedAt = now();
      return { ok: true };
    } catch (e) { return { ok: false, reason: "failed" }; }
  }
  return { load, open };
}

module.exports = { createStore, plan, parseList, parseState, cleanText, TIMEOUT_MS, OPEN_DEBOUNCE_MS };
