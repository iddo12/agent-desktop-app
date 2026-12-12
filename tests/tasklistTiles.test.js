"use strict";
// Task List renderer against a tiny fake DOM: the Need you / Stuck / Working / Not started tiles are buttons that filter the list to one group.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

class El {
  constructor(tag) { this.tagName = tag; this.children = []; this.parent = null; this.className = ""; this.dataset = {}; this.style = {}; this.on = {}; this.attrs = {}; this._text = ""; if (tag === "details") this.open = false; }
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
  fire(type) { for (const fn of this.on[type] || []) fn({ target: this, button: 0 }); }
  all(cls) { return this.children.flatMap((c) => (c.classList.contains(cls) ? [c] : []).concat(c.all(cls))); }
  querySelectorAll(s) { assert.ok(/^\.[\w-]+$/.test(s), "fake DOM only knows .class selectors: " + s); return this.all(s.slice(1)); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
}

const main = new El("div"), body = new El("body");
const document = { body, hidden: false, createElement: (t) => new El(t), createTextNode: (t) => { const n = new El("#text"); n.textContent = t; return n; }, getElementById: () => main, addEventListener() {}, removeEventListener() {} };
let changed = null;
const row = (id, group, title, agent, line) => ({ id, group, title, agent, line });
let rows = [
  row("a", "needs_you", "Approve the invoice", "Alpha", "waiting for Iddo"),
  row("b", "stuck", "Fix the NAS share", "Beta", "blocked: disk full"),
  row("c", "stuck", "Renew the cert", "Gamma", "blocked: no login"),
  row("d", "working", "Build the tile", "Alpha", ""),
  row("e", "not_started", "Write the report", "Beta", ""),
  row("f", "finished", "Old job", "Beta", ""),
];
const counts = () => { const c = { needs_you: 0, stuck: 0, working: 0, not_started: 0, finished: 0, doneToday: 3, doneYesterday: 2 }; for (const r of rows) c[r.group]++; return c; };
const api = {
  load: () => Promise.resolve({ ok: true, rows: rows.slice(), agents: [{ agent: "Alpha" }], auto: { global: false, agent: false }, canWrite: false, canReorder: false, truncated: false, counts: counts() }),
  onChanged: (fn) => { changed = fn; return () => { changed = null; }; },
};
const window = { api: { tasklist: api } };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "tasklist.js"), "utf8"),
  { window, document, location: { search: "" }, setInterval: () => 1, clearInterval() {}, setTimeout: () => 1, clearTimeout() {} });

const tick = () => new Promise((r) => setImmediate(r));
const view = main.children[0];
const tile = (label) => { const t = view.querySelectorAll(".tl-tile").filter((b) => b.textContent.includes(label)); assert.strictEqual(t.length, 1, "exactly one tile " + label); return t[0]; };
const groups = () => view.querySelectorAll(".tl-group").map((g) => g.className.split(" ").find((c) => /^tl-(needs_you|stuck|working|not_started|finished)$/.test(c)).slice(3));
const titles = () => view.querySelectorAll(".tl-rt").map((n) => n.textContent);

(async () => {
  window.tasklistView.toggle(); await tick();
  assert.deepStrictEqual(groups(), ["needs_you", "stuck", "working", "not_started", "finished"], "no filter: every group is listed");
  const stuck = tile("Stuck");
  assert.strictEqual(view.querySelectorAll(".tl-tile").length, 4, "four clickable tiles");
  for (const t of view.querySelectorAll(".tl-tile")) { assert.strictEqual(t.tagName, "button", "a real button (Enter/Space work)"); assert.strictEqual(t.type, "button"); assert.strictEqual(t.attrs["aria-pressed"], "false"); }
  assert.ok(view.querySelectorAll(".tl-stat").some((n) => n.textContent.startsWith("3Done today") && n.tagName === "div"), "Done today stays a plain counter");
  assert.strictEqual(view.querySelectorAll(".tl-showall").length, 0, "no Show all while unfiltered");

  stuck.fire("click");
  assert.deepStrictEqual(groups(), ["stuck"], "clicking Stuck shows only the Stuck group");
  assert.deepStrictEqual(titles(), ["Fix the NAS share", "Renew the cert"], "stuck items shown with their titles");
  const subs = view.querySelectorAll(".tl-rs").map((n) => n.textContent);
  assert.deepStrictEqual(subs, ["blocked: disk full · Beta", "blocked: no login · Gamma"], "reason and agent shown");
  assert.strictEqual(tile("Stuck"), stuck, "same tile element after the click");
  assert.strictEqual(stuck.attrs["aria-pressed"], "true", "pressed state exposed");
  assert.ok(stuck.classList.contains("on"), "active tile looks selected");
  assert.strictEqual(tile("Working").attrs["aria-pressed"], "false");
  assert.strictEqual(view.querySelectorAll(".tl-showall").length, 1, "Show all control appears");

  await changed(); await tick();   // live refresh
  assert.deepStrictEqual(groups(), ["stuck"], "filter survives the live refresh");
  assert.strictEqual(tile("Stuck"), stuck, "same tile after a refresh (keeps keyboard focus)");
  assert.strictEqual(stuck.attrs["aria-pressed"], "true");

  tile("Need you").fire("click");
  assert.deepStrictEqual(groups(), ["needs_you"], "another tile switches the filter");
  assert.strictEqual(stuck.attrs["aria-pressed"], "false");

  view.querySelector(".tl-showall").fire("click");
  assert.strictEqual(groups().length, 5, "Show all clears the filter");
  assert.strictEqual(view.querySelectorAll(".tl-showall").length, 0);

  tile("Working").fire("click"); tile("Working").fire("click");
  assert.strictEqual(groups().length, 5, "clicking the active tile again clears the filter");
  assert.ok(!tile("Working").classList.contains("on"));

  rows = rows.filter((r) => r.group !== "stuck"); tile("Stuck").fire("click");
  await changed(); await tick();
  assert.deepStrictEqual(groups(), [], "a filter on an empty group shows no groups");
  assert.ok(/Nothing in "Stuck"/.test(view.querySelector(".tl-body").textContent), "says it is empty");
  assert.strictEqual(tile("Stuck").textContent.slice(0, 1), "0", "tile count follows the data");

  window.tasklistView.toggle(); window.tasklistView.toggle(); await tick();
  assert.strictEqual(groups().length, 4, "a reopened view starts unfiltered (Stuck now empty)");
  assert.strictEqual(view.querySelectorAll(".tl-tile").length, 4, "tiles come back after reopen");
  console.log("tasklistTiles.test.js: passed");
})().catch((e) => { console.error("tasklistTiles.test.js FAILED: " + e.stack); process.exit(1); });
