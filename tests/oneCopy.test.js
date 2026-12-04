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
const opts = (extra) => Object.assign({ sessionsDir, ownerDir, now: NOW, alive }, extra);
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
    reset([{ status, cwd: path.join(agent, ".claude-session") }]);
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
  reset([{ status: "busy", kind: "bg" }]); assert.strictEqual(find(), null);
  reset([{ status: "busy", entrypoint: "cli" }]);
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

for (const [name, fn] of tests) { n++; try { fn(); } catch (e) { fails++; console.error("FAIL " + name + "\n  " + (e.stack || e.message)); } }
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* temp */ }
console.log(`oneCopy: ${n - fails}/${n} passed`);
if (fails) process.exit(1);
