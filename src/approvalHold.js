// A background session that waits for the owner to approve a new project MCP server has no pid in
// `claude agents --json`, so the keep-alive sweep took it for dead and started another copy every pass
// (3 Dec 2026: one new .mcp.json, 15 waiting copies in 3.5 h).
//
// Old "blocked" entries stay in that listing for weeks, so "blocked without a pid" alone must NOT count.
// The sweep holds off only when the NEWEST pid-less job of a folder waits for an MCP approval and neither
// the .mcp.json nor the folder's local settings changed since that job was created. The approval can also be
// given or refused somewhere not watched here, so a hold ends after MAX_HOLD_MS and one new start is tried.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");

const JOB_ID_RX = /^[0-9a-f]{8}$/;
// Only the CLI's own "needs" line counts: "detail" is free text a session writes and may merely mention MCP.
const NEEDS_RX = /^approve \d+ new (project )?MCP servers?\b/i;
const MAX_HOLD_MS = 24 * 60 * 60 * 1000;
const MAX_STATE_BYTES = 64 * 1024;

function defaultJobsDir() {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "jobs");
}

function mtimeOf(io, file) {
  try {
    return io.statSync(file).mtimeMs;
  } catch (_) {
    return null;
  }
}

// Returns the id of the job the sweep should wait for, or null (= dispatch as usual). Never throws:
// anything unreadable means null, so a broken job file cannot keep an agent down.
function pendingMcpApproval(agents, sessionCwd, deps = {}) {
  const io = deps.fs || fs;
  const jobsDir = deps.jobsDir || defaultJobsDir();
  try {
    const target = path.resolve(sessionCwd);
    const newest = (agents || [])
      .filter((a) => a && a.kind === "background" && !a.pid && a.cwd && path.resolve(a.cwd) === target)
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0))[0];
    if (!newest || newest.state !== "blocked" || !JOB_ID_RX.test(String(newest.id))) return null;

    const stateFile = path.join(jobsDir, newest.id, "state.json");
    if (io.statSync(stateFile).size > MAX_STATE_BYTES) return null;
    const job = JSON.parse(io.readFileSync(stateFile, "utf8"));
    if (job.state !== "blocked" || !NEEDS_RX.test(String(job.needs || ""))) return null;
    const created = Date.parse(job.createdAt);
    const now = deps.now === undefined ? Date.now() : deps.now;
    if (!Number.isFinite(created) || now - created > MAX_HOLD_MS) return null;

    // .mcp.json lives in the session folder or its parent (the agent folder). Gone = nothing left to approve.
    const mcp = [target, path.dirname(target)].map((d) => mtimeOf(io, path.join(d, ".mcp.json"))).filter((m) => m !== null);
    if (!mcp.length) return null;
    // A later change (server list edited, approval saved) is a reason to try one new start.
    const local = mtimeOf(io, path.join(target, ".claude", "settings.local.json"));
    if (mcp.some((m) => m > created) || (local !== null && local > created)) return null;
    return newest.id;
  } catch (_) {
    return null;
  }
}

module.exports = { pendingMcpApproval, MAX_HOLD_MS };
