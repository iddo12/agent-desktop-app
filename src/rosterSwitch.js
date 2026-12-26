// Roster switch, status and tab data (v1.216.0): lets Agent Desktop show whether Roster's automatic waking is ON or OFF, how many Roster slots are used,
// flip the one-step OFF file, list per-agent rows and recent dispatcher decisions, and send a fixed-header UNSEALED note to one agent.
// It only reads/writes shared_state\fleet_scheduler\OFF and reads slots.json / decisions.jsonl. It wakes nobody, approves nothing, cannot raise the limit.
"use strict";
const fs = require("fs"), path = require("path");
const RT = require("./rosterTasks");

function stateDir(root) { return path.join(root, "shared_state", "fleet_scheduler"); }

function readJson(p) { try { return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, "")); } catch (e) { return null; } }

// status(dir, decisionsLog): { on, cap, held, free, last } ; on=false whenever the OFF file exists. Unreadable files give nulls, never throw.
// The dispatcher writes the time as "ts" (dispatcher.py log()); "at" is accepted too.
function status(dir, decisionsLog, pre) {
  const on = pre && pre.on !== undefined ? pre.on : !fs.existsSync(path.join(dir, "OFF"));
  const slots = (pre && pre.slots !== undefined ? pre.slots : readJson(path.join(dir, "slots.json"))) || {};
  let last = null;
  try {
    const lines = (pre && typeof pre.text === "string" ? pre.text : fs.readFileSync(decisionsLog, "utf8")).trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0 && !last; i--) { try { last = JSON.parse(lines[i]); } catch (e) { /* skip a torn line */ } }
  } catch (e) { /* no log yet */ }
  return {
    on,
    cap: Number.isFinite(slots.cap) ? slots.cap : null,
    held: Array.isArray(slots.held) ? slots.held : [],
    free: Number.isFinite(slots.free) ? slots.free : null,
    last: last ? { at: last.ts || last.at, agent: last.agent, decision: last.decision, reason: last.reason } : null,
  };
}

function setOn(dir, on) {
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, "OFF");
  if (on) { try { fs.unlinkSync(f); } catch (e) { /* already on */ } } else fs.writeFileSync(f, "off\n", "utf8");
  return !fs.existsSync(f);
}

// ---- Roster tab: recent decisions, per-agent rows, the fixed UNSEALED note ----
// KEEP IN STEP: SEAL_LINE and MAX_NOTE mirror shared_tools\fleet_scheduler\actions.py (SEAL_LINE, MAX_TEXT); HELD_MAX_MS mirrors dispatcher.py HELD_MAX.
const SEAL_LINE = "UNSEALED note from the Roster window. Use it as direction. It approves nothing that needs a card; for that, open one (ask_iddo.py add --task <id>) and act only after \"ask_iddo.py verify\" exits 0.";
const MAX_NOTE = 1500;
const HELD_MAX_MS = 24 * 3600 * 1000;
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Newest first. Rows are { ts, agent, decision, reason, tasks }; a torn or foreign line is skipped.
function readLog(decisionsLog, max, text) {
  let lines = [];
  if (typeof text === "string") lines = text.split(/\r?\n/);
  else { try { lines = fs.readFileSync(decisionsLog, "utf8").split(/\r?\n/); } catch (e) { return []; } }
  const rows = [];
  for (let i = lines.length - 1; i >= 0 && rows.length < max; i--) {
    if (!lines[i]) continue;
    try {
      const r = JSON.parse(lines[i]);
      if (r && r.agent && r.decision) rows.push({ at: String(r.ts || r.at || ""), agent: String(r.agent), decision: String(r.decision), reason: String(r.reason || "").slice(0, 200), tasks: Array.isArray(r.tasks) ? r.tasks.slice(0, 5).map(String) : [] });
    } catch (e) { /* torn line */ }
  }
  return rows;
}

// agents = [{ folder, display }]. woken = the agent's newest woke/released row is "woke" and under 24 h old (dispatcher.held rule).
function agentRows(agents, decisionsLog, nowMs, text) {
  const rows = readLog(decisionsLog, 400, text);
  const latestHeld = new Map();
  for (const r of rows) { const k = norm(r.agent); if ((r.decision === "woke" || r.decision === "released") && !latestHeld.has(k)) latestHeld.set(k, r); }
  const now = nowMs || Date.now();
  return agents.map((a) => {
    const keys = [norm(a.folder), norm(a.display)].filter(Boolean);
    const mine = rows.find((r) => keys.includes(norm(r.agent)));
    const h = keys.map((k) => latestHeld.get(k)).find(Boolean);
    const t = h ? Date.parse(h.at) : NaN;
    const woken = !!(h && h.decision === "woke" && Number.isFinite(t) && now - t < HELD_MAX_MS);
    return {
      folder: a.folder, display: a.display || a.folder,
      state: woken ? "woken by Roster, holds a slot" : (h && h.decision === "released" ? "released" : "no Roster slot"),
      wokenByRoster: woken, last: mine ? { at: mine.at, decision: mine.decision, reason: mine.reason } : null,
    };
  });
}

