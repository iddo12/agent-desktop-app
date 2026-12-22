// Run: node tests/cacheClock.test.js
const assert = require("assert");
const C = require("../src/cacheClock");
const now = 1e12, min = 60000;
const s = (ago, o) => Object.assign({ tokens: 180000, lastResponseMs: now - ago * min, now, busy: false, liveSubagents: 0, handoff: { exists: false } }, o);

// Done means 1: 52 min ago, 180K -> banner 1; 30K -> nothing
let d = C.decide(s(52));
assert.strictEqual(d.kind, "before");
assert.strictEqual(d.action, "save");
assert.ok(d.text.includes("ends in 8 minutes"), d.text);
assert.strictEqual(C.decide(s(52, { tokens: 30000 })), null);
assert.strictEqual(C.decide(s(49)), null);

// Done means 2: 70 min ago -> banner 2, choice follows the handoff file's age
const h = (ago, ready = true) => ({ handoff: { exists: true, ready, mtimeMs: now - ago * min } });
d = C.decide(s(70, h(70.5)));
assert.strictEqual(d.kind, "after");
assert.strictEqual(d.action, "saved");
assert.ok(d.text.includes("180K"));
assert.strictEqual(C.decide(s(70, h(200))).action, "save");
assert.strictEqual(C.decide(s(70, h(69, false))).action, "save");
assert.strictEqual(C.decide(s(70)).action, "save");

// Done means 3: busy agent or running (or unknown) sub-agent never gets a reset button
for (const ago of [52, 70]) {
  assert.strictEqual(C.decide(s(ago, { busy: true })), null);
  assert.strictEqual(C.decide(s(ago, Object.assign({ liveSubagents: 2 }, h(69)))).action, null);
  assert.strictEqual(C.decide(s(ago, { liveSubagents: null })).action, null);
}
assert.strictEqual(C.decide(s(52, { lastResponseMs: 0 })), null);

assert.strictEqual(C.needsSwitchConfirm(50000), true);
assert.strictEqual(C.needsSwitchConfirm(49999), false);
assert.strictEqual(C.needsSwitchConfirm(undefined), false);
console.log("cacheClock: all ok");
