// v1.63.4: the agent message channel ("uds:<socket>" in SendMessage terms). Address resolution
// follows shared_tools\find_agent.py: every live session writes ~/.claude/sessions/<pid>.json with
// its cwd and messagingSocketPath; Agent Desktop runs each agent in <agent folder>\.claude-session.
// Only cwd/pid/messagingSocketPath/updatedAt are read from those files - never the sibling *.key files.
const fs = require("fs");
const { readJsonFile } = require("./jsonfile");
const path = require("path");
const os = require("os");

function pidAlive(pid) {
  try { process.kill(Number(pid), 0); return true; } catch (e) { return e && e.code === "EPERM"; }
}

function norm(p) { return path.resolve(p).replace(/[\/]+$/, "").toLowerCase(); }

function resolveAddress(agentPath, sessionsDir) {
  const dir = sessionsDir || path.join(os.homedir(), ".claude", "sessions");
  const want = norm(agentPath);
  let best = null;
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return null; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    let d;
    try { d = readJsonFile(path.join(dir, f)); } catch (e) { continue; }
    if (!d || !d.cwd || !d.messagingSocketPath) continue;
    let c = norm(d.cwd);
    if (path.basename(c) === ".claude-session") c = path.dirname(c);
    if (c !== want) continue;
    if (!pidAlive(d.pid)) continue;
    const upd = d.updatedAt || d.startedAt || 0;
    if (!best || upd > best.updatedAt) best = { socketPath: d.messagingSocketPath, pid: d.pid, updatedAt: upd };
  }
  return best;
}

// v1.190.0 ONE COPY PER AGENT: is a copy of this agent that Agent Desktop does NOT run alive right now (typically a Claude desktop app
// chat opened in the agent folder)? `claude agents` kind "background" never shows it. Same rule as the session-owner guard: it counts when
// its registry status is busy / shell / waiting, or it is the owner named in <ownerDir>\<agent>.json with activity under 30 minutes old.
// A dead pid never counts; sdk (scripted) sessions and background copies never count. Never reads the sibling *.key files.
const OWNER_FRESH_MS = 30 * 60 * 1000;
const BUSY_STATUS = ["busy", "shell", "waiting"];

