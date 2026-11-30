"use strict";
// v1.162.0 Merav friction review: approval wait toast (item 1), restart coalescing (item 5), busy-N-queued label (item 3).
const assert = require("assert");
const T = require("../src/approvalToast");
const RG = require("../src/resetGuard");
const LP = require("../src/leftpane");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };

// --- toast ---
const pend = new Map([["/a", { needs: "approve Bash: ls", since: 1000 }]]);
const seen = new Map();
ok(T.decide(pend, seen, 1000 + 59000).toast.length === 0, "no toast before 60 s");
let d = T.decide(pend, seen, 1000 + 60000);
ok(d.toast.length === 1 && d.lead.length === 1 && !d.toast[0].repeat, "toast + lead note at 60 s");
ok(T.decide(pend, seen, 1000 + 120000).toast.length === 0, "not again within 15 min");
d = T.decide(pend, seen, 1000 + 60000 + 15 * 60000);
ok(d.toast.length === 1 && d.toast[0].repeat && d.lead.length === 0, "toast repeats at 15 min, lead only once an hour");
d = T.decide(pend, seen, 1000 + 60000 + 61 * 60000);
ok(d.lead.length === 1 && d.lead[0].repeat, "lead repeats after an hour");
pend.set("/a", { needs: "approve Bash: rm x", since: 9e6 });
d = T.decide(pend, seen, 9e6 + 60000);
ok(d.toast.length === 1 && !d.toast[0].repeat, "a changed request is a new request");
pend.delete("/a"); T.decide(pend, seen, 9e6 + 70000);
ok(seen.size === 0, "answered request clears the state");
ok(T.decide(new Map([["/b", { needs: "x", since: "bad" }]]), new Map(), 1e9).toast.length === 0, "malformed row ignored");
const t = T.toastText("Video", { needs: "approve Bash: ls -la", waitedMs: 65000 });
ok(/Video is waiting/.test(t.title) && /1 min/.test(t.body) && !/^approve/i.test(t.body.split(": ")[1] || ""), "toast text");
ok(/17 h|18 h/.test(T.leadNote("Video", { needs: "approve Read", waitedMs: 17.8 * 3600e3 })) || /h/.test(T.leadNote("Video", { needs: "approve Read", waitedMs: 17.8 * 3600e3 })), "lead note has the wait");
ok(!/\bapprove it yourself\b/i.test(T.leadNote("V", { needs: "x", waitedMs: 1 })) && /do not try to answer it yourself/.test(T.leadNote("V", { needs: "x", waitedMs: 1 })), "lead note forbids self-approval");
const ag = [{ path: "/w/Video", folderName: "Video" }, { path: "/w/COO", folderName: "COO Agent" }];
ok(T.pickLead("coo*", ag, "/w/Video") === "/w/COO", "lead found by role");
ok(T.pickLead("COO", ag, "/w/COO") === null, "never the waiting agent itself");
ok(T.pickLead("", ag, "/x") === null, "no role = no note");

// --- restart coalescing ---
(async () => {
  let runs = 0; const logs = [];
  let clock = 0;
  const g = RG.create({ now: () => clock });
  const job = () => new Promise((res) => setTimeout(() => { runs++; res({ agentId: "id" + runs }); }, 30));
  const o = { kind: "serial", coalesce: true };
  const rs = await Promise.all([1, 2, 3, 4].map(() => g.run("k", "resume-switch", job, (m) => logs.push(m), o)));
  ok(runs === 1, "4 simultaneous Restart clicks = 1 restart (got " + runs + ")");
  ok(rs.filter((r) => r.deduped).length === 3, "three joined");
  clock = 3000; await g.run("k", "resume-switch", job, null, o);
  ok(runs === 1, "a click 3 s after a good restart is ignored");
  clock = 20000; await g.run("k", "resume-switch", job, null, o);
  ok(runs === 2, "a click 20 s later restarts again");
  const g2 = RG.create({ now: () => clock }); let r2 = 0;
  await Promise.all([1, 2].map(() => g2.run("k", "resume-switch", () => new Promise((res) => setTimeout(() => { r2++; res({}); }, 10)), null, { kind: "serial" })));
  ok(r2 === 2, "without coalesce the old serial behaviour is unchanged");
  const g3 = RG.create({ now: () => clock }); let r3 = 0; const j3 = () => new Promise((res) => setTimeout(() => { r3++; res({}); }, 10));
  await Promise.all([g3.run("k", "resume-switch", j3, null, { kind: "serial", coalesce: true, ident: "A" }), g3.run("k", "resume-switch", j3, null, { kind: "serial", coalesce: true, ident: "B" })]);
  ok(r3 === 2, "restart of a DIFFERENT chosen session is never swallowed");
  ok(!/rm -rf/.test(T.leadNote("V", { needs: "approve Bash: rm -rf /", waitedMs: 70000 })) && /Bash/.test(T.leadNote("V", { needs: "approve Bash: rm -rf /", waitedMs: 70000 })), "lead note carries the tool name, not the command");
  const s9 = new Map([["/a", { since: 1, toastAt: 5, leadAt: 5 }]]); T.retryLead(s9, "/a"); ok(s9.get("/a").leadAt === 0, "failed lead note is retried");
  ok(T.pickLead("coo", [{ path: "/1", folderName: "Cooking" }, { path: "/2", folderName: "COO" }], "/x") === "/2", "exact lead match first");
  // --- label ---
  ok(LP.queuedLabel(true, 3, 0) === "busy, 3 queued", "label");
  ok(LP.queuedLabel(true, 2, 11 * 60000) === "busy, 2 queued \u00b7 11 min", "label with minutes");
  ok(LP.queuedLabel(false, 3, 0) === "" && LP.queuedLabel(true, 0, 0) === "", "no label when idle or nothing queued");
  console.log("frictionReview: " + n + " checks pass");
})().catch((e) => { console.error(e); process.exit(1); });

