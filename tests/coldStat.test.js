// Run: node tests/coldStat.test.js
// v1.194.16: transcripts last written more than 6 h ago are re-stat'ed once a minute, not every 4 s (the overview poll
// stat'ed every transcript of every agent; stall watch 11 Dec: 18 ipc:get-agent-overview stalls). The live transcript
// keeps the 4 s window; invalidateAgentCache() still drops everything.
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cold-"));
process.env.USERPROFILE = root; process.env.HOME = root;
const A = require("../src/archive.js");
const cwd = path.join(root, "agent", ".claude-session");
const pdir = path.join(root, ".claude", "projects", A.encodeProjectPath(cwd));
fs.mkdirSync(pdir, { recursive: true });
const realNow = Date.now;
let shift = 0;
Date.now = () => realNow() + shift;
const olds = [];
for (let i = 0; i < 50; i++) { const f = path.join(pdir, "old" + i + ".jsonl"); fs.writeFileSync(f, "{}\n"); const t = new Date(realNow() - 2 * 86400000); fs.utimesSync(f, t, t); olds.push(f); }
const hot = path.join(pdir, "hot.jsonl");
fs.writeFileSync(hot, "{}\n");
let stats = { old: 0, hot: 0 };
const realStat = fs.statSync;
fs.statSync = function (p) { if (String(p) === hot) stats.hot++; else if (olds.includes(String(p))) stats.old++; return realStat.apply(fs, arguments); };

assert.strictEqual(A.newestTranscript(cwd).jsonlPath, hot);
assert.strictEqual(stats.old, 50, "first pass stats every file");
stats = { old: 0, hot: 0 };
shift = 10 * 1000;   // past the 4 s window
assert.strictEqual(A.newestTranscript(cwd).jsonlPath, hot);
assert.strictEqual(stats.hot, 1, "the live transcript is re-stat'ed after 4 s");
assert.strictEqual(stats.old, 0, "old transcripts are not re-stat'ed within the minute");
shift = 30 * 1000;
A.newestTranscript(cwd);
assert.strictEqual(stats.old, 0, "still cached at 30 s");

// an old transcript resumed: seen after the minute at the latest, or at once after invalidateAgentCache
fs.appendFileSync(olds[7], "{}\n");
const later = new Date(realNow() + 31000); fs.utimesSync(olds[7], later, later);
shift = 91 * 1000;   // 60 s + up to 30 s jitter
stats = { old: 0, hot: 0 };
assert.strictEqual(A.newestTranscript(cwd).jsonlPath, olds[7], "a resumed old transcript becomes the newest within 90 s");
assert.strictEqual(stats.old, 50, "old files re-stat'ed within 90 s");
fs.appendFileSync(olds[9], "{}\n");
const later2 = new Date(realNow() + 70000); fs.utimesSync(olds[9], later2, later2);
shift = 95 * 1000;
A.invalidateAgentCache(cwd);
assert.strictEqual(A.newestTranscript(cwd).jsonlPath, olds[9], "invalidateAgentCache shows it at once");

// a test that shortens the TTL gets plain behaviour (no cold window)
A.setStatCacheTtl(0);
stats = { old: 0, hot: 0 };
A.newestTranscript(cwd);
A.newestTranscript(cwd);
assert.strictEqual(stats.hot, 2, "TTL 0: always fresh");
fs.statSync = realStat; Date.now = realNow;
fs.rmSync(root, { recursive: true, force: true });
console.log("coldStat.test.js: all assertions passed");
