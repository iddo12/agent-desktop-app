// node tests/argusConflictedCopies.test.js - ARGUS must ignore Dropbox "conflicted copy" status files (one showed a stale Security 59).
"use strict";
const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const argus = require("../src/argus-data");

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "argus-conflict-"));
  const status = path.join(root, "status");
  fs.mkdirSync(status, { recursive: true });
  fs.writeFileSync(path.join(status, "Security.json"), JSON.stringify({ schema: "agent-status/1", agent: "Security", score: 86 }));
  fs.writeFileSync(path.join(status, "Security (DESKTOP-X's conflicted copy 2026-11-11).json"), JSON.stringify({ schema: "agent-status/1", agent: "Security", score: 59 }));
  fs.writeFileSync(path.join(status, "Optimization (Conflicted Copy 2026-11-12).json"), JSON.stringify({ schema: "agent-status/1", agent: "Optimization", score: 10 }));
  try {
  const d = await argus.getArgusData({ reports: root, builder: null, python: null }, { refresh: false });
  const names = d.agents.map((a) => a.agent).sort();
  assert.deepStrictEqual(names, ["Security"], "only the real status file is read: " + names);
  assert.strictEqual(d.agents[0].score, 86, "the real score, not the stale 59");
  console.log("argusConflictedCopies: 2 checks PASS");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
