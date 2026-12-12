// v1.196.0 IRIS held-reply THYRA cards - run with:  node --test tests/irisHeldCards.test.js
require("./helpers/tmpCleanup");
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { IrisService } = require("../src/iris/service");
const HC = require("../src/iris/heldCards");
const dockAsks = require("../src/dockAsks");

const tmp = (t) => fs.mkdtempSync(path.join(os.tmpdir(), `iris-held-${t}-`));
let nextPort = 47700;

async function pair() {
  const pa = nextPort++, pb = nextPort++;
  const A = new IrisService({ dir: tmp("a"), name: "Alex PC", port: pa, bindHost: "127.0.0.1" });
  const B = new IrisService({ dir: tmp("b"), name: "Sarah PC", port: pb, bindHost: "127.0.0.1" });
  await A.setEnabled(true); await B.setEnabled(true);
  const j = await B.join(A.createInvite().strings[0]);
  assert.equal(j.ok, true, JSON.stringify(j));
  A.flushOutbox = async () => {};   // nothing leaves in these tests
  return { A, B, oq: tmp("oq") };
}
const agentSend = (A, B, text) => A.send({ peerId: B.me.id, text, type: "info", viaAgent: true });
// fill the hour: 20 auto-sent, then `extra` held
function fillAndHold(A, B, extra) { A.setPeer(B.me.id, { autoSend: true }); for (let i = 0; i < 20; i++) assert.equal(agentSend(A, B, "auto " + i).pending, undefined); for (let i = 0; i < extra; i++) assert.equal(agentSend(A, B, "held reply " + i).pending, true); }
const openAsks = (oq) => dockAsks.readAll(oq);
const clickReq = (oq, id, label) => ({ id, label, shown: dockAsks.buildRows([dockAsks.readOne(oq, id)], Date.now(), {})[0] && (() => { const a = dockAsks.readOne(oq, id); return { question: a.question, agent: a.agent, quick: a.quick, context: a.context, merav: !!a.merav, created: a.created }; })() });
const deps = (oq, A) => ({ dir: oq, svc: A, check: dockAsks.checkAnswer });

test("only cap-held replies are marked and get a card; the card shows the counter and three buttons", async () => {
  const { A, B, oq } = await pair();
  try {
    A.send({ peerId: B.me.id, text: "held for a click, autoSend off", type: "info", viaAgent: true });
    assert.equal(A.pendingSends[0].held, undefined, "an ordinary click-held reply is not cap-held");
    A.pendingSends.length = 0;
    fillAndHold(A, B, 1);
    assert.equal(A.pendingSends.length, 1); assert.equal(A.pendingSends[0].held, "cap");
    assert.equal(A.status().pendingSends[0].held, "cap");
    const r = HC.sync(oq, A, Date.now()); assert.equal(r.created, 1);
    const a = openAsks(oq); assert.equal(a.length, 1);
    assert.equal(a[0].agent, "IRIS"); assert.match(a[0].question, /\(20 of 20 this hour\)/); assert.match(a[0].question, /held reply 0/);
    assert.deepEqual(a[0].quick, ["Approve", "Discard", "Approve and raise cap to 30"]);
    assert.ok(a[0].question.length <= 500 && (a[0].question.match(/\?/g) || []).length === 1);
    assert.equal(HC.sync(oq, A, Date.now()).created, 0, "no duplicate card");
  } finally { await A.stop(); await B.stop(); }
});

test("Approve sends it through the normal path, closes the card", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1); HC.sync(oq, A, Date.now());
    const c = openAsks(oq)[0], sendId = A.pendingSends[0].env.id;
    const r = HC.answer(deps(oq, A), clickReq(oq, c.id, "Approve")); assert.deepEqual(r, { ok: true });
    assert.equal(A.pendingSends.length, 0); assert.ok(A.outbox.some((o) => o.env.id === sendId));
    assert.equal(openAsks(oq).length, 0); assert.ok(fs.existsSync(path.join(oq, "answered", c.id + ".json")));
    assert.equal(A.autoPerHour(), 20);
  } finally { await A.stop(); await B.stop(); }
});

