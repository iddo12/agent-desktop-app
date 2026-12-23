// Turn gate (src/turnGate.js): hard cap, no release timer, FIFO, exempt agents, the owner's own action, saved queue, fail-open.
"use strict";
const assert = require("assert");
const TG = require("../src/turnGate");
const LG = require("../src/loadGovernor");
const { createStartLimiter } = require("../src/startLimiter");

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

function rig(over) {
  const r = { t: 1000, working: ["Ideas"], saved: [], delivered: [], logs: [], settings: { hard: "on", alwaysAllow: "Specs, Software Engineering, Security", maxRotating: "1" } };
  r.gate = TG.create(Object.assign({
    now: () => r.t, setTimeout: () => null, clearTimeout: () => {},
    getSettings: () => r.settings, workingNames: () => r.working,
    load: () => r.saved.slice(), save: (x) => { r.saved = x.slice(); },
    deliver: (item) => { r.delivered.push(item.name); return Promise.resolve({ ok: true }); },
    log: (m) => r.logs.push(m),
  }, over || {}));
  return r;
}

test("off by default: everything passes", () => {
  const r = rig(); r.settings = {};
  assert.strictEqual(r.gate.admit("start", "News").ok, true);
  assert.strictEqual(r.gate.wake("News", { text: "a" }).ok, true);
});

test("a full cap holds well past the old 1-5 minute release times", () => {
  const r = rig();
  for (const s of [0, 60, 120, 300, 900, 1500]) { r.t = 1000 + s * 1000; assert.strictEqual(r.gate.admit("nudge", "News").ok, false, "at " + s + " s"); }
});

test("the 30 minute ceiling releases", () => {
  const r = rig();
  for (let s = 0; s < 1800; s += 60) { r.t = 1000 + s * 1000; assert.strictEqual(r.gate.admit("start", "News").ok, false); }
  r.t = 1000 + 1800 * 1000;
  assert.strictEqual(r.gate.admit("start", "News").ok, true);
});

test("exempt agents (with or without 'Agent') and the owner's own action pass", () => {
  const r = rig();
  assert.strictEqual(r.gate.admit("start", "Specs Agent").ok, true);
  assert.strictEqual(r.gate.wake("Security", { text: "a" }).ok, true);
  assert.strictEqual(r.gate.admit("start", "News", { urgent: true }).ok, true);
});

test("exempt agents do not use up the rotating slot", () => {
  const r = rig(); r.working = ["Specs", "Software Engineering", "Security"];
  assert.strictEqual(r.gate.admit("start", "News").ok, true);
  assert.strictEqual(r.gate.admit("start", "Ideas").ok, false, "the slot is reserved for News");
});

test("first asker goes first, one release per 5 s", () => {
  const r = rig();
  assert.strictEqual(r.gate.admit("nudge", "News").ok, false);
  r.t += 1000; assert.strictEqual(r.gate.admit("nudge", "Graphics").ok, false);
  r.working = []; r.t += 10000;
  assert.strictEqual(r.gate.admit("nudge", "Graphics").ok, false, "Graphics must not overtake News");
  assert.strictEqual(r.gate.admit("nudge", "News").ok, true);
  r.settings.maxRotating = 3; r.t += 1000;
  assert.strictEqual(r.gate.admit("nudge", "Graphics").ok, false, "release gap");
  r.t += 5000; assert.strictEqual(r.gate.admit("nudge", "Graphics").ok, true);
});

test("a held wake is saved, delivered once when a slot opens, and survives a restart", async () => {
  const r = rig();
  assert.deepStrictEqual(r.gate.wake("News", { text: "do x" }), { ok: false, queued: true });
  r.gate.wake("News", { text: "do x" });
  assert.strictEqual(r.saved.length, 1, "same text is kept once");
  await r.gate.drain(); assert.strictEqual(r.delivered.length, 0);
  const r2 = rig({ load: () => r.saved.slice(), save: (x) => { r.saved = x.slice(); } });
  r2.working = [];
  await r2.gate.drain();
  assert.deepStrictEqual(r2.delivered, ["News"]);
  assert.strictEqual(r.saved.length, 0);
});

test("a failed delivery is retried and given up after three tries, with a log line", async () => {
  let n = 0;
  const r = rig({ deliver: () => { n += 1; return Promise.resolve({ ok: false, reason: "no-window" }); } });
  r.gate.wake("News", { text: "x" }); r.working = [];
  for (let i = 0; i < 4; i++) { r.t += 10000; await r.gate.drain(); }
  assert.strictEqual(n, 3);
  assert.strictEqual(r.saved.length, 0);
  assert.ok(r.logs.some((l) => /GAVE UP on wake News/.test(l)));
});

test("fail-open: unknown working list or a throwing one admits", () => {
  assert.strictEqual(rig({ workingNames: () => null }).gate.admit("start", "News").ok, true);
  assert.strictEqual(rig({ workingNames: () => { throw new Error("boom"); } }).gate.admit("start", "News").ok, true);
});

test("the load governor's time-outs and never-calm floor do not get past the gate", () => {
  const r = rig();
  const gov = LG.create({ now: () => r.t, turnGate: r.gate, countWorking: () => 1, measure: () => ({ cpu: 99 }), setTimeout: () => null, clearTimeout: () => {} });
  for (let i = 0; i < 5; i++) gov.ingest({ cpu: 70, lagMs: 0, freeMB: 30000 });
  for (const s of [0, 130, 400, 800]) {
    r.t = 1000 + s * 1000; gov.ingest({ cpu: 70, lagMs: 0, freeMB: 30000 });
    assert.strictEqual(gov.admit("start", { label: "News" }).ok, false, "start at " + s);
    assert.strictEqual(gov.admit("nudge", { label: "News" }).ok, false, "nudge at " + s);
  }
});

test("an exempt start does not wait behind a held one", () => {
  const granted = [];
  const lim = createStartLimiter({
    spacingMs: 0, gate: (label) => ({ ok: label === "Specs" }), prefer: (label) => label === "Specs",
    setTimeout: () => null, clearTimeout: () => {},
  });
  lim.acquire({ label: "News" }).then(() => granted.push("News"));
  lim.acquire({ label: "Specs" }).then(() => granted.push("Specs"));
  return new Promise((res) => setImmediate(() => { assert.deepStrictEqual(granted, ["Specs"]); res(); }));
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log("ok   " + name); } catch (e) { failed += 1; console.log("FAIL " + name + "\n     " + e.message); }
  }
  console.log(failed ? failed + " FAILED of " + tests.length : "all " + tests.length + " passed");
  process.exit(failed ? 1 : 0);
})();
