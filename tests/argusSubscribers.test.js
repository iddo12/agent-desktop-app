// node tests/argusSubscribers.test.js - ARGUS follower counters (v1.186.0)
"use strict";
require("./helpers/tmpCleanup");
const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const argus = require("../src/argus-data");
const reports = fs.mkdtempSync(path.join(os.tmpdir(), "adsubs-"));
const ctx = { reports, builder: null, python: null };
(async () => {
  assert.strictEqual((await argus.getArgusData(ctx, { refresh: false })).subscribers, null);
  assert.strictEqual(argus.subscriberUrl(ctx, "x"), null);
  fs.mkdirSync(path.join(reports, "status"));
  const items = [
    { id: "ok", url: "https://www.youtube.com/@LensVid", count: 5 },
    { id: "evil", url: "https://example.com/" }, { id: "http", url: "http://x.com/a" },
    { id: "file", url: "file:///C:/Windows/System32/calc.exe" }, { id: "cred", url: "https://a:b@x.com/" },
  ];
  fs.writeFileSync(path.join(reports, "status", "_subscribers.json"), "\uFEFF" + JSON.stringify({ items }));
  const d = await argus.getArgusData(ctx, { refresh: false });
  assert.strictEqual(d.subscribers.items.length, 5);
  assert.strictEqual(d.agents.length, 0);
  assert.strictEqual(argus.subscriberUrl(ctx, "ok"), "https://www.youtube.com/@LensVid");
  for (const id of ["evil", "http", "file", "cred", "missing"]) assert.strictEqual(argus.subscriberUrl(ctx, id), null, id);
  console.log("argusSubscribers: all passed");
})().catch((e) => { console.error(e); process.exit(1); });