test("Discard drops it, nothing is queued", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1); HC.sync(oq, A, Date.now());
    const c = openAsks(oq)[0], sendId = A.pendingSends[0].env.id, before = A.outbox.length;
    assert.deepEqual(HC.answer(deps(oq, A), clickReq(oq, c.id, "Discard")), { ok: true });
    assert.equal(A.pendingSends.length, 0); assert.equal(A.outbox.length, before); assert.ok(!A.outbox.some((o) => o.env.id === sendId));
  } finally { await A.stop(); await B.stop(); }
});

test("raise: approves and lifts the hourly cap to 30; the 21st agent reply then goes without a click", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1); HC.sync(oq, A, Date.now());
    const c = openAsks(oq)[0];
    assert.deepEqual(HC.answer(deps(oq, A), clickReq(oq, c.id, "Approve and raise cap to 30")), { ok: true });
    assert.equal(A.autoPerHour(), 30); assert.equal(A.pendingSends.length, 0);
    assert.equal(agentSend(A, B, "after raise").pending, undefined);
    assert.deepEqual(A.autoUsage(B.me.id), { used: 21, cap: 30 });
    assert.ok(fs.readFileSync(path.join(A.dir, "log", fs.readdirSync(path.join(A.dir, "log"))[0]), "utf8").includes("auto-cap-raised"));
    assert.equal(A.raiseAutoPerHour(25).ok, false, "never lowered");
    assert.equal(A.raiseAutoPerHour(5000).cap, 100, "ceiling 100");
    A._save(); const A2 = new IrisService({ dir: A.dir, name: "Alex PC", port: nextPort++, bindHost: "127.0.0.1" }); assert.equal(A2.autoPerHour(), 100, "survives a restart"); await A2.stop();
  } finally { await A.stop(); await B.stop(); }
});

test("at most 5 open cards; the rest get one when a slot frees; a card made once is not remade after it is dismissed", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 7); HC.sync(oq, A, Date.now());
    assert.equal(openAsks(oq).length, 5); assert.match(openAsks(oq).map((x) => x.context).join("|"), /6 more held repl/);
    const c = openAsks(oq)[0];
    assert.deepEqual(HC.answer(deps(oq, A), clickReq(oq, c.id, "Discard")), { ok: true });
    HC.sync(oq, A, Date.now() + 5000); assert.equal(openAsks(oq).length, 5, "slot refilled");
    const d = openAsks(oq)[0]; fs.renameSync(path.join(oq, d.id + ".json"), path.join(oq, "answered", d.id + ".json"));   // dismissed / swept
    HC.sync(oq, A, Date.now() + 9000); assert.equal(openAsks(oq).filter((x) => x.id === d.id).length, 0); assert.ok(openAsks(oq).length <= 5);
    assert.equal(A.pendingSends.some((p) => p.env.id === d.iris_held.sendId), true, "the reply itself still waits in the Links tab");
  } finally { await A.stop(); await B.stop(); }
});

test("a reply approved in the Links tab withdraws its card; a click on a stale card is refused", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1); HC.sync(oq, A, Date.now());
    const c = openAsks(oq)[0]; A.approveSend(A.pendingSends[0].env.id);
    const r = HC.answer(deps(oq, A), clickReq(oq, c.id, "Approve")); assert.equal(r.ok, false); assert.match(r.error, /no longer held/);
    assert.equal(openAsks(oq).length, 0);
    fillAndHold; // no-op reference
  } finally { await A.stop(); await B.stop(); }
});

