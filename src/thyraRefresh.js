// THYRA CARD "REFRESH" (v1.202.0, Software Engineering, 2026-12-17; spec E:\Claude work\Security\thyra_refresh_1217\SPEC.md).
// Iddo comes back after hours and wants to know if an old open card is still relevant BEFORE he acts. A refresh icon on each card (and "Refresh all" above the
// list) asks the OWNING agent, through the same chat path as THYRA Ideas > Send to (main.js sendToAgentChat), to check: `ask_iddo.py keep <id>` if the card is
// still relevant (stamps confirmed_at / confirmed_by in the ask file), `ask_iddo.py resolve <id> --reason stale` if not (file moves to answered\ with
// resolved_reason "stale", listed under "Closed as stale").
// Pure logic here (message text, rate limit, grouping, card state); main.js does the file reads, the send and the IPC. The message is built HERE from the ask
// file main just re-read, never from renderer text. Nothing is sent on a timer: only the owner's real click reaches this.
"use strict";
const fs = require("fs"), path = require("path");

const MIN_GAP_MS = 5 * 60 * 1000;      // max one ask per card per 5 minutes
const LATE_MS = 10 * 60 * 1000;        // no answer after 10 minutes: amber
const ID_RX = /^[\w-]+$/;
const MAX_TITLE = 90, MAX_IDS_PER_MSG = 12;

