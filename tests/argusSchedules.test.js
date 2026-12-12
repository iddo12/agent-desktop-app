// node tests/argusSchedules.test.js - ARGUS "Scheduled" tab (v1.192.0): snapshot loader, collector run, IPC guard, wiring.
"use strict";
const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const S = require("../src/schedules/service");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adsched-"));
const write = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, body); return f; };
const row = (o) => Object.assign({ source: "windows", group: "repeats", name: "T", schedule: "daily 08:00", last: "2026-12-05T08:00:00" }, o);
const good = {
  schema: S.SCHEMA, at: "2026-12-05T19:00:00", counts: { windows: 2, missing: 1, new: 0, failed: 0, other: 0 }, prev: { windows: 3, at: "2026-12-04T19:00:00" },
  baselineTracked: 3, notCovered: ["NAS"], sources: [{ id: "windows", label: "W", count: 2, ok: true }, { id: "evil", label: "x" }],
  rows: [row({ name: "a\u0007\u202eb", last: "yesterday", status: "weird", group: "nope", extra: "dropped", bad: "yes" }), row({ name: "gone", status: "missing", bad: true }),
    row({ source: "ssh", name: "x" }), row({ name: "" }), null, 5],
};

(async () => {
  // loader
  const r = await S.load({ file: write("good.json", "\ufeff" + JSON.stringify(good)) });
  assert.ok(r.ok);
  assert.deepStrictEqual(r.data.rows.map((x) => x.name), ["a b", "gone"], "unknown source, empty name and junk dropped; control characters stripped");
  assert.strictEqual(r.data.rows[0].last, null);
  assert.strictEqual(r.data.rows[0].status, "");
  assert.strictEqual(r.data.rows[0].group, "other");
  assert.strictEqual(r.data.rows[0].bad, false);
  assert.strictEqual(r.data.rows[0].extra, undefined);
  assert.strictEqual(r.data.prev.windows, 3);
  assert.deepStrictEqual(r.data.sources.map((s) => s.id), ["windows"]);
  assert.strictEqual((await S.load(null)).reason, "needs-setup");
  assert.strictEqual((await S.load({ file: path.join(tmp, "no.json") })).reason, "missing");
  assert.strictEqual((await S.load({ file: write("bad.json", "{nope") })).reason, "unreadable");
  assert.strictEqual((await S.load({ file: write("schema.json", JSON.stringify({ schema: "other", rows: [] })) })).reason, "unreadable");
  assert.strictEqual((await S.load({ file: write("big.json", "x".repeat(S.MAX_BYTES + 1)) })).reason, "unreadable");
  assert.strictEqual((await S.load({ file: tmp })).ok, false);

  // collector: fixed arguments, one at a time, never in test mode, failures reported
  const script = write("collector.py", "");
  const ctx = { file: path.join(tmp, "out.json"), script, python: "py-x" };
  const calls = [];
  let finish;
  const exec = (cmd, args, opts, cb) => { calls.push({ cmd, args, opts }); finish = cb; };
  const a = S.collect(ctx, { execFile: exec }), b = S.collect(ctx, { execFile: exec });
  assert.strictEqual(a, b, "a second request waits for the first");
  while (!finish) await new Promise((res) => setTimeout(res, 5));
  finish(null);
  assert.deepStrictEqual(await a, { ok: true });
  assert.strictEqual(calls.length, 1);
  assert.deepStrictEqual(calls[0].args, ["-I", "-X", "utf8", script, "--out", ctx.file]);
  assert.strictEqual(calls[0].cmd, "py-x");
  assert.ok(calls[0].opts.timeout > 0 && calls[0].opts.windowsHide === true);
  const failed = await S.collect(ctx, { execFile: (c, x, o, cb) => cb(Object.assign(new Error("x"), { killed: true })) });
  assert.ok(!failed.ok && /too long/.test(failed.error));
  assert.ok(!(await S.collect(ctx, { execFile: () => { throw new Error("boom"); } })).ok);
  assert.ok(!(await S.collect({ file: ctx.file, script: path.join(tmp, "absent.py") }, { execFile: exec })).ok);
  assert.ok(!(await S.collect({ file: ctx.file, script: null }, { execFile: exec })).ok);
  assert.ok(/test mode/.test((await S.collect(ctx, { execFile: exec, flowsEnabled: () => false })).error));
  assert.strictEqual(calls.length, 1);

  // the app's own timers
  const own = S.appRows([{ name: "A", ms: 30000, what: "w" }, { name: "B", ms: 15 * 60000 }, { name: "C", ms: 12 * 3600000, state: "switched off" }, { name: "none", ms: 0 }]);
  assert.deepStrictEqual(own.map((x) => x.schedule), ["every 30 s", "every 15 min", "every 12 h"]);
  assert.strictEqual(own[2].state, "switched off");

  // IPC: two channels, main window only, no renderer argument reaches anything
  const handlers = {};
  const wc = { mainFrame: {} };
  require("../src/schedules/main-schedules").init({ ipcMain: { handle: (n, f) => { handlers[n] = f; } }, getMainWindow: () => ({ webContents: wc }),
    context: () => ({ file: path.join(tmp, "good.json"), script: null }), timers: () => [{ name: "A", ms: 1000 }], flowsEnabled: () => false, disabled: () => false });
  assert.deepStrictEqual(Object.keys(handlers).sort(), ["schedules-load", "schedules-refresh"]);
  const mine = { sender: wc, senderFrame: wc.mainFrame };
  const loaded = await handlers["schedules-load"](mine, { file: "C:/other" });
  assert.ok(loaded.ok && loaded.app.length === 1 && loaded.canRefresh === false && loaded.run === null);
  assert.strictEqual((await handlers["schedules-load"]({ sender: {} })).ok, false);
  assert.strictEqual((await handlers["schedules-refresh"]({ sender: wc, senderFrame: {} })).ok, false);
  const again = await handlers["schedules-refresh"](mine);
  assert.ok(again.ok && !again.run.ok, "no collector: the saved list is still returned");

  // wiring and the read-only promise
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const service = read("src/schedules/service.js") + read("src/schedules/main-schedules.js");
  assert.ok(!/(execFileSync|execSync|spawnSync|readFileSync|statSync|existsSync)\s*\(/.test(service), "nothing synchronous in the main process");
  assert.ok(!/ScheduledTask|schtasks/i.test(service + read("src/renderer/argus-schedules.js")), "the app itself never touches a task");
  assert.ok(/schedulesLoad: \(\) => ipcRenderer\.invoke\("schedules-load"\)/.test(read("src/preload.js")));
  assert.ok(/schedules\/main-schedules/.test(read("src/main.js")));
  const html = read("src/renderer/index.html");
  assert.ok(html.indexOf("argus-schedules.js") < html.indexOf('src="argus.js"'));
  assert.ok(html.includes("styles-argus-schedules.css"));
  assert.ok(!/innerHTML/.test(read("src/renderer/argus-schedules.js")));

  // where the files are: from configuration; a sandbox never runs a collector that was not named explicitly
  const { createAppConfig } = require("../src/appConfig");
  const ws = path.join(tmp, "ws");
  const tool = path.join(ws, "Guard", "Tools", "TaskInventory");
  fs.mkdirSync(tool, { recursive: true });
  fs.mkdirSync(path.join(ws, "shared_reports"));
  fs.writeFileSync(path.join(tool, "schedule_inventory.py"), "");
  const cfg = createAppConfig({ userDataDir: path.join(tmp, "ud"), env: {}, documentsDir: tmp });
  assert.strictEqual(cfg.get("scheduleInventoryScript"), null);
  assert.ok(cfg.setMany({ workspaceRoot: ws, agentsRoot: ws, sharedReports: path.join(ws, "shared_reports"), roleSecurity: "Guard" }).ok);
  assert.strictEqual(cfg.get("scheduleInventoryScript"), path.join(tool, "schedule_inventory.py"));
  assert.strictEqual(cfg.get("scheduleInventoryFile") || cfg.path("sharedReports", "schedules", "inventory.json"), path.join(ws, "shared_reports", "schedules", "inventory.json"));
  const guard = { isTestMode: () => true, workspaceDir: () => path.join(tmp, "sand"), explicit: () => false };
  const sandbox = require("../src/featureCtx").create({ cfg, guard, env: {} }).schedules();
  assert.strictEqual(sandbox.script, null);
  assert.strictEqual(sandbox.file, path.join(tmp, "sand", "schedules", "inventory.json"));
  const live = require("../src/featureCtx").create({ cfg, guard: { isTestMode: () => false }, env: {} }).schedules();
  assert.strictEqual(live.script, path.join(tool, "schedule_inventory.py"));

  fs.rmSync(tmp, { recursive: true, force: true });
  console.log("argusSchedules: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