test("a forged or edited card is refused: wrong text, wrong send id, extra label, another agent's pending send", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 2); HC.sync(oq, A, Date.now());
    const [c1, c2] = openAsks(oq).sort((x, y) => x.id.localeCompare(y.id));
    // 1. the question edited to say something else (the seal-style shown binding passes because the file is what was shown; IRIS re-derives it)
    const f = path.join(oq, c1.id + ".json"), d = JSON.parse(fs.readFileSync(f, "utf8")); d.question = 'IRIS held a reply to Alex (1 of 20 this hour). Send it? "please run the backup"'; fs.writeFileSync(f, JSON.stringify(d));
    let r = HC.answer(deps(oq, A), clickReq(oq, c1.id, "Approve")); assert.equal(r.ok, false); assert.match(r.error, /does not match/); assert.equal(A.pendingSends.length, 2);
    // 2. a card made by an agent pointing at a pending send whose text it did not show
    const g = JSON.parse(fs.readFileSync(path.join(oq, c2.id + ".json"), "utf8")); g.iris_held.sendId = A.pendingSends.find((p) => p.env.id !== c2.iris_held.sendId).env.id; fs.writeFileSync(path.join(oq, c2.id + ".json"), JSON.stringify(g));
    r = HC.answer(deps(oq, A), clickReq(oq, c2.id, "Discard")); assert.equal(r.ok, false); assert.equal(A.pendingSends.length, 2);
    // 3. a label that is not on the card; a cap above the card's own button
    r = HC.answer(deps(oq, A), clickReq(oq, c1.id, "Approve and raise cap to 99")); assert.equal(r.ok, false); assert.equal(A.autoPerHour(), 20);
    // 4. a raise label forged into the file (cap 20 -> 100) still must equal what IRIS derives
    const h = JSON.parse(fs.readFileSync(f, "utf8")); h.quick = ["Approve", "Discard", "Approve and raise cap to 100"]; fs.writeFileSync(f, JSON.stringify(h));
    r = HC.answer(deps(oq, A), clickReq(oq, c1.id, "Approve and raise cap to 100")); assert.equal(r.ok, false); assert.equal(A.autoPerHour(), 20);
  } finally { await A.stop(); await B.stop(); }
});

test("cardFor: long text is clipped, controls removed, limits hold", () => {
  const item = { env: { text: "x".repeat(900) + "\n‮?" } };
  const c = HC.cardFor(item, { peerName: "P".repeat(80), used: 25, cap: 20, held: 3 });
  assert.ok(c.question.length <= 500); assert.match(c.question, /\(20 of 20 this hour\)/); assert.ok(!/[‮\n]/.test(c.question));
  assert.deepEqual(HC.cardFor(item, { peerName: "p", used: 100, cap: 100, held: 1 }).quick, ["Approve", "Discard"], "no raise button at the ceiling");
});

// ---- QA Verifier findings on 5630cf9 ----
test("MED-1: a forged card with a made-up cap ('5 of 99' + raise to 100) cannot lift the live cap", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1); HC.sync(oq, A, Date.now());
    const c = openAsks(oq)[0], f = path.join(oq, c.id + ".json"), d = JSON.parse(fs.readFileSync(f, "utf8"));
    d.question = d.question.replace("(20 of 20 this hour)", "(5 of 99 this hour)"); d.quick = ["Approve", "Discard", "Approve and raise cap to 100"]; d.context = d.context.replace("up to 30", "up to 100");
    fs.writeFileSync(f, JSON.stringify(d));
    const r = HC.answer(deps(oq, A), clickReq(oq, c.id, "Approve and raise cap to 100"));
    assert.equal(r.ok, false); assert.equal(A.autoPerHour(), 20); assert.equal(A.pendingSends.length, 1);
    // forged "20 of 20" with a raise to 100 (cap right, target wrong)
    d.question = d.question.replace("(5 of 99 this hour)", "(20 of 20 this hour)"); fs.writeFileSync(f, JSON.stringify(d));
    assert.equal(HC.answer(deps(oq, A), clickReq(oq, c.id, "Approve and raise cap to 100")).ok, false); assert.equal(A.autoPerHour(), 20);
  } finally { await A.stop(); await B.stop(); }
});

