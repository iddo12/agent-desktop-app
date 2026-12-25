// Is Claude Code signed in? Asked of the CLI itself (`claude auth status`), never by reading its
// credentials file (Legal release condition 1). Replaces the 2026-09-20 watchdog's file read.
// Cached: the CLI is asked at most every 5 minutes, every 30 s while signed out (to see recovery).
const childProcess = require("child_process");

const SIGNED_IN_INTERVAL_MS = 5 * 60 * 1000;
const SIGNED_OUT_INTERVAL_MS = 30 * 1000;

// The command exits 1 when signed out but still prints JSON, so the output is parsed, not the exit code.
// null = could not tell (no CLI, timeout, unknown output): never alarm on that.
function parseLoggedIn(stdout) {
  try {
    const v = JSON.parse(String(stdout)).loggedIn;
    return typeof v === "boolean" ? v : null;
  } catch (e) {
    return null;
  }
}

function createAuthStatus({ resolveExe, execFile = childProcess.execFile, now = Date.now }) {
  let broken = false, askedAt = -Infinity, pending = null;
  function ask() {
    return new Promise((resolve) => {
      try {
        const exe = resolveExe();
        const viaShell = /\.(cmd|bat)$/i.test(exe);
        execFile(viaShell ? `"${exe}"` : exe, ["auth", "status"], { timeout: 15000, windowsHide: true, shell: viaShell },
          (err, stdout) => resolve(parseLoggedIn(stdout)));
      } catch (e) {
        resolve(null);
      }
    });
  }
  return {
    isBroken: () => broken,
    refresh() {
      if (pending) return pending;
      if (now() - askedAt < (broken ? SIGNED_OUT_INTERVAL_MS : SIGNED_IN_INTERVAL_MS) - 1000) return Promise.resolve(broken);
      askedAt = now();
      pending = ask().then((loggedIn) => {
        if (loggedIn !== null) broken = !loggedIn;
        pending = null;
        return broken;
      });
      return pending;
    },
  };
}

module.exports = { createAuthStatus, parseLoggedIn };
