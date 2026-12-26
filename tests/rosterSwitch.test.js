"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const rs = require("../src/rosterSwitch");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosterSwitch-")), log = path.join(dir, "decisions.jsonl");

(async () => {
  // nothing there yet: ON (no OFF file), nulls, no throw
  let s = rs.status(dir, log);
  assert.strictEqual(s.on, true); assert.strictEqual(s.cap, null); assert.deepStrictEqual(s.held, []); assert.strictEqual(s.last, null);
  assert.deepStrictEqual(rs.readLog(log, 10), []);

  // switch off / on is one file
  assert.strictEqual(rs.setOn(dir, false), false); assert.ok(fs.existsSync(path.join(dir, "OFF"))); assert.strictEqual(rs.status(dir, log).on, false);
  assert.strictEqual(rs.setOn(dir, true), true); assert.ok(!fs.existsSync(path.join(dir, "OFF")));
  assert.strictEqual(rs.setOn(dir, true), true); // already on: no error

  // slots + newest good decision line (a torn last line is skipped); the dispatcher writes "ts"
  fs.writeFileSync(path.join(dir, "slots.json"), JSON.stringify({ cap: 2, held: ["A"], free: 1 }));
  fs.writeFileSync(log, JSON.stringify({ ts: "t1", agent: "A", decision: "woke", reason: "ok" }) + "\n{torn");
  s = rs.status(dir, log);
  assert.strictEqual(s.cap, 2); assert.deepStrictEqual(s.held, ["A"]); assert.strictEqual(s.free, 1); assert.strictEqual(s.last.decision, "woke"); assert.strictEqual(s.last.at, "t1");
  fs.writeFileSync(log, JSON.stringify({ at: "old", agent: "A", decision: "woke" }) + "\n");
  assert.strictEqual(rs.status(dir, log).last.at, "old", "legacy 'at' still accepted");

  // readLog: newest first, torn/foreign lines skipped, capped
  const now = Date.now(), iso = (msAgo) => new Date(now - msAgo).toISOString(), H = 3600 * 1000;
  const rows = [
    { ts: iso(30 * H), agent: "Old Agent", decision: "woke", reason: "r", tasks: [1] },
    { ts: iso(2 * H), agent: "Security", decision: "woke", reason: "open task", tasks: ["t1", "t2"] },
    { ts: iso(1 * H), agent: "Optimization", decision: "released", reason: "done" },
    { ts: iso(30 * 60000), agent: "Security", decision: "skipped", reason: "x".repeat(500) },
  ];
  fs.writeFileSync(log, rows.map((r) => JSON.stringify(r)).join("\n") + "\n{torn\n" + JSON.stringify({ nothing: 1 }) + "\n");
  const rl = rs.readLog(log, 30);
  assert.strictEqual(rl.length, 4); assert.strictEqual(rl[0].decision, "skipped"); assert.strictEqual(rl[0].reason.length, 200); assert.deepStrictEqual(rl[2].tasks, ["t1", "t2"]);
  assert.strictEqual(rs.readLog(log, 2).length, 2);

  // agentRows: woken = newest woke/released row is woke and under 24 h; match by folder or display name
  const ag = rs.agentRows([{ folder: "Security", display: "Security Agent" }, { folder: "Optimization", display: "Optimization" }, { folder: "Old Agent", display: "Old Agent" }, { folder: "Nobody", display: "Nobody" }], log, now);
  const by = Object.fromEntries(ag.map((a) => [a.folder, a]));
  assert.strictEqual(by.Security.wokenByRoster, true); assert.ok(/holds a slot/.test(by.Security.state)); assert.strictEqual(by.Security.last.decision, "skipped");
  assert.strictEqual(by.Optimization.wokenByRoster, false); assert.strictEqual(by.Optimization.state, "released");
  assert.strictEqual(by["Old Agent"].wokenByRoster, false, "woke over 24 h ago is not held");
  assert.strictEqual(by.Nobody.state, "no Roster slot"); assert.strictEqual(by.Nobody.last, null);

  // buildNote: empty, too long, fixed UNSEALED line always present
  assert.strictEqual(rs.buildNote("  \n ", "Iddo").ok, false);
  assert.strictEqual(rs.buildNote(null, "Iddo").ok, false);
  assert.strictEqual(rs.buildNote("x".repeat(1501), "Iddo").ok, false);
  const bn = rs.buildNote("do the thing\r\nplease", "Iddo");
  assert.ok(bn.ok && bn.text.startsWith("[Roster note from Iddo]\ndo the thing\nplease") && bn.text.endsWith(rs.SEAL_LINE) && /UNSEALED/.test(bn.text));
  assert.ok(rs.buildNote("x".repeat(1500), "").ok);

  // IPC: only booleans accepted; the handlers never take a limit
  const h = {}; let main = true; const sent = [];
  const deps = { ipcMain: { handle: (n, f) => { h[n] = f; } }, root: path.join(dir, "x"), decisionsLog: log, isMain: () => main,
    agents: () => [{ folder: "Security", display: "Security Agent" }], deliver: async (a, t) => { sent.push([a, t]); return { ok: true }; }, owner: () => "Iddo" };
  rs.register(deps);
  assert.deepStrictEqual(Object.keys(h).sort(), ["roster-note", "roster-set", "roster-status", "roster-view"]);
  assert.strictEqual(h["roster-set"]({}, "yes").ok, false);
  assert.strictEqual(h["roster-set"]({}, 1).ok, false);
  assert.deepStrictEqual(h["roster-set"]({}, false), { ok: true, on: false });
  assert.strictEqual((await h["roster-status"]()).on, false);
  assert.deepStrictEqual(h["roster-set"]({}, true), { ok: true, on: true });
  const v = await h["roster-view"]({}); assert.ok(v.ok && v.agents.length === 1 && v.recent.length === 4 && v.status.on === true);

  // roster-note: unknown agent refused, empty refused, delivered text is wrapped
  assert.strictEqual((await h["roster-note"]({}, { agent: "Nope", text: "hi" })).ok, false);
  assert.strictEqual((await h["roster-note"]({}, { agent: "Security", text: "" })).ok, false);
  assert.strictEqual((await h["roster-note"]({}, null)).ok, false);
  assert.strictEqual(sent.length, 0);
  assert.deepStrictEqual(await h["roster-note"]({}, { agent: "Security", text: "hello" }), { ok: true });
  assert.strictEqual(sent.length, 1); assert.strictEqual(sent[0][0], "Security"); assert.ok(sent[0][1].includes("hello") && sent[0][1].endsWith(rs.SEAL_LINE));

  // a delivery that fails or throws gives a plain error
  const h2 = {}; rs.register({ ...deps, ipcMain: { handle: (n, f) => { h2[n] = f; } }, deliver: async () => { throw new Error("boom"); } });
  assert.strictEqual((await h2["roster-note"]({}, { agent: "Security", text: "hi" })).ok, false);

  // not the main window: set, view and note are all refused and change nothing
  main = false;
  assert.strictEqual(h["roster-set"]({}, false).ok, false); assert.ok(!fs.existsSync(path.join(dir, "x", "shared_state", "fleet_scheduler", "OFF")));
  assert.strictEqual((await h["roster-view"]({})).ok, false);
  assert.strictEqual((await h["roster-note"]({}, { agent: "Security", text: "hello" })).ok, false); assert.strictEqual(sent.length, 1);

  fs.rmSync(dir, { recursive: true, force: true });
  console.log("rosterSwitch.test.js: all passed");
})().catch((e) => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (x) { /* ignore */ } console.error(e); process.exit(1); });
