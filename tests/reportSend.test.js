// node tests/reportSend.test.js - v1.169.0 optional "Send to LensVid" (src/reportSend.js + two handlers in src/bugReportMain.js).
// Off unless reportIntakeUrl is set; consent screen first; one click = one POST; main holds the address and the bytes.
// Set REPORT_INTAKE_DIR to the ReportIntake Worker folder to also run one real round trip through its handler (skipped otherwise).
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const rs = require("../src/reportSend");
const br = require("../src/bugReport");
const brMain = require("../src/bugReportMain");
const SRC = path.join(__dirname, "..", "src");
const rd = (...p) => fs.readFileSync(path.join(SRC, ...p), "utf8");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adreportsend-"));
let seq = 0;
const mk = (n) => { const d = path.join(tmp, n + (++seq)); fs.mkdirSync(d, { recursive: true }); return d; };
const tests = [];
const t = (name, fn) => tests.push([name, fn]);
const URL_OK = "https://report.example.com/v1/report";
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);

function fakeFetch(reply) {
  const calls = [];
  const f = async (url, init) => { calls.push({ url, init }); if (reply instanceof Error) throw reply; return { status: reply.status, json: async () => reply.body }; };
  f.calls = calls; return f;
}
const OKID = "2026-11-26/0f8fad5b-d9cb-469f-a165-70867728950e";

t("endpointOf: https + exact /v1/report only", () => {
  assert.strictEqual(rs.endpointOf(URL_OK), URL_OK);
  for (const bad of [null, "", "  ", "http://report.example.com/v1/report", "https://u:p@report.example.com/v1/report", "https://report.example.com/v1/report?x=1",
    "https://report.example.com/v1/report#a", "https://report.example.com/v1/other", "file:///C:/x/v1/report", "javascript:alert(1)", "https://x.com/" + "a".repeat(400) + "/v1/report", 42])
    assert.strictEqual(rs.endpointOf(bad), null, String(bad));
});

t("installId: a v4 uuid, made once and reused; nothing about the PC in it", () => {
  const d = mk("ud");
  const a = rs.installId(d), b = rs.installId(d);
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); assert.strictEqual(a, b);
  fs.writeFileSync(path.join(d, "report-install-id"), "not-a-uuid"); assert.notStrictEqual(rs.installId(d), "not-a-uuid");
});

t("packFlat: flat names, allow-list only, report.md required, 3 MB cap", () => {
  const p = rs.packFlat([{ name: "report.md", data: Buffer.from("hi") }, { name: "screenshot.png", data: PNG }]);
  assert.ok(p.ok); const names = br.readZip(p.body).map((e) => e.name); assert.deepStrictEqual(names.sort(), ["report.md", "screenshot.png"]);
  assert.deepStrictEqual(rs.packFlat([{ name: "evil.exe", data: Buffer.from("x") }, { name: "report.md", data: Buffer.from("x") }]), { ok: false, error: "not-allowed-file" });
  assert.deepStrictEqual(rs.packFlat([{ name: "x/report.md", data: Buffer.from("x") }]), { ok: false, error: "not-allowed-file" });
  assert.deepStrictEqual(rs.packFlat([{ name: "app-log.txt", data: Buffer.from("x") }]), { ok: false, error: "nothing-to-send" });
  assert.deepStrictEqual(rs.packFlat([]), { ok: false, error: "nothing-to-send" });
  const big = require("crypto").randomBytes(3 * 1024 * 1024 + 10);
  assert.deepStrictEqual(rs.packFlat([{ name: "report.md", data: Buffer.from("x") }, { name: "screenshot.png", data: Buffer.concat([PNG, big]) }]), { ok: false, error: "too-large" });
});

