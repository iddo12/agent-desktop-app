// node tests/heartbeat.test.js - v1.174.0 heartbeat (no AI call): last tool + quiet time from the transcript, and the left-pane label.
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");
const root = path.join(__dirname, "..", "src");
const LP = require(path.join(root, "leftpane.js"));
let n = 0, fails = 0;
function t(name, fn) { n++; try { fn(); } catch (e) { fails++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } }

t("chat line: age keeps counting between reads; old or missing reads say nothing", () => {
  const hb = { at: 1000000, lastToolName: "Bash", quietMs: 10000, pendingTool: "" };
  assert.strictEqual(LP.chatBeat(hb, 1002000), "Bash · last step 12 s ago");
  assert.strictEqual(LP.chatBeat(Object.assign({}, hb, { pendingTool: "Bash", quietMs: 400000 }), 1000000), "running Bash · 6 min");
  assert.strictEqual(LP.chatBeat(Object.assign({}, hb, { lastToolName: "" }), 1000000), "last step 10 s ago");
  assert.strictEqual(LP.chatBeat(hb, 1061000), "");
  assert.strictEqual(LP.chatBeat(null, 1000000), "");
});
t("label: only for working agents", () => {
  for (const s of ["ready", "idle", "", undefined, null]) assert.strictEqual(LP.heartbeatLabel(s, "Bash", 1000), "");
});
t("label: tool and seconds, then minutes", () => {
  assert.strictEqual(LP.heartbeatLabel("working", "Bash", 12400), "working \u00b7 Bash \u00b7 last step 12 s ago");
  assert.strictEqual(LP.heartbeatLabel("working", "Read", 0), "working \u00b7 Read \u00b7 last step 0 s ago");
  assert.strictEqual(LP.heartbeatLabel("working", "Edit", 59999), "working \u00b7 Edit \u00b7 last step 59 s ago");
  assert.strictEqual(LP.heartbeatLabel("working", "Edit", 60000), "working \u00b7 Edit \u00b7 last step 1 min ago");
  assert.strictEqual(LP.heartbeatLabel("working", "", 125000), "working \u00b7 last step 2 min ago");
});
t("label: MCP names shortened, junk stripped, bad numbers safe", () => {
  assert.strictEqual(LP.heartbeatLabel("working", "mcp__claude-in-chrome__navigate", 3000), "working \u00b7 navigate \u00b7 last step 3 s ago");
  assert.strictEqual(LP.heartbeatLabel("working", "<b>x</b>", 3000), "working \u00b7 bxb \u00b7 last step 3 s ago");
  assert.strictEqual(LP.heartbeatLabel("working", "Bash", -5), "working \u00b7 Bash \u00b7 last step 0 s ago");
  assert.strictEqual(LP.heartbeatLabel("working", "Bash", "x"), "working \u00b7 Bash \u00b7 last step 0 s ago");
  assert.ok(LP.heartbeatLabel("working", "A".repeat(200), 0).length < 60);
});
t("quiet: amber from 5 minutes", () => {
  assert.strictEqual(LP.HEARTBEAT_QUIET_MS, 300000);
  assert.strictEqual(LP.heartbeatQuiet(299999), false);
  assert.strictEqual(LP.heartbeatQuiet(300000), true);
  assert.strictEqual(LP.heartbeatQuiet(undefined), false);
});
t("pending tool (Security note 1): 'running X', grey even after 5 min", () => {
  assert.strictEqual(LP.heartbeatLabel("working", "Grep", 420000, "Bash"), "working · running Bash · 7 min");
  assert.strictEqual(LP.heartbeatLabel("working", "", 9000, "mcp__x__navigate"), "working · running navigate · 9 s");
  assert.strictEqual(LP.heartbeatQuiet(900000, "Bash"), false);
  assert.strictEqual(LP.heartbeatQuiet(900000, ""), true);
  assert.strictEqual(LP.heartbeatLabel("ready", "", 9000, "Bash"), "");
});
t("renderer wiring: heartbeat line only when nothing is queued, text via textContent", () => {
  const ht = fs.readFileSync(path.join(root, "renderer", "header-tasks.js"), "utf8");
  assert.ok(/!qLabel && a && window\.LeftPane && window\.LeftPane\.heartbeatLabel/.test(ht));
  assert.ok(/h\.textContent = hbLabel/.test(ht));
  assert.ok(!/innerHTML\s*=\s*hbLabel/.test(ht));
  const ov = fs.readFileSync(path.join(root, "overview.js"), "utf8");
  assert.ok(/lastToolName: activity\.lastToolName/.test(ov) && /quietMs: activity\.quietMs/.test(ov) && /pendingTool: activity\.pendingToolUse/.test(ov));
});

