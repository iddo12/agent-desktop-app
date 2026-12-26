// Roster v2 data (v1.216.1): per-agent open tasks (BLOCKED badge) and per-agent "waiting on you" cards, for the Roster tab.
// Tasks come from `tasks.py --list --json --fleet` (the fleet's one task tool), read through an ASYNC execFile with a short cache and one in-flight call
// (AD freeze rule: nothing sync on the UI thread). Cards come from main's dockAskRows() (async file reads). This file ANSWERS nothing: a card is answered
// by the existing sealed path (window.api.dockAskAnswer -> main "dock-ask-answer" -> answer-once.js -> sealedAnswers.js), never by a Roster channel.
"use strict";
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MAX_TASKS_PER_AGENT = 8, MAX_TITLE = 160, MAX_CARDS_PER_AGENT = 5, TTL_MS = 20000, MAX_OUT = 32 * 1024 * 1024;   // --all carries closed tasks too
const MAX_LIST = 300, DAY_MS = 86400000;

// v1.217.0 "ready" = what the dispatcher may hand out. KEEP IN STEP: shared_tools\fleet_scheduler\dispatcher.py eligible() and PARKED, tasks.py claim_expiry().
const PARKED = /\bparked\b|\bwait(?:s|ing)?\s+(?:on|for)\s+(?:iddo|card|his\b|her\b|their\b)|\bneeds\s+iddo\b/i;
function claimHeld(t, now) {
  if (!t.claimBy || !t.claimAt) return false;
  const start = Date.parse(String(t.claimAt).slice(0, 19));
  const ttl = Math.min(Number(t.claimTtlMin) || 30, 240);
  return Number.isFinite(start) && now < start + ttl * 60000;
}
function eligible(t, now) {
  const d = new Date(now), today = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  const tags = (Array.isArray(t.tags) ? t.tags : []).map((x) => String(x).toLowerCase());
  return t.status === "open" && !t.needsIddo && !t.handTo && String(t.snoozeUntil || "").slice(0, 10) <= today && !tags.includes("parked") && !tags.includes("approval")
    && !PARKED.test(String(t.title || "") + " " + String(t.progress || "")) && !tags.some((x) => x.indexOf("notbefore:") === 0 && x.slice(10) > today) && !claimHeld(t, now);
}
const byRank = (a, b) => (Number(a.priority) || 2) - (Number(b.priority) || 2) || (a.order == null ? 1 : 0) - (b.order == null ? 1 : 0) || (Number(a.order) || 0) - (Number(b.order) || 0) || String(a.created || "").localeCompare(String(b.created || ""));
const slim = (t) => ({ id: String(t.id || ""), title: String(t.title || "").slice(0, MAX_TITLE), p: Number(t.priority) || 0 });

// json = the fleet list (array of { agent, items: [...] }) or one agent's bare item array. Returns Map(norm(agent) -> { agent, open, blocked, items }).
function parseFleet(json, nowMs) {
  const out = new Map(), now = nowMs || Date.now();
  if (!Array.isArray(json)) return out;
  for (const g of json) {
    if (!g || typeof g.agent !== "string" || !Array.isArray(g.items)) continue;
    const live = g.items.filter((t) => t && typeof t === "object" && t.status !== "done" && !t.closedAt);
    const blocked = live.filter((t) => t.status === "blocked");
    const ordered = blocked.concat(live.filter((t) => t.status !== "blocked").sort((a, b) => (Number(a.priority) || 9) - (Number(b.priority) || 9) || (Number(a.order) || 0) - (Number(b.order) || 0)));
    // v1.217.0 the B2 tab: ready / need you / blocked / finished in the last 7 days (and the 7 days before, a number only)
    const ready = live.filter((t) => eligible(t, now)).sort(byRank), you = live.filter((t) => t.needsIddo === true).sort(byRank);
    const closed = g.items.filter((t) => t && t.status === "done" && t.closedAt).map((t) => ({ t, at: Date.parse(t.closedAt) })).filter((x) => Number.isFinite(x.at));
    const week = closed.filter((x) => now - x.at < 7 * DAY_MS).sort((a, b) => b.at - a.at);
    // what it is on right now: the task whose progress line moved last, within a day
    const on = live.filter((t) => t.status === "open" && t.startedAt && now - Date.parse(t.progressAt || t.startedAt) < DAY_MS).sort((a, b) => String(b.progressAt || b.startedAt).localeCompare(String(a.progressAt || a.startedAt)))[0];
    out.set(norm(g.agent), {
      agent: g.agent, open: live.length, blocked: blocked.length,
      ready: ready.length, you: you.length, done: week.length, donePrev: closed.filter((x) => now - x.at >= 7 * DAY_MS && now - x.at < 14 * DAY_MS).length,
      topPriority: ready.length ? Number(ready[0].priority) || 2 : 9, working: on ? String(on.title || "").slice(0, MAX_TITLE) : "",
      readyItems: ready.slice(0, MAX_LIST).map(slim), youItems: you.slice(0, MAX_LIST).map(slim),
      blockedItems: blocked.slice().sort(byRank).slice(0, MAX_LIST).map(slim), doneItems: week.slice(0, MAX_LIST).map((x) => slim(x.t)),
      items: ordered.slice(0, MAX_TASKS_PER_AGENT).map((t) => ({ id: String(t.id || ""), title: String(t.title || "").slice(0, MAX_TITLE), status: t.status === "blocked" ? "blocked" : "open", priority: Number(t.priority) || 0, needsIddo: t.needsIddo === true })),
    });
  }
  return out;
}

