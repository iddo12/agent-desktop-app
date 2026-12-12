// v1.194.13 (QA LOW-1 on 1.194.11): the first archive pass after a restart resumes from byte offsets saved on disk, so an
// entry stamped BEFORE the last archive write but written to the transcript after it is not lost, and nothing repeats.
"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-arcoff-"));
process.env.USERPROFILE = root;
process.env.HOME = root;
const fresh = () => { delete require.cache[require.resolve("../src/archive.js")]; return require("../src/archive.js"); }; // = an app restart

let A = fresh();
const cwd = path.join(root, "agent");
const projDir = path.join(root, ".claude", "projects", A.encodeProjectPath(cwd));
fs.mkdirSync(projDir, { recursive: true });
const line = (ts, role, text) => JSON.stringify({ type: role, timestamp: ts, message: { content: text } }) + "\n";
const t0 = Date.parse("2026-12-11T08:00:00Z");
const iso = (ms) => new Date(ms).toISOString();
const tf = path.join(projDir, "s1.jsonl");
const dayFile = path.join(cwd, "sessions", "2026", "12", "11.md");
const count = (re) => (fs.readFileSync(dayFile, "utf8").match(re) || []).length;

fs.writeFileSync(tf, line(iso(t0), "user", "FIRST-ONE"));
A.syncArchive(cwd, cwd); // first build, offsets saved
A.syncArchive(cwd, cwd);
assert.ok(fs.existsSync(path.join(cwd, "sessions", ".offsets.json")), "offsets saved");
assert.strictEqual(count(/FIRST-ONE/g), 1);
// app closes; the agent writes an entry STAMPED before the day file's last write (QA S2), plus a later one
fs.utimesSync(dayFile, new Date(t0 + 120000), new Date(t0 + 120000));
fs.appendFileSync(tf, line(iso(t0 + 60000), "assistant", "EARLY-STAMPED"));
fs.appendFileSync(tf, line(iso(t0 + 180000), "user", "LATE-ONE"));
fs.utimesSync(tf, new Date(t0 + 180000), new Date(t0 + 180000));
// and a brand-new transcript
fs.writeFileSync(path.join(projDir, "s2.jsonl"), line(iso(t0 + 90000), "user", "NEW-FILE"));
fs.utimesSync(path.join(projDir, "s2.jsonl"), new Date(t0 + 190000), new Date(t0 + 190000));

A = fresh();
A.syncArchive(cwd, cwd);
assert.strictEqual(count(/EARLY-STAMPED/g), 1, "entry stamped before the last archive write is kept (LOW-1)");
assert.strictEqual(count(/LATE-ONE/g), 1);
assert.strictEqual(count(/NEW-FILE/g), 1, "a transcript created while closed is archived whole");
assert.strictEqual(count(/FIRST-ONE/g), 1, "nothing repeated");

// the day file's mtime moved by something else (Dropbox, an editor: QA S3) does not hide new entries
fs.appendFileSync(tf, line(iso(t0 + 200000), "user", "AFTER-TOUCH"));
fs.utimesSync(dayFile, new Date(t0 + 999999), new Date(t0 + 999999));
A = fresh();
A.syncArchive(cwd, cwd);
assert.strictEqual(count(/AFTER-TOUCH/g), 1, "S3: a touched day file loses nothing");

// a missing / broken offsets file falls back to the 1.194.11 mtime rule (no crash, no full rebuild)
fs.writeFileSync(path.join(cwd, "sessions", ".offsets.json"), "{broken");
const later = Date.now() + 60000; // after the day file's real last write
fs.appendFileSync(tf, line(iso(later), "user", "AFTER-BROKEN"));
fs.utimesSync(tf, new Date(later + 1000), new Date(later + 1000));
A = fresh();
A.syncArchive(cwd, cwd);
// stamped "now", so it lands in today's day file, not in the fixed 2026-12-11 one
const d = new Date(later);
const laterFile = path.join(cwd, "sessions", String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0") + ".md");
assert.strictEqual((fs.readFileSync(laterFile, "utf8").match(/AFTER-BROKEN/g) || []).length, 1, "fallback still archives new entries");
assert.strictEqual(count(/LATE-ONE/g), 1, "fallback repeats nothing");
assert.ok(A.listArchivedDays(cwd).every((day) => /^\d{4}-\d\d-\d\d$/.test(day)), "the offsets file is not listed as a day");

fs.rmSync(root, { recursive: true, force: true });
console.log("archiveOffsets.test.js: all assertions passed");
