// IRIS delivery route (v1.192.0, reworked 1.192.1). Pure logic, no electron, no fs of its own: everything it needs is injected, so tests need no app.
//
// Question answered: where may an IRIS direct message for agent X be handed over RIGHT NOW?
//   ad-pty        no outside session owns the agent and Agent Desktop runs (or may start) its own copy: the voice-inbox path, as before.
//   outside-owner a live session outside Agent Desktop (the Claude desktop chat the person works in) owns the agent. NEVER type into an
//                 Agent Desktop background copy then (found 2026-12-07: the message sat in a copy nobody watched).
//   none          nobody runs the agent: same hand-over as ad-pty (the voice inbox starts it under its own rules), kept apart for the audit.
// Also here: the retry backoff and which failure reasons are worth retrying (used by service._pumpDirect).
"use strict";

// v1.192.1: timeout-state-unknown is NOT retryable: the pointer may already have been typed, a second hand-over could type it twice
// (it stays visible as "Not delivered" with the manual Retry). relay-pending = a relay request is written but nobody confirmed it yet.
// minutes: 1, 2, 5, 10, then every 30 until the envelope expires
const BACKOFF_MS = [1, 2, 5, 10, 30].map((m) => m * 60 * 1000);
// 1-based attempt number that just failed -> wait before the next one
function backoffMs(tries) {
  const n = Math.max(1, Math.floor(Number(tries) || 1));
  return BACKOFF_MS[Math.min(n - 1, BACKOFF_MS.length - 1)];
}
const RETRYABLE_RE = /^(never-wake-agent-not-running|could-not-start-session|no-session|no-window|agent-paused|rate-limited|no-inbox|waiting-owner|relay-pending)/;
const isRetryable = (reason) => RETRYABLE_RE.test(String(reason || ""));
// "timeout-state-unknown" and the voice inbox's "interrupted-state-unknown": the text may have arrived
const isUnsure = (reason) => /state-unknown/.test(String(reason || ""));

// deps: { agentPath,
//   liveOwners(agentPath) -> [{ pid, owner?, why?, name? }]   outside sessions that count as live owners (agentChannel.liveForeignOwners + take-over filter)
//   relayAlive() -> bool,                                      fresh heartbeat of a relay session (agentChannel.relayAlive)
//   resolveAddressByPid(agentPath, pid) -> { socketPath } | null
//   adRunning(agentPath) -> bool (optional; absent = assume Agent Desktop may serve it)
//   stickyOwnerPid, ownerSessionAlive(agentPath, pid) -> bool   (v1.192.1) a message that already waits for the outside owner `stickyOwnerPid`
//        stays on outside-owner while that session's process still exists, even when it has been idle for more than 30 minutes
//        (liveOwners stops counting an idle session; the old route then flipped to ad-pty = the original bug) }
// Returns { route, owner?, relay?, probeError? }. A probe that throws never blocks delivery: it falls back to ad-pty and says so.
function chooseRoute(deps) {
  const d = deps || {};
  let owners = [];
  try { owners = typeof d.liveOwners === "function" ? (d.liveOwners(d.agentPath) || []) : []; }
  catch (e) { return { route: "ad-pty", probeError: String((e && e.message) || e).slice(0, 120) }; }
  let owner = owners.find((o) => o && o.owner) || owners[0] || null;
  if (!owner && d.stickyOwnerPid && typeof d.ownerSessionAlive === "function") {
    let alive = false;
    try { alive = !!d.ownerSessionAlive(d.agentPath, d.stickyOwnerPid); } catch (e) { alive = false; }
    if (alive) owner = { pid: d.stickyOwnerPid, why: "still-open", name: "" };
  }
  if (owner) {
    let relay = false, address = null;
    try {
      relay = typeof d.relayAlive === "function" && !!d.relayAlive();
      if (relay && typeof d.resolveAddressByPid === "function") address = d.resolveAddressByPid(d.agentPath, owner.pid) || null;
    } catch (e) { relay = false; address = null; }
    return { route: "outside-owner", owner: { pid: owner.pid, why: owner.why || "", name: owner.name || "" }, relay: !!(relay && address) };
  }
  let running = true;
  try { if (typeof d.adRunning === "function") running = !!d.adRunning(d.agentPath); } catch (e) { running = true; }
  return { route: running ? "ad-pty" : "none" };
}

module.exports = { chooseRoute, backoffMs, isRetryable, isUnsure, RETRYABLE_RE, BACKOFF_MS };
