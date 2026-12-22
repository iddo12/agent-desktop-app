"use strict";
// v1.164.0 PHONE ALERTS. Pure logic (no electron): preferences, the text of a push, the rules that decide WHEN one is sent, and
// the detectors that turn Agent Desktop's own state into events. Wiring and IPC: src/phonePushMain.js. Design: docs/phone-push-design.md.
//
// Route: ntfy (https://ntfy.sh or the user's own server). The phone runs the free ntfy app and subscribes to a long random topic;
// Agent Desktop POSTs a short JSON message to it. No account, no key to store: the unguessable topic IS the only secret, so it is
// kept wrapped with the OS store (Electron safeStorage / DPAPI), never as plain text on disk, and never written to any log.
//
// PRIVACY RULE (enforced here, tested): a push carries the agent's name and one of three fixed phrases, nothing else. No question
// text, no command, no file name, no answer. Everything else the user sees only after opening Agent Desktop.
const crypto = require("crypto");
const { TAGS: RISK_TAGS } = require("./riskTag");

const DEFAULT_SERVER = "https://ntfy.sh";
const FINISHED_MIN_WORK_MS = 90 * 1000;       // a turn shorter than this is not worth a buzz on the phone
const APPROVAL_DELAY_MS = 30 * 1000;          // a permission prompt unanswered this long means the owner is not at the PC
const COOLDOWN_MS = { needs: 5 * 60 * 1000, finished: 10 * 60 * 1000, test: 0 };   // per agent and kind
const HOURLY_CAP = 20;                        // all kinds together, a runaway loop can never flood a phone
const NAME_MAX = 40;

const PHRASE = { needs: "needs you", finished: "finished", test: "test notification" };

