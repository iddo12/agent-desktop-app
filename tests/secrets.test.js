// node tests/secrets.test.js - My Secrets pane: whitelist, broken index, configured Python only, open, IPC guard, wiring. Fake data; no real Python or vault.
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const D = require("../src/secretsData");
const M = require("../src/secretsMain");
let fails = 0, chain = Promise.resolve();
const t = (name, fn) => { chain = chain.then(fn).then(() => console.log("ok   " + name), (e) => { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); }); };

const NOTE = "FAKE-NOTE-must-never-leave-main", EXTRA = "FAKE-VALUE-must-never-leave-main";
const seed = [
  { number: 1, label: "Fake mail token", service: "mail", kind: "token", status: "stored", note: NOTE, value: EXTRA, requestedBy: "", created: "2026-12-01T10:00:00", updated: "2026-12-02T10:00:00", usedCount: 3 },
  { number: 2, label: "<img src=x onerror=alert(1)> https://example.invalid", service: "s", kind: "token", status: "pending", note: NOTE, requestedBy: "Social\u202e Agent", instructions: "i".repeat(2000) },
  { label: "no number" }, null, 7,
];
const cfg = (over) => { const v = Object.assign({ secretsTool: "/fake/kleis.py", pythonExe: "/fake/python" }, over); return { get: (k) => v[k] || null, source: () => v.source || "config", feature: () => ({ state: v.state || "ready" }) }; };
const exists = () => true;
const answers = (listOut, calls) => (py, args, opts, cb) => { if (calls) calls.push([py, args, opts]); if (args[1] === "state") return cb(null, '{"state":"locked","unlock_expires_epoch":null}'); const o = listOut(); if (o instanceof Error) return cb(o, ""); cb(null, o); };

