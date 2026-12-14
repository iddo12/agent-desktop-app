"use strict";
// v1.77.3: the 60 s approval-blocked scan of ~/.claude/jobs, split out so it can be unit-tested.
// Two changes vs the inline version in main.js:
//  1. Per-agent decision AFTER the whole scan. Before, a stale non-blocked job file of the same agent that was read
//     after the blocked one (or before it, on the next pass) deleted the 90 s "waiting since" entry, so the threshold
//     was never reached and the Approve/Deny banner could not appear.
//  2. Cheap re-scans: job dirs whose state.json is older than 36 h are remembered and never stat'ed again; others are
//     re-read only when their mtime changed.
const fs = require("fs");
const path = require("path");

const MAX_AGE_MS = 36 * 3600 * 1000;

function createScanCache() { return { old: new Set(), parsed: new Map() }; }

function isApprovalBlocked(st) {
  return !!st && st.tempo === "blocked" && /^approve\b/i.test(String(st.needs || ""));
}

// accept(st) -> agentPath or null (fleet filter supplied by main.js). Returns Map agentPath -> { blocked: st|null }.
// When several job files of one agent are blocked, the one with the newest mtime wins.
// v1.200.1: async (fs.promises), one file at a time. A slow disk made these reads take 13-30 s ON the main thread
// (stall watch 11-14 Dec, mark "approvalScan jobs"): now they wait in the background.
async function collectAgentJobStates(jobsDir, now, cache, accept, fsApi) {
  const f = fsApi || fs.promises;
  let ids;
  try { ids = await f.readdir(jobsDir); } catch (_) { return null; }
  const out = new Map();
  const liveIds = new Set();
  for (const id of ids) {
    if (cache.old.has(id)) continue;
    const file = path.join(jobsDir, id, "state.json");
    let mtimeMs, st;
    try {
      mtimeMs = (await f.stat(file)).mtimeMs;
      if (now - mtimeMs > MAX_AGE_MS) { cache.old.add(id); cache.parsed.delete(id); continue; }
      const c = cache.parsed.get(id);
      if (c && c.mtimeMs === mtimeMs) st = c.st;
      else { st = JSON.parse(await f.readFile(file, "utf-8")); cache.parsed.set(id, { mtimeMs, st }); }
    } catch (_) { continue; }
    liveIds.add(id);
    if (!st) continue;
    const agentPath = accept(st);
    if (!agentPath) continue;
    let e = out.get(agentPath);
    if (!e) { e = { blocked: null, blockedMtime: 0, working: false, workingMtime: 0 }; out.set(agentPath, e); }
    if (mtimeMs >= e.workingMtime) { e.working = st.state === "working"; e.workingMtime = mtimeMs; }   // the NEWEST job file decides (an old stale "working" one must not count)   // v1.164.0: phone alerts need to see a turn end
    if (isApprovalBlocked(st) && mtimeMs >= e.blockedMtime) { e.blocked = st; e.blockedMtime = mtimeMs; }
  }
  for (const id of cache.parsed.keys()) if (!liveIds.has(id)) cache.parsed.delete(id);
  return out;
}

// v1.194.15: the fleet filter for collectAgentJobStates. A job file counts when its cwd is "<agent folder>\.claude-session"
// and that folder exists. The existence answer is kept per cwd for ttlMs: one sync check per agent folder per minute,
// not one per job file every 3 s (~190 existsSync calls on Dropbox paths per tick, stall watch 11 Dec).
function makeAgentAccept(existsSync, sessionCwdPath, ttlMs = 60 * 1000) {
  const cache = new Map(); // cwd -> { at, ap }
  return (st, now) => {
    if (!st || !st.cwd || !/\.claude-session$/i.test(st.cwd)) return null; // only the fleet's agent sessions
    const c = cache.get(st.cwd);
    if (c && now >= c.at && now - c.at < ttlMs) return c.ap;   // v1.194.16 (QA 1.194.15 LOW-1): a clock stepped back re-checks
    const dir = path.dirname(st.cwd);
    const ap = existsSync(dir) && sessionCwdPath(dir) === st.cwd ? dir : null;
    cache.set(st.cwd, { at: now, ap });
    return ap;
  };
}

// v1.197.2: agents whose newest job just turned "working" (a resume). main.js drops their cached transcript stats, so a resumed
// old conversation is seen at the next poll instead of after the up to 60 s cold-cache life. `seen` is the caller's Set.
function newlyWorking(states, seen) {
  const out = [];
  for (const [agentPath, e] of states) {
    if (!e.working) seen.delete(agentPath);
    else if (!seen.has(agentPath)) { seen.add(agentPath); out.push(agentPath); }
  }
  return out;
}

module.exports = { newlyWorking, createScanCache, collectAgentJobStates, isApprovalBlocked, makeAgentAccept, MAX_AGE_MS };
