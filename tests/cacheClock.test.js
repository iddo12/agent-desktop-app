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

// background shell jobs block the reset too
assert.strictEqual(C.decide(s(52, { bgRunning: 1 })).action, null);
const line = (type, ago, content) => JSON.stringify({ type, timestamp: new Date(now - ago * min).toISOString(), message: { content } });
const wrote = now - 65 * min;
const reply = line("assistant", 64, [{ type: "text", text: "Handoff saved" }]);
const result = line("user", 64.5, [{ type: "tool_result" }]);
assert.strictEqual(C.workAfter([line("assistant", 66, [{ type: "tool_use" }]), result, reply].join("\n"), wrote, false), false);
assert.strictEqual(C.workAfter([reply, line("user", 63, "one more thing")].join("\n"), wrote, false), true);
assert.strictEqual(C.workAfter([reply, line("assistant", 63, [{ type: "tool_use" }])].join("\n"), wrote, false), true);
assert.strictEqual(C.workAfter(reply, wrote, true), true);

assert.strictEqual(C.needsSwitchConfirm(50000), true);
assert.strictEqual(C.needsSwitchConfirm(49999), false);
assert.strictEqual(C.needsSwitchConfirm(undefined), false);
console.log("cacheClock: all ok");
