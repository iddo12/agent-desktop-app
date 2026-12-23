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
    fs.statSync = (...a) => { syncCalls++; return statSync(...a); };
    try { archive.getSessionActivity(cwd); archive.getLatestUsage(cwd); archive.getLiveTranscriptBlocks(cwd); } finally { fs.statSync = statSync; }
    assert.strictEqual(syncCalls, 0, "the chat readers of a warmed agent need no sync stat");

    // ONE COPY: a state file the disk does not deliver in time means "unknown", never "nobody"
    const channel = require("../src/agentChannel");
    const reg = path.join(dir, "reg"), own = path.join(dir, "own"), agent = path.join(dir, "agent");
    fs.mkdirSync(reg); fs.mkdirSync(own);
    fs.writeFileSync(path.join(reg, "7.json"), JSON.stringify({ pid: 7, cwd: agent, status: "busy", sessionId: "s7" }));
    const opts = { sessionsDir: reg, ownerDir: own, projectsDir: dir, alive: () => true, startOf: () => null };
    const read = fs.readFileSync;
    const slow = (match) => (p, ...r) => { if (String(p).startsWith(match)) throw Object.assign(new Error("slow"), { code: "ETIMEDOUT" }); return read(p, ...r); };
    for (const where of [reg, own]) {
      fs.writeFileSync(path.join(own, "agent.json"), JSON.stringify({ sessionId: "s7", pid: 7 }));
      fs.writeFileSync(path.join(reg, "7.json"), JSON.stringify({ pid: 7, cwd: agent, status: "idle", sessionId: "s7" }));
      fs.readFileSync = slow(where);
      let held;
      try { held = channel.liveForeignOwners(agent, opts); } finally { fs.readFileSync = read; }
      assert.deepStrictEqual(held.map((o) => o.why), ["unknown"], "unreadable " + path.basename(where) + " holds");
    }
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
