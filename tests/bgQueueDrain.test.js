// Run: node tests/bgQueueDrain.test.js
// v1.181.4: a message queued for an agent that is NOT on screen waited forever behind a stale transcriptWorking
// (8 auto-handoff prompts "NOT confirmed after 3 attempts" since 29 Nov, Specs + Video Editing). The renderer's background
// sweep now reads the transcript activity and drains via HandoffLogic.bgQueueDrain.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const L = require("../src/handoffLogic");

const ok = { isActive: false, started: true, queueLen: 1, holding: false, dialogOpen: false, flowActive: false, headIsFlowOwn: false, working: false, idleReads: 2, busy: false };
const d = (o) => L.bgQueueDrain(Object.assign({}, ok, o));

// 1. the normal case drains after two idle reads
assert.strictEqual(d({}), "drain");
// 2. never in the Stop-hook window: one idle read is not enough
assert.strictEqual(d({ idleReads: 1 }), "wait");
assert.strictEqual(d({ idleReads: 0 }), "wait");
// 3. working agent waits
assert.strictEqual(d({ working: true, idleReads: 5 }), "wait");
// 4. pty still drawing: wait until 4 idle reads, then go
assert.strictEqual(d({ busy: true, idleReads: 3 }), "wait");
assert.strictEqual(d({ busy: true, idleReads: 4 }), "drain");
// 5. skips: on screen (rebuildChatView handles it), not started, empty, link held, dialog open
for (const o of [{ isActive: true }, { started: false }, { queueLen: 0 }, { holding: true }, { dialogOpen: true }]) assert.strictEqual(d(o), "skip", JSON.stringify(o));
assert.strictEqual(L.bgQueueDrain(null), "skip");
// 6. during a handoff only the flow's own prompt may be typed into the old session
assert.strictEqual(d({ flowActive: true, headIsFlowOwn: false }), "skip");
assert.strictEqual(d({ flowActive: true, headIsFlowOwn: true }), "drain");

// 7. wiring: the renderer runs the sweep on its own interval (not gated on document.hidden) and guards exposes the flow-own test
const R = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "renderer.js"), "utf8");
const G = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "guards.js"), "utf8");
assert.ok(/setInterval\(bgQueueSweep, BG_QUEUE_SWEEP_MS\)/.test(R), "sweep interval registered");
assert.ok(/HandoffLogic\.bgQueueDrain\(/.test(R) && /agentDialogOpen\(p\)/.test(R), "sweep asks the decision and checks for a dialog");
assert.ok(/s\.sendQueue\[0\] !== head/.test(R), "re-checks the head after the await");
assert.ok(/window\.guardsIsFlowOwnMessage = isFlowOwnMessage/.test(G));

console.log("bgQueueDrain tests passed");
