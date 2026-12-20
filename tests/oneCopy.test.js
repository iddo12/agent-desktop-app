"use strict";
// v1.190.0 one copy per agent. Mock data only: never reads the live ~/.claude/sessions.
const assert = require("assert");
const fs = require("fs"), path = require("path"), os = require("os");
const ch = require("../src/agentChannel");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "onecopy-"));
const sessionsDir = path.join(tmp, "sessions"), ownerDir = path.join(tmp, "owner"), agent = path.join(tmp, "ws", "Alpha");
for (const d of [sessionsDir, ownerDir, path.join(agent, ".claude-session")]) fs.mkdirSync(d, { recursive: true });
const NOW = Date.now(), MIN = 60000;
const alive = (pid) => pid !== 999;
const projectsDir = path.join(tmp, "projects");
const opts = (extra) => Object.assign({ sessionsDir, ownerDir, projectsDir, now: NOW, alive, startOf: () => null }, extra);
function reset(entries, owner) {
  for (const d of [sessionsDir, ownerDir]) for (const f of fs.readdirSync(d)) fs.unlinkSync(path.join(d, f));
  entries.forEach((e, i) => fs.writeFileSync(path.join(sessionsDir, i + ".json"), JSON.stringify(Object.assign({ pid: 100 + i, sessionId: "s" + i, cwd: agent, entrypoint: "claude-desktop" }, e))));
  if (owner) fs.writeFileSync(path.join(ownerDir, "Alpha.json"), JSON.stringify(owner));
}
const owner = (ageMin, extra) => Object.assign({ sessionId: "s0", pid: 100, beat: (NOW - ageMin * MIN) / 1000 }, extra);
const find = (extra) => ch.liveForeignOwner(agent, opts(extra));
let n = 0, fails = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

