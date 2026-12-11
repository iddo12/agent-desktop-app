// Run: node tests/registryRefresh2.test.js
// v1.194.14: QA findings on 1.194.12 -
//  LOW-1  a background refresh loads the entry list once and makes no statSync per entry file, even when its async
//         stats finish more than 2 s after the signature was taken;
//  LOW-2  a known thumbnail deleted while the app runs is re-made by the next refresh;
//  INFO-1 a failed refresh is logged, the old list is served, and it is not retried on every call.
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const realLoad = Module._load;
const fakeImg = { isEmpty: () => false, getSize: () => ({ width: 10, height: 10 }), resize: function () { return this; }, toJPEG: () => Buffer.from("jpg") };
Module._load = function (req) { if (req === "electron") return { shell: {}, clipboard: {}, nativeImage: { createFromPath: () => fakeImg } }; return realLoad.apply(this, arguments); };
const registry = require("../src/registry");
Module._load = realLoad;

(async () => {
  process.env.AD_REGISTRY_SIG_TTL_MS = "5000";
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "adreg3-"));
  const dir = path.join(ws, "shared_registry");
  fs.mkdirSync(dir);
  for (let i = 0; i < 30; i++) {
    const f = path.join(ws, "p" + i + ".png");
    fs.writeFileSync(f, "x");
    fs.writeFileSync(path.join(dir, "e" + i + ".json"), JSON.stringify({ id: "e" + i, type: "image", title: "E" + i, agent: "A", link: f, updatedAt: "2026-12-01" }));
  }
  const first = registry.listRegistry(ws);
  assert.strictEqual(first.length, 30);
  const thumb0 = first.find((e) => e.id === "e0").thumbnail;
  assert.ok(thumb0 && thumb0.includes(".thumb-cache") && fs.existsSync(thumb0), "thumbnail made");

  const realNow = Date.now;
  let shift = 0;
  Date.now = () => realNow() + shift;

  // LOW-1: memo expired; the signature is taken now, the refresh's stats land 3 s later (> the old 2 s window)
  shift = registry.EXISTS_MEMO_MS + 1000;
  const sig = registry.registrySignature(ws);
  shift += 3000;
  let entryStats = 0, entryReads = 0;
  const realStat = fs.statSync, realRead = fs.readFileSync, realReaddir = fs.readdirSync;
  let readdirs = 0;
  fs.statSync = function (p) { if (path.dirname(String(p)) === dir) entryStats++; return realStat.apply(fs, arguments); };
  fs.readFileSync = function (p) { if (path.dirname(String(p)) === dir) entryReads++; return realRead.apply(fs, arguments); };
  fs.readdirSync = function (p) { if (String(p) === dir) readdirs++; return realReaddir.apply(fs, arguments); };
  // LOW-2: the cached thumbnail of e0 is deleted while the app runs
  fs.unlinkSync(thumb0);
  await registry.refreshInBackground(ws, sig);
  fs.statSync = realStat; fs.readFileSync = realRead; fs.readdirSync = realReaddir;
  assert.strictEqual(entryStats, 0, "no statSync per entry file during a refresh, however old the signature's stats");
  assert.strictEqual(entryReads, 0, "no entry file parsed again");
  assert.strictEqual(readdirs, 1, "the entry list is loaded once per refresh");
  assert.ok(fs.existsSync(thumb0), "a deleted known thumbnail is re-made by the refresh");

  // INFO-1: a refresh that throws is logged, the old list served, and not retried on the next calls
  const served = registry.listRegistry(ws);
  shift += registry.EXISTS_MEMO_MS + 6000;
  const realPStat = fs.promises.stat;
  let pstats = 0;
  fs.promises.stat = () => { pstats++; throw new Error("boom"); };
  const realErr = console.error;
  const logged = [];
  console.error = (m) => logged.push(String(m));
  assert.strictEqual(registry.listRegistry(ws), served, "old list served while the refresh runs");
  await registry.refreshInBackground(ws, registry.registrySignature(ws));
  assert.ok(logged.some((m) => m.includes("background refresh failed") && m.includes("boom")), "the failure is logged");
  const callsAfterFail = pstats;
  for (let i = 0; i < 5; i++) assert.strictEqual(registry.listRegistry(ws), served, "stale list served after a failure");
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(pstats, callsAfterFail, "a failed refresh is not retried on every call");
  // after a memo period it is retried, and a good refresh clears the failure
  fs.promises.stat = realPStat;
  console.error = realErr;
  shift += registry.EXISTS_MEMO_MS + 1000;
  registry.listRegistry(ws);
  await registry.refreshInBackground(ws, registry.registrySignature(ws));
  assert.notStrictEqual(registry.listRegistry(ws), served, "retried after the memo period");

  Date.now = realNow;
  fs.rmSync(ws, { recursive: true, force: true });
  console.log("registryRefresh2.test.js: all assertions passed");
})().catch((e) => { console.error(e); process.exit(1); });
