// Roster v1.216.2 (QA F1/F2/F3): the card draws what is sealed, the 1 s settle guard, and no sync fs in the view path.
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
const SRC = (...p) => path.join(__dirname, "..", "src", ...p);
let n = 0; const t = async (name, fn) => { await fn(); n++; };

// ---- a tiny fake DOM, enough for roster.js ----
function mkEl(tag) {
  const e = { tag, children: [], className: "", _text: "", disabled: false, attrs: {}, listeners: {}, hidden: false, title: "", value: "", type: "" };
  e.classList = { add: (c) => { e.className = (e.className + " " + c).trim(); }, remove: (c) => { e.className = e.className.split(" ").filter((x) => x !== c).join(" "); } };
  e.appendChild = (c) => { e.children.push(c); return c; }; e.append = (...cs) => { cs.forEach((c) => e.children.push(c)); };
  e.addEventListener = (ev, fn) => { (e.listeners[ev] = e.listeners[ev] || []).push(fn); }; e.setAttribute = (k, v) => { e.attrs[k] = v; };
  Object.defineProperty(e, "textContent", { get: () => e._text + e.children.map((c) => c.textContent).join(""), set: (v) => { e._text = String(v); e.children = []; } });
  return e;
}
const walk = (e, f) => { f(e); e.children.forEach((c) => walk(c, f)); };
const buttons = (root) => { const o = []; walk(root, (e) => { if (e.tag === "button" && e.className.includes("ro-btn") && e.parentLabel !== "x") o.push(e); }); return o; };

async function load({ cards, attach, attachThrows, liveKnown }) {
  const main = mkEl("div"); let nowMs = 1000000;
  const answers = [], replies = [];
  const timers = [];
  const document = { createElement: mkEl, getElementById: () => main, addEventListener() {}, removeEventListener() {}, body: mkEl("body") };
  const agent = { folder: "Sec", display: "Security", state: "x", wokenByRoster: false, last: null, tasks: { open: 0, blocked: 0, items: [] }, cards, cardsTotal: cards.length };
  const view = { ok: true, liveKnown: liveKnown, limit: 2, status: { on: true, cap: 1, held: [], free: 1, last: null }, agents: [agent], recent: [] };
  const api = { roster: { view: async () => view, set: async () => ({ ok: true }), note: async () => ({ ok: true }) }, dockAskAnswer: async (r) => { answers.push(r); return { ok: true }; }, dockAskReply: async (r) => { replies.push(r); return { ok: true }; } };
  const window = { api, document, rosterView: null, ThyraAsks: { SETTLE_MS: 1000, seqText: () => "05-42", shownOfRow: (c) => ({ id: c.id }) } };
  if (attach) window.AskAttach = { render: () => { if (attachThrows) throw new Error("boom"); const d = mkEl("div"); d.className = "aa-wrap"; d._text = "ATTACHMENT-DRAWN"; return d; } };
  const ctx = { window, document, console, Date: { now: () => nowMs }, setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout() {}, Promise };
  ctx.window.window = window; vm.runInNewContext(fs.readFileSync(SRC("renderer", "roster.js"), "utf8"), ctx);
  window.rosterView.toggle(null);
  await new Promise((r) => setImmediate(r));
  return { main, window, answers, replies, timers, advance: (ms) => { nowMs += ms; }, view };
}
const trusted = { isTrusted: true, preventDefault() {} };
const click = (b, ev) => (b.listeners.click || []).forEach((f) => f(ev || trusted));
const card = (o) => Object.assign({ id: "q1", agent: "Security", seq: 542, question: "Deploy?", context: "", quick: ["Yes", "No"], attachments: [], alsoTo: [], recommend: "Yes", chat: true }, o);

