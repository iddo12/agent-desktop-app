// node tests/sealedAnswers.test.js - src/sealedAnswers.js (sign/verify/sealIntoFile) and the Python verifier shared_tools/ask_iddo.py verify + sealed_verify.py
// (cross-language: Node signs, pure-Python Ed25519 verifies), with the forgery / replay cases.
"use strict";
const fs = require("fs"), path = require("path"), os = require("os"), assert = require("assert"), cp = require("child_process");
const S = require("../src/sealedAnswers");
let fails = 0, skipped = 0; const queue = [];
const t = (name, fn) => queue.push([name, fn]);
// every temp folder is removed when the process ends: they hold seal.key.enc, a name the NAS ransomware monitor
// flags if TEMP points into a folder that is mirrored to the NAS (5 Dec 2026: 12 false "ransomware" files)
const made = [];
process.on("exit", () => { for (const d of made) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { console.log("temp not removed: " + d + " " + e.message); } } });
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "sa-")); made.push(d); return d; };
// stand-in for DPAPI: reversible, not plaintext
const protect = (b) => Buffer.from(Buffer.from(b).toString("base64").split("").reverse().join(""));
const unprotect = (b) => Buffer.from(Buffer.from(b).toString().split("").reverse().join(""), "base64");
const NOW = Date.now();
const mk = (o) => { const dir = tmp(), q = tmp(); return Object.assign({ dir, q, sealer: S.createSealer({ dir, protect, unprotect, now: () => NOW }) }, o); };
const ASK = { id: "20261101-101500-ab12", agent: "Software Engineering", question: "May I write to the production DB?", quick: ["Yes", "No"], created: new Date(NOW - 60000).toISOString() };
const writeAsk = (q, a) => fs.writeFileSync(path.join(q, a.id + ".json"), JSON.stringify(a));
// what the card displayed: by default the file as it is (tests edit it to prove the binding)
const SI = (sl, q, id, text, via, shown) => { let a = null; try { a = JSON.parse(fs.readFileSync(path.join(q, id + ".json"), "utf8")); } catch (e) { /* not open */ } return S.sealIntoFile(sl, q, id, text, via, shown === undefined ? (a && { question: a.question, agent: a.agent, quick: a.quick, context: a.context, merav: a.merav, created: a.created, also_to: a.also_to }) : shown); };
const pubOf = (sealer) => sealer.publicInfo();
const PY = process.env.PYTHON || "python", TOOL = path.join(process.env.SHARED_TOOLS_DIR || path.resolve(__dirname, "..", "..", "shared_tools"), "ask_iddo.py");
const py = (args, env) => cp.spawnSync(PY, [TOOL].concat(args, env && env.PUBDIR && args[0] !== "resolve" ? ["--pub-dir", env.PUBDIR] : []), { encoding: "utf8", env: Object.assign({}, process.env, { ASK_IDDO_TEST: "1" }, env) });