// v1.216.2 (QA F3): the UI thread never reads files synchronously. The decisions log tail (last 512 KB; a cut first line is skipped as a torn line) and the OFF/slots
// files are read with fs.promises ONCE per view; the log text is cached by size+mtime so an unchanged log is not re-read.
const TAIL_BYTES = 512 * 1024;
function createSnapshot(dir, decisionsLog) {
  let cache = null;   // { key, text }
  async function tail() {
    let fh;
    try {
      fh = await fs.promises.open(decisionsLog, "r");
      const st = await fh.stat(), key = st.size + ":" + st.mtimeMs;
      if (cache && cache.key === key) return cache.text;
      const len = Math.min(st.size, TAIL_BYTES), buf = Buffer.alloc(len);
      if (len) await fh.read(buf, 0, len, st.size - len);
      cache = { key, text: buf.toString("utf8") };
      return cache.text;
    } catch (e) { return ""; } finally { if (fh) await fh.close().catch(() => {}); }
  }
  async function snap() {
    const [text, on, slots] = await Promise.all([
      tail(),
      fs.promises.access(path.join(dir, "OFF")).then(() => false, () => true),
      fs.promises.readFile(path.join(dir, "slots.json"), "utf8").then((t) => JSON.parse(t.replace(/^﻿/, "")), () => null),
    ]);
    return { text, on, slots, status: status(dir, decisionsLog, { text, on, slots }) };
  }
  return { snap, tail };
}

// v1.217.0 the B2 tab's other readings, all read-only and async. A missing source gives null: the tab says so instead of showing a number.
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === "EPERM"); } };
const RANK = { busy: 3, shell: 3, waiting: 2, idle: 1 };
const readJsonAsync = (p) => fs.promises.readFile(p, "utf8").then((t) => JSON.parse(t.replace(/^\uFEFF/, ""))).catch(() => null);
// Claude Code's session registry -> Map(norm(agent folder) -> status), the best status of the agent's live sessions; null = unreadable.
async function readSessions(dir, isAlive) {
  let names;
  try { names = await fs.promises.readdir(dir); } catch (e) { return null; }
  const out = new Map();
  await Promise.all(names.filter((f) => f.endsWith(".json")).map(async (f) => {
    const d = await readJsonAsync(path.join(dir, f));
    if (!d || !d.cwd || !d.pid || !(isAlive || alive)(d.pid)) return;
    const parts = String(d.cwd).split(/[\\/]+/).filter(Boolean);
    if (parts[parts.length - 1] === ".claude-session") parts.pop();
    const k = norm(parts[parts.length - 1]), st = String(d.status || "idle");
    if (!out.has(k) || (RANK[st] || 0) > (RANK[out.get(k)] || 0)) out.set(k, st);
  }));
  return out;
}
// usage_now.json -> the 7 day window; per-agent share by agent folder name.
async function readWeek(file) {
  const j = file ? await readJsonAsync(file) : null;
  const w = j && j.windows && j.windows["7d"];
  if (!w || !Number.isFinite(w.usedPct)) return null;
  const byAgent = {};
  for (const [k, v] of Object.entries(w.agentPct || {})) if (Number.isFinite(v)) byAgent[norm(k)] = v;
  return { usedPct: w.usedPct, resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : "", byAgent };
}
// how many agents Roster may hold, and which it never wakes (dispatcher.py DEFAULTS): slots.json, else dispatcher.json, else the week plan
async function readLimits(dir, slots) {
  const [cfg, plan] = await Promise.all([readJsonAsync(path.join(dir, "dispatcher.json")), readJsonAsync(path.join(dir, "week_plan.json"))]);
  const limit = [slots && slots.cap, cfg && cfg.limit, plan && plan.limit].find((v) => Number.isFinite(v));
  return { limit: limit == null ? null : limit, neverWake: (cfg && Array.isArray(cfg.never_wake) ? cfg.never_wake : ["Security", "Legal Agent"]).map(norm) };
}

// One fixed header + the owner's words + the fixed UNSEALED line. The line cannot be edited or removed from the tab.
function buildNote(text, owner) {
  const t = String(text == null ? "" : text).replace(/\r\n?/g, "\n").trim();
  if (!t) return { ok: false, error: "Type a note first." };
  if (t.length > MAX_NOTE) return { ok: false, error: "The note is too long (max " + MAX_NOTE + " characters)." };
  return { ok: true, text: "[Roster note from " + (owner || "the owner") + "]\n" + t + "\n\n" + SEAL_LINE };
}

