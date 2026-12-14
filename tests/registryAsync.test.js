// Run: node tests/registryAsync.test.js
// v1.200.4: listRegistryAsync gives the same list as listRegistry with no sync stat or readdir of the registry.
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
  process.env.AD_REGISTRY_SIG_TTL_MS = "0";
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "adreg4-"));
  const dir = path.join(ws, "shared_registry");
  fs.mkdirSync(dir);
  const add = (i) => {
    const f = path.join(ws, "p" + i + ".txt");
    fs.writeFileSync(f, "x");
    fs.writeFileSync(path.join(dir, "e" + i + ".json"), JSON.stringify({ id: "e" + i, type: "document", title: "E" + i, agent: "A", link: f, updatedAt: "2026-12-01" }));
  };
  for (let i = 0; i < 150; i++) add(i);

  let syncCalls = 0;
  const realStat = fs.statSync, realReaddir = fs.readdirSync;
  const count = () => {
    fs.statSync = function () { syncCalls++; return realStat.apply(fs, arguments); };
    fs.readdirSync = function () { syncCalls++; return realReaddir.apply(fs, arguments); };
  };
  const restore = () => { fs.statSync = realStat; fs.readdirSync = realReaddir; };

  // first build: only loadEntries' own readdir is sync
  count();
  const [a, b] = await Promise.all([registry.listRegistryAsync(ws), registry.listRegistryAsync(ws)]);
  restore();
  assert.strictEqual(a.length, 150);
  assert.strictEqual(a, b, "parallel calls share one build");
  assert.ok(syncCalls <= 1, "no per-file sync stats on the first build: " + syncCalls);

  // unchanged folder: no sync call at all
  syncCalls = 0; count();
  assert.strictEqual(await registry.listRegistryAsync(ws), a);
  restore();
  assert.strictEqual(syncCalls, 0);

  // a new entry is in the very next answer
  add(150);
  syncCalls = 0; count();
  const c = await registry.listRegistryAsync(ws);
  restore();
  assert.strictEqual(c.length, 151);
  assert.ok(syncCalls <= 1, "a changed folder rebuilds without per-file sync stats: " + syncCalls);
  assert.deepStrictEqual(registry.listRegistry(ws), c, "the sync reader gets the same list");

  // a removed entry
  fs.unlinkSync(path.join(dir, "e0.json"));
  assert.strictEqual((await registry.listRegistryAsync(ws)).length, 150);

  // invalidated while the signature is being read: still a fresh, complete answer
  const run = registry.listRegistryAsync(ws);
  registry.invalidateListCache();
  assert.strictEqual((await run).length, 150);

  // no registry folder
  assert.deepStrictEqual(await registry.listRegistryAsync(path.join(ws, "nothing")), []);

  fs.rmSync(ws, { recursive: true, force: true });
  console.log("registryAsync.test.js: all assertions passed");
})().catch((e) => { console.error(e); process.exit(1); });