t("a sealed answer verifies (JS)", () => {
  const m = mk(), s = m.sealer.seal(ASK, "Yes", "button");
  assert.deepStrictEqual(S.verify(s, ASK, pubOf(m.sealer), { now: NOW + 1000 }).ok, true);
});
t("question text / agent / quick answers edited after the answer: refused", () => {
  const m = mk(), s = m.sealer.seal(ASK, "Yes", "button"), p = pubOf(m.sealer);
  assert.match(S.verify(s, Object.assign({}, ASK, { question: "May I delete the DB?" }), p, { now: NOW }).reason, /changed/);
  assert.match(S.verify(s, Object.assign({}, ASK, { agent: "Other" }), p, { now: NOW }).reason, /changed/);
  assert.match(S.verify(s, Object.assign({}, ASK, { quick: ["Yes", "No", "Maybe"] }), p, { now: NOW }).reason, /changed/);
});
t("a seal reused for another id is refused", () => {
  const m = mk(), s = m.sealer.seal(ASK, "Yes", "button"), p = pubOf(m.sealer);
  const other = Object.assign({}, ASK, { id: "20261101-101501-ffff" });
  assert.match(S.verify(s, other, p, { now: NOW }).reason, /another question id/);
  const forged = Object.assign({}, s, { id: other.id }); assert.match(S.verify(forged, other, p, { now: NOW }).reason, /signature/);
});
t("changed answer / via / ts / nonce break the signature; a foreign key is refused", () => {
  const m = mk(), s = m.sealer.seal(ASK, "No", "button"), p = pubOf(m.sealer);
  for (const k of [["answer", "Yes"], ["via", "typed"], ["ts", s.ts + 5], ["nonce", "e".repeat(32)]]) assert.match(S.verify(Object.assign({}, s, { [k[0]]: k[1] }), Object.assign({}, ASK), p, { now: NOW + 1000 }).reason, /signature/, k[0]);
  const evil = mk(), e = evil.sealer.seal(ASK, "Yes", "button");
  assert.match(S.verify(e, ASK, pubOf(m.sealer), { now: NOW }).reason, /published/);
  const pe = pubOf(evil.sealer); assert.strictEqual(S.verify(e, ASK, pe, { now: NOW }).ok, true);   // the verifier is only as good as the pub.json it trusts (documented limit)
});
t("record answer must equal the sealed answer", () => {
  const m = mk(), s = m.sealer.seal(ASK, "No", "button");
  assert.match(S.verify(s, Object.assign({}, ASK, { answer: "Yes" }), pubOf(m.sealer), { now: NOW }).reason, /differs/);
});
t("time: future, before the question, too old", () => {
  const m = mk(), s = m.sealer.seal(ASK, "Yes", "button"), p = pubOf(m.sealer);
  assert.match(S.verify(s, ASK, p, { now: NOW - 10 * 60000 }).reason, /future/);
  const late = Object.assign({}, ASK, { created: new Date(NOW + 3600000).toISOString() });          // created is bound, so seal the late-created ask itself
  assert.match(S.verify(m.sealer.seal(late, "Yes", "button"), late, p, { now: NOW }).reason, /older than the question/);
  assert.match(S.verify(s, ASK, p, { now: NOW + 7200000, maxAgeMs: 3600000 }).reason, /allowed age/);
  assert.strictEqual(S.verify(s, ASK, p, { now: NOW + 7200000 }).ok, true);
});
t("clock rollback: signing time never goes below the last seal", () => {
  let clock = NOW; const dir = tmp(); const sl = S.createSealer({ dir, protect, unprotect, now: () => clock });
  const a = sl.seal(ASK, "Yes", "button"); clock = NOW - 86400000;
  const b = sl.seal(Object.assign({}, ASK, { id: "20261101-101502-aaaa" }), "Yes", "button");
  assert.ok(b.ts > a.ts);
  const sl2 = S.createSealer({ dir, protect, unprotect, now: () => NOW - 3600000 });   // after a restart too (ledger on disk)
  assert.ok(sl2.seal(Object.assign({}, ASK, { id: "20261101-101503-bbbb" }), "Yes", "button").ts > b.ts);
});
t("key is wrapped (not plaintext), reused after restart, and a key that cannot be unwrapped is never silently replaced", () => {
  const m = mk(); const k1 = m.sealer.publicInfo();
  const raw = fs.readFileSync(path.join(m.dir, "seal.key.enc")); assert.ok(!raw.toString("latin1").includes("PRIVATE"));
  assert.strictEqual(S.createSealer({ dir: m.dir, protect, unprotect }).publicInfo().kid, k1.kid);
  const broken = S.createSealer({ dir: m.dir, protect, unprotect: () => { throw new Error("other user"); } });
  assert.throws(() => broken.publicInfo(), /cannot be unwrapped/);
  fs.writeFileSync(path.join(m.dir, "pub.json"), "{}");                            // tampered pub.json is healed on load
  S.createSealer({ dir: m.dir, protect, unprotect }).publicInfo(); assert.strictEqual(JSON.parse(fs.readFileSync(path.join(m.dir, "pub.json"), "utf8")).kid, k1.kid);
});
t("sealIntoFile: closed, already sealed, non-quick button text are refused; typed text is sealed", () => {
  const m = mk(); writeAsk(m.q, ASK);
  assert.strictEqual(SI(m.sealer, m.q, "20261101-000000-0000", "Yes", "button").ok, false);                    // not open
  assert.match(SI(m.sealer, m.q, ASK.id, "Delete everything", "button").error, /quick/);
  assert.strictEqual(SI(m.sealer, m.q, "../x", "Yes", "button").ok, false);
  const r = SI(m.sealer, m.q, ASK.id, "Yes", "button"); assert.strictEqual(r.ok, true);
  assert.match(SI(m.sealer, m.q, ASK.id, "No", "button").error, /already sealed/);
  const rec = JSON.parse(fs.readFileSync(path.join(m.q, ASK.id + ".json"), "utf8"));
  assert.strictEqual(rec.answer, "Yes"); assert.strictEqual(S.verify(rec.seal, rec, pubOf(m.sealer), { now: NOW + 1000 }).ok, true);
  const t2 = Object.assign({}, ASK, { id: "20261101-101504-cccc" }); writeAsk(m.q, t2);
  assert.strictEqual(SI(m.sealer, m.q, t2.id, "Yes, but only on staging", "typed").ok, true);
});

