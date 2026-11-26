"use strict";
// Known problems (v1.165.0, Software Engineering for Security): a small catalog that turns a failure the app already sees into one
// plain sentence and, where it is safe, one fix button. Pure: no Electron, no fs. Nothing here sends anything anywhere.
//
// A "signal" is what the app noticed, e.g. { source: "write", code: "EPERM", protectedFolder: true }. match(signal) returns the
// catalog entry (or null). The words for each entry live in src/renderer/known-problems-strings.js (English + Hebrew), keyed by id.
// A fix is either "open" (one fixed address from FIX_TARGETS: an official https page or a Windows Settings/Security page, never
// a value from the signal) or "steps" (text only). Fixes never touch the person's files.

const FIX_TARGETS = Object.freeze({
  "cfa-settings": "windowsdefender://threat",   // Windows Security > Virus & threat protection (the words then say: Manage ransomware protection > Allow an app)
  "node-download": "https://nodejs.org/en/download",
});
const SAFE_TARGET = /^(https:\/\/nodejs\.org\/|windowsdefender:\/\/[a-z]+$)/;

const isWin32Perm = (c) => c === "EPERM" || c === "EACCES";
const text = (s) => (typeof s === "string" ? s : "");

// Order matters: the first matching entry wins. Left out on purpose (no place in the app that can see them yet): a port reserved by
// Windows (the app listens only on pipes and port 0) and "Claude is not signed in" (no clean hook; the agent pane shows it).
// Claude Code missing is NOT here: renderer.js checkClaudeCliHealth() already runs a real `claude --version` and shows its own warning.
const CATALOG = Object.freeze([
  {
    id: "cfa-blocked",
    // Windows Controlled Folder Access refuses writes by an app it does not know, inside Desktop/Documents/Pictures/...
    // bugReportMain reports it when the Desktop write fails and the app's own folder works (protectedFolder: true).
    match: (s) => s.source === "write" && isWin32Perm(s.code) && s.protectedFolder === true,
    fix: { kind: "open", target: "cfa-settings" },
  },
  {
    id: "node-missing",
    match: (s) => s.source === "npm" && (s.notFound === true || s.code === "ENOENT"),
    fix: { kind: "open", target: "node-download" },
  },
]);

function match(signal) {
  if (!signal || typeof signal !== "object") return null;
  for (const e of CATALOG) { try { if (e.match(signal)) return e; } catch (err) { /* a bad signal never throws out of here */ } }
  return null;
}

function fixUrl(id) {
  const e = CATALOG.find((x) => x.id === id);
  if (!e || e.fix.kind !== "open") return null;
  const u = FIX_TARGETS[e.fix.target];
  return u && SAFE_TARGET.test(u) ? u : null;
}

// Keeps what was seen this run, so the banner can show problems noticed before the window was ready, and the same problem is
// announced at most once per `quietMs` (default 10 min). Dismiss hides it until it happens again after the quiet time.
function createTracker({ now = () => Date.now(), quietMs = 10 * 60 * 1000 } = {}) {
  const seen = new Map();   // id -> { at, count, dismissed }
  return {
    report(signal) {
      const e = match(signal);
      if (!e) return null;
      const t = now(), cur = seen.get(e.id);
      if (cur && t - cur.at < quietMs) { cur.count++; return null; }
      seen.set(e.id, { at: t, count: (cur ? cur.count : 0) + 1, dismissed: false });
      return { id: e.id, fix: e.fix.kind };
    },
    dismiss(id) { const cur = seen.get(id); if (!cur) return false; cur.dismissed = true; return true; },
    current() { return [...seen.entries()].filter(([, v]) => !v.dismissed).map(([id]) => ({ id, fix: CATALOG.find((x) => x.id === id).fix.kind })); },
  };
}

module.exports = { CATALOG, FIX_TARGETS, match, fixUrl, createTracker };
