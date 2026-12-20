// node tests/stallCounters.test.js - call-counter tests for AD1 fix plan A1 and A2 (fable_plan\AD1_fix_plan_2026-12-20.md).
// Written against the CURRENT code: the A1/A2 checks FAIL today (that is the point: they measure the multiplication)
// and must PASS after the patch. "today" numbers are in each message. Run from a copy, never from the live folder.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const G = require("../src/keepGoingGlue");
const CH = require("../src/agentChannel");

let fails = 0, n = 0;
function t(name, fn) { n++; try { fn(); console.log("ok   " + name); } catch (e) { fails++; console.error("FAIL " + name + "\n  " + e.message); } }

const AGENTS = Array.from({ length: 31 }, (_, i) => "D:\\work\\Agent" + i);
function make() {
  const w = { listCalls: 0, saved: null };
  // all 31 agents "known" (relentless on) so getSettings() snaps every one of them
  w.saved = { globalEnabled: true, agents: {}, mission: {}, counters: {}, decisions: {}, relentless: { fleet: false, agents: Object.fromEntries(AGENTS.map((p) => [p, true])) } };
  w.g = G.create({
    now: () => Date.parse("2026-12-20T12:00:00Z"), log: () => {}, emit: () => {},
    agents: () => { w.listCalls++; return AGENTS; },
    readTail: () => ({ text: "", partialFirst: false, sig: "s" }),
    isWorking: () => false, getHalt: () => null, isPaused: () => false,
    deliver: async () => ({ delivered: true, via: "channel" }),
    readThrottle: () => null, limits: { warmupMs: 0 }, readFile: () => "",
    storage: { load: () => JSON.parse(JSON.stringify(w.saved)), save: () => {} },
  });
  return w;
}

// A1: one agent listing per getSettings() and per tick(), whatever the number of agents
t("A1 getSettings lists the agents once (today: 31)", () => {
  const w = make(); w.listCalls = 0;
  w.g.getSettings();
  assert.ok(w.listCalls <= 1, "deps.agents() called " + w.listCalls + " times for one getSettings()");
});
t("A1 tick lists the agents at most twice (today: 1 + one per snap)", () => {
  const w = make(); w.listCalls = 0;
  w.g.tick();
  assert.ok(w.listCalls <= 2, "deps.agents() called " + w.listCalls + " times for one tick()");
});
t("A1 a snapshot still reports attached correctly", () => {
  const w = make();
  const s = w.g.getSettings().agentStates;
  assert.strictEqual(s.length, 31);
  assert.ok(s.every((x) => x.attached === true));
});
t("A1 relentlessState() exists and does no listing", () => {
  const w = make(); w.listCalls = 0;
  assert.strictEqual(typeof w.g.relentlessState, "function", "relentlessState() not exported yet");
  const r = w.g.relentlessState();
  assert.strictEqual(w.listCalls, 0);
  assert.strictEqual(r.agents.length, 31);
});

// A2: readOwnerRecord(agentPath, ownerDir, maxAgeMs): fresh read without a max age, cached with one.
// The plan's signature puts maxAgeMs second; this test passes it as the THIRD argument after ownerDir because today's
// function already takes ownerDir second. Adjust the call below if the patch orders the arguments differently.
function ownerSetup(sessionId) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "owner_"));
  const f = path.join(dir, "AgentX.json");
  fs.writeFileSync(f, JSON.stringify({ sessionId }));
  return { dir, f };
}
t("A2 no max age: always a fresh read (the one-copy guard)", () => {
  const { dir, f } = ownerSetup("one");
  assert.strictEqual(CH.readOwnerRecord("D:\\work\\AgentX", dir).sessionId, "one");
  fs.writeFileSync(f, JSON.stringify({ sessionId: "two" }));
  assert.strictEqual(CH.readOwnerRecord("D:\\work\\AgentX", dir).sessionId, "two", "stale record returned without a max age");
});
t("A2 with a max age: the sweep reads the file once (today: every call)", () => {
  const { dir, f } = ownerSetup("one");
  const real = fs.readFileSync; let reads = 0;
  fs.readFileSync = function (p, ...a) { if (String(p) === f) reads++; return real.call(this, p, ...a); };
  try { for (let i = 0; i < 20; i++) CH.readOwnerRecord("D:\\work\\AgentX", dir, 1500); } finally { fs.readFileSync = real; }
  assert.ok(reads <= 1, "owner file read " + reads + " times in 20 sweep calls");
});

console.log(n - fails + "/" + n + " passed");
process.exit(fails ? 1 : 0);