function readRegistry(sessionsDir) {
  const out = [];
  let names;
  try { names = fs.readdirSync(sessionsDir); } catch (e) { return out; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    try { const d = readJsonFile(path.join(sessionsDir, f)); if (d && d.pid) out.push(d); } catch (e) { /* half written */ }
  }
  return out;
}
function folderOf(cwd) {
  let c = norm(cwd);
  if (path.basename(c) === ".claude-session") c = path.dirname(c);
  return c;
}
function readOwnerRecord(agentPath, ownerDir) {
  const dir = ownerDir || path.join(os.homedir(), ".claude", "session_owner");
  try { const o = readJsonFile(path.join(dir, path.basename(path.resolve(agentPath)) + ".json")); return o && o.sessionId ? o : null; } catch (e) { return null; }
}
function isOwnerEntry(owner, d) {
  if (!owner) return false;
  if (d.sessionId && owner.sessionId === d.sessionId) return true;
  return Number(owner.pid) === Number(d.pid) && !!owner.procStart && String(owner.procStart) === String(d.procStart);
}
function ownerActivityMs(owner, d, now) {
  const stamps = [Number(owner.beat) * 1000, Number(owner.human_at) * 1000, Number(d.statusUpdatedAt)];
  const t = String(owner.transcript || "");
  if (t && !/^[\\/]{2}/.test(t)) { try { stamps.push(fs.statSync(t).mtimeMs); } catch (e) { /* none */ } }
  return Math.max(0, ...stamps.filter((x) => Number.isFinite(x) && x <= now + 60 * 1000));
}
// opts: sessionsDir, ownerDir, now, alive(pid), adCopies (entries of `claude agents --json` that are Agent Desktop's), adPids (its own ptys)
function liveForeignOwners(agentPath, opts = {}) {
  const dir = opts.sessionsDir || path.join(os.homedir(), ".claude", "sessions");
  const now = opts.now || Date.now();
  const alive = opts.alive || pidAlive;
  const ad = opts.adCopies || [];
  const adPids = new Set((opts.adPids || []).map(Number));
  const adIds = new Set();
  for (const c of ad) { if (c.sessionId) adIds.add(c.sessionId); if (c.pid) adPids.add(Number(c.pid)); }
  const want = norm(agentPath);
  const owner = readOwnerRecord(agentPath, opts.ownerDir);
  const out = [];
  for (const d of readRegistry(dir)) {
    if (!d.cwd || folderOf(d.cwd) !== want) continue;
    if (/^sdk/i.test(String(d.entrypoint || ""))) continue;
    if (/^(bg|background|daemon)/i.test(String(d.kind || ""))) continue;
    if (adPids.has(Number(d.pid)) || (d.sessionId && adIds.has(d.sessionId))) continue;
    if (!alive(d.pid)) continue;
    const busy = BUSY_STATUS.includes(String(d.status || ""));
    const named = isOwnerEntry(owner, d);
    const recent = named && now - ownerActivityMs(owner, d, now) <= OWNER_FRESH_MS;
    if (!busy && !recent) continue;
    out.push({
      pid: Number(d.pid), sessionId: String(d.sessionId || d.pid), entrypoint: String(d.entrypoint || ""), name: String(d.name || ""),
      status: String(d.status || ""), why: busy ? "busy" : "recent-owner", owner: named, humanAt: named ? Number(owner.human_at || 0) * 1000 : 0,
    });
  }
  return out.sort((x, y) => (y.owner ? 1 : 0) - (x.owner ? 1 : 0));
}
function liveForeignOwner(agentPath, opts) { return liveForeignOwners(agentPath, opts)[0] || null; }

// Pure: may the sweep stop this Agent Desktop copy because another copy owns the agent? Anything unknown = keep it.
const NON_OWNER_IDLE_MS = 10 * 60 * 1000;
function mayStopNonOwner({ copy, entry, ownerRecord, row, subagents, lastHumanInputMs, now }) {
  if (ownerRecord && ownerRecord.sessionId && (ownerRecord.sessionId === copy.sessionId || (entry && isOwnerEntry(ownerRecord, entry)))) return { stop: false, reason: "this copy is the owner" };
  if (!entry || entry.status !== "idle") return { stop: false, reason: "status unknown or not idle (a background task shows as shell)" };
  if (String(copy.status || "").toLowerCase() === "busy") return { stop: false, reason: "busy" };
  if (!row || row.busy || row.unfinished || !(row.idleMs >= NON_OWNER_IDLE_MS)) return { stop: false, reason: "not idle for 10 minutes" };
  if (!subagents || subagents.count > 0 || subagents.recent > 0) return { stop: false, reason: "sub-agents running or unknown" };
  if (lastHumanInputMs && now - lastHumanInputMs < NON_OWNER_IDLE_MS) return { stop: false, reason: "the user typed to it recently" };
  return { stop: true, reason: "idle copy that is not the owner" };
}

