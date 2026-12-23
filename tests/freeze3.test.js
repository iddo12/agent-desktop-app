"use strict";
// Freeze fixes (stall watch 23 Dec): transcript stats read ahead off the main thread; CLI state files read with a time limit.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-freeze3-"));
  process.env.USERPROFILE = dir; process.env.HOME = dir;
  try {
    const archive = require("../src/archive");
    const cwd = path.join(dir, "agent");
    const proj = path.join(dir, ".claude", "projects", archive.encodeProjectPath(cwd));
    fs.mkdirSync(proj, { recursive: true });
    fs.writeFileSync(path.join(proj, "a.jsonl"), "{}\n");
    await archive.warmStats(cwd);
    const statSync = fs.statSync, readdirSync = fs.readdirSync;
    let syncCalls = 0;
    fs.statSync = (...a) => { syncCalls++; return statSync(...a); };
    fs.readdirSync = (...a) => { syncCalls++; return readdirSync(...a); };
    let newest;
    try { newest = archive.newestTranscript(cwd); } finally { fs.statSync = statSync; fs.readdirSync = readdirSync; }
    assert.ok(newest && newest.jsonlPath.endsWith("a.jsonl"));
    assert.strictEqual(syncCalls, 0, "a warmed agent needs no sync stat or readdir");
    await archive.warmStats(path.join(dir, "no-such-agent")); // never throws

    const guard = require("../src/syncGuard");
    const state = path.join(dir, "sessions");
    fs.mkdirSync(state);
    const f = path.join(state, "1.json");
    guard.install();
    guard.start({ volatileRoots: [state, path.join(dir, "one.json")] });
    fs.writeFileSync(f, "first");
    assert.strictEqual(fs.readFileSync(f, "utf-8"), "first");
    guard._orig.writeFileSync.call(fs, f, "second"); // another process rewrites it
    assert.strictEqual(fs.readFileSync(f, "utf-8"), "second", "a state file is never served stale while the disk answers");
    guard._orig.unlinkSync.call(fs, f);
    assert.throws(() => fs.readFileSync(f, "utf-8"), (e) => e.code === "ENOENT");
    console.log("freeze3.test.js: OK");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})().catch((e) => { console.error(e); process.exit(1); });