t("a busy / shell / waiting desktop chat counts, also from .claude-session", () => {
  for (const status of ["busy", "shell", "waiting"]) {
    reset([{ status, statusUpdatedAt: NOW - MIN, cwd: path.join(agent, ".claude-session") }]);
    assert.strictEqual(find().why, "busy");
  }
});
t("an idle chat counts only as the named owner active under 30 minutes", () => {
  reset([{ status: "idle" }]); assert.strictEqual(find(), null);
  reset([{ status: "idle" }], owner(29)); assert.strictEqual(find().why, "recent-owner");
  reset([{ status: "idle" }], owner(31)); assert.strictEqual(find(), null);
  reset([{}], owner(5)); assert.ok(find());
  reset([{ status: "idle" }], owner(5, { sessionId: "other", pid: 5 })); assert.strictEqual(find(), null);
});
t("a dead pid never counts", () => {
  reset([{ pid: 999, status: "busy" }], owner(1, { pid: 999 })); assert.strictEqual(find(), null);
});
t("sdk sessions, background copies, Agent Desktop's own pids and other folders never count", () => {
  reset([{ status: "busy", entrypoint: "sdk-cli" }]); assert.strictEqual(find(), null);
  reset([{ status: "busy", statusUpdatedAt: NOW, kind: "bg" }]); assert.strictEqual(find(), null);
  reset([{ status: "busy", statusUpdatedAt: NOW, entrypoint: "cli" }]);
  assert.strictEqual(find({ adCopies: [{ kind: "background", sessionId: "s0" }] }), null);
  assert.strictEqual(find({ adCopies: [{ kind: "background", pid: 100 }] }), null);
  assert.strictEqual(find({ adPids: [100] }), null);
  assert.ok(find());
  reset([{ status: "busy", cwd: path.join(tmp, "ws", "Beta") }]); assert.strictEqual(find(), null);
});
t("missing folders and broken files are harmless", () => {
  assert.strictEqual(ch.liveForeignOwner(agent, { sessionsDir: path.join(tmp, "none"), ownerDir }), null);
  reset([]); fs.writeFileSync(path.join(sessionsDir, "x.json"), "{half"); assert.strictEqual(find(), null);
});
t("a non-owner copy is stopped only when surely idle", () => {
  const base = () => ({ copy: { id: "c", sessionId: "bg1" }, entry: { sessionId: "bg1", pid: 7, status: "idle" }, ownerRecord: { sessionId: "s0", pid: 100 },
    row: { busy: false, unfinished: false, idleMs: 11 * MIN }, subagents: { count: 0, recent: 0 }, lastHumanInputMs: 0, now: NOW });
  assert.strictEqual(ch.mayStopNonOwner(base()).stop, true);
  const keep = [{ ownerRecord: { sessionId: "bg1" } }, { entry: undefined }, { entry: { status: "shell" } }, { entry: {} }, { row: { busy: false, unfinished: false, idleMs: 9 * MIN } },
    { row: { busy: false, unfinished: true, idleMs: 60 * MIN } }, { subagents: { count: 1, recent: 0 } }, { subagents: { count: 0, recent: 1 } }, { subagents: null }, { lastHumanInputMs: NOW - MIN }];
  for (const k of keep) assert.strictEqual(ch.mayStopNonOwner(Object.assign(base(), k)).stop, false, JSON.stringify(k));
});
t("no indefinite lockout: a non-owner needs recent busy activity, a busy owner expires after 6 h", () => {
  const days = NOW - 3 * 24 * 60 * MIN;
  for (const status of ["busy", "shell", "waiting"]) {
    reset([{ status, statusUpdatedAt: days }]); assert.strictEqual(find(), null, status);
    reset([{ status, statusUpdatedAt: NOW - 31 * MIN }]); assert.strictEqual(find(), null, status);
    reset([{ status, statusUpdatedAt: NOW }], owner(5 * 60)); assert.strictEqual(find().why, "busy");
    reset([{ status, statusUpdatedAt: NOW }], owner(6 * 60 + 1)); assert.strictEqual(find(), null, "owner " + status);
  }
});
t("while the guard record names a live Agent Desktop copy, outside sessions never count", () => {
  const rec = owner(1, { sessionId: "adcopy", pid: 500 });
  const adCopies = [{ kind: "background", sessionId: "adcopy" }];
  reset([{ status: "busy", statusUpdatedAt: NOW }], rec);
  assert.strictEqual(find({ adCopies }), null);
  assert.ok(find({ adCopies, alive: (pid) => pid !== 500 }), "a dead owner protects nothing");
  assert.ok(find(), "an owner that is not ours protects nothing");
});
t("a reused pid never counts (process start time, as the guard)", () => {
  const e = { status: "busy", statusUpdatedAt: NOW, procStart: "134000000000000000" };
  reset([e]);
  assert.ok(find({ startOf: () => "134000000000000001" }));
  assert.ok(find({ startOf: () => null }), "unreadable = same process");
  assert.strictEqual(find({ startOf: () => "134000000900000000" }), null);
  assert.strictEqual(find({ startOf: () => "0" }), null);
  if (process.platform === "win32") {
    const mine = ch.processStart(process.pid);
    assert.ok(/^\d{17,}$/.test(mine), String(mine));
    reset([{ pid: process.pid, status: "busy", statusUpdatedAt: NOW, procStart: mine }]); assert.ok(find({ alive: undefined, startOf: undefined }));
    reset([{ pid: process.pid, status: "busy", statusUpdatedAt: NOW, procStart: "1" }]); assert.strictEqual(find({ alive: undefined, startOf: undefined }), null);
  }
});
t("subfolders count; without a status an unanswered tool call means busy", () => {
  const sub = path.join(agent, "work", "deep");
  reset([{ status: "busy", statusUpdatedAt: NOW, cwd: sub }]); assert.ok(find());
  reset([{ status: "busy", statusUpdatedAt: NOW, cwd: agent + "Other" }]); assert.strictEqual(find(), null);
  const pdir = path.join(projectsDir, sub.replace(/[^A-Za-z0-9-]/g, "-"));
  fs.mkdirSync(pdir, { recursive: true });
  const use = { type: "assistant", message: { content: [{ type: "tool_use", id: "t1" }] } };
  const res = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1" }] } };
  const write = (...l) => fs.writeFileSync(path.join(pdir, "s0.jsonl"), l.map((x) => JSON.stringify(x)).join("\n") + "\n");
  reset([{ cwd: sub }]);
  write(use); assert.strictEqual(find().why, "busy");
  write(use, res); assert.strictEqual(find(), null);
});
t("sub-agents are judged on the copy's own session; errors keep the copy", () => {
  const home = path.join(tmp, "home"), saved = process.env.USERPROFILE, savedHome = process.env.HOME;
  process.env.USERPROFILE = process.env.HOME = home;
  try {
    const archive = require("../src/archive");
    const cwd = path.join(agent, ".claude-session"), proj = archive.projectDirFor ? archive.projectDirFor(cwd) : path.join(home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9-]/g, "-"));
    assert.ok(proj.startsWith(tmp));
    fs.mkdirSync(path.join(proj, "A", "subagents"), { recursive: true });
    const line = JSON.stringify({ type: "assistant", timestamp: new Date().toISOString(), message: { role: "assistant", content: [{ type: "tool_use", id: "t", name: "Bash", input: {} }] } }) + "\n";
    for (const f of ["A.jsonl", "B.jsonl", path.join("A", "subagents", "agent-x.jsonl")]) fs.writeFileSync(path.join(proj, f), line);
    const old = new Date(Date.now() - 30 * MIN); fs.utimesSync(path.join(proj, "A.jsonl"), old, old);
    const of = (id) => archive.countLiveSubagents(cwd, undefined, undefined, undefined, undefined, id);
    assert.strictEqual(of("A").count, 1);
    assert.strictEqual(of("B").count, 0);
    assert.strictEqual(of(""), null);
    fs.mkdirSync(path.join(proj, "C"), { recursive: true }); fs.writeFileSync(path.join(proj, "C", "subagents"), "not a folder");
    assert.strictEqual(of("C"), null);
    fs.mkdirSync(path.join(proj, "D", "subagents", "agent-dir.jsonl"), { recursive: true });
    assert.strictEqual(of("D"), null);
  } finally { process.env.USERPROFILE = saved; if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome; }
});
t("the sweep needs the named owner outside; held input, notes and labels are wired", () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf-8").replace(/\r\n/g, "\n");
  const m = read("main.js");
  assert.ok(m.includes("return !!o && o.owner === true;") && m.includes("!outsideOwns(fresh)") && m.includes('copy.sessionId || ""'));
  assert.ok(m.includes("foreignHeldInput.add(agentPath)") && m.includes("ph.pendingInput.unshift(...takeLateInputs(agentPath))"));
  assert.ok(m.includes("heldLeadNotes.set(waiting") && m.includes("sendLeadNote(lead, row.agentPath"));
  assert.strictEqual(ch.mayStopNonOwner({ copy: { sessionId: "bg1" }, entry: { status: "idle" }, ownerRecord: null, row: { idleMs: 60 * MIN }, subagents: { count: 0, recent: 0 }, now: NOW }).stop, false);
  const OB = require("../src/outbox.js");
  const label = (OB.label || (OB.logic && OB.logic.label));
  if (label) assert.ok(/live in another chat/.test(label({ state: "queued" }, { where: "held", reason: "elsewhere" })));
  assert.ok(read("renderer", "outbox.js").includes('return "elsewhere"'));
  assert.ok(read("renderer", "renderer.js").includes("session.foreignHeld = true"));
});

