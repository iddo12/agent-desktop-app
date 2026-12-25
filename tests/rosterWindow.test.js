// v1.213.0 Roster window: who may call, what it may not answer, what is sent, and the renderer's click rules. Offline; fake DOM, no Electron.
const assert = require("assert"), fs = require("fs"), path = require("path"), { EventEmitter } = require("events");
const rw = require("../src/rosterWindow");
const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
let n = 0; const ok = (c, m) => { n++; assert.ok(c, m); }, eq = (a, b, m) => { n++; assert.deepStrictEqual(a, b, m); };

// ---- sender check ----
const frame = {}, wc = { mainFrame: frame }, win = { isDestroyed: () => false, webContents: wc };
ok(rw.isSender(win, { sender: wc, senderFrame: frame }), "own main frame passes");
ok(!rw.isSender(win, { sender: { mainFrame: frame }, senderFrame: frame }), "another webContents is refused");
ok(!rw.isSender(win, { sender: wc, senderFrame: {} }), "a subframe is refused");
ok(!rw.isSender(win, { sender: wc }), "no frame is refused");
ok(!rw.isSender(null, { sender: wc, senderFrame: frame }) && !rw.isSender({ isDestroyed: () => true, webContents: wc }, { sender: wc, senderFrame: frame }), "no window is refused");

// ---- what the Roster never answers ----
eq(rw.refusal({ quick: ["Yes"] }), null, "a plain card is answerable");
for (const bad of [null, { command: "dir" }, { iris_held: { id: 1 } }, { attachments: [{ type: "link" }] }]) ok(typeof rw.refusal(bad) === "string", "refused: " + JSON.stringify(bad));

// ---- note requests ----
eq(rw.cleanSend({ agent: "A", task: "t", kind: "yes" }), { agent: "A", task: "t", kind: "yes", text: "" }, "plain note");
for (const bad of [null, { agent: "A", task: "t", kind: "resolve" }, { agent: "A", kind: "yes" }, { agent: "A", task: "t", kind: "answer", text: "x".repeat(1501) }, { agent: 5, task: "t", kind: "yes" }]) eq(rw.cleanSend(bad), null, "refused note");

