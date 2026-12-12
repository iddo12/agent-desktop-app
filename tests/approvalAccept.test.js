// Run: node tests/approvalAccept.test.js
// v1.194.15: the approval scan's fleet filter checks each agent folder's existence once per minute, not once per job
// file every 3 s (stall watch 11 Dec: timer main.js:1382 froze the main thread 0.4-0.9 s; ~190 existsSync calls on
// Dropbox paths per tick). Same answers as before.
"use strict";
const assert = require("assert");
const path = require("path");
const { makeAgentAccept } = require("../src/approvalScan");

const A = path.join("D:", "fleet", "Agent A"), B = path.join("D:", "fleet", "Agent B"), GONE = path.join("D:", "fleet", "Gone");
const cwd = (p) => path.join(p, ".claude-session");
let calls = 0;
const exists = new Set([A, B]);
const accept = makeAgentAccept((p) => { calls++; return exists.has(p); }, (p) => path.join(p, ".claude-session"));
const t0 = 1000000;

// same answers as the inline filter
assert.strictEqual(accept({ cwd: cwd(A) }, t0), A);
assert.strictEqual(accept({ cwd: cwd(GONE) }, t0), null, "a missing agent folder is not the fleet's");
assert.strictEqual(accept({ cwd: path.join(A, "sub") }, t0), null, "a cwd that is not .claude-session is ignored");
assert.strictEqual(accept({}, t0), null);
assert.strictEqual(accept(null, t0), null);
assert.strictEqual(calls, 2, "only .claude-session cwds are checked");

// 190 job files of 2 agents, 20 ticks of 3 s: one check per folder per minute
calls = 0;
for (let tick = 0; tick < 20; tick++) for (let j = 0; j < 190; j++) assert.strictEqual(accept({ cwd: cwd(j % 2 ? A : B) }, t0 + 1 + tick * 3000), j % 2 ? A : B);
assert.ok(calls <= 2, "cached within the minute: " + calls + " checks for 3,800 job reads");

// after the minute a folder that vanished or appeared is seen
exists.delete(A); exists.add(GONE);
assert.strictEqual(accept({ cwd: cwd(A) }, t0 + 61000), null, "a deleted agent folder drops out after the minute");
assert.strictEqual(accept({ cwd: cwd(GONE) }, t0 + 61000), GONE, "a new agent folder is picked up after the minute");

// v1.194.16 (QA 1.194.15 LOW-1): a clock stepped back does not stretch a cached answer past the minute
calls = 0;
const back = makeAgentAccept(() => { calls++; return false; }, (p) => path.join(p, '.claude-session'));
assert.strictEqual(back({ cwd: cwd(A) }, t0 + 3600000), null);
assert.strictEqual(back({ cwd: cwd(A) }, t0), null);
assert.strictEqual(calls, 2, 'a clock stepped back re-checks at once');
console.log("approvalAccept.test.js: all assertions passed");
// v1.197.2: only the turn INTO "working" is reported (a resume), not every tick
{
  const assert = require("assert"), S = require("../src/approvalScan"), seen = new Set();
  const m = (w) => new Map([["A", { working: w }]]);
  assert.deepStrictEqual(S.newlyWorking(m(false), seen), []);
  assert.deepStrictEqual(S.newlyWorking(m(true), seen), ["A"]);
  assert.deepStrictEqual(S.newlyWorking(m(true), seen), []);
  S.newlyWorking(m(false), seen);
  assert.deepStrictEqual(S.newlyWorking(m(true), seen), ["A"]);
  console.log("approvalAccept: v1.197.2 newly-working ok");
}