// one short line from the question: no control characters (it goes into an agent's chat), no backticks (the message uses them as code marks)
function titleOf(question) {
  const t = String(question == null ? "" : question).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069`]+/g, " ").replace(/\s+/g, " ").trim();
  return t.length > MAX_TITLE ? t.slice(0, MAX_TITLE - 1).replace(/\s+\S*$/, "") + "..." : t;
}
function oneMessage(c) {
  return "THYRA card " + c.id + " " + titleOf(c.question) + ": still relevant? Check; run `ask_iddo.py keep " + c.id + "` if yes, `ask_iddo.py resolve " + c.id + " --reason stale` if no.";
}
// cards: [{id, question}] (one agent). One card -> the spec's exact wording; several -> one message listing every id.
function messageFor(cards) {
  if (!cards.length) return "";
  if (cards.length === 1) return oneMessage(cards[0]);
  return "THYRA refresh: " + cards.length + " open cards, still relevant? " + cards.map((c) => c.id + " " + titleOf(c.question)).join(" | ") +
    ". For each card that is still relevant run `ask_iddo.py keep <id>`; for each that is not run `ask_iddo.py resolve <id> --reason stale`.";
}

// asks = the ask files as main just read them; want = ids to refresh ("all" = every open card); askedAt = {id: ms}.
// Returns { groups: [{agent, cards:[{id,question}]}], skipped: [{id, why}] }. why: "recent" (asked < 5 min ago), "gone" (not open), "no chat" (no owning chat agent).
function plan(asks, want, askedAt, now, isChatAgent) {
  const byId = {}; (asks || []).forEach((a) => { if (a && ID_RX.test(String(a.id))) byId[String(a.id)] = a; });
  const ids = want === "all" ? Object.keys(byId) : (Array.isArray(want) ? want.map(String) : []);
  const groups = [], skipped = [], idx = {}, seen = {};
  ids.forEach((id) => {
    if (seen[id]) return; seen[id] = 1;
    const a = byId[id];
    if (!a) { skipped.push({ id, why: "gone" }); return; }
    if (typeof isChatAgent === "function" && !isChatAgent(String(a.agent))) { skipped.push({ id, why: "no chat" }); return; }
    const last = Number(askedAt && askedAt[id]) || 0;
    if (last && now >= last && now - last < MIN_GAP_MS) { skipped.push({ id, why: "recent" }); return; }
    const key = String(a.agent);
    if (idx[key] == null) { idx[key] = groups.length; groups.push({ agent: key, cards: [] }); }
    groups[idx[key]].cards.push({ id, question: String(a.question) });
  });
  // a very long list for one agent is split so no single chat message is huge
  const out = [];
  groups.forEach((g) => { for (let i = 0; i < g.cards.length; i += MAX_IDS_PER_MSG) out.push({ agent: g.agent, cards: g.cards.slice(i, i + MAX_IDS_PER_MSG) }); });
  return { groups: out, skipped };
}

// card state: "" (never asked), "wait" (grey), "ok" (green tick), "late" (amber)
function stateOf(askedAtMs, confirmedAtMs, now) {
  if (!askedAtMs) return "";
  if (confirmedAtMs && confirmedAtMs >= askedAtMs) return "ok";
  return now - askedAtMs > LATE_MS ? "late" : "wait";
}
function msOf(iso) { const t = Date.parse(String(iso || "")); return isFinite(t) ? t : 0; }

// ---- the asked-at ledger (AD's own file in userData, not in the shared ask files: those are written by the agents) ----
function readLedger(file) {
  try { const d = JSON.parse(fs.readFileSync(file, "utf-8").replace(/^\uFEFF/, "")); return d && typeof d.asked === "object" && d.asked ? d : { asked: {} }; } catch (e) { return { asked: {} }; }
}
function writeLedger(file, led, now, liveIds) {
  const asked = {}; const keep = liveIds ? new Set(liveIds) : null;
  Object.keys(led.asked || {}).forEach((id) => { const t = Number(led.asked[id]) || 0; if (t && now - t < 14 * 86400000 && (!keep || keep.has(id))) asked[id] = t; });   // forget closed cards and week-old stamps
  try { const tmp = file + ".tmp"; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify({ asked }, null, 1)); fs.renameSync(tmp, file); return true; } catch (e) { return false; }
}

// The whole press, with its I/O injected (main.js wires the real ones; the test wires mocks).
// deps = { readAsks()->Promise<ask[]>, file, isChat(agentName)->bool, send(agent, text)->Promise<{ok,error?}>, now()->ms }; req = { ids:[...] } | { all:true }.
// One message per agent; a card is stamped as asked only when ITS message was delivered. A failed send still stamps a never-asked card (spec 5: grey, then amber); the failure is reported to the caller.
async function run(deps, req) {
  const file = deps.file, led = readLedger(file), asks = (await deps.readAsks()).filter((a) => !a.iris_held);
  const want = req && req.all === true ? "all" : (req && Array.isArray(req.ids) ? req.ids.filter((x) => typeof x === "string").slice(0, 200) : []);
  const pl = plan(asks, want, led.asked, deps.now(), deps.isChat);
  const sent = [], failed = []; let stamped = false;
  for (const g of pl.groups) {
    let r; try { r = await deps.send(g.agent, messageFor(g.cards)); } catch (e) { r = { ok: false, error: String(e && e.message || e) }; }
    if (r && r.ok) g.cards.forEach((c) => { led.asked[c.id] = deps.now(); sent.push(c.id); });
    else { failed.push({ agent: g.agent, ids: g.cards.map((c) => c.id), error: String(r && r.error || "not delivered").slice(0, 160) }); g.cards.forEach((c) => { if (!led.asked[c.id]) { led.asked[c.id] = deps.now(); stamped = true; } }); }   // spec 5: agent not running = card stays grey, then amber
  }
  if (sent.length || stamped) writeLedger(file, led, deps.now(), asks.map((a) => String(a.id)));
  return { ok: failed.length === 0 && (sent.length > 0 || pl.skipped.length > 0), sent, skipped: pl.skipped, failed,
    error: failed.length ? failed.map((f) => f.agent + ": " + f.error).join("; ") : (sent.length || pl.skipped.length ? "" : "no open card to refresh") };
}

// isChat matcher (was inline in main.js): ags = [{f: folder name, d: display name}] already normalised. Exact match, or a short name that is the FIRST WORDS of exactly one agent.
// A short name matching several agents (ambiguous prefix) is refused: nothing is sent to a guessed agent.
function norm(x) { return String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); }
function makeIsChat(ags) {
  return (name) => {
    const a = norm(name); if (!a) return false;
    if (ags.some((x) => a === x.f || a === x.d)) return true;
    return ags.filter((x) => (x.f && x.f.indexOf(a + " ") === 0) || (x.d && x.d.indexOf(a + " ") === 0)).length === 1;
  };
}

module.exports = { norm, makeIsChat, run, MIN_GAP_MS, LATE_MS, titleOf, messageFor, plan, stateOf, msOf, readLedger, writeLedger };
