"use strict";
// Task List renderer against a tiny fake DOM: a refresh must not replace the "Which agent" select (a new <select> closes an open drop-down and drops keyboard focus).
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.parent = null; this.className = ""; this.dataset = {}; this.style = {}; this.on = {}; this._text = ""; if (tag === "details") this.open = false; }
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
  setAttribute() {}
  addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
  fire(type) { for (const fn of this.on[type] || []) fn({ target: this }); }
  all(cls) { return this.children.flatMap((c) => (c.classList.contains(cls) ? [c] : []).concat(c.all(cls))); }
  querySelectorAll(s) { assert.ok(/^\.[\w-]+$/.test(s), "fake DOM only knows .class selectors: " + s); return this.all(s.slice(1)); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
}

const main = new El("div"), body = new El("body");
const document = { body, hidden: false, createElement: (t) => new El(t), createTextNode: (t) => { const n = new El("#text"); n.textContent = t; return n; }, getElementById: () => main, addEventListener() {}, removeEventListener() {} };
let changed = null, fail = false, agents = [{ agent: "Alpha" }, { agent: "Beta" }], asked = [];
const api = {
  load: (a) => { asked.push(a); return Promise.resolve(fail ? { ok: false, reason: "nope" } : { ok: true, rows: [], agents, auto: { global: false, agent: false }, canWrite: true, canReorder: false, truncated: false, counts: { needs_you: 0, stuck: 0, working: 0, not_started: 0, finished: 0, doneToday: 0, doneYesterday: 0 } }); },
  onChanged: (fn) => { changed = fn; return () => { changed = null; }; },
};
const window = { api: { tasklist: api } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "tasklist.js"), "utf8"),
  { window, document, location: { search: "" }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });

const tick = () => new Promise((r) => setImmediate(r));
const view = main.children[0];
const pick = () => { const p = view.querySelectorAll(".tl-pick"); assert.strictEqual(p.length, 1, "exactly one Which-agent select"); return p[0]; };
const names = () => pick().children.map((o) => o.value);

(async () => {
  window.tasklistView.toggle(); await tick();
  const first = pick();
  assert.deepStrictEqual(names(), ["all", "Alpha", "Beta"], "lists All agents plus each agent");
  assert.strictEqual(first.value, "all", "starts on All agents");

  await changed(); await tick();
  assert.strictEqual(pick(), first, "same select element after a refresh, so an open drop-down and its focus survive");
  assert.strictEqual(first.parentElement, view.querySelector(".tl-head"), "still in the header");

  first.value = "Beta"; first.fire("change"); await tick();
  assert.strictEqual(asked[asked.length - 1], "Beta", "picking an agent loads that agent");
  await changed(); await tick();
  assert.strictEqual(pick(), first, "same select after the pick and a refresh");
  assert.strictEqual(pick().value, "Beta", "the choice is kept across refreshes");

  agents = [{ agent: "Alpha" }, { agent: "Beta" }, { agent: "Gamma" }];
  await changed(); await tick();
  assert.strictEqual(pick(), first, "same select when the agent list grows");
  assert.deepStrictEqual(names(), ["all", "Alpha", "Beta", "Gamma"], "options follow the new agent list");
  assert.strictEqual(pick().value, "Beta", "choice still kept");

  fail = true; await changed(); await tick(); fail = false; await changed(); await tick();
  assert.strictEqual(pick(), first, "same select after a failed load and a recovery");
  assert.strictEqual(pick().value, "Beta");

  window.tasklistView.toggle();   // close the view
  assert.strictEqual(view.querySelectorAll(".tl-pick").length, 0, "no stale select left after closing");
  window.tasklistView.toggle(); await tick();
  assert.strictEqual(pick().value, "all", "a reopened view starts on All agents again (openView resets it) and the select shows that");
  assert.deepStrictEqual(names(), ["all", "Alpha", "Beta", "Gamma"], "reopened select is complete");
  console.log("tasklistPick.test.js: passed");
})().catch((e) => { console.error("tasklistPick.test.js FAILED: " + e.message); process.exit(1); });
