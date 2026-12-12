"use strict";
// Task List renderer (v1.191.5) against a tiny fake DOM: per-row actions Reply / Done / Snooze 1 week / Not needed, their Undo toasts and the inline reply box.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.parent = null; this.className = ""; this.dataset = {}; this.style = {}; this.on = {}; this.attrs = {}; this._text = ""; this.value = ""; this.disabled = false; if (tag === "details") this.open = false; }
  get classList() {
    const el = this, list = () => el.className.split(" ").filter(Boolean);
    return { contains: (c) => list().includes(c), add: (c) => { if (!list().includes(c)) el.className = list().concat(c).join(" "); }, remove: (c) => { el.className = list().filter((x) => x !== c).join(" "); } };
  }
  get parentElement() { return this.parent; }
  get textContent() { return this._text + this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { for (const c of this.children) c.parent = null; this.children = []; this._text = String(v); }
  append(...n) { for (const c of n) { c.remove(); c.parent = this; this.children.push(c); } }
  appendChild(c) { this.append(c); return c; }
  before(n) { n.remove(); n.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this), 0, n); }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  fire(type, extra) { for (const fn of this.on[type] || []) fn(Object.assign({ target: this, button: 0, key: "", preventDefault() {}, stopPropagation() {} }, extra)); }
  all(cls) { return this.children.flatMap((c) => (c.classList.contains(cls) ? [c] : []).concat(c.all(cls))); }
  querySelectorAll(s) { assert.ok(/^\.[\w-]+$/.test(s), "fake DOM only knows .class selectors: " + s); return this.all(s.slice(1)); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
}

const main = new El("div"), body = new El("body");
const document = { body, hidden: false, createElement: (t) => new El(t), createTextNode: (t) => { const n = new El("#text"); n.textContent = t; return n; }, getElementById: () => main, addEventListener() {}, removeEventListener() {} };
let changed = null;
const rows = () => [
  { id: "ask", group: "needs_you", title: "Which licence?", agent: "Alpha", line: "MIT or GPL", needs: true },
  { id: "stk", group: "stuck", title: "Fix the NAS", agent: "Beta", line: "disk full" },
  { id: "wrk", group: "working", title: "Build it", agent: "Beta", line: "" },
];
let live = rows(), calls = [], results = {};
const reply = (name, dflt) => () => { calls.push(name); return Promise.resolve(results[name] || dflt); };
const api = {
  load: () => Promise.resolve({ ok: true, rows: live, agents: [{ agent: "Alpha" }, { agent: "Beta" }], auto: { global: false, agent: false }, canWrite: true, canReorder: false, truncated: false, counts: { needs_you: 1, stuck: 1, working: 1, not_started: 0, finished: 0, doneToday: 0, doneYesterday: 0, snoozed: 2 } }),
  onChanged: (fn) => { changed = fn; return () => { changed = null; }; },
  done: (a, id) => { calls.push(["done", a, id]); return Promise.resolve(results.done || { ok: true, was: "open", asks: ["q1"] }); },
  reopen: (a, id, was, asks) => { calls.push(["reopen", a, id, was, asks]); return Promise.resolve({ ok: true }); },
  snooze: (a, id) => { calls.push(["snooze", a, id]); return Promise.resolve(results.snooze || { ok: true, until: "2026-12-14" }); },
  unsnooze: (a, id) => { calls.push(["unsnooze", a, id]); return Promise.resolve({ ok: true }); },
  cancel: (a, id) => { calls.push(["cancel", a, id]); return Promise.resolve({ ok: true, batch: "abcdef0123456789" }); },
  undo: (b) => { calls.push(["undo", b]); return Promise.resolve({ ok: true }); },
  reply: (a, id, text) => { calls.push(["reply", a, id, text]); return Promise.resolve(results.reply || { ok: true, sent: true, noteSaved: true }); },
};
const window = { api: { tasklist: api } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "tasklist.js"), "utf8"),
  { window, document, location: { search: "" }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {}, Promise });

const tick = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
const view = main.children[0];
const rowOf = (id) => view.querySelectorAll(".tl-row").find((r) => r.dataset.id === id);
const btns = (row) => row.all("tl-btn").concat(row.all("tl-mv"));
const btn = (row, label) => { const b = btns(row).find((x) => x.textContent === label); assert.ok(b, "button " + label); return b; };
const toast = () => view.querySelector(".tl-undo");