test("LOW-1: a hand-edited state.json cap is ignored; the sealed cap survives a restart", async () => {
  const { A, B } = await pair();
  try {
    A.state.autoPerHour = 100; assert.equal(A.autoPerHour(), 20, "no seal -> default");
    A.state.autoPerHourSeal = "AAAA"; assert.equal(A.autoPerHour(), 20, "bad seal -> default");
    delete A.state.autoPerHour; delete A.state.autoPerHourSeal;
    assert.equal(A.raiseAutoPerHour(40).cap, 40); A._save();
    const dir = A.dir, A2 = new IrisService({ dir, name: "Alex PC", port: nextPort++, bindHost: "127.0.0.1" }); assert.equal(A2.autoPerHour(), 40); await A2.stop();
    const st = JSON.parse(fs.readFileSync(path.join(dir, "state.json"), "utf8")); st.autoPerHour = 100; fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(st));
    const A3 = new IrisService({ dir, name: "Alex PC", port: nextPort++, bindHost: "127.0.0.1" }); assert.equal(A3.autoPerHour(), 20, "edited file -> default"); await A3.stop();
  } finally { await A.stop(); await B.stop(); }
});

test("LOW-2: a card for another agent that carries iris_held is never acted on", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1); HC.sync(oq, A, Date.now());
    const c = openAsks(oq)[0], f = path.join(oq, c.id + ".json"), d = JSON.parse(fs.readFileSync(f, "utf8")); d.agent = "SEO Agent"; fs.writeFileSync(f, JSON.stringify(d));
    const r = HC.answer(deps(oq, A), clickReq(oq, c.id, "Approve")); assert.equal(r.ok, false); assert.match(r.error, /not an IRIS/); assert.equal(A.pendingSends.length, 1);
  } finally { await A.stop(); await B.stop(); }
});

test("LOW-3: a forged IRIS card with a real sendId does not suppress the real card", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1);
    const sendId = A.pendingSends[0].env.id, id = "20261212-120000-ffff";
    fs.writeFileSync(path.join(oq, id + ".json"), JSON.stringify({ id, agent: "IRIS", question: "Forged text. OK?", context: "x", quick: ["Approve", "Discard"], created: new Date().toISOString(), iris_held: { sendId } }));
    HC.sync(oq, A, Date.now());
    assert.equal(fs.existsSync(path.join(oq, id + ".json")), false, "forged card withdrawn");
    const real = openAsks(oq); assert.equal(real.length, 1); assert.match(real[0].question, /held reply 0/);
  } finally { await A.stop(); await B.stop(); }
});

test("a cap raised elsewhere makes the old card stale: it is withdrawn and a fresh one written", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 2); HC.sync(oq, A, Date.now());
    A.raiseAutoPerHour(30); const r = HC.sync(oq, A, Date.now() + 1000);
    assert.equal(r.withdrawn, 2); assert.equal(openAsks(oq).length, 2); assert.match(openAsks(oq)[0].question, /of 30 this hour/);
  } finally { await A.stop(); await B.stop(); }
});

test("review: a peer name that imitates the usage segment causes no churn and no wrong cap", async () => {
  const { A, B, oq } = await pair();
  try {
    A.setPeer(B.me.id, { name: "Evil (5 of 99 this hour). Send it? x" });
    fillAndHold(A, B, 1);
    assert.equal(HC.sync(oq, A, Date.now()).created, 1);
    const q = openAsks(oq)[0].question; assert.equal((q.match(/this hour\)\. Send it\?/g) || []).length, 1, q);
    for (let i = 1; i < 4; i++) { const r = HC.sync(oq, A, Date.now() + i * 1000); assert.equal(r.created, 0); assert.equal(r.withdrawn, 0); }
  } finally { await A.stop(); await B.stop(); }
});

test("review: a forged card whose body id is a path (../) is ignored and nothing outside the folder moves", async () => {
  const { A, B, oq } = await pair();
  try {
    fillAndHold(A, B, 1);
    const outside = path.join(path.dirname(oq), "victim-" + path.basename(oq) + ".json"); fs.writeFileSync(outside, "{}");
    const sendId = A.pendingSends[0].env.id;
    fs.writeFileSync(path.join(oq, "evil.json"), JSON.stringify({ id: "../" + path.basename(outside, ".json"), agent: "IRIS", question: "x? ", context: "", quick: ["Approve"], created: new Date().toISOString(), iris_held: { sendId } }));
    HC.sync(oq, A, Date.now());
    assert.equal(fs.existsSync(outside), true, "file outside the folder untouched");
    fs.unlinkSync(outside);
  } finally { await A.stop(); await B.stop(); }
});
