// v1.213.0 ROSTER WINDOW with sealed Yes/No (design: Security\docs\roster_sealed_click_design_2026-12-25.md). Agent Desktop's own window on the fleet roster
// (data from shared_tools\fleet_scheduler\roster.py). Its card buttons call the SAME dock-ask-list / dock-ask-answer IPC as THYRA, so the answer is delivered,
// sealed and resolved by the existing path: no new key, signer or seal format. Narrow on purpose: this window may list asks and answer a plain one, send an
// unsealed note (roster.py --send) and nothing else; it is NOT added to isApprovalsSender (no approvals, dismiss, reply or shell calls).
"use strict";
const path = require("path"), fs = require("fs");

const MAX_OUT = 8 * 1024 * 1024, MAX_NOTE = 1500, KINDS = ["answer", "yes", "no", "thyra", "nudge"];

// true only for the Roster window's own main frame
function isSender(win, event) {
  try {
    if (!win || win.isDestroyed() || !event) return false;
    return event.sender === win.webContents && !!event.senderFrame && event.senderFrame === event.sender.mainFrame;
  } catch (e) { return false; }
}
// Why the Roster may NOT answer this ask (null = it may). current = the ask file as read now. A command card must be read and run in THYRA, a held IRIS
// reply is decided there, and attachments are only shown there, so none of those is answered from here.
function refusal(current) {
  if (!current) return "that question is already answered or withdrawn";
  if (current.iris_held) return "this held reply is answered in THYRA";
  if (current.command) return "a card with a command is answered in THYRA";
  if (Array.isArray(current.attachments) && current.attachments.length) return "a card with attachments is answered in THYRA";
  return null;
}
function cleanSend(req) {
  const r = req || {}, s = (v, n) => (typeof v === "string" && v.length <= n ? v : null);
  const agent = s(r.agent, 200), task = s(r.task, 200), text = s(r.text === undefined ? "" : r.text, MAX_NOTE);
  if (!agent || !task || text === null || KINDS.indexOf(r.kind) < 0) return null;
  return { agent, task, kind: r.kind, text };
}
// runs roster.py once; resolves with the parsed last line (the process may live on to wake an agent, so the first full line is enough)
function runRoster(deps, args, input, timeoutMs) {
  return new Promise((resolve) => {
    let out = "", finished = false;
    const done = (v) => { if (!finished) { finished = true; clearTimeout(timer); resolve(v); } };
    let timer = null, child;
    const py = deps.pythonExe(), script = deps.script();
    if (!py || !script || !fs.existsSync(script)) return resolve({ error: "Python or roster.py is not set up" });
    try { child = deps.spawn(py, ["-X", "utf8", script].concat(args), { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] }); } catch (e) { return resolve({ error: "could not start Python" }); }
    timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } done({ error: "Roster took too long" }); }, timeoutMs);
    const parse = () => { try { return JSON.parse(out.trim().split("\n").pop()); } catch (e) { return null; } };
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (d) => {
      if (out.length + d.length > MAX_OUT) { try { child.kill(); } catch (e) { /* gone */ } return done({ error: "Roster answer too large" }); }
      out += d;
      if (input !== null && out.indexOf("\n") >= 0) { const j = parse(); if (j) done(j); }
    });
    child.on("error", () => done({ error: "could not start Python" }));
    child.on("close", () => done(parse() || { error: "Roster gave no answer" }));
    child.stdin.on("error", () => { /* the script ended early: close reports it */ });
    child.stdin.end(input === null ? "" : input);
  });
}

// deps = { BrowserWindow, ipcMain, spawn, pythonExe(), script(), icon() }
function init(deps) {
  let win = null;
  const open = () => {
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); return; }
    win = new deps.BrowserWindow({
      width: 1300, height: 860, minWidth: 380, minHeight: 400, title: "Roster", autoHideMenuBar: true, backgroundColor: "#f6f7f9",
      icon: deps.icon ? deps.icon() : undefined,
      webPreferences: { preload: path.join(__dirname, "roster-window-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.setMenuBarVisibility(false);
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.on("closed", () => { win = null; });
    win.loadFile(path.join(__dirname, "renderer", "roster-window.html"));
  };
  deps.ipcMain.handle("roster-data", async (event) => (isSender(win, event) ? runRoster(deps, ["--json"], null, 60000) : { error: "not allowed" }));
  deps.ipcMain.handle("roster-send", async (event, req) => {
    if (!isSender(win, event)) return { error: "not allowed" };
    const c = cleanSend(req);
    return c ? runRoster(deps, ["--send"], JSON.stringify(c), 60000) : { error: "bad request" };
  });
  return { open, isSender: (event) => isSender(win, event) };
}

module.exports = { init, isSender, refusal, cleanSend, runRoster };
