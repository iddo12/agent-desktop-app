// node tests/improveNote.test.js - How to improve: the checker's cards.json "note" line shows once under "Generated ..." (service load + renderer, tiny fake DOM, temp folders only).
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm"), assert = require("assert");
const { createService } = require("../src/improve/service");
const NOTE = "report not refreshed, nothing new checked";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adimpn-"));
const mk = (name, extra) => {
  const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "cards.json"), JSON.stringify(Object.assign({ generated: "2026-12-20T02:50:23", window_days: 14, humanMessages: 99, cards: [] }, extra || {})));
  return d;
};

// minimal fake DOM: elements keep tag, className, textContent, children
function fakeEl(tag) {
  const e = { tag, className: "", _text: "", children: [], attrs: {}, parentNode: null };
  Object.defineProperty(e, "textContent", { get() { return e._text + e.children.map((c) => c.textContent).join(""); }, set(v) { e._text = String(v); e.children = []; } });
  e.appendChild = (c) => { c.parentNode = e; e.children.push(c); return c; };
  e.append = (...cs) => cs.forEach((c) => e.appendChild(c));
  e.setAttribute = (k, v) => { e.attrs[k] = v; };
  e.addEventListener = () => {};
  e.closest = () => null;
  return e;
}
function flat(e, out) { out = out || []; out.push(e); e.children.forEach((c) => flat(c, out)); return out; }

async function renderWith(data) {
  const win = { api: { research: { improveLoad: async () => data } } };
  const doc = { createElement: fakeEl, createTextNode: (t) => { const e = fakeEl("#text"); e._text = t; return e; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "improve.js"), "utf8"), { window: win, document: doc, Date, isNaN, Math, Map, Set, Promise, console });
  const host = fakeEl("div");
  win.improveView.mount(host);
  await new Promise((r) => setTimeout(r, 20));
  return flat(host);
}

let n = 0;
const queue = [];
const t = (name, fn) => queue.push([name, fn]);

t("service: note present is returned", async () => {
  const r = await createService({ dir: mk("with", { note: NOTE }) }).load();
  assert.strictEqual(r.state, "ok"); assert.strictEqual(r.note, NOTE);
});
t("service: note absent gives empty string, no throw; non-string note gives empty string", async () => {
  assert.strictEqual((await createService({ dir: mk("without") }).load()).note, "");
  assert.strictEqual((await createService({ dir: mk("num", { note: 42 }) }).load()).note, "");
});
t("renderer: note line appears once, right after the Generated line", async () => {
  const all = await renderWith({ ok: true, state: "ok", generated: "2026-12-20T02:50:23", note: NOTE, windowDays: 14, humanMessages: 99, cards: [], counts: {} });
  const hits = all.filter((e) => e.tag === "p" && e.textContent === NOTE);
  assert.strictEqual(hits.length, 1);
  const hd = hits[0].parentNode, i = hd.children.indexOf(hits[0]);
  assert.ok(/^Generated /.test(hd.children[i - 1].textContent), "directly under Generated");
  assert.ok(/hi-counts/.test(hits[0].className), "muted style class");
});
t("renderer: empty or missing note renders nothing extra", async () => {
  for (const note of ["", undefined, "   "]) {
    const all = await renderWith({ ok: true, state: "ok", generated: "2026-12-20T02:50:23", note, windowDays: 14, humanMessages: 99, cards: [], counts: {} });
    const hd = all.find((e) => e.className === "hi-headline");
    assert.ok(/^Generated /.test(hd.children[0].textContent));
    assert.ok(/to decide/.test(hd.children[1].textContent), "next line is the counts line");
  }
});
t("renderer: a note with <script> is kept as plain text (textContent), not markup", async () => {
  const evil = "<script>alert(1)</script> report not refreshed";
  const all = await renderWith({ ok: true, state: "ok", generated: "2026-12-20T02:50:23", note: evil, windowDays: 0, humanMessages: 0, cards: [], counts: {} });
  const hit = all.find((e) => e.tag === "p" && e.textContent === evil);
  assert.ok(hit && hit.children.length === 0);
  assert.ok(!all.some((e) => e.tag === "script"));
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "improve.js"), "utf8");
  assert.ok(!/innerHTML/.test(src));
});

(async () => {
  let fails = 0;
  for (const [name, fn] of queue) { try { await fn(); n++; console.log("ok   " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n  " + (e && e.message)); } }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* none */ }
  console.log(n + " passed, " + fails + " failed");
  process.exit(fails ? 1 : 0);
})();