// run(args) -> Promise<string stdout>. Returns { load() -> Promise<Map|null> }: cached TTL_MS, a call already running is shared, a failure keeps the last good copy.
function createLoader(run, opts) {
  const o = opts || {}, ttl = o.ttl == null ? TTL_MS : o.ttl, clock = o.now || Date.now;
  let cache = null, at = 0, inflight = null;
  function load() {
    if (cache && clock() - at < ttl) return Promise.resolve(cache);
    if (inflight) return inflight;
    inflight = new Promise((res) => res(run(["--list", "--json", "--fleet", "--all"]))).then((txt) => {
      const s = String(txt || "");
      if (s.length > MAX_OUT) throw new Error("too big");
      cache = parseFleet(JSON.parse(s.replace(/^﻿/, ""))); at = clock(); return cache;
    }).catch(() => cache).then((r) => { inflight = null; return r; });
    return inflight;
  }
  return { load, forget() { cache = null; at = 0; } };
}

// a card belongs to an agent row when its asker is that folder/display name, or the first words of exactly that agent's name (same idea as thyraRefresh.makeIsChat)
function cardsByAgent(rows, agents) {
  const keys = agents.map((a) => [norm(a.folder), norm(a.display)].filter(Boolean));
  const out = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.id) continue;
    const a = norm(r.agent); if (!a) continue;
    let hit = keys.findIndex((k) => k.includes(a));
    if (hit < 0) { const pre = keys.map((k, i) => (k.some((x) => x.indexOf(a + " ") === 0) ? i : -1)).filter((i) => i >= 0); if (pre.length === 1) hit = pre[0]; }
    if (hit < 0) continue;
    const f = agents[hit].folder;
    if (!out.has(f)) out.set(f, []);
    out.get(f).push(r);
  }
  return out;
}

// the row as the Roster draws it: only what the sealed answer needs to re-check (same fields dockAsks.buildRows gives; main re-reads the ask file and refuses on any difference)
function cardView(r) {
  return { id: String(r.id), agent: String(r.agent || ""), seq: r.seq || 0, question: r.question, context: r.context || "", quick: Array.isArray(r.quick) ? r.quick : [], merav: !!r.merav, created: r.created || "",
    attachments: Array.isArray(r.attachments) ? r.attachments : [], alsoTo: Array.isArray(r.alsoTo) ? r.alsoTo : [], recommend: r.recommend || "", ageMs: r.ageMs || 0, older: !!r.older, chat: r.chat !== false,
    command: typeof r.command === "string" ? r.command : "", commandBad: !!r.commandBad, shell: r.shell === "admin" ? "admin" : "ps", maybeAnswered: !!r.maybeAnswered };
}

module.exports = { eligible, parseFleet, createLoader, cardsByAgent, cardView, norm, MAX_CARDS_PER_AGENT };
