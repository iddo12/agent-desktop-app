// node tests/replyAck.test.js - v1.180.0: pending notes get a reply id; ack state read from the agent's notes file; thread shows it.
"use strict";
require("./helpers/tmpCleanup");
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const RA = require("../src/research/replyAck"), W = require("../src/research/write");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "replyack-")), rd = path.join(root, "r"); fs.mkdirSync(rd); fs.mkdirSync(path.join(root, "Hid Agent"));
const w = W.createWriter({ owner: "Iddo", researchDir: rd, root, now: () => Date.parse("2026-11-30T10:00:00"), findRef: () => ({ title: "T" }), resolveAgent: (a) => path.join(root, a), isRunning: () => true, isHidden: () => true, deliver: async () => ({ delivered: true }), classify: () => ({ delivery: "sent" }) });
let res;
(async () => {
  res = await w.write({ week: "2026-W48", agent: "Hid Agent", findingId: "rec:x", text: "do it" });
  ok("hidden agent gets a pending note with an id", () => { assert.strictEqual(res.delivery, "pending"); assert(RA.ID_RX.test(res.noteId)); });
  const f = path.join(root, res.file);
  ok("note file carries marker + ack instruction", () => { const t = fs.readFileSync(f, "utf8"); assert(t.includes(RA.markerLine(res.noteId))); assert(t.includes("reply_ack.py answered " + res.noteId)); });
  ok("log line has noteId", () => { const l = JSON.parse(fs.readFileSync(path.join(rd, "_writes.jsonl"), "utf8").trim().split("\n").pop()); assert.strictEqual(l.noteId, res.noteId); });
  ok("state unread -> read -> answered", () => {
    let t = fs.readFileSync(f, "utf8");
    assert.strictEqual(RA.ackFor(t, res.noteId).state, "unread");
    assert.strictEqual(RA.unanswered(t).length, 1);
    t = t.replace(RA.markerLine(res.noteId), RA.markerLine(res.noteId) + "\n> READ 2026-11-30 by A");
    assert.strictEqual(RA.ackFor(t, res.noteId).state, "read");
    t += "\n> ANSWERED 2026-11-30 by A: fixed\n";
    const a = RA.ackFor(t, res.noteId); assert.strictEqual(a.state, "answered"); assert(/fixed/.test(a.detail));
    assert.strictEqual(RA.unanswered(t).length, 0);
  });
  ok("answered line of another block does not leak", () => {
    const t = "## 2026-11-30 10:00 - from Iddo via My Research (x)\n" + RA.markerLine("rw-202611301000-aaaaaa") + "\n\n## 2026-11-30 11:00 - from Iddo via My Research (y)\n" + RA.markerLine("rw-202611301100-bbbbbb") + "\n> ANSWERED 2026-11-30 d\n";
    assert.strictEqual(RA.ackFor(t, "rw-202611301000-aaaaaa").state, "unread"); assert.strictEqual(RA.ackFor(t, "rw-202611301100-bbbbbb").state, "answered");
    assert.strictEqual(RA.ackFor(t, "rw-000000000000-cccccc").state, "missing"); assert.strictEqual(RA.ackFor(t, "../x").state, "missing");
  });
  ok("owner's own quoted lines never count as READ / ANSWERED", () => {
    const id = "rw-202611301000-aaaaaa";
    const t = ["## 2026-11-30 10:00 - from Iddo via My Research (x)", RA.markerLine(id), "", "> Read the PDF first", "> Answered already? no", "> ANSWERED maybe", ""].join("\n");
    assert.strictEqual(RA.ackFor(t, id).state, "unread");
  });
  ok("renderer shows ack states", () => { const s = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "research.js"), "utf8"); assert(/answered by/.test(s) && /not read yet/.test(s)); });
  console.log(n + " passed");
})().catch((e) => { console.error(e); process.exit(1); });
