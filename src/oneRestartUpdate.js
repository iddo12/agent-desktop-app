"use strict";
// v1.204.0 - one click updates Agent Desktop AND Claude Code, with ONE restart.
// Pure decision + orchestration, all side effects injected (no npm, no Electron here).
// main.js wires: getInstalled/getLatest/isVersionNewer (existing helpers), installCli = installPrivateCli().

// Should the Claude Code CLI be updated together with the app update?
function decideCliUpdate({ testMode, platform, installed, latest, isVersionNewer }) {
  if (testMode) return { update: false, reason: "test-mode" };
  if (platform !== "win32") return { update: false, reason: "not-windows" };
  if (!latest) return { update: false, reason: "latest-unknown" };
  if (!installed) return { update: false, reason: "installed-unknown" }; // unknown install: leave it to the manual button
  if (typeof isVersionNewer !== "function" || !isVersionNewer(latest, installed)) return { update: false, reason: "up-to-date" };
  return { update: true, reason: "newer", installed, latest };
}

// Never throws. Returns { attempted, version?, cliError?, reason? }. A failure here must not block the app update.
async function updateCliAlongsideApp(deps) {
  const d = deps || {};
  let installed = null, latest = null;
  try {
    installed = d.getInstalled();
    latest = await d.getLatest();
  } catch (e) {
    return { attempted: false, reason: "check-failed" };
  }
  const dec = decideCliUpdate({ testMode: d.testMode, platform: d.platform, installed, latest, isVersionNewer: d.isVersionNewer });
  if (!dec.update) return { attempted: false, reason: dec.reason };
  try {
    const version = await d.installCli({ progress: d.progress });
    return { attempted: true, version };
  } catch (e) {
    const msg = (e && e.message) || String(e);
    try { if (d.log) d.log(`update & restart: Claude Code ${installed} -> ${latest} failed (${msg}); restarting the app anyway`); } catch (e2) {}
    return { attempted: true, cliError: msg };
  }
}

module.exports = { decideCliUpdate, updateCliAlongsideApp };
