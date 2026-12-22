// Each agent may read its own folder without a permission prompt (v1.205.2, THYRA card 07-03).
// A session runs in <agent folder>\.claude-session, so the agent's own files sit one level above its cwd and every
// read of them raised a prompt. The session's settings.local.json gets a permissions.allow rule, Read(//d/folder/**),
// read as a gitignore pattern. Never the agents root or anything above it.
// Read only, on purpose: additionalDirectories is NOT used, because it also let acceptEdits sessions edit the folder,
// CLAUDE.md included, through Edit, Write and the shell. With the Read rule alone, writes there ask as before.
// permissions.ask Edit() rules for CLAUDE.md and agent_config.json make Edit and Write on them prompt in auto mode too,
// where they otherwise pass without one. Auto mode still lets shell commands write (and read) outside the session
// folder, with or without this module (checked on CLI, 22 Dec 2026).
// A path with no such rule form (UNC share) gets nothing added.
// Nothing already in settings.local.json is removed; a file that is not a JSON object is left untouched.

const fs = require("fs");
const path = require("path");
const testGuard = require("./testGuard");

const BOM = "﻿";

const PROTECTED = ["CLAUDE.md", "agent_config.json"];

// The rules for `own`, or null when the folder has no rule form we know works.
function ownRules(own) {
  let p = own.split(path.sep).join("/");
  if (process.platform === "win32") {
    const m = /^([A-Za-z]):(\/.*)$/.exec(p);
    if (!m) return null;
    p = "/" + m[1].toLowerCase() + m[2];
  }
  const base = "/" + p.replace(/[[\]*?]/g, "\\$&");
  return { allow: [`Read(${base}/**)`], ask: PROTECTED.map((name) => `Edit(${base}/${name})`) };
}

function norm(p) {
  const r = path.resolve(String(p));
  return process.platform === "win32" ? r.toLowerCase() : r;
}

// true when `dir` is `other` or one of its parents
function containsOrIs(dir, other) {
  const rel = path.relative(norm(dir), norm(other));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isPlainObject(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// Returns { changed, reason }. Never throws: a failure here must not stop an agent from starting.
function ensureOwnFolderAccess(sessionCwd, agentsRoot) {
  const skip = (reason) => ({ changed: false, reason });
  try {
    if (!sessionCwd || !agentsRoot) return skip("no folder");
    const cwd = path.resolve(sessionCwd);
    if (path.basename(cwd) !== ".claude-session") return skip("not an agent session folder");
    const own = path.dirname(cwd);
    if (containsOrIs(own, agentsRoot) || path.dirname(own) === own) return skip("would expose the agents root");
    const rules = ownRules(own);
    if (!rules) return skip("no rule form for this path");
    const file = path.join(cwd, ".claude", "settings.local.json");
    let text = null;
    try {
      text = fs.readFileSync(file, "utf-8");
    } catch (e) {
      if (e.code !== "ENOENT") return skip("unreadable settings");
    }
    let hasBom = false;
    let settings = {};
    if (text !== null) {
      hasBom = text.startsWith(BOM);
      const body = hasBom ? text.slice(1) : text;
      if (body.trim()) {
        try {
          settings = JSON.parse(body);
        } catch (e) {
          return skip("invalid JSON");
        }
      }
    }
    if (!isPlainObject(settings)) return skip("unexpected settings shape");
    if (settings.permissions === undefined) settings.permissions = {};
    if (!isPlainObject(settings.permissions)) return skip("unexpected settings shape");
    let added = false;
    for (const key of ["allow", "ask"]) {
      const have = settings.permissions[key] === undefined ? [] : settings.permissions[key];
      if (!Array.isArray(have)) return skip("unexpected settings shape");
      const missing = rules[key].filter((r) => !have.includes(r));
      if (!missing.length) continue;
      settings.permissions[key] = [...have, ...missing];
      added = true;
    }
    if (!added) return skip("already listed");
    testGuard.assertWritable(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp-" + process.pid;
    try {
      fs.writeFileSync(tmp, (hasBom ? BOM : "") + JSON.stringify(settings, null, 2) + "\n", "utf-8");
      fs.renameSync(tmp, file);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    return { changed: true, reason: "added" };
  } catch (e) {
    return skip("error: " + (e && e.code ? e.code : "unknown"));
  }
}

module.exports = { ensureOwnFolderAccess };
