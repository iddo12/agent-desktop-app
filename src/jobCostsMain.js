// Job Costs IPC (v1.180.0, main process). Read only: one channel, no argument. The file comes from the configuration (jobCostsFile);
// the renderer can never make main read anything else. The file is read on each open of the page and on Refresh, never polled.
"use strict";
const J = require("./jobCostsData");

function init({ ipcMain, getMainWindow, cfg, disabled, log }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  const file = () => { try { return cfg.get("jobCostsFile") || null; }   // not isReady: a file that does not exist yet must say "not written yet", not "set up"; no workspace -> null -> needs-setup
    catch (e) { return null; } };
  ipcMain.handle("jobcosts-load", async (event) => {
    if (!guard(event)) { say("jobcosts-load refused: not the main window"); return { ok: false, reason: "unreadable" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      let st = null; try { st = cfg.feature ? cfg.feature("jobCosts").state : null; } catch (e) { st = null; }
      if (st === "off") return { ok: false, reason: "needs-setup" };   // switched off in Setup: do not read the file
      return J.load(file());
    } catch (e) { say("jobcosts-load failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "unreadable" }; }
  });
}

module.exports = { init };
