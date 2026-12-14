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
  assert.deepStrictEqual(L.parse("From Security: " + "word ".repeat(30)), { agent: "Security", subject: ("word ".repeat(30)).trim().slice(0, 60) });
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
  assert.deepStrictEqual(L.readPending(lp), {});
});
t("queued send: 'sent' + 'queued' lines, no pending text (the app retries it itself)", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const r = run(lp, ["--text", "From Graphics UIUX: please look", "--dry-status", "queued"]);
  assert.strictEqual(r.status, 0, r.stderr);
  const l = lines(lp);
  assert.strictEqual(l.length, 2); assert.strictEqual(l[0].from, "Graphics UIUX"); assert.strictEqual(l[1].status, "queued");
  assert.deepStrictEqual(L.readPending(lp), {});
});
t("send waiting for approval: 'pending' line, no pending text", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const r = run(lp, ["--text", "From Security: approve me", "--dry-status", "pending"]);
  assert.strictEqual(r.status, 0, r.stderr);
  const l = lines(lp);
  assert.strictEqual(l.length, 2); assert.strictEqual(l[1].status, "pending");
  assert.deepStrictEqual(L.readPending(lp), {});
});
t("refused by the app: 'refused' line, no text kept anywhere", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const r = run(lp, ["--text", "From Security: leak SECRETTEXT", "--dry-status", "refused"]);
  assert.strictEqual(r.status, 1);
  const l = lines(lp);
  assert.strictEqual(l.length, 2); assert.strictEqual(l[1].status, "refused");
  assert.deepStrictEqual(L.readPending(lp), {});
  assert.ok(!fs.existsSync(L.pendingDir(lp)));
});
t("mask: a 20+ char key and password=abc are hidden in the ledger subject", () => {
  assert.ok(!/sk-ant-api03-AbCdEfGhIjKlMnOp/.test(L.parse("From X: the key is sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv ok").subject));
  assert.ok(/\[hidden\]/.test(L.parse("From X: the key is sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv ok").subject));
  assert.strictEqual(L.parse("From X: password=abc").subject, "password=[hidden]");
  assert.strictEqual(L.parse("From X: api_key = hunter2 done").subject, "key=[hidden] done");
  assert.strictEqual(L.parse("From X: token: abc123").subject, "token=[hidden]");
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  run(lp, ["--text", "From Security: pw password: hunter2 and sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv"]);
  const raw = fs.readFileSync(lp, "utf8");
  assert.ok(!/hunter2|AbCdEfGh/.test(raw), raw);
  assert.ok(!fs.readFileSync(path.join(__dirname, "..", "src", "iris", "ledger.js"), "latin1").includes(""), "no backspace bytes in ledger.js");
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
  run(lp, ["--text", "From Security: again", "--dry-status", "fail"]);
  const id = lines(lp)[0].id;
  assert.ok(L.readPending(lp)[id]);
  const r = run(lp, ["--text", "From Security: again", "--ledger-id", id]);
  assert.strictEqual(r.status, 0, r.stderr);
  const l = lines(lp);
  assert.strictEqual(l.length, 2); assert.strictEqual(l[1].id, id); assert.strictEqual(l[1].status, "delivered"); assert.strictEqual(l[1].resent, true);
  assert.deepStrictEqual(L.readPending(lp), {});
});
t("app closed (no --dry-run): no crash, logged undelivered with the text kept", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const r = cp.spawnSync(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--text", "From Security: app is closed"],
    { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp, APPDATA: d }), encoding: "utf8" });
  assert.strictEqual(r.status, 1);
  assert.ok(!/ReferenceError|before initialization/.test(r.stderr), r.stderr);
  assert.ok(/iris: /.test(r.stderr), r.stderr);
  const l = lines(lp);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].from, "Security"); assert.strictEqual(l[0].status, "sent");
  assert.strictEqual(L.readPending(lp)[l[0].id], "From Security: app is closed");
});
t("app closed + secret-looking text: logged refused, no text kept on disk (review 2026-12-14)", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl"), key = "sk-ant-api03-AbCdEfGhIjKlMnOpQrStUv";
  const r = cp.spawnSync(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--text", "From Security: the key is " + key],
    { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp, APPDATA: d }), encoding: "utf8" });
  assert.strictEqual(r.status, 1);
  assert.deepStrictEqual(L.readPending(lp), {});
  assert.ok(!fs.readFileSync(lp, "utf8").includes(key), "key must not be in the ledger");
  assert.ok(lines(lp).every((x) => x.status !== "undelivered"));
});
t("app closed + --file: entry has agent, subject and the pending text", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl"), f = path.join(d, "note.txt");
  fs.writeFileSync(f, "From Security: from a file");
  const r = cp.spawnSync(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--file", f],
    { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp, APPDATA: d }), encoding: "utf8" });
  assert.strictEqual(r.status, 1);
  const l = lines(lp);
  assert.strictEqual(l.length, 1); assert.strictEqual(l[0].from, "Security"); assert.strictEqual(l[0].subject, "from a file");
  assert.strictEqual(L.readPending(lp)[l[0].id], "From Security: from a file");
});
t("concurrent undelivered sends: every pending text survives (one file per id)", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  const jobs = [];
  for (let i = 0; i < 12; i++) jobs.push(new Promise((res) => {
    const c = cp.spawn(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--text", "From Security: msg" + i, "--dry-run", "--dry-status", "fail"],
      { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp }) });
    c.on("close", res);
  }));
  Promise.all(jobs).then(() => {
    assert.strictEqual(lines(lp).length, 12);
    const p = L.readPending(lp);
    assert.strictEqual(Object.keys(p).length, 12);
    assert.deepStrictEqual(Object.values(p).sort(), Array.from({ length: 12 }, (_, i) => "From Security: msg" + i).sort());
    console.log("ok - concurrent undelivered sends: every pending text survives");
  }).catch((e) => { console.error(e); process.exit(1); });
});
t("--no-ledger writes nothing", () => {
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  run(lp, ["--text", "From Security: x", "--no-ledger"]);
  assert.ok(!fs.existsSync(lp));
});
t("secret-looking text: not even the 60-char subject reaches ledger.jsonl (QA 2026-12-14)", () => {
  const samples = ["the password is Hunter2abc", "pwd Hunter2abc", "pin code is 482913", "token is Hunter2abc", "Bearer Hunter2abcXYZ", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc"];
  for (const smp of samples) {
    const d = tmp(), lp = path.join(d, "ledger.jsonl");
    const r = cp.spawnSync(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--text", "From Security: " + smp],
      { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp, APPDATA: d }), encoding: "utf8" });
    assert.strictEqual(r.status, 1, smp);
    const raw = fs.existsSync(lp) ? fs.readFileSync(lp, "utf8") : "";
    for (const bit of ["Hunter2abc", "482913", "eyJhbGci"]) assert.ok(!raw.includes(bit), smp + " leaked " + bit);
    assert.deepStrictEqual(L.readPending(lp), {});
  }
  const d = tmp(), lp = path.join(d, "ledger.jsonl");
  L.recordSend({ id: "x1", peer: "p", text: "From Security: password is Hunter2abc", state: "refused", path: lp });
  assert.ok(!fs.readFileSync(lp, "utf8").includes("Hunter2abc"));
});
t("ordinary sentences with secret-ish words stay pending (resent later), QA 2026-12-14", () => {
  for (const smp of ["the password reset page is broken", "card sent, password manager updated", "token usage is at 80% today", "the Secret Santa list is ready", "please bring the pin badges"]) {
    const d = tmp(), lp = path.join(d, "ledger.jsonl");
    const r = cp.spawnSync(process.execPath, [IRIS, "send", "--to", "9ANRDEE8GS39PVJJ", "--text", "From Security: " + smp],
      { env: Object.assign({}, process.env, { IRIS_LEDGER_PATH: lp, APPDATA: d }), encoding: "utf8" });
    assert.strictEqual(r.status, 1, smp);
    assert.ok(Object.values(L.readPending(lp)).some((v) => v.includes(smp)), "kept pending: " + smp);
  }
});
console.log(n + " passed");