t("seal binds what the owner SAW: edited question/agent/quick, missing display are refused; control chars are fine", () => {
  const m = mk(); writeAsk(m.q, ASK); const shown = { question: ASK.question, agent: ASK.agent, quick: ASK.quick, created: ASK.created };
  assert.match(SI(m.sealer, m.q, ASK.id, "Yes", "button", Object.assign({}, shown, { question: "Something harmless?" })).error, /changed since/);
  assert.match(SI(m.sealer, m.q, ASK.id, "Yes", "button", Object.assign({}, shown, { agent: "Other" })).error, /changed since/);
  assert.match(SI(m.sealer, m.q, ASK.id, "Yes", "button", Object.assign({}, shown, { context: "other context" })).error, /changed since/);
  assert.match(SI(m.sealer, m.q, ASK.id, "Yes", "button", null).error, /no displayed question/);
  writeAsk(m.q, Object.assign({}, ASK, { question: "May I delete everything?" }));       // agent edits the file after the card was drawn
  assert.match(SI(m.sealer, m.q, ASK.id, "Yes", "button", shown).error, /changed since/);
  const ctl = Object.assign({}, ASK, { question: "a" + String.fromCharCode(31) + "b" }); writeAsk(m.q, ctl);
  assert.strictEqual(SI(m.sealer, m.q, ASK.id, "Yes", "button", { question: ctl.question, agent: ctl.agent, quick: ctl.quick, created: ctl.created }).ok, true);
});
t("poisoned ledger (year 2099) cannot push seals into the future", () => {
  const m = mk(); fs.mkdirSync(m.dir, { recursive: true }); fs.writeFileSync(path.join(m.dir, "ledger.jsonl"), JSON.stringify({ id: "x", ts: 4102444800000 }) + String.fromCharCode(10));
  const s = m.sealer.seal(ASK, "Yes", "button"); assert.ok(s.ts < NOW + 200000);
});

// ---- v1.194.3 v2 seal: a multi-agent card's also_to list is signed ----
const AT = require("../src/renderer/also-to");
const MULTI = Object.assign({}, ASK, { id: "20261210-101500-a2a2", also_to: ["SEO", "Finance", "software engineering"] });   // the asker's own name is dropped
t("v1 unchanged: no also_to / empty / only the asker -> v1 seal, same fields, same signed bytes as before 1.194.3", () => {
  const m = mk(), p = pubOf(m.sealer);
  for (const a of [ASK, Object.assign({}, ASK, { also_to: [] }), Object.assign({}, ASK, { also_to: ["Software Engineering", " software  engineering "] })]) {
    const s = m.sealer.seal(a, "Yes", "button");
    assert.deepStrictEqual(Object.keys(s), ["v", "id", "answer", "qhash", "via", "ts", "nonce", "kid", "sig"]); assert.strictEqual(s.v, 1);
    assert.ok(S.message(s).equals(Buffer.from(["sealed-answer-v1", s.id, s.answer, s.qhash, s.via, String(s.ts), s.nonce, s.kid].join("\x1f"), "utf8")), "v1 bytes");
    const v = S.verify(s, a, p, { now: NOW + 1000 }); assert.strictEqual(v.ok, true); assert.deepStrictEqual(v.also_to, []);
  }
  writeAsk(m.q, ASK); const r = SI(m.sealer, m.q, ASK.id, "Yes", "button"); assert.deepStrictEqual([r.ok, r.v, r.also_to], [true, 1, []]);
});
t("v2: sealIntoFile signs and RETURNS the also_to list; tampering with the record's or the seal's list fails", () => {
  const m = mk(), p = pubOf(m.sealer); writeAsk(m.q, MULTI);
  const r = SI(m.sealer, m.q, MULTI.id, "Yes", "button"); assert.deepStrictEqual([r.ok, r.v, r.also_to], [true, 2, ["SEO", "Finance"]]);
  const rec = JSON.parse(fs.readFileSync(path.join(m.q, MULTI.id + ".json"), "utf8"));
  assert.strictEqual(rec.seal.v, 2); assert.deepStrictEqual(rec.seal.also_to, ["SEO", "Finance"]);
  assert.ok(S.message(rec.seal).toString("utf8").startsWith("sealed-answer-v2\x1f") && S.message(rec.seal).toString("utf8").endsWith('\x1f["SEO","Finance"]'));
  assert.strictEqual(S.verify(rec.seal, rec, p, { now: NOW + 1000, as: "SEO" }).ok, true);
  assert.strictEqual(S.verify(rec.seal, Object.assign({}, rec, { also_to: ["SEO ", " Finance", "seo", "Software Engineering"] }), p, { now: NOW + 1000, as: "Finance" }).ok, true, "same list after normalising");
  for (const bad of [["SEO", "Finance", "Security"], ["SEO"], ["Finance", "SEO"], undefined]) assert.match(S.verify(rec.seal, Object.assign({}, rec, { also_to: bad }), p, { now: NOW + 1000 }).reason, /also_to\) changed/, JSON.stringify(bad));
  const forged = Object.assign({}, rec.seal, { also_to: ["SEO", "Finance", "Security"] });
  assert.match(S.verify(forged, Object.assign({}, rec, { also_to: forged.also_to }), p, { now: NOW + 1000 }).reason, /signature/, "list edited in BOTH places: the signature fails");
  assert.match(S.verify(Object.assign({}, rec.seal, { v: 1 }), rec, p, { now: NOW + 1000 }).reason, /v1 seal|signature/, "downgrade to v1 fails");
  const noList = Object.assign({}, rec.seal); delete noList.also_to; assert.match(S.verify(noList, rec, p, { now: NOW + 1000 }).reason, /bad also_to/);
});
t("v2 caller (--as): asker and listed agents pass (any case), others fail; v1: only the asker", () => {
  const m = mk(), p = pubOf(m.sealer); writeAsk(m.q, MULTI); SI(m.sealer, m.q, MULTI.id, "Yes", "button");
  const rec = JSON.parse(fs.readFileSync(path.join(m.q, MULTI.id + ".json"), "utf8")), o = (as) => ({ now: NOW + 1000, as });
  for (const ok of ["SEO", "seo", "Finance", "Software Engineering", " finance "]) assert.strictEqual(S.verify(rec.seal, rec, p, o(ok)).ok, true, ok);
  for (const no of ["Security", "SEO Tools", "", "Fin"]) assert.match(S.verify(rec.seal, rec, p, o(no)).reason, /neither the asker nor listed/, no);
  const s1 = m.sealer.seal(ASK, "Yes", "button");
  assert.strictEqual(S.verify(s1, ASK, p, o("software engineering")).ok, true); assert.match(S.verify(s1, ASK, p, o("SEO")).reason, /only the asking agent/);
});