// ---- main.js wiring ----
const main = rd("src/main.js");
ok(/dock-ask-answer", async \(event, req\) => \{\s+if \(rosterWindow\.isSender\(event\)\) \{[\s\S]{0,300}refusal\(/.test(main), "the Roster path re-reads the card and may refuse");
ok(!/isApprovalsSender[\s\S]{0,300}roster/i.test(main.slice(main.indexOf("function isApprovalsSender"), main.indexOf("function isApprovalsSender") + 400)), "the Roster is not an approvals sender");
eq((main.match(/rosterWindow\.isSender\(event\)/g) || []).length, 2, "only the list and the answer channels accept the Roster");
const pre = rd("src/roster-window-preload.js");
eq((pre.match(/ipcRenderer\.invoke\("([\w-]+)"/g) || []).map((s) => s.split('"')[1]), ["roster-data", "roster-send", "dock-asks-list", "dock-ask-answer"], "preload exposes four calls only");
const js = rd("src/renderer/roster-window.js"), html = rd("src/renderer/roster-window.html");
ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(/.test(js), "renderer builds with textContent only");
ok(/default-src 'self'/.test(html) && !/<script>|style=/.test(html), "strict CSP, no inline script or style");

// ---- python runner ----
function fakeSpawn(lines, seen) {
  return (cmd, args) => {
    const c = new EventEmitter(); seen.args = args; c.stdout = new EventEmitter(); c.stdout.setEncoding = () => {}; c.stdin = new EventEmitter(); c.kill = () => {};
    c.stdin.end = (i) => { seen.input = i; setImmediate(() => { lines.forEach((l) => c.stdout.emit("data", l)); c.emit("close", 0); }); };
    return c;
  };
}
// ---- renderer ----
function node(tag) {
  return { tag, children: [], attrs: {}, listeners: {}, textContent_: "", className: "",
    set textContent(v) { this.textContent_ = String(v); this.children = []; }, get textContent() { return this.textContent_ + this.children.map((c) => c.textContent).join(""); },
    append(...a) { this.children.push(...a); }, setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; }, focus() {},
    addEventListener(k, f) { this.listeners[k] = f; }, querySelectorAll(t) { return walk(this).filter((x) => x.tag === t); } };
}
const walk = (x) => [x].concat(...x.children.map(walk));

(async () => {
  const seen = {};
  const deps = { pythonExe: () => "python", script: () => __filename, spawn: fakeSpawn(['{"id":"rw-1"}\n'], seen) };
  eq(await rw.runRoster(deps, ["--send"], "{}", 5000), { id: "rw-1" }, "first line is the answer"); eq(seen.input, "{}", "the note goes over stdin, not argv");
  eq((await rw.runRoster(Object.assign({}, deps, { spawn: fakeSpawn(["junk\n"], seen) }), ["--json"], null, 5000)).error, "Roster gave no answer", "junk output");
  ok((await rw.runRoster(Object.assign({}, deps, { script: () => null }), ["--json"], null, 5000)).error, "not set up");

  require("../src/renderer/thyra-asks.js"); require("../src/renderer/roster-window.js");
  const R = global.RosterWindow;
  eq(R.shownOf({ question: "q", agent: "a", quick: ["Yes"], alsoTo: ["b"] }), { question: "q", agent: "a", quick: ["Yes"], context: "", merav: false, created: "", also_to: ["b"] }, "shown = what was drawn");
  const ids = {}; ["at", "usage", "status", "agents", "detail"].forEach((i) => { ids[i] = node("div"); });
  const document = { getElementById: (i) => ids[i], createElement: node, activeElement: null };
  const planted = "<img src=x onerror=alert(1)>";
  const card = { id: "q1", seq: 542, agent: "A Agent", question: planted, context: "why", quick: ["Yes", "No"] };
  const item = (id, c) => ({ id, t: "task " + id, card: c, you: true, to: "" });
  const sent = []; let now = 1000, stale = false;
  const api = {
    rosterData: async () => ({ at: "now", used: 5, agents: [{ a: "A Agent", name: "A", run: false, open: 0, you: 3, blocked: 0, allYou: [item("t1", "05-42"), item("t2", ""), item("t3", "07-00")], allBl: [], allOpen: [], fin: [] }] }),
    dockAsksList: async () => ({ ok: true, rows: [card, { id: "q2", seq: 700, agent: "A Agent", question: "run?", quick: ["Yes"], command: "dir" }] }),
    dockAskAnswer: async (r) => { sent.push(r); return stale ? { ok: false, error: "the question changed since it was shown" } : { ok: true }; },
    rosterSend: async (r) => { sent.push(r); return { id: "rw" }; },
  };
  const app = R.create({ document, api, seqText: global.ThyraAsks.seqText, clock: () => now, later: () => {} });
  await app.load();
  const buttons = () => walk(ids.detail).filter((x) => x.tag === "button");
  ok(walk(ids.detail).some((x) => x.textContent_ === planted), "planted HTML stays text");
  eq(walk(ids.detail).filter((x) => x.tag === "img").length, 0, "no element is made from it");
  const yes = () => buttons().filter((b) => b.textContent === "Yes");
  ok(yes()[0].disabled, "buttons wait right after the page changed"); now += 2000; app.draw();
  eq(yes().length, 2, "one sealed Yes on the plain card, one unsealed Yes on the task without a card; none on the command card");
  ok(/answer it in THYRA/.test(ids.detail.textContent), "the command card says where to answer");
  yes()[0].listeners.click({ isTrusted: false }); eq(sent.length, 0, "a scripted click sends nothing");
  stale = true; yes()[0].listeners.click({ isTrusted: true }); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  eq(sent[0], { id: "q1", label: "Yes", shown: R.shownOf(card) }, "a real click sends id, label and what was shown");
  ok(/Not answered: the question changed/.test(ids.detail.textContent), "a refused (stale) card says so");
  stale = false; now += 2000; app.draw(); yes()[0].listeners.click({ isTrusted: true }); await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
  ok(/Answered: Yes/.test(ids.detail.textContent) && !/Card 05-42 is open/.test(ids.detail.textContent), "after a good answer the task says so");
  console.log("rosterWindow.test.js: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
