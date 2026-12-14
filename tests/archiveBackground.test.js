// v1.200.3: the background archive pass appends only what changed, once, even when a direct pass runs while it checks
"use strict";
require("./helpers/tmpCleanup");
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-arcbg-"));
process.env.USERPROFILE = root;
process.env.HOME = root;
const A = require("../src/archive.js");
const cwd = path.join(root, "agent");
const projDir = path.join(root, ".claude", "projects", A.encodeProjectPath(cwd));
fs.mkdirSync(projDir, { recursive: true });
const line = (ts, text) => JSON.stringify({ type: "user", timestamp: ts, message: { content: text } }) + "\n";
const tf = path.join(projDir, "s1.jsonl");
const dayFile = path.join(cwd, "sessions", "2026", "12", "11.md");
const count = (re) => (fs.readFileSync(dayFile, "utf8").match(re) || []).length;
(async () => {
  fs.writeFileSync(tf, line("2026-12-11T08:00:00Z", "FIRST-ONE"));
  await A.syncArchiveInBackground(cwd, cwd); // first look
  assert.strictEqual(count(/FIRST-ONE/g), 1);
  assert.strictEqual((await A.syncArchiveInBackground(cwd, cwd)).daysWritten, 0, "nothing changed");
  fs.appendFileSync(tf, line("2026-12-11T08:01:00Z", "SECOND-ONE"));
  const bg = A.syncArchiveInBackground(cwd, cwd);
  A.syncArchive(cwd, cwd); // e.g. the tab is closed while the background check is still running
  await bg;
  await A.syncArchiveInBackground(cwd, cwd);
  assert.strictEqual(count(/SECOND-ONE/g), 1, "appended once");
  assert.strictEqual(count(/FIRST-ONE/g), 1);
  fs.appendFileSync(tf, line("2026-12-11T08:02:00Z", "THIRD-ONE"));
  await A.syncArchiveInBackground(cwd, cwd);
  assert.strictEqual(count(/THIRD-ONE/g), 1);
  console.log("archiveBackground: ok");
})().catch((e) => { console.error(e); process.exit(1); });
