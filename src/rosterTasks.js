// Roster v2 data (v1.216.1): per-agent open tasks (BLOCKED badge) and per-agent "waiting on you" cards, for the Roster tab.
// Tasks come from `tasks.py --list --json --fleet` (the fleet's one task tool), read through an ASYNC execFile with a short cache and one in-flight call
// (AD freeze rule: nothing sync on the UI thread). Cards come from main's dockAskRows() (async file reads). This file ANSWERS nothing: a card is answered
// by the existing sealed path (window.api.dockAskAnswer -> main "dock-ask-answer" -> answer-once.js -> sealedAnswers.js), never by a Roster channel.
"use strict";
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const MAX_TASKS_PER_AGENT = 8, MAX_TITLE = 160, MAX_CARDS_PER_AGENT = 5, TTL_MS = 20000, MAX_OUT = 8 * 1024 * 1024;

// json = the fleet list (array of { agent, items: [...] }) or one agent's bare item array. Returns Map(norm(agent) -> { agent, open, blocked, items }).
function parseFleet(json) {
  const out = new Map();
  if (!Array.isArray(json)) return out;
  for (const g of json) {
    if (!g || typeof g.agent !== "string" || !Array.isArray(g.items)) continue;
    const live = g.items.filter((t) => t && typeof t === "object" && t.status !== "done" && !t.closedAt);
    const blocked = live.filter((t) => t.status === "blocked");
    const ordered = blocked.concat(live.filter((t) => t.status !== "blocked").sort((a, b) => (Number(a.priority) || 9) - (Number(b.priority) || 9) || (Number(a.order) || 0) - (Number(b.order) || 0)));
    out.set(norm(g.agent), {
      agent: g.agent, open: live.length, blocked: blocked.length,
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
    inflight = new Promise((res) => res(run(["--list", "--json", "--fleet"]))).then((txt) => {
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

module.exports = { parseFleet, createLoader, cardsByAgent, cardView, norm, MAX_CARDS_PER_AGENT };