(async () => {
  await t("F1: context, also-to and attachments are drawn on the card", async () => {
    const h = await load({ cards: [card({ context: "CONTEXT-LINE", alsoTo: ["Merav COO"], attachments: [{ kind: "link", ref: "x" }] })], attach: true });
    const txt = h.main.textContent;
    assert.ok(txt.includes("CONTEXT-LINE"), "context drawn"); assert.ok(txt.includes("Your answer goes to Security, Merav COO."), "goes to drawn"); assert.ok(txt.includes("ATTACHMENT-DRAWN"), "attachments drawn");
    assert.ok(buttons(h.main).some((b) => b.textContent === "Yes"), "buttons present when everything is drawn");
  });
  await t("F1: attachments that cannot be drawn give no answer buttons", async () => {
    const h = await load({ cards: [card({ attachments: [{ kind: "link", ref: "x" }] })], attach: false });
    assert.ok(!buttons(h.main).some((b) => b.textContent === "Yes" || b.textContent === "No"), "no Yes/No");
    assert.ok(h.main.textContent.includes("open it in THYRA"));
  });
  await t("F2: no answer within the 1 s settle; two clicks 350 ms apart answer at most nothing; after settle one answer", async () => {
    const h = await load({ cards: [card({ id: "a" }), card({ id: "b", seq: 543 })].slice(0, 1), attach: true });
    let yes = buttons(h.main).find((b) => b.textContent === "Yes");
    assert.strictEqual(yes.disabled, true, "disabled while settling");
    click(yes); h.advance(350); click(yes);
    await new Promise((r) => setImmediate(r)); assert.strictEqual(h.answers.length, 0, "clicks inside the settle window answer nothing");
    h.advance(1000); const t0 = h.timers[h.timers.length - 1]; t0.f();   // the settle repaint
    yes = buttons(h.main).find((b) => b.textContent === "Yes"); assert.strictEqual(yes.disabled, false, "enabled after settle");
    click(yes, { isTrusted: false, preventDefault() {} }); await new Promise((r) => setImmediate(r)); assert.strictEqual(h.answers.length, 0, "scripted click answers nothing");
    click(yes); await new Promise((r) => setImmediate(r)); assert.strictEqual(h.answers.length, 1, "one real click after settle answers once");
  });
  await t("F4: the settle repaint keeps a focused note box, its text and its node (no body rebuild)", async () => {
    const h = await load({ cards: [card()], attach: true });
    let ta = null; walk(h.main, (e) => { if (e.tag === "textarea") ta = e; });
    ta.value = "half-typed note"; ta.listeners.input.forEach((f) => f()); const focused = ta;
    h.advance(1200); h.timers[h.timers.length - 1].f();   // the settle repaint
    let ta2 = null; walk(h.main, (e) => { if (e.tag === "textarea") ta2 = e; });
    assert.strictEqual(ta2, focused, "same textarea node (body not rebuilt), so it keeps focus and caret");
    assert.strictEqual(ta2.value, "half-typed note", "typed text kept");
    assert.strictEqual(buttons(h.main).find((b) => b.textContent === "Yes").disabled, false, "buttons enabled by the settle repaint");
  });
  await t("F2: a changed card list starts a new settle window", async () => {
    const h = await load({ cards: [card()], attach: true });
    h.advance(2000); h.view.agents[0].cards = [card({ id: "z", question: "Other?" })];
    await h.window.rosterView.toggle(null); await h.window.rosterView.toggle(null); await new Promise((r) => setImmediate(r));
    const yes = buttons(h.main).find((b) => b.textContent === "Yes"); assert.strictEqual(yes.disabled, true);
  });
  await t("F3: roster-status/-view read the log async, once per view, cached", async () => {
    const rs = require("../src/rosterSwitch"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosterCards-")), log = path.join(dir, "d.jsonl");
    fs.writeFileSync(log, JSON.stringify({ ts: new Date().toISOString(), agent: "Security", decision: "woke", reason: "r" }) + "\n");
    const calls = { sync: 0, open: 0 }, orig = { rf: fs.readFileSync, ex: fs.existsSync, open: fs.promises.open };
    fs.promises.open = function () { calls.open++; return orig.open.apply(this, arguments); };
    const h = {}; rs.register({ ipcMain: { handle: (c, f) => { h[c] = f; } }, root: dir, decisionsLog: log, agents: () => [{ folder: "Security", display: "Security" }, { folder: "B", display: "B" }, { folder: "C", display: "C" }] });
    fs.readFileSync = function (p) { if (String(p).endsWith("d.jsonl") || String(p).endsWith("slots.json")) calls.sync++; return orig.rf.apply(this, arguments); };
    fs.existsSync = function (p) { if (String(p).endsWith("OFF")) calls.sync++; return orig.ex.apply(this, arguments); };
    try {
      const v = await h["roster-view"]({}); assert.ok(v.ok && v.recent.length === 1 && v.agents[0].wokenByRoster === true && v.status.last.decision === "woke");
      assert.strictEqual(calls.open, 1, "log opened once per view (not 3 times)"); assert.strictEqual(calls.sync, 0, "no sync read of the log/OFF/slots");
      await h["roster-view"]({}); assert.strictEqual(calls.open, 2);
    } finally { fs.readFileSync = orig.rf; fs.existsSync = orig.ex; fs.promises.open = orig.open; }
    // big log: only the tail is read, newest rows intact
    const big = []; for (let i = 0; i < 40000; i++) big.push(JSON.stringify({ ts: "t" + i, agent: "Security", decision: "skipped", reason: "x".repeat(40) }));
    fs.writeFileSync(log, big.join("\n") + "\n"); const v2 = await h["roster-view"]({}); assert.strictEqual(v2.recent[0].at, "t39999");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const yesNo = (h) => buttons(h.main).filter((b) => b.textContent === "Yes" || b.textContent === "No");
  await t("v1.216.4 #1: a question over 600 characters is drawn in full", async () => {
    const q = "A".repeat(600) + "TAIL-END-VISIBLE";
    const h = await load({ cards: [card({ question: q })], attach: true });
    assert.ok(h.main.textContent.includes("TAIL-END-VISIBLE"), "text after char 600 drawn");
  });
  await t("v1.216.4 #2: command, hidden command and no-chat cards get no Yes/No", async () => {
    let h = await load({ cards: [card({ command: "Get-Date", shell: "ps" })], attach: true });
    assert.strictEqual(yesNo(h).length, 0, "no buttons on a command card"); assert.ok(h.main.textContent.includes("Get-Date") && h.main.textContent.includes("open it in THYRA"));
    h = await load({ cards: [card({ commandBad: true })], attach: true });
    assert.strictEqual(yesNo(h).length, 0, "no buttons when the command is hidden"); assert.ok(h.main.textContent.includes("was hidden"));
    h = await load({ cards: [card({ chat: false })], attach: true });
    assert.strictEqual(yesNo(h).length, 0, "no buttons without chat"); assert.ok(h.main.textContent.includes("no chat"));
    h = await load({ cards: [card({ maybeAnswered: true })], attach: true });
    assert.ok(h.main.textContent.includes("Answered already?"), "maybe-answered hint shown"); assert.strictEqual(yesNo(h).length, 2, "plain card still has buttons");
  });
  await t("v1.216.4 #2b: cardView carries command, commandBad, shell, maybeAnswered", async () => {
    const rt = require("../src/rosterTasks"); const v = rt.cardView({ id: "x", command: "dir", commandBad: false, shell: "admin", maybeAnswered: true, chat: false, quick: ["Yes"], question: "q" });
    assert.strictEqual(v.command, "dir"); assert.strictEqual(v.shell, "admin"); assert.strictEqual(v.maybeAnswered, true); assert.strictEqual(v.chat, false); assert.strictEqual(v.commandBad, false);
    assert.strictEqual(rt.cardView({ id: "y", commandBad: true, quick: [], question: "q" }).commandBad, true);
  });
  await t("v1.216.4 #3: attachments that throw while drawing give no buttons", async () => {
    const h = await load({ cards: [card({ attachments: [{ kind: "link", ref: "x" }] })], attach: false });
    // re-run with a throwing renderer
    const main = h.main; assert.ok(main);
    const h2 = await load({ cards: [card({ attachments: [{ kind: "link", ref: "x" }] })], attach: true, attachThrows: true });
    assert.strictEqual(yesNo(h2).length, 0, "no buttons after a render throw"); assert.ok(h2.main.textContent.includes("open it in THYRA"));
  });
  await t("v1.216.4 #4: a rebuild with the same cards restarts the settle window", async () => {
    const h = await load({ cards: [card()], attach: true });
    h.advance(2000); h.timers[h.timers.length - 1].f();
    assert.strictEqual(yesNo(h).find((b) => b.textContent === "Yes").disabled, false, "settled");
    await h.window.rosterView.toggle(null); await h.window.rosterView.toggle(null); await new Promise((r) => setImmediate(r));   // same card list, body rebuilt
    assert.strictEqual(yesNo(h).find((b) => b.textContent === "Yes").disabled, true, "disabled again after an identical rebuild");
  });
  const named = (h, label) => buttons(h.main).find((b) => b.textContent === label);
  await t("v1.217.0: the card's free-text Answer uses THYRA's sealed reply path, settled real clicks only", async () => {
    const h = await load({ cards: [card()], attach: true });
    click(named(h, "Answer"));   // opens the box (the rebuild restarts the settle window)
    let ta = null; walk(h.main, (e) => { if (e.tag === "textarea" && !ta) ta = e; }); ta.value = "  my words  ";
    const send = () => named(h, "Send answer (closes the card)");
    assert.strictEqual(send().disabled, true); click(send()); h.advance(1200); h.timers[h.timers.length - 1].f();
    click(send(), { isTrusted: false, preventDefault() {} }); await new Promise((r) => setImmediate(r)); assert.strictEqual(h.replies.length, 0);
    click(send()); await new Promise((r) => setImmediate(r));
    assert.strictEqual(h.replies.length, 1); assert.strictEqual(JSON.stringify(h.replies[0]), JSON.stringify({ id: "q1", text: "my words", keep: false, shown: { id: "q1" } }));
    assert.strictEqual(h.answers.length, 0);
    for (const o of [{ command: "dir" }, { commandBad: true }, { chat: false }]) assert.ok(!named(await load({ cards: [card(o)], attach: true }), "Answer"), "no free answer on a special card");
  });
  await t("v1.217.0: a numbered Talk to me beside the automatic one is shown once", async () => {
    const h = await load({ cards: [card({ quick: ["1 Logged in", "2 Talk to me", "Talk to me"] })], attach: true });
    assert.strictEqual(buttons(h.main).filter((b) => /talk to me/i.test(b.textContent)).length, 1);
    assert.ok(named(h, "Talk to me") && named(h, "1 Logged in"));
    assert.ok(named(await load({ cards: [card({ quick: ["1 Yes", "2 Talk to me"] })], attach: true }), "2 Talk to me"), "kept when it is the only one");
  });
  await t("v1.217.0: an unreadable session list shows the slots as unknown, not as free", async () => {
    const text = (e) => (e._text || e.textContent || "") + (e.children || []).map(text).join(" ");
    assert.ok(text((await load({ cards: [], liveKnown: false })).main).includes("Slots: -"));
    assert.ok(!text((await load({ cards: [], liveKnown: true })).main).includes("Slots: -"));
  });
  await t("v1.217.0 QA F1: with tasks unavailable no zero and no all-clear is claimed", async () => {
    const h = await load({ cards: [], liveKnown: true });
    h.view.tasksKnown = false; h.view.cardsKnown = true; h.view.agents[0].tasks = { open: 0, blocked: 0, items: [], unknown: true };
    await h.window.rosterView.toggle(null); await h.window.rosterView.toggle(null); await new Promise((r) => setImmediate(r));
    const txt = h.main.textContent;
    assert.ok(txt.includes("Tasks are not available right now."));
    for (const bad of ["0 ready", "Nothing ready", "No idle agent has ready work", "Nothing blocked", "Blocked (0)", "Finished, last 7 days (0)", "Nothing waits on you"]) assert.ok(!txt.includes(bad), bad);
  });
  await t("v1.217.0: a failed Turn OFF shows an error line; a working one does not", async () => {
    for (const [set, bad] of [[async () => { throw new Error("EPERM"); }, true], [async () => ({ ok: false, error: "boolean only" }), true], [async () => ({ ok: true, on: true }), true], [async () => ({ ok: true, on: false }), false]]) {
      const h = await load({ cards: [], liveKnown: true });
      h.window.api.roster.set = set;
      click(named(h, "Turn OFF")); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
      assert.strictEqual(h.main.textContent.includes("Could not turn Roster OFF"), bad);
    }
  });
  console.log("rosterCards.test.js: " + n + " groups passed");
})().catch((e) => { console.error(e); process.exit(1); });