// The wire protocol for delivering a message over the socket is owned by Claude Code and is
// authenticated (per-session peer token). It is intentionally NOT reimplemented here from guesswork:
// a transport is injected with setTransport(fn(socketPath, text) -> Promise<{ok, reason?}>).
// Until one is registered, send() reports unavailable and callers fall back to pty typing.
// v1.63.5: the default transport is a file drop. It never talks to the pipe; it writes one JSON
// request per file into the relay directory, and a separate Claude session (the "relay") delivers it
// with SendMessage and moves it to done/ or failed/ (siblings of requests/). Delivery is still judged by the
// marker-in-transcript check in handoffDelivery.js, so {ok:true, queued:true} only means "written".
const HEARTBEAT_MAX_AGE_MS = 60 * 1000; // the relay touches <relayDir>/../relay-alive every ~20 s
function userDataDir() {
  try { return require("electron").app.getPath("userData"); } catch (e) { return path.join(os.tmpdir(), "agent-desktop"); }
}
// v1.63.8: the default lives under the user's HOME, not userData. The relay is a Claude Desktop (MSIX)
// process, and MSIX redirects its writes under %APPDATA% to a private package copy, so a dir under
// AppData never showed the relay's heartbeat to Agent Desktop. Test mode (sandbox) must never share
// the live relay dir, so it stays under the sandbox's own userData.
function relayDir() {
  if (process.env.AGENT_DESKTOP_RELAY_DIR) return process.env.AGENT_DESKTOP_RELAY_DIR;
  if (process.env.AGENT_DESKTOP_TEST_MODE === "1") return path.join(userDataDir(), "handoff_relay", "requests");
  return path.join(os.homedir(), ".agent-desktop-relay", "requests");
}
function heartbeatPath() { return path.join(relayDir(), "..", "relay-alive"); }
function relayAlive() {
  try { return Date.now() - fs.statSync(heartbeatPath()).mtimeMs < HEARTBEAT_MAX_AGE_MS; } catch (e) { return false; }
}

let seq = 0;
function fileDropTransport(socketPath, text, meta) {
  // No fresh heartbeat = nobody is delivering these files: report unavailable so the caller types into the pty.
  if (!relayAlive()) return { ok: false, reason: "no relay" };
  const dir = relayDir();
  fs.mkdirSync(dir, { recursive: true });
  const nowMs = Date.now();
  const createdAt = new Date(nowMs).toISOString();
  const ttlSec = (meta && meta.ttlSec) || 120;
  const id = createdAt.replace(/[-:.TZ]/g, "") + "-" + process.pid + "-" + (++seq) + "-" + Math.random().toString(36).slice(2, 8);
  const agent = (meta && meta.agent) || "";
  const req = { id, agent, to: "uds:" + socketPath, text: String(text), createdAt, ttlSec, expiresAt: new Date(nowMs + ttlSec * 1000).toISOString() };
  const tmp = path.join(dir, "." + id + ".tmp");   // not *.json, so the reader never sees a partial file
  fs.writeFileSync(tmp, JSON.stringify(req), "utf-8");
  fs.renameSync(tmp, path.join(dir, id + ".json"));
  return { ok: true, queued: true, id };
}

// v1.63.8: withdraw a request that is still waiting (a late relay must not deliver it after the pty fallback).
function cancel(id) {
  if (!id || !/^[0-9A-Za-z-]+$/.test(String(id))) return { ok: false, removed: false };
  try { fs.unlinkSync(path.join(relayDir(), id + ".json")); return { ok: true, removed: true }; }
  catch (e) { return { ok: true, removed: false }; }
}

let transport = fileDropTransport;
function setTransport(fn) { transport = typeof fn === "function" ? fn : null; }

async function send(agentPath, text, sessionsDir, opts) {
  const addr = resolveAddress(agentPath, sessionsDir);
  if (!addr) return { ok: false, reason: "no live session address" };
  if (!transport) return { ok: false, reason: "no channel transport registered" };
  try {
    const r = await transport(addr.socketPath, text, { agent: path.basename(path.resolve(agentPath)), ttlSec: (opts && opts.ttlSec) || 120 });
    return r && r.ok ? { ok: true, queued: !!r.queued, id: r.id } : { ok: false, reason: (r && r.reason) || "transport rejected" };
  } catch (e) {
    return { ok: false, reason: e && e.message };
  }
}

module.exports = { liveForeignOwners, liveForeignOwner, mayStopNonOwner, readRegistry, readOwnerRecord, OWNER_FRESH_MS, NON_OWNER_IDLE_MS, resolveAddress, setTransport, send, fileDropTransport, cancel, relayDir, heartbeatPath, relayAlive };