// Transcript fixture: a fake home with one session folder.
const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hb-"));
const saved = [process.env.USERPROFILE, process.env.HOME];
process.env.USERPROFILE = home; process.env.HOME = home;
try {
  const A = require(path.join(root, "archive.js"));
  const cwd = path.join(home, "Agent", ".claude-session");
  const dir = path.join(home, ".claude", "projects", A.encodeProjectPath(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const pidDir = path.join(home, ".claude", "daemon", "pty-pids"); fs.mkdirSync(pidDir, { recursive: true });
  fs.writeFileSync(path.join(pidDir, "s1.pid"), String(process.pid));   // the daemon pid-file probe: this test process is alive
  const now = Date.now(), iso = (ms) => new Date(ms).toISOString();
  const lines = [
    { type: "user", timestamp: iso(now - 60000), sessionId: "s1", origin: { kind: "human" }, message: { content: "go" } },
    { type: "assistant", timestamp: iso(now - 50000), sessionId: "s1", message: { stop_reason: "tool_use", content: [{ type: "tool_use", name: "Grep" }] } },
    { type: "user", timestamp: iso(now - 45000), sessionId: "s1", message: { content: [{ type: "tool_result", content: "x" }] } },
    { type: "assistant", timestamp: iso(now - 40000), sessionId: "s1", message: { stop_reason: "tool_use", content: [{ type: "text", text: "a" }, { type: "tool_use", name: "Bash" }] } },
    { type: "user", timestamp: iso(now - 20000), sessionId: "s1", message: { content: [{ type: "tool_result", content: "y" }] } },
  ];
  const f = path.join(dir, "s1.jsonl");
  fs.writeFileSync(f, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
  t("activity: working, last tool survives its result, quiet = time since the newest entry", () => {
    const act = A.getSessionActivity(cwd);
    assert.strictEqual(act.working, true);
    assert.strictEqual(act.lastToolName, "Bash");
    assert.ok(act.quietMs >= 19000 && act.quietMs < 30000, String(act.quietMs));
  });
  t("activity: a finished turn has no heartbeat fields", () => {
    const cwd2 = path.join(home, "Agent2", ".claude-session");
    const dir2 = path.join(home, ".claude", "projects", A.encodeProjectPath(cwd2)); fs.mkdirSync(dir2, { recursive: true });
    const done = lines.concat([{ type: "assistant", timestamp: iso(now - 10000), sessionId: "s1", message: { stop_reason: "end_turn", content: [{ type: "text", text: "done" }] } }]);
    fs.writeFileSync(path.join(dir2, "s1.jsonl"), done.map((l) => JSON.stringify(l)).join("\n") + "\n");
    const act = A.getSessionActivity(cwd2);
    assert.strictEqual(act.working, false);
    assert.strictEqual(act.lastToolName, "");
    assert.strictEqual(act.quietMs, 0);
  });
  t("activity: background jobs age out after 3 h even when the transcript never changes again (v1.181.5)", () => {
    const cwd3 = path.join(home, "Agent3", ".claude-session");
    const dir3 = path.join(home, ".claude", "projects", A.encodeProjectPath(cwd3)); fs.mkdirSync(dir3, { recursive: true });
    const bgLines = lines.concat([
      { type: "user", timestamp: iso(now - 15000), sessionId: "s1", message: { content: [{ type: "tool_result", content: "Async agent launched successfully. (note)\nagentId: abcdef123 (x)" }] }, toolUseResult: { isAsync: true, agentId: "abcdef123" } },
      { type: "assistant", timestamp: iso(now - 10000), sessionId: "s1", message: { stop_reason: "end_turn", content: [{ type: "text", text: "waiting" }] } },
    ]);
    fs.writeFileSync(path.join(dir3, "s1.jsonl"), bgLines.map((l) => JSON.stringify(l)).join("\n") + "\n");
    assert.strictEqual(A.getSessionActivity(cwd3).bgRunning, 1);
    assert.strictEqual(A.getSessionActivity(cwd3, now + 3 * 3600e3 + 60000).bgRunning, 0);   // same file, memo hit
    assert.strictEqual(A.getSessionActivity(cwd3).bgRunning, 1);
  });
} finally {
  process.env.USERPROFILE = saved[0]; process.env.HOME = saved[1];
  try { fs.rmSync(home, { recursive: true, force: true }); } catch (e) { /* temp */ }
}
console.log(fails ? fails + " of " + n + " FAILED" : "heartbeat: all " + n + " passed");
process.exit(fails ? 1 : 0);
