// ARGUS "Scheduled" tab IPC (v1.192.0, main process). Two channels, both read only for the computer's tasks:
//   schedules-load     the saved snapshot + Agent Desktop's own timers
//   schedules-refresh  run the collector again (it only reads), then the same
// Neither takes an argument: the renderer cannot choose a file, a script or a task.
"use strict";
const S = require("./service");

function init({ ipcMain, getMainWindow, context, timers, flowsEnabled, disabled, log }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  const own = () => { try { return S.appRows(timers ? timers() : []); } catch (e) { return []; } };
  async function answer(event, refresh) {
    if (!guard(event)) { say("refused: not the main window"); return { ok: false, reason: "unreadable" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      const ctx = context();
      const run = refresh ? await S.collect(ctx, { flowsEnabled }) : null;
      const r = await S.load(ctx);
      return Object.assign(r, { app: own(), canRefresh: !!(ctx && ctx.script && ctx.file), run });
    } catch (e) { say("failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "unreadable" }; }
  }
  ipcMain.handle("schedules-load", (event) => answer(event, false));
  ipcMain.handle("schedules-refresh", (event) => answer(event, true));
}

module.exports = { init };