t("main and renderer are wired", () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf-8").replace(/\r\n/g, "\n");
  const m = read("main.js");
  const body = (from, to) => { const i = m.indexOf(from); assert.ok(i >= 0, from); return m.slice(i, m.indexOf(to, i)); };
  const d = body("async function dispatchBackgroundAgentImpl", "backgrounded\\s*");
  assert.ok(d.indexOf("refuseIfForeignOwner") >= 0 && d.indexOf("refuseIfForeignOwner") < d.indexOf("return runClaudeCommand(shell, args"));
  for (const [from, stop] of [["async function switchConversationCore", "stopAllAndConfirmGone"], ["async function escalateStuckAgentCore", "killProcessTree"]]) {
    const b = body(from, stop); assert.ok(b.includes("refuseIfForeignOwner"), from);
  }
  assert.ok(body("async function ensureAllAgentsBackgroundedImpl", "dispatchBudget--").includes("foreignOwnerNow(sessionCwd)"));
  assert.ok(body("function deliverToAgentVerified", "HD.deliver").includes("foreignOwnerNow"));
  assert.ok(/foreign-owner-take-over[\s\S]{0,200}event\.sender !== mainWindow\.webContents/.test(m));
  const r = read("renderer", "renderer.js");
  const q = r.slice(r.indexOf("async function sendToAgentFromQueue"), r.indexOf("window.queueSendToAgent = sendToAgentFromQueue"));
  assert.ok(q.indexOf("foreignOwnerCheck") < q.indexOf("window.outbox.add"));
  assert.ok(read("renderer", "guards.js").includes("live outside Agent Desktop"));
  assert.ok(read("renderer", "index.html").indexOf("foreign-owner.js") < read("renderer", "index.html").indexOf('"renderer.js"'));
});

