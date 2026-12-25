"use strict";
// Task List row actions (v1.191.5), main side: Done / Reopen / Snooze / Reply / snoozed rows hidden. tasks.py is replaced by a fake that records its arguments,
// so this needs no python. With TASKLIST_TEST_TASKS_PY set (the patched tasks.py) the same flow also runs against the real tool at the end.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const cp = require("child_process");
const L = require("../src/tasklist/tasklistLogic");

const ws = fs.mkdtempSync(path.join(os.tmpdir(), "tl-act-"));
const reports = path.join(ws, "shared_reports"); fs.mkdirSync(path.join(reports, "tasks"), { recursive: true });
const writeStore = (items) => fs.writeFileSync(path.join(reports, "tasks", "Alpha.json"), JSON.stringify({ agent: "Alpha", items, archive: [] }));
const item = (id, o) => Object.assign({ id, title: id, plain: "Plain " + id, status: "open", needsIddo: false, created: "2026-12-01T10:00:00Z" }, o || {});
writeStore([item("ask", { needsIddo: true, detail: "Which licence?" }), item("stk", { status: "blocked", progress: "waiting for the disk" }), item("snz", { snoozeUntil: "2026-12-20" }), item("old", { snoozeUntil: "2026-12-01" }), item("fin", { status: "done", closedAt: "2026-12-07T01:00:00Z" })]);

// pure rules: snoozed rows are hidden and counted, a past snooze shows again, stuck/needs rows carry their reason
const sum = L.summarize([{ agent: "Alpha", items: JSON.parse(fs.readFileSync(path.join(reports, "tasks", "Alpha.json"), "utf8")).items }], "2026-12-07T12:00:00Z");
assert.deepStrictEqual(sum.rows.map((r) => r.id).sort(), ["ask", "fin", "old", "stk"], "snoozed task hidden, expired snooze visible");
assert.strictEqual(sum.counts.snoozed, 1);
assert.strictEqual(sum.rows.find((r) => r.id === "stk").line, "waiting for the disk", "Stuck rows show their reason");
assert.strictEqual(sum.rows.find((r) => r.id === "ask").line, "Which licence?", "Needs-you rows show the detail");
assert.strictEqual(L.summarize([{ agent: "A", items: [item("x", { snoozeUntil: "garbage" })] }], "2026-12-07").rows.length, 1, "a bad snooze value is ignored");
assert.strictEqual(L.summarize([{ agent: "A", items: [item("x", { status: "done", snoozeUntil: "2099-01-01" })] }], "2026-12-07").rows.length, 1, "a finished task is never hidden");

const h = {}; const wc = { mainFrame: {}, send() {} };
const ev = { sender: wc, senderFrame: wc.mainFrame };
let runOut = "", failReply = false;
const calls = []; let delivered = [], deliverResult = { delivered: true };
const mkInit = (extra) => require("../src/tasklist/main-tasklist").init(Object.assign({
  ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }),
  cfg: (k) => (k === "sharedReports" ? reports : k === "pythonExe" ? "py" : k === "tasksTool" ? "tool" : k === "ownerName" ? "Iddo" : null),
  run: async (args) => { calls.push(args); if (failReply && args.includes("--reply")) return { ok: false, reason: "failed" }; return { ok: true, out: runOut }; }, now: () => "2026-12-07T12:00:00.000Z", watch: () => ({ close() {}, on() {} }),
}, extra || {}));
const last = () => calls[calls.length - 1];