t("send: exact headers, no redirects, no cookies; only a well-formed id counts as sent; errors mapped", async () => {
  const files = [{ name: "report.md", data: Buffer.from("hi") }];
  const iid = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const f = fakeFetch({ status: 200, body: { ok: true, id: OKID } });
  assert.deepStrictEqual(await rs.send({ endpoint: URL_OK, files, installId: iid, appVersion: "1.169.0", post: f }), { ok: true, id: OKID });
  const c = f.calls[0]; assert.strictEqual(c.url, URL_OK); assert.strictEqual(c.init.method, "POST"); assert.strictEqual(c.init.redirect, "error"); assert.strictEqual(c.init.credentials, "omit");
  assert.deepStrictEqual(Object.keys(c.init.headers).sort(), ["content-type", "x-app-version", "x-install-id"]); assert.strictEqual(c.init.headers["content-type"], "application/zip");
  for (const [reply, err] of [[{ status: 429, body: {} }, "rate-limited"], [{ status: 503, body: {} }, "busy"], [{ status: 413, body: {} }, "too-large"], [{ status: 400, body: { ok: false } }, "refused"],
    [{ status: 200, body: { ok: true, id: "../../etc" } }, "refused"], [{ status: 200, body: null }, "refused"], [new Error("offline"), "network"]])
    assert.strictEqual((await rs.send({ endpoint: URL_OK, files, installId: iid, appVersion: "1.169.0", post: fakeFetch(reply) })).error, err, JSON.stringify(reply));
  const none = fakeFetch({ status: 200, body: { ok: true, id: OKID } });
  assert.strictEqual((await rs.send({ endpoint: "http://x/v1/report", files, installId: iid, appVersion: "1.169.0", post: none })).error, "not-configured"); assert.strictEqual(none.calls.length, 0);
});

// ---- the IPC flow, with a fake main window
function rig(url, fetchImpl) {
  const handlers = {}, ipcMain = { handle: (c, f) => { handlers[c] = f; } };
  const frame = { id: "main" }, win = { webContents: { id: 1, mainFrame: frame }, isDestroyed: () => false }, main = { sender: win.webContents, senderFrame: frame }, other = { sender: { id: 2 }, senderFrame: { id: "x" } };
  const ud = mk("userdata"), desktop = mk("desktop"), shot = path.join(mk("pics"), "s.png"); fs.writeFileSync(shot, PNG);
  const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: [shot] }) };
  brMain.register({
    ipcMain, dialog, shell: { showItemInFolder() {} }, getMainWindow: () => win, userDataDir: ud, appVersion: "1.169.0", desktopDir: () => desktop,
    listAgents: () => [], terminalTail: () => "", featureStates: () => [], appLog: () => [], names: () => [], gitCommit: async () => "", claudeVersion: async () => "",
    intakeUrl: () => url, httpPost: fetchImpl,
  });
  return { handlers, main, other };
}

t("IPC: no address -> no Send offered, both send handlers refuse, nothing goes out", async () => {
  const f = fakeFetch({ status: 200, body: { ok: true, id: OKID } });
  const r = rig(null, f);
  const info = await r.handlers["bug-report-info"](r.main, {}); assert.strictEqual(info.canSend, false);
  const c = await r.handlers["bug-report-create"](r.main, { what: "x", include: {} }); assert.ok(c.ok);
  assert.deepStrictEqual(await r.handlers["bug-report-send-info"](r.main, { token: c.sendToken }), { ok: false, error: "not-configured" });
  assert.deepStrictEqual(await r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true }), { ok: false, error: "not-configured" });
  assert.strictEqual(f.calls.length, 0);
});

t("IPC: consent lists every file + the picture; send needs confirm + the token; one click = one POST, never again", async () => {
  const f = fakeFetch({ status: 200, body: { ok: true, id: OKID } });
  const r = rig(URL_OK, f);
  for (const c of ["bug-report-send-info", "bug-report-send"]) assert.deepStrictEqual(await r.handlers[c](r.other, { token: 1, confirm: true }), { ok: false, error: "not-allowed" }, c);
  assert.strictEqual((await r.handlers["bug-report-info"](r.main, {})).canSend, true);
  await r.handlers["bug-report-pick-screenshot"](r.main, {});
  const c = await r.handlers["bug-report-create"](r.main, { what: "it froze", include: { screenshot: true } }); assert.ok(c.ok && c.sendToken, JSON.stringify(c));
  const ci = await r.handlers["bug-report-send-info"](r.main, { token: c.sendToken });
  assert.ok(ci.ok); assert.strictEqual(ci.host, "report.example.com");
  assert.deepStrictEqual(ci.files.map((x) => x.name).sort(), c.files.slice().sort());   // exactly what was written
  const shotRow = ci.files.find((x) => x.name === "screenshot.png"); assert.ok(shotRow && /^data:image\/png;base64,/.test(shotRow.image));
  assert.deepStrictEqual(await r.handlers["bug-report-send"](r.main, { token: c.sendToken }), { ok: false, error: "nothing-to-send" });   // no confirm
  assert.deepStrictEqual(await r.handlers["bug-report-send"](r.main, { token: c.sendToken + 1, confirm: true }), { ok: false, error: "nothing-to-send" });
  assert.strictEqual(f.calls.length, 0);
  const [s1, s2] = await Promise.all([r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true }), r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true })]);
  assert.deepStrictEqual(s1, { ok: true, id: OKID }); assert.deepStrictEqual(s2, { ok: false, error: "already-sent" });
  assert.strictEqual(f.calls.length, 1);
  const sent = br.readZip(f.calls[0].init.body).map((e) => e.name).sort(); assert.deepStrictEqual(sent, c.files.slice().sort());
  assert.deepStrictEqual(await r.handlers["bug-report-send-info"](r.main, { token: c.sendToken }), { ok: false, error: "already-sent" });
  await r.handlers["bug-report-info"](r.main, {});   // reopening the dialog forgets the report
  assert.deepStrictEqual(await r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true }), { ok: false, error: "nothing-to-send" });
});