t("a failed start-terminal keeps the held input for the next start", async () => {
  const m = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf-8").replace(/\r\n/g, "\n");
  const cut = (from, to) => { const i = m.indexOf(from), j = m.indexOf(to, i); assert.ok(i >= 0 && j > i, from); return m.slice(i, j + to.length); };
  const code = [cut("const lateInputs = new Map()", "const foreignHeldInput = new Set();"), cut("function dropPlaceholder(", "\n}\n"),
    cut('ipcMain.handle("start-terminal"', "return { alreadyRunning: false };\n});")].join("\n");
  const ptySessions = new Map(), seen = [];
  let handler, fail = true;
  const start = async (p) => { seen.push(ptySessions.get(p).pendingInput.slice()); if (fail) throw new Error("dispatch failed"); };
  const held = new Function("ipcMain", "ptySessions", "testMode", "sessionCwdFor", "foreignOwnerForCwd", "startTerminalSession", "logStuckWatchdog", "connHealth", "startupCliPromise",
    code + "; return { lateInputs, foreignHeldInput };")({ handle: (name, f) => { handler = f; } }, ptySessions, { liveAgentsPermitted: () => true }, (p) => p, async () => null, start, () => {}, {}, null);
  held.foreignHeldInput.add("a");
  const run = handler({}, { agentPath: "a" });
  ptySessions.get("a").pendingInput.push("hello");
  await assert.rejects(run, /dispatch failed/);
  assert.ok(!ptySessions.has("a"));
  assert.deepStrictEqual(held.lateInputs.get("a"), ["hello"]);
  fail = false;
  await handler({}, { agentPath: "a" });
  assert.deepStrictEqual(seen[1], ["hello"]);
});
t("a failed process start probe is cached for 60 s and still means unknown", () => {
  if (process.platform !== "win32") return;
  const cp = require("child_process"), real = cp.execFileSync, realNow = Date.now;
  let calls = 0, at = realNow();
  cp.execFileSync = () => { calls++; throw new Error("timeout"); };
  Date.now = () => at;
  try {
    assert.strictEqual(ch.processStart(4242421), null);
    at += 59 * 1000; assert.strictEqual(ch.processStart(4242421), null);
    assert.strictEqual(calls, 1);
    reset([{ pid: 4242421, status: "busy", statusUpdatedAt: at, procStart: "134000000000000000" }]);
    assert.ok(find({ now: at, startOf: undefined }), "unknown = same process");
    at += 2000; ch.processStart(4242421); assert.strictEqual(calls, 2);
  } finally { cp.execFileSync = real; Date.now = realNow; }
});
t("keep-going sweeps share one registry read for 1.5 s; every other caller reads fresh (2026-12-11)", () => {
  reset([{ pid: 4001, status: "busy", statusUpdatedAt: Date.now() }]);
  const live = (extra) => ch.liveForeignOwners(agent, Object.assign({ sessionsDir, ownerDir, projectsDir, alive, startOf: () => null }, extra)).length;
  assert.strictEqual(live({ registryMaxAgeMs: 1500 }), 1);
  reset([]);
  assert.strictEqual(live({ registryMaxAgeMs: 1500 }), 1, "inside the window: the shared list");
  assert.strictEqual(live({}), 0, "no window asked = a fresh read");
  assert.strictEqual(live({ registryMaxAgeMs: 0 }), 0);
  const realNow = Date.now; const at = realNow() + 1600;
  Date.now = () => at;
  try { assert.strictEqual(live({ registryMaxAgeMs: 1500 }), 0, "after the window: read again"); } finally { Date.now = realNow; }
  const main = mainSrc();
  assert.ok(main.includes("out.filter((p) => !foreignOwnerNow(sessionCwdPath(p), undefined, 1500))"), "keep-going agent list");
  assert.ok(main.includes("if (foreignOwnerNow(sessionCwdPath(p), undefined, 1500)) return null;"), "keep-going attach");
  assert.ok(main.includes("if (foreignOwnerNow(sessionCwdFor(agentPath))) { logStuckWatchdog(`one-copy: not delivering"), "delivery still reads fresh");
});
t("the default process start probe never blocks: unknown first, the real value once the background probe lands (2026-12-11)", () => {
  if (process.platform !== "win32") return;
  const cp = require("child_process"), realSync = cp.execFileSync, realAsync = cp.execFile, realNow = Date.now;
  let syncCalls = 0, at = realNow() + 3600 * 1000; const pending = [];
  cp.execFileSync = () => { syncCalls++; throw new Error("must not be called"); };
  cp.execFile = (file, args, o, cb) => { assert.strictEqual(file, "powershell.exe"); pending.push(cb); return { unref() {} }; };
  Date.now = () => at;
  try {
    const PID = 4242777;
    assert.strictEqual(ch.processStartSoft(PID), null, "nothing known yet = unknown");
    assert.strictEqual(ch.processStartSoft(PID), null);
    assert.strictEqual(pending.length, 1, "one background probe per pid at a time");
    reset([{ pid: PID, status: "busy", statusUpdatedAt: at, procStart: "134000000000000000" }]);
    assert.ok(find({ now: at, startOf: undefined }), "unknown = same process, the outside copy still counts");
    pending.shift()(null, "134000000900000000\r\n");
    assert.strictEqual(ch.processStartSoft(PID), "134000000900000000");
    assert.strictEqual(find({ now: at, startOf: undefined }), null, "a reused pid is told apart once the answer is in");
    at += 61 * 1000;
    assert.strictEqual(ch.processStartSoft(PID), null, "an expired start time is no evidence (pid reuse): unknown while its refresh runs (review F1)");
    assert.strictEqual(pending.length, 1);
    pending.shift()(null, "0");
    assert.strictEqual(ch.processStartSoft(PID), null, "fresh 'not running' while pidAlive says alive = unknown (review F1)");
    at += 61 * 1000;
    assert.strictEqual(ch.processStartSoft(PID), null, "a stale 'not running' is unknown until re-checked");
    pending.shift()(new Error("timeout"));
    assert.strictEqual(ch.processStartSoft(PID), null, "a failed probe = unknown, cached");
    assert.strictEqual(pending.length, 0);
    assert.strictEqual(syncCalls, 0, "the blocking PowerShell call is never used on this path");
  } finally { cp.execFileSync = realSync; cp.execFile = realAsync; Date.now = realNow; }
});

