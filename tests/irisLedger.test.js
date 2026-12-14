// node tests/irisLedger.test.js - the IRIS outbox ledger (src/iris/ledger.js + tools/iris.js --dry-run). No app, no network.
"use strict";
require("./helpers/tmpCleanup");
const fs = require("fs"), path = require("path"), os = require("os"), assert = require("assert"), cp = require("child_process");
const L = require("../src/iris/ledger");
const IRIS = path.join(__dirname, "..", "tools", "iris.js");
let n = 0;
const t = (name, fn) => { fn(); n++; console.log("ok - " + name); };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "irisledger-"));
const lines = (lp) => fs.readFileSync(lp, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
function run(lp, extra) {
  return cp.spawnSync(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--dry-run"].concat(extra), { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp }), encoding: "utf8" });
}

t("parse: From prefix, subject cut at 60, unknown without prefix", () => {
  assert.deepStrictEqual(L.parse("From Security: " + "x".repeat(100)), { agent: "Security", subject: "x".repeat(60) });
  assert.strictEqual(L.parse("hello there").agent, "unknown");
  assert.strictEqual(L.parse("From Graphics UIUX: hi").agent, "Graphics UIUX");
});
t("delivered send: sent line + delivered line, no content beyond the subject, no pending file", () => {
  const d = tmp(), lp = path.join(d, "sub", "ledger.jsonl");
  const r = run(lp, ["--text", "From Security: " + "a".repeat(70) + "SECRETTAIL"]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(/delivered/.test(r.stdout));
  const l = lines(lp);
  assert.strictEqual(l.length, 2);
  assert.strictEqual(l[0].status, "sent"); assert.strictEqual(l[0].from, "Security"); assert.strictEqual(l[0].peer, "9ANRDEE8GS39PVJJ");
  assert.ok(l[0].subject.length <= 60); assert.ok(l[0].id && l[0].ts);
  assert.strictEqual(l[1].status, "delivered"); assert.strictEqual(l[1].id, l[0].id);
  assert.ok(!fs.readFileSync(lp, "utf8").includes("SECRETTAIL"));
  assert.ok(!fs.existsSync(L.pendingPath(lp)));
});
t("queued send: only 'sent', text kept in the pending file", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const r = run(lp, ["--text", "From Graphics UIUX: please look", "--dry-status", "queued"]);
  assert.strictEqual(r.status, 0, r.stderr);
  const l = lines(lp);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].from, "Graphics UIUX");
  assert.strictEqual(L.readPending(lp)[l[0].id], "From Graphics UIUX: please look");
});
t("unreachable app: logged as undelivered with a local id", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const r = run(lp, ["--text", "no prefix text", "--dry-status", "fail"]);
  assert.strictEqual(r.status, 1);
  const l = lines(lp);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].from, "unknown"); assert.strictEqual(l[0].status, "sent");
  assert.ok(L.readPending(lp)[l[0].id]);
});
t("--ledger-id resend: updates the old entry, delivered clears the pending text", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  run(lp, ["--text", "From Security: again", "--dry-status", "queued"]);
  const id = lines(lp)[0].id;
  const r = run(lp, ["--text", "From Security: again", "--ledger-id", id]);
  assert.strictEqual(r.status, 0, r.stderr);
  const l = lines(lp);
  assert.strictEqual(l.length, 2); assert.strictEqual(l[1].id, id); assert.strictEqual(l[1].status, "delivered"); assert.strictEqual(l[1].resent, true);
  assert.ok(!fs.existsSync(L.pendingPath(lp)));
});
t("--no-ledger writes nothing", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  run(lp, ["--text", "From Security: x", "--no-ledger"]);
  assert.ok(!fs.existsSync(lp));
});
console.log(n + " passed");