(async () => {
  window.tasklistView.toggle(); await tick();
  const labels = (id) => btns(rowOf(id)).map((b) => b.textContent);
  assert.deepStrictEqual(labels("ask").slice(0, 4), ["Reply", "Done", "Snooze 1 week", "Not needed"], "needs-you row shows the four actions at once");
  for (const b of btns(rowOf("ask"))) { assert.strictEqual(b.tagName, "button"); assert.strictEqual(b.type, "button"); }
  assert.ok(btn(rowOf("ask"), "Done").attrs["aria-label"].includes("Which licence?"), "buttons name their task");
  assert.ok(!labels("stk").includes("Done"), "stuck rows keep the actions behind a small menu button");
  const more = btn(rowOf("stk"), "⋯"); assert.strictEqual(more.attrs["aria-expanded"], "false");
  more.fire("click"); assert.deepStrictEqual(labels("stk").slice(0, 4), ["Reply", "Done", "Snooze 1 week", "Not needed"], "menu opens the same actions");
  assert.strictEqual(btn(rowOf("stk"), "⋯").attrs["aria-expanded"], "true");
  assert.ok(/2 tasks are snoozed/.test(view.querySelector(".tl-body").textContent), "snoozed tasks are mentioned, not silently gone");

  // Done + Undo
  btn(rowOf("ask"), "Done").fire("click"); await tick();
  assert.deepStrictEqual(calls.shift(), ["done", "Alpha", "ask"]);
  assert.ok(toast().textContent.startsWith("Marked done."), "toast says what happened"); assert.ok(!toast().classList.contains("hidden"));
  toast().all("tl-btn")[0].fire("click"); await tick();
  assert.deepStrictEqual(calls.filter((c) => c[0] === "reopen"), [["reopen", "Alpha", "ask", "open", ["q1"]]], "Undo reopens the task and the questions Done closed");
  calls = [];
  // Snooze + Undo
  btn(rowOf("ask"), "Snooze 1 week").fire("click"); await tick();
  assert.deepStrictEqual(calls.shift(), ["snooze", "Alpha", "ask"]); assert.ok(/Hidden until 2026-12-14/.test(toast().textContent));
  toast().all("tl-btn")[0].fire("click"); await tick(); assert.deepStrictEqual(calls.filter((c) => c[0] === "unsnooze"), [["unsnooze", "Alpha", "ask"]]); calls = [];
  // Not needed + Undo (the existing archive batch)
  btn(rowOf("ask"), "Not needed").fire("click"); await tick();
  assert.deepStrictEqual(calls.shift(), ["cancel", "Alpha", "ask"]); toast().all("tl-btn")[0].fire("click"); await tick();
  assert.deepStrictEqual(calls.filter((c) => c[0] === "undo"), [["undo", "abcdef0123456789"]]); calls = [];
  // a failed action says so and offers no Undo
  results.done = { ok: false, reason: "The task tool did not accept that." }; btn(rowOf("ask"), "Done").fire("click"); await tick();
  assert.strictEqual(toast().textContent, "The task tool did not accept that."); assert.strictEqual(toast().all("tl-btn").length, 0); delete results.done; calls = [];

  // Reply: inline box, text survives a live refresh, Send is off while empty, a failure keeps the text
  btn(rowOf("ask"), "Reply").fire("click");
  let box = rowOf("ask").querySelector(".tl-replybox"); assert.ok(box, "reply box opens in the row"); assert.strictEqual(box.tagName, "textarea");
  const send = () => btn(rowOf("ask"), "Send reply"); assert.strictEqual(send().disabled, true, "nothing to send yet");
  box.value = "Use MIT"; box.fire("input"); assert.strictEqual(send().disabled, false);
  await changed(); await tick();
  box = rowOf("ask").querySelector(".tl-replybox"); assert.strictEqual(box.value, "Use MIT", "typed text survives the live refresh");
  results.reply = { ok: false, reason: "Alpha did not take the message." }; send().fire("click"); await tick();
  assert.deepStrictEqual(calls.shift(), ["reply", "Alpha", "ask", "Use MIT"]);
  assert.strictEqual(rowOf("ask").querySelector(".tl-replybox").value, "Use MIT", "a failed send keeps the box and the text");
  assert.strictEqual(toast().textContent, "Alpha did not take the message.");
  results.reply = { ok: true, sent: true, noteSaved: true }; send().fire("click"); await tick();
  assert.ok(!rowOf("ask").querySelector(".tl-replybox"), "box closes after a successful send");
  assert.ok(/Reply sent to Alpha/.test(toast().textContent) && toast().all("tl-btn").length === 0, "no Undo for a sent message");
  results.reply = { ok: true, sent: false, noteSaved: true }; btn(rowOf("ask"), "Reply").fire("click"); rowOf("ask").querySelector(".tl-replybox").value = "n"; rowOf("ask").querySelector(".tl-replybox").fire("input"); send().fire("click"); await tick();
  assert.ok(/note only/.test(toast().textContent), "a note-only save says the agent was not messaged");
  results.reply = { ok: true, sent: true, noteSaved: false }; btn(rowOf("ask"), "Reply").fire("click"); rowOf("ask").querySelector(".tl-replybox").value = "m"; rowOf("ask").querySelector(".tl-replybox").fire("input"); send().fire("click"); await tick();
  assert.ok(/WAS delivered to Alpha but the note was NOT saved/.test(toast().textContent), "delivered-but-not-saved says so"); delete results.reply;
  btn(rowOf("ask"), "Reply").fire("click"); rowOf("ask").querySelector(".tl-replybox").fire("keydown", { key: "Escape" });
  assert.ok(!rowOf("ask").querySelector(".tl-replybox"), "Escape closes the box");
  window.tasklistView.toggle(); window.tasklistView.toggle(); await tick();
  assert.ok(!view.querySelector(".tl-replybox"), "a reopened view starts without a reply box");
  console.log("tasklistActionsView.test.js: passed");
})().catch((e) => { console.error("tasklistActionsView.test.js FAILED: " + e.stack); process.exit(1); });