(async () => {
  let api = mkInit({ agentPathFor: (n) => (n === "Alpha" ? "C:\\agents\\Alpha" : null), deliverToAgent: async (p, text, label) => { delivered.push({ p, text, label }); return deliverResult; } });
  assert.deepStrictEqual(await h["tasklist-done"]({ sender: {}, senderFrame: {} }, { agent: "Alpha", id: "ask" }), { ok: false, reason: "Not allowed." });
  // Done
  let r = await h["tasklist-done"](ev, { agent: "Alpha", id: "ask" });
  assert.ok(r.ok && r.was === "open"); assert.deepStrictEqual(last(), ["--agent", "Alpha", "--close", "ask", "--note", "Closed by Iddo from the Task List"]);
  assert.deepStrictEqual(r.asks, [], "no linked questions closed");
  runOut = "closed ask\nresolved 2 linked question(s): q1, q-2, ../evil\n"; r = await h["tasklist-done"](ev, { agent: "Alpha", id: "ask" }); runOut = "";
  assert.deepStrictEqual(r.asks, ["q1", "q-2"], "only safe ids of the closed questions are handed to Undo");
  assert.strictEqual((await h["tasklist-done"](ev, { agent: "Alpha", id: "fin" })).ok, false, "already finished");
  assert.strictEqual((await h["tasklist-done"](ev, { agent: "Alpha", id: "nope" })).ok, false);
  assert.strictEqual((await h["tasklist-done"](ev, { agent: "../x", id: "ask" })).ok, false);
  assert.strictEqual((await h["tasklist-done"](ev, { agent: "Alpha", id: "../x" })).ok, false);
  r = await h["tasklist-done"](ev, { agent: "Alpha", id: "stk" }); assert.strictEqual(r.was, "blocked", "the undo knows it was stuck");
  // Reopen: only a task that is really done is reopened; the store here still says open, so nothing runs
  const n0 = calls.length; assert.ok((await h["tasklist-reopen"](ev, { agent: "Alpha", id: "ask", was: "open" })).ok); assert.strictEqual(calls.length, n0, "reopen of an open task is a no-op");
  r = await h["tasklist-reopen"](ev, { agent: "Alpha", id: "fin", was: "blocked" });
  assert.ok(r.ok); assert.deepStrictEqual(calls.slice(-2), [["--agent", "Alpha", "--reopen", "fin", "--keep-started"], ["--agent", "Alpha", "--update", "fin", "--status", "blocked"]]);
  r = await h["tasklist-reopen"](ev, { agent: "Alpha", id: "fin", was: "open", asks: ["q1", "../evil", 5, "q-2"] });
  assert.ok(r.ok); assert.deepStrictEqual(calls.slice(-1)[0], ["--agent", "Alpha", "--reopen", "fin", "--keep-started", "--restore-asks", "q1,q-2"]);
  // Snooze: the day is computed here (today + 7), the renderer cannot choose one
  r = await h["tasklist-snooze"](ev, { agent: "Alpha", id: "ask" }); assert.ok(r.ok && r.until === "2026-12-14");
  assert.deepStrictEqual(last(), ["--agent", "Alpha", "--snooze", "ask", "--until", "2026-12-14"]);
  assert.strictEqual((await h["tasklist-snooze"](ev, { agent: "Alpha", id: "ask", days: "7; rm" })).ok, false);
  assert.strictEqual((await h["tasklist-snooze"](ev, { agent: "Alpha", id: "ask", days: 9999 })).ok, false);
  assert.ok((await h["tasklist-unsnooze"](ev, { agent: "Alpha", id: "snz" })).ok); assert.deepStrictEqual(last(), ["--agent", "Alpha", "--unsnooze", "snz"]);
  // Reply: delivered to the agent first, then saved as a note (--reply clears needs-Iddo)
  assert.strictEqual((await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "   " })).ok, false, "empty reply refused");
  const n1 = calls.length; delivered = [];
  r = await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "Use the MIT licence" });
  assert.deepStrictEqual(r, { ok: true, sent: true, noteSaved: true });
  assert.strictEqual(delivered.length, 1); assert.strictEqual(delivered[0].p, "C:\\agents\\Alpha");
  assert.ok(delivered[0].text.includes("Use the MIT licence") && delivered[0].text.includes("Plain ask") && delivered[0].text.includes("(id ask)"));
  assert.deepStrictEqual(calls.slice(n1), [["--agent", "Alpha", "--reply", "ask", "--note", "Use the MIT licence"]]);
  // a failed delivery records nothing and keeps the task needing Iddo
  const n2 = calls.length; deliverResult = { delivered: false }; r = await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "again" });
  assert.strictEqual(r.ok, false); assert.strictEqual(calls.length, n2, "nothing saved after a failed delivery");
  deliverResult = { delivered: false, via: "channel" }; r = await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "queued" });
  assert.ok(r.ok && r.sent, "handed over but not yet confirmed counts as sent (same as My Daily decisions)");
  deliverResult = { dry: true }; assert.strictEqual((await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "x" })).ok, false, "test mode sends nothing");
  // delivered but the note could not be saved: the answer says so
  deliverResult = { delivered: true }; failReply = true; r = await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "lost note" }); failReply = false;
  assert.deepStrictEqual(r, { ok: true, sent: true, noteSaved: false });
  // no delivery function (standalone app): note only, and the answer says so
  api.stop(); api = mkInit();
  r = await h["tasklist-reply"](ev, { agent: "Alpha", id: "ask", text: "note only" }); assert.deepStrictEqual(r, { ok: true, sent: false, noteSaved: true });
  api.stop();

  // the same row actions against the REAL (patched) tasks.py, when given
  const tool = process.env.TASKLIST_TEST_TASKS_PY;
  if (tool && fs.existsSync(tool)) {
    const ws2 = fs.mkdtempSync(path.join(os.tmpdir(), "tl-act2-")); fs.mkdirSync(path.join(ws2, "Alpha"));
    const qdir = path.join(ws2, "_asks"); fs.mkdirSync(path.join(qdir, "answered"), { recursive: true });
    fs.writeFileSync(path.join(qdir, "qa1.json"), JSON.stringify({ id: "qa1", agent: "Alpha", question: "?", task: "q" }));
    const env = Object.assign({}, process.env, { WS_WORKSPACE_ROOT: ws2, OPEN_QUESTIONS_DIR: qdir });
    const sh = (a) => cp.spawnSync(process.env.TASKLIST_TEST_PY || "python", [tool].concat(a), { env, encoding: "utf8" });
    sh(["--agent", "Alpha", "--add", "Q", "--plain", "Question", "--set-needs-iddo", "yes"]); sh(["--agent", "Alpha", "--start", "q"]);
    const reports2 = (() => { const f = []; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name === "Alpha.json") f.push(path.dirname(p)); } }; walk(ws2); return f[0]; })();
    const reportsRoot = path.dirname(reports2);
    const api2 = require("../src/tasklist/main-tasklist").init({
      ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }),
      cfg: (k) => (k === "sharedReports" ? reportsRoot : k === "pythonExe" ? "py" : k === "tasksTool" ? tool : null),
      run: async (args) => { const x = sh(args); return x.status === 0 ? { ok: true, out: x.stdout } : { ok: false, reason: "failed" }; }, now: () => new Date().toISOString(), watch: () => ({ close() {}, on() {} }),
    });
    const st = () => JSON.parse(fs.readFileSync(path.join(reports2, "Alpha.json"), "utf8")).items[0];
    const dn = await h["tasklist-done"](ev, { agent: "Alpha", id: "q" }); assert.ok(dn.ok); assert.strictEqual(st().status, "done");
    assert.deepStrictEqual(dn.asks, ["qa1"]); assert.ok(fs.existsSync(path.join(qdir, "answered", "qa1.json")) && !fs.existsSync(path.join(qdir, "qa1.json")), "Done closed the linked question");
    assert.ok((await h["tasklist-reopen"](ev, { agent: "Alpha", id: "q", was: "open", asks: dn.asks })).ok);
    assert.ok(fs.existsSync(path.join(qdir, "qa1.json")), "Undo of Done put the question back"); assert.ok(st().status === "open" && st().startedAt, "undo of Done keeps startedAt");
    const sn = await h["tasklist-snooze"](ev, { agent: "Alpha", id: "q" }); assert.ok(sn.ok && st().snoozeUntil === sn.until);
    assert.ok((await h["tasklist-load"](ev, {})).rows.length === 0, "a snoozed task is gone from the list"); assert.strictEqual((await h["tasklist-load"](ev, {})).counts.snoozed, 1);
    assert.ok((await h["tasklist-unsnooze"](ev, { agent: "Alpha", id: "q" })).ok); assert.strictEqual((await h["tasklist-load"](ev, {})).rows.length, 1);
    assert.ok((await h["tasklist-reply"](ev, { agent: "Alpha", id: "q", text: "go ahead" })).ok);
    assert.ok(st().needsIddo === false && st().notes[0].text === "go ahead", "reply saved as a note and needs-Iddo cleared");
    api2.stop(); fs.rmSync(ws2, { recursive: true, force: true });
    console.log("tasklistActions.test.js: real tasks.py section passed");
  }
  console.log("tasklistActions.test.js: passed");
})().catch((e) => { console.error("tasklistActions.test.js FAILED: " + e.stack); process.exit(1); }).finally(() => { try { fs.rmSync(ws, { recursive: true, force: true }); } catch (e) { /* none */ } });
