// Job Costs loader + IPC guard (v1.180.0).
"use strict";
const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const J = require("../src/jobCostsData");
let n = 0; const t = (name, fn) => { fn(); n++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jc-"));
const good = {
  schema: "job-costs/1", generated: "2026-11-27T02:10:56.269Z", window: { since: "2026-09-26", until: "2026-11-27", weeks: 8.7 },
  unit: "% of one 7-day limit", totals: { pctOfWeek: 704.7, attributedPct: 35.7 }, unattributedPctOfWeek: 453.2, method: "Local script.\u0007",
  projects: [{ name: "Boxes", kind: "tool build", pctOfWeek: 31, sessions: 28, helperSessions: 46, activeDays: 9, calendarDays: 8, firstDay: "2026-11-09", lastDay: "2026-11-17", topAgents: [{ agent: "Security", pctOfWeek: 29.8 }, { agent: "A", pctOfWeek: 1 }, { agent: "B", pctOfWeek: 1 }, { agent: "C", pctOfWeek: 1 }], note: null },
    { name: "Agent Desktop", pctOfWeek: 116.6, sessions: 162, firstDay: "bad", note: "started before the data window" }, { name: "" }, null, "x"],
  jobTypes: [{ job: "Legal document", deliverables: 37, avgPctOfWeekEach: 0.306, totalPctOfWeek: 11.3 }, { job: "Software build (SE)", deliverables: 72, avgPctOfWeekEach: 0.693, totalPctOfWeek: 49.9, agents: ["Software Engineering Agent"] }, { job: "Bad", avgPctOfWeekEach: -5 }, { job: "Inf", avgPctOfWeekEach: "Infinity" }],
};
const write = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, body); return f; };

t("good file: cleaned, sorted, capped", () => {
  const r = J.load(write("good.json", "﻿" + JSON.stringify(good)));
  assert.ok(r.ok);
  assert.deepStrictEqual(r.data.projects.map((p) => p.name), ["Agent Desktop", "Boxes"], "sorted by cost, empty/invalid dropped");
  assert.strictEqual(r.data.projects[0].firstDay, "", "bad day dropped");
  assert.strictEqual(r.data.projects[0].note, "started before the data window");
  assert.strictEqual(r.data.projects[1].topAgents.length, 3, "top 3 agents only");
  assert.deepStrictEqual(r.data.jobTypes.map((j) => j.job), ["Software build (SE)", "Legal document", "Bad", "Inf"]);
  assert.strictEqual(r.data.jobTypes[2].avgPctOfWeekEach, 0, "negative -> 0");
  assert.strictEqual(r.data.jobTypes[3].avgPctOfWeekEach, 0, "non-finite -> 0");
  assert.ok(!/\u0007/.test(r.data.method), "control chars stripped");
  assert.strictEqual(r.data.window.weeks, 8.7);
});
t("reasons: needs-setup, missing, unreadable, wrong schema, too big", () => {
  assert.strictEqual(J.load(null).reason, "needs-setup");
  assert.strictEqual(J.load(path.join(tmp, "nope.json")).reason, "missing");
  assert.strictEqual(J.load(write("bad.json", "{not json")).reason, "unreadable");
  assert.strictEqual(J.load(write("schema.json", JSON.stringify({ schema: "other/1" }))).reason, "unreadable");
  assert.strictEqual(J.load(write("arr.json", "[]")).reason, "unreadable");
  assert.strictEqual(J.load(tmp).reason, "unreadable", "a folder is not a file");
  assert.strictEqual(J.load(write("big.json", " ".repeat(J.MAX_FILE + 1))).reason, "too-big");
});
t("IPC: only the main window may load", async () => {
  const handlers = {}; const wc = { mainFrame: {} }; const win = { webContents: wc, isDestroyed: () => false };
  const f = write("ipc.json", JSON.stringify(good));
  require("../src/jobCostsMain").init({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, getMainWindow: () => win, cfg: { isReady: () => true, get: () => f }, disabled: () => false });
  return Promise.all([
    handlers["jobcosts-load"]({ sender: {} }).then((r) => assert.strictEqual(r.ok, false)),
    handlers["jobcosts-load"]({ sender: wc, senderFrame: wc.mainFrame }).then((r) => assert.ok(r.ok && r.data.projects.length === 2)),
  ]).then(() => console.log("jobCosts IPC ok"));
});
fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
console.log("jobCosts.test.js: " + n + " groups passed");
