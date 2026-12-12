// How-To IPC (main process). Read only: one channel, no argument; only the main window may ask. Cached 60 s unless refresh is requested.
"use strict";
const D = require("./howtoData");

function init({ ipcMain, getMainWindow, cfg, disabled, log, execFile }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  let cache = null, busy = null;
  ipcMain.handle("howto-load", async (event, arg) => {
    if (!guard(event)) { say("howto-load refused: not the main window"); return { ok: false, reason: "refused" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      const force = !!(arg && arg.refresh === true);
      if (!force && cache && Date.now() - cache.at < 60000) return cache.r;
      if (!busy) busy = D.load(cfg, execFile).finally(() => { busy = null; });
      const r = await busy;
      if (r.ok) cache = { at: Date.now(), r };
      else say("howto-load failed: " + r.reason);
      return r;
    } catch (e) { say("howto-load failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "unreadable" }; }
  });
}

module.exports = { init };
