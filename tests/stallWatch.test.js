"use strict";
// Stall watch (src/stallWatch.js): the pure detector, a real freeze caught by the worker, and the wiring. Temp folder only.
const assert = require("assert");
const fs = require("fs"), path = require("path"), os = require("os");
const sw = require("../src/stallWatch");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf-8");
let failed = 0;
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function block(ms) { const end = Date.now() + ms; while (Date.now() < end) { /* a busy main thread */ } }

t("detector: nothing while the beat is fresh", () => {
  const step = sw.createDetector({ stallMs: 500, ongoingMs: 5000 });
  assert.strictEqual(step(1000, 0, 0, 0), null, "not beating yet");
  assert.strictEqual(step(1000, 900, 0, 0), null);
  assert.strictEqual(step(1400, 1000, 7, 950), null, "400 ms is under the limit");
});
t("detector: one stall line when the beat comes back, with the label seen first", () => {
  const step = sw.createDetector({ stallMs: 500, ongoingMs: 5000 });
  assert.strictEqual(step(1600, 1000, 7, 950), null);
  assert.strictEqual(step(1800, 1000, 7, 950), null);
  assert.strictEqual(step(2600, 1000, 9, 2500), null, "a later label does not replace the first");
  const ev = step(2800, 2700, 0, 0);
  assert.deepStrictEqual(ev, { kind: "stall", since: 1000, ms: 1600, id: 7, idMs: 1650 });
  assert.strictEqual(step(3000, 2900, 0, 0), null, "reported once");
});
t("detector: a freeze past 5 s gets an 'ongoing' line at once, then the final line", () => {
  const step = sw.createDetector({ stallMs: 500, ongoingMs: 5000 });
  assert.strictEqual(step(4000, 1000, 0, 0), null);
  const on = step(6100, 1000, 0, 0);
  assert.strictEqual(on.kind, "ongoing"); assert.strictEqual(on.ms, 5100); assert.strictEqual(on.id, 0);
  assert.strictEqual(step(8000, 1000, 0, 0), null, "ongoing is written once");
  const ev = step(8200, 8150, 0, 0);
  assert.strictEqual(ev.kind, "stall"); assert.strictEqual(ev.ms, 7000);
});
t("wrap: sets the label while the function runs, restores the outer one, keeps this/arguments/result/throw", () => {
  if (!sw.ON) return;
  const m = sw._meta;
  const inner = sw.wrap("test:inner", function (a, b) { assert.strictEqual(m[1], sw._labelIds.get("test:inner")); return a + b + this.k; });
  const outer = sw.wrap("test:outer", () => { const r = inner.call({ k: 1 }, 2, 3); assert.strictEqual(m[1], sw._labelIds.get("test:outer")); return r; });
  assert.strictEqual(outer(), 6);
  assert.strictEqual(m[1], 0, "no label left behind");
  const boom = sw.wrap("test:boom", () => { throw new Error("x"); });
  assert.throws(boom, /x/);
  assert.strictEqual(m[1], 0, "no label left behind after a throw");
  assert.strictEqual(sw.wrap("test:nofn", null), null);
});
t("install: ipcMain.handle/on are labelled, removeListener still finds the listener, setInterval still works", async () => {
  if (!sw.ON) return;
  const { EventEmitter } = require("events");
  const ipc = new EventEmitter(); const handlers = new Map();
  ipc.handle = (ch, fn) => handlers.set(ch, fn);
  assert.strictEqual(sw.install({ ipcMain: ipc }), true);
  assert.strictEqual(sw.install({ ipcMain: ipc }), false, "installed once");
  let seen = 0;
  ipc.handle("chan-a", () => { seen = sw._meta[1]; return 5; });
  assert.strictEqual(handlers.get("chan-a")(), 5);
  assert.strictEqual(seen, sw._labelIds.get("ipc:chan-a"));
  let hits = 0; const l = () => { hits++; };
  ipc.on("chan-b", l); ipc.emit("chan-b"); assert.strictEqual(hits, 1);
  ipc.removeListener("chan-b", l); ipc.emit("chan-b"); assert.strictEqual(hits, 1, "removed by its original function");
  let ticks = 0, label = 0;
  const h = setInterval(function namedTick() { ticks++; label = sw._meta[1]; }, 10);
  await sleep(60); clearInterval(h);
  assert.ok(ticks >= 2, "interval ran");
  const name = [...sw._labelIds.keys()].find((k) => /^timer:stallWatch\.test\.js:\d+ namedTick$/.test(k));
  assert.ok(name, "timer label carries the caller's file:line and the function name: " + [...sw._labelIds.keys()].join(", "));
  assert.strictEqual(label, sw._labelIds.get(name));
});
t("a real 900 ms freeze inside a labelled handler lands in the log with that label; the page's report too", async () => {
  if (!sw.ON) return;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stallwatch-"));
  const logPath = path.join(dir, "stall-watch.jsonl");
  try {
    assert.strictEqual(sw.start({ logPath, version: "test", context: () => ({ ptys: 3 }) }), true);
    assert.strictEqual(sw.start({ logPath }), false, "started once");
    await sleep(3400); // worker up, first context sent
    sw.wrap("ipc:slow-thing", () => block(900))();
    await sleep(700);
    sw.mark("after-await:thing"); block(800); // unlabelled work that announced itself
    await sleep(700);
    assert.strictEqual(sw.note("renderer", { ms: 1234.4, junk: { a: 1 } }), true);
    assert.strictEqual(sw.note("renderer", { ms: 99 }), false, "at most one note a second");
    await sleep(500);
    const lines = fs.readFileSync(logPath, "utf-8").trim().split("\n").map((l) => JSON.parse(l));
    assert.strictEqual(lines[0].kind, "start");
    const stall = lines.find((l) => l.kind === "stall" && l.during === "ipc:slow-thing");
    assert.ok(stall, "stall line: " + JSON.stringify(lines));
    assert.ok(stall.ms >= 600 && stall.ms < 3000, "duration " + stall.ms);
    assert.deepStrictEqual(stall.ctx, { ptys: 3 });
    assert.ok(stall.workerLateMs < 500, "the worker itself was not late: main thread only");
    const marked = lines.find((l) => l.kind === "stall" && l.mark === "after-await:thing");
    assert.ok(marked && marked.during === null, "mark line: " + JSON.stringify(lines));
    assert.strictEqual(sw._meta[6], 0, "the next beat cleared the mark");
    const page = lines.find((l) => l.kind === "renderer");
    assert.ok(page && page.ms === 1234 && page.junk === undefined, JSON.stringify(page));
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* temp */ } }
});
t("wiring: installed before the first handler, started with the sync guard's slot, page script and bridge present", () => {
  const main = read("src/main.js");
  const iInstall = main.indexOf("stallWatch.install({ ipcMain })");
  assert.ok(iInstall > 0 && iInstall < main.indexOf("ipcMain.handle("), "install comes before the first ipcMain.handle");
  assert.ok(iInstall < main.indexOf("setInterval("), "and before the first setInterval");
  assert.ok(/stallWatch\.start\(\{[\s\S]{0,200}stall-watch\.jsonl[\s\S]{0,120}syncGuard\.slot\(\)/.test(main));
  assert.ok(/ipcMain\.on\("stallwatch-renderer"/.test(main));
  assert.ok(/stallReport: \(p\) => ipcRenderer\.send\("stallwatch-renderer"/.test(read("src/preload.js")));
  assert.ok(/<script src="stall-beat\.js"><\/script>/.test(read("src/renderer/index.html")));
  assert.ok(/window\.api\.stallReport/.test(read("src/renderer/stall-beat.js")));
  assert.strictEqual(typeof require("../src/syncGuard").slot, "function");
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); console.log("ok   " + name); } catch (e) { failed++; console.error("FAIL " + name + "\n" + (e && e.stack || e)); }
  }
  console.log(failed ? failed + " FAILED" : "stallWatch: all " + tests.length + " passed");
  process.exit(failed ? 1 : 0);
})();
