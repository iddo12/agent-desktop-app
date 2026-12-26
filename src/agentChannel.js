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
// chat opened in the agent folder or below it)? `claude agents` kind "background" never shows it. Rules follow the session-owner guard:
// the owner named in <ownerDir>\<agent>.json counts while busy (hook or transcript activity under 6 h) or active under 30 minutes; any other
// outside session counts only while busy AND active under 30 minutes, and never while the owner is a live Agent Desktop copy.
// Busy = registry status other than "idle"; without a status, an unanswered main-thread tool call in the transcript.
// A dead or reused pid never counts; sdk (scripted) sessions and background copies never count. Never reads the sibling *.key files.
const OWNER_FRESH_MS = 30 * 60 * 1000;
const OWNER_BUSY_MAX_MS = 6 * 60 * 60 * 1000;
const TAIL_BYTES = 6000000;

// FILETIME (string) the process was created, "0" if it is not running, null if it cannot be read
const startCache = new Map(); // pid -> { v, at }
function processStart(pid) {
  const n = Math.floor(Number(pid));
  if (process.platform !== "win32" || !(n > 0)) return null;
  const hit = startCache.get(n);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.v;
  let v = null;
  try {
    const out = String(require("child_process").execFileSync("powershell.exe", startProbeArgs(n), { windowsHide: true, timeout: 5000 })).trim();
    if (/^\d+$/.test(out)) v = out;
  } catch (e) { /* unknown */ }
  startCache.set(n, { v, at: Date.now() }); // unknown (null) too: a failing probe blocks the main thread for up to 5 s
  return v;
}
function startProbeArgs(n) {
  const cmd = `$p = Get-Process -Id ${n} -ErrorAction SilentlyContinue; if (-not $p) { '0' } else { try { [string]$p.StartTime.ToFileTimeUtc() } catch { '?' } }`;
  return ["-NoProfile", "-NonInteractive", "-Command", cmd];
}
// 2026-12-11: the same answer WITHOUT blocking. processStart() starts PowerShell synchronously on the caller's thread; in Agent
// Desktop that is the main thread, and sync-stalls.log shows it frozen 5.3-6.2 s per probe (10 times in 13 minutes on 10 Dec), each
// one a "(Not Responding)" window. This one answers from the cache and refreshes it in the background. While nothing is known yet,
// or the old answer was "not running", it says null = unknown, which every caller already treats as "same process" (the cautious
// side: the outside copy keeps counting as live until the real answer arrives, a few seconds later). An answer older than 60 s
// is also null while its refresh runs (review F1): Windows reuses pids, so an old start time is no evidence.
const startProbing = new Set();
function processStartSoft(pid) {
  const n = Math.floor(Number(pid));
  if (process.platform !== "win32" || !(n > 0)) return null;
  const hit = startCache.get(n);
  if (hit && Date.now() - hit.at < 60 * 1000) return hit.v === "0" ? null : hit.v;
  if (!startProbing.has(n)) {
    startProbing.add(n);
    if (startCache.size > 500) startCache.clear();
    try {
      const child = require("child_process").execFile("powershell.exe", startProbeArgs(n), { windowsHide: true, timeout: 15000 }, (err, stdout) => {
        startProbing.delete(n);
        const out = err ? "" : String(stdout).trim();
        startCache.set(n, { v: /^\d+$/.test(out) ? out : null, at: Date.now() });
      });
      if (child && typeof child.unref === "function") child.unref();
    } catch (e) { startProbing.delete(n); }
  }
  return null; // expired: a pid can be reused, so an old start time is no evidence; unknown = same process until the probe answers
}
// same test as the guard: unknown = same process; a reused pid starts much later than 2 s
function sameProcess(pid, procStart, startOf) {
  if (!/^\d+$/.test(String(procStart || ""))) return true;
  const now = startOf(pid);
  if (now === null || now === undefined) return true;
  if (String(now) === "0") return false;
  const diff = BigInt(now) - BigInt(procStart);
  return (diff < 0n ? -diff : diff) < 20000000n;
}
const onNetwork = (p) => /^[\\/]{2}/.test(p);
function mtimeOf(p) {
  if (!p || onNetwork(p)) return 0;
  try { return fs.statSync(p).mtimeMs; } catch (e) { return 0; }
}
// true if the transcript ends with a tool call of the main thread that has no result yet
function toolRunning(p) {
  if (!p || onNetwork(p)) return false;
  let lines;
  try {
    const size = fs.statSync(p).size, len = Math.min(size, TAIL_BYTES), buf = Buffer.alloc(len), fd = fs.openSync(p, "r");
    try { fs.readSync(fd, buf, 0, len, size - len); } finally { fs.closeSync(fd); }
    lines = buf.toString("utf-8").split("\n");
  } catch (e) { return false; }
  const done = new Set();
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const e = JSON.parse(lines[i]);
      if (e.isSidechain || e.isMeta || (e.type !== "user" && e.type !== "assistant")) continue;
      const blocks = Array.isArray(e.message.content) ? e.message.content.filter((b) => b && typeof b === "object") : [];
      if (e.type === "user") {
        const results = blocks.filter((b) => b.type === "tool_result");
        if (!results.length) return false; // a prompt: nothing older is still running
        results.forEach((b) => done.add(b.tool_use_id));
      } else if (blocks.some((b) => b.type === "tool_use" && !done.has(b.id))) return true;
    } catch (err) { /* partial line */ }
  }
  return false;
}

