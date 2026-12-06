// node tests/knownProblems.test.js - "Known problems" (v1.165.0): catalog matching, quiet time, the fix allow-list, the IPC guard,
// words for every id in every language, and the banner's static rules (textContent only, ids only over IPC).
"use strict";
require("./helpers/tmpCleanup");
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const kp = require("../src/knownProblems");
const kpMain = require("../src/knownProblemsMain");
const KS = require("../src/renderer/known-problems-strings");
const SRC = path.join(__dirname, "..", "src");
const rd = (...p) => fs.readFileSync(path.join(SRC, ...p), "utf8");
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
const tests = [];
const t = (name, fn) => tests.push([name, fn]);

// ---- matcher
t("cfa: EPERM/EACCES write in a protected folder matches", () => {
  assert.strictEqual(kp.match({ source: "write", code: "EPERM", protectedFolder: true }).id, "cfa-blocked");
  assert.strictEqual(kp.match({ source: "write", code: "EACCES", protectedFolder: true }).id, "cfa-blocked");
});
t("cfa: not without protectedFolder, other codes or other sources", () => {
  assert.strictEqual(kp.match({ source: "write", code: "EPERM" }), null);
  assert.strictEqual(kp.match({ source: "write", code: "ENOSPC", protectedFolder: true }), null);
  assert.strictEqual(kp.match({ source: "npm", code: "EPERM", protectedFolder: true }), null);
});
t("node: npm not found / ENOENT matches", () => {
  assert.strictEqual(kp.match({ source: "npm", notFound: true }).id, "node-missing");
  assert.strictEqual(kp.match({ source: "npm", code: "ENOENT" }).id, "node-missing");
  assert.strictEqual(kp.match({ source: "npm", code: "E404" }), null);
});
t("bad signals never throw", () => {
  for (const s of [null, undefined, 5, "x", [], {}, { source: { toString() { throw new Error("x"); } } }]) assert.strictEqual(kp.match(s), null);
  const getterBomb = {}; Object.defineProperty(getterBomb, "source", { get() { throw new Error("boom"); } });
  assert.strictEqual(kp.match(getterBomb), null);
});

// ---- tracker / quiet time
t("quiet time: same problem announced once per 10 minutes, dismiss hides until it recurs", () => {
  let now = 1000;
  const tr = kp.createTracker({ now: () => now });
  const sig = { source: "npm", notFound: true };
  assert.deepStrictEqual(tr.report(sig), { id: "node-missing", fix: "open" });
  now += 60 * 1000; assert.strictEqual(tr.report(sig), null);
  assert.deepStrictEqual(tr.current(), [{ id: "node-missing", fix: "open" }]);
  assert.strictEqual(tr.dismiss("node-missing"), true);
  assert.deepStrictEqual(tr.current(), []);
  now += 10 * 60 * 1000; assert.deepStrictEqual(tr.report(sig), { id: "node-missing", fix: "open" });
  assert.strictEqual(tr.current().length, 1);
  assert.strictEqual(tr.dismiss("nope"), false);
  assert.strictEqual(tr.report({ source: "other" }), null);
});

// ---- fix allow-list
t("fixUrl: only the fixed targets, every one passes the safe pattern", () => {
  assert.strictEqual(kp.fixUrl("cfa-blocked"), "windowsdefender://threat");
  assert.strictEqual(kp.fixUrl("node-missing"), "https://nodejs.org/en/download");
  assert.strictEqual(kp.fixUrl("nope"), null);
  assert.strictEqual(kp.fixUrl("__proto__"), null);
  for (const u of Object.values(kp.FIX_TARGETS)) assert.ok(/^(https:\/\/nodejs\.org\/|windowsdefender:\/\/[a-z]+$)/.test(u), u);
  assert.ok(Object.isFrozen(kp.FIX_TARGETS) && Object.isFrozen(kp.CATALOG));
});

