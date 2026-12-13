// v1.195.0 THYRA redesign (spec v3): item splitting, card numbers, recommended = green, filter, "Blocks work" first, Talk to me row, no clamp. Offline, fake DOM.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path"), vm = require("vm");
const da = require("../src/dockAsks");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(a === undefined ? null : a)), JSON.parse(JSON.stringify(b === undefined ? null : b)), m); n++; };
const NOW = Date.parse("2026-12-11T12:00:00+02:00");
const iso = (ms) => new Date(ms).toISOString();
const mk = (id, over) => Object.assign({ id, agent: "Security", question: "Merge it?", context: "", quick: ["Yes", "No", "Talk to me"], merav: false, created: iso(NOW - 3600000) }, over);

(async () => {
  const E = (tag, cls, text) => ({ tag, className: cls || "", textContent: text == null ? "" : text, children: [], listeners: {}, dataset: {}, disabled: false, title: "", attrs: {},
    setAttribute(k, v) { this.attrs[k] = v; }, append(...k) { this.children.push(...k.map((x) => (typeof x === "string" ? E("#text", "", x) : x))); }, addEventListener(t, f) { this.listeners[t] = f; } });
  const walk = (e, f) => { f(e); e.children.forEach((c) => walk(c, f)); };
  const find = (e, pred) => { const out = []; walk(e, (x) => { if (pred(x)) out.push(x); }); return out; };
  const cls = (c) => (x) => x.className.split(" ").indexOf(c) >= 0;
  const ctx = { window: {}, Promise, setTimeout, console }; ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "thyra-asks.js"), "utf8"), ctx);
  const T = ctx.window.ThyraAsks;

  // ---- card numbers: 233 -> 02-33, 1111 -> 11-11, 12345 -> 012-345 ----
  eq(T.seqText(233), "02-33"); eq(T.seqText(1111), "11-11"); eq(T.seqText(1), "00-01"); eq(T.seqText(9999), "99-99"); eq(T.seqText(10000), "010-000"); eq(T.seqText(123), "01-23"); eq(T.seqText(0), ""); eq(T.seqText("x"), "");

  // ---- splitting options written inside the question ----
  const s1 = T.splitItems("Does that cover all four? (a) Preferred Sources button, (b) video sitemap, (c) tag cleanup. Please answer once.");
  eq(s1.items.map((i) => i.key), ["A", "B", "C"]); eq(s1.intro, "Does that cover all four?"); eq(s1.items[0].text, "Preferred Sources button"); eq(s1.items[2].text, "tag cleanup."); eq(s1.tail, "Please answer once.");
  const s2 = T.splitItems("Which server? 1. The new 1.31 one 2) The old one");
  eq(s2.items.map((i) => i.key), ["1", "2"]); eq(s2.tail, "");
  const s3 = T.splitItems("What now? 1 = keep the cartridge (default) 2 = side-loading 3 = talk to me");
  eq(s3.items.map((i) => i.key), ["1", "2", "3"]); eq(s3.items[0].text, "keep the cartridge (default)"); eq(s3.intro, "What now?");
  eq(T.splitItems("Do it? 1: yes 2: no").items.length, 2); eq(T.splitItems("Pick 1 - fast 2 - slow").items.length, 2);
  eq(T.splitItems("Use 2 filters at 1.5 m, then 10:30 or 3 = x"), null, "numbers inside normal text are not options");
  eq(T.splitItems("Version 1. 2. mess"), null, "empty items are prose, not a list");
  eq(T.splitItems("Only one (a) marker here?"), null, "one marker is not a list");
  eq(T.splitItems("Plain question with version 1.31 and no list?"), null);
  eq(T.splitItems("Out of order (b) first (a) second"), null, "must start at a or 1");
  eq(T.splitItems(""), null); eq(T.splitItems(null), null);

  // ---- buildRows passes the new fields; a recommend that is no quick answer is dropped ----
  const rows = da.buildRows([mk("20261211-100000-aaaa", { seq: 233, recommend: "Yes", blocks: true }), mk("20261211-110000-bbbb", { recommend: "Maybe", seq: "7" }), mk("20261211-090000-cccc", { kind: "note" })], NOW);
  const by = (id) => rows.filter((r) => r.id.endsWith(id))[0];
  eq([by("aaaa").seq, by("aaaa").recommend, by("aaaa").blocks], [233, "Yes", true]); eq([by("bbbb").seq, by("bbbb").recommend, by("bbbb").blocks], [0, "", false]); eq(by("cccc").kind, "ask");
  ok(da.listKey([by("aaaa")]) !== da.listKey([Object.assign({}, by("aaaa"), { recommend: "No" })]), "a changed recommendation repaints");

  // ---- render ----
  const mkRow = (id, over) => Object.assign({ id, agent: "Security", question: "Merge it?", context: "", quick: ["Yes", "No", "Talk to me"], alsoTo: [], attachments: [], ageMs: 60000, older: false }, over);
  const list = [
    mkRow("20261211-100000-aaaa", { seq: 233, agent: "SEO Agent", question: "Cover all four? (a) one thing, (b) <b>two</b> things. Thanks for answering", recommend: "Yes" }),
    mkRow("20261211-090000-bbbb", { seq: 232, agent: "Security", blocks: true }),
    mkRow("20261211-080000-cccc", { seq: 0, agent: "Security", question: "x".repeat(560) + "?", quick: ["Go", "Stop"] }),
  ];
  const api = { dockAsksList: async () => ({ ok: true, rows: list }), dockAskAnswer: async () => ({ ok: true }), dockAskDismiss: async () => ({ ok: true }) };
  let clock = NOW; const A = T.create({ api, el: E, fmt: String, onChange() {}, now: () => clock, later() {} });
  await A.refresh(); clock += 2000;
  let p = E("div"); A.render(p);
  const cards = find(p, cls("ap-ask"));
  eq(cards.length, 3);
  eq(find(cards[0], cls("ap-num"))[0].textContent, "02-32", "Blocks work card first, numbered 02-32");
  eq(find(cards[0], cls("ap-blocks")).length, 1);
  eq(find(cards[1], cls("ap-num"))[0].textContent, "02-33");
  eq(find(cards[2], cls("ap-num"))[0].textContent, "#cccc", "an ask without a seq falls back to the old #xxxx");
  // full text, no truncation, nothing written as HTML
  eq(find(cards[2], cls("ap-q"))[0].textContent, "x".repeat(560) + "?", "560 characters shown in full");
  ok(find(p, (x) => /\.\.\.|…/.test(x.textContent) && cls("ap-q")(x)).length === 0, "no ellipsis added");
  const items = find(cards[1], cls("ap-it")); eq(items.length, 2); eq(items[1].children[1].textContent, "<b>two</b> things.", "hostile markup stays plain text");
  eq(find(cards[1], cls("ap-tail"))[0].textContent, "Thanks for answering");
  ok(find(p, (x) => x.tag === "button" && x.innerHTML !== undefined).length === 0 && !JSON.stringify(find(p, () => true).map((x) => Object.keys(x))).includes("innerHTML"), "no innerHTML anywhere");
  // buttons: label only, green only for the recommendation, Talk to me is in the second row (once)
  const b1 = find(cards[1], cls("ap-qbtn")); eq(b1.map((b) => b.children[0].textContent), ["Yes", "No"]);
  eq(find(cards[1], cls("ap-rec")).length, 1); ok(find(b1[0], (x) => x.textContent === "Recommended").length === 1, "the word RECOMMENDED sits on the green button");
  eq(find(cards[0], cls("ap-rec")).length, 0, "no recommend = no green button");
  eq(find(p, cls("ap-talk")).length, 2, "one Talk to me per card that has it (the third has none)"); ok(find(p, cls("ap-qbtn")).every((b) => b.children[0].textContent !== "Talk to me"), "Talk to me is not in the answer row");
  ok(find(p, cls("ap-qbtn")).every((b) => !b.children.some((c) => /^\d$/.test(c.textContent))), "no number badge on the buttons");
  // a click on the green button answers with exactly its label
  const calls = []; api.dockAskAnswer = async (req) => { calls.push(req.label); return { ok: true }; };
  b1[0].listeners.click({ isTrusted: true }); await new Promise((r) => setTimeout(r, 10)); eq(calls, ["Yes"]);

  // ---- 13 Dec: "Blocking: <agent>" tag and a command box with a Copy button labelled with the shell ----
  const r2 = da.buildRows([mk("20261213-100000-dddd", { seq: 286, blocks: true, blocks_agent: "  Legal   Agent ", command: "Get-Date", shell: "admin" }), mk("20261213-110000-eeee", { blocks_agent: "X", command: "Get-Date", shell: "cmd" })], NOW);
  const by2 = (id) => r2.filter((r) => r.id.endsWith(id))[0];
  eq([by2("dddd").blocksAgent, by2("dddd").command, by2("dddd").shell], ["Legal Agent", "Get-Date", "admin"]);
  eq([by2("eeee").blocksAgent, by2("eeee").command], ["", ""], "no blocks flag = no tag; unknown shell = no command box");
  ok(da.listKey([by2("dddd")]) !== da.listKey([Object.assign({}, by2("dddd"), { blocksAgent: "Other" })]), "a changed blocked agent repaints");
  const apiC = { dockAsksList: async () => ({ ok: true, rows: [mkRow("20261213-100000-dddd", { seq: 286, blocks: true, blocksAgent: "Legal Agent", command: "Get-Date; hostname", shell: "admin" }), mkRow("20261213-110000-ffff", { command: "dir", shell: "ps" })] }), dockAskAnswer: async () => ({ ok: true }), dockAskDismiss: async () => ({ ok: true }) };
  let clk2 = NOW; const AC = T.create({ api: apiC, el: E, fmt: String, onChange() {}, now: () => clk2, later() {} });
  await AC.refresh(); clk2 += 2000; const pc = E("div"); AC.render(pc);
  eq(find(pc, cls("ap-blocks"))[0].textContent, "Blocking: Legal Agent");
  eq(find(pc, cls("ap-cmd-shell")).map((x) => x.textContent), ["Run in Administrator PowerShell (1 line, 18 characters)", "Run in PowerShell (1 line, 3 characters)"]);
  // security review 13 Dec: a command with bidi / zero-width / control / non-ASCII characters is hidden, never copied
  const evil = ["del a‮b", "dir​", "dir\u0007", "dіr", "x".repeat(2001)].map((c, i) => da.buildRows([mk("20261213-12000" + i + "-gggg", { command: c, shell: "admin" })], NOW)[0]);
  ok(evil.every((r) => r.command === "" && r.commandBad === true), "hostile or odd command text never becomes a command box");
  eq(da.buildRows([mk("20261213-130000-hhhh", { command: "a\r\nb\tc", shell: "ps" })], NOW)[0].command, "a\nb\tc", "newline and tab are fine");
  const pe = E("div"); const apiE = { dockAsksList: async () => ({ ok: true, rows: [mkRow("20261213-120000-gggg", { commandBad: true })] }), dockAskAnswer: async () => ({ ok: true }), dockAskDismiss: async () => ({ ok: true }) };
  const AE = T.create({ api: apiE, el: E, fmt: String, onChange() {}, now: () => NOW + 2000, later() {} }); await AE.refresh(); AE.render(pe);
  eq(find(pe, cls("ap-cmd")).length, 0); ok(find(pe, cls("ap-msg")).some((x) => /hidden/.test(x.textContent)), "the card says why the command is hidden");
  eq(find(pc, cls("ap-cmd-code")).map((x) => x.textContent), ["Get-Date; hostname", "dir"]);
  eq(find(pc, cls("ap-cmd-copy")).length, 2);

  // ---- filter: one chip at a time, counts, heading "(1 of 3)", survives a refresh ----
  await A.refresh(); clock += 2000; p = E("div"); A.render(p);
  const chips = find(p, cls("ap-chip")); eq(chips.map((c) => c.children[0].textContent.trim()), ["All", "Security", "SEO Agent"], "All, then agents by count");
  eq(chips.map((c) => c.children[1].textContent), ["3", "2", "1"]);
  eq(chips.map((c) => c.attrs["aria-pressed"]), ["true", "false", "false"]);
  chips[2].listeners.click({ isTrusted: false }); p = E("div"); A.render(p); eq(find(p, cls("ap-ask")).length, 3, "a scripted click on a chip does nothing");
  chips[2].listeners.click({ isTrusted: true }); p = E("div"); A.render(p);
  eq(find(p, cls("ap-ask")).length, 1); eq(find(p, cls("ap-sec"))[0].textContent, "Questions for you (1 of 3)");
  eq(find(p, cls("ap-chip")).map((c) => c.attrs["aria-pressed"]), ["false", "false", "true"]);
  await A.refresh(); p = E("div"); A.render(p); eq(find(p, cls("ap-ask")).length, 1, "the filter survives a refresh");
  find(p, cls("ap-chip"))[0].listeners.click({ isTrusted: true }); p = E("div"); A.render(p); eq(find(p, cls("ap-ask")).length, 3);

  // ---- v1.195.1 legacy asks: quick labels "1","2","3" + bands; "talk to me" band = the built-in; (default) is a tag, never green ----
  const leg = mkRow("20261211-070000-dddd", { seq: 228, agent: "Product Development Agent", question: "Pegasus r31 filters: what now? 1 = keep the cartridge and add a click detent (default). 2 = side-loading slots, filters slide out sideways once the tray is out. 3 = talk to me.", quick: ["1", "2", "3", "Talk to me"] });
  api.dockAsksList = async () => ({ ok: true, rows: [leg] }); const B = T.create({ api, el: E, fmt: String, onChange() {}, now: () => clock, later() {} });
  await B.refresh(); clock += 2000; p = E("div"); B.render(p);
  const lc = find(p, cls("ap-ask"))[0];
  eq(find(lc, cls("ap-it")).length, 2, "the talk-to-me band is dropped: 2 bands");
  const lb = find(lc, cls("ap-qbtn")); eq(lb.length, 2, "the bare 3 button is dropped: 2 answer buttons");
  eq(lb.map((b) => b.children[0].textContent), ["1  Keep the cartridge and add a click\u2026", "2  Side-loading slots, filters slide out…"], "bare digit buttons show the band words, trimmed to 40");
  eq(find(lc, cls("ap-talk")).length, 1, "one built-in Talk to me"); eq(find(lc, cls("ap-rec")).length, 0, "(default) in the text is not a recommendation: nothing green");
  eq(find(lc, cls("ap-deftag")).length, 1, "(default) becomes an outlined tag"); eq(find(lc, cls("ap-deftag"))[0].textContent, "default");
  let sent = []; api.dockAskAnswer = async (rq) => { sent.push(rq.label); return { ok: true }; }; lb[1].listeners.click({ isTrusted: true }); await new Promise((r) => setTimeout(r, 10)); eq(sent, ["2"], "the answer sent is still the stored label");
  eq(T.splitItems("Pick? (a) fast (b) none of these").items.length, 2);

  // ---- CSS: no clamp left on .ap-q ----
  for (const f of ["approvals-window.css", "styles.css"]) {
    const css = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", f), "utf8");
    const qrules = css.split("\n").filter((l) => /^#approvals-popup \.ap-q[ .{]/.test(l));
    ok(qrules.length >= 1 && qrules.every((l) => !/line-clamp/.test(l)), f + ": .ap-q has no line clamp");
  }
  // ---- v1.195.2 compact answer buttons (>= 36 px touch target, small padding/font) ----
  for (const f of ["approvals-window.css", "styles.css"]) {
    const css = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", f), "utf8");
    const rule = css.split("\n").filter((l) => /^#approvals-popup \.ap-answers \.ap-qbtn \{/.test(l))[0] || "";
    const mh = +((rule.match(/min-height:\s*(\d+)px/) || [])[1] || 0), fs1 = +((rule.match(/font-size:\s*(\d+)px/) || [])[1] || 99);
    ok(mh >= 36 && mh <= 38, f + ": answer button min-height 36-38 px (was 46)"); ok(fs1 <= 13, f + ": answer button font <= 13 px"); ok(/padding:\s*3px 10px/.test(rule), f + ": compact padding");
  }

  // ---- v1.195.2 the list stays where the owner was after an answer / filter / refresh ----
  const mkBox = (rids, focusRid, focusBtn) => {
    const btn = (rid, i) => ({ tagName: "BUTTON", disabled: false, textContent: "b" + i, focused: false, classList: { contains: (c) => c === "ap-qbtn" && i > 0 }, focus() { this.focused = true; ctx.document.activeElement = this; } });
    const items = rids.map((rid) => { const it = { dataset: { rid }, btns: [0, 1, 2].map((i) => btn(rid, i)) }; it.btns.forEach((b) => { b.closest = (sel) => (sel === ".ap-ask" ? it : null); }); it.querySelectorAll = () => it.btns; it.querySelector = (s) => (/ap-qbtn/.test(s) ? it.btns[1] : it.btns[0]); return it; });
    const box = { contains: (x) => items.some((i) => i.btns.indexOf(x) >= 0), querySelectorAll: (s) => (s === ".ap-ask" ? items : []), items };
    ctx.document = { activeElement: focusRid ? items[rids.indexOf(focusRid)].btns[focusBtn] : null };
    return box;
  };
  { const list = { scrollTop: 0 }; T.restore(list, 420, null, null); eq(list.scrollTop, 420, "scroll offset is put back after the repaint"); T.restore(list, 0, null, null); eq(list.scrollTop, 420, "0 means untouched"); }
  { const old = mkBox(["a", "b", "c"], "b", 1), f = T.captureFocus(old); eq([f.rid, f.idx, f.btn], ["b", 1, 1], "focused answer button remembered");
    const same = mkBox(["a", "b", "c"], null, 0); T.restore({ scrollTop: 0 }, 0, same, f); ok(same.items[1].btns[1].focused, "same card: same button refocused");
    const gone = mkBox(["a", "c"], null, 0); T.restore({ scrollTop: 0 }, 0, gone, f); ok(gone.items[1].btns[1].focused && !gone.items[0].btns[1].focused, "answered card gone: focus moves to the card now at its position");
    const last = mkBox(["a"], null, 0); const f2 = { rid: "z", idx: 5, btn: 1 }; T.restore({ scrollTop: 0 }, 0, last, f2); ok(last.items[0].btns[1].focused, "answered the last card: focus goes to the new last card"); }
  eq(T.captureFocus({ contains: () => false }), null, "focus outside the list is ignored");
  { // click -> busy repaint (buttons disabled, focus drops to BODY) -> answered repaint (card gone): focus must still reach the next card
    const before = mkBox(["a", "b", "c"], "b", 1), f = T.captureFocus(before);
    const busy = mkBox(["a", "b", "c"], null, 0); busy.items.forEach((i) => i.btns.forEach((b) => { b.disabled = true; })); T.restore({ scrollTop: 0 }, 0, busy, f);
    ok(!busy.items[1].btns[1].focused, "disabled button during the busy repaint is not focused");
    ctx.document.activeElement = { tagName: "BODY", closest: () => null };
    const f2 = T.captureFocus(busy); ok(f2 && f2.rid === "b", "busy repaint left focus on BODY: the remembered spot is still returned");
    const after = mkBox(["a", "c"], null, 0); ctx.document.activeElement = { tagName: "BODY", closest: () => null }; T.restore({ scrollTop: 0 }, 0, after, f2);
    ok(after.items[1].btns[1].focused, "answered repaint: focus lands on the card now in the answered card's place");
    ctx.document.activeElement = { tagName: "BODY", closest: () => null }; eq(T.captureFocus(after), null, "once focus landed nothing stays pending"); }
  { const src = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "approvals-popup.js"), "utf8");
    ok(/listScroll = oldList\.scrollTop/.test(src) && /ThyraAsks\.restore\(b\.querySelector\("\.ap-list"\), listScroll/.test(src), "popup repaint saves the list scroll before b.textContent = \"\" and restores it after");
    ok(src.indexOf("listScroll = oldList.scrollTop") < src.search(/b\.textContent = "";\s*const act/), "scroll is read before the list is wiped"); }
  console.log("thyraRedesign: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
