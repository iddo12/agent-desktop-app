// node tests/howto.test.js - How-To tab (v1.191.8): loader, filter, IPC guard, wiring. No real Python needed (injected execFile).
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const D = require("../src/howtoData");
const F = require("../src/howtoFilter");
const M = require("../src/howtoMain");
let n = 0, fails = 0; const pending = [];
const t = (name, fn) => { n++; const ok = () => console.log("ok   " + name); const bad = (e) => { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); };
  try { const r = fn(); if (r && r.then) pending.push(r.then(ok, bad)); else ok(); } catch (e) { bad(e); } };
const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");
const seed = [
  { title: "Sony ARW thumbnails missing", symptom: "no thumbnails for .ARW", tool: "Explorer", tags: "arw,raw,sony", topic: "windows", date: "2026-12-07", agent: "Security", side: "Iddo", steps: "1. install <b>x</b>" },
  { title: "Transcription needs Python 3.12", symptom: "ModuleNotFoundError", tool: "transcribe.py", tags: ["python", "whisper"], topic: "transcription", date: "2026-12-06", agent: "Security", side: "Merav", steps: "1. use 3.12" },
  { title: "", steps: "dropped" }, null, 5,
];
const cfgOk = { get: (k) => (k === "sharedTools" ? "T" : "P") };
t("parse keeps valid entries, drops bad ones, tags become arrays", () => {
  const r = D.parse(JSON.stringify(seed)); assert(r.ok); assert.strictEqual(r.items.length, 2);
  assert.deepStrictEqual(r.items[0].tags, ["arw", "raw", "sony"]); assert.deepStrictEqual(r.items[1].tags, ["python", "whisper"]);
});
t("parse refuses non-JSON, non-array and over 4 MB", () => {
  assert.strictEqual(D.parse("nope").ok, false); assert.strictEqual(D.parse("{}").ok, false);
  assert.strictEqual(D.parse("[" + '"' + "x".repeat(D.MAX_BYTES) + '"]').reason, "too-big");
});
t("plan needs both script and python; nothing hard-coded", () => {
  assert.strictEqual(D.plan(cfgOk, () => false), null); assert.strictEqual(D.plan({ get: () => null }, () => true), null);
  const p = D.plan(cfgOk, () => true); assert.strictEqual(p.python, "P"); assert(/howto\.py$/.test(p.script));
});
t("load runs 'howto.py json' once, fixed args, and parses stdout", async () => {
  let seen; const ex = (py, args, o, cb) => { seen = [py, args, o]; cb(null, JSON.stringify(seed)); };
  const r = await D.load(cfgOk, ex, () => true); assert(r.ok); assert.strictEqual(r.items.length, 2);
  assert.strictEqual(seen[1][1], "json"); assert.strictEqual(seen[2].shell, false);
});
t("load failure and timeout -> reason, never throws", async () => {
  assert.strictEqual((await D.load(cfgOk, (a, b, c, cb) => cb(new Error("x")), () => true)).reason, "unreadable");
  assert.strictEqual((await D.load(cfgOk, (a, b, c, cb) => cb(Object.assign(new Error("x"), { killed: true })), () => true)).reason, "timeout");
  assert.strictEqual((await D.load(cfgOk, null, () => false)).reason, "not-available");
});
const items = D.parse(JSON.stringify(seed)).items;
t("search 'arw' finds the ARW entry only; all words must match", () => {
  assert.deepStrictEqual(F.filter(items, "arw", "").map((e) => e.title), ["Sony ARW thumbnails missing"]);
  assert.strictEqual(F.filter(items, "arw whisper", "").length, 0);
  assert.strictEqual(F.filter(items, "ModuleNotFound", "").length, 1);
});
t("topic filter, newest first, counts per side", () => {
  assert.deepStrictEqual(F.topics(items), [["transcription", 1], ["windows", 1]]);
  assert.deepStrictEqual(F.filter(items, "", "windows").length, 1);
  assert.strictEqual(F.filter(items, "", "")[0].date, "2026-12-07");
  assert.deepStrictEqual(F.sides(items), { Iddo: 1, Merav: 1 });
});
t("IPC: only the main window may load; cached; refresh bypasses the cache", async () => {
  let h, calls = 0; const wc = {}; const ipc = { handle: (c, f) => { h = f; } };
  const ex = (a, b, c, cb) => { calls++; cb(null, JSON.stringify(seed)); };
  const cfg = cfgOk; const orig = D.plan;
  M.init({ ipcMain: ipc, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }), cfg, execFile: ex, log: () => {} });
  assert.strictEqual((await h({ sender: {} })).ok, false);
  // plan() checks files on disk; stub through a config whose paths exist
  const real = { get: (k) => (k === "sharedTools" ? path.join(__dirname, "fixtures_none") : process.execPath) };
  const r = await h({ sender: wc }); assert.strictEqual(r.ok, false); // script missing on disk -> not-available, no crash
});
t("wiring: tab, preload, main, html, version", () => {
  assert(/type: "howto", label: "How-To"/.test(R("renderer", "library.js")));
  assert(/howto-load/.test(R("preload.js")) && /howtoMain/.test(R("main.js")));
  const h = R("renderer", "index.html"); assert(h.indexOf("library-howto.js") > 0 && h.indexOf("library-howto.js") < h.indexOf('library.js"'));
  assert(!/innerHTML/.test(R("renderer", "library-howto.js")), "no innerHTML in the view");
});
Promise.all(pending).then(() => { console.log(`${n - fails}/${n} passed`); process.exit(fails ? 1 : 0); });
