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

  // ---- CSS: no clamp left on .ap-q ----
  for (const f of ["approvals-window.css", "styles.css"]) {
    const css = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", f), "utf8");
    const qrules = css.split("\n").filter((l) => /^#approvals-popup \.ap-q[ .{]/.test(l));
    ok(qrules.length >= 1 && qrules.every((l) => !/line-clamp/.test(l)), f + ": .ap-q has no line clamp");
  }
  console.log("thyraRedesign: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