const mainSrc = () => fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf-8").replace(/\r\n/g, "\n");
function cutMain(from, to) {
  const m = mainSrc(), i = m.indexOf(from), j = m.indexOf(to, i);
  assert.ok(i >= 0 && j > i, from);
  return m.slice(i, j + to.length);
}
// runs a piece of the real main.js with the given names in scope
const runMain = (code, scope, result) => new Function(...Object.keys(scope), code + "\nreturn " + result + ";")(...Object.values(scope));
// the real one-copy block, reading the mock registry
function oneCopyBlock(listing, logs) {
  const handlers = {}, win = { isDestroyed: () => false, webContents: {} };
  const env = { AGENT_DESKTOP_SESSIONS_DIR: sessionsDir, AGENT_DESKTOP_SESSION_OWNER_DIR: ownerDir };
  const api = runMain(cutMain("const takenOver = new Map()", "\n// Dispatches a fresh background agent for this cwd"), {
    require: (id) => (id === "./agentChannel" ? ch : require(id)), process: { env }, testMode: { TEST_MODE: false }, app: {}, path,
    ptySessions: new Map(), agentListCache: { agents: listing }, dispatchKey: (c) => path.resolve(c).toLowerCase(),
    logStuckWatchdog: (l) => logs.push(l), listAgents: () => [{ path: agent }], sessionCwdFor: (p) => path.join(p, ".claude-session"),
    ipcMain: { handle: (name, f) => { handlers[name] = f; } }, mainWindow: win, dupSpawn: () => ({}),
    listLiveCopies: async (s, e, cwd) => listing.filter((a) => a.kind === "background" && a.pid && a.cwd === cwd),
  }, "{ foreignOwnerNow }");
  return { handlers, event: { sender: win.webContents }, foreignOwnerNow: api.foreignOwnerNow };
}
const desktopChat = () => { reset([{ pid: process.pid, sessionId: "desk", status: "busy", statusUpdatedAt: Date.now() }], { sessionId: "desk", pid: process.pid, beat: Date.now() / 1000, human_at: Date.now() / 1000 - 60 }); };