// ---- Python verifier (ask_iddo.py verify / show / list --answered), end to end on temp folders ----
const pyCase = (name, fn) => t("py: " + name, () => {
  if (!fs.existsSync(TOOL)) throw Object.assign(new Error(TOOL + " not found; set SHARED_TOOLS_DIR"), { skip: true });
  const m = mk(); fs.mkdirSync(path.join(m.q, "answered"), { recursive: true });
  const env = { OPEN_QUESTIONS_DIR: m.q, AGENT_DESKTOP_SEALED_DIR: "/nonexistent-attacker-dir", PUBDIR: m.dir }; m.sealer.publicInfo();
  fn(m, env);
});
const answeredPath = (m, id) => path.join(m.q, "answered", id + ".json");
const sealAndClose = (m, ask, text, via) => { writeAsk(m.q, ask); const r = SI(m.sealer, m.q, ask.id, text || "Yes", via || "button"); assert.strictEqual(r.ok, true); fs.renameSync(path.join(m.q, ask.id + ".json"), answeredPath(m, ask.id)); };
pyCase("valid seal: exit 0 and prints just the answer", (m, env) => {
  sealAndClose(m, ASK); const r = py(["verify", ASK.id], env); assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(r.stdout.trim(), "Yes");
  const j = JSON.parse(py(["verify", ASK.id, "--json"], env).stdout); assert.strictEqual(j.answer, "Yes"); assert.strictEqual(j.via, "button");
  assert.match(py(["show", ASK.id], env).stdout, /^seal: sealed by Iddo \(UI\)/);
  const l = JSON.parse(py(["list", "--answered"], env).stdout); assert.strictEqual(l.filter((x) => x.id === ASK.id)[0].seal_status, "sealed by Iddo (UI)");
});
pyCase("agent `resolve` never produces a seal: verify fails, show says unsealed", (m, env) => {
  writeAsk(m.q, ASK); const r = py(["resolve", ASK.id], env); assert.match(r.stdout, /resolved/);
  const v = py(["verify", ASK.id], env); assert.strictEqual(v.status, 1); assert.strictEqual(v.stdout.trim(), ""); assert.match(v.stderr, /unsealed/);
  const rec = JSON.parse(fs.readFileSync(answeredPath(m, ASK.id), "utf8")); assert.strictEqual(rec.seal, undefined); assert.strictEqual(rec.resolved_by, "agent-cli");
  assert.match(py(["show", ASK.id], env).stdout, /^seal: unsealed/);
  const l = JSON.parse(py(["list", "--answered"], env).stdout); assert.match(l.filter((x) => x.id === ASK.id)[0].seal_status, /unsealed/);
});
pyCase("question edited after the answer: python refuses", (m, env) => {
  sealAndClose(m, ASK); const p = answeredPath(m, ASK.id), rec = JSON.parse(fs.readFileSync(p, "utf8"));
  rec.question = "May I wipe the DB?"; fs.writeFileSync(p, JSON.stringify(rec));
  const v = py(["verify", ASK.id], env); assert.strictEqual(v.status, 1); assert.match(v.stderr, /changed after the answer/);
  assert.match(py(["show", ASK.id], env).stdout, /INVALID seal/);
});
pyCase("seal copied into another question's record: refused (id bound)", (m, env) => {
  sealAndClose(m, ASK); const rec = JSON.parse(fs.readFileSync(answeredPath(m, ASK.id), "utf8"));
  const other = Object.assign({}, ASK, { id: "20261101-101599-dddd" }); other.seal = rec.seal; other.answer = "Yes";
  fs.writeFileSync(answeredPath(m, other.id), JSON.stringify(other));
  assert.strictEqual(py(["verify", other.id], env).status, 1);
  const sameText = Object.assign({}, other, { id: "20261101-101598-eeee", seal: Object.assign({}, rec.seal, { id: "20261101-101598-eeee" }) });   // retargeted id: signature
  fs.writeFileSync(answeredPath(m, sameText.id), JSON.stringify(sameText)); assert.match(py(["verify", sameText.id], env).stderr, /signature/);
});
pyCase("hand-written seal / answer changed in record / bad signature: refused", (m, env) => {
  const fake = Object.assign({}, ASK, { answer: "Yes", seal: { v: 1, id: ASK.id, answer: "Yes", qhash: S.qhash(ASK), via: "button", ts: NOW, nonce: "f".repeat(32), kid: m.sealer.publicInfo().kid, sig: Buffer.alloc(64, 7).toString("base64") } });
  fs.writeFileSync(answeredPath(m, ASK.id), JSON.stringify(fake)); assert.match(py(["verify", ASK.id], env).stderr, /signature/);
  fs.rmSync(answeredPath(m, ASK.id)); sealAndClose(m, ASK, "No"); const p = answeredPath(m, ASK.id), rec = JSON.parse(fs.readFileSync(p, "utf8"));
  rec.answer = "Yes"; fs.writeFileSync(p, JSON.stringify(rec)); assert.match(py(["verify", ASK.id], env).stderr, /differs/);
  rec.answer = "No"; rec.seal.answer = "Yes"; fs.writeFileSync(p, JSON.stringify(rec)); assert.strictEqual(py(["verify", ASK.id], env).status, 1);
});
pyCase("different key (pub.json swapped to an attacker) is only as trusted as pub.json; a seal from another key fails against the real one", (m, env) => {
  const evil = mk(); const e = evil.sealer.seal(ASK, "Yes", "button"); const rec = Object.assign({}, ASK, { answer: "Yes", seal: e });
  fs.writeFileSync(answeredPath(m, ASK.id), JSON.stringify(rec)); assert.match(py(["verify", ASK.id], env).stderr, /published/);
});
pyCase("clock: future seal and seal before the question exist: refused; --max-age-hours enforced; missing pub.json refused", (m, env) => {
  const old = Object.assign({}, ASK, { id: "20261101-101510-1111", created: new Date(NOW - 3 * 3600000).toISOString() });
  const sl = S.createSealer({ dir: m.dir, protect, unprotect, now: () => NOW - 2 * 3600000 }); writeAsk(m.q, old);
  assert.strictEqual(SI(sl, m.q, old.id, "Yes", "button").ok, true); fs.renameSync(path.join(m.q, old.id + ".json"), answeredPath(m, old.id));
  assert.strictEqual(py(["verify", old.id], env).status, 0); assert.match(py(["verify", old.id, "--max-age-hours", "1"], env).stderr, /allowed age/);
  const late = Object.assign({}, ASK, { created: new Date(NOW + 3600000).toISOString() }); sealAndClose(m, late);
  assert.match(py(["verify", late.id], env).stderr, /older than the question/);
  const fut = Object.assign({}, ASK, { id: "20261101-101511-2222" }); const sl2 = S.createSealer({ dir: m.dir, protect, unprotect, now: () => NOW + 86400000 }); writeAsk(m.q, fut);
  assert.strictEqual(SI(sl2, m.q, fut.id, "Yes", "button").ok, true); fs.renameSync(path.join(m.q, fut.id + ".json"), answeredPath(m, fut.id));
  assert.match(py(["verify", fut.id], env).stderr, /future/);
  fs.rmSync(path.join(m.dir, "pub.json")); assert.match(py(["verify", old.id], env).stderr, /public key/);
});
pyCase("verify ignores AGENT_DESKTOP_SEALED_DIR from the environment (no self-made pub.json)", (m, env) => {
  const evil = mk(), e = evil.sealer.seal(ASK, "Yes", "button"); fs.writeFileSync(answeredPath(m, ASK.id), JSON.stringify(Object.assign({}, ASK, { answer: "Yes", seal: e })));
  const r = py(["verify", ASK.id], { OPEN_QUESTIONS_DIR: m.q, AGENT_DESKTOP_SEALED_DIR: evil.dir });   // no --pub-dir: the real default location is used
  assert.strictEqual(r.status, 1); assert.strictEqual(r.stdout.trim(), "");
  assert.strictEqual(py(["verify", ASK.id], Object.assign({}, env, { PUBDIR: evil.dir })).status, 0);   // only the explicit test flag takes another key
});
pyCase("context / created / merav edited after the answer: refused; verify prints the question and enforces --expect-*", (m, env) => {
  const a = Object.assign({}, ASK, { context: "only the staging copy" }); sealAndClose(m, a);
  const p = answeredPath(m, a.id), rec = JSON.parse(fs.readFileSync(p, "utf8"));
  const v = py(["verify", a.id, "--expect-agent", "software engineering", "--expect-question", "production DB"], env); assert.strictEqual(v.status, 0, v.stderr); assert.match(v.stderr, /May I write to the production DB.*staging/);
  assert.match(py(["verify", a.id, "--expect-agent", "Other"], env).stderr, /asked by/);
  assert.match(py(["verify", a.id, "--expect-question", "delete"], env).stderr, /does not contain/);
  for (const [k, val] of [["context", "everything"], ["created", new Date(NOW - 5000).toISOString()], ["merav", true]]) { fs.writeFileSync(p, JSON.stringify(Object.assign({}, rec, { [k]: val }))); assert.match(py(["verify", a.id], env).stderr, /changed after/, k); }
});
pyCase("malformed record never crashes show/list (year-0001 created, thin seal)", (m, env) => {
  fs.writeFileSync(answeredPath(m, ASK.id), JSON.stringify(Object.assign({}, ASK, { created: "0001-01-01T00:00:00", seal: { v: 1 } })));
  assert.strictEqual(py(["show", ASK.id], env).status, 0); assert.strictEqual(py(["list", "--answered"], env).status, 0);
});
pyCase("JS/Python hash parity on unicode, control chars, quotes", (m, env) => {
  const a = Object.assign({}, ASK, { question: "שלום é \u{1F600} \"q\" \\ tab\t" + String.fromCharCode(31) + "x", context: "ctx   end", quick: ["כן", "No \"x\""], merav: true });
  sealAndClose(m, a, "כן"); const r = py(["verify", a.id], env); assert.strictEqual(r.stdout.trim(), "כן", r.stderr);
});
pyCase("v2 seal: verifies; --as listed/asker pass, others fail; --json carries also_to", (m, env) => {
  sealAndClose(m, MULTI);
  let r = py(["verify", MULTI.id], env); assert.strictEqual(r.status, 3, r.stderr); assert.match(r.stderr, /names extra agents: pass --as <your own agent name>/); assert.strictEqual(r.stdout.trim(), "");
  r = py(["verify", MULTI.id, "--as", "SEO"], env); assert.strictEqual(r.status, 0, r.stderr); assert.strictEqual(r.stdout.trim(), "Yes");
  assert.match(py(["show", MULTI.id], env).stdout, /^seal: sealed by Iddo \(UI\) for Software Engineering \+ sealed also_to \["SEO","Finance"\]/);
  for (const ok of ["SEO", "seo", "FINANCE", "Software Engineering"]) { r = py(["verify", MULTI.id, "--as", ok], env); assert.strictEqual(r.status, 0, ok + ": " + r.stderr); }
  for (const no of ["Security", "SEO Tools"]) { r = py(["verify", MULTI.id, "--as", no], env); assert.strictEqual(r.status, 1, no); assert.match(r.stderr, /neither the asker nor listed/); assert.strictEqual(r.stdout.trim(), ""); }
  assert.deepStrictEqual(JSON.parse(py(["verify", MULTI.id, "--as", "SEO", "--json"], env).stdout).also_to, ["SEO", "Finance"]);
});
pyCase("v2 seal: also_to edited in the record after the seal fails; edited in seal AND record fails the signature", (m, env) => {
  sealAndClose(m, MULTI); const p = answeredPath(m, MULTI.id), rec = JSON.parse(fs.readFileSync(p, "utf8"));
  fs.writeFileSync(p, JSON.stringify(Object.assign({}, rec, { also_to: ["SEO", "Finance", "Security"] })));
  let r = py(["verify", MULTI.id, "--as", "Security"], env); assert.strictEqual(r.status, 1); assert.match(r.stderr, /also_to\) changed/);
  fs.writeFileSync(p, JSON.stringify(Object.assign({}, rec, { also_to: ["SEO", "Finance", "Security"], seal: Object.assign({}, rec.seal, { also_to: ["SEO", "Finance", "Security"] }) })));
  r = py(["verify", MULTI.id, "--as", "Security"], env); assert.strictEqual(r.status, 1); assert.match(r.stderr, /signature/);
  fs.writeFileSync(p, JSON.stringify(Object.assign({}, rec, { seal: Object.assign({}, rec.seal, { v: 1 }) }))); assert.strictEqual(py(["verify", MULTI.id], env).status, 1, "downgrade to v1");
});
pyCase("v1 seal with --as: only the asker; without --as unchanged", (m, env) => {
  sealAndClose(m, ASK);
  assert.strictEqual(py(["verify", ASK.id], env).status, 0); assert.strictEqual(py(["verify", ASK.id, "--as", "software engineering"], env).status, 0);
  const r = py(["verify", ASK.id, "--as", "SEO"], env); assert.strictEqual(r.status, 1); assert.match(r.stderr, /only the asking agent/);
});
pyCase("JS/Python also_to normaliser parity (soft hyphen, tag chars, variation selectors, Hangul fillers, NFKC full-width, emoji at the 60 cut)", (m, env) => {
  const cp = (...a) => String.fromCodePoint(...a);
  const a = Object.assign({}, ASK, { id: "20261210-101501-b3b3", also_to: [cp(0x53, 0xad, 0x45, 0x4f), cp(0xff33, 0xff25, 0xff2f), cp(0x46, 0xe0041, 0x69, 0xfe0f, 0x6e), "b".repeat(59) + cp(0x1f600) + "z", cp(0x41, 0x3164, 0x115f, 0x42, 0x2003, 0x43), "Ｆｕｌｌ　Ｗｉｄｔｈ ﬁ"] });
  sealAndClose(m, a); const rec = JSON.parse(fs.readFileSync(answeredPath(m, a.id), "utf8"));
  assert.deepStrictEqual(rec.seal.also_to, AT.normalize(a.also_to, a.agent)); assert.strictEqual(rec.seal.also_to.length, 5);
  const r = py(["verify", a.id, "--as", rec.seal.also_to[3], "--json"], env); assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout).also_to, rec.seal.also_to);
});
// ---- v1.194.4 review3 fixes ----
t("1.194.4 MEDIUM-1 JS: a v2 card without --as fails with needsAs; a card with no extras still passes without --as", () => {
  const m = mk(), p = pubOf(m.sealer); writeAsk(m.q, MULTI); SI(m.sealer, m.q, MULTI.id, "Yes", "button");
  const rec = JSON.parse(fs.readFileSync(path.join(m.q, MULTI.id + ".json"), "utf8"));
  const v = S.verify(rec.seal, rec, p, { now: NOW + 1000 }); assert.strictEqual(v.ok, false); assert.strictEqual(v.needsAs, true); assert.strictEqual(v.reason, S.NEED_AS);
  assert.match(S.NEED_AS, /this card names extra agents: pass --as <your own agent name>/);
  assert.deepStrictEqual(S.verify(rec.seal, rec, p, { now: NOW + 1000, as: "software engineering" }).also_to, ["SEO", "Finance"], "the asker gets the signed list (AD checkSeal)");
  const s1 = m.sealer.seal(ASK, "Yes", "button"); assert.strictEqual(S.verify(s1, ASK, p, { now: NOW + 1000 }).ok, true, "no extras: as before");
});
t("1.194.4 MEDIUM-2 JS: a v1 seal next to a non-empty record also_to covers the asker only, never the listed agents or an anonymous caller", () => {
  const m = mk(), p = pubOf(m.sealer), s1 = m.sealer.seal(ASK, "Yes", "button"), rec = Object.assign({}, ASK, { also_to: ["Finance", "SEO"] });
  assert.strictEqual(s1.v, 1);
  assert.strictEqual(S.verify(s1, rec, p, { now: NOW + 1000 }).needsAs, true);
  for (const no of ["Finance", "SEO"]) assert.match(S.verify(s1, rec, p, { now: NOW + 1000, as: no }).reason, /NOT sealed \(v1 seal\)/, no);
  const ok = S.verify(s1, rec, p, { now: NOW + 1000, as: "Software Engineering" }); assert.strictEqual(ok.ok, true); assert.deepStrictEqual(ok.also_to, []);
  assert.strictEqual(S.verify(s1, Object.assign({}, ASK, { also_to: ["software engineering"] }), p, { now: NOW + 1000 }).ok, true, "only the asker listed = no extras");
});
t("1.194.4 LOW-2 JS: unpaired surrogates are removed before anything else; real pairs and tag stripping unchanged", () => {
  assert.deepStrictEqual([AT.clean("S\ud800EO"), AT.clean("\ud83d​\ude00x"), AT.clean("\udc00😀\ud83d"), AT.clean("a\u{1F600}b"), AT.clean("F\u{E0041}in")], ["SEO", "x", "\u{1F600}", "a\u{1F600}b", "Fin"]);
  assert.deepStrictEqual(AT.normalize(["SEO", "S\udfffEO", "\ud800"], "X"), ["SEO"]);
});
pyCase("1.194.4 MEDIUM-2: v1 seal + record also_to: no --as exit 3, listed agents fail, asker passes; show says NOT sealed", (m, env) => {
  sealAndClose(m, ASK); const p = answeredPath(m, ASK.id), rec = JSON.parse(fs.readFileSync(p, "utf8"));
  fs.writeFileSync(p, JSON.stringify(Object.assign({}, rec, { also_to: ["Finance"] })));
  let r = py(["verify", ASK.id], env); assert.strictEqual(r.status, 3, r.stderr); assert.strictEqual(r.stdout.trim(), "");
  r = py(["verify", ASK.id, "--as", "Finance"], env); assert.strictEqual(r.status, 1); assert.match(r.stderr, /NOT sealed \(v1 seal\)/);
  r = py(["verify", ASK.id, "--as", "Software Engineering", "--json"], env); assert.strictEqual(r.status, 0, r.stderr); assert.deepStrictEqual(JSON.parse(r.stdout).also_to, []);
  assert.match(py(["show", ASK.id], env).stdout, /^seal: sealed by Iddo \(UI\) for Software Engineering ONLY; also_to on this record is NOT sealed \(v1\)/);
});
pyCase("1.194.4 LOW-2/3: Python normaliser drops unpaired surrogates like JS; --as compares with lower() like JS", (m, env) => {
  const a = Object.assign({}, ASK, { id: "20261210-101502-c4c4", also_to: ["S\ud800EO", "\ud83d​\ude00x", "Straße", "F\udc00in"] });
  sealAndClose(m, a); const rec = JSON.parse(fs.readFileSync(answeredPath(m, a.id), "utf8"));
  assert.deepStrictEqual(rec.seal.also_to, ["SEO", "x", "Straße", "Fin"]);
  let r = py(["verify", a.id, "--as", "seo", "--json"], env); assert.strictEqual(r.status, 0, r.stderr); assert.deepStrictEqual(JSON.parse(r.stdout).also_to, rec.seal.also_to);
  r = py(["verify", a.id, "--as", "STRASSE"], env); assert.strictEqual(r.status, 1, "casefold would accept STRASSE; JS toLowerCase does not");
  assert.strictEqual(S.verify(rec.seal, rec, pubOf(m.sealer), { now: NOW + 1000, as: "STRASSE" }).ok, false);
  assert.strictEqual(S.verify(rec.seal, rec, pubOf(m.sealer), { now: NOW + 1000, as: "straße" }).ok, true);
});
pyCase("1.194.4 LOW-5: add --also-to uses the shared normaliser (clean + dedupe, THEN cap at 5)", (m, env) => {
  // ask_iddo.py add only accepts --also-to names that match ONE agent folder (CLAUDE.md + .claude-session),
  // so the add runs against a temp workspace (WS_WORKSPACE_ROOT) that holds exactly these agent folders.
  const ws = path.join(m.dir, "ws");
  for (const n of ["SEO", "A", "B", "C", "D", "Software Engineering"]) { fs.mkdirSync(path.join(ws, n, ".claude-session"), { recursive: true }); fs.writeFileSync(path.join(ws, n, "CLAUDE.md"), "test"); }
  const r = py(["add", "--agent", "Software Engineering", "--question", "low5 check?", "--also-to", "SEO,S­EO,A,B,C,D,software engineering"], Object.assign({}, env, { PUBDIR: "", WS_WORKSPACE_ROOT: ws }));
  assert.strictEqual(r.status, 0, r.stderr); const id = r.stdout.match(/\d{8}-\d{6}-[0-9a-f]{4}/)[0]; // add prints the XX-XX card name too
  const d = JSON.parse(fs.readFileSync(path.join(m.q, id + ".json"), "utf8")); assert.deepStrictEqual(d.also_to, ["SEO", "A", "B", "C", "D"]);
});
pyCase("unknown / malformed id",(m, env) => { assert.strictEqual(py(["verify", "20261101-000000-0000"], env).status, 2); assert.strictEqual(py(["verify", "../../x"], env).status, 2); });

(async () => {
  for (const [name, fn] of queue) { try { await fn(); console.log("ok   - " + name); } catch (e) { if (e && e.skip) { skipped++; console.log("SKIP - " + name + " (" + e.message + ")"); continue; } fails++; console.log("FAIL - " + name + "\n" + (e && e.stack || e)); } }
  console.log(fails ? fails + " FAILED" : skipped ? (queue.length - skipped) + " passed, " + skipped + " SKIPPED (Python cases need SHARED_TOOLS_DIR)" : "all " + queue.length + " passed"); process.exit(fails ? 1 : 0);
})();