function readRegistry(sessionsDir) {
  const out = [];
  let names;
  try { names = fs.readdirSync(sessionsDir); } catch (e) { return out; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    try { const d = readJsonFile(path.join(sessionsDir, f)); if (d && d.pid) out.push(d); } catch (e) { if (e && e.code === "ETIMEDOUT") out.unknown = true; /* else half written */ }
  }
  return out;
}
// 2026-12-11: the same list for every caller within maxAgeMs. The 30 s keep-going sweeps asked liveForeignOwners() for every agent,
// twice, and each call re-read and re-parsed every file of the registry on the main thread. Callers must not change the entries.
let sharedRegistry = null;
function readRegistryShared(sessionsDir, maxAgeMs) {
  const now = Date.now();
  if (sharedRegistry && sharedRegistry.dir === sessionsDir && now - sharedRegistry.at >= 0 && now - sharedRegistry.at < maxAgeMs) return sharedRegistry.list;
  const list = readRegistry(sessionsDir);
  sharedRegistry = { dir: sessionsDir, at: now, list };
  return list;
}
// the guard's folder rule: the agent folder itself or anything below it
function inFolder(cwd, want) {
  const c = norm(cwd);
  return c === want || c.startsWith(want + path.sep);
}
// 2026-12-20 (A2): maxAgeMs > 0 is for the 30 s sweeps only (same window as the shared registry): the record read within that window is reused.
// No maxAgeMs (every start / stop / deliver decision, mayStopNonOwner) = a fresh read, exactly as before. A fresh read also refreshes the cache entry.
const ownerCache = new Map(); // file -> { at, value }
function readOwnerRecord(agentPath, ownerDir, maxAgeMs) {
  const dir = ownerDir || path.join(os.homedir(), ".claude", "session_owner");
  const file = path.join(dir, path.basename(path.resolve(agentPath)) + ".json");
  const at = Date.now(), c = ownerCache.get(file);
  if (maxAgeMs > 0 && c && at - c.at >= 0 && at - c.at < maxAgeMs) return c.value;
  let o = null;
  try { o = readJsonFile(file); o = o && o.sessionId ? o : null; }
  catch (e) { if (e && e.code === "ETIMEDOUT") return UNKNOWN_OWNER; o = null; } // not cached: the next call reads again
  ownerCache.set(file, { at, value: o });
  return o;
}
// v1.217.0 OWNER LEASE: <ownerDir>\config.json {"lease": true} = the owner named in <agent>.json stays owner while its process is alive,
// however long it has been quiet (no 30 minute test). Absent or false = the old behaviour. Read with a 5 s cache (never with an injected clock).
const leaseCache = new Map();
// Fails SAFE: only "file not found" means lease off. Any other read error (ETIMEDOUT on a slow disk, half-written file) = lease ON, and
// that answer is never cached. An injected clock (`now`) or reader never writes the cache. `reader` is for tests.
const LEASE_CAP_MS = 48 * 60 * 60 * 1000; // hung-owner cap; session_owner.py has the same LEASE_CAP (48 h) for the guard side
function leaseEnabled(ownerDir, now, reader) {
  const file = path.join(ownerDir || path.join(os.homedir(), ".claude", "session_owner"), "config.json");
  const at = Date.now(), c = leaseCache.get(file);
  const pure = !!now || !!reader;
  if (!pure && c && at - c.at >= 0 && at - c.at < 5000) return c.value;
  let v = false;
  try { const j = (reader || readJsonFile)(file); v = !!(j && j.lease === true); }
  catch (e) { if (e && e.code === "ENOENT") v = false; else return true; }
  if (!pure) leaseCache.set(file, { at, value: v });
  return v;
}
// v1.217.0: keep a refused REAL message (wake, card, peer text) in the guard's inbox format so the live owner copy gets it
// (session_owner.py waiting() reads dropped\<agent>__<owner session>.txt). Returns the file written, or "" when nothing was written.
function parkRefused(agentPath, ownerSessionId, label, text, opts = {}) {
  try {
    const sid = String(ownerSessionId || "");
    if (!sid || sid === "unknown" || !String(text || "").trim()) return "";
    const dir = path.join(opts.ownerDir || path.join(os.homedir(), ".claude", "session_owner"), "dropped");
    fs.mkdirSync(dir, { recursive: true });
    const safe = (x) => String(x).replace(/[^A-Za-z0-9._-]/g, "_");
    const d = new Date(opts.now || Date.now()), z = (n) => String(n).padStart(2, "0");
    const stamp = `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())} ${z(d.getHours())}:${z(d.getMinutes())}:${z(d.getSeconds())}`;
    // the agent part must equal session_owner.py safe(): letters, digits and "-" only (no spaces, "&", "_"), max 64, else "none"
    const safeAgent = (x) => String(x).replace(/[^\p{L}\p{N}-]/gu, "").slice(0, 64) || "none";
    const prefix = safeAgent(path.basename(path.resolve(agentPath))) + "__" + safe(sid);
    // dedupe: the same text already waiting for this owner is not written again
    for (const fn of fs.readdirSync(dir)) {
      if (!(fn === prefix + ".txt" || (fn.startsWith(prefix + "__") && fn.endsWith(".txt")))) continue;
      try { if (fs.readFileSync(path.join(dir, fn), "utf8").includes("\n" + String(text) + "\n")) return ""; } catch (e) { /* consumed meanwhile */ }
    }
    // one unique file per message (never an append to a shared file the owner may be renaming away); waiting() reads <agent>__*.txt
    const file = path.join(dir, prefix + "__" + (opts.now || Date.now()) + "-" + Math.random().toString(36).slice(2, 8) + ".txt");
    const tmpf = file + ".part";
    fs.writeFileSync(tmpf, stamp + " " + String(label || "Agent Desktop message") + "\n" + String(text) + "\n\n", "utf8");
    fs.renameSync(tmpf, file);
    return file;
  } catch (e) { return ""; }
}
const UNKNOWN_OWNER = Object.freeze({ unknown: true }); // the record exists but the disk did not answer: not the same as "no record"
function isOwnerEntry(owner, d) {
  if (!owner) return false;
  if (d.sessionId && owner.sessionId === d.sessionId) return true;
  return Number(owner.pid) === Number(d.pid) && !!owner.procStart && String(owner.procStart) === String(d.procStart);
}
// opts: sessionsDir, ownerDir, projectsDir, now, alive(pid), startOf(pid), adCopies (entries of `claude agents --json` that are Agent
// Desktop's), adPids (its own ptys)
function liveForeignOwners(agentPath, opts = {}) {
  const dir = opts.sessionsDir || path.join(os.homedir(), ".claude", "sessions");
  const projects = opts.projectsDir || path.join(os.homedir(), ".claude", "projects");
  const now = opts.now || Date.now();
  const alive = opts.alive || pidAlive;
  const startOf = opts.startOf || processStartSoft;
  const running = (pid, procStart) => alive(pid) && sameProcess(pid, procStart, startOf);
  const want = norm(agentPath);
  // only background copies of this folder are Agent Desktop's: an unfiltered listing also holds the outside chats themselves
  const ad = (opts.adCopies || []).filter((c) => c && c.kind === "background" && (!c.cwd || inFolder(c.cwd, want)));
  const adPids = new Set((opts.adPids || []).map(Number));
  const adIds = new Set();
  for (const c of ad) { if (c.sessionId) adIds.add(c.sessionId); if (c.pid) adPids.add(Number(c.pid)); }
  const sweep = opts.registryMaxAgeMs > 0 && !opts.now; // the 30 s sweeps (see readRegistryShared); never with an injected clock
  const record = readOwnerRecord(agentPath, opts.ownerDir, sweep ? opts.registryMaxAgeMs : 0);
  const owner = record && !record.unknown ? record : null;
  const registry = sweep ? readRegistryShared(dir, opts.registryMaxAgeMs) : readRegistry(dir);
  const isBg = (d) => /^(bg|background|daemon)/i.test(String(d.kind || ""));
  let ownerIsOurs; // computed only when a non-owner candidate needs it
  const ownerIsLiveAdCopy = () => {
    if (ownerIsOurs === undefined) {
      ownerIsOurs = !!owner && (adIds.has(owner.sessionId) || adPids.has(Number(owner.pid)) || registry.some((d) => isBg(d) && isOwnerEntry(owner, d))) &&
        !!owner.pid && running(Number(owner.pid), owner.procStart);
    }
    return ownerIsOurs;
  };
  const lease = !!owner && leaseEnabled(opts.ownerDir, opts.now, opts.leaseReader);
  const within = (ms, ...stamps) => now - Math.max(0, ...stamps.filter((x) => Number.isFinite(x) && x <= now + 60 * 1000)) <= ms;
  const out = [];
  for (const d of registry) {
    if (!d.cwd || !inFolder(d.cwd, want)) continue;
    if (/^sdk/i.test(String(d.entrypoint || "")) || isBg(d)) continue;
    if (adPids.has(Number(d.pid)) || (d.sessionId && adIds.has(d.sessionId))) continue;
    if (!alive(d.pid)) continue;
    const named = isOwnerEntry(owner, d);
    const transcript = (named && owner.transcript) ? String(owner.transcript)
      : /^[A-Za-z0-9-]+$/.test(String(d.sessionId || "")) ? path.join(projects, String(d.cwd).replace(/[^A-Za-z0-9-]/g, "-"), d.sessionId + ".jsonl") : "";
    const busy = d.status ? String(d.status) !== "idle" : toolRunning(transcript);
    const written = mtimeOf(transcript);
    let why = null;
    if (named) {
      const beat = Number(owner.beat) * 1000, human = Number(owner.human_at) * 1000;
      if (busy && within(OWNER_BUSY_MAX_MS, beat, human, written)) why = "busy";
      else if (!busy && within(OWNER_FRESH_MS, beat, human, written, Number(d.statusUpdatedAt))) why = "recent-owner";
      else if (lease && within(LEASE_CAP_MS, beat, human, written, Number(d.statusUpdatedAt))) why = "lease"; // v1.217.0: alive owner; 48 h of total quiet = hung, lease ends
    } else if (busy && within(OWNER_FRESH_MS, written, Number(d.statusUpdatedAt)) && !ownerIsLiveAdCopy()) why = "busy";
    if (!why || !sameProcess(d.pid, d.procStart, startOf)) continue;
    out.push({
      pid: Number(d.pid), sessionId: String(d.sessionId || d.pid), entrypoint: String(d.entrypoint || ""), name: String(d.name || ""),
      status: String(d.status || ""), why, owner: named, humanAt: named ? Number(owner.human_at || 0) * 1000 : 0,
    });
  }
  // ONE COPY: a record the disk did not deliver in time may be the other copy, so the answer is "unknown" (hold and retry), never "nobody"
  if (!out.length && (registry.unknown || (record && record.unknown))) {
    out.push({ pid: 0, sessionId: "unknown", entrypoint: "", name: "", status: "", why: "unknown", owner: false, humanAt: 0 });
  }
  return out.sort((x, y) => (y.owner ? 1 : 0) - (x.owner ? 1 : 0));
}
function liveForeignOwner(agentPath, opts) { return liveForeignOwners(agentPath, opts)[0] || null; }

