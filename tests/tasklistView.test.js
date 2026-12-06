"use strict";
// Task List renderer against a tiny fake DOM: a refresh must not close the "Options" drop-down (or replace it, which drops keyboard focus).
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
let changed = null, state = { global: false, agent: false }, fail = false;
const api = {
  load: () => Promise.resolve(fail ? { ok: false, reason: "nope" } : { ok: true, rows: [], agents: [{ agent: "Alpha" }], auto: state, canWrite: true, canReorder: false, truncated: false, counts: { needs_you: 0, stuck: 0, working: 0, not_started: 0, finished: 0, doneToday: 0, doneYesterday: 0 } }),
  onChanged: (fn) => { changed = fn; return () => { changed = null; }; },
};
const window = { api: { tasklist: api } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "tasklist.js"), "utf8"),
  { window, document, location: { search: "" }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });

const tick = () => new Promise((r) => setImmediate(r));
const view = main.children[0];
const opts = () => { const o = view.querySelectorAll(".tl-opts"); assert.strictEqual(o.length, 1, "exactly one Options drop-down"); return o[0]; };
const box = () => opts().children.find((c) => c.className === "tl-auto").children[0];

(async () => {
  window.tasklistView.toggle(); await tick();
  const first = opts();
  assert.strictEqual(first.open, false, "starts closed");
  first.open = true;
  await changed(); await tick();
  assert.strictEqual(opts().open, true, "Options stays open after a refresh");
  assert.strictEqual(opts(), first, "same element, so focus inside it survives");

  state = { global: true, agent: false };
  await changed(); await tick();
  assert.strictEqual(box().checked, true, "checkbox still follows the saved value");
  assert.strictEqual(opts().open, true);

  fail = true; await changed(); await tick(); fail = false; await changed(); await tick();
  assert.strictEqual(opts().open, true, "stays open across a failed load");

  window.tasklistView.toggle();   // close the view
  assert.strictEqual(view.querySelectorAll(".tl-opts").length, 0, "no stale Options left after closing");
  window.tasklistView.toggle(); await tick();
  assert.strictEqual(opts().open, false, "a freshly opened Task List starts closed");
  console.log("tasklistView.test.js: passed");
})().catch((e) => { console.error("tasklistView.test.js FAILED: " + e.message); process.exit(1); });
