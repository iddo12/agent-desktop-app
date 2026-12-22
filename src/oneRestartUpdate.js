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

// v1.204.2 - on EVERY start (before the first agent dispatch) bring the private Claude Code CLI up to the latest npm version.
// Never throws, at most one attempt per call, a failed check/offline/live agents = skip (the next start tries again).
// installCli stops this app's own agents + ptys, so it is only called when no background agent is alive.
async function updateCliAtStart(deps) {
  const d = deps || {};
  const say = (m) => { try { if (d.log) d.log(`startup CLI update: ${m}`); } catch (e) {} };
  try {
    if (d.testMode) return { attempted: false, reason: "test-mode" };
    const repair = typeof d.needsRepair === "function" && !!d.needsRepair(); // an earlier install was interrupted: repair even if the version looks current
    if (!repair && typeof d.privateReady === "function" && !d.privateReady()) return { attempted: false, reason: "no-private-cli" }; // only ever updates the private copy
    let installed = null, latest = null;
    try { installed = d.getInstalled(); latest = await d.getLatest(); } catch (e) { say("version check failed, skipped"); return { attempted: false, reason: "check-failed" }; }
    const dec = repair ? { update: true, reason: "repair" } : decideCliUpdate({ testMode: d.testMode, platform: d.platform, installed, latest, isVersionNewer: d.isVersionNewer });
    if (!dec.update) { say(`not needed (${dec.reason}${installed ? `, installed ${installed}` : ""})`); return { attempted: false, reason: dec.reason }; }
    let live = true;
    try { live = !!(await d.anyLiveAgents()); } catch (e) { live = true; }
    if (live) { say(`${installed} -> ${latest} skipped: agents are running, will retry on the next start`); return { attempted: false, reason: "agents-running" }; }
    say(`${installed} -> ${latest} installing`);
    try {
      const version = await d.installCli({ progress: d.progress });
      say(`Claude Code updated to ${version}`);
      return { attempted: true, version };
    } catch (e) {
      const msg = (e && e.message) || String(e);
      say(`${installed} -> ${latest} failed (${msg}); the old CLI stays in use`);
      return { attempted: true, cliError: msg };
    }
  } catch (e) {
    return { attempted: false, reason: "error" };
  }
}

module.exports = { decideCliUpdate, updateCliAlongsideApp, updateCliAtStart };
