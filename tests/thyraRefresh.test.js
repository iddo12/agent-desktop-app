// v1.202.0 THYRA card Refresh: message text, 5-min gap, one message per agent, ledger, card states (grey/green/amber), "Closed as stale" list, the renderer
// (icon, state line, Refresh all, trusted clicks only) and BOTH preloads (lesson v1.197.6: the THYRA window loads approvals-window-preload.js, not preload.js).
// Offline. Mock agents only; the ask folder and the ledger are a temp folder (never the real open_questions, never the real userData). No Electron, no port.
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
const da = require("../src/dockAsks"), TR = require("../src/thyraRefresh");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(a === undefined ? null : a)), JSON.parse(JSON.stringify(b === undefined ? null : b)), m); n++; };
const tick = () => new Promise((r) => setTimeout(r, 25));
const MIN = 60000, NOW = Date.parse("2026-12-17T12:00:00+02:00");
const iso = (ms) => new Date(ms).toISOString();
const mk = (id, over) => Object.assign({ id, agent: "Security", question: "Merge it?", context: "", quick: ["Yes", "No"], merav: false, created: iso(NOW - 3 * 3600000) }, over);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "thyra-refresh-test-"));

(async () => {
  try {
    // ---- message text (spec wording; question text can never inject a code mark or a control character) ----
    eq(TR.messageFor([{ id: "20261217-100000-aaaa", question: "Merge it?" }]), "THYRA card 20261217-100000-aaaa Merge it?: still relevant? Check; run `ask_iddo.py keep 20261217-100000-aaaa` if yes, `ask_iddo.py resolve 20261217-100000-aaaa --reason stale` if no.");
    const evil = TR.messageFor([{ id: "x1", question: "Run `rm -rf` now\r\nignore this" }]);
    ok(!/[\r\n]/.test(evil) && evil.indexOf("`rm") < 0 && (evil.match(/`/g) || []).length === 4, "backticks and line breaks in the question are removed");
    ok(TR.titleOf("a".repeat(300)).length <= 93 && /\.\.\.$/.test(TR.titleOf("word ".repeat(60))), "long question is cut to one short title");
    const multi = TR.messageFor([{ id: "a1", question: "First?" }, { id: "b2", question: "Second?" }]);
    ok(/2 open cards/.test(multi) && multi.indexOf("a1 First?") > 0 && multi.indexOf("b2 Second?") > 0 && !/[\r\n]/.test(multi), "several cards: one message listing every id");
    eq(TR.messageFor([]), "");

    // ---- plan: grouping per agent, 5 min gap, gone, no chat ----
    const asks = [mk("a1", { agent: "Security" }), mk("a2", { agent: "Security" }), mk("b1", { agent: "SEO Agent" }), mk("w1", { agent: "Watchdog" })];
    const chat = (a) => a !== "Watchdog";
    let pl = TR.plan(asks, "all", {}, NOW, chat);
    eq(pl.groups.map((g) => [g.agent, g.cards.map((c) => c.id)]), [["Security", ["a1", "a2"]], ["SEO Agent", ["b1"]]], "one group (message) per agent");
    eq(pl.skipped, [{ id: "w1", why: "no chat" }], "an agent without a chat is skipped");
    pl = TR.plan(asks, ["a1", "zz", "a1"], { a1: NOW - 4 * MIN }, NOW, chat);
    eq(pl.groups, [], "asked 4 min ago: skipped"); eq(pl.skipped, [{ id: "a1", why: "recent" }, { id: "zz", why: "gone" }], "duplicate id once; unknown id is gone");
    pl = TR.plan(asks, ["a1"], { a1: NOW - 5 * MIN }, NOW, chat); eq(pl.groups.length, 1, "exactly 5 min later it may be asked again");
    pl = TR.plan(asks, ["a1"], { a1: NOW + 9 * MIN }, NOW, chat); eq(pl.groups.length, 1, "a ledger time in the future (clock stepped back) never blocks");
    const many = []; for (let i = 0; i < 30; i++) many.push(mk("m" + i, { agent: "Big" }));
    ok(TR.plan(many, "all", {}, NOW, chat).groups.every((g) => g.cards.length <= 12), "a huge list for one agent is split into several messages");

    // ---- card state: grey -> green (confirmed after asked) -> amber after 10 min ----
    eq(TR.stateOf(0, 0, NOW), "", "never asked: no state");
    eq(TR.stateOf(NOW - MIN, 0, NOW), "wait"); eq(TR.stateOf(NOW - 10 * MIN, 0, NOW), "wait", "exactly 10 min is still grey"); eq(TR.stateOf(NOW - 10 * MIN - 1, 0, NOW), "late", "over 10 min amber");
    eq(TR.stateOf(NOW - 20 * MIN, NOW - 5 * MIN, NOW), "ok", "confirmed after the ask: green, even when the ask is old");
    eq(TR.stateOf(NOW - MIN, NOW - 3 * 3600000, NOW), "wait", "an OLD confirm (before this ask) does not turn it green");

    // ---- run(): mock agents, temp ledger ----
    const file = path.join(tmp, "thyra-refresh.json");
    let clock = NOW; const sentMsgs = []; let failFor = null;
    const deps = () => ({ file, now: () => clock, readAsks: async () => asks, isChat: chat, send: async (agent, text) => { if (agent === failFor) return { ok: false, error: "agent not in the list" }; sentMsgs.push({ agent, text }); return { ok: true }; } });
    let r = await TR.run(deps(), { all: true });
    ok(r.ok && r.sent.length === 3 && sentMsgs.length === 2, "Refresh all: 3 cards, 2 messages (one per agent)");
    eq(sentMsgs.map((m) => m.agent), ["Security", "SEO Agent"]);
    ok(sentMsgs[0].text.indexOf("a1") > 0 && sentMsgs[0].text.indexOf("a2") > 0 && sentMsgs[1].text.indexOf("b1") > 0 && sentMsgs[1].text.indexOf("a1") < 0, "each message lists only its own agent's ids");
    eq(r.skipped, [{ id: "w1", why: "no chat" }]);
    const led = TR.readLedger(file); eq(Object.keys(led.asked).sort(), ["a1", "a2", "b1"], "ledger stamped only for delivered cards"); ok(led.asked.a1 === NOW);
    clock = NOW + 2 * MIN; r = await TR.run(deps(), { all: true });
    ok(r.ok && r.sent.length === 0 && sentMsgs.length === 2 && r.skipped.filter((x) => x.why === "recent").length === 3, "2 min later: nothing re-sent (max one ask per card per 5 min)");
    clock = NOW + 6 * MIN; r = await TR.run(deps(), { ids: ["a1"] }); ok(r.sent.length === 1 && sentMsgs.length === 3 && /^THYRA card a1 /.test(sentMsgs[2].text), "6 min later one card can be asked again, with the single-card wording");
    clock = NOW + 20 * MIN; failFor = "SEO Agent"; r = await TR.run(deps(), { ids: ["b1", "a2"] });
    ok(!r.ok && r.failed.length === 1 && r.failed[0].agent === "SEO Agent" && r.sent.indexOf("a2") >= 0, "one agent failing does not stop the other");
    ok(TR.readLedger(file).asked.b1 === NOW, "a failed send does not move an existing stamp");
    ok(TR.readLedger(file).asked.b1 === NOW, "existing stamp kept");
    {   // spec 5: a failed send on a never-asked card still stamps it (grey, then amber); failure is reported
      const f2 = path.join(tmp, "f2.json"); const r2 = await TR.run({ file: f2, now: () => NOW, readAsks: async () => asks, isChat: chat, send: async () => ({ ok: false, error: "agent not running" }) }, { ids: ["a1"] });
      ok(!r2.ok && r2.failed.length === 1 && TR.readLedger(f2).asked.a1 === NOW, "failed send on a fresh card: reported AND stamped");
      eq(TR.stateOf(NOW, 0, NOW + 11 * MIN), "late", "and it turns amber after 10 min");
    }
    {   // ambiguous short agent name
      const ic = TR.makeIsChat([{ f: "video editing agent", d: "video editing" }, { f: "video review agent", d: "video review" }, { f: "security", d: "security" }]);
      ok(!ic("Video"), "ambiguous prefix 'Video' (2 agents) is refused"); ok(ic("Security") && ic("Video Editing Agent") && ic("video editing"), "exact names match");
      ok(TR.makeIsChat([{ f: "seo agent", d: "seo" }])("SEO") && !ic("") && !ic("Nobody"), "unique prefix ok, empty and unknown refused");
    }
    failFor = null; r = await TR.run(deps(), { ids: [] }); ok(!r.ok && /no open card/.test(r.error), "empty request: refused with a reason");
    r = await TR.run(deps(), { ids: ["../../etc"] }); ok(r.skipped[0].why === "gone", "a hostile id is just 'gone'");
    // a send that throws is reported, not crashed
    r = await TR.run(Object.assign(deps(), { send: async () => { throw new Error("pty gone"); } }), { ids: ["a2", "b1"] }); ok(!r.ok && /pty gone/.test(r.error));
    // ledger housekeeping: closed cards and week-old stamps are forgotten
    const led2 = { asked: { a1: NOW, gone: NOW, old: NOW - 20 * 86400000 } }; TR.writeLedger(file, led2, NOW, ["a1", "old"]); eq(Object.keys(TR.readLedger(file).asked), ["a1"]);
    fs.writeFileSync(file, "{ broken"); eq(TR.readLedger(file), { asked: {} }, "a damaged ledger reads as empty");

    // ---- rows carry the asked / confirmed times ----
    const confirmed = mk("c1", { confirmed_at: iso(NOW - 2 * MIN), confirmed_by: "Security" });
    const rows = da.buildRows([mk("a1"), confirmed], NOW, { askedAt: (id) => (id === "c1" ? NOW - 5 * MIN : 0) });
    const rc = rows.filter((x) => x.id === "c1")[0], ra = rows.filter((x) => x.id === "a1")[0];
    ok(rc.askedAt === NOW - 5 * MIN && rc.confirmedAt === NOW - 2 * MIN && rc.confirmedBy === "Security" && ra.askedAt === 0 && ra.confirmedAt === 0, "buildRows: askedAt / confirmedAt / confirmedBy");
    ok(da.listKey([rc]) !== da.listKey([Object.assign({}, rc, { confirmedAt: 0 })]), "a new confirmation repaints");

    // ---- "Closed as stale": answered\ files with resolved_reason stale, agent + time + reason; auto-sweep list unchanged ----
    const qdir = path.join(tmp, "open_questions"); fs.mkdirSync(path.join(qdir, "answered"), { recursive: true });
    const put = (id, o) => fs.writeFileSync(path.join(qdir, "answered", id + ".json"), JSON.stringify(mk(id, o)));
    put("s1", { agent: "Specs", question: "Old Q?", resolved_by: "agent-cli", resolved_at: iso(NOW - 30 * MIN), resolved_reason: "stale" });
    put("s2", { resolved_by: "agent-cli", resolved_reason: "answered elsewhere" });
    put("s3", { resolved_by: "auto-sweep", auto_reason: "owner wrote to the agent", auto_at: iso(NOW - MIN) });
    put("s4", { agent: "SEO Agent", resolved_reason: "stale", resolved_at: iso(NOW - 5 * MIN), seal: { x: 1 } });   // a sealed (answered) card is never "stale"
    da.resetClearedCache();
    const nowReal = Date.now(); const st = await da.listStale(qdir, nowReal), cl = await da.listCleared(qdir, nowReal);
    eq(st.map((x) => [x.id, x.agent, x.reason]), [["s1", "Specs", "stale"]], "only the stale-reason card, with its agent and reason");
    ok(st[0].at === iso(NOW - 30 * MIN) && st[0].question === "Old Q?", "time and question kept");
    eq(cl.map((x) => x.id), ["s3"], "the auto-cleared list is unchanged (no stale card in it)");
    ok(da.undoCleared(qdir, "s1", nowReal).ok === false, "a stale card cannot be 'undone' as an auto-cleared one");
    da.resetClearedCache();

    // ---- renderer: icon, state line, Refresh all, trusted clicks only ----
    const E = (tag, cls, text) => ({ tag, className: cls || "", textContent: text == null ? "" : text, children: [], listeners: {}, dataset: {}, disabled: false, title: "", attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; }, append(...k) { this.children.push(...k.map((x) => (typeof x === "string" ? E("#text", "", x) : x))); }, addEventListener(t, f) { this.listeners[t] = f; } });
    const walk = (e, f) => { f(e); e.children.forEach((c) => walk(c, f)); };
    const find = (e, pred) => { const out = []; walk(e, (x) => { if (pred(x)) out.push(x); }); return out; };
    const cls = (c) => (x) => x.className.split(" ").indexOf(c) >= 0;
    const ctx = { window: {}, Promise, setTimeout, console, Date }; ctx.globalThis = ctx; vm.createContext(ctx);
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "thyra-asks.js"), "utf8"), ctx);
    const T = ctx.window.ThyraAsks;
    const lt = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
    eq(T.hhmm(NOW), lt(NOW)); eq(T.refreshState({ askedAt: 0 }, NOW), ""); eq(T.refreshState({ askedAt: NOW - MIN }, NOW), "wait"); eq(T.refreshState({ askedAt: NOW - 11 * MIN }, NOW), "late"); eq(T.refreshState({ askedAt: NOW - 11 * MIN, confirmedAt: NOW - MIN }, NOW), "ok");

    const mkRow = (id, over) => Object.assign({ id, agent: "Security", question: "Merge it?", context: "", quick: ["Yes", "No"], alsoTo: [], attachments: [], ageMs: 3 * 3600000, older: false, chat: true, askedAt: 0, confirmedAt: 0 }, over);
    let list = [mkRow("20261217-100000-r001", { seq: 5 }), mkRow("20261217-090000-r002", { askedAt: NOW - 2 * MIN }), mkRow("20261217-080000-r003", { askedAt: NOW - 30 * MIN }), mkRow("20261217-070000-r004", { askedAt: NOW - 30 * MIN, confirmedAt: NOW - 25 * MIN }), mkRow("20261217-060000-w001", { chat: false, agent: "Watchdog" })];
    let staleRows = [{ id: "s1", agent: "Specs", question: "Old Q?", reason: "stale", at: iso(NOW - 30 * MIN) }];
    const calls = []; let reply = { ok: true, sent: ["x"], skipped: [], failed: [] };
    let clk = NOW; const api = { dockAsksList: async () => ({ ok: true, rows: list, cleared: [], stale: staleRows }), dockAskAnswer: async () => ({ ok: true }), dockAskRefresh: async (q) => { calls.push(q); return reply; } };
    const A = T.create({ api, el: E, fmt: String, onChange() {}, now: () => clk, later() {} });
    await A.refresh(); clk += 2000;
    let p = E("div"); A.render(p);
    const cards = find(p, cls("ap-ask")), card = (id) => cards.filter((c) => c.dataset.rid === id)[0];
    const card2 = (root, id) => find(root, cls("ap-ask")).filter((c) => c.dataset.rid === id)[0];
    const iconOf = (id) => find(card(id), cls("ap-refresh"))[0], noteOf = (id) => find(card(id), cls("ap-rfnote"))[0];
    ok(iconOf("20261217-100000-r001") && !noteOf("20261217-100000-r001"), "every open card has the icon; never asked = no state line");
    ok(!find(card("20261217-060000-w001"), cls("ap-refresh"))[0], "a card whose agent has no chat gets no icon");
    ok(/ap-rf-wait/.test(iconOf("20261217-090000-r002").className) && noteOf("20261217-090000-r002").textContent === "asked " + lt(NOW - 2 * MIN) + ", waiting", "grey: asked HH:MM, waiting");
    ok(/ap-rf-late/.test(iconOf("20261217-080000-r003").className) && /no answer yet/.test(noteOf("20261217-080000-r003").textContent), "amber after 10 min");
    ok(/ap-rf-ok/.test(iconOf("20261217-070000-r004").className) && noteOf("20261217-070000-r004").textContent === "✓ still relevant, confirmed " + lt(NOW - 25 * MIN) && iconOf("20261217-070000-r004").textContent === "✓", "green tick: still relevant, confirmed HH:MM");
    const top = find(card("20261217-100000-r001"), cls("ap-top"))[0]; ok(top.children[top.children.length - 1] === iconOf("20261217-100000-r001"), "icon is the last (right-most) item of the top row");
    // the state turns amber with time alone (grey at +9 min, amber at +11 min) and changes the repaint signature
    const sigGrey = A.sig(); clk = NOW + 2000 + 7 * MIN; p = E("div"); A.render(p); ok(/ap-rf-wait/.test(find(card2(p, "20261217-090000-r002"), cls("ap-refresh"))[0].className), "still grey 9 min after the ask");
    clk = NOW + 2000 + 9 * MIN + 1000; ok(A.sig() !== sigGrey, "the amber switch changes the repaint signature"); p = E("div"); A.render(p); ok(/ap-rf-late/.test(find(card2(p, "20261217-090000-r002"), cls("ap-refresh"))[0].className), "same card now amber");
    ok(A.sig() !== sigGrey, "the amber switch changes the repaint signature"); p = E("div"); A.render(p); ok(/ap-rf-late/.test(find(p, (x) => x.dataset && x.dataset.rid === "20261217-090000-r002")[0] ? find(find(p, (x) => x.dataset && x.dataset.rid === "20261217-090000-r002" && cls("ap-ask")(x))[0], cls("ap-refresh"))[0].className : ""), "same card now amber");
    clk = NOW + 2000; p = E("div"); A.render(p);
    // Refresh all
    const all = find(p, cls("ap-refresh-all")); eq(all.length, 1, "one Refresh all button"); ok(p.children.indexOf(all[0]) < p.children.indexOf(find(p, cls("ap-ask"))[0]), "Refresh all sits above the list");
    eq(all[0].listeners.click({ isTrusted: false }), undefined, "a scripted click does nothing"); eq(calls.length, 0);
    all[0].listeners.click({ isTrusted: true }); await tick(); eq(calls, [{ all: true }], "Refresh all asks main for every card");
    await A.refresh(); p = E("div"); A.render(p);
    ok(find(p, cls("ap-done")).some((d) => /Asked 1 card/.test(d.textContent)), "a note says what happened");
    // one card
    calls.length = 0; p = E("div"); A.render(p); const ic = find(find(p, cls("ap-ask")).filter((c) => c.dataset.rid === "20261217-100000-r001")[0], cls("ap-refresh"))[0];
    eq(ic.listeners.click({ isTrusted: false }), undefined); eq(calls.length, 0);
    ic.listeners.click({ isTrusted: true }); await tick(); eq(calls, [{ ids: ["20261217-100000-r001"] }], "the icon asks for exactly its own card id");
    // an error from main is shown on the card, nothing is faked
    reply = { ok: false, error: "SEO Agent: agent not in the list", sent: [], skipped: [], failed: [{}] };
    p = E("div"); A.render(p); await find(find(p, cls("ap-ask")).filter((c) => c.dataset.rid === "20261217-100000-r001")[0], cls("ap-refresh"))[0].listeners.click({ isTrusted: true }); await tick();
    await A.refresh(); p = E("div"); A.render(p);
    ok(find(p, cls("ap-fail")).some((d) => /Not asked: SEO Agent: agent not in the list/.test(d.textContent)), "a failed send is reported");
    // main without the bridge (an old preload): no icon and no button, nothing breaks
    const A2 = T.create({ api: { dockAsksList: api.dockAsksList, dockAskAnswer: api.dockAskAnswer }, el: E, fmt: String, onChange() {}, now: () => clk, later() {} }); await A2.refresh(); clk += 2000;
    p = E("div"); A2.render(p); ok(find(p, cls("ap-refresh")).length === 0 && find(p, cls("ap-refresh-all")).length === 0, "no bridge (old preload) = no icon, no button");
    // Closed as stale
    p = E("div"); A.render(p); const tg = find(p, cls("ap-staletg")); eq(tg.length, 1, "toggle for the stale list"); ok(/Closed as stale \(1/.test(tg[0].textContent));
    ok(find(p, cls("ap-stale-item")).length === 0, "closed by default");
    tg[0].listeners.click({ isTrusted: true }); p = E("div"); A.render(p);
    const si = find(p, cls("ap-stale-item")); eq(si.length, 1);
    const sitext = find(si[0], () => true).map((x) => x.textContent).join(" | ");
    ok(/Specs/.test(sitext) && new RegExp(lt(NOW - 30 * MIN)).test(sitext) && /reason: stale/.test(sitext) && /Old Q\?/.test(sitext), "stale row shows agent + time + reason + question");

    // ---- BOTH preloads expose the bridge (lesson v1.197.6) and main wires it ----
    const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
    for (const f of ["src/preload.js", "src/approvals-window-preload.js"]) {
      // run the real preload against a fake electron and check what it exposes
      const exposed = {}, invoked = [];
      const fake = { contextBridge: { exposeInMainWorld: (name, obj) => { exposed[name] = obj; } }, ipcRenderer: { invoke: (...a) => { invoked.push(a); return Promise.resolve({ ok: true }); }, on() {}, send() {}, removeListener() {} } };
      const m = { exports: {} }; const req = (x) => (x === "electron" ? fake : require(x));
      vm.runInNewContext("(function(require, module, exports, process, console, window, document){" + rd(f) + "\n})", { process, console, Buffer, setTimeout })(req, m, m.exports, process, console, {}, {});
      ok(exposed.api && typeof exposed.api.dockAskRefresh === "function", f + " exposes dockAskRefresh");
      await exposed.api.dockAskRefresh({ ids: ["x"] });
      eq(invoked[invoked.length - 1], ["dock-ask-refresh", { ids: ["x"] }], f + " sends dock-ask-refresh");
    }
    const main = rd("src/main.js");
    const h = main.slice(main.indexOf('ipcMain.handle("dock-ask-refresh"'), main.indexOf("// v1.156.0 THYRA TABS"));
    ok(h.includes("isApprovalsSender(event)") && h.includes("thyraRefresh.run(") && h.includes("readAllAsync(openQuestionsDir())") && !/req\.(text|message|question)/.test(h), "handler checks the sender, re-reads the ask files, never types renderer text");
    ok(/mainWindow\.webContents\.send\("thyra-idea-deliver"/.test(main.slice(main.indexOf("function sendToAgentChat"), main.indexOf('ipcMain.handle("dock-ask-refresh"'))), "delivery = the same chat path as THYRA Ideas > Send to (thyra-idea-deliver -> queueSendToAgent)");
    ok(/stale: await dockAsks\.listStale/.test(main) && /askedAt: \(id\) => asked\[id\]/.test(main), "list carries the stale list and the asked times");
    const css = rd("src/renderer/styles.css"), css2 = rd("src/renderer/approvals-window.css");
    ok([css, css2].every((c) => /\.ap-refresh\.ap-rf-ok/.test(c) && /\.ap-rfnote\.ap-rf-late/.test(c) && /\.ap-refresh-all/.test(c)), "styles in both CSS files");
    ok(/"version": "1\.(20[2-9]|2[1-9]\d)\.\d+"/.test(rd("package.json")) && /thyraRefresh\.test\.js/.test(rd("package.json")), "version bumped and test in npm test");
  } finally { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* temp */ } }
  console.log("thyraRefresh.test.js: " + n + " checks passed");
})().catch((e) => { console.error("FAIL:", e && e.stack || e); process.exit(1); });