// ---- text -------------------------------------------------------------------------------------------------------------------
function cleanName(name) {
  if (typeof name !== "string") return "An agent";
  let s = name;
  s = s.replace(/[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim();   // control + bidi
  s = s.replace(/\s+Agent$/i, "");   // "Security Agent" -> "Security" (shorter on a lock screen)
  if (s.length > NAME_MAX) s = s.slice(0, NAME_MAX - 1) + "…";
  return s || "An agent";
}
// kind: needs | finished | test. The ONLY text that ever leaves the PC.
function message(kind, agentName, risk) {
  const k = PHRASE[kind] ? kind : "needs";
  const who = k === "test" ? "Agent Desktop" : cleanName(agentName);
  const tag = k === "needs" && RISK_TAGS.includes(risk) ? " (" + risk + ")" : "";   // one of three fixed words, never request text
  return {
    title: "Agent Desktop",
    message: k === "test" ? "Agent Desktop: test notification. Phone alerts work." : who + " " + PHRASE[k] + tag,
    priority: k === "needs" ? 4 : 3,
    tags: [k === "needs" ? "raised_hand" : k === "finished" ? "white_check_mark" : "bell"],
  };
}

// ---- topic and server ---------------------------------------------------------------------------------------------------------
function newTopic() { return "adp-" + crypto.randomBytes(16).toString("base64url"); }   // 128 bits, 26 chars after the prefix: valid ntfy topic
function validTopic(t) { return typeof t === "string" && /^[A-Za-z0-9_-]{16,64}$/.test(t); }
// https only; plain http solely for a loopback address (a test server, or a self-hosted one reached through a tunnel on this PC).
function cleanServer(s) {
  let u;
  try { u = new URL(String(s || DEFAULT_SERVER).trim()); } catch (e) { return null; }
  const loop = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (!(u.protocol === "https:" || (u.protocol === "http:" && loop))) return null;
  if (u.username || u.password || u.search || u.hash) return null;   // no credentials in the URL, no query strings
  return u.origin + (u.pathname.replace(/\/+$/, ""));
}

// ---- preferences (per user: lives in this user's userData) -----------------------------------------------------------------
// file: { enabled:false, server, onNeeds:true, onFinished:true, topicEnc:"<base64 of safeStorage blob>" }
// safe: { available(): bool, wrap(str): base64, unwrap(base64): str }  (injected; Electron safeStorage in the app)
function createPrefs(file, fsApi, safe) {
  const fs = fsApi;
  let st = null;
  const clean = (v) => {
    v = v && typeof v === "object" ? v : {};
    return {
      enabled: v.enabled === true,                       // DEFAULT OFF
      server: cleanServer(v.server) || DEFAULT_SERVER,
      onNeeds: v.onNeeds !== false,
      onFinished: v.onFinished !== false,
      topicEnc: typeof v.topicEnc === "string" ? v.topicEnc : "",
    };
  };
  function load() {
    if (st) return st;
    let v = null;
    try { v = JSON.parse(fs.readFileSync(file, "utf-8").replace(/^﻿/, "")); } catch (e) { v = null; }
    st = clean(v);
    return st;
  }
  function save() {
    try {
      fs.mkdirSync(require("path").dirname(file), { recursive: true });
      fs.writeFileSync(file + ".tmp", JSON.stringify(st, null, 2), "utf-8");
      fs.renameSync(file + ".tmp", file);
      return null;
    } catch (e) { return "could not save: " + e.message; }
  }
  let tcache = { enc: "", val: "" };
  function topic() {
    const s = load();
    if (!s.topicEnc || !safe || !safe.available()) return "";
    if (tcache.enc === s.topicEnc) return tcache.val;
    let v = "";
    try { const t = safe.unwrap(s.topicEnc); v = validTopic(t) ? t : ""; } catch (e) { v = ""; }
    tcache = { enc: s.topicEnc, val: v };
    return v;
  }
  function ensureTopic() {
    const s = load();
    if (topic()) return null;
    if (!safe || !safe.available()) return "This computer's secure store is not available, so the topic cannot be kept safely. Phone alerts stay off.";
    try { s.topicEnc = safe.wrap(newTopic()); } catch (e) { return "could not protect the topic: " + e.message; }
    return save();
  }
  return {
    // public view: never the topic
    // enabled is true only while the topic can really be read (other Windows user / no secure store = shows OFF, never a silent dead switch)
    get() { const s = load(); return { enabled: s.enabled && !!topic(), server: s.server, onNeeds: s.onNeeds, onFinished: s.onFinished, hasTopic: !!topic(), secureStore: !!(safe && safe.available()) }; },
    topic,
    set(patch) {
      const s = load();
      if (!patch || typeof patch !== "object") return { ok: false, error: "nothing to set" };
      if ("server" in patch) { const sv = cleanServer(patch.server); if (!sv) return { ok: false, error: "The server must be an https:// address (no login, no query)." }; s.server = sv; }
      if ("onNeeds" in patch) s.onNeeds = patch.onNeeds === true;
      if ("onFinished" in patch) s.onFinished = patch.onFinished === true;
      if ("enabled" in patch) {
        if (patch.enabled === true) { const err = ensureTopic(); if (err) return { ok: false, error: err }; s.enabled = true; }
        else s.enabled = false;
      }
      const err = save();
      return err ? { ok: false, error: err } : { ok: true, prefs: this.get() };
    },
    rotate() {   // a new topic: the old phone subscription stops receiving (use after a lost phone or a shared screenshot)
      const s = load();
      if (!safe || !safe.available()) return { ok: false, error: "The secure store is not available." };
      try { s.topicEnc = safe.wrap(newTopic()); } catch (e) { return { ok: false, error: e.message }; }
      const err = save();
      return err ? { ok: false, error: err } : { ok: true, prefs: this.get() };
    },
  };
}

// ---- the sender: decides IF a push goes out, never throws ---------------------------------------------------------------------
// deps: prefs (createPrefs), post(url, jsonBody) -> Promise<{ok,status}>, now(), log(line)  (log lines never hold topic or text)
function createNotifier(deps) {
  const last = new Map();      // "kind|agent" -> time
  const sent = [];             // times of the sends in the last hour
  async function notify(kind, agentName, opts) {
    const o = opts || {};
    const p = deps.prefs.get();
    const now = deps.now();
    if (kind !== "test") {
      if (!p.enabled) return { sent: false, why: "off" };
      if (kind === "needs" && !p.onNeeds) return { sent: false, why: "needs-off" };
      if (kind === "finished" && !p.onFinished) return { sent: false, why: "finished-off" };
    }
    const topic = deps.prefs.topic();
    if (!topic) return { sent: false, why: "no-topic" };
    const key = kind + "|" + cleanName(agentName).toLowerCase();
    if (kind !== "test") {
      if (now - (last.get(key) || 0) < (COOLDOWN_MS[kind] || 0)) return { sent: false, why: "cooldown" };
      while (sent.length && now - sent[0] > 3600 * 1000) sent.shift();
      if (sent.length >= HOURLY_CAP) { deps.log("phone-push: hourly cap reached, push skipped"); return { sent: false, why: "cap" }; }
    }
    const body = Object.assign({ topic }, message(kind, agentName, o.risk));
    // reserve the slot BEFORE the await: several notify() calls started in the same tick must all see the cooldown and the cap
    if (kind !== "test") { last.set(key, now); sent.push(now); }
    let r = await send(p.server, body, o);
    if (!(r && r.ok) && kind !== "test" && deps.retryMs !== 0) { await sleep(deps.retryMs == null ? 15000 : deps.retryMs); r = await send(p.server, body, o); }   // one retry: a short outage must not drop the alert
    if (!(r && r.ok) && kind !== "test") { last.delete(key); const k = sent.lastIndexOf(now); if (k >= 0) sent.splice(k, 1); }   // a failed push does not use up the cooldown or the cap
    deps.log("phone-push: " + kind + " " + (r && r.ok ? "sent" : "FAILED " + (r && (r.status || r.error) || "")) + " (" + cleanName(agentName) + ")");
    return { sent: !!(r && r.ok), why: r && r.ok ? "ok" : "send-failed", status: r && r.status, error: r && r.error };
  }
  async function send(server, body, o) { try { return await deps.post(server, body, o); } catch (e) { return { ok: false, status: 0, error: String(e && e.message || e).slice(0, 120) }; } }
  const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
  return { notify };
}

// ---- detectors: Agent Desktop state -> events ---------------------------------------------------------------------------------
// New open asks. `seen` is a Set of ask ids; the first call (seen.size 0 and !primed) only records, so a restart never replays old asks.
function newAsks(seen, asks, primedRef) {
  const out = [];
  for (const a of asks || []) {
    if (!a || !a.id || seen.has(a.id)) continue;
    seen.add(a.id);
    if (primedRef.primed) out.push({ id: a.id, agent: a.agent });
  }
  primedRef.primed = true;
  return out;
}
// Permission prompts still unanswered after APPROVAL_DELAY_MS. pending: Map agentPath -> {needs, since}; fired: Map agentPath -> since.
function approvalsDue(pending, fired, now) {
  const out = [];
  for (const k of Array.from(fired.keys())) if (!pending.has(k)) fired.delete(k);
  for (const [agentPath, p] of pending) {
    if (!p || typeof p.since !== "number") continue;
    if (now - p.since < APPROVAL_DELAY_MS) continue;
    if (fired.get(agentPath) === p.since) continue;   // once per request
    fired.set(agentPath, p.since);
    out.push(p.needs ? { agentPath, needs: String(p.needs) } : { agentPath });
  }
  return out;
}
// Working -> not working, after at least FINISHED_MIN_WORK_MS of work. working: Map agentPath -> bool. track: Map agentPath -> {since}.
// An agent that is waiting on a permission prompt (blocked) is not "finished". The first scan after start only records.
function finishedDue(working, blocked, track, now, primedRef) {
  const out = [];
  for (const [agentPath, w] of working) {
    const t = track.get(agentPath);
    if (w) { if (!t) track.set(agentPath, { since: now, idle: 0 }); else t.idle = 0; continue; }
    if (t) {
      t.idle = (t.idle || 0) + 1;
      if (t.idle < 2) continue;   // a one-scan flicker to "idle" mid-turn is not a finish
      track.delete(agentPath);
      if (primedRef.primed && !(blocked && blocked.has(agentPath)) && now - t.since >= FINISHED_MIN_WORK_MS) out.push({ agentPath });
    }
  }
  for (const k of Array.from(track.keys())) if (!working.has(k)) track.delete(k);
  primedRef.primed = true;
  return out;
}

module.exports = { DEFAULT_SERVER, FINISHED_MIN_WORK_MS, APPROVAL_DELAY_MS, COOLDOWN_MS, HOURLY_CAP, message, cleanName, newTopic, validTopic, cleanServer, createPrefs, createNotifier, newAsks, approvalsDue, finishedDue };