t("Take over works with the listing as the CLI returns it: the outside chat is in it too", async () => {
  const cwd = path.join(agent, ".claude-session");
  const listing = [
    { kind: "interactive", pid: process.pid, sessionId: "desk", cwd: agent, status: "busy" },
    { kind: "interactive", pid: process.pid, sessionId: "desk", cwd, status: "busy" },
    { kind: "background", sessionId: "desk", cwd, state: "done" }, // an old pid-less job of the same conversation
    { kind: "background", pid: 4242, sessionId: "adcopy", cwd },
  ];
  desktopChat();
  assert.ok(ch.liveForeignOwner(agent, { sessionsDir, ownerDir, projectsDir, startOf: () => null, adCopies: [listing[0], listing[1]] }), "an interactive entry is never ours");
  assert.ok(ch.liveForeignOwner(agent, { sessionsDir, ownerDir, projectsDir, startOf: () => null, adCopies: [{ kind: "background", pid: process.pid, sessionId: "desk", cwd: path.join(tmp, "ws", "Beta") }] }), "another folder's copy is not ours");
  const logs = [], b = oneCopyBlock(listing, logs);
  assert.ok(await b.handlers["foreign-owner-check"](b.event, { agentPath: agent }), "blocked before");
  assert.strictEqual(b.handlers["foreign-owner-take-over"](b.event, { agentPath: agent }), true);
  assert.ok(logs.some((l) => /TAKE OVER .*\(1 outside chat/.test(l)), logs.join("\n"));
  assert.strictEqual(await b.handlers["foreign-owner-check"](b.event, { agentPath: agent }), null, "free after take over");
  assert.strictEqual(b.foreignOwnerNow(cwd), null);
});

t("an automatic resume waits while the agent is live elsewhere and is neither marked nor charged", async () => {
  let elsewhere = true, halt;
  const resumed = [], retried = [], budget = [];
  const run = () => runMain(cutMain("function resumeHeldElsewhere(", "\n}\n") + cutMain("async function checkForHaltedTurns()", "\n}\n"), {
    ptySessions: new Map([["a", { proc: {}, sessionCwd: "a" }]]), getSessionActivity: () => null, getHaltInfo: () => halt, haltTracking: new Map(),
    serverRetryBudget: new Map(), logStuckWatchdog: () => {}, notifyHalt: () => {}, SERVER_ERROR_MAX_HALT_AGE_MS: 7200000, SERVER_ERROR_RETRY_DELAY_MS: 0,
    SERVER_ERROR_MAX_RETRIES: 3, SERVER_ERROR_RETRY_WINDOW_MS: 1800000, RATE_LIMIT_AUTO_CONTINUE_BUFFER_MS: 0, mainWindow: null,
    takeServerRetryBudget: () => { budget.push(1); return budget.length; }, retryAfterServerError: () => retried.push(1), autoContinueSession: () => resumed.push(1),
    foreignOwnerNow: () => (elsewhere ? { pid: 1 } : null), yieldToUi: async () => {},
  }, "checkForHaltedTurns");
  for (const h of [{ kind: "server_error", timestamp: new Date().toISOString() }, { kind: "rate_limit", timestamp: new Date().toISOString(), resetsAt: Date.now() - 1000 }]) {
    halt = h; elsewhere = true;
    const check = run();
    await check(); await check();
    assert.strictEqual(resumed.length + retried.length, 0, h.kind);
    if (h.kind === "server_error") assert.strictEqual(budget.length, 0, "no budget spent");
    elsewhere = false;
    await check(); await check();
    assert.strictEqual(h.kind === "server_error" ? retried.length : resumed.length, 1, h.kind + " resumes once, after the other chat is gone");
    resumed.length = retried.length = 0;
  }
});

t("repeated refused reconnects never renew held input: it expires 10 minutes after it was typed", async () => {
  const realNow = Date.now;
  let at = 1000000;
  Date.now = () => at;
  try {
    const ptySessions = new Map(), seen = [];
    let during = null;
    const start = async (p) => { const ph = ptySessions.get(p); seen.push(ph.pendingInput.slice()); if (during) { ph.pendingInput.push(during); during = null; } throw new Error("ONE-COPY: refused"); };
    const h = runMain([cutMain("const lateInputs = new Map()", "const foreignHeldInput = new Set();"), cutMain("function dropPlaceholder(", "\n}\n"),
      "const hooks = {" + cutMain("  reconnect: async (agentPath, size) => {", "\n  },\n") + "};"].join("\n"),
    { ptySessions, startTerminalSession: start, sessionCwdFor: (p) => p, logStuckWatchdog: () => {} },
    "{ hooks, holdLateInput, dropPlaceholder, takeLateInputs, claimTakenTimes, lateInputs }");
    const attempt = () => assert.rejects(h.hooks.reconnect("a"), /refused/);
    h.holdLateInput("a", "old");
    for (let i = 1; i <= 9; i++) { at += 60000; if (i === 6) during = "newer"; await attempt(); }
    assert.deepStrictEqual(h.lateInputs.get("a"), ["old", "newer"]);
    at += 2 * 60000; await attempt(); // 11 minutes after "old", 5 after "newer"
    assert.deepStrictEqual(seen[seen.length - 1], ["newer"]);
    for (let i = 0; i < 360; i++) { at += 60000; await attempt(); }
    assert.deepStrictEqual(seen[seen.length - 1], []);
    assert.ok(!h.lateInputs.has("a"));
    // the tab-open path: held input first, then what was typed during this start; each keeps its own time
    h.holdLateInput("a", "held");
    at += 8 * 60000;
    const ph = { starting: true, pendingInput: ["typed"] };
    ptySessions.set("a", ph);
    ph.pendingInput.unshift(...h.takeLateInputs("a")); ph.heldAt = h.claimTakenTimes("a");
    h.dropPlaceholder("a");
    assert.deepStrictEqual(h.lateInputs.get("a"), ["held", "typed"]);
    at += 3 * 60000;
    assert.deepStrictEqual(h.takeLateInputs("a"), ["typed"]);
    // a start refused at the tab (nothing taken): newer input is queued after the older one
    h.holdLateInput("a", "first");
    at += 60000;
    ptySessions.set("a", { starting: true, pendingInput: ["second"] });
    h.dropPlaceholder("a");
    assert.deepStrictEqual(h.lateInputs.get("a"), ["first", "second"]);
  } finally { Date.now = realNow; }
});

t("a one-copy refusal does not count towards keep-going's give-up", async () => {
  const deliver = runMain(cutMain("function deliverToAgentVerified(", "\n    const HD = require") .replace(/\n    const HD = require$/, "\n}"), {
    testMode: { TEST_MODE: false }, testGuard: {}, foreignOwnerNow: () => ({ pid: 1 }), sessionCwdFor: (p) => p, logStuckWatchdog: () => {},
  }, "deliverToAgentVerified");
  const r = await deliver("a", "text", "nudge");
  assert.ok(r.delivered === false && r.refusedOnly === true && r.foreignOwner === true, JSON.stringify(r));
});

t("keep-alive sweep: live elsewhere AND a copy waiting for MCP approval - nothing is started; each alone holds too", async () => {
  const { pendingMcpApproval } = require("../src/approvalHold");
  const cwd = path.join(agent, ".claude-session"), jobsDir = path.join(tmp, "jobs"), created = Date.now() - 60000;
  fs.mkdirSync(path.join(jobsDir, "aaaaaaaa"), { recursive: true });
  fs.writeFileSync(path.join(jobsDir, "aaaaaaaa", "state.json"), JSON.stringify({ state: "blocked", needs: "approve 1 new project MCP server (x)", createdAt: new Date(created).toISOString() }));
  const mcp = path.join(agent, ".mcp.json");
  fs.writeFileSync(mcp, "{}"); fs.utimesSync(mcp, new Date(created - 60000), new Date(created - 60000));
  const waiting = { id: "aaaaaaaa", kind: "background", cwd, state: "blocked", startedAt: created };
  async function sweep(outside, pending) {
    if (outside) desktopChat(); else reset([]);
    const logs = [], started = [];
    const listing = pending ? [waiting] : [];
    if (outside) listing.push({ kind: "interactive", pid: process.pid, sessionId: "desk", cwd: agent, status: "busy" });
    const run = runMain(cutMain("async function ensureAllAgentsBackgroundedImpl(", "\n}\n"), {
      testMode: { liveAgentsPermitted: () => true }, logStuckWatchdog: (l) => logs.push(l), listAgents: () => [{ path: agent, folderName: "Alpha" }],
      resolveClaudeExecutable: () => "claude", CLAUDE_AUTOUPDATER_DISABLE_ENV: {}, stopEmptyDuplicateAgents: async () => {}, countCliClaudeProcesses: async () => 0,
      SWEEP_MAX_DISPATCHES: 4, fs, path, app: {}, sessionCwdFor: (p) => path.join(p, ".claude-session"), findAliveBackgroundAgent: async () => undefined,
      pendingMcpApproval: (agents, c) => pendingMcpApproval(agents, c, { jobsDir }), listBackgroundAgents: async () => listing,
      foreignOwnerNow: oneCopyBlock(listing, logs).foreignOwnerNow, dispatchedRecently: () => false, DISPATCH_GRACE_MS: 90000,
      dispatchBackgroundAgent: async () => { started.push(1); return "bbbbbbbb"; }, clearAgentUntrusted: () => {}, setConversationTitle: () => {}, ENSURE_AGENTS_ALIVE_STAGGER_MS: 0,
    }, "ensureAllAgentsBackgroundedImpl");
    await run();
    assert.ok(!logs.some((l) => / failed: /.test(l)), logs.join("\n"));
    return { started: started.length, log: logs.join("\n") };
  }
  let r = await sweep(true, true); assert.strictEqual(r.started, 0); assert.ok(/live outside Agent Desktop - not dispatching/.test(r.log), r.log);
  r = await sweep(false, true); assert.strictEqual(r.started, 0); assert.ok(/waits for MCP server approval/.test(r.log), r.log);
  r = await sweep(true, false); assert.strictEqual(r.started, 0);
  r = await sweep(false, false); assert.strictEqual(r.started, 1);
  fs.unlinkSync(mcp);
});

t("owner record: sweeps reuse it for the window, every other caller reads fresh (A2, 2026-12-20)", () => {
  reset([{ pid: 4001, status: "busy", statusUpdatedAt: Date.now() }], owner(1));
  const ownerFile = path.join(ownerDir, "Alpha.json");
  const realRead = fs.readFileSync; let reads = 0;
  fs.readFileSync = function (f, ...rest) { if (String(f) === ownerFile) reads++; return realRead.call(fs, f, ...rest); };
  const realNow = Date.now;
  try {
    const sweep = () => ch.liveForeignOwners(agent, { sessionsDir, ownerDir, projectsDir, alive, startOf: () => null, registryMaxAgeMs: 1500 });
    Date.now = () => realNow() + 5000; /* an earlier test may have left a warm entry: start past its window */
    reads = 0; for (let i = 0; i < 40; i++) sweep(); Date.now = realNow;
    assert.strictEqual(reads, 1, "40 sweep calls = 1 owner-file read (was 40)");
    // the guard paths: no window = every call reads the file
    reads = 0; for (let i = 0; i < 5; i++) ch.liveForeignOwners(agent, { sessionsDir, ownerDir, projectsDir, alive, startOf: () => null }); assert.strictEqual(reads, 5, "no window = fresh each time");
    reads = 0; for (let i = 0; i < 5; i++) ch.readOwnerRecord(agent, ownerDir); assert.strictEqual(reads, 5, "readOwnerRecord without maxAge (mayStopNonOwner) = fresh");
    reads = 0; ch.liveForeignOwners(agent, { sessionsDir, ownerDir, projectsDir, alive, startOf: () => null, registryMaxAgeMs: 0 }); assert.strictEqual(reads, 1);
    // a changed record is seen immediately by a fresh read, and by a sweep once the window has passed
    fs.writeFileSync(ownerFile, JSON.stringify(owner(1, { sessionId: "s9" })));
    assert.strictEqual(ch.readOwnerRecord(agent, ownerDir).sessionId, "s9", "fresh read sees the change at once");
    fs.writeFileSync(ownerFile, JSON.stringify(owner(1, { sessionId: "s10" })));
    assert.strictEqual(ch.readOwnerRecord(agent, ownerDir, 1500).sessionId, "s9", "inside the window: the cached record");
    const at = realNow() + 1600; Date.now = () => at;
    assert.strictEqual(ch.readOwnerRecord(agent, ownerDir, 1500).sessionId, "s10", "after the window: read again");
    // an injected clock (tests / decisions at a given time) never uses the window
    Date.now = realNow; reads = 0;
    for (let i = 0; i < 3; i++) ch.liveForeignOwners(agent, { sessionsDir, ownerDir, projectsDir, now: NOW, alive, startOf: () => null, registryMaxAgeMs: 1500 });
    assert.strictEqual(reads, 3, "opts.now = fresh");
    // a missing / sessionless record is cached as null for the window only
    fs.unlinkSync(ownerFile); Date.now = () => realNow() + 4000;
    assert.strictEqual(ch.readOwnerRecord(agent, ownerDir, 1500), null);
  } finally { fs.readFileSync = realRead; Date.now = realNow; }
  const main = mainSrc();
  assert.ok(/ch\.readOwnerRecord\(agent\.path, dirs\.ownerDir\)/.test(main), "the stop decision still reads the owner record fresh");
});

(async () => {
  for (const [name, fn] of tests) { n++; try { await fn(); } catch (e) { fails++; console.error("FAIL " + name + "\n  " + (e.stack || e.message)); } }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* temp */ }
  console.log(`oneCopy: ${n - fails}/${n} passed`);
  if (fails) process.exit(1);
})();
