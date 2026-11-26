"use strict";
// Main-process side of "Known problems" (v1.165.0). Main code calls report(signal) where it already sees a failure; a matched problem
// is pushed to the main window ("known-problem") and kept, so a window that loads later can ask for it ("known-problems-current").
// The renderer can only send a catalog id: the address a fix opens comes from src/knownProblems.js FIX_TARGETS, never from the renderer.
// IPC is main-window only (same sender + main-frame check as bugReportMain). In test mode a fix is recorded in
// <userData>/known-problems-stub.jsonl instead of opening anything.

const path = require("path");
const kp = require("./knownProblems");

function register(deps) {
  const { ipcMain, shell, getMainWindow, isTestMode, userDataDir } = deps;
  const fsx = deps.fs || require("fs");
  const tracker = kp.createTracker(deps.now ? { now: deps.now } : {});
  const bad = (error) => ({ ok: false, error });

  function fromMainWindow(event) {
    try {
      const w = getMainWindow();
      if (!(w && !w.isDestroyed() && event && event.sender === w.webContents)) return false;
      return !!event.senderFrame && event.senderFrame === w.webContents.mainFrame;
    } catch (e) { return false; }
  }
  const handle = (channel, fn) => ipcMain.handle(channel, async (event, a) => {
    if (!fromMainWindow(event)) return bad("not-allowed");
    try { return await fn(a && typeof a === "object" ? a : {}); } catch (e) { return bad("internal"); }
  });
  const known = (id) => typeof id === "string" && kp.CATALOG.some((x) => x.id === id);

  function report(signal) {
    let hit = null;
    try { hit = tracker.report(signal); } catch (e) { return null; }
    if (!hit) return null;
    try { const w = getMainWindow(); if (w && !w.isDestroyed()) w.webContents.send("known-problem", hit); } catch (e) { /* window not ready: current() has it */ }
    try { console.log("[known-problems] " + hit.id); } catch (e) { /* no console */ }
    return hit;
  }

  handle("known-problems-current", async () => ({ ok: true, items: tracker.current() }));
  handle("known-problem-dismiss", async (a) => (known(a.id) ? { ok: tracker.dismiss(a.id) } : bad("unknown")));
  handle("known-problem-fix", async (a) => {
    if (!known(a.id)) return bad("unknown");
    const url = kp.fixUrl(a.id);
    if (!url) return bad("no-fix");
    if (isTestMode && isTestMode()) {
      try { fsx.appendFileSync(path.join(userDataDir, "known-problems-stub.jsonl"), JSON.stringify({ at: new Date().toISOString(), id: a.id, url }) + "\n"); } catch (e) { return bad("internal"); }
      return { ok: true, stub: true };
    }
    await shell.openExternal(url);
    return { ok: true };
  });
  return { report, tracker };
}

module.exports = { register };