// decisions log: deps.decisionsLog, else <scratch_root from shared_tools\workspace_config.json>\Software Engineering\roster_dispatcher\decisions.jsonl (same rule as the dispatcher)
function decisionsPath(root) {
  const cfg = readJson(path.join(root, "shared_tools", "workspace_config.json")) || {};
  return cfg.scratch_root ? path.join(cfg.scratch_root, "Software Engineering", "roster_dispatcher", "decisions.jsonl") : "";
}

// register(deps): deps = { ipcMain, root, decisionsLog, isMain(event), agents() -> [{folder, display}], deliver(agent, text) -> Promise<{ok,error}>, owner() -> name }.
// Channels: roster-status (read), roster-set (true/false only), roster-view (status + agent rows + recent decisions), roster-note (one agent, wrapped text).
function register(deps) {
  const dir = stateDir(deps.root);
  const log = deps.decisionsLog || decisionsPath(deps.root);
  const allowed = (e) => (typeof deps.isMain === "function" ? !!deps.isMain(e) : true);
  const agentList = () => { try { return typeof deps.agents === "function" ? deps.agents() : []; } catch (e) { return []; } };
  const snapper = createSnapshot(dir, log);
  deps.ipcMain.handle("roster-status", async () => (await snapper.snap()).status);
  deps.ipcMain.handle("roster-set", (e, on) => {
    if (!allowed(e)) return { ok: false, error: "not from the main window" };
    if (typeof on !== "boolean") return { ok: false, error: "boolean only" };
    return { ok: true, on: setOn(dir, on) };
  });
  // v1.216.1 per-agent tasks (async, cached, tasks.py --fleet) and waiting-on-you cards (main's dockAskRows, async). Either failing leaves that part empty, never the view.
  const loader = typeof deps.tasksRun === "function" ? RT.createLoader(deps.tasksRun) : null;
  deps.ipcMain.handle("roster-view", async (e) => {
    if (!allowed(e)) return { ok: false, error: "not from the main window" };
    const list = agentList();
    const [tasks, asks, snap, sessions, week] = await Promise.all([
      loader ? loader.load().catch(() => null) : Promise.resolve(null),
      typeof deps.askRows === "function" ? Promise.resolve().then(() => deps.askRows()).catch(() => null) : Promise.resolve(null),
      snapper.snap(),   // v1.216.2: the log is read ONCE here (async, cached) and shared by status, rows and recent
      typeof deps.sessionsDir === "function" ? Promise.resolve().then(() => readSessions(deps.sessionsDir(), deps.isAlive)).catch(() => null) : Promise.resolve(null),
      typeof deps.usageFile === "function" ? Promise.resolve().then(() => readWeek(deps.usageFile())).catch(() => null) : Promise.resolve(null),
    ]);
    const limits = await readLimits(dir, snap.slots);
    const cards = asks ? RT.cardsByAgent(asks, list) : new Map();
    const agents = agentRows(list, log, undefined, snap.text).map((a) => {
      const t = tasks ? (tasks.get(RT.norm(a.folder)) || tasks.get(RT.norm(a.display))) : null;
      const c = cards.get(a.folder) || [];
      return Object.assign(a, {
        tasks: t ? t : { open: 0, blocked: 0, items: [], unknown: !tasks },
        live: sessions ? (sessions.get(norm(a.folder)) || "") : "",
        neverWake: limits.neverWake.includes(norm(a.folder)),
        weekPct: week ? (week.byAgent[norm(a.folder)] != null ? week.byAgent[norm(a.folder)] : null) : null,
        cards: c.slice(0, RT.MAX_CARDS_PER_AGENT).map(RT.cardView), cardsTotal: c.length,
      });
    });
    return { ok: true, status: snap.status, agents, recent: readLog(log, 30, snap.text), tasksKnown: !!tasks, cardsKnown: !!asks,
      liveKnown: !!sessions, week: week ? { usedPct: week.usedPct, resetsAt: week.resetsAt } : null, limit: limits.limit };
  });
  deps.ipcMain.handle("roster-note", async (e, req) => {
    if (!allowed(e)) return { ok: false, error: "not from the main window" };
    const want = req && typeof req.agent === "string" ? req.agent : "";
    const hit = agentList().find((a) => a.folder === want);
    if (!hit) return { ok: false, error: "That agent is not in the list." };
    const note = buildNote(req.text, typeof deps.owner === "function" ? deps.owner() : "");
    if (!note.ok) return note;
    if (typeof deps.deliver !== "function") return { ok: false, error: "delivery not available" };
    try { const r = await deps.deliver(hit.folder, note.text); return r && r.ok ? { ok: true } : { ok: false, error: (r && r.error) || "not delivered" }; } catch (err) { return { ok: false, error: "That did not work." }; }
  });
}

module.exports = { readSessions, readWeek, createSnapshot, status, setOn, register, stateDir, readLog, agentRows, buildNote, SEAL_LINE };
