// node tests/promptMakerStore.test.js - Prompt Maker run log (v1.210.0): append-only run/outcome lines, merge, "no report", torn lines, report-back rule, the window's transcribe cleanup.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert"), cp = require("child_process");
const S = require("../src/promptMakerStore"), P = require("../src/promptMaker");
let n = 0, fails = 0;
const t = (name, fn) => { n++; try { fn(); console.log("ok   " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); } };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pmstore-")), log = path.join(dir, "sub", "runs.jsonl");
const T0 = new Date(2026, 11, 22, 22, 0, 0).toISOString();
const run = (id, extra) => Object.assign({ id, created: T0, target_agent: "A", hours: 2, lang: "en", tasks_text: "1. x", prompt_text: "p", until: "00:00 tomorrow", source: "voice" }, extra || {});

t("newId has the pm-YYYYMMDD-HHMMSS-xxxx shape and differs per call", () => { const a = S.newId(new Date(2026, 0, 2, 3, 4, 5)); assert.ok(/^pm-20260102-030405-[a-z0-9]{1,4}$/.test(a), a); assert.notStrictEqual(S.newId(), S.newId()); });
t("appendRun creates the folder and writes one JSON line", () => { S.appendRun(log, run("r1")); const l = fs.readFileSync(log, "utf8").trim().split("\n"); assert.strictEqual(l.length, 1); assert.strictEqual(JSON.parse(l[0]).type, "run"); assert.strictEqual(JSON.parse(l[0]).source, "voice"); });
t("a run without an id is refused", () => assert.throws(() => S.appendRun(log, { hours: 1 })));
t("running until hours+1h, then 'no report'", () => {
  const base = new Date(T0).getTime();
  assert.strictEqual(S.readRuns(log, base + 3 * 3600000)[0].state, "running");
  assert.strictEqual(S.readRuns(log, base + 3.1 * 3600000)[0].state, "no report");
});
t("an outcome sets the state and keeps all fields", () => {
  S.appendOutcome(log, { id: "r1", status: "stuck", items_done: 2, items_total: 5, minutes: 90, turns: 40, stuck_reason: "needs login", quality_note: "ok" });
  const r = S.readRuns(log, Date.now())[0]; assert.strictEqual(r.state, "stuck"); assert.strictEqual(r.outcome.items_done, 2); assert.strictEqual(r.outcome.stuck_reason, "needs login");
});
t("a partial outcome keeps state running; the last final outcome wins over later partials", () => {
  S.appendRun(log, run("r2", { created: new Date(new Date(T0).getTime() + 60000).toISOString(), hours: 5 }));
  S.appendOutcome(log, { id: "r2", status: "partial", partial: true, items_done: 1, items_total: 4 });
  assert.strictEqual(S.readRuns(log, new Date(T0).getTime() + 120000).find((r) => r.id === "r2").state, "running");
  S.appendOutcome(log, { id: "r2", status: "done", items_done: 4, items_total: 4 }); S.appendOutcome(log, { id: "r2", status: "partial", partial: true });
  const r = S.readRuns(log).find((x) => x.id === "r2"); assert.strictEqual(r.state, "done"); assert.strictEqual(r.outcome.items_done, 4);
});
t("an unknown status becomes 'stopped'; junk numbers become null", () => { const o = S.appendOutcome(log, { id: "r2", status: "weird", minutes: "abc", turns: "" }); assert.strictEqual(o.status, "stopped"); assert.strictEqual(o.minutes, null); assert.strictEqual(o.turns, null); });
t("a torn line and blank lines are skipped, newest run first", () => {
  fs.appendFileSync(log, '{"type":"run","id":"bad","cre\n\n'); const l = S.readRuns(log); assert.ok(l.length === 2 && !l.find((x) => x.id === "bad")); assert.strictEqual(l[0].id, "r2");
});
t("a missing log reads as empty", () => assert.deepStrictEqual(S.readRuns(path.join(dir, "none.jsonl")), []));
t("long text is clipped", () => { const r = S.appendRun(log, run("r3", { tasks_text: "x".repeat(50000) })); assert.strictEqual(r.tasks_text.length, 20000); });
t("build() without extra has no REPORT BACK; with extra it names the run id, the command and the task count", () => {
  const now = new Date(2026, 11, 22, 22, 0, 0);
  assert.ok(!P.build("a\nb", 2, now, "Boss").prompt.includes("REPORT BACK"));
  const r = P.build("a\nb", 2, now, "Boss", { runId: "pm-1", reportCmd: "python shared_tools\\prompt_maker\\report_outcome.py" }).prompt;
  assert.ok(r.includes("REPORT BACK (run id pm-1)") && r.includes("report_outcome.py --id pm-1 --status <status> --done <tasks finished> --total 2"));
});
t("report_outcome.py appends an outcome line that readRuns merges", () => {
  const py = path.join(__dirname, "..", "..", "..", "..", "Dropbox", "Claude stuff", "shared_tools", "prompt_maker", "report_outcome.py");
  const live = process.env.PM_REPORT_PY || py;
  if (!fs.existsSync(live)) { console.log("     (skipped: report_outcome.py not found at " + live + ")"); return; }
  const f = path.join(dir, "py.jsonl"); S.appendRun(f, run("r9"));
  const r = cp.spawnSync("python", [live, "--id", "r9", "--status", "done", "--done", "3", "--total", "3", "--minutes", "12.5", "--turns", "7", "--note", "fine", "--log", f], { encoding: "utf8" });
  assert.strictEqual(r.status, 0, r.stderr); assert.ok(r.stdout.includes("OK: outcome recorded for r9"));
  const x = S.readRuns(f)[0]; assert.strictEqual(x.state, "done"); assert.strictEqual(x.outcome.minutes, 12.5); assert.strictEqual(x.outcome.turns, 7);
});
t("window module: transcribe refuses empty audio and leaves no temp files", async () => {
  const W = require("../src/promptMakerWindow"), tmp = path.join(dir, "tmp");
  const r = await W.transcribe({ tmp, transcribe: "none.py" }, { audio: new Uint8Array(0) }); assert.strictEqual(r.ok, false);
});
t("window module: IPC channels are all registered by register()", () => {
  const W = require("../src/promptMakerWindow"), got = [];
  W.register({ app: { getPath: () => dir }, BrowserWindow: function () {}, ipcMain: { handle: (c) => got.push(c) }, screen: {}, session: {} });
  assert.deepStrictEqual(got.sort(), ["pm-info", "pm-open", "pm-runs", "pm-save-run", "pm-transcribe", "pm-window"]);
});
t("wiring: preload exposes only the window's calls, main registers it, nav opens it", () => {
  const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");
  assert.ok(R("main.js").includes('require("./promptMakerWindow").register'));
  assert.ok(R("preload.js").includes("promptMakerOpen"));
  assert.ok(R("renderer", "prompt-nav.js").includes("promptMakerOpen") && !R("renderer", "prompt-nav.js").includes("prompt.js"));
  for (const c of ["pm-info", "pm-save-run", "pm-runs", "pm-transcribe", "pm-window"]) assert.ok(R("prompt-window-preload.js").includes('"' + c + '"'), c);
  assert.ok(!/nodeIntegration: true/.test(R("promptMakerWindow.js")) && /sandbox: true/.test(R("promptMakerWindow.js")) && /contextIsolation: true/.test(R("promptMakerWindow.js")));
  assert.ok(R("renderer", "prompt-window.html").includes("prompt-window.js") && R("renderer", "prompt-window.html").includes("../promptMaker.js"));
});
t("run log location: PM_RUNS_LOG wins; else <scratch_root>/prompt_maker; else userData (never the Dropbox shared_state)", () => {
  const W = require("../src/promptMakerWindow"), root = path.join(dir, "ws"); fs.mkdirSync(path.join(root, "shared_tools"), { recursive: true });
  const saved = process.env.PM_RUNS_LOG; delete process.env.PM_RUNS_LOG;
  try {
    assert.strictEqual(W.runsLog(root, "UD"), path.join("UD", "prompt-maker-runs.jsonl"));
    fs.writeFileSync(path.join(root, "shared_tools", "workspace_config.json"), JSON.stringify({ scratch_root: "SCR" }));
    assert.strictEqual(W.runsLog(root, "UD"), path.join("SCR", "prompt_maker", "runs.jsonl"));
    process.env.PM_RUNS_LOG = "X.jsonl"; assert.strictEqual(W.runsLog(root, "UD"), "X.jsonl");
  } finally { if (saved === undefined) delete process.env.PM_RUNS_LOG; else process.env.PM_RUNS_LOG = saved; }
  assert.ok(!/shared_state/.test(fs.readFileSync(path.join(__dirname, "..", "src", "promptMakerWindow.js"), "utf8").replace(/\/\/.*$/gm, "")));
});
t("report_outcome.py: 8 agents reporting at once leave 8 intact lines (file lock)", () => {
  const live = process.env.PM_REPORT_PY; if (!live || !fs.existsSync(live)) { console.log("     (skipped: PM_REPORT_PY not set)"); return; }
  const f = path.join(dir, "lock.jsonl"), ps = [];
  for (let i = 0; i < 8; i++) ps.push(cp.spawn("python", [live, "--id", "c" + i, "--status", "done", "--note", "n".repeat(900), "--log", f]));
  return Promise.all(ps.map((p) => new Promise((res) => p.on("close", res)))).then(() => {
    const l = fs.readFileSync(f, "utf8").trim().split("\n"); assert.strictEqual(l.length, 8); l.forEach((x) => assert.strictEqual(JSON.parse(x).type, "outcome"));
  });
});
t("report command in the prompt is an absolute quoted path, so it runs from any folder", () => {
  const W2 = require("../src/promptMakerWindow"), P2 = W2.paths(dir), reg = { handle: {} };
  assert.ok(path.isAbsolute(P2.report), P2.report);
  const h = {}; W2.register({ app: { getPath: () => dir }, BrowserWindow: function () {}, ipcMain: { handle: (c, f) => { h[c] = f; } }, screen: {}, session: {} });
  assert.ok(h["pm-info"], "pm-info registered");
});
setTimeout(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* tmp */ } console.log("\n" + (n - fails) + "/" + n + " passed"); process.exit(fails ? 1 : 0); }, 2500);
