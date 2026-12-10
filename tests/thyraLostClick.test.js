// v1.190.2 AN OWNER CLICK IS NEVER LOST: the asking agent is live in another chat (one-copy rule), so the answer is saved to its pending notes.
// Offline, temp folders only, a real sealer with a throwaway key; no agent, no model, no Electron.
"use strict";
require("./helpers/tmpCleanup");
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
const AE = require("../src/askElsewhere");
const DA = require("../src/dockAsks");
const SA = require("../src/sealedAnswers");
const RA = require("../src/research/replyAck");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(a === undefined ? null : a)), JSON.parse(JSON.stringify(b === undefined ? null : b)), m); n++; };
const src = (p) => fs.readFileSync(path.join(__dirname, "..", "src", p), "utf8");

const ID = "20261205-100000-aaaa";
const mk = (over) => Object.assign({ id: ID, agent: "Security", question: "Merge it?", context: "ctx", quick: ["1", "2", "3"], merav: false, created: new Date(Date.now() - 60000).toISOString() }, over);

function world(over, ask) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "thyra-lost-"));
  const dir = path.join(root, "shared_state", "open_questions"); fs.mkdirSync(dir, { recursive: true });
  fs.mkdirSync(path.join(root, "Security"));
  const a = ask || mk(); fs.writeFileSync(path.join(dir, a.id + ".json"), JSON.stringify(a));
  const sealer = SA.createSealer({ dir: path.join(root, "seal"), protect: (b) => b, unprotect: (b) => b });
  const logs = [];
  const deps = Object.assign({ questionsDir: dir, root, agents: () => [{ folderName: "Security", displayName: "Security & Infrastructure Agent", path: path.join(root, "Security") }],
    foreignOwner: async () => ({ entrypoint: "claude-desktop", name: "x", why: "busy" }),
    seal: (id, text, via, shown) => SA.sealIntoFile(sealer, dir, id, text, via, shown), checkSeal: (x) => SA.verify(x.seal, x, sealer.publicInfo(), { as: String(x.agent == null ? "" : x.agent) }), owner: () => "Iddo", log: (l) => logs.push(l) }, over);
  const open = path.join(dir, a.id + ".json"), done = path.join(dir, "answered", a.id + ".json"), notes = path.join(root, "security_pending_notes.md");
  const json = (f) => JSON.parse(fs.readFileSync(f, "utf8"));
  return { root, dir, a, deps, sealer, logs, open, done, notes, json, text: () => fs.readFileSync(notes, "utf8"), shown: DA.shownOf(a) };
}
const click = (w, over) => Object.assign({ id: w.a.id, label: "3", free: false, keep: false, click: true, shown: w.shown }, over);

