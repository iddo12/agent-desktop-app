// My Secrets IPC (main process). Two channels, neither takes an argument; only the main window may ask. Logs codes only.
"use strict";
const D = require("./secretsData");

function init({ ipcMain, getMainWindow, cfg, disabled, log, execFile, spawn, exists }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  const store = D.createStore({ cfg, execFile, spawn, exists });
  const handle = (channel, fn) => ipcMain.handle(channel, async (event) => {
    if (!guard(event)) { say(channel + " refused: not the main window"); return { ok: false, reason: "refused" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };   // demo / test mode: the real tool is never run
      return await fn();
    } catch (e) { say(channel + " failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "unreadable" }; }
  });
  handle("secrets-load", () => store.load());
  handle("secrets-open", () => store.open());
}

module.exports = { init };