t("whitelist: note and unknown fields are dropped; pending first; text cleaned and truncated", () => {
  const items = D.parseList(JSON.stringify(seed));
  assert.deepStrictEqual(items.map((i) => i.number), [2, 1]);
  assert.deepStrictEqual(Object.keys(items[0]).sort(), ["created", "instructions", "kind", "label", "number", "requestedBy", "service", "status", "updated"]);
  assert(!JSON.stringify(items).includes(NOTE) && !JSON.stringify(items).includes(EXTRA));
  assert.strictEqual(items[0].instructions.length, 500);
  assert.strictEqual(items[0].requestedBy, "Social  Agent");
});
t("an entry without a status (added in the My Secrets window) counts as stored", () => {
  assert.strictEqual(D.parseList('[{"number": 3, "label": "added by hand"}]')[0].status, "stored");
});
t("an auto-detected Python does not make the feature ready", () => {
  const os = require("os"), A = require("../src/appConfig");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec-"));
  try {
    const tool = path.join(dir, "kleis.py"); fs.writeFileSync(tool, "");
    const exe = path.join(dir, "python.exe"); fs.writeFileSync(exe, "");
    const make = (env) => { const c = A.createAppConfig({ userDataDir: dir, env }); c.setRegistry(require("../src/features")); return c.feature("secrets"); };
    const auto = make({ PATH: dir, AGENT_DESKTOP_SECRETS_TOOL: tool });
    assert.strictEqual(auto.state, "needs-setup"); assert.deepStrictEqual(auto.missing, ["pythonExe"]);
    assert.strictEqual(make({ PATH: dir, AGENT_DESKTOP_SECRETS_TOOL: tool, AGENT_DESKTOP_PYTHON_EXE: exe }).state, "ready");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
t("runs only list and state with the configured Python, no shell, 5 s timeout", async () => {
  const calls = [];
  const r = await D.createStore({ cfg: cfg(), exists, execFile: answers(() => JSON.stringify(seed), calls) }).load();
  assert(r.ok); assert.strictEqual(r.state.state, "locked");
  assert.deepStrictEqual(calls.map((c) => c[1][1]).sort(), ["list", "state"]);
  for (const c of calls) { assert.strictEqual(c[0], "/fake/python"); assert.strictEqual(c[2].shell, false); assert.strictEqual(c[2].timeout, 5000); assert.strictEqual(c[2].windowsHide, true); }
});
t("broken / half-synced index: last good list kept; no tool output is passed on", async () => {
  let out = JSON.stringify(seed);
  const s = D.createStore({ cfg: cfg(), exists, execFile: answers(() => out) });
  assert((await s.load()).ok);
  for (const bad of ['[{"number": 1, "lab', '{"error":"x"}', Object.assign(new Error("Traceback " + NOTE), { code: 1 })]) {
    out = bad;
    const r = await s.load();
    assert.strictEqual(r.ok, false); assert.strictEqual(r.reason, "unreadable"); assert.strictEqual(r.items.length, 2);
    assert(!JSON.stringify(r).includes(NOTE));
  }
  out = Object.assign(new Error("t"), { killed: true });
  assert.strictEqual((await s.load()).reason, "timeout");
});
t("not set up: missing tool or Python, PATH-detected Python, .cmd shim, or switched off -> nothing runs", async () => {
  let ran = 0; const ex = () => { ran++; };
  for (const c of [cfg({ secretsTool: null }), cfg({ pythonExe: null }), cfg({ source: "auto" }), cfg({ pythonExe: "C:/x/python.cmd" }), cfg({ state: "off" })]) {
    const s = D.createStore({ cfg: c, exists, execFile: ex, spawn: ex });
    assert.strictEqual((await s.load()).reason, "needs-setup");
    assert.strictEqual(s.open().reason, "needs-setup");
  }
  assert.strictEqual(ran, 0);
});
t("open: detached, stdio ignored, debounced", () => {
  const seen = []; let at = 1000, unref = 0;
  const s = D.createStore({ cfg: cfg(), exists, now: () => at, spawn: (py, args, o) => { seen.push([py, args, o]); return { on() {}, unref() { unref++; } }; } });
  assert(s.open().ok); assert(s.open().debounced); at += D.OPEN_DEBOUNCE_MS; assert(s.open().ok);
  assert.strictEqual(seen.length, 2); assert.strictEqual(unref, 2);
  assert.deepStrictEqual(seen[0][1], ["/fake/kleis.py", "open"]);
  assert.strictEqual(seen[0][2].detached, true); assert.strictEqual(seen[0][2].stdio, "ignore"); assert.strictEqual(seen[0][2].shell, false);
});
t("IPC: the note never reaches the renderer; other senders refused; demo / test mode runs nothing", async () => {
  const h = {}, wc = {}; let ran = 0, off = false;
  M.init({ ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }), cfg: cfg(), exists, disabled: () => off,
    execFile: answers(() => { ran++; return JSON.stringify(seed); }), spawn: () => { ran++; return { on() {}, unref() {} }; } });
  assert.deepStrictEqual(Object.keys(h).sort(), ["secrets-load", "secrets-open"]);
  assert.strictEqual((await h["secrets-load"]({ sender: {} })).reason, "refused");
  const sent = JSON.stringify(await h["secrets-load"]({ sender: wc }));
  assert(sent.includes("Fake mail token") && !sent.includes(NOTE) && !sent.includes(EXTRA));
  off = true; ran = 0;
  assert.strictEqual((await h["secrets-load"]({ sender: wc })).reason, "needs-setup");
  assert.strictEqual((await h["secrets-open"]({ sender: wc })).reason, "needs-setup");
  assert.strictEqual(ran, 0);
});
t("config: the tool is derived from the security agent's folder", () => {
  const os = require("os"), dir = fs.mkdtempSync(path.join(os.tmpdir(), "sec-"));
  try {
    const { createAppConfig, KEYS } = require("../src/appConfig");
    const c = createAppConfig({ userDataDir: dir, env: { AGENT_DESKTOP_AGENTS_ROOT: dir, AGENT_DESKTOP_ROLE_SECURITY: "Sec" } });
    assert(KEYS.secretsTool.exec);
    assert.strictEqual(c.get("secretsTool"), path.join(dir, "Sec", "Tools", "KLEIS", "kleis.py"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
t("wiring: renderer is textContent only; main disables test and demo mode", () => {
  const R = (p) => fs.readFileSync(path.join(__dirname, "..", "src", p), "utf8");
  assert(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|\.href\s*=|createElement\("a"\)/.test(R("renderer/secrets.js")));
  assert(/secretsMain[\s\S]{0,200}testMode\.TEST_MODE/.test(R("main.js")));
  assert(R("renderer/index.html").includes('src="secrets.js"'));
  assert(R("preload.js").includes('"secrets-load"'));
});
chain.then(() => { console.log(fails ? fails + " failed" : "all passed"); process.exit(fails ? 1 : 0); });