// Pure: may the sweep stop this Agent Desktop copy because another copy owns the agent? Anything unknown = keep it.
const NON_OWNER_IDLE_MS = 10 * 60 * 1000;
function mayStopNonOwner({ copy, entry, ownerRecord, row, subagents, lastHumanInputMs, now }) {
  if (!ownerRecord || !ownerRecord.sessionId) return { stop: false, reason: "no owner record" };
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

// v1.192.0: the address of ONE named live session of this agent (the outside owner), not "the freshest one". Only cwd/pid/socket are read.
function resolveAddressByPid(agentPath, pid, sessionsDir) {
  const dir = sessionsDir || path.join(os.homedir(), ".claude", "sessions");
  const want = norm(agentPath);
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return null; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    let d;
    try { d = readJsonFile(path.join(dir, f)); } catch (e) { continue; }
    if (!d || !d.cwd || !d.messagingSocketPath || Number(d.pid) !== Number(pid) || !inFolder(d.cwd, want)) continue;
    if (!pidAlive(d.pid)) return null;
    return { socketPath: d.messagingSocketPath, pid: d.pid, updatedAt: d.updatedAt || d.startedAt || 0 };
  }
  return null;
}

// v1.192.1: is this outside session's process still there (registry row inside the agent folder, pid alive, same process)? Used so a message that
// waits for an outside owner keeps waiting while that session is merely idle (liveForeignOwners stops counting it after 30 minutes).
function ownerSessionAlive(agentPath, pid, sessionsDir, startOf) {
  const dir = sessionsDir || path.join(os.homedir(), ".claude", "sessions");
  const want = norm(agentPath);
  let names;
  try { names = fs.readdirSync(dir); } catch (e) { return false; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    let d;
    try { d = readJsonFile(path.join(dir, f)); } catch (e) { continue; }
    if (!d || !d.cwd || Number(d.pid) !== Number(pid) || !inFolder(d.cwd, want)) continue;
    if (/^(bg|background|daemon)/i.test(String(d.kind || "")) || /^sdk/i.test(String(d.entrypoint || ""))) return false;
    return pidAlive(d.pid) && sameProcess(d.pid, d.procStart, startOf || processStartSoft);
  }
  return false;
}

