"use strict";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pendingMcpApproval, MAX_HOLD_MS } = require("../src/approvalHold");

let passed = 0;
function t(name, fn) {
  fn();
  passed++;
  console.log("ok - " + name);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hold-"));
const jobsDir = path.join(root, "jobs");
const agentDir = path.join(root, "Specs Agent");
const cwd = path.join(agentDir, ".claude-session");
fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
const mcpFile = path.join(agentDir, ".mcp.json");
const localFile = path.join(cwd, ".claude", "settings.local.json");
const T = Date.parse("2026-12-03T19:00:00Z");
const touch = (file, ms) => {
  fs.writeFileSync(file, "{}");
  fs.utimesSync(file, new Date(ms), new Date(ms));
};
function job(id, over = {}) {
  fs.mkdirSync(path.join(jobsDir, id), { recursive: true });
  fs.writeFileSync(path.join(jobsDir, id, "state.json"), JSON.stringify({
    state: "blocked",
    detail: "1 new MCP server needs approval",
    needs: "approve 1 new project MCP server (playwright) — attach to respond",
    createdAt: new Date(T).toISOString(),
    ...over,
  }));
}
const entry = (id, over = {}) => ({ id, cwd, kind: "background", state: "blocked", startedAt: T, ...over });
const reset = () => {
  touch(mcpFile, T - 60000);
  touch(localFile, T - 60000);
};
const run = (agents, now = T + 3600000) => pendingMcpApproval(agents, cwd, { jobsDir, now });

reset();
job("aaaaaaaa");
t("newest pid-less job waiting for an MCP approval is held", () => assert.strictEqual(run([entry("aaaaaaaa")]), "aaaaaaaa"));
t("another folder's waiting job does not count", () => assert.strictEqual(run([entry("aaaaaaaa", { cwd: root })]), null));
t("an old waiting job behind a newer stopped one does not count", () =>
  assert.strictEqual(run([entry("aaaaaaaa"), entry("bbbbbbbb", { state: "stopped", startedAt: T + 1 })]), null));
t("a job blocked for another reason does not count", () => {
  job("cccccccc", { detail: "waiting for your reply", needs: "answer the question" });
  assert.strictEqual(run([entry("cccccccc")]), null);
});
t("two or more new servers (plural wording) are held too", () => {
  job("ffffffff", { needs: "approve 2 new project MCP servers (a, b) — attach to respond" });
  assert.strictEqual(run([entry("ffffffff")]), "ffffffff");
});
t("a job that only mentions an MCP server is not held", () => {
  job("abababab", { detail: "the MCP server returned an error", needs: "check the MCP server log and reply" });
  assert.strictEqual(run([entry("abababab")]), null);
  job("cdcdcdcd", { needs: undefined });
  assert.strictEqual(run([entry("cdcdcdcd")]), null);
});
t("the hold ends after a day = one new try", () => {
  assert.strictEqual(run([entry("aaaaaaaa")], T + MAX_HOLD_MS), "aaaaaaaa");
  assert.strictEqual(run([entry("aaaaaaaa")], T + MAX_HOLD_MS + 1), null);
});
t("no .mcp.json left = start as usual", () => {
  fs.unlinkSync(mcpFile);
  assert.strictEqual(run([entry("aaaaaaaa")]), null);
  reset();
});
t(".mcp.json changed after the job = one new try", () => {
  touch(mcpFile, T + 60000);
  assert.strictEqual(run([entry("aaaaaaaa")]), null);
  reset();
});
t("local settings saved after the job (approval given) = start as usual", () => {
  touch(localFile, T + 60000);
  assert.strictEqual(run([entry("aaaaaaaa")]), null);
  reset();
});
t("missing, broken or oddly named job data never keeps an agent down", () => {
  assert.strictEqual(run([entry("dddddddd")]), null);
  job("eeeeeeee");
  fs.writeFileSync(path.join(jobsDir, "eeeeeeee", "state.json"), "{not json");
  assert.strictEqual(run([entry("eeeeeeee")]), null);
  assert.strictEqual(run([entry("..\\..\\x")]), null);
  assert.strictEqual(pendingMcpApproval(null, cwd, { jobsDir }), null);
});
t("main.js: the sweep asks before it dispatches", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
  const f = src.slice(src.indexOf("async function ensureAllAgentsBackgroundedImpl("), src.indexOf("const REPIN_AGENT_NAMES_INTERVAL_MS"));
  const iHold = f.indexOf("pendingMcpApproval(");
  assert.ok(iHold > 0 && iHold < f.indexOf("dispatchBackgroundAgent(shell"));
});

t("3 Dec replay: .mcp.json at 16:19:58Z, first copy at 16:30Z, the next 15 sweeps start nothing", () => {
  const first = Date.parse("2026-12-03T16:30:04Z");
  touch(mcpFile, Date.parse("2026-12-03T16:19:58Z"));
  touch(localFile, Date.parse("2026-12-03T10:00:00Z"));
  job("a4fc849b", { createdAt: new Date(first).toISOString() });
  // older finished copies of the same folder stay in the listing and must not matter
  const listing = [entry("11111111", { state: "done", startedAt: first - 3600000 }), entry("a4fc849b", { startedAt: first })];
  let dispatched = 0;
  for (let sweep = 1; sweep <= 15; sweep++) if (!run(listing, first + sweep * 15 * 60000)) dispatched++;
  assert.strictEqual(dispatched, 0);
  reset();
});

fs.rmSync(root, { recursive: true, force: true });
console.log(`approvalHold: ${passed} passed`);
