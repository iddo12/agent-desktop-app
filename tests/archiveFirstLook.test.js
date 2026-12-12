// v1.194.11: the first archive pass of a run must not re-read every transcript (stall-watch 11 Dec: archiveSync
// blocked the main thread up to 7.2 s, Security has 317 transcripts / 624 MB). An archive that is behind reads only
// the transcripts written after the newest archived day file and appends only entries newer than it; a transcript
// that shrinks is followed from its new end instead of rebuilding the whole archive.
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-archive-"));
process.env.USERPROFILE = root; // os.homedir() on Windows
process.env.HOME = root;        // and elsewhere
const A = require("../src/archive.js");

const cwd = path.join(root, "agent");
const agentPath = cwd;
const projDir = path.join(root, ".claude", "projects", A.encodeProjectPath(cwd));
fs.mkdirSync(projDir, { recursive: true });
const line = (ts, role, text) => JSON.stringify({ type: role, timestamp: ts, message: { content: text } }) + "\n";

// an old transcript, fully archived earlier, and a newer one with one entry already archived and one not
const day = "2026-12-11";
const t0 = Date.parse(day + "T08:00:00Z");
const oldF = path.join(projDir, "old.jsonl"), newF = path.join(projDir, "new.jsonl");
fs.writeFileSync(oldF, line(new Date(t0).toISOString(), "user", "OLD-ONE"));
fs.writeFileSync(newF, line(new Date(t0 + 60000).toISOString(), "user", "SEEN-ONE"));
const dayFile = path.join(agentPath, "sessions", "2026", "12", "11.md");
fs.mkdirSync(path.dirname(dayFile), { recursive: true });
fs.writeFileSync(dayFile, "# 2026-12-11\n\nOLD-ONE\n\nSEEN-ONE\n");
fs.utimesSync(oldF, new Date(t0), new Date(t0));
fs.utimesSync(dayFile, new Date(t0 + 120000), new Date(t0 + 120000));
// the agent kept running while the app was closed: a new entry after the archive's last write
fs.appendFileSync(newF, line(new Date(t0 + 180000).toISOString(), "assistant", "NEW-ONE"));
fs.utimesSync(newF, new Date(t0 + 180000), new Date(t0 + 180000));
const before = fs.readFileSync(dayFile, "utf8");

// v1.194.14 (QA test-gap note): spy on reads of the old transcript itself; the OLD-ONE count alone would pass even if
// it were re-read, because the timestamp filter drops its entries anyway
let oldReads = 0;
const realOpen = fs.openSync, realReadFile = fs.readFileSync, realStream = fs.createReadStream;
const isOld = (p) => path.resolve(String(p)) === path.resolve(oldF);
fs.openSync = function (p) { if (isOld(p)) oldReads++; return realOpen.apply(fs, arguments); };
fs.readFileSync = function (p) { if (isOld(p)) oldReads++; return realReadFile.apply(fs, arguments); };
fs.createReadStream = function (p) { if (isOld(p)) oldReads++; return realStream.apply(fs, arguments); };
A.syncArchive(agentPath, cwd);
fs.openSync = realOpen; fs.readFileSync = realReadFile; fs.createReadStream = realStream;
assert.strictEqual(oldReads, 0, "the old transcript (older than the archive) is not opened at all");
let md = fs.readFileSync(dayFile, "utf8");
assert.ok(md.startsWith(before), "first pass appends; it does not rewrite the day file");
assert.strictEqual((md.match(/NEW-ONE/g) || []).length, 1, "the missed entry is archived once");
assert.strictEqual((md.match(/SEEN-ONE/g) || []).length, 1, "an entry already archived is not repeated");
assert.strictEqual((md.match(/OLD-ONE/g) || []).length, 1, "the old transcript is not re-read");

// later pass: appended bytes only
fs.appendFileSync(newF, line(new Date(t0 + 240000).toISOString(), "user", "LATER-ONE"));
A.syncArchive(agentPath, cwd);
md = fs.readFileSync(dayFile, "utf8");
assert.strictEqual((md.match(/LATER-ONE/g) || []).length, 1, "a later entry is appended");

// a transcript that shrinks is followed from its new end, nothing is rebuilt or repeated
const sizeBefore = md.length;
fs.writeFileSync(newF, line(new Date(t0 + 60000).toISOString(), "user", "SEEN-ONE"));
A.syncArchive(agentPath, cwd);
assert.strictEqual(fs.readFileSync(dayFile, "utf8").length, sizeBefore, "a shrunk transcript changes nothing");
fs.appendFileSync(newF, line(new Date(t0 + 300000).toISOString(), "user", "AFTER-SHRINK"));
A.syncArchive(agentPath, cwd);
md = fs.readFileSync(dayFile, "utf8");
assert.strictEqual((md.match(/AFTER-SHRINK/g) || []).length, 1, "growth after a shrink is archived");
assert.strictEqual((md.match(/SEEN-ONE/g) || []).length, 1, "nothing repeated after a shrink");

// an agent with no archive at all still gets a full first build
const cwd2 = path.join(root, "agent2");
const proj2 = path.join(root, ".claude", "projects", A.encodeProjectPath(cwd2));
fs.mkdirSync(proj2, { recursive: true });
fs.writeFileSync(path.join(proj2, "a.jsonl"), line(new Date(t0).toISOString(), "user", "FIRST-BUILD"));
A.syncArchive(cwd2, cwd2);
assert.ok(/FIRST-BUILD/.test(fs.readFileSync(path.join(cwd2, "sessions", "2026", "12", "11.md"), "utf8")), "no archive yet: full build");

fs.rmSync(root, { recursive: true, force: true });
console.log("archiveFirstLook.test.js: all assertions passed");