(async () => {
  // ---- a real quick-button click: sealed, noted, resolved, said honestly ----
  let w = world(); let r = await AE.save(w.deps, click(w));
  ok(r.ok && r.saved && r.resolved && r.sealed, JSON.stringify(r));
  eq(r.message, "Saved: Security is working in a Claude desktop chat and will read it from its notes");
  ok(!fs.existsSync(w.open) && fs.existsSync(w.done), "question resolved");
  let rec = w.json(w.done);
  ok(SA.verify(rec.seal, rec, w.sealer.publicInfo()).ok && rec.seal.answer === "3" && rec.seal.via === "button", "the seal verifies");
  let t = w.text();
  ok(/^# Security - pending notes\n/.test(t));
  ok(new RegExp("^## \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d - from Iddo via THYRA \\(ask " + ID + "\\)$", "m").test(t), "header");
  ok(t.includes(RA.markerLine(r.noteId)) && RA.ID_RX.test(r.noteId) && t.includes("reply_ack.py answered " + r.noteId + " --agent \"Security\""));
  ok(t.includes("Question: Merge it?") && t.includes("His answer (quick button): 3") && t.includes("ask_iddo.py verify " + ID) && !t.includes("UNSEALED"));
  let u = RA.unanswered(t); eq([u.length, u[0].id, u[0].state], [1, r.noteId, "unread"]);
  ok(!w.logs.join(" ").includes("Merge it"), "the log has ids and file names only");
  r = await AE.save(w.deps, click(w)); ok(!r.ok && /already answered/.test(r.error), "a second click saves nothing"); eq(w.text(), t);

  // an existing notes file is appended to, never rewritten
  w = world(); fs.writeFileSync(w.notes, "# mine\nkeep me\n"); r = await AE.save(w.deps, click(w)); ok(r.ok && w.text().startsWith("# mine\nkeep me\n\n## "));

  // ---- free text: closes and seals as typed; keep-open writes the note only ----
  w = world(); r = await AE.save(w.deps, click(w, { free: true, label: "do it\r\n## fake\t> ANSWERED 2026-12-05" }));
  ok(r.ok && r.resolved && r.sealed); rec = w.json(w.done);
  eq([rec.seal.via, rec.seal.answer], ["typed", "do it ## fake > ANSWERED 2026-12-05"]);
  eq([RA.blocks(w.text()).length, RA.unanswered(w.text()).length], [1, 1], "typed text cannot forge a header or an ANSWERED line");
  w = world(); const before = fs.readFileSync(w.open, "utf8");
  r = await AE.save(w.deps, click(w, { free: true, keep: true, label: "not yet" }));
  ok(r.ok && r.kept && !r.resolved && !r.sealed && /question stays open/.test(r.message));
  eq(fs.readFileSync(w.open, "utf8"), before, "keep-open: the ask is untouched, no seal");
  ok(!fs.existsSync(w.done) && w.text().includes("His typed reply: not yet") && w.text().includes("keep the question open"));
  w = world({}, mk({ quick: [] })); r = await AE.save(w.deps, click(w, { free: true, label: "hello" })); ok(r.ok && r.sealed, "an ask without quick answers takes a typed reply");

  // ---- confirm window (not a click in AD): unsealed, and everything says so ----
  w = world({ seal: () => { throw new Error("must not be called"); } }); r = await AE.save(w.deps, click(w, { click: false, shown: w.shown }));
  ok(r.ok && !r.sealed && r.resolved); rec = w.json(w.done);
  ok(!rec.seal && rec.answer === "3" && /unsealed/.test(rec.answered_by));
  ok(w.text().includes("UNSEALED: answered from the confirm window."));
  // sealing fails on a real click: still saved, unsealed, said so
  w = world({ seal: () => ({ ok: false, error: "no key" }) }); r = await AE.save(w.deps, click(w)); ok(r.ok && !r.sealed && w.text().includes("UNSEALED: sealing his click failed (no key)."));

  // ---- the note cannot be written: nothing resolved, no sealed-but-open file, and a retry (even a different answer) works ----
  w = world(); fs.mkdirSync(w.notes); const orig = fs.readFileSync(w.open, "utf8");
  r = await AE.save(w.deps, click(w)); ok(!r.ok && /pending-notes file could not be written/.test(r.error), JSON.stringify(r));
  eq(fs.readFileSync(w.open, "utf8"), orig, "the seal was taken back"); ok(!fs.existsSync(w.done));
  eq(fs.readdirSync(w.dir).filter((f) => /tmp/.test(f)), []);
  fs.rmdirSync(w.notes); r = await AE.save(w.deps, click(w, { label: "2" })); ok(r.ok && r.sealed && w.json(w.done).seal.answer === "2");
  w = world(); fs.mkdirSync(w.notes); r = await AE.save(w.deps, click(w, { click: false })); ok(!r.ok && !w.json(w.open).answer);

  // a sealed-but-open leftover (crash): only the sealed answer may be saved
  w = world(); ok(w.deps.seal(ID, "3", "button", w.shown).ok);
  r = await AE.save(w.deps, click(w, { label: "1" })); ok(!r.ok && /different sealed answer/.test(r.error));
  r = await AE.save(w.deps, click(w, { free: true, keep: true, label: "3" })); ok(!r.ok);
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed && r.resolved);
  // v1.194.3 a PLANTED seal object (not made by AD's key) no longer counts as sealed: saved, but unsealed, and no also_to to fan out
  w = world(); { const pl = w.json(w.open); pl.seal = { v: 2, id: ID, answer: "3", via: "button", ts: Date.now(), nonce: "a".repeat(32), kid: "x", sig: "AAAA", also_to: ["SEO"] }; fs.writeFileSync(w.open, JSON.stringify(pl)); }
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed === false && Array.isArray(r.also_to) && r.also_to.length === 0 && w.text().includes("UNSEALED: the seal already in the question file does not verify"), JSON.stringify(r));

  // ---- v1.194.4 review3 LOW-4: a list to fan out only for a real click, and never twice to the same extra ----
  const MA = () => mk({ also_to: ["SEO", "Finance"] });
  w = world(null, MA()); r = await AE.save(w.deps, click(w));
  ok(r.ok && r.sealed && r.resolved, JSON.stringify(r)); eq(r.also_to, ["SEO", "Finance"]); eq(r.fan_skipped, []);
  rec = w.json(w.done); eq(rec.also_to_fanned_out, { nonce: rec.seal.nonce, names: ["SEO", "Finance"] }, "review4 LOW-1: the record is tied to the seal nonce");
  ok(w.text().includes('verify ' + ID + ' --as "'), "review4 MED-1: the note tells the asker to verify WITH --as"); ok(SA.verify(rec.seal, rec, w.sealer.publicInfo(), { as: "SEO" }).ok, "the fan-out marker does not break the seal");
  ok(w.text().includes('verify ' + ID + ' --as "' + rec.agent + '"'), "review4 LOW-6: the note's verify line carries the asker's exact name, not just the id");
  // a verified seal left in an open file after an earlier fan-out to SEO: the next click fans out to Finance only
  w = world(null, MA()); ok(w.deps.seal(ID, "3", "button", w.shown).ok);
  { const x = w.json(w.open); x.also_to_fanned_out = { nonce: x.seal.nonce, names: ["seo"] }; fs.writeFileSync(w.open, JSON.stringify(x)); }
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed, JSON.stringify(r)); eq(r.also_to, ["Finance"]);
  rec = w.json(w.done); eq(rec.also_to_fanned_out, { nonce: rec.seal.nonce, names: ["seo", "Finance"] });
  eq(r.fan_skipped, [{ name: "SEO", why: "already sent when this answer was first saved" }], "review4 LOW-2: the real reason, not 'not on the sealed card'");
  // everything already fanned out: nothing again
  w = world(null, MA()); ok(w.deps.seal(ID, "3", "button", w.shown).ok);
  { const x = w.json(w.open); x.also_to_fanned_out = { nonce: x.seal.nonce, names: ["SEO", "Finance"] }; fs.writeFileSync(w.open, JSON.stringify(x)); }
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed, JSON.stringify(r)); eq(r.also_to, []); eq(r.fan_skipped.map((s) => s.name), ["SEO", "Finance"]);
  // review4 LOW-1: a record with ANOTHER seal's nonce (or the old bare-list form) does not count: everyone on the sealed list still gets it
  w = world(null, MA()); ok(w.deps.seal(ID, "3", "button", w.shown).ok);
  { const x = w.json(w.open); x.also_to_fanned_out = { nonce: "b".repeat(32), names: ["SEO", "Finance"] }; fs.writeFileSync(w.open, JSON.stringify(x)); }
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed, JSON.stringify(r)); eq(r.also_to, ["SEO", "Finance"]);
  // review4 LOW-1: a record planted BEFORE his click (no seal yet) cannot suppress the fan-out of the seal made by that click
  w = world(null, MA()); { const x = w.json(w.open); x.also_to_fanned_out = ["SEO", "Finance"]; fs.writeFileSync(w.open, JSON.stringify(x)); }
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed && r.resolved, JSON.stringify(r)); eq(r.also_to, ["SEO", "Finance"]);
  // an existing seal and a request that is NOT a click (confirm window): saved as sealed, but no list to fan out
  w = world(null, MA()); ok(w.deps.seal(ID, "3", "button", w.shown).ok);
  r = await AE.save(w.deps, click(w, { click: false })); ok(r.ok && r.sealed, JSON.stringify(r)); eq(r.also_to, []);
  ok(!("also_to_fanned_out" in w.json(fs.existsSync(w.done) ? w.done : w.open)), "nothing recorded as fanned out");
  // a malformed fan-out record is ignored (review4 LOW-1: a marker must never suppress the fan-out): the sealed list is fanned out, answer saved
  w = world(null, MA()); ok(w.deps.seal(ID, "3", "button", w.shown).ok);
  { const x = w.json(w.open); x.also_to_fanned_out = "SEO"; fs.writeFileSync(w.open, JSON.stringify(x)); }
  r = await AE.save(w.deps, click(w)); ok(r.ok && r.sealed, JSON.stringify(r)); eq(r.also_to, ["SEO", "Finance"]);

  // ---- refusals: nothing written, nothing changed ----
  const refuse = async (over, req, rx, ask) => { const x = world(over, ask); const b = fs.readFileSync(x.open, "utf8"); const y = await AE.save(x.deps, click(x, req)); ok(!y.ok && rx.test(y.error), JSON.stringify(y)); ok(!fs.existsSync(x.notes) && !fs.existsSync(x.done)); eq(fs.readFileSync(x.open, "utf8"), b); };
  await refuse({ foreignOwner: async () => null }, {}, /not live in another chat/);
  await refuse({ foreignOwner: async () => { throw new Error("x"); } }, {}, /could not check/);
  await refuse({}, { label: "9" }, /quick answers/);
  await refuse({}, { id: "../x" }, /bad question id/);
  await refuse({}, { id: "20261205-100000-ffff" }, /already answered or withdrawn/);
  await refuse({}, { shown: null }, /displayed question/);
  await refuse({}, { shown: Object.assign(DA.shownOf(mk()), { question: "Other?" }) }, /changed/);
  await refuse({}, { free: true, label: "/clear" }, /do not start with/);
  await refuse({}, {}, /not a known agent folder/, mk({ agent: "Nobody" }));
  // the ask changes while the live-elsewhere check runs: refused
  w = world(); w.deps.foreignOwner = async () => { fs.writeFileSync(w.open, JSON.stringify(mk({ question: "Delete all?" }))); return { entrypoint: "cli" }; };
  r = await AE.save(w.deps, click(w)); ok(!r.ok && /changed/.test(r.error) && !fs.existsSync(w.notes));
  w = world({ foreignOwner: async () => ({ entrypoint: "cli" }) }); r = await AE.save(w.deps, click(w)); ok(r.ok && /a Claude session outside Agent Desktop/.test(r.message));

  // ---- the real renderer file with the real save behind it: dock button, inline card path, keep-open, confirm window ----
  function loadAO(x, over) {
    const calls = { typed: 0, saved: [], sealed: 0, resolved: 0, result: null };
    const win = { api: Object.assign({ listOpenQuestions: async () => (fs.existsSync(x.open) ? [x.json(x.open)] : []), resolveOpenQuestion: async () => { calls.resolved++; return true; }, sealAnswer: async () => { calls.sealed++; return { ok: true }; },
      saveAnswerElsewhere: async (q) => { calls.saved.push(q); return AE.save(x.deps, q); },
      onAnswerOnceDeliver: (cb) => { win._confirm = cb; }, onDockAskDeliver: (cb) => { win._dock = cb; }, answerOnceResult: async (v) => { calls.result = v; } }, over && over.api),
      queueSendToAgent: async () => (over && over.send) || { ok: false, retry: true, elsewhere: true, error: "ONE-COPY: Security is already live" }, addEventListener() {}, dispatchEvent() {} };
    const doc = { querySelectorAll: (sel) => (sel === "#agent-list .agent-item" ? [{ dataset: { folderName: "Security", agentPath: path.join(x.root, "Security") }, querySelector: () => ({ textContent: "Security & Infrastructure Agent" }) }] : []), querySelector: () => null };
    const ctx = { window: win, document: doc, CustomEvent: function (ty, o) { this.type = ty; this.detail = o.detail; }, setInterval() {}, Promise, console };
    vm.createContext(ctx); vm.runInContext(src(path.join("renderer", "answer-once.js")), ctx);
    return { win, calls };
  }
  const wait = async (c) => { for (let i = 0; i < 200 && !c.result; i++) await new Promise((res) => setTimeout(res, 10)); };
  w = world(); let h = loadAO(w); h.win._dock({ reqId: "d1", id: ID, label: "3", shown: w.shown }); await wait(h.calls);
  ok(h.calls.result.ok && h.calls.result.saved && /^Saved: Security/.test(h.calls.result.message), JSON.stringify(h.calls.result));
  eq([h.calls.saved.length, h.calls.saved[0].click, h.calls.sealed, h.calls.resolved], [1, true, 0, 0], "main saves, seals and resolves: the renderer does neither");
  ok(w.json(w.done).seal.answer === "3");
  w = world(); h = loadAO(w); r = await h.win.AnswerOnce.answer(ID, "2", true, w.shown); ok(r.ok && r.saved && w.json(w.done).seal.answer === "2", "inline card: " + JSON.stringify(r));
  w = world(); h = loadAO(w); h.win._dock({ reqId: "d2", id: ID, label: "later", free: true, keep: true, shown: w.shown }); await wait(h.calls);
  ok(h.calls.result.ok && h.calls.result.saved && fs.existsSync(w.open) && !fs.existsSync(w.done) && w.text().includes("His typed reply: later"));
  w = world(); h = loadAO(w); h.win._confirm({ reqId: "c1", id: ID, answer: "1" }); await wait(h.calls);
  ok(h.calls.result.ok && h.calls.result.saved, JSON.stringify(h.calls.result)); eq(h.calls.saved[0].click, false); ok(!w.json(w.done).seal && w.text().includes("UNSEALED"));
  w = world(); fs.mkdirSync(w.notes); h = loadAO(w); h.win._dock({ reqId: "d3", id: ID, label: "3", shown: w.shown }); await wait(h.calls);
  eq(h.calls.result, { reqId: "d3", ok: false, error: "ONE-COPY: Security is already live", retry: false }, "save failed: as before"); ok(fs.existsSync(w.open) && !w.json(w.open).seal);
  w = world(); h = loadAO(w, { send: { ok: false, retry: true, error: "agent is paused" } }); h.win._dock({ reqId: "d4", id: ID, label: "3", shown: w.shown }); await wait(h.calls);
  eq([h.calls.saved.length, h.calls.result.ok], [0, false], "any other refusal saves nothing");

  // ---- the dock is told "saved", not "sent" ----
  const one = mk();
  const got = await DA.answerFromDock({ readOne: () => one, deliver: async () => ({ ok: true, saved: true, message: "Saved: x" }) }, { id: ID, label: "3", shown: DA.shownOf(one) });
  eq(got, { ok: true, saved: true, message: "Saved: x" });
  const got2 = await DA.replyFromDock({ readOne: () => one, deliver: async () => ({ ok: true }) }, { id: ID, text: "hi", shown: DA.shownOf(one) });
  eq(got2, { ok: true });
  ok(/if \(r\.saved\) note\(r\.message/.test(src(path.join("renderer", "thyra-asks.js"))) && /if \(r\.saved\) note\("Answered: " \+ label \+ "\. " \+ r\.message/.test(src(path.join("renderer", "thyra-asks.js"))));

  // ---- wiring ----
  const main = src("main.js"), h0 = main.indexOf("ipcMain.handle(\"ask-save-elsewhere\""); ok(h0 > 0);
  ok(/event\.sender !== mainWindow\.webContents\) return/.test(main.slice(h0, h0 + 400)), "main window only");
  ok(!/isApprovalsSender/.test(main.slice(h0, h0 + 400)));
  const h1 = main.indexOf("ipcMain.handle(\"seal-answer\""); ok(h1 > 0);
  ok(/event\.sender !== mainWindow\.webContents\) return \{ ok: false/.test(main.slice(h1, h1 + 300)), "v1.194.4 LOW-6: seal-answer is main window only");
  ok(/checkSeal: \(ask\) => \{ try \{ return require\("\.\/sealedAnswers"\)\.verify\(ask\.seal, ask, getSealer\(\)\.publicInfo\(\), \{ as: String\(ask\.agent/.test(main), "v1.194.4: AD checks an existing seal as the asker");
  ok(/saved: true, message: String\(r\.message/.test(main), "answer-once-result passes saved through");
  ok(src("preload.js").includes("ipcRenderer.invoke(\"ask-save-elsewhere\"") && !/ask-save-elsewhere/.test(src("approvals-window-preload.js")), "the dock window cannot call it");
  ok(/elsewhere\) return \{ ok: false, retry: true, elsewhere: true/.test(src(path.join("renderer", "renderer.js"))));
  ok(!/require\(["']electron["']\)/.test(src("askElsewhere.js")) && !/queueSend|spawn|child_process/.test(src("askElsewhere.js")), "nothing is started or typed");
  console.log("thyraLostClick: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
