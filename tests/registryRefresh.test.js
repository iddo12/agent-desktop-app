// Run: node tests/registryRefresh.test.js
// v1.194.12: when the 60 s existence memo runs out and the registry folder is unchanged, listRegistry serves the list it
// has (no sync fs call per entry) and re-checks the linked files in the background; unchanged entry files are not parsed
// again; a changed folder still rebuilds at once.
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const realLoad = Module._load;
Module._load = function (req) { if (req === "electron") return { shell: {}, clipboard: {}, nativeImage: {} }; return realLoad.apply(this, arguments); };
const registry = require("../src/registry");
Module._load = realLoad;

(async () => {
  process.env.AD_REGISTRY_SIG_TTL_MS = "0";
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "adreg2-"));
  const dir = path.join(ws, "shared_registry");
  fs.mkdirSync(dir);
  const docs = [];
  for (let i = 0; i < 20; i++) {
    const doc = path.join(ws, "d" + i + ".pdf");
    fs.writeFileSync(doc, "x");
    docs.push(doc);
    fs.writeFileSync(path.join(dir, "e" + i + ".json"), JSON.stringify({ id: "e" + i, type: "document", title: "E" + i, agent: "A", link: doc, updatedAt: "2026-12-01" }));
  }
  const first = registry.listRegistry(ws);
  assert.strictEqual(first.length, 20);

  // the memo runs out: same list back at once, no sync existence check per entry
  const realNow = Date.now;
  let shift = registry.EXISTS_MEMO_MS + 1000;
  Date.now = () => realNow() + shift;
  fs.unlinkSync(docs[3]);
  let syncCalls = 0;
  const realExists = fs.existsSync, realStat = fs.statSync;
  fs.existsSync = function (p) { if (!String(p).startsWith(dir)) syncCalls++; return realExists.apply(fs, arguments); };
  fs.statSync = function (p) { if (!String(p).startsWith(dir)) syncCalls++; return realStat.apply(fs, arguments); };
  const served = registry.listRegistry(ws);
  assert.strictEqual(served, first, "expired memo with an unchanged folder serves the list it has");
  assert.ok(!served.some((e) => e.missing), "the old existence answer is served meanwhile");
  await registry.refreshInBackground(ws, registry.registrySignature(ws));
  assert.strictEqual(syncCalls, 0, "the background refresh makes no sync fs call on the linked files");
  fs.existsSync = realExists; fs.statSync = realStat;
  const after = registry.listRegistry(ws);
  assert.notStrictEqual(after, first, "the refreshed list replaces the old one");
  assert.deepStrictEqual(after.filter((e) => e.missing).map((e) => e.id), ["e3"], "the vanished link shows after the refresh");

  // unchanged entry files are not parsed again; a changed one is
  let entryReads = 0;
  const realReadFile = fs.readFileSync;
  fs.readFileSync = function (p) { if (String(p).startsWith(dir)) entryReads++; return realReadFile.apply(fs, arguments); };
  registry.loadEntries(ws);
  assert.strictEqual(entryReads, 0, "unchanged entry files are not read again");
  fs.writeFileSync(path.join(dir, "e5.json"), JSON.stringify({ id: "e5", type: "document", title: "E5 changed", agent: "A", link: docs[5], updatedAt: "2026-12-02" }));
  const ents = registry.loadEntries(ws);
  assert.strictEqual(entryReads, 1, "only the changed entry file is read");
  assert.ok(ents.some((e) => e.title === "E5 changed"));
  fs.readFileSync = realReadFile;

  // a changed folder rebuilds at once (sync), as before
  assert.ok(registry.listRegistry(ws).some((e) => e.title === "E5 changed"), "changed entry visible immediately");
  fs.unlinkSync(path.join(dir, "e7.json"));
  assert.strictEqual(registry.listRegistry(ws).length, 19, "removed entry gone immediately");
  assert.ok(!registry.loadEntries(ws).some((e) => e.id === "e7"), "a removed file leaves the parse cache");

  Date.now = realNow;
  fs.rmSync(ws, { recursive: true, force: true });
  console.log("registryRefresh.test.js: all assertions passed");
})().catch((e) => { console.error(e); process.exit(1); });