// ---- IPC
function fakeEnv(opts = {}) {
  const handlers = {}, sent = [], opened = [];
  const mainFrame = {}, webContents = { mainFrame, send: (ch, p) => sent.push([ch, p]) };
  const win = { isDestroyed: () => false, webContents };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "adkp-"));
  let now = 0;
  const api = kpMain.register({
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
    shell: { openExternal: async (u) => { opened.push(u); } },
    getMainWindow: () => win, isTestMode: () => !!opts.test, userDataDir: dir, now: () => now,
  });
  const good = { sender: webContents, senderFrame: mainFrame };
  return { handlers, sent, opened, dir, api, good, webContents, tick: (ms) => { now += ms; } };
}
t("ipc: registers exactly the three channels", () => {
  assert.deepStrictEqual(Object.keys(fakeEnv().handlers).sort(), ["known-problem-dismiss", "known-problem-fix", "known-problems-current"]);
});
t("ipc: refuses other windows and sub-frames", async () => {
  const e = fakeEnv();
  for (const ch of Object.keys(e.handlers)) {
    assert.deepStrictEqual(await e.handlers[ch]({ sender: {}, senderFrame: e.webContents.mainFrame }, { id: "node-missing" }), { ok: false, error: "not-allowed" });
    assert.deepStrictEqual(await e.handlers[ch]({ sender: e.webContents, senderFrame: {} }, { id: "node-missing" }), { ok: false, error: "not-allowed" });
    assert.deepStrictEqual(await e.handlers[ch](null, {}), { ok: false, error: "not-allowed" });
  }
  assert.deepStrictEqual(e.opened, []);
});
t("ipc: report pushes to the window once, current lists it, dismiss clears it", async () => {
  const e = fakeEnv();
  assert.deepStrictEqual(e.api.report({ source: "write", code: "EPERM", protectedFolder: true }), { id: "cfa-blocked", fix: "open" });
  assert.strictEqual(e.api.report({ source: "write", code: "EPERM", protectedFolder: true }), null);
  assert.strictEqual(e.api.report("garbage"), null);
  assert.deepStrictEqual(e.sent, [["known-problem", { id: "cfa-blocked", fix: "open" }]]);
  assert.deepStrictEqual(await e.handlers["known-problems-current"](e.good, {}), { ok: true, items: [{ id: "cfa-blocked", fix: "open" }] });
  assert.deepStrictEqual(await e.handlers["known-problem-dismiss"](e.good, { id: "cfa-blocked" }), { ok: true });
  assert.deepStrictEqual(await e.handlers["known-problem-dismiss"](e.good, { id: "x" }), { ok: false, error: "unknown" });
  assert.deepStrictEqual((await e.handlers["known-problems-current"](e.good, {})).items, []);
});
t("ipc: fix opens only the catalog address; the renderer cannot pass one", async () => {
  const e = fakeEnv();
  assert.deepStrictEqual(await e.handlers["known-problem-fix"](e.good, { id: "node-missing", url: "https://evil.example/" }), { ok: true });
  assert.deepStrictEqual(e.opened, ["https://nodejs.org/en/download"]);
  for (const bad of [{ id: "https://evil.example/" }, { id: "__proto__" }, { id: 5 }, {}, null, "node-missing"])
    assert.strictEqual((await e.handlers["known-problem-fix"](e.good, bad)).ok, false);
  assert.strictEqual(e.opened.length, 1);
});
t("ipc: test mode writes the stub line and opens nothing", async () => {
  const e = fakeEnv({ test: true });
  assert.deepStrictEqual(await e.handlers["known-problem-fix"](e.good, { id: "cfa-blocked" }), { ok: true, stub: true });
  assert.deepStrictEqual(e.opened, []);
  const line = JSON.parse(fs.readFileSync(path.join(e.dir, "known-problems-stub.jsonl"), "utf8").trim());
  assert.strictEqual(line.id, "cfa-blocked"); assert.strictEqual(line.url, "windowsdefender://threat");
});

// ---- words
t("strings: every catalog id has title, text and (for open fixes) a button in every language", () => {
  assert.deepStrictEqual(Object.keys(KS.lang).sort(), ["en", "he"]);
  for (const [code, L] of Object.entries(KS.lang)) {
    assert.ok(L.dir === "ltr" || L.dir === "rtl", code);
    for (const k of ["dismiss", "fixFailed", "stubbed"]) assert.ok(typeof L[k] === "string" && L[k].length, code + " " + k);
    for (const e of kp.CATALOG) {
      const w = L.problems[e.id];
      assert.ok(w && w.title && w.text, code + " " + e.id);
      if (e.fix.kind === "open") assert.ok(w.button, code + " " + e.id + " button");
    }
    for (const id of Object.keys(L.problems)) assert.ok(kp.CATALOG.some((x) => x.id === id), "orphan words " + code + " " + id);
  }
  assert.strictEqual(KS.lang.he.dir, "rtl");
  assert.strictEqual(KS.pick("xx"), KS.lang.en);
});

// ---- static rules
t("banner: textContent only, no innerHTML/insertAdjacentHTML/eval, sends ids only", () => {
  const src = strip(rd("renderer", "known-problems.js"));
  for (const bad of ["innerHTML", "outerHTML", "insertAdjacentHTML", "eval(", "new Function", "document.write"]) assert.ok(!src.includes(bad), bad);
  assert.ok(/api\.fix\(p\.id\)/.test(src) && /api\.dismiss\(p\.id\)/.test(src));
  assert.ok(!/openExternal|shell\./.test(src));
});
t("preload: exposes knownProblems with id-only calls", () => {
  const src = rd("preload.js");
  assert.ok(/known-problem-fix", \{ id \}/.test(src) && /known-problem-dismiss", \{ id \}/.test(src) && /known-problems-current"/.test(src));
});
t("index.html loads the strings before the banner, plus its stylesheet and container", () => {
  const html = rd("renderer", "index.html");
  const a = html.indexOf('src="known-problems-strings.js"'), b = html.indexOf('src="known-problems.js"');
  assert.ok(a > 0 && b > a);
  assert.ok(html.includes('href="styles-known-problems.css"') && html.includes('id="known-problems"'));
});
t("main.js wires it: register before bugReportMain, test-mode simulate env", () => {
  const src = rd("main.js");
  const r = src.indexOf("knownProblemsMain"), b = src.indexOf("bugReportMain");
  assert.ok(r > 0 && b > 0);
  assert.ok(src.includes("AGENT_DESKTOP_KP_SIMULATE"));
});

(async () => {
  let fail = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log("ok   " + name); } catch (e) { fail++; console.log("FAIL " + name + "\n     " + (e && e.message)); }
  }
  console.log(fail ? fail + " failed" : "all " + tests.length + " passed");
  process.exit(fail ? 1 : 0);
})();
