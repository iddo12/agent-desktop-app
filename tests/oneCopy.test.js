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
  const held = new Function("ipcMain", "ptySessions", "testMode", "sessionCwdFor", "foreignOwnerForCwd", "startTerminalSession", "logStuckWatchdog", "connHealth",
    code + "; return { lateInputs, foreignHeldInput };")({ handle: (name, f) => { handler = f; } }, ptySessions, { liveAgentsPermitted: () => true }, (p) => p, async () => null, start, () => {}, {});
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

(async () => {
  for (const [name, fn] of tests) { n++; try { await fn(); } catch (e) { fails++; console.error("FAIL " + name + "\n  " + (e.stack || e.message)); } }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* temp */ }
  console.log(`oneCopy: ${n - fails}/${n} passed`);
  if (fails) process.exit(1);
})();
