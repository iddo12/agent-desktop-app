"use strict";
// v1.164.0 PHONE ALERTS - main-process wiring (logic and tests: src/phonePush.js). Loaded from main.js inside try/catch: a fault here can
// only switch the feature off. Settings are per user (<userData>\phone-push.json, default OFF); the topic is wrapped with safeStorage.
// Test mode (sandbox): nothing leaves the machine, pushes are appended to <userData>\phone-push-stub.jsonl, unless the sandbox is started with
// AGENT_DESKTOP_PHONE_PUSH_LIVE=1 (used once to prove delivery to a real ntfy server with a throw-away topic).
const { riskTag } = require("./riskTag");
const { parseNeeds } = require("./approvalsPopup");
const fs = require("fs");
const path = require("path");
const pp = require("./phonePush");

function init({ ipcMain, app, safeStorage, getMainWindow, testMode, openQuestionsDir, agentName, knownAgents, log }) {
  const userData = app.getPath("userData");
  const safe = {
    available: () => { try { return !!safeStorage && safeStorage.isEncryptionAvailable(); } catch (e) { return false; } },
    wrap: (s) => safeStorage.encryptString(String(s)).toString("base64"),
    unwrap: (b) => safeStorage.decryptString(Buffer.from(String(b), "base64")),
  };
  const prefs = pp.createPrefs(path.join(userData, "phone-push.json"), fs, safe);
  const stubFile = path.join(userData, "phone-push-stub.jsonl");
  const live = !testMode || process.env.AGENT_DESKTOP_PHONE_PUSH_LIVE === "1";

  function post(server, body) {
    if (!live) {   // sandbox: record what WOULD be sent (topic masked), send nothing
      try { fs.appendFileSync(stubFile, JSON.stringify({ t: Date.now(), server, body: Object.assign({}, body, { topic: String(body.topic).slice(0, 4) + "..." }) }) + "\n"); } catch (e) { /* ignore */ }
      return Promise.resolve({ ok: true, status: 200, stub: true });
    }
    return new Promise((resolve) => {
      let u; try { u = new URL(server); } catch (e) { return resolve({ ok: false, status: 0, error: "bad server" }); }
      const mod = u.protocol === "https:" ? require("https") : require("http");
      const data = Buffer.from(JSON.stringify(body), "utf-8");
      const req = mod.request({ method: "POST", hostname: u.hostname.replace(/^\[|\]$/g, ""), port: u.port || undefined, path: (u.pathname.replace(/\/+$/, "")) + "/", timeout: 10000,
        headers: { "Content-Type": "application/json; charset=utf-8", "Content-Length": data.length } }, (res) => {
        res.resume(); res.on("end", () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode }));
      });
      req.on("timeout", () => { req.destroy(new Error("timeout")); });
      req.on("error", (e) => resolve({ ok: false, status: 0, error: String(e.message).slice(0, 80) }));
      req.end(data);
    });
  }
  const notifier = pp.createNotifier({ prefs, post, now: () => Date.now(), log: (l) => { try { log(l); } catch (e) { /* ignore */ } } });

  const fromApp = (event) => { const w = getMainWindow(); return !!(w && !w.isDestroyed() && event.sender === w.webContents); };
  ipcMain.handle("phone-push-get", (event) => {
    if (!fromApp(event)) return null;
    const g = prefs.get();
    return Object.assign({}, g, { topic: prefs.topic(), defaultServer: pp.DEFAULT_SERVER, sandbox: !live });
  });
  ipcMain.handle("phone-push-set", (event, patch) => {
    if (!fromApp(event)) return { ok: false, error: "not allowed" };
    const keys = {}; for (const k of ["enabled", "server", "onNeeds", "onFinished"]) if (patch && k in patch) keys[k] = patch[k];
    const r = prefs.set(keys);
    if (r.ok) r.prefs = Object.assign({}, r.prefs, { topic: prefs.topic() });
    return r;
  });
  ipcMain.handle("phone-push-rotate", (event) => {
    if (!fromApp(event)) return { ok: false, error: "not allowed" };
    const r = prefs.rotate();
    if (r.ok) r.prefs = Object.assign({}, r.prefs, { topic: prefs.topic() });
    return r;
  });
  ipcMain.handle("phone-push-test", async (event) => {   // the owner's own click; works even while the switch is off (so setup can be checked first)
    if (!fromApp(event)) return { ok: false, error: "not allowed" };
    if (!prefs.topic()) return { ok: false, error: "Turn Phone alerts on first (that creates your private topic)." };
    const r = await notifier.notify("test", "");
    return { ok: !!r.sent, why: r.why, status: r.status, error: r.error };
  });

  // ---- event sources
  const askSeen = new Set(), askPrimed = { primed: false };
  function scanAsks() {
    if (!prefs.get().enabled) { askPrimed.primed = false; askSeen.clear(); return; }   // when off, keep nothing; switching on starts from "now"
    let names; try { names = fs.readdirSync(openQuestionsDir()); } catch (e) { return; }
    const asks = [];
    for (const f of names) {
      if (!/^[\w.-]+\.json$/.test(f)) continue;
      const id = f.replace(/\.json$/, "");
      if (askSeen.has(id)) continue;
      let agent = "";
      if (askPrimed.primed) { try { const d = JSON.parse(fs.readFileSync(path.join(openQuestionsDir(), f), "utf-8").replace(/^﻿/, "")); agent = d && typeof d.agent === "string" ? d.agent : ""; } catch (e) { /* unreadable: still counted as new */ } }
      asks.push({ id, agent });
    }
    // the ask file's `agent` is free text written by an agent: only a name that is a real agent on this PC reaches the phone, else "An agent"
    let known = []; try { known = (knownAgents ? knownAgents() : []).map((x) => String(x).toLowerCase()); } catch (e) { known = []; }
    for (const a of pp.newAsks(askSeen, asks, askPrimed)) notifier.notify("needs", a.agent && known.includes(String(a.agent).toLowerCase()) ? a.agent : "");
  }
  const timer = setInterval(() => { try { scanAsks(); } catch (e) { /* never break the app */ } }, 5000);
  if (timer.unref) timer.unref();

  const firedApprovals = new Map(), workTrack = new Map(), workPrimed = { primed: false };
  // called from checkApprovalBlocked every 3 s: pending = approvalPending (Map agentPath -> {needs, since}); states = the daemon job scan
  let apprPrimed = false;
  function onScan(pending, states, now) {
    if (!prefs.get().enabled) { firedApprovals.clear(); workTrack.clear(); workPrimed.primed = false; apprPrimed = false; return; }
    if (!apprPrimed) { apprPrimed = true; for (const [k, v] of pending) if (v && typeof v.since === "number") firedApprovals.set(k, v.since); }   // prompts already waiting when the app/switch came up are not new
    for (const d of pp.approvalsDue(pending, firedApprovals, now)) { const n = parseNeeds(d.needs); notifier.notify("needs", agentName(d.agentPath), { risk: riskTag(n.tool, n.action) }); }
    const working = new Map(), blocked = new Set();
    for (const [p, e] of states || []) { working.set(p, !!e.working); if (e.blocked) blocked.add(p); }
    for (const d of pp.finishedDue(working, blocked, workTrack, now, workPrimed)) notifier.notify("finished", agentName(d.agentPath));
  }
  return { onScan, scanAsks, notifier, prefs };
}
module.exports = { init };