// v1.192.1: what happened to a relay request we wrote? "done" / "failed" = the relay moved it to done\ or failed\ (siblings of requests\),
// "queued" = still in requests\, "unknown" = in none of them (taken by the relay and not finished, or cleaned up). The file we wrote only
// means "written"; only "done" means a relay session handed it over.
function relayOutcome(id) {
  if (!id || !/^[0-9A-Za-z-]+$/.test(String(id))) return "unknown";
  const base = path.join(relayDir(), "..");
  const has = (sub) => { try { return fs.existsSync(path.join(base, sub, id + ".json")); } catch (e) { return false; } };
  if (has("done")) return "done";
  if (has("failed")) return "failed";
  try { if (fs.existsSync(path.join(relayDir(), id + ".json"))) return "queued"; } catch (e) { /* fall through */ }
  return "unknown";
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
  const addr = opts && opts.pid ? resolveAddressByPid(agentPath, opts.pid, sessionsDir) : resolveAddress(agentPath, sessionsDir);
  if (!addr) return { ok: false, reason: "no live session address" };
  if (!transport) return { ok: false, reason: "no channel transport registered" };
  try {
    const r = await transport(addr.socketPath, text, { agent: path.basename(path.resolve(agentPath)), ttlSec: (opts && opts.ttlSec) || 120 });
    return r && r.ok ? { ok: true, queued: !!r.queued, id: r.id } : { ok: false, reason: (r && r.reason) || "transport rejected" };
  } catch (e) {
    return { ok: false, reason: e && e.message };
  }
}

module.exports = { processStart, processStartSoft, readRegistryShared, toolRunning, OWNER_BUSY_MAX_MS, liveForeignOwners, liveForeignOwner, leaseEnabled, parkRefused, mayStopNonOwner, readRegistry, readOwnerRecord, OWNER_FRESH_MS, NON_OWNER_IDLE_MS, resolveAddress, resolveAddressByPid, ownerSessionAlive, relayOutcome, setTransport, send, fileDropTransport, cancel, relayDir, heartbeatPath, relayAlive };