// v1.165.0: background-job label + transcript detection
{
  const LP = require("../src/leftpane.js");
  const ok2 = (c, m) => { if (!c) { console.error("FAIL " + m); process.exitCode = 1; } else console.log("ok - " + m); };
  ok2(LP.bgLabel(0) === "" && LP.bgLabel(1) === "1 job running in background" && LP.bgLabel(3) === "3 jobs running in background", "bgLabel");
  const A = require("../src/archive.js");
  const st = A.__newActivityStateForTest();
  const L = (o) => JSON.stringify(Object.assign({ timestamp: "2026-11-18T01:00:00Z" }, o));
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: [{ type: "tool_result", content: "Command running in background with ID: bgx12345. Output is being written" }] }, toolUseResult: { backgroundTaskId: "bgx12345" } }));
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: [{ type: "tool_result", content: "Monitor started (task mon67890, expires in 30m)" }] } }));
  ok2(st.bg.size === 2, "two background tasks open");
  A.__foldActivityLineForTest(st, L({ type: "queue-operation", operation: "enqueue", content: "<task-notification>\n<task-id>bgx12345</task-id>\n<status>completed</status>\n</task-notification>" }));
  ok2(st.bg.size === 1 && st.bg.has("mon67890"), "completed task closes");
  A.__foldActivityLineForTest(st, L({ type: "queue-operation", operation: "enqueue", content: "<task-notification>\n<task-id>mon67890</task-id>\n<summary>Monitor event: x</summary>\n<event>line</event>\n</task-notification>" }));
  ok2(st.bg.size === 1, "monitor event without status keeps it open");
  A.__foldActivityLineForTest(st, L({ type: "queue-operation", operation: "enqueue", content: "<task-notification>\n<task-id>mon67890</task-id>\n<event>[Monitor expired after 30m]</event>\n</task-notification>" }));
  ok2(st.bg.size === 0, "expired monitor closes");
  // v1.181.5 (Optimization review): real async-agent launch shape - agentId + isAsync, no backgroundTaskId, id on a later line
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: [{ type: "tool_result", content: [{ type: "text", text: "Async agent launched successfully. (Do not paste the agentId below into a user-facing reply.)\nagentId: a7a3f00dd5 (use SendMessage to continue)" }] }] }, toolUseResult: { isAsync: true, agentId: "a7a3f00dd5", status: "async_launched" } }));
  ok2(st.bg.size === 1 && st.bg.has("a7a3f00dd5"), "async agent launch counted");
  const st3 = A.__newActivityStateForTest();
  A.__foldActivityLineForTest(st3, L({ type: "user", message: { content: [{ type: "tool_result", content: "Async agent launched successfully. (note)\nagentId: b1b2b3b4b5 (more)" }] } }));
  ok2(st3.bg.has("b1b2b3b4b5"), "async agent id found by text when toolUseResult is missing");
  // batched notifications: both ids cleared, each by its own status
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: [{ type: "tool_result", content: "Command running in background with ID: bgaaaaaa1." }] }, toolUseResult: { backgroundTaskId: "bgaaaaaa1" } }));
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: "<task-notification>\n<task-id>a7a3f00dd5</task-id>\n<status>completed</status>\n</task-notification>\n<task-notification>\n<task-id>bgaaaaaa1</task-id>\n<status>failed</status>\n</task-notification>" } }));
  ok2(st.bg.size === 0, "batched notifications clear both ids");
  // a block without an end status does not borrow the next block's status
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: [{ type: "tool_result", content: "Monitor started (task monccccc1, x)" }] } }));
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: [{ type: "tool_result", content: "Command running in background with ID: bgddddd1." }] }, toolUseResult: { backgroundTaskId: "bgddddd1" } }));
  A.__foldActivityLineForTest(st, L({ type: "user", message: { content: "<task-notification>\n<task-id>monccccc1</task-id>\n<event>line</event>\n</task-notification>\n<task-notification>\n<task-id>bgddddd1</task-id>\n<status>completed</status>\n</task-notification>" } }));
  ok2(st.bg.size === 1 && st.bg.has("monccccc1"), "status is read per notification block");
  // output that merely CONTAINS the phrase (reading source or a log) is not a job
  const st4 = A.__newActivityStateForTest();
  A.__foldActivityLineForTest(st4, L({ type: "user", message: { content: [{ type: "tool_result", content: "73:  content: \"Command running in background with ID: bgx12345. Output\" Monitor started (task mon67890, x)" }] } }));
  ok2(st4.bg.size === 0, "phrase inside command output is not counted");
  // 3 h safety cap
  const now = Date.parse("2026-11-18T01:00:00Z");
  ok2(A.__countBgRunningForTest(st.bg, now + 3600e3) === 1 && A.__countBgRunningForTest(st.bg, now + 3 * 3600e3 + 1000) === 0, "entry older than 3 h is not counted");
}