t("IPC: a failed send is not retried (the person makes a new report)", async () => {
  const f = fakeFetch(new Error("offline"));
  const r = rig(URL_OK, f);
  const c = await r.handlers["bug-report-create"](r.main, { what: "x", include: {} });
  assert.strictEqual((await r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true })).error, "network");
  assert.strictEqual((await r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true })).error, "already-sent");
  assert.strictEqual(f.calls.length, 1);
});

t("static: the renderer never makes a network call or sees the address; preload send passes only a token", () => {
  const ren = rd("renderer", "bug-report.js");
  assert.ok(!/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|reportIntakeUrl|https?:\/\//.test(ren));
  const pre = rd("preload.js");
  assert.ok(/send: \(token\) => ipcRenderer\.invoke\("bug-report-send", \{ token, confirm: true \}\)/.test(pre));
  assert.ok(/reportIntakeUrl: \{ kind: "text"/.test(rd("appConfig.js")) && /derive: \(\) => null \},/.test(rd("appConfig.js")));
  const strs = require("../src/renderer/bug-report-strings.js");
  for (const k of ["not-configured", "nothing-to-send", "already-sent", "rate-limited", "busy", "too-large", "refused", "network"]) {
    assert.ok(strs.lang.en.errors[k] && strs.lang.he.errors[k], k);
  }
  for (const k of ["sendOffer", "sendTitle", "sendIntro", "sendBtn", "sendBack", "sentTitle", "sentText", "sendFailed", "sendKeep"]) assert.ok(strs.lang.en[k] && strs.lang.he[k], k);
});

t("round trip through the real ReportIntake Worker (needs REPORT_INTAKE_DIR)", async () => {
  const dir = process.env.REPORT_INTAKE_DIR;
  if (!dir) { console.log("    (skipped: REPORT_INTAKE_DIR not set)"); return; }
  const w = await import(require("url").pathToFileURL(path.join(dir, "src", "index.js")).href);
  const stored = {}, kv = {};
  const env = { SALT: "test-salt", REPORTS: { put: async (k, v) => { stored[k] = v; } }, LIMITS: { get: async (k) => kv[k] || null, put: async (k, v) => { kv[k] = v; } } };
  const viaWorker = async (url, init) => w.default.fetch(new Request(url, { method: init.method, headers: Object.assign({ "cf-connecting-ip": "203.0.113.9" }, init.headers), body: init.body }), env);
  const r = rig(URL_OK, viaWorker);
  await r.handlers["bug-report-pick-screenshot"](r.main, {});
  const c = await r.handlers["bug-report-create"](r.main, { what: "it froze", include: { screenshot: true } });
  const s = await r.handlers["bug-report-send"](r.main, { token: c.sendToken, confirm: true });
  assert.ok(s.ok, JSON.stringify(s));
  const keys = Object.keys(stored).map((k) => k.split("/").pop()).sort();
  assert.deepStrictEqual(keys, c.files.concat(["meta.json"]).sort());
});

(async () => {
  let fails = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log("  ok  " + name); } catch (e) { fails++; console.log("  FAIL " + name + "\n       " + (e && e.stack || e)); }
  }
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* best effort */ }
  console.log(fails ? fails + " of " + tests.length + " FAILED" : "all " + tests.length + " report send tests passed");
  process.exit(fails ? 1 : 0);
})();
