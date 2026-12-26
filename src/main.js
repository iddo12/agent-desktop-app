// v1.77.2: test-mode isolation guard - must be the very first thing to run (wraps fs writes + child_process cwd in test mode only).
// v1.86.0 demo mode: with AGENT_DESKTOP_DEMO=1 this builds the fictional demo world and redirects every location the app reads; otherwise it is { ON: false }.
const demo = require("./demo");
const testGuard = require("./testGuard");
testGuard.install();
// v1.132.0 sync guard (src/syncGuard.js): traces blocking sync calls from a worker thread, reads agent files through a thread pool with a timeout + cache,
// gives execSync/spawnSync a default timeout. Needs a slow sync client (a 2 s open per Dropbox file froze the main thread for minutes, 18 Oct 2026).
const syncGuard = require("./syncGuard");
syncGuard.install();
// v1.123.0: keeps the last ~400 console lines in memory only, for "Report a problem" (src/appLogRing.js)
require("./appLogRing").install();
// v1.121.0: where ARGUS, Memory, Keep working and the usage code find their files comes from the configuration layer (src/featureCtx.js)
const featureCtx = require("./featureCtx").create({ cfg: require("./appConfig"), guard: testGuard });
const { app, BrowserWindow, ipcMain, dialog, Menu, shell, clipboard, Notification, screen, Tray, globalShortcut } = require("electron");
// v1.93.0: AD_PERF=1 only - per-IPC timing, event-loop stalls, memory, optional sync-fs accounting (src/perfLog.js).
// Must wrap ipcMain before any handler below is registered. A no-op without the env var.
const perfLog = require("./perfLog");
perfLog.init({ app, ipcMain });
// Stall watch (src/stallWatch.js): records every main-thread freeze of 500 ms or more with the IPC handler / timer that was running.
// Must wrap ipcMain and setInterval before any handler or timer below is registered. AD_STALLWATCH=0 turns it off.
const stallWatch = require("./stallWatch");
stallWatch.install({ ipcMain });
const path = require("path");
const fs = require("fs");
const { readJsonFile } = require("./jsonfile");
const https = require("https");
const { execSync, execFileSync, execFile, spawn } = require("child_process");
const pty = require("node-pty");
const { updateCliAlongsideApp, updateCliAtStart } = require("./oneRestartUpdate");
const { listAgents, createAgent, updateAgent, deleteAgent, setAgentPaused: setAgentPausedRaw, isAgentPaused } = require("./agents");
// v1.110.0: every pause/resume made in the main process (Pause button, the sandbox budget guard) is announced to the window,
// so the renderer's agent list (and the message outbox) never goes on believing an agent is running when it is paused.
function setAgentPaused(agentPath, paused) {
  const state = setAgentPausedRaw(agentPath, paused);
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("agent-paused-changed", { agentPath, paused: !!state }); } catch (e) { /* cosmetic: the outbox also asks main before any re-send */ }
  return state;
}
ipcMain.handle("agent-is-paused", (event, { agentPath }) => isAgentPaused(agentPath));
const { readGroups, writeGroups } = require("./groups");
const {
  syncArchive,
  syncArchiveInBackground,
  listArchivedDays,
  readArchivedDay,
  encodeProjectPath,
  getLatestUsage,
  getUsageWindows,
  getLiveTranscriptBlocks,
  getSessionActivity,
  getLatestTranscriptMtimeMs,
  getLatestActivityMs,
  getSubagentActivityMs,
  countLiveSubagents,
  getLatestTranscriptSizeBytes,
  getLastRealProgressMs,
  getHaltInfo,
  listConversations,
  getCurrentConversation,
  setConversationTitle,
  repinAgentName,
} = require("./archive");
const { withFsRetryAsync } = require("./fsRetry");
const testMode = require("./testMode");
const overview = require("./overview");
const registry = require("./registry");
const argus = require("./argus-data");
const memoryData = require("./memory-data");
const workspaceTrust = require("./workspaceTrust");
const appUpdate = require("./app-update");

// Must run before ANY app.getPath("userData") call, including the module-scope
// consts further down (UI_FLAGS_PATH, SENT_LOG_PATH, the watchdog logs) - they
// are evaluated at require time, so redirecting later would leave half this
// instance writing into the live instance's state.
if (!testMode.TEST_MODE) { try { app.setAppUserModelId("com.owner.agentdesktop"); } catch (e) { /* taskbar grouping only */ } }   // 2026-11-21: own identity so the taskbar button takes the window icon
if (testMode.TEST_MODE) {
  try {
    // A distinct AppUserModelID keeps Windows from grouping the sandbox under
    // the same taskbar button as the real app - without it the two share one
    // button and the amber icon never gets shown separately.
    app.setAppUserModelId("com.owner.agentdesktop.sandbox");
    if (demo.ON) app.setPath("userData", demo.P.userData); // v1.86.0 demo mode: its own userData, inside the demo base folder
    else app.setPath("userData", path.join(app.getPath("appData"), "agent-desktop-test" + String(process.env.AGENT_DESKTOP_TEST_SUFFIX || "").replace(/[^A-Za-z0-9_-]/g, "")));  // v1.68.0: a second sandbox instance (own userData) can run beside another agent's
  } catch (e) {
    // Better to refuse to start than to run a test instance that shares the live one's logs, sent-message history and UI flags.
    // v1.121.0: but "appData cannot be resolved" (a bare or stripped environment) is not a reason to crash with a native error dialog:
    // test mode only, fall back to a private folder in the temp directory (never the live userData), and say so on stderr.
    try {
      const fb = path.join(require("os").tmpdir(), "agent-desktop-test" + String(process.env.AGENT_DESKTOP_TEST_SUFFIX || "").replace(/[^A-Za-z0-9_-]/g, ""));
      fs.mkdirSync(fb, { recursive: true });
      app.setPath("userData", fb);
      console.error("[test-mode] appData could not be resolved (" + e.message + "); userData is " + fb);
    } catch (e2) {
      throw new Error("Test mode could not redirect userData: " + e.message);
    }
  }
}

// v1.182.2 (2026-11-30, Security; task sandbox-try-to-reproduce-the-agent-desktop-silen): local crash dumps.
// crashReporter.start() was never called, so the three "silent vanish" incidents left no dump at all.
// Local only: nothing is uploaded. Dumps land in <userData>\Crashpad\reports (sandbox: its own userData, set above).
try {
  const { crashReporter } = require("electron");
  const dumpDir = path.join(app.getPath("userData"), "Crashpad");
  fs.mkdirSync(dumpDir, { recursive: true });
  app.setPath("crashDumps", dumpDir);
  crashReporter.start({ uploadToServer: false, compress: true });
} catch (e) { console.error("[crash-dumps] crashReporter.start failed: " + e.message); }

// Deliberately leads with the distinguishing word rather than appending it.
// the owner's note on seeing the first sandbox launch: "call it something else - it
// can be confusing". A title of "Agent Desktop - sandbox" is no help in a
// taskbar or an alt-tab list, where both instances truncate to "Agent
// Desktop...". Leading with SANDBOX survives truncation.
const SANDBOX_WINDOW_TITLE = "SANDBOX - Agent Desktop test copy (not your real agents)";

// Written on every startup so anyone (Claude, in practice) can answer "is it
// running, which version, and has it been restarted since?" without asking
// the owner. He asked for this directly after restarting for a fix and there being
// no way to confirm which build was actually live - the source version in
// package.json says what is on disk, not what is running.
function writeRuntimeStamp() {
  try {
    const stamp = {
      version: app.getVersion(),
      pid: process.pid,
      startedAt: new Date().toISOString(),
      testMode: testMode.TEST_MODE,
      electron: process.versions.electron,
    };
    fs.writeFileSync(path.join(app.getPath("userData"), "runtime.json"), JSON.stringify(stamp, null, 2), "utf-8");
  } catch (e) {
    /* never a reason to fail startup */
  }
}

let mainWindow;
const ptySessions = new Map(); // agentPath -> { proc, sessionCwd, archiveTimer }

// node-pty (unlike child_process) does not do PATH lookup on Windows - it needs
// the fully resolved executable path. Deliberately does NOT use fs.existsSync/
// statSync/readdirSync to validate the path first: in this app's launch context
// (via the hidden VBS wrapper), those calls reproducibly report ENOENT for a
// file independently confirmed to exist on disk three separate ways - a real,
// unexplained quirk isolated to Node's fs module in this specific process, not
// an actual missing-file condition. node-pty's own spawn uses a different,
// lower-level Windows API path than fs does, so it's used directly here without
// a broken pre-check gate; if the path is genuinely wrong, spawn itself will
// fail with its own clear error instead.
// Root-caused live, 2026-08-23, the actual explanation behind every earlier
// round of "File not found"/"is not recognized" theorized in this file
// (updater races, Defender, ConPTY quirks - all real contributing factors
// for OTHER incidents, but not the fundamental one): `%APPDATA%\npm\
// claude.cmd` is not an independent file at all - `Get-Item` reveals it's a
// reparse point (symlink) into Claude Desktop's own MSIX/UWP app-package
// storage (`%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\npm\
// claude.cmd`), created by Claude Desktop's own installer as a convenience
// shortcut. Confirmed directly, live, on the owner's machine: at the exact same
// moment, `Test-Path` on the symlinked path returned `False` from a plain
// PowerShell window (and independently, from Agent Desktop's own process
// via the cmd-not-recognized.log diagnostics below), while `ls` from a
// bash session with Claude Desktop's own package trust context saw it
// fine, and `Test-Path` directly on the REAL target path (bypassing the
// symlink entirely) returned `True`. Windows' AppContainer-style access
// control for a packaged app's LocalCache folder is evidently NOT reliably
// resolvable through that reparse point from every process/security
// context - exactly the kind of intermittent, context-dependent failure
// that made this so hard to pin down across three earlier rounds of fixes.
// Fixed at the actual source: resolve the real target directly, skipping
// the symlink entirely, rather than continuing to retry through it.
// Agent Desktop keeps its OWN copy of the Claude Code CLI under userData,
// installed/updated with `npm install -g --prefix <dir>` into a plain
// directory it fully controls. Why (found live 2026-09-07): on a machine
// where `claude` is Claude Desktop's *bundled* copy (%APPDATA%\npm\claude.cmd
// is a symlink into the MSIX package store), `npm install -g` into the
// default prefix cannot move that version - the write lands in a virtualized
// package overlay the real binary never reads (npm reports success, the
// version never changes). Installing into a normal private dir works and
// gets the true `@latest`. Claude Desktop's bundled copy is left untouched
// and stays the fallback until/unless the private one exists.
function privateCliDir() {
  return path.join(app.getPath("userData"), "cli");
}
function privateCliCmd() {
  return path.join(privateCliDir(), "claude.cmd");
}
function privateCliPackageJson() {
  return path.join(privateCliDir(), "node_modules", "@anthropic-ai", "claude-code", "package.json");
}
// Written only after a fresh install has verified (`claude --version` ran
// clean), so a half-finished / interrupted install is never selected.
function privateCliMarker() {
  return path.join(privateCliDir(), "agent-desktop-cli.json");
}
function privateCliReady() {
  // Deliberately reads actual bytes rather than fs.existsSync: existsSync
  // has proven unreliable in this app's launch context for some paths (see
  // resolveClaudeExecutable's history) - and a freshly npm-installed `cli`
  // dir being scanned by Defender right at boot is exactly the kind of
  // transient that would make existsSync lie. A successful JSON.parse of
  // both the marker and the package's own package.json is the honest
  // "it's really there and complete" check. BOM-tolerant: a marker written
  // by PowerShell Set-Content -Encoding utf8 carries a UTF-8 BOM that plain
  // JSON.parse chokes on.
  try {
    const readJson = (p) => JSON.parse(fs.readFileSync(p, "utf-8").replace(/^ï»¿/, ""));
    const marker = readJson(privateCliMarker());
    const pkg = readJson(privateCliPackageJson());
    if (!(marker && marker.version && pkg && pkg.version)) return false;
    // v1.204.2 (QA FAIL 1): an interrupted install can leave a package.json but no launcher; ready means the launcher is really there
    return fs.statSync(privateCliCmd()).size > 0;
  } catch (e) {
    return false;
  }
}
// v1.204.2: present from before npm starts until the new CLI is verified; if it is still there at the next start the install was interrupted.
function privateCliInstallingFlag() {
  return path.join(privateCliDir(), "agent-desktop-cli.installing");
}

// v1.121.0: where to find the programs Agent Desktop starts (Claude Code, Node, npm, git) lives in src/launchEnv.js: the person's own
// setting (claudeExe / nodeExe / gitExe in Setup or app-config.json) first, then exactly what this file always tried, then the other
// usual install places. Nothing is a fixed drive letter any more.
let launchEnvInst = null;
function launchEnvx() {
  if (!launchEnvInst) launchEnvInst = require("./launchEnv").createLaunchEnv({ cfg: require("./appConfig") });
  return launchEnvInst;
}

// The Claude Desktop package folder (the MSIX store): the old code's first public stop. Returns the claude.cmd inside it, or null.
function claudeDesktopPackageCmd() {
  const localAppData = process.env.LOCALAPPDATA || (process.env.USERPROFILE && path.join(process.env.USERPROFILE, "AppData", "Local"));
  if (localAppData) {
    try {
      const packagesDir = path.join(localAppData, "Packages");
      const claudePkg = fs.readdirSync(packagesDir).find((name) => name.startsWith("Claude_"));
      if (claudePkg) {
        const direct = path.join(packagesDir, claudePkg, "LocalCache", "Roaming", "npm", "claude.cmd");
        if (fs.existsSync(direct)) return direct;
      }
    } catch (e) {
      /* Claude Desktop's package folder isn't where expected - fall back below */
    }
  }
  return null;
}

// Order: Agent Desktop's own managed copy (see the block comment above) > the person's claudeExe setting > the Claude Desktop package
// folder > `where claude.cmd` > the npm folder > other places (native installer, PATH claude.exe). Not found anywhere = a typed
// CLAUDE_NOT_INSTALLED error whose message says in plain words what to do (the health banner and the start-agent error both show it).
function resolveClaudeExecutable() {
  if (privateCliReady()) return privateCliCmd();
  const r = launchEnvx().claude({ legacy: claudeDesktopPackageCmd });
  if (r.ok) return r.path;
  throw require("./launchEnv").claudeNotInstalledError();
}

// npm itself lives alongside node.exe (wherever Node.js was installed), not
// in the same folder as globally-installed packages like claude.cmd above -
// same PATH-lookup-then-hardcoded-fallback pattern, since `where` can fail
// silently in this app's own launch context the same way it does for
// claude.cmd. `C:\Program Files\nodejs\npm.cmd` is the standard default
// location for a Windows Node.js install (confirmed on this machine).
function resolveNpmExecutable() {
  const found = launchEnvx().npm();
  if (found) return found;
  throw new Error("npm was not found. Install Node.js from nodejs.org (it includes npm), or set the Node.js location in Setup > Claude Code.");
}

// npm-global claude.cmd calls out to plain `node` for various things, but
// this app's own launch context has repeatedly proven that bare-command PATH
// lookups (`where`, a bare `node`/`cmd` invocation via child_process) are not
// reliable here - same reasoning as resolveClaudeExecutable() above, same
// resolve-then-hardcoded-fallback pattern.
function resolveNodeExecutable() {
  return launchEnvx().node(); // a path, or null when Node.js cannot be found (the callers then skip what needs it)
}

// --------------------------------------------------- Rate-limit statusLine --
//
// Installs src/statusline.cjs as the owner's global Claude Code statusLine, once,
// on first launch after this feature shipped - see that file's own comment
// for the full design (it both renders a real status line for any
// interactive `claude` session and feeds Agent Desktop's own rate-limit
// badges real, Anthropic-reported figures instead of the message-count
// heuristic archive.js otherwise has to fall back to). Deliberately
// idempotent and non-destructive: if the owner (or a plugin) already has ANY
// statusLine configured, this leaves it completely alone rather than
// clobbering something he may have set up himself - the usage badges simply
// keep using the heuristic in that case, same as before this feature existed.
// the owner caught a real bug 2026-08-23: the 7-day badge read 69% while
// Claude's own native app was already showing "Approaching weekly usage
// limit" - not a wrong figure, a STALE one. Without this, the cache only
// updates when an interactive session's own turn completes, which can
// leave it many minutes behind at exactly the moment it matters most (near
// the top of a window). refreshInterval is a real statusLine feature
// (confirmed against the official docs before using it) that re-runs the
// script on a fixed timer in addition to the normal event-driven updates.
const RATE_LIMIT_REFRESH_INTERVAL_SECONDS = 60;

// v1.121.0: the file edits live in src/claudeSettings.js (atomic write, one-time backup, grandfather rule) so they can be tested on a temp HOME.
let claudeSettingsInst = null;
function claudeSettingsx() {
  if (!claudeSettingsInst) {
    claudeSettingsInst = require("./claudeSettings").createClaudeSettings({
      home: app.getPath("home"), scriptPath: path.join(__dirname, "statusline.cjs"), findNode: () => resolveNodeExecutable(),
    });
  }
  return claudeSettingsInst;
}
function ensureRateLimitStatusLine() { return claudeSettingsx().ensureStatusLine(); }

// Added 2026-08-23, asked for directly: the owner wants every agent this app
// dispatches to be reachable from his phone (or any other device) without
// a manual per-agent step. A background agent, on its own, never registers
// with Anthropic's servers - it's a purely local process, invisible to
// claude.ai/code, the Claude mobile app, or this Desktop app's own Code
// tab, until something explicitly runs `/remote-control` inside it (real,
// live-confirmed: the owner's own screenshot of Claude Desktop's Code tab showed
// only the Security project, nothing for Testing agent or Acmeco, despite
// both running the whole time). `remoteControlAtStartup: true` in the
// user-level settings.json is the documented, official way to make every
// future interactive Claude Code session auto-connect at launch
// (https://code.claude.com/docs/en/remote-control#enable-remote-control-for-all-sessions)
// - confirmed it has to be user-level specifically, not project/local
// settings, which the docs say Claude Code only ever honors a `false` from,
// never a `true`. Same idempotent, non-destructive pattern as
// ensureRateLimitStatusLine() above: only ever sets this if the owner hasn't
// already made an explicit choice either way, never overwrites a real
// false he set on purpose.
//
// Scope worth being clear about: this is a genuinely global, user-level
// setting - it affects every future interactive `claude` session on this
// machine, including ones the owner starts in a plain terminal himself, not
// just Agent Desktop's own dispatched agents. That's exactly what he asked
// for ("every agent... reachable from anywhere"), not a side effect to
// hide. Confirmed with him directly before making this change (auto mode's
// own classifier flagged the first attempt as worth a real human okay on,
// not just proceeding silently).
//
// Only covers sessions started AFTER this setting exists - an already-
// running background agent (like Testing agent/Acmeco were at the moment
// this was added) needs one manual `/remote-control` to register for the
// first time, or a restart, since the setting is only read at a session's
// own startup.
function ensureRemoteControlEnabled() { return claudeSettingsx().ensureRemoteControl(); }

// ---------------------------------------------------- Claude Code updates --
//
// Agent Desktop depends on a completely separate Claude Code CLI install
// from the one the Claude Desktop app itself bundles/updates (confirmed
// directly, live: two independent `claude.exe` installs on this machine,
// different versions, different update mechanisms). resolveClaudeExecutable()
// above always resolves to the npm-global one - this section checks whether
// *that specific* install is behind the latest published version, and can
// update it, since nothing else on this machine does that automatically.

// The installed version is read directly from the package's own
// package.json rather than via `claude --version` - no process spawn
// needed at all for a simple version string, and avoids relying on
// child_process/pty exec just to answer this one question.
function getInstalledClaudeCodeVersion() {
  try {
    const claudeCmdPath = resolveClaudeExecutable();
    const pkgPath = path.join(path.dirname(claudeCmdPath), "node_modules", "@anthropic-ai", "claude-code", "package.json");
    const pkg = readJsonFile(pkgPath);
    return pkg.version || null;
  } catch (e) {
    return null;
  }
}

// Queries the npm registry directly over HTTPS rather than shelling out to
// `npm view` - a plain network request needs neither child_process (proven
// unreliable in this app's launch context) nor node-pty, and is simpler for
// a read-only version check than spawning a CLI process either way.
function getLatestClaudeCodeVersion() {
  return new Promise((resolve) => {
    const req = https.get(
      "https://registry.npmjs.org/@anthropic-ai/claude-code/latest",
      { headers: { "User-Agent": "agent-desktop" }, timeout: 8000 },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body).version || null);
          } catch (e) {
            resolve(null);
          }
        });
      }
    );
    req.on("error", () => resolve(null));
    req.on("timeout", () => {
      req.destroy();
      resolve(null);
    });
  });
}

// Plain numeric x.y.z comparison - both versions here always come from real
// npm-published semver (package.json / the registry's own "latest" tag), so
// this doesn't need to handle prerelease tags or other semver edge cases.
function isVersionNewer(latest, current) {
  if (!latest || !current) return false;
  const a = latest.split(".").map(Number);
  const b = current.split(".").map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] || 0) - (b[i] || 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

// Requested directly, after a driver-launched test instance and the
// user's own live instance showed different Claude Code update-available
// banners at the same time - confusing without a visible way to tell
// whether that's two different Agent Desktop builds or just two update
// checks that happened to run minutes apart (it was the latter). Electron's
// own app.getVersion() reads directly from package.json, so this always
// reflects whatever's actually installed/running, not a hardcoded string
// that could drift from the real version.
ipcMain.handle("get-app-version", () => app.getVersion());

// Small persistent "already shown / dismissed" flags for one-time UI notes. Kept in a plain JSON file
// in userData (survives app updates, and unlike the renderer's localStorage it cannot be silently
// lost - the groups note kept coming back after being dismissed, 2026-09-19/20).
const UI_FLAGS_PATH = path.join(app.getPath("userData"), "ui-flags.json");
// v1.128.2: reads are reused for 2 s (called from many places; measured ~11 s of main-thread blocking per 45 s); every write drops the copy.
let uiFlagsCache = { at: 0, v: null };
function readUiFlags() {
  const now = Date.now();
  if (uiFlagsCache.v && now - uiFlagsCache.at < 2000) return { ...uiFlagsCache.v };
  let v = {};
  try {
    const r = readJsonFile(UI_FLAGS_PATH);
    v = r && typeof r === "object" ? r : {};
  } catch (e) {}
  uiFlagsCache = { at: now, v };
  return { ...v };
}
ipcMain.handle("ui-flags-get", () => readUiFlags());
ipcMain.handle("ui-flag-set", (event, { key, value }) => {
  try {
    if (typeof key !== "string" || !key) return false;
    const flags = readUiFlags();
    flags[key] = value;
    fs.writeFileSync(UI_FLAGS_PATH, JSON.stringify(flags, null, 2)); uiFlagsCache = { at: 0, v: null };
    return true;
  } catch (e) {
    return false;
  }
});

// v1.121.0: configuration layer + Setup panel (src/appConfig.js, src/features.js, src/setupMain.js). Reads userDatapp-config.json once;
// nothing here changes how any existing feature finds its files (every feature is wired:false until converted).
try {
  const appConfig = require("./appConfig");
  appConfig.init({ userDataDir: app.getPath("userData"), documentsDir: (() => { try { return app.getPath("documents"); } catch (e) { return null; } })() });
  // Claude Code is "ready" when the real search (own copy, the person's setting, the Claude Desktop package, PATH, npm, the native installer) finds it
  // a few seconds after start, warm the program-lookup memory in the background (async) so the first agent start / Setup read does not wait on a process
  app.whenReady().then(() => { setTimeout(() => { try { launchEnvx().prime().catch(() => {}); } catch (e) { /* lookups just happen on demand */ } }, 1500); });
  // (until the background lookups of the first seconds are done, it does not start a process just to answer: the setting or PATH answer is used)
  appConfig.setProbe("claudeCode", () => { try { if (privateCliReady()) return true; const le = launchEnvx(); if (!le.primed()) return !!(le.explicit("claudeExe") || appConfig.get("claudeExe")); return !!le.claude({ legacy: claudeDesktopPackageCmd }).ok; } catch (e) { return false; } });
  require("./setupMain").register({ ipcMain, dialog, cfg: appConfig, features: require("./features"), getMainWindow: () => mainWindow, isTestMode: () => testMode.TEST_MODE, env: process.env });
} catch (e) { console.error("[setup] configuration layer failed to start:", e && e.message); }

// v1.165.0: known problems (src/knownProblems.js + src/knownProblemsMain.js). Where the app already sees a failure it calls
// reportKnownProblem(signal); a match shows one plain sentence + one fix button in the main window. Opens only fixed addresses; sends nothing.
let reportKnownProblem = () => null;
try {
  reportKnownProblem = require("./knownProblemsMain").register({ ipcMain, shell, getMainWindow: () => mainWindow, isTestMode: () => testMode.TEST_MODE, userDataDir: app.getPath("userData") }).report;
} catch (e) { console.error("[known-problems] failed to start:", e && e.message); }

// v1.123.0: "Report a problem" (src/bugReport.js + src/bugReportMain.js). Writes a scrubbed report folder + zip where the person chooses; sends nothing.
try {
  const appConfigBr = require("./appConfig"), featuresBr = require("./features");
  const withTimeout = (p, ms) => Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(""), ms))]);
  require("./bugReportMain").register({
    ipcMain, dialog, shell, getMainWindow: () => mainWindow, userDataDir: app.getPath("userData"), appVersion: app.getVersion(),
    reportProblem: (sig) => reportKnownProblem(sig),
    intakeUrl: () => { try { return appConfigBr.get("reportIntakeUrl"); } catch (e) { return null; } },   // v1.169.0 optional Send to LensVid
    httpPost: (url, init) => globalThis.fetch(url, init),   // v1.169.0: used only by bug-report-send, after the consent screen
    desktopDir: () => { try { return app.getPath("desktop"); } catch (e) { return app.getPath("home"); } },
    listAgents: () => listAgents({ noAvatar: true }),
    terminalTail: (agentPath) => String(dialogTails.get(agentPath) || ""),
    featureStates: () => featuresBr.list().map((f) => { const st = appConfigBr.feature(f.id) || {}; return { id: f.id, title: f.title, state: st.state, reason: st.reason }; }),
    appLog: () => require("./appLogRing").get(),
    names: () => ["ownerName", "partnerName"].map((k) => { try { return appConfigBr.get(k); } catch (e) { return null; } }).filter(Boolean),
    gitCommit: () => withTimeout(new Promise((resolve) => { execFile("git", ["-C", path.join(__dirname, ".."), "rev-parse", "--short", "HEAD"], { timeout: 4000, windowsHide: true }, (err, out) => resolve(err ? "" : String(out).trim())); }), 5000),
    claudeVersion: () => withTimeout(runClaudeCommand(resolveClaudeExecutable(), ["--version"], { env: process.env }, 1, 0).then((o) => String((o && o.output != null ? o.output : o) || "").trim().slice(0, 100)).catch(() => ""), 6000),
  });
} catch (e) { console.error("[bug-report] failed to start:", e && e.message); }

// v1.121.0: the agents folder (src/agentsRoot.js: environment > Setup's agentsRoot > the old "folder this program sits in" rule). Read once
// here, after the configuration layer exists; the agent list, groups and create/delete read it afresh on every call, so a folder chosen in
// Setup shows its agents at once, while the few modules below that were handed this value at start-up pick it up on the next start.
// No folder chosen yet = a path that does not exist inside the app's own data folder (nothing is read or written elsewhere).
const AGENTS_ROOT = require("./agentsRoot").getRoot() || path.join(app.getPath("userData"), "agents-folder-not-set");
// v1.132.0: sync guard second half - the stall log lives in userData, agent files under the agents folder are read through the pool/cache, and the
// slowest blocking call of the last 10 s is logged next to the governor lines (only when it took >= 500 ms).
if (!demo.ON) {
  try {
    const claudeHome = path.join(require("os").homedir(), ".claude");
    syncGuard.start({ logPath: path.join(app.getPath("userData"), "sync-stalls.log"), cacheRoots: [AGENTS_ROOT],
      volatileRoots: [path.join(claudeHome, "sessions"), path.join(claudeHome, "daemon", "pty-pids"), path.join(claudeHome, "session_owner"), path.join(claudeHome, ".credentials.json")] });
    syncGuard.warmRoot(AGENTS_ROOT);
    setInterval(() => { try { const sl = syncGuard.takeSlowest(); if (sl.ms >= 500) logStuckWatchdog(`syncGuard: slowest blocking call in the last 10 s: ${sl.ms} ms - ${sl.label}`); } catch (e) { /* diagnostics only */ } }, 10000).unref();
  } catch (e) { /* the guard is an aid; AD runs without it */ }
}

// Stall watch, second half: the worker that writes <userData>\stall-watch.jsonl (the sandbox has its own userData, so it logs there too).
try {
  stallWatch.start({
    logPath: path.join(app.getPath("userData"), "stall-watch.jsonl"), syncSlot: syncGuard.slot(), version: app.getVersion(),
    context: () => ({ ptys: ptySessions.size, rssMB: Math.round(process.memoryUsage.rss() / 1048576), heapMB: Math.round(process.memoryUsage().heapUsed / 1048576) }),
  });
  ipcMain.on("stallwatch-renderer", (event, p) => { const ms = Number(p && p.ms); if (ms >= 500 && ms < 3600000) stallWatch.note("renderer", { ms }); });
} catch (e) { /* diagnostics only; AD runs without it */ }
// v1.214.0: which function ran during a freeze, <userData>\stall-profile.jsonl (AD_STALLPROFILE=0 turns it off).
try { require("./stallProfile").start({ logPath: path.join(app.getPath("userData"), "stall-profile.jsonl"), version: app.getVersion() }); } catch (e) { /* diagnostics only */ }

// v1.121.0: the two edits of ~/.claude/settings.json (usage status line, remote control at startup) used to run on every start without
// asking. Now they run only when the person turned on "Claude Code integration" in Setup (appConfig consent record, written by the UI only;
// the owner's migration config carries it so nothing changes there). Turning it on in Setup applies it at once.
function claudeIntegrationAllowed() {
  try { return require("./appConfig").isConsented("claudeIntegration"); } catch (e) { return false; }
}
function applyClaudeIntegration() {
  if (!testGuard.flowsEnabled()) return;
  // one-time rule: an install that already has our status line or remote control set keeps it (consent source "existing-install"); needs no click
  try {
    const gf = claudeSettingsx().grandfather(require("./appConfig"));
    if (gf.granted) { try { logStuckWatchdog("claude integration: consent recorded from the existing install"); } catch (e) { /* log is best effort */ } }
  } catch (e) { /* fails closed: no consent */ }
  if (!claudeIntegrationAllowed()) { try { logStuckWatchdog("claude integration: not turned on in Setup, the Claude Code settings file is left alone"); } catch (e) { /* log is best effort */ } return; }
  try { logStuckWatchdog("claude integration: turned on in Setup, checking the Claude Code settings file"); } catch (e) { /* log is best effort */ }
  ensureRateLimitStatusLine();
  ensureRemoteControlEnabled();
}
try {
  require("./appConfig").onChange((ev) => {
    if (ev && ev.feature === "claudeIntegration" && ev.consent === true) applyClaudeIntegration();
    if (ev && Array.isArray(ev.keys) && ev.keys.indexOf("agentsRoot") >= 0) {
      try { logStuckWatchdog("agentsRoot changed in Setup: the agent list uses it now; a restart applies it to the remaining start-up parts"); } catch (e2) { /* log is best effort */ }
    }
  });
} catch (e) { console.error("[setup] onChange hook failed:", e && e.message); }

// v1.127.0 load governor (src/loadGovernor.js): starts one at a time when the PC is calm, a cap on agents working at once (lower while Premiere
// is in front), automatic slow-down of nudges and starts when the system lags. Settings come from app-config (Setup); fail-open on any problem.
const loadGovernor = (() => {
  if (testMode.TEST_MODE || demo.ON) return null; // a sandbox / demo never measures or throttles the real machine
  try {
    const LG = require("./loadGovernor");
    const cfgm = require("./appConfig");
    const gk = (k) => { try { return cfgm.get(k); } catch (e) { return null; } };
    const fgProbe = require("./foregroundProbe").createPersistentProbe(); // one resident helper, compiled once (not a PowerShell + csc.exe per probe)
    const workingNames = () => {
      const out = [];
      for (const a of listAgents({ noAvatar: true })) {
        if (a.paused || approvalBlockedSince.has(a.path)) continue;
        try { const act = getSessionActivity(sessionCwdPath(a.path)); if (act && act.working) out.push(path.basename(a.path)); } catch (e) { /* one agent's hiccup */ }
      }
      return out;
    };
    // turn gate (src/turnGate.js): off unless switched on in the settings
    const gateFile = (n) => path.join(app.getPath("userData"), n);
    const turnGate = require("./turnGate").create({
      getSettings: () => ({ hard: gk("governorGateHard"), alwaysAllow: gk("governorAlwaysAllow"), maxRotating: gk("governorMaxRotating") }),
      workingNames,
      // the queue is encrypted with the app's own key, so a hand-written file is not accepted; no encryption = nothing saved
      load: () => { try { return JSON.parse(require("electron").safeStorage.decryptString(fs.readFileSync(gateFile("gate-queue.bin")))); } catch (e) { if (e.code === "ENOENT") return []; throw e; } },
      save: (items) => { const ss = require("electron").safeStorage; if (ss.isEncryptionAvailable()) fs.writeFileSync(gateFile("gate-queue.bin"), ss.encryptString(JSON.stringify(items))); },
      log: (m) => fs.appendFile(gateFile("gate.log"), new Date().toISOString() + " " + m + "\n", () => {}),
    });
    app.on("before-quit", () => turnGate.stop());
    return LG.create({
      turnGate,
      log: (m) => logStuckWatchdog(m),
      getSettings: () => {
        let on = true;
        try { on = cfgm.feature("loadGovernor").state !== "off"; } catch (e) { on = true; }
        return { enabled: on, maxWorking: gk("governorMaxWorking"), maxWorkingHeavy: gk("governorMaxWorkingHeavy"), heavyApps: gk("governorHeavyApps"), calmCpuPct: gk("governorCalmCpuPct"), slowLagMs: gk("governorSlowLagMs") };
      },
      measure: LG.createSystemMeasure(),
      countWorking: () => {
        let n = 0;
        for (const a of listAgents({ noAvatar: true })) {
          if (a.paused) continue;
          if (approvalBlockedSince.has(a.path)) continue; // sitting at a permission prompt / waiting for a human: not consuming the machine, must not fill the cap
          try { const act = getSessionActivity(sessionCwdPath(a.path)); if (act && act.working) n++; } catch (e) { /* one agent's hiccup */ }
        }
        return n;
      },
      probeForeground: (names) => fgProbe.probe(names),
      close: () => fgProbe.close(),
      onChange: () => { try { cpuGuard.push(); } catch (e) { /* not wired yet */ } },
    });
  } catch (e) {
    try { logStuckWatchdog(`governor: failed to load (${e.message}) - running without it`); } catch (e2) { /* ok */ }
    return null;
  }
})();
app.on("before-quit", () => { try { if (loadGovernor) loadGovernor.stop(); } catch (e) { /* quitting */ } });
app.on("will-quit", () => { try { if (keepGoing) keepGoing.stop(); } catch (e) { /* quitting */ } });
// the renderer's auto-handoff asks before it starts a flow (a flow makes an agent work); fail-open on any problem
ipcMain.handle("governor-admit", (event, { kind, agentPath } = {}) => {
  try {
    if (!loadGovernor || kind !== "handoff") return { ok: true, reason: "" };
    return loadGovernor.admit("handoff", { label: path.basename(String(agentPath || "")) || "handoff" });
  } catch (e) { return { ok: true, reason: "" }; }
});
ipcMain.handle("governor-release", () => { try { if (loadGovernor) loadGovernor.unreserve(); } catch (e) { /* cosmetic */ } return true; });
ipcMain.handle("governor-state", () => { try { return loadGovernor ? loadGovernor.snapshot() : { enabled: false, state: "off" }; } catch (e) { return { enabled: false, state: "off" }; } });

// v1.66.0: start limiter + CPU guard install/consent + banner state (src/cpuGuardGlue.js).
const cpuGuard = require("./cpuGuardGlue").init({
  governor: loadGovernor,
  app,
  ipcMain,
  dialog,
  testMode,
  getMainWindow: () => mainWindow,
  readUiFlags,
  setUiFlag: (key, value) => {
    try {
      const f = readUiFlags();
      f[key] = value;
      fs.writeFileSync(UI_FLAGS_PATH, JSON.stringify(f, null, 2)); uiFlagsCache = { at: 0, v: null };
    } catch (e) {}
  },
  log: (m) => logStuckWatchdog(m),
});

ipcMain.handle("check-claude-code-update", async () => {
  const current = getInstalledClaudeCodeVersion();
  const latest = await getLatestClaudeCodeVersion();
  return { current, latest, updateAvailable: isVersionNewer(latest, current) };
});

// Diagnosed live, 2026-08-23: clicking "Update" can report success while
// actually leaving the CLI broken. npm's own install process extracts the
// new version into a randomly-named staging folder, then renames it into
// place and deletes the old one - if any of the many claude.exe processes
// this app deliberately keeps alive as background agents happens to have
// a file handle open in that old folder at that exact moment, the delete
// step throws EPERM. npm treats this as a non-fatal warning ("npm warn
// cleanup...") and still exits 0 - but the rename into place can fail
// along with it, leaving the real package.json missing entirely at the
// resolved path while the old shim files got overwritten. The result:
// every future agent dispatch fails with a confusing "not recognized" -
// confirmed to have actually happened on the owner's own machine, requiring a
// manual repair (copying a known-good install over the broken one) to fix.
async function updateClaudeCodeOnce(npmPath, shell) {
  await runClaudeCommand(npmPath, ["install", "-g", "@anthropic-ai/claude-code@latest"], { env: process.env });
  // Verify rather than trust npm's exit code - a real `claude --version`
  // run is the only thing that actually proves the install is usable.
  try {
    const output = await runClaudeCommand(shell, ["--version"], { env: process.env }, 3, 500);
    return /\(Claude Code\)/.test(output) || /^\d+\.\d+\.\d+/.test(output.trim());
  } catch (e) {
    return false;
  }
}

ipcMain.handle("update-claude-code", async () => {
  const npmPath = process.platform === "win32" ? resolveNpmExecutable() : "npm";
  const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
  // Routed through the same pty-based runner as the native-agent backend
  // calls below rather than child_process directly, for the same reason:
  // execFileSync/spawnSync are confirmed unreliable in this app's launch
  // context on Windows.
  let verified = await updateClaudeCodeOnce(npmPath, shell);
  // One retry - the same transient-file-lock hedge already used elsewhere
  // in this file (spawnPtyWithRetry, runClaudeCommand). A second attempt
  // gives whichever background agent process held the lock a chance to
  // have released it by the time this runs again.
  if (!verified) {
    verified = await updateClaudeCodeOnce(npmPath, shell);
  }
  const current = getInstalledClaudeCodeVersion();
  if (!verified || !current) {
    throw new Error(
      "The update ran, but the install couldn't be verified as working afterward - this can happen if a running " +
      "Claude Code process locked a file mid-update. The CLI may now be broken. Try closing every open agent, " +
      "fully closing and reopening Agent Desktop, then retrying the update."
    );
  }
  return { current };
});

// Install / update Agent Desktop's OWN private copy of the Claude Code CLI
// (see the privateCli* block near resolveClaudeExecutable for why a private
// copy is the only thing this app can reliably keep current on a
// bundled-CLI machine).
//
// History that led here (2026-09-07): a first attempt updated the shared
// npm-global in place, risking an EPERM folder-swap race against live
// agents. A second attempt quit the whole app and ran a detached updater
// that (a) force-killed every `claude.exe` on the machine by name -
// including the user's own interactive session - and (b) still couldn't
// move the bundled copy's version. Both abandoned. This approach avoids
// all of it: install into a fresh private dir, and only ever stop THIS
// app's own background agents (by the cwds it dispatched), never anything
// matched by process name, and never the app itself.
// v1.204.0: steps 1-4 of the managed CLI update, shared by the manual button (update-claude-cli) and the one-click
// app update (app-update-apply). Stops this app's own agents + ptys, installs @latest into the private prefix, verifies
// it, writes the marker. Returns the installed version; throws on any failure. Does NOT relaunch.
async function installPrivateCli({ progress } = {}) {
  if (process.platform !== "win32") {
    throw new Error("Managed CLI update is implemented for Windows only.");
  }
  const dir = privateCliDir();
  fs.mkdirSync(dir, { recursive: true });

  // 1. Stop only OUR background agents + live attach ptys, so nothing from
  //    the private dir holds a file handle during npm's swap. They
  //    re-dispatch (on the new CLI) the next time the renderer reattaches.
  const cliProg = (stage) => {
    try { if (typeof progress === "function") progress(stage); } catch (e) {}
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("cli-update-progress", { stage }); } catch (e) {}
  };
  try {
    const all = listAgents();
    let n = 0;
    for (const agent of all) {
      cliProg(`stopping agents (${++n} of ${all.length})`);
      await stopBackgroundAgentForCwd(sessionCwdFor(agent.path));
    }
  } catch (e) {
    /* best-effort */
  }
  for (const [agentPath, session] of ptySessions) {
    // QA 2026-12-21 #2: flush the chat archive BEFORE the pty is killed and the map cleared (app-update-apply's own flush loop sees an empty map)
    try { syncArchive(agentPath, session.sessionCwd); } catch (e) {}
    try {
      if (session.archiveTimer) clearInterval(session.archiveTimer);
      if (session.proc) session.proc.kill();
    } catch (e) {}
  }
  ptySessions.clear();

  // v1.204.2 (QA FAIL 1): npm swaps files in place, so an interruption leaves a broken CLI that privateCliReady() used to call ready.
  // Take the marker away BEFORE npm runs (agents fall back to the other Claude Code meanwhile) and leave a flag the next start repairs from.
  let oldMarker = null;
  try { oldMarker = fs.readFileSync(privateCliMarker(), "utf-8"); } catch (e) {}
  try { fs.writeFileSync(privateCliInstallingFlag(), new Date().toISOString(), "utf-8"); } catch (e) {}
  try { fs.rmSync(privateCliMarker(), { force: true }); } catch (e) {}
  try {
  // 2. Install @latest into the private prefix (works where a default-prefix
  //    -g install silently no-ops against the bundled copy).
  cliProg("downloading and installing the new version");
  const npmPath = resolveNpmExecutable();
  const env = { ...process.env, DISABLE_AUTOUPDATER: "1" };
  await runClaudeCommand(
    npmPath,
    ["install", "-g", "--prefix", dir, "@anthropic-ai/claude-code@latest", "--no-audit", "--no-fund"],
    { env, cwd: dir, timeoutMs: 6 * 60 * 1000 }, // QA 2026-12-21 #1b: a hung npm must not block the app update forever
    3,
    800
  );

  // 3. Verify against the freshly-installed binary itself.
  cliProg("checking the new version works");
  let version = null;
  try {
    const out = await runClaudeCommand(privateCliCmd(), ["--version"], { env, timeoutMs: 60 * 1000 }, 3, 500);
    const m = String(out).trim().match(/(\d+\.\d+\.\d+)/);
    if (m) version = m[1];
  } catch (e) {
    /* falls through to the throw below */
  }
  if (!version || !fs.existsSync(privateCliPackageJson())) {
    throw new Error(
      "The CLI install ran but couldn't be verified. Agent Desktop is still using its previous Claude Code - " +
        "try again, or run 'npm install -g @anthropic-ai/claude-code@latest' in a terminal."
    );
  }

  // 4. Only now mark it ready, so resolveClaudeExecutable() switches over.
  fs.writeFileSync(
    privateCliMarker(),
    JSON.stringify({ version, installedAt: new Date().toISOString() }, null, 2),
    "utf-8"
  );
  try { fs.rmSync(privateCliInstallingFlag(), { force: true }); } catch (e) {}
  return version;
  } catch (err) {
    // a failed install that left the old CLI working (e.g. offline, npm exit 1) gets its marker back and no repair flag
    try {
      if (oldMarker && fs.statSync(privateCliCmd()).size > 0) {
        const out = await runClaudeCommand(privateCliCmd(), ["--version"], { env: { ...process.env, DISABLE_AUTOUPDATER: "1" }, timeoutMs: 30 * 1000 }, 1, 0);
        if (/\d+\.\d+\.\d+/.test(String(out))) {
          fs.writeFileSync(privateCliMarker(), oldMarker, "utf-8");
          fs.rmSync(privateCliInstallingFlag(), { force: true });
        }
      }
    } catch (e2) { /* leave the flag: the next start repairs */ }
    throw err;
  }
}

ipcMain.handle("update-claude-cli", async () => {
  if (process.platform !== "win32") {
    throw new Error("Managed CLI update is implemented for Windows only.");
  }
  // v1.83.4: this stops EVERY agent, swaps the CLI and restarts the app (2026-10-07 13:42 it killed 22 agents mid-flight,
  // then re-dispatched all of them at once while the machine was in use). Make it a deliberate choice, default = Cancel.
  if (!testMode.TEST_MODE) {
    let nAgents = 0;
    try { nAgents = listAgents().length; } catch (e) {}
    const { response } = await dialog.showMessageBox(mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined, {
      type: "warning",
      buttons: ["Cancel", "Stop all agents and update"],
      defaultId: 0,
      cancelId: 0,
      title: "Update Claude Code?",
      message: `This stops all ${nAgents} agents, installs the new Claude Code and restarts Agent Desktop (about 2-3 minutes; the app is busy meanwhile).`,
      detail: "Anything an agent is writing right now is cut off. Do this only when no agent is mid-task and you are not in the middle of other work.",
    });
    if (response !== 1) throw new Error("Update cancelled by the user.");
  }
  const version = await installPrivateCli();

  // 5. Restart the app so every agent comes back fresh on the new CLI and
  //    the version line updates. The update itself is already fully done
  //    and verified on disk at this point - the relaunch does no real work,
  //    so it can't half-fail the way the abandoned "quit then run an
  //    external updater" flow could.
  await dialog.showMessageBox(mainWindow, {
    type: "info",
    buttons: ["Restart now"],
    defaultId: 0,
    title: "Claude Code updated",
    message: "Updated to Claude Code " + version + ".",
    detail: "Agent Desktop will restart now so your agents reconnect on the new version.",
  });
  relaunchApp();
  return { version, restarting: true };
});

// Restart Agent Desktop. Two mechanisms fired together, which is safe
// because requestSingleInstanceLock() (see further down) means a second
// launch just focuses the first window rather than opening another:
//  - app.relaunch(): Electron's own detached wait-for-exit-then-start
//    helper. The normal path.
//  - a tiny detached .vbs that sleeps a few seconds then runs Launch.vbs
//    (the exact chain Start_Agents_Dashboard.bat uses). Backup, in case
//    app.relaunch() misbehaves for this non-packaged `electron .` setup.
// If somehow neither takes, the app just closes and the user reopens it -
// and the update is already applied, so nothing is lost.
function relaunchApp() {
  try {
    app.relaunch();
  } catch (e) {
    /* fall through to the vbs backup */
  }
  try {
    if (process.platform === "win32") {
      const launchVbs = path.join(__dirname, "..", "Launch.vbs");
      const relaunchVbs = path.join(app.getPath("userData"), "relaunch.vbs");
      fs.writeFileSync(
        relaunchVbs,
        'WScript.Sleep 4000\r\n' +
          'CreateObject("WScript.Shell").Run "wscript.exe //B ""' + launchVbs + '""", 0, False\r\n',
        "utf-8"
      );
      spawn("wscript.exe", ["//B", relaunchVbs], { detached: true, stdio: "ignore", windowsHide: true }).unref();
    }
  } catch (e) {
    /* best-effort backup only */
  }
  setTimeout(() => app.quit(), 500);
}

// ------------------------------------------------ Update & restart (v1.58.0) --
// See src/app-update.js for what counts as "newer" and what is refused. Here:
// the IPC, and the restart. Agents are `claude --bg` processes that survive
// the app quitting and are reattached on start, so a restart costs them
// nothing - the renderer's overlay still waits for them to be idle first, so
// no reply is mid-stream on screen when the window goes away.
appUpdate.init({
  app, runClaudeCommand, testMode, isVersionNewer,
  // v1.119.1: dep-doctor progress ("Installing components for e-mail..." / "Ready - restart") goes to the update banner area.
  onDepStatus: (st) => {
    try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("dep-doctor-status", st); } catch (e) {}
    try { if (st && st.state === "failed" && /npm \(Node\.js\) was not found/i.test(String(st.error || ""))) reportKnownProblem({ source: "npm", notFound: true }); } catch (e) {}   // v1.165.0
  },
});

ipcMain.handle("app-dep-status", () => appUpdate.depStatus());

// "Ready - restart to finish" after the start-up dependency check installed something.
let restartNowScheduled = false; // a double click must schedule ONE relaunch
ipcMain.handle("app-restart-now", async () => {
  if (testMode.TEST_MODE) return { ok: true, restarting: false, testMode: true };
  if (restartNowScheduled) return { ok: true, restarting: true, already: true };
  restartNowScheduled = true;
  for (const [agentPath, session] of ptySessions) {
    try { syncArchive(agentPath, session.sessionCwd); } catch (e) {}
  }
  logStuckWatchdog(`restart after installing components: v${app.getVersion()}`);
  setTimeout(relaunchApp, 300);
  return { ok: true, restarting: true };
});

ipcMain.handle("app-update-status", (event, opts) => appUpdate.getStatus(opts || {}));

ipcMain.handle("app-update-apply", async () => {
  const r = await appUpdate.apply();
  if (!r.ok) return r;
  if (r.testMode) return { ...r, restarting: false }; // never relaunch the live app from the sandbox
  // v1.204.0: one click, one restart - if a newer Claude Code exists, install it into the private CLI dir now, BEFORE the
  // single relaunch. A failure never blocks the app update (the app still restarts; the manual button stays available).
  let cli = { attempted: false };
  if (!testMode.TEST_MODE) {
    cli = await updateCliAlongsideApp({
      testMode: testMode.TEST_MODE, platform: process.platform,
      getInstalled: getInstalledClaudeCodeVersion, getLatest: getLatestClaudeCodeVersion, isVersionNewer,
      installCli: installPrivateCli, log: logStuckWatchdog,
    });
    if (cli.attempted && !cli.cliError) logStuckWatchdog(`update & restart: Claude Code updated to ${cli.version}`);
  }
  // app.quit() does not fire window-all-closed, so flush the chat archive here.
  for (const [agentPath, session] of ptySessions) {
    try {
      syncArchive(agentPath, session.sessionCwd);
    } catch (e) {}
  }
  logStuckWatchdog(`update & restart: v${app.getVersion()} -> v${r.version || "?"}`);
  setTimeout(relaunchApp, 300); // let this reply reach the renderer first
  return { ...r, restarting: true, cliUpdated: !!(cli.attempted && !cli.cliError), cliVersion: cli.version || null, cliError: cli.cliError || null };
});

ipcMain.handle("app-update-open-release", (event, url) => {
  if (typeof url === "string" && url.startsWith(`https://github.com/${appUpdate.RELEASES_REPO}/`)) shell.openExternal(url);
});

// -------------------------------------------- known-interfering software --
//
// Diagnosed live, 2026-08-21/22, after a full day of chasing an
// intermittent "File not found" / "is not recognized as an internal or
// external command" error that only ever happened through this app's real
// launch path, never through any isolated reproduction: Process Monitor
// (kernel-level, cannot be fooled the way userspace checks can) caught
// Intel's "Energy Server Service" (esrv_svc.exe, part of Intel's SUR/
// System Usage Report telemetry bundle, services ESRV_SVC_QUEENCREEK and
// USER_ESRV_SVC_QUEENCREEK) making its own malformed CreateFile calls
// using the *exact* command line this app was trying to launch, at the
// *exact* moment each failure happened - it appears to hook process
// creation for its own telemetry purposes, and a bug in how it parses a
// multi-argument command line interferes with the real launch. This isn't
// specific to one machine's install - it's Intel driver-bundled software
// that could plausibly be present on any Windows machine this app runs
// on, so the check (and warning) belongs here, not just as a one-off fix
// on the machine it was found on.
const KNOWN_INTERFERING_SERVICES = [
  {
    serviceNames: ["ESRV_SVC_QUEENCREEK", "USER_ESRV_SVC_QUEENCREEK"],
    label: "Intel Energy Server Service (esrv_svc.exe)",
    explanation:
      "Part of Intel's SUR/telemetry bundle. Confirmed live (via Process Monitor) to intermittently interfere with launching the claude CLI, causing intermittent \"File not found\" / \"not recognized\" errors with no other visible cause. Not required for graphics, chipset, or any normal driver function - safe to disable.",
  },
];

async function checkInterferingServices() {
  if (process.platform !== "win32") return [];
  const found = [];
  for (const entry of KNOWN_INTERFERING_SERVICES) {
    for (const serviceName of entry.serviceNames) {
      try {
        const shell = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
        const output = await runClaudeCommand(
          shell,
          ["/d", "/c", "powershell", "-NoProfile", "-Command", `(Get-Service -Name ${serviceName} -ErrorAction SilentlyContinue).Status`],
          { env: process.env }
        );
        if (/Running/i.test(output)) {
          found.push({ ...entry, matchedServiceName: serviceName });
          break; // one hit for this entry is enough - don't list it twice for both service names
        }
      } catch (e) {
        /* best-effort - a failed check here shouldn't block the app from opening */
      }
    }
  }
  return found;
}

ipcMain.handle("check-interfering-services", () => checkInterferingServices());

// Stops and disables the service going forward - the app itself never
// silently gains admin rights to do this; Start-Process -Verb RunAs makes
// Windows show the user its own real UAC consent prompt for this one
// specific action, same as any other app requesting elevation.
ipcMain.handle("disable-interfering-service", async (event, { serviceName }) => {
  if (process.platform !== "win32") return { ok: false, error: "Not on Windows" };
  const found = KNOWN_INTERFERING_SERVICES.some((e) => e.serviceNames.includes(serviceName));
  if (!found) return { ok: false, error: "Unrecognized service name" };
  const psCommand = `Stop-Service -Name '${serviceName}' -Force -ErrorAction SilentlyContinue; Set-Service -Name '${serviceName}' -StartupType Disabled`;
  const encoded = Buffer.from(psCommand, "utf16le").toString("base64");
  try {
    // Same node-pty-routed pattern as everything else in this file -
    // child_process is the exact thing confirmed unreliable in this app's
    // launch context, and this whole feature exists because of an issue
    // that pattern helps sidestep, so using it here would be self-
    // defeating. Start-Process -Verb RunAs shows the user Windows' own
    // real UAC consent prompt for this one specific action - this app
    // itself never silently gains admin rights.
    const shell = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
    await runClaudeCommand(
      shell,
      ["/d", "/c", "powershell", "-NoProfile", "-Command", `Start-Process powershell -Verb RunAs -ArgumentList '-NoProfile','-EncodedCommand','${encoded}' -Wait`],
      { env: process.env }
    );
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// ------------------------------------- claude executable health check --
//
// Proactive startup check for "the 2 sec problem" (see CLAUDE.md's own
// top-of-file section by that name) and anything else that would produce
// the identical symptom - rather than waiting for the owner to hit a cryptic
// mid-conversation failure and someone reverse-engineering it live (as
// happened once, at real length, on 2026-08-23), actually try running
// `claude --version` once at startup and surface a clear, specific banner
// immediately if it fails, instead of a per-agent "[failed to start
// session]" error that only shows up once you've already tried to use one.
async function checkClaudeExecutableHealth() {
  if (process.platform !== "win32") return { healthy: true };

  let resolvedPath;
  try {
    resolvedPath = resolveClaudeExecutable();
  } catch (e) {
    if (e && e.code === "CLAUDE_NOT_INSTALLED") return { healthy: false, reason: "not-installed", detail: e.message, needsSetup: true };
    return { healthy: false, reason: "not-resolved", detail: e.message };
  }

  let viaSymlink = false;
  try {
    viaSymlink = fs.lstatSync(resolvedPath).isSymbolicLink();
  } catch (e) {
    /* not fatal - just means we can't report whether this specific path is a symlink */
  }

  if (!fs.existsSync(resolvedPath)) {
    return { healthy: false, reason: "missing", detail: resolvedPath, viaSymlink };
  }

  // A real, live smoke test - existence alone isn't sufficient proof it
  // actually runs, which is exactly what made "the 2 sec problem" so
  // confusing (the file existed the whole time, from most vantage points).
  // Deliberately a short retry budget here (not runClaudeCommand's usual
  // 20x900ms=~18s), so a genuine problem is reported within a few seconds
  // at startup rather than making every normal launch feel slow.
  try {
    const output = await runClaudeCommand(resolvedPath, ["--version"], { env: process.env }, 3, 500);
    if (CMD_NOT_RECOGNIZED_RE.test(output)) {
      return { healthy: false, reason: "not-recognized", detail: resolvedPath, viaSymlink };
    }
    return { healthy: true, resolvedPath, viaSymlink };
  } catch (e) {
    return { healthy: false, reason: "spawn-failed", detail: e.message, viaSymlink };
  }
}

ipcMain.handle("check-claude-executable-health", () => checkClaudeExecutableHealth());

// ------------------------------------------------------- startup countdown --
// v1.53.0. the owner: "Can you put some big numbers on the screen (counting down)
// until agent desktop fully loads so I will know not to interact with it until
// it's ready?" For the first stretch after a launch (or a relaunch.vbs restart
// after a CLI update) the window is up but the first ensureAllAgentsBackgrounded
// sweep is still running `claude agents --json` / `claude --bg` per agent, and
// clicks into the window are unreliable - it can even show "(Not Responding)".
//
// "Ready" means BOTH: the first sweep has processed every unpaused agent
// (success or failure - a failed agent still counts as processed, the sweep
// never waits on it again) AND the renderer has finished loading. The renderer
// (startup-overlay.js) draws a full-window countdown until then.
//
// The countdown's starting figure is a measurement, not a guess: every real
// startup's app-start -> ready duration is appended to startup-timing.json and
// the next launch counts down from the average of the last 3 (60 s if none).
// Test-mode launches that skip the sweep are ready at once and are NOT recorded,
// so a sandbox run cannot drag the live estimate down (the sandbox has its own
// userData anyway, but the rule holds either way).
const STARTUP_TIMING_PATH = path.join(app.getPath("userData"), "startup-timing.json");
const STARTUP_DEFAULT_ESTIMATE_MS = 60 * 1000;
const STARTUP_TIMING_KEEP = 20; // history kept on disk; only the last 3 are averaged
const STARTUP_TIMING_AVERAGE_OF = 3;
// Module load is as close to "process start" as this file can see; the gap
// before it is Electron's own boot, which the user sees as no window at all.
const APP_START_MS = Date.now();

function readStartupTimings() {
  try {
    const doc = readJsonFile(STARTUP_TIMING_PATH);
    return Array.isArray(doc.runs) ? doc.runs.filter((r) => r && Number.isFinite(r.durationMs) && r.durationMs > 0) : [];
  } catch (e) {
    return []; // first run, or an unreadable file - fall back to the default
  }
}

function estimateStartupMs() {
  const recent = readStartupTimings().slice(-STARTUP_TIMING_AVERAGE_OF);
  if (!recent.length) return STARTUP_DEFAULT_ESTIMATE_MS;
  return Math.round(recent.reduce((sum, r) => sum + r.durationMs, 0) / recent.length);
}

const startupState = {
  startedAt: APP_START_MS,
  estimateMs: estimateStartupMs(),
  total: 0, // unpaused agents in the first sweep; 0 until the sweep has listed them
  done: 0,
  agentName: null, // the agent most recently processed
  sweepDone: false,
  rendererLoaded: false,
  ready: false,
  readyAt: null,
  dismissed: false, // "Use it anyway" - remembered here so a renderer reload doesn't re-show it
};

function sendStartup(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send(channel, payload);
    } catch (e) {}
  }
}

function startupSnapshot() {
  const { startedAt, estimateMs, total, done, agentName, ready, readyAt, dismissed } = startupState;
  return { startedAt, estimateMs, total, done, agentName, ready, readyAt, dismissed, now: Date.now() };
}

async function recordStartupTiming(durationMs) {
  try {
    const runs = readStartupTimings();
    runs.push({ at: new Date().toISOString(), durationMs, agents: startupState.total, version: app.getVersion() });
    const doc = JSON.stringify({ runs: runs.slice(-STARTUP_TIMING_KEEP) }, null, 2);
    await withFsRetryAsync(() => fs.promises.writeFile(STARTUP_TIMING_PATH, doc, "utf-8"));
  } catch (e) {
    logStuckWatchdog(`startup timing not saved: ${e.message}`);
  }
}

function maybeMarkStartupReady() {
  if (startupState.ready || !startupState.sweepDone || !startupState.rendererLoaded) return;
  startupState.ready = true;
  startupState.readyAt = Date.now();
  logStuckWatchdog(`startup: ready (overlay released) after ${Math.round((Date.now() - APP_START_MS) / 1000)}s`);
  sendStartup("startup-ready", startupSnapshot());
}

// v1.76.0 startup timeline + main-thread stall monitor. Every launch writes a
// few "startup:" lines to the watchdog log (window shown, renderer loaded,
// first agent list / chat transcript answered, ready) so a slow start can be
// read off the log instead of guessed at, and for the first two minutes a
// 100 ms timer measures how late it fires: the sum of lateness over 50 ms is
// time the main thread spent blocked (synchronous file parsing, spawns), which
// is what makes clicks and IPC wait. One summary line at the end; ~0 cost.
const STARTUP_SWEEP_DELAY_MS = 4000;
const startupMarksSeen = new Set();
function startupMark(name) {
  if (startupMarksSeen.has(name)) return;
  startupMarksSeen.add(name);
  perfLog.mark("startup: " + name);
  logStuckWatchdog(`startup: ${name} at +${((Date.now() - APP_START_MS) / 1000).toFixed(1)}s`);
}
function startMainThreadStallMonitor() {
  const TICK = 100, WINDOW_MS = 120000, THRESHOLD = 50;
  let last = Date.now();
  let blocked = 0, worst = 0, stalls = 0;
  const t = setInterval(() => {
    const now = Date.now();
    const late = now - last - TICK;
    last = now;
    if (late > THRESHOLD) { blocked += late; stalls++; if (late > worst) worst = late; }
    if (now - APP_START_MS >= WINDOW_MS) {
      clearInterval(t);
      logStuckWatchdog(`startup: main thread blocked ${(blocked / 1000).toFixed(1)}s in the first ${WINDOW_MS / 1000}s (${stalls} stalls over ${THRESHOLD} ms, worst ${worst} ms)`);
    }
  }, TICK);
  t.unref();
}

// Called once, when the first sweep returns (however it returns). `measured`
// is false when there was nothing real to measure - the sweep was skipped in
// test mode, or listAgents() failed - so those launches don't pollute the
// estimate.
function markStartupSweepDone(measured) {
  if (startupState.sweepDone) return;
  startupState.sweepDone = true;
  const durationMs = Date.now() - APP_START_MS;
  logStuckWatchdog(`startup: first sweep done after ${Math.round(durationMs / 1000)}s (${startupState.done}/${startupState.total} agents${measured ? "" : ", not recorded"})`);
  if (measured) recordStartupTiming(durationMs);
  maybeMarkStartupReady();
}

// Progress hook handed to the FIRST ensureAllAgentsBackgrounded() call only;
// the 15-minute sweeps after it run without one.
const startupProgress = {
  begin(total) {
    startupState.total = total;
    sendStartup("startup-progress", startupSnapshot());
  },
  agentDone(agentName) {
    startupState.done += 1;
    startupState.agentName = agentName;
    sendStartup("startup-progress", startupSnapshot());
  },
};

ipcMain.handle("get-startup-state", () => startupSnapshot());
ipcMain.on("startup-dismiss", () => {
  startupState.dismissed = true;
});

// v1.155.1: the main window remembers its size, place and maximized state (userData\main-window.json); the first 2 s after creation are never saved (mixed-DPI screens distort them).
function mainWindowStateFile() { return path.join(app.getPath("userData"), "main-window.json"); }
function createWindow() {
  const mwSaved = testMode.TEST_MODE ? { bounds: null, maximized: false } : approvalsWindowLib.readMain(mainWindowStateFile());
  const mwBounds = mwSaved.bounds ? approvalsWindowLib.clampBounds(mwSaved.bounds, approvalsWorkAreas(), { width: 900, height: 600 }) : null;
  mainWindow = new BrowserWindow({
    ...(mwBounds ? { x: mwBounds.x, y: mwBounds.y } : {}),
    // v1.63.8 (test mode only): the sandbox window must never take focus from the program the owner is using.
    // Created hidden and shown with showInactive() on ready-to-show. The live window is unchanged.
    ...(testMode.TEST_MODE ? { show: false } : {}),
    ...(demo.ON ? demo.windowOptions() : {}), // v1.86.0: demo test launches can sit far off-screen (AGENT_DESKTOP_DEMO_OFFSCREEN=1)
    width: mwBounds ? mwBounds.width : 1280,
    height: mwBounds ? mwBounds.height : 820,
    minWidth: 900,
    minHeight: 600,
    title: testMode.TEST_MODE && !demo.ON ? SANDBOX_WINDOW_TITLE : "Agent Desktop", // demo mode shows no sandbox label
    backgroundColor: "#0f1115",
    // Amber rather than the usual blue. the owner's ask after seeing two identical
    // icons sitting next to each other in the taskbar: the title alone does
    // not help there, because both truncate to a few characters.
    icon: path.join(__dirname, "..", "build", testMode.TEST_MODE && !demo.ON ? "icon-sandbox.ico" : "icon.ico"),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      // Chromium's built-in PDF viewer, so the Library can show documents in
      // the app itself (v1.39.0 - the owner: documents as PDF, viewable in the
      // main screen with a back button).
      plugins: true,
      contextIsolation: true,
      nodeIntegration: false,
      // Electron throttles renderer JS timers (setTimeout/setInterval,
      // including the debounce that schedules live chat-view rebuilds) once
      // this window loses focus, to save resources. Confirmed to actually
      // bite: a response landed while the window wasn't focused, and the
      // chat view stayed stuck showing nothing until opening DevTools
      // (which refocuses the window) let the stalled rebuild finally fire.
      // This app needs to keep rendering correctly even when it's not the
      // focused window (e.g. the user working in another app while a response
      // comes in), so that throttling is disabled entirely rather than
      // worked around.
      backgroundThrottling: false,
    },
  });
  if (!testMode.TEST_MODE) {
    const mw = mainWindow; let mwSettled = false, mwTimer = null;
    const mwSave = () => { if (!mwSettled || mw.isDestroyed()) return; try { const prev = approvalsWindowLib.readMain(mainWindowStateFile()), max = mw.isMaximized(); approvalsWindowLib.writeMain(mainWindowStateFile(), { bounds: max || mw.isMinimized() || mw.isFullScreen() ? prev.bounds : mw.getNormalBounds(), maximized: max }); } catch (e) { /* cosmetic */ } };
    const mwLater = () => { clearTimeout(mwTimer); mwTimer = setTimeout(mwSave, 500); };
    mw.on("move", mwLater); mw.on("resize", mwLater); mw.on("maximize", mwLater); mw.on("unmaximize", mwLater); mw.on("close", () => { clearTimeout(mwTimer); mwSave(); });
    const mwReapply = () => { try { if (mwBounds && !mw.isDestroyed() && !mw.isMaximized()) mw.setBounds(mwBounds); } catch (e) { /* cosmetic */ } };
    mw.once("ready-to-show", () => { try { mw.setIcon(path.join(__dirname, "..", "build", testMode.TEST_MODE && !demo.ON ? "icon-sandbox.ico" : "icon.ico")); } catch (e) { /* icon only: taskbar button was blank 2026-11-21 */ } mwReapply(); setTimeout(mwReapply, 300); if (mwSaved.maximized) { try { mw.maximize(); } catch (e) { /* cosmetic */ } } });
    setTimeout(() => { mwSettled = true; mwSave(); }, 2500);
  }
  // v1.76.0: AGENT_DESKTOP_HIDDEN=1 (sandbox only) keeps the window unshown so a measurement run never
  // touches the screen; backgroundThrottling is already off, so timers run as if visible.
  if (testMode.TEST_MODE && process.env.AGENT_DESKTOP_HIDDEN !== "1") mainWindow.once("ready-to-show", () => { try { mainWindow.showInactive(); } catch (e) {} });
  // index.html carries its own <title>, and Electron lets a page's title win
  // over the BrowserWindow `title` option - which is why the first sandbox
  // launch still read "Agent Desktop" despite setting it above. Refusing the
  // page's update and setting the title explicitly is what actually holds it.
  if (testMode.TEST_MODE && !demo.ON) {
    mainWindow.on("page-title-updated", (e) => e.preventDefault());
    mainWindow.setTitle(SANDBOX_WINDOW_TITLE);
  }

  // Sandbox-only UI experiments, injected rather than linked from index.html
  // so the live app cannot pick them up even accidentally. This is what lets a
  // proposed redesign be looked at in the sandbox first and then kept or
  // thrown away - see styles-experimental.css for the current one.
  // v1.37.0: the header/Tasks-panel experiment graduated to index.html, so
  // there may be no experiment at all - absent files are the normal case now,
  // not an error. Drop a new styles-experimental.css / experimental.js into
  // renderer\ to start the next one.
  const xpCss = path.join(__dirname, "renderer", "styles-experimental.css");
  if (testMode.TEST_MODE && fs.existsSync(xpCss)) {
    mainWindow.webContents.on("did-finish-load", () => {
      try {
        const css = fs.readFileSync(xpCss, "utf-8");
        // A real <style> element appended to <head>, NOT webContents.insertCSS.
        // insertCSS injects at the user-stylesheet level, which loses to the
        // app's own author styles on equal specificity - confirmed live: the
        // button overrides applied (no competing rule) while every badge
        // override silently lost to styles.css. Appending an author
        // stylesheet last makes normal cascade order do the work, with no
        // !important anywhere.
        mainWindow.webContents.executeJavaScript(
          `(() => { const s = document.createElement("style");
                    s.id = "experimental-css";
                    s.textContent = ${JSON.stringify(css)};
                    document.head.appendChild(s);
                    return true; })()`
        );
        // The JS half of a proposal (restructured header, task panel). Runs
        // after the CSS so the styles it relies on already exist. It never
        // reimplements behaviour - it hides the original controls and clicks
        // them through - so a failure here is cosmetic, not functional.
        const xpJs = path.join(__dirname, "renderer", "experimental.js");
        if (fs.existsSync(xpJs)) {
          mainWindow.webContents.executeJavaScript(fs.readFileSync(xpJs, "utf-8")).catch((e) =>
            logStuckWatchdog(`experimental JS failed: ${e.message}`)
          );
        }
      } catch (e) {
        logStuckWatchdog(`experimental CSS not applied: ${e.message}`);
      }
    });
  }

  // Second half of the startup "ready" condition (see startupState). Fires on
  // every load, including a renderer reload - harmless after the first.
  mainWindow.webContents.on("did-finish-load", () => {
    startupMark("renderer loaded");
    startupState.rendererLoaded = true;
    maybeMarkStartupReady();
  });
  mainWindow.once("show", () => startupMark("window shown"));
  // v1.165.0: ~8 s after the window loads, check once that Node.js can be found (Claude Code has its own check, checkClaudeCliHealth) (cheap lookups, no process started).
  // Test mode: only AGENT_DESKTOP_KP_SIMULATE (comma list: cfa,node) decides, so a sandbox never depends on this PC.
  mainWindow.webContents.once("did-finish-load", () => setTimeout(() => {
    try {
      if (testMode.TEST_MODE) {
        const sim = String(process.env.AGENT_DESKTOP_KP_SIMULATE || "").split(",").map((x) => x.trim());
        if (sim.includes("cfa")) reportKnownProblem({ source: "write", code: "EPERM", protectedFolder: true });
        if (sim.includes("node")) reportKnownProblem({ source: "npm", notFound: true });
        return;
      }
      if (!resolveNodeExecutable()) reportKnownProblem({ source: "npm", notFound: true });
    } catch (e) { /* a check that fails says nothing */ }
  }, 8000));
  // v1.119.1: ~20 s after the window loads, install any package.json dependency that node_modules lacks (code that
  // arrived by a pull done outside the app). Async, once per run, never in test mode.
  if (!testMode.TEST_MODE) {
    let depCheckScheduled = false;
    mainWindow.webContents.on("did-finish-load", () => {
      if (depCheckScheduled) return;
      depCheckScheduled = true;
      setTimeout(() => { appUpdate.startupDepCheck().catch(() => {}); }, 20000);
    });
  }

  if (demo.ON) demo.injectUi(mainWindow.webContents); // v1.86.0: demo-only styles and the My Finance mock view
  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  // Electron gives a BrowserWindow no OS-native right-click menu and blocks
  // target="_blank" links by default - neither was ever wired up here,
  // which is exactly why copying (or even opening) a link, or copying
  // plain text without a per-message button, has never worked in this app.
  // the owner hit this directly asking to copy something from a chat.
  // v1.82.1 (My Health review F17): the main window may only ever show its own page; any other navigation (a stray link, a redirect) is refused.
  const ownUrl = () => mainWindow.webContents.getURL();
  mainWindow.webContents.on("will-navigate", (event, url) => { if (url !== ownUrl()) event.preventDefault(); });
  mainWindow.webContents.on("will-redirect", (event, url) => { if (url !== ownUrl()) event.preventDefault(); });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//i.test(url)) shell.openExternal(url);   // v1.131.0: https only (plain http is not opened); every new window stays denied
    else if (/^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/|$)/i.test(url)) shell.openExternal(url);   // v1.201.2 (Iddo YES on THYRA 12-16): exactly this PC's own loopback http (agents' local tools); any other http stays blocked
    return { action: "deny" };
  });

  // v1.152.5: spellcheck English + Hebrew (only languages this Electron has a dictionary for).
  try {
    const ses = mainWindow.webContents.session;
    const have = new Set(ses.availableSpellCheckerLanguages);
    const langs = ["en-US", "he"].filter((l) => have.has(l));
    if (langs.length) ses.setSpellCheckerLanguages(langs);
  } catch (e) { /* spellcheck language setup must never stop the window */ }

  mainWindow.webContents.on("context-menu", (event, params) => {
    const template = [];
    if (params.isEditable) {
      // v1.152.5: right-click a red-underlined word -> its suggestions (replace in place) and "Add to dictionary".
      if (params.misspelledWord) {
        const sugg = (params.dictionarySuggestions || []).slice(0, 6);
        for (const s of sugg) template.push({ label: s, click: () => mainWindow.webContents.replaceMisspelling(s) });
        if (!sugg.length) template.push({ label: "No suggestions", enabled: false });
        template.push({
          label: `Add "${params.misspelledWord}" to dictionary`,
          click: () => { try { mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord); } catch (e) { /* ignore */ } },
        });
        template.push({ type: "separator" });
      }
      template.push(
        { label: "Cut", role: "cut", enabled: params.editFlags.canCut },
        { label: "Copy", role: "copy", enabled: params.editFlags.canCopy },
        { label: "Paste", role: "paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { label: "Select All", role: "selectAll" }
      );
    } else if (params.selectionText) {
      // Not webContents.copy()'s built-in role here - that copies whatever
      // the OS selection currently is, which can change/clear between the
      // right-click and the menu-item click on a slower machine. Capturing
      // params.selectionText now and writing it explicitly is safer.
      template.push({
        label: "Copy",
        click: () => clipboard.writeText(params.selectionText),
      });
    }
    if (params.linkURL) {
      if (template.length) template.push({ type: "separator" });
      template.push(
        { label: "Copy Link Address", click: () => clipboard.writeText(params.linkURL) },
        { label: "Open Link in Browser", click: () => { try { const u = new URL(params.linkURL); if (u.protocol === "https:" || u.protocol === "http:") shell.openExternal(u.href); } catch (e) {} } }
      );
    }
    if (template.length) Menu.buildFromTemplate(template).popup({ window: mainWindow });
  });
}

// Without this, launching the app a second time (e.g. clicking the shortcut
// again while an earlier window is still alive somewhere, minimized, or not
// fully closed) spawns a completely separate process with its own empty
// ptySessions map - confirmed to actually happen: the visible new window's
// terminal was blank while an old, invisible instance from hours earlier was
// still silently answering messages in the background the whole time. A
// single-instance lock makes a second launch just refocus the real window
// instead of creating that split-brain situation.
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  // v1.83.4: app.quit() is asynchronous, so the rest of this file (IRIS, PHEME, the guards) still ran in the doomed
  // second copy - seen 2026-10-07 13:44 after a CLI-update relaunch (app.relaunch() + relaunch.vbs start two copies 4 s
  // apart): the loser opened IRIS/PHEME pipes and fought for port 47321. Exit hard instead.
  try { logStuckWatchdog(`second instance pid=${process.pid} refused by single-instance lock - exiting`); } catch (e) {}
  app.exit(0);
} else {
  app.on("second-instance", () => {
    if (testMode.TEST_MODE) return; // sandbox: a second launch must not pull its window to the front (v1.63.8)
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(() => {
    createWindow();
    try { initApprovalsDock(); } catch (e) { logStuckWatchdog(`approvals dock init failed: ${e.message}`); }
    if (demo.ON) { // v1.86.0 demo mode: no watchdogs, sweeps, timers or CLI work - just the window on the fictional data
      markStartupSweepDone(false);
      writeRuntimeStamp();
      return;
    }
    applyClaudeIntegration(); // v1.121.0: only with the person's consent (Setup > Claude Code integration); v1.77.2: a no-op in test mode
    reapOrphanedBackgroundAgentProcesses();
    setInterval(reapOrphanedBackgroundAgentProcesses, REAPER_INTERVAL_MS);
    setInterval(() => { checkApprovalBlocked().catch((e) => logStuckWatchdog(`checkApprovalBlocked error: ${e.message}`)); }, 3 * 1000).unref(); // v1.153.0: 3 s (was 60 s) so the Approvals pop-up appears within seconds; the scan is a few cached stats
    setInterval(() => {
      checkForStuckTurns().catch((e) => logStuckWatchdog(`checkForStuckTurns error: ${e.message}`));
    }, STUCK_CHECK_INTERVAL_MS);
    let haltSweepRunning = false;
    setInterval(async () => {
      if (haltSweepRunning) return;
      haltSweepRunning = true;
      await warmAllAgentStats();
      haltSweepRunning = false;
      checkForHaltedTurns().catch((e) => logStuckWatchdog(`checkForHaltedTurns error: ${e.message}`));
      if (keepGoing) keepGoing.tickYielding().catch((e) => logStuckWatchdog(`keepgoing tick error: ${e.message}`));
      try { if (keepGoingAttach) keepGoingAttach.tick().catch((e) => logStuckWatchdog(`keepgoing-attach error: ${e.message}`)); } catch (e) { logStuckWatchdog(`keepgoing-attach error: ${e.message}`); }
    }, STUCK_CHECK_INTERVAL_MS);
    setInterval(() => {
      try {
        checkForAuthFailure().catch((e) => logStuckWatchdog(`checkForAuthFailure error: ${e.message}`));
      } catch (e) {
        logStuckWatchdog(`checkForAuthFailure error: ${e.message}`);
      }
    }, STUCK_CHECK_INTERVAL_MS);
    // Give the app's own startup (window, statusline, reaper) a moment to
    // settle before launching a CLI process per configured agent. Respects
    // the `paused` flag (agents.js setAgentPaused) - see that function's
    // and this sweep's own comments for why that flag exists.
    // The first sweep also drives the startup countdown overlay: it reports
    // each agent through startupProgress, and its end (normal, skipped or
    // thrown) marks the sweep half of "ready". A throw is logged and still
    // counts as done - the overlay must never wait on a sweep that has ended.
    // A sandbox whose sweep will be skipped anyway is ready at once rather
    // than after the settle delay below.
    // v1.76.0: the delay is 4 s, not 10 - the window and renderer are up in
    // ~2 s and the reaper no longer blocks the main thread; the sweep itself
    // now takes seconds, not a minute, so the countdown is short.
    if (!testMode.liveAgentsPermitted()) markStartupSweepDone(false);
    try { if (loadGovernor) loadGovernor.start(); } catch (e) { logStuckWatchdog(`governor: start failed: ${e.message}`); } // v1.127.0: sampling begins before the first sweep
    // v1.66.1: the startup overlay never waits longer than 90 s for the sweep (a CPU hold can queue starts for
    // up to 15 min; the sweep carries on in the background, the overlay is released with a log line).
    setTimeout(() => {
      logStuckWatchdog("startup: overlay released after 90 s (sweep still queued, probably behind a CPU hold or the load governor)");
      markStartupSweepDone(false);
    }, 100000).unref();
    setTimeout(() => {
      startupCliUpdate() // v1.204.2: newest Claude Code BEFORE the first dispatch (never rejects)
        .then(() => ensureAllAgentsBackgrounded(startupProgress))
        .then((result) => markStartupSweepDone(!!(result && result.measured)))
        .catch((e) => {
          logStuckWatchdog(`ensureAllAgentsBackgrounded startup error: ${e.message}`);
          markStartupSweepDone(false);
        });
    }, STARTUP_SWEEP_DELAY_MS);
    startMainThreadStallMonitor();
    setInterval(() => {
      ensureAllAgentsBackgrounded().catch((e) => logStuckWatchdog(`ensureAllAgentsBackgrounded interval error: ${e.message}`));
    }, ENSURE_AGENTS_ALIVE_INTERVAL_MS);
    setInterval(repinAllAgentNames, REPIN_AGENT_NAMES_INTERVAL_MS);
    writeRuntimeStamp();
    setTimeout(() => cpuGuard.ensure().catch(() => {}), 45000); // first-time consent dialog, after the startup rush
    logStuckWatchdog(`started v${app.getVersion()} pid=${process.pid} (${testMode.describe()})`);
    if (testMode.TEST_MODE) {
      enforceTestTokenBudget();
      setInterval(enforceTestTokenBudget, TEST_BUDGET_CHECK_INTERVAL_MS);
    }
  });
}

app.on("window-all-closed", () => {
  for (const [agentPath, session] of ptySessions) {
    try {
      clearInterval(session.archiveTimer);
      syncArchive(agentPath, session.sessionCwd);
      session.proc.kill();
    } catch (e) {}
  }
  if (process.platform !== "darwin") app.quit();
});

// Exit trace (2026-09-26): on 09-26 the owner found Agent Desktop closed after hours away and there was no
// evidence either way (no crash handlers, no Crashpad reports until v1.182.2 started crashReporter, no clean-exit record). These leave a trail:
// every crash/quit path is logged, and a heartbeat file lets the NEXT start say when the previous instance
// was last alive and whether it exited cleanly.
const HEARTBEAT_PATH = path.join(app.getPath("userData"), "heartbeat.json");
let heartbeatQuitting = false; // once will-quit has written "clean-exit", the interval must not overwrite it
function writeHeartbeat(state) {
  if (!gotSingleInstanceLock) return; // a second instance that lost the lock must not clobber the running one's record
  if (heartbeatQuitting && state === "running") return;
  try {
    fs.writeFileSync(HEARTBEAT_PATH, JSON.stringify({ pid: process.pid, at: new Date().toISOString(), state }));
  } catch (e) {}
}
// Read the previous heartbeat now, but log it after ready: STUCK_WATCHDOG_LOG_PATH is a const defined further down.
let previousHeartbeat = null;
try {
  previousHeartbeat = readJsonFile(HEARTBEAT_PATH);
} catch (e) {}
writeHeartbeat("running");
setInterval(() => writeHeartbeat("running"), 60 * 1000).unref();
app.whenReady().then(() => {
  const prev = previousHeartbeat;
  if (gotSingleInstanceLock && prev && prev.pid !== process.pid) {
    logStuckWatchdog(
      prev.state === "clean-exit"
        ? `previous instance pid=${prev.pid} exited cleanly at ${prev.at}`
        : `previous instance pid=${prev.pid} did NOT exit cleanly - last heartbeat ${prev.at} (killed, crashed, or machine off)`
    );
  }
});
app.on("before-quit", () => logStuckWatchdog(`before-quit pid=${process.pid}`));
app.on("will-quit", () => {
  try { if (global.__healthMain) global.__healthMain.shutdown(); } catch (e) { /* flag file removal is best effort */ }
  logStuckWatchdog(`will-quit pid=${process.pid}`);
  heartbeatQuitting = true;
  writeHeartbeat("clean-exit");
});
app.on("render-process-gone", (_e, wc, d) =>
  logStuckWatchdog(`render-process-gone reason=${d && d.reason} exitCode=${d && d.exitCode} url=${wc && wc.getURL ? wc.getURL() : ""}`)
);
app.on("child-process-gone", (_e, d) =>
  logStuckWatchdog(`child-process-gone type=${d && d.type} reason=${d && d.reason} exitCode=${d && d.exitCode}`)
);
// Shared by both exit-trace handlers below so a future change to how much
// stack (or which fields) gets logged only needs updating in one place.
function formatErrForLog(err) {
  return err && err.stack ? err.stack.split("\n").slice(0, 4).join(" | ") : err;
}
process.on("uncaughtExceptionMonitor", (err) => {  // monitor variant: logs without changing Electron's default handling
  logStuckWatchdog(`uncaughtException: ${formatErrForLog(err)}`);
});
// Unlike uncaughtExceptionMonitor, an unhandled promise rejection is NOT covered by that
// handler and (unlike a sync throw) leaves nothing in Windows' crash log or Crashpad either (Crashpad only catches native crashes) -
// Node's default behavior for an unhandled rejection with no listener is to terminate the
// process outright, invisibly to every exit-trace hook above. Registering a listener at all
// (even one that does nothing else) suppresses that default termination, so this both closes
// a real blind spot in the 2026-09-27 "app vanished with zero evidence anywhere" investigation
// and, if that was the actual cause, stops it from recurring.
process.on("unhandledRejection", (reason) => {
  logStuckWatchdog(`unhandledRejection: ${formatErrForLog(reason)}`);
});

// ---------------------------------------------------------------- agents --

// v1.140.0: each agent carries hidden:true when its name is in the hiddenAgents setting (src/hiddenAgents.js). Only these renderer-facing
// lists are marked; nothing is dropped, and main's own listAgents() (delivery, wake-up, keep-going, handoff) is unchanged.
const hiddenAgentsValue = () => require("./hiddenAgents").configured();   // v1.141.0: the one shared reader (env override > app-config.json)
ipcMain.handle("list-agents", () => { startupMark("first agent list answered"); return require("./hiddenAgents").mark(listAgents(), hiddenAgentsValue()); });

// Sidebar groups ("folders"). Visual-only - see src/groups.js for the full
// contract. The renderer sends the whole document back on every change
// (single user, single window via requestSingleInstanceLock, small file), and
// writeGroups() normalizes + persists it and returns the cleaned copy.
ipcMain.handle("list-groups", () => readGroups());
ipcMain.handle("save-groups", (event, { doc }) => writeGroups(doc));

ipcMain.handle("pick-avatar", async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose an avatar image",
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }],
    properties: ["openFile"],
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  const filePath = result.filePaths[0];
  const buffer = fs.readFileSync(filePath);
  return {
    path: filePath,
    dataUrl: `data:image/${path.extname(filePath).slice(1)};base64,${buffer.toString("base64")}`,
  };
});

ipcMain.handle("create-agent", (event, { name, role, avatarPath }) => {
  let avatarBuffer = null;
  if (avatarPath && fs.existsSync(avatarPath)) {
    avatarBuffer = fs.readFileSync(avatarPath);
  }
  const agentDir = createAgent({ name, role, avatarBuffer });
  // v1.54.0: Claude Code (2.1.281+) will not run `claude --bg` in a folder
  // whose workspace-trust prompt was never accepted - under this app's pty it
  // just waits on the prompt, so the new agent would never start. Creating
  // the agent here IS the owner's consent for this one folder (he just named it
  // and clicked Create), so its .claude-session is trusted now. Existing
  // agents are never trusted silently - they go through the untrusted banner
  // and its button instead. Skipped in a fixtures-only sandbox, which must not
  // touch the real ~/.claude.json. A failure is logged, not fatal: the agent
  // then shows up in the untrusted banner on its first dispatch.
  if (testMode.liveAgentsPermitted()) {
    try {
      const r = workspaceTrust.markFoldersTrusted([sessionCwdFor(agentDir)]);
      logStuckWatchdog(`create-agent: trusted new agent folder ${agentDir} (verified=${r.verified}, backup=${r.backupPath || "none"})`);
    } catch (e) {
      logStuckWatchdog(`create-agent: could not trust new agent folder ${agentDir}: ${e.message}`);
    }
  }
  return { agentDir };
});

ipcMain.handle("update-agent", (event, { agentPath, name, role, avatarPath }) => {
  let avatarBuffer = null;
  if (avatarPath && fs.existsSync(avatarPath)) {
    avatarBuffer = fs.readFileSync(avatarPath);
  }
  updateAgent(agentPath, { name, role, avatarBuffer });
  return { ok: true };
});

// --- Agent instructions (the agent folder's own CLAUDE.md) ---------------
// This is the file Claude Code actually loads as the agent's standing
// instructions every session - distinct from the short `role` blurb in
// agent_config.json. Editing it in-app means a user (not just a Claude
// session willing to write files) can set an agent up.
function agentClaudeMdPath(agentPath) {
  const resolved = path.resolve(agentPath);
  // Only ever touch a CLAUDE.md that sits directly inside a real agent
  // folder one level under the agents root - refuse anything else outright
  // rather than trust the caller's path.
  if (path.dirname(resolved) !== path.resolve(AGENTS_ROOT)) {
    throw new Error("Refusing to touch a path outside the agents root");
  }
  return path.join(resolved, "CLAUDE.md");
}

ipcMain.handle("read-instructions", (event, { agentPath }) => {
  const file = agentClaudeMdPath(agentPath);
  if (!fs.existsSync(file)) return { exists: false, content: "", mtimeMs: null };
  const content = fs.readFileSync(file, "utf-8");
  const mtimeMs = fs.statSync(file).mtimeMs;
  return { exists: true, content, mtimeMs };
});

ipcMain.handle("write-instructions", async (event, { agentPath, content, baseMtimeMs, force }) => {
  const file = agentClaudeMdPath(agentPath);
  const exists = fs.existsSync(file);
  if (!force) {
    // Conflict check: the file changed on disk since the editor loaded it
    // (Claude edited it, an external editor, a Dropbox-synced change from
    // another machine). Hand the current content back so the renderer can
    // offer to reload rather than silently clobbering.
    const currentMtime = exists ? fs.statSync(file).mtimeMs : null;
    const changed = exists
      ? baseMtimeMs == null || Math.abs(currentMtime - baseMtimeMs) > 1
      : baseMtimeMs != null;
    if (changed) {
      return {
        conflict: true,
        content: exists ? fs.readFileSync(file, "utf-8") : "",
        mtimeMs: currentMtime,
      };
    }
  }
  await withFsRetryAsync(() => fs.writeFileSync(file, content, "utf-8"));
  return { ok: true, mtimeMs: fs.statSync(file).mtimeMs };
});

// Windows does not release a killed process file handles (including its
// own working-directory lock) the instant kill() is called - confirmed to
// actually bite: deleting an agent right after killing its live session
// failed with "EBUSY: resource busy or locked, rmdir ...". Retries with a
// short backoff also guard against any other transient locker - a cloud
// sync tool, a security/AV scanner, whatever else might briefly hold a
// handle on this same folder - not just this specific pty-teardown race.
// Routed through the shared fsRetry.js
// helper (2026-08-20) so this uses the same transient-error set as the rest
// of the app file writes - the old inline check here tested e.message
// against /EBUSY|EPERM|EACCES/ and never matched ENOENT, despite ENOENT
// being live-confirmed (same session) as a real, reproducible transient
// error in this exact project folder.
// 2026-08-21: widened from 5x400ms (2s total) to 12x500ms (6s total) - a
// native background agent's dispatch also spawns a separate, longer-lived
// "daemon" helper process (confirmed directly, live: `claude daemon run
// --origin transient --spawned-by {...cwd...}`) that `claude stop <id>`
// does not necessarily terminate promptly. It still holds its own handle
// on this same folder, so even after stopBackgroundAgentForCwd above has
// confirmed the *agent* session itself has exited, rmdir can still hit a
// real "EBUSY: resource busy or locked" until that separate daemon process
// also finishes exiting and releases it - the original 2s budget (sized
// for the unrelated attach-pty-kill case elsewhere in this file) wasn't
// enough headroom for that.
async function deleteAgentWithRetry(agentPath, attempts = 12, delayMs = 500) {
  await withFsRetryAsync(() => deleteAgent(agentPath), { attempts, delayMs });
}

ipcMain.handle("delete-agent", async (event, { agentPath }) => {
  // Kill any live session for this agent first - deleting its folder out
  // from under a running pty (its cwd, its archive target) would otherwise
  // leave an orphaned process and a broken syncArchive call on its next tick.
  const session = ptySessions.get(agentPath);
  if (session) {
    try {
      clearInterval(session.archiveTimer);
    } catch (e) {}
    ptySessions.delete(agentPath);
    // Wait for the process to actually confirm it's gone (with a timeout
    // fallback in case exit never fires) rather than assuming kill() is
    // instantaneous - this is the actual root cause of the EBUSY above.
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      try {
        session.proc.onExit(finish);
        session.proc.kill();
      } catch (e) {
        finish();
      }
      setTimeout(finish, 2000);
    });
  }
  await stopBackgroundAgentForCwd(sessionCwdFor(agentPath));
  await deleteAgentWithRetry(agentPath);
  if (untrustedAgents.delete(path.resolve(agentPath))) sendUntrustedAgents();
  return { ok: true };
});

// 2026-09-20: the actual "stop an agent" the owner asked for, distinct from
// delete-agent (which also removes the folder) - a real reason to want this
// short of deleting anything: a runaway/looping agent burning usage, a
// project on hold, freeing up the machine for something heavy. Persists via
// agents.js's setAgentPaused() so ensureAllAgentsBackgrounded()'s periodic
// sweep (elsewhere in this file) skips it and won't resurrect it - without
// this flag, that sweep would otherwise bring back ANY stopped agent within
// its own re-check interval, since delete was previously the only way to
// stop a background process at all. Pausing tears down the live pty (same
// pattern as delete-agent, just without removing the folder) and stops the
// underlying `claude --bg` process; resuming immediately re-dispatches it in
// the background (no pty attach - that only happens if/when the chat tab is
// actually opened) so it's reachable again right away rather than waiting
// for the next sweep.
ipcMain.handle("set-agent-paused", async (event, { agentPath, paused }) => {
  const newState = setAgentPaused(agentPath, paused);
  if (newState) {
    const session = ptySessions.get(agentPath);
    if (session) {
      try {
        clearInterval(session.archiveTimer);
      } catch (e) {}
      ptySessions.delete(agentPath);
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        try {
          session.proc.onExit(finish);
          session.proc.kill();
        } catch (e) {
          finish();
        }
        setTimeout(finish, 2000);
      });
    }
    await stopBackgroundAgentForCwd(sessionCwdFor(agentPath));
  } else {
    try {
      const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
      const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
      await findOrDispatchBackgroundAgent(shell, spawnEnv, sessionCwdFor(agentPath));
    } catch (e) {
      logStuckWatchdog(`set-agent-paused resume dispatch failed for ${agentPath}: ${e.message}`);
    }
  }
  return { ok: true, paused: newState };
});

// A pasted clipboard image (as opposed to a dragged real file) has no
// filesystem path at all - it only exists as raw bytes in the clipboard.
// Claude Code's own Read tool needs an actual file to open, so a pasted
// image gets written out here as a real file before its path is ever
// mentioned to the agent. Saved to the OS temp dir (not the agent's own
// folder) since these are throwaway - nothing about them needs to persist
// or sync via Dropbox once the message referencing them has been sent.
const PASTED_IMAGE_DIR = path.join(app.getPath("temp"), "agent-desktop-pasted");

ipcMain.handle("save-pasted-image", (event, { base64, ext }) => {
  fs.mkdirSync(PASTED_IMAGE_DIR, { recursive: true });
  const filePath = path.join(PASTED_IMAGE_DIR, `pasted-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
  fs.writeFileSync(filePath, Buffer.from(base64, "base64"));
  return filePath;
});

// 2026-09-20: for a message long enough to risk the terminal-input
// corruption documented at writeToPtyChunked() below (confirmed live,
// repeatedly, well past what bracketed-paste alone reliably fixed) - write
// it to a plain text file and tell the agent to read it with its own Read
// tool instead of typing/pasting it at all. This is the same reliable
// mechanism a pasted image already uses (a file reference, not raw
// keystrokes) and sidesteps the terminal-input pipeline entirely rather
// than trying to make a large paste survive it.
const LONG_MESSAGE_DIR = path.join(app.getPath("temp"), "agent-desktop-long-messages");
// Reads back a long message the renderer wrote, so the chat bubble can show
// what the owner actually typed instead of the file path the CLI was handed.
// 2026-09-22, his words: "it needs to actually show the message even if it
// sends it in a file." The file reference is a transport detail; the message
// is the thing he wrote and the thing he needs to see when scrolling back.
//
// Confined to LONG_MESSAGE_DIR on purpose - the renderer supplies this path
// from transcript text, so it must not be able to ask for an arbitrary file.
ipcMain.handle("read-long-message", (event, { filePath }) => {
  try {
    const dir = path.resolve(LONG_MESSAGE_DIR);
    const resolved = path.resolve(String(filePath || ""));
    if (!resolved.startsWith(dir + path.sep)) return null;
    return fs.readFileSync(resolved, "utf-8");
  } catch (e) {
    return null; // a missing file just means the bubble keeps its current text
  }
});

ipcMain.handle("save-long-message", (event, { text }) => {
  fs.mkdirSync(LONG_MESSAGE_DIR, { recursive: true });
  // 2026-11-21 (Security): these plain files can hold sensitive text (a Health intake sat there 10-10), so drop any older
  // than 7 days on every save; the bubble just keeps its current text for an old one (read-long-message returns null).
  try {
    const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
    for (const f of fs.readdirSync(LONG_MESSAGE_DIR)) {
      if (!/^message-\d+-[a-z0-9]+\.txt$/.test(f)) continue;
      const p = path.join(LONG_MESSAGE_DIR, f);
      if (fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p);
    }
  } catch (e) { /* cleanup is best effort, never block sending */ }
  const filePath = path.join(LONG_MESSAGE_DIR, `message-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.txt`);
  fs.writeFileSync(filePath, text, "utf-8");
  return filePath;
});

// -------------------------------------------------------------- terminal --

// Claude Code keys sessions purely by working directory. Spawning directly in
// the agent's own folder would mean this app's sessions collide with (and get
// silently hijacked by) any other Claude Code session someone runs with that
// same folder as cwd - not a one-time risk, an ongoing one every time either
// gets used. A dedicated hidden subfolder gives Agent Desktop's sessions their
// own isolated project bucket in ~/.claude/projects/, while CLAUDE.md still
// loads normally since Claude Code searches parent directories for it.
const SESSION_CWD_DIRNAME = ".claude-session";
function sessionCwdFor(agentPath) {
  const dir = sessionCwdPath(agentPath);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}
// v1.93.0: the same path WITHOUT the mkdir, for callers that only read transcripts (the transcript folder is in
// ~/.claude/projects, keyed by this path string; the folder itself need not exist). The 10 s overview, the per-agent
// context-usage sweep, the chat poll, the watchdogs and the approval scan called sessionCwdFor() ~400 times a
// minute on 25 agents, each a recursive mkdirSync on an existing Dropbox folder. Everything that starts, attaches
// to or trusts a session still calls sessionCwdFor().
function sessionCwdPath(agentPath) {
  return path.join(agentPath, SESSION_CWD_DIRNAME);
}

function hasPriorSession(cwd) {
  const projectDir = path.join(require("os").homedir(), ".claude", "projects", encodeProjectPath(cwd));
  try {
    return fs.readdirSync(projectDir).some((f) => f.endsWith(".jsonl"));
  } catch (e) {
    return false; // project dir doesn't exist yet - first-ever session for this cwd
  }
}

const ARCHIVE_SYNC_INTERVAL_MS = 30000;

// --- Native background-agent backend (2026-08-21) -------------------------
// Instead of directly owning each agent's `claude` process via a bare
// pty.spawn(), each agent is now dispatched as a real native Claude Code
// background agent (`claude --bg`) and the pty here just attaches to it
// (`claude attach <id>`) for the live view. Confirmed directly, live,
// before building this: `claude attach` streams real incremental pty
// output (not a static snapshot), and a background agent's process
// genuinely survives independent of whatever is currently attached to it -
// killing/losing the attach connection does not kill the underlying agent.
// This is what makes the auto-reattach in handlePtyExit() below safe and
// meaningful: if the *attach* connection dies (a real, separately-confirmed
// node-pty/ConPTY quirk on Windows - killing an attach pty can throw an
// uncaught "AttachConsole failed" from node-pty's own cleanup code) but the
// underlying agent is still alive, this reconnects silently instead of
// telling the user their session ended when it didn't.
//
// child_process's execFileSync/spawnSync turns out to be structurally
// unreliable in this app's own launch context (via the hidden VBS wrapper) -
// confirmed directly, live: "spawnSync ...\claude.cmd EINVAL", "spawnSync
// cmd.exe ENOENT", and "spawnSync C:\Windows\system32\cmd.exe ENOENT" even
// against that fully-qualified, unquestionably-real system path. node-pty's
// spawn uses a different, lower-level Windows API path and is unaffected -
// already relied on throughout this file for the actual attach pty - so
// one-shot CLI calls (agents/--bg/stop) are run through it too rather than
// child_process, collecting output until the process exits instead of
// returning it synchronously.
//
// Two more layers of the same "this app's real launch chain behaves
// differently from any directly-launched process" problem, diagnosed live
// on 2026-08-21 and both worked around below:
//
// 1. node-pty's native Windows spawn path does its own file-existence
//    pre-check via raw GetFileAttributesW on the exact path *before*
//    attempting to launch it (see conpty.cc's file_exists()), and even
//    cmd.exe's own CreateProcess-level resolution failed the same way -
//    reproducibly, only through this app's real launch chain (WScript.Shell
//    -> hidden cmd.exe -> npm start -> electron.exe), never once through a
//    directly-launched process (Playwright, manual CLI, isolated scripts).
//    Ruled out directly: Electron's ASAR-patched fs (original-fs agrees),
//    a symlink/junction at the npm folder (fsutil confirms plain
//    directory), Windows Defender Controlled Folder Access (write-only, no
//    matching block event), and Malwarebytes malware/PUP scanning (folder
//    excluded, no change). What's left and specific to this app's own
//    spawning mechanism: node-pty defaults to the newer ConPTY backend on
//    Windows 10 1809+, which has known quirks with GUI-subsystem processes
//    (Electron.exe always is one) launched through a fully console-detached
//    chain like this one's hidden WScript.Shell.Run. Forcing the older
//    winpty backend (spawnOptions.useConpty = false below) sidesteps
//    ConPTY entirely and resolved it live.
// 2. Separately, `shell` here is a .cmd file, which node-pty can't spawn
//    directly on Windows without going through a real shell - toCmdShellSpawn
//    routes it through cmd.exe's own `/c` rather than the bare path.
function toCmdShellSpawn(shell, args) {
  if (process.platform !== "win32" || !/\.(cmd|bat)$/i.test(shell)) {
    return { shell, args };
  }
  const comspec = process.env.ComSpec || "C:\\Windows\\System32\\cmd.exe";
  return { shell: comspec, args: ["/d", "/c", shell, ...args] };
}

function spawnPtyWithRetry(shell, args, options, attempts = 10, delayMs = 500) {
  return new Promise((resolve, reject) => {
    function attempt(i) {
      const { shell: spawnFile, args: spawnArgs } = toCmdShellSpawn(shell, args);
      const spawnOptions = process.platform === "win32" ? { ...options, useConpty: false } : options;
      try {
        testGuard.assertWritable(spawnOptions && spawnOptions.cwd); // v1.77.2: test mode refuses a session cwd outside the sandbox
        const proc = pty.spawn(spawnFile, spawnArgs, spawnOptions);
        resolve(proc);
      } catch (e) {
        if (i >= attempts - 1 || !/^File not found:/.test(e.message)) {
          reject(e);
          return;
        }
        setTimeout(() => attempt(i + 1), delayMs);
      }
    }
    attempt(0);
  });
}

// Confirmed live, 2026-08-21: whatever intermittently makes this process
// unable to see the npm-global claude.cmd (see toCmdShellSpawn's comment
// above) doesn't always show up as node-pty's own synchronous spawn-time
// exception - cmd.exe can also launch fine itself and only fail *inside*
// its own run, printing its native "'<path>' is not recognized as an
// internal or external command..." to the pty's output stream instead of
// throwing. spawnPtyWithRetry's retry loop never sees that case (from its
// point of view, the spawn succeeded), so it was passing through as a
// silent bad result. Retrying the whole run (not just the spawn) whenever
// the output matches this exact failure signature closes that gap -
// confirmed non-deterministic (same code failed once, then succeeded
// immediately after on an unchanged retry), consistent with transient
// external interference rather than a real, permanent problem with the
// path.
const CMD_NOT_RECOGNIZED_RE = /is not recognized as an internal or external command/i;

// Diagnosed live, 2026-08-22, the actual root cause of the "File not
// found"/"is not recognized" errors above (the Intel esrv_svc.exe service
// documented near KNOWN_INTERFERING_SERVICES turned out to be a red
// herring - fully locked down there, and the bug still recurred). A full
// Process Monitor trace of a failing burst showed ten concurrent cmd.exe
// launches of claude.cmd all failing within the same ~6-second window, and
// in that same window `where.exe`'s own live directory listing of
// %APPDATA%\npm showed claude/claude.cmd/claude.ps1 and the whole
// node_modules\@anthropic-ai\claude-code folder genuinely absent from
// disk - not a permissions/AV illusion, an actual transient absence.
// %APPDATA%\npm\.last-update-result.json and a leftover
// .claude-code-<random> staging folder confirmed Claude Code's own
// npm-global self-updater had fired more than once recently, and that
// updater does an in-place swap of that entire shared global install
// (shims included) that takes several seconds. This app fires many
// concurrent claude.cmd invocations (one status poll per sidebar agent);
// any invocation whose launch lands inside that swap window sees the
// shims as literally gone. DISABLE_AUTOUPDATER=1 is a real,
// updater-respected env var - confirmed already set in Claude Desktop's
// own embedded Claude Code sessions - so setting it on every claude.cmd
// child process this app spawns stops the updater from ever firing out
// from under a concurrent launch, closing the race at its source rather
// than retrying around it. The explicit "update-claude-code" IPC handler
// above intentionally does NOT get this - that one IS the deliberate
// update path.
const CLAUDE_AUTOUPDATER_DISABLE_ENV = { DISABLE_AUTOUPDATER: "1", CLAUDE_CODE_AUTO_MODE_SERVER: "0" };

// Diagnosed live, 2026-08-22, a second and completely separate cause of an
// Agent Desktop session looking permanently frozen (the first being the
// updater race above): a background agent can get wedged mid-turn on an
// expired OAuth session - e.g. an auto-triggered /compact hitting "Login
// expired - Please run /login" - with no one there to complete the
// interactive browser login a headless process can't do itself. Caught
// live on a session that had been idle since the day before. Confirmed via
// Raw Terminal that the CLI's own elapsed-time spinner ("SautÃ©ed for 50s")
// was genuinely static, not just slow, and that a brand new message sent
// through Agent Desktop's Chat View never even reached the underlying pty.
// findAliveBackgroundAgent only checks that the OS process still has a pid
// - it has no way to know the process inside is dead-ended on an
// unanswerable prompt - so every future attach, including this app's own
// silent reattach-on-restart in handlePtyExit, just reconnects to the same
// permanently stuck session forever. Confirmed directly: stopping that one
// dead session and dispatching a fresh `claude --bg` for the same cwd
// picked up a valid, working session immediately - the saved credentials
// themselves were fine, only that one already-running session was wedged.
const LOGIN_EXPIRED_RE = /Login expired|Not logged in.*Run \/login/is;
const LOGIN_EXPIRED_PEEK_MS = 1500;

// Diagnosed live, 2026-08-22, a third and completely separate cause of a
// session looking permanently frozen: Claude Code CLI's own --continue
// shows an interactive "how do you want to resume this" prompt whenever
// the target session is old/large enough ("This session is 2d 1h old and
// 127.2k tokens... We recommend resuming from a summary", with a 1/2/3
// menu and "Enter to confirm - Esc to cancel") - confirmed via
// `claude agents --json --all` showing this exact agent's status as
// "waiting"/waitingFor:"dialog open" the whole time it looked stuck, and
// via a raw pty peek showing the literal menu text sitting unanswered.
// Agent Desktop's Chat View has no way to detect or answer an interactive
// menu like this (it isn't a normal assistant turn), so the session just
// sits there forever with no error text at all - arguably a worse dead
// end than the login-expiry case above, since nothing in the UI even
// hints at what's wrong. Confirmed live: sending "3" (Don't ask me again)
// then Enter resolves it immediately into a normal, healthy session -
// reused verbatim here rather than "1" (resume from summary) since that's
// the exact sequence already proven to work, and it should also suppress
// this same prompt on future resumes of this session.
const RESUME_DIALOG_RE = /Resume from summary \(recommended\)/i;
const RESUME_DIALOG_PEEK_MS = 1500;

// Auto-registers every freshly-dispatched agent with Claude Code's Remote
// Control (claude.ai/code, the mobile app) - requested directly by the owner
// (2026-09-04) after tracing why his agents never showed up remotely.
// Root cause: this app always runs agents as `claude --bg` (see
// dispatchBackgroundAgent above), and the `remoteControlAtStartup: true`
// user setting (ensureRemoteControlEnabled() in this file) only auto-
// connects INTERACTIVE sessions - `claude --help` is explicit that
// `--remote-control` itself "start[s] an interactive session with Remote
// Control enabled". A background agent never gets that automatic
// connection no matter what the setting says. The one-time manual
// `/remote-control` run per agent on 2026-08-23 proved a bg session CAN
// still register if you run the command inside it - it just isn't
// automatic, and that manual registration is tied to the live process, so
// it was lost the moment each agent's bg session ended. This closes the
// gap by running the same command, and answering its own confirm prompt,
// right after every FRESH dispatch (see findOrDispatchBackgroundAgent's
// freshlyDispatched flag) - not on a reattach to a bg agent that's still
// alive, since that one already went through this exact registration when
// IT was first dispatched.
const REMOTE_CONTROL_REGISTER_WAIT_MS = 2500;
const REMOTE_CONTROL_CONFIRM_RE = /Enable Remote Control/i;
// Live-verified (2026-09-04, via `claude logs` on a real freshly-dispatched
// bg agent): selecting "1. Enable Remote Control" doesn't return straight
// to a normal session - it shows a follow-up summary panel first ("Remote
// Control" heading, the session's claude.ai/code URL, Disconnect/QR-code
// options, a highlighted "â¯ Continue") that itself needs one more Enter to
// dismiss. Without answering this too, the session sits there permanently
// (`claude agents --json` showed status "waiting"/waitingFor:"dialog open"
// forever) - confirmed live that a single extra Enter is exactly what
// clears it, same as every other menu here defaults to its highlighted
// option.
const REMOTE_CONTROL_SUCCESS_RE = /This session is available in the Claude mobile app/i;

// Deliberately best-effort and silent: this is plumbing, not something the
// user needs to see happen, and an agent that fails to register should
// just stay local-only - exactly the pre-existing behavior - rather than
// this ever blocking or breaking a real chat session opening. Uses its own
// private onData listener rather than the permanent one (attached later in
// startTerminalSession) specifically so its own "/remote-control" echo and
// the confirm-menu redraw never reach the renderer/Chat View - purely
// internal, same spirit as the login/resume-dialog peeks right above it.
async function registerRemoteControl(proc) {
  try {
    let buffer = "";
    const disposable = proc.onData((d) => {
      buffer += d;
    });
    // Text and Enter as two separately-timed writes, not one combined write -
    // the same pattern submitToAgent() in renderer.js uses for every real
    // chat message (text, then a staggered "\r"), and for the same reason:
    // sending them together can land before the CLI is actually reading
    // input yet.
    proc.write("/remote-control");
    await new Promise((resolve) => setTimeout(resolve, 300));
    proc.write("\r");
    await new Promise((resolve) => setTimeout(resolve, REMOTE_CONTROL_REGISTER_WAIT_MS));
    if (REMOTE_CONTROL_CONFIRM_RE.test(stripTerminalCodes(buffer))) {
      // "1. Enable Remote Control" / "2. Never mind" - same write-key,
      // wait, write-Enter sequence already proven to work against the
      // RESUME_DIALOG_RE menu above, just selecting option 1 instead of 3.
      proc.write("1");
      await new Promise((resolve) => setTimeout(resolve, 300));
      proc.write("\r");
      await new Promise((resolve) => setTimeout(resolve, REMOTE_CONTROL_REGISTER_WAIT_MS));
    }
    // See REMOTE_CONTROL_SUCCESS_RE above - the post-enable summary panel
    // needs its own dismiss. `buffer` has kept accumulating everything
    // since the very first write, so it already contains this panel's text
    // if it appeared during either wait above.
    if (REMOTE_CONTROL_SUCCESS_RE.test(stripTerminalCodes(buffer))) {
      proc.write("\r");
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    disposable.dispose();
  } catch (e) {
    /* best-effort - see comment above */
  }
}

// Diagnosed live, 2026-08-21, the actual cause of messages appearing "sent"
// but never going anywhere: `output` here is captured straight off a real
// ConPTY - it's genuinely a terminal stream, not plain text, and comes
// full of terminal control codes (color/cursor-position/clear-screen CSI
// sequences, OSC window-title sequences, per-line erase-to-end-of-line
// redraw artifacts). dispatchBackgroundAgent()'s own id-extraction regex
// and listBackgroundAgents()'s JSON.parse() were both written and tested
// against clean text and silently broke once the real CLI's output
// started actually carrying these codes - dispatch regex fails closed
// (throws "Could not parse..."), so the subsequent attach that would give
// the user a live, working session never happens; JSON.parse() fails
// closed even more silently the OTHER way, via listBackgroundAgents()'s
// own catch-and-return-[] - meaning every open silently failed to find the
// agent it just dispatched, then dispatched ANOTHER new one instead of
// reusing it. Confirmed directly against a real captured multi-KB listing
// output: stripping these two families (OSC first, since an OSC sequence
// can itself contain characters a CSI-only strip would misparse) recovers
// clean, valid JSON every time. Centralized here (not at each call site)
// so every caller - present and future - gets clean text automatically.
// 2026-10-02: is a Claude Code permission dialog ("Do you want to proceed?" ... "Esc to cancel")
// the last thing on this agent's screen? Read from the terminal data main already receives, so no
// extra process or polling. Only known for agents with an attached session (a tab opened this run).
// Used for the red "blocked" sidebar badge and by the forced-checkpoint guard's reasoning.
const DIALOG_RE = /Do you want to proceed\?[\s\S]*Esc to cancel/;
const dialogTails = new Map(); // agentPath -> last ~1500 printable chars
function trackDialog(agentPath, data) {
  const clean = stripTerminalCodes(String(data));
  const tail = ((dialogTails.get(agentPath) || "") + clean).slice(-1500);
  dialogTails.set(agentPath, tail);
  dialogLongTails.set(agentPath, approvalScreen.appendLong(dialogLongTails.get(agentPath), clean)); // v1.152.3: 8000 chars for long prompts
}
const approvalScreen = require("./approvalScreen");
const dialogLongTails = new Map(); // agentPath -> last ~8000 printable chars (long chained / heredoc prompts do not fit the 1500)
// v1.65.0: broader than DIALOG_RE (which drives the red badge): any screen that looks like a prompt
// waiting for an answer. Used only to gate typing/Enter into a session.
const deliveryScreen = require("./deliveryScreen"); // v1.69.4: screen classifiers (dialog / queued / unsent box), tested on real CLI captures
function promptLikelyOpen(agentPath) {
  if (dialogOpenFor(agentPath)) return true;
  if (approvalScreen.likelyOpen({ dialogOpen: false, shortWaiting: false, pending: approvalPending.has(agentPath), long: dialogLongTails.get(agentPath) })) return true; // v1.152.3: the daemon says blocked AND the longer screen text ends in a dialog
  const tail = dialogTails.get(agentPath) || "";
  return deliveryScreen.promptWaiting(tail) || deliveryScreen.isDialog(tail, ""); // v1.69.4: also matches when cursor moves ate the spaces ("Doyouwanttoproceed")
}
function dialogOpenFor(agentPath) {
  if (!ptySessions.get(agentPath) || !ptySessions.get(agentPath).proc) return false;
  const tail = dialogTails.get(agentPath) || "";
  return DIALOG_RE.test(tail.slice(-900));
}

function stripTerminalCodes(s) {
  return s
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "") // OSC (window title, etc.)
    .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, ""); // CSI (color/cursor/clear/erase)
}

async function runClaudeCommandOnce(shell, args, options) {
  const proc = await spawnPtyWithRetry(shell, args, {
    name: "xterm-color",
    cols: 240,
    rows: 50,
    // node-pty's native binding turns an explicit `cwd: undefined` into
    // a real invalid path rather than defaulting sanely - confirmed
    // directly: callers that don't care about cwd (listing/stopping,
    // as opposed to dispatching) hit "Cannot create process, error
    // code: 267" (Windows ERROR_DIRECTORY) every time without this.
    cwd: options.cwd || process.cwd(),
    env: options.env,
  });
  // options.timeoutMs (opt-in, 2026-09-24): without it a CLI call that never
  // exits blocks its caller forever. Seen live right after a Claude Code
  // update: the sweep's `claude --bg` dispatches were spawned before the
  // CLI's daemon came back, never exited, and ensureAllAgentsBackgrounded()
  // sat on them - so no agent was relaunched and Software Engineering never
  // answered. Opt-in because npm installs legitimately run for minutes.
  //
  // options.abortPattern (opt-in, v1.54.0): a RegExp checked against the
  // output as it streams. On a match the pty is killed at once and the call
  // rejects with err.aborted = true and err.abortOutput, instead of waiting
  // for the process to exit or for timeoutMs. Built for Claude Code's
  // workspace-trust prompt, which under a pty waits for a keypress forever
  // (see workspaceTrust.js) - but generic, for any interactive prompt a
  // one-shot call must never sit on. The pattern is tested against the text
  // with terminal codes and ALL whitespace removed (ConPTY can draw a space
  // as a cursor move), so write it with \s* between words.
  return new Promise((resolve, reject) => {
    let output = "";
    let timer = null;
    let settled = false;
    const abortMatches = () => {
      if (!options.abortPattern) return false;
      const tail = output.length > 8000 ? output.slice(-8000) : output;
      return options.abortPattern.test(stripTerminalCodes(tail).replace(/\s+/g, ""));
    };
    const abortError = () => {
      const err = new Error(`claude ${args.join(" ")} aborted: output matched ${options.abortPattern}`);
      err.aborted = true;
      err.abortOutput = stripTerminalCodes(output);
      return err;
    };
    if (options.timeoutMs) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          proc.kill();
        } catch (e) {
          /* already gone */
        }
        const err = new Error(`claude ${args.join(" ")} timed out after ${options.timeoutMs}ms`);
        err.timedOut = true;
        reject(err);
      }, options.timeoutMs);
    }
    proc.onData((data) => {
      output += data;
      if (settled || !abortMatches()) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try {
        proc.kill();
      } catch (e) {
        /* already gone */
      }
      reject(abortError());
    });
    proc.onExit(() => {
      if (timer) clearTimeout(timer);
      // v1.59.2: release the pty even on a normal exit. With the winpty
      // backend (useConpty: false) the child exiting does NOT end its
      // winpty-agent.exe + conhost.exe; only closing the pty does. Every
      // one-shot call (the once-a-minute `claude agents` poll among them)
      // leaked a pair - 451 pairs / ~900 processes in 8 h on 2026-09-25,
      // cleared only by an app restart - and the owner saw the PC stalling.
      setImmediate(() => {
        try {
          proc.kill();
        } catch (e) {
          /* already gone */
        }
      });
      if (settled) return;
      settled = true;
      // The plain-shell form of a prompt (e.g. "Workspace not trusted ...")
      // prints and exits rather than waiting - still an abort, not output.
      if (abortMatches()) {
        reject(abortError());
        return;
      }
      resolve(stripTerminalCodes(output));
    });
  });
}

// Confirmed live, 2026-08-22: even with the updater-race fix above in
// place (DISABLE_AUTOUPDATER=1 genuinely active - checked the running
// process's own start time against this file's edit time to be sure), the
// exact same "is not recognized" text still recurred once, with the npm-
// global install's files completely unchanged before and after - no
// update swap in progress at the time. So the updater is a real, fixed
// cause of this symptom, but evidently not the only possible one; nothing
// else here has been caught as clearly as that one was. The previous
// 5-attempt/500ms budget (~2.5s) is what actually ran out here, per the
// user's own report of the failure appearing after "~2s" - raising this
// is a deliberately root-cause-agnostic hedge: whatever transient
// condition is briefly making a genuinely-present file unresolvable,
// giving it several more seconds to clear resolves it without needing to
// have pinned down every possible cause first.
// Log path for logCmdNotRecognized() below - deliberately NOT one of the
// "remove after the bug's confirmed fixed" temporary logs this file's own
// history mentions elsewhere. This failure class has now recurred (2026-08-
// 23, live, on the owner's real machine) despite two earlier rounds that each
// looked like the real fix at the time (DISABLE_AUTOUPDATER, then the
// 5->12 attempt widening) - clear sign the root cause isn't actually
// understood yet, just mitigated. Keeping this logging permanently means
// the NEXT occurrence has real evidence to diagnose from instead of
// starting over from a screenshot and a guess.
const CMD_NOT_RECOGNIZED_LOG_PATH = path.join(app.getPath("userData"), "cmd-not-recognized.log");

function logCmdNotRecognized(attemptNum, shell) {
  try {
    let npmClaudeExists = "unknown";
    try {
      npmClaudeExists = String(fs.existsSync(shell));
    } catch (e) {}
    const line = `${new Date().toISOString()} attempt=${attemptNum} shell=${shell} existsOnDisk=${npmClaudeExists}\n`;
    fs.appendFileSync(CMD_NOT_RECOGNIZED_LOG_PATH, line);
  } catch (e) {
    // Logging itself must never be why a real attempt fails.
  }
}

// Widened again 2026-08-23 (12x700ms=8.4s -> 20x900ms=18s) after the owner hit
// this exact hard failure live - "is not recognized" persisted across
// EVERY one of the previous 12 attempts, a full 8.4 seconds, meaning
// whatever transient condition this is can outlast that budget. Checked
// directly afterward: the npm-global install files were untouched for 21+
// hours (ruling out an in-progress auto-updater swap for THIS specific
// occurrence, despite that being the confirmed cause of an earlier round of
// this same symptom) and 8 back-to-back plain invocations of claude.cmd all
// succeeded normally minutes later - so whatever this was had already
// cleared by the time it could be inspected, consistent with something
// transient but NOT necessarily the same transient cause as before. Rather
// than chase an already-cleared window further, widened the budget (a
// blunt but proven-effective hedge for this exact failure class) and added
// logCmdNotRecognized() above so a future occurrence leaves real evidence -
// specifically, whether the file existed on disk at the moment of failure -
// instead of requiring another live-reproduction hunt.
async function runClaudeCommand(shell, args, options, attempts = 20, delayMs = 900) {
  for (let i = 0; i < attempts; i++) {
    const output = await runClaudeCommandOnce(shell, args, options);
    if (!CMD_NOT_RECOGNIZED_RE.test(output)) {
      return output;
    }
    logCmdNotRecognized(i, shell);
    if (i === attempts - 1) {
      return output;
    }
    await new Promise((resolve) => setTimeout(resolve, delayMs));
  }
}

const CLAUDE_CLI_TIMEOUT_MS = 90 * 1000; // see runClaudeCommandOnce's timeoutMs

// `claude stop` is always a small, bounded operation (unlike `--version` or
// `install -g`, which legitimately run for minutes - that's why
// runClaudeCommandOnce's timeoutMs is opt-in in general), so every caller
// needs the same protection. Routing all of them through one wrapper means
// a future new `stop` call site gets timeoutMs for free instead of relying
// on whoever adds it remembering to copy it - the exact way this gap
// happened twice already (2026-09-24, then again 2026-09-27, both times a
// hung `claude stop`/`--bg` left an agent unreachable with no clean
// recovery). `opts` lets a caller override or add anything runClaudeCommand
// accepts; timeoutMs specifically defaults but can still be overridden.
function stopClaudeAgent(shell, agentId, spawnEnv, opts = {}) {
  return runClaudeCommand(shell, ["stop", agentId], {
    env: spawnEnv,
    timeoutMs: CLAUDE_CLI_TIMEOUT_MS,
    ...opts,
  });
}

// v1.61.9: read the agent list through plain pipes, NOT a pty. Root cause of
// the 2026-09-29 dispatch storm: this used to run `claude agents --json --all`
// inside a winpty terminal, which hands back a repainted SCREEN (cursor moves,
// line erases, scrolled rows), not the JSON text - and the bigger the list grew
// (110 KB by then) the more scrambled it came back. A scrambled read parsed as
// "nobody alive", the sweep relaunched every agent, the list grew, the next read
// was worse. Pipes give the exact bytes. Unknown (error/timeout/garbage) is
// thrown, never returned as [] ("none alive").
const AGENT_LIST_TTL_MS = 8 * 1000; // one sweep asks ~20 times; one real listing is enough
let agentListCache = { at: 0, agents: null, inflight: null };
function listBackgroundAgents(shell, spawnEnv, opts = {}) {
  if (!opts.fresh) {
    if (agentListCache.agents && Date.now() - agentListCache.at < AGENT_LIST_TTL_MS) return Promise.resolve(agentListCache.agents);
    if (agentListCache.inflight) return agentListCache.inflight;
  }
  const run = new Promise((resolve, reject) => {
    const viaCmd = /[.](cmd|bat)$/i.test(shell);
    const file = viaCmd ? process.env.ComSpec || "cmd.exe" : shell;
    const args = viaCmd ? ["/d", "/s", "/c", `"${shell}" agents --json --all`] : ["agents", "--json", "--all"];
    execFile(
      file,
      args,
      { env: spawnEnv, timeout: CLAUDE_CLI_TIMEOUT_MS, windowsHide: true, maxBuffer: 256 * 1024 * 1024, windowsVerbatimArguments: viaCmd },
      (err, stdout) => {
        if (err) {
          if (err.killed) err.timedOut = true;
          return reject(err);
        }
        try {
          const text = String(stdout);
          const start = text.indexOf("[");
          const end = text.lastIndexOf("]");
          const parsed = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
          if (!Array.isArray(parsed)) throw new Error("claude agents --json did not return a list");
          agentCacheSet(parsed);
          resolve(parsed);
        } catch (e) {
          reject(e);
        }
      }
    );
  });
  agentListCache.inflight = run;
  const clear = () => { if (agentListCache.inflight === run) agentListCache.inflight = null; };
  run.then(clear, clear);
  return run;
}
function agentCacheSet(agents) {
  agentListCache.at = Date.now();
  agentListCache.agents = agents;
}

// A background agent still has a "pid" field for as long as its OS process
// is alive, regardless of its turn-by-turn state (idle/blocked/done are all
// still-running states between turns - only stopped/failed entries drop the
// pid field). Checking for pid presence is more robust than enumerating
// state strings, which Anthropic could add more of later.
async function findAliveBackgroundAgent(shell, spawnEnv, sessionCwd, opts = {}) {
  const agents = await listBackgroundAgents(shell, spawnEnv, opts);
  const target = path.resolve(sessionCwd);
  const live = agents.filter((a) => a.kind === "background" && a.pid && path.resolve(a.cwd || "") === target);
  // v1.96.0 wake-agent caller tracing: record a found session only when it is the ONLY live one in this folder, so a second
  // `claude --bg` someone starts in the COO's / Security's folder is never adopted as a wake caller (re-review 2, B2-R2).
  if (live.length === 1) wakeNoteSession(sessionCwd, live[0].id);
  return live[0];
}

// v1.190.0 ONE COPY PER AGENT (src/agentChannel.js liveForeignOwner): never start or feed a second copy of an agent while a copy Agent
// Desktop does not run (a Claude desktop app chat in the agent folder) is busy or is the recently active owner. The user's explicit
// "take over" (a click in the agent's tab) allows exactly the chats seen at that moment, until he types in one of them again.
const takenOver = new Map(); // dispatchKey -> Map(foreign sessionId -> ms of the take over)
function ownerDirs() {
  const e = process.env;
  const test = testMode.TEST_MODE; // a test instance never reads the live registry
  return {
    sessionsDir: e.AGENT_DESKTOP_SESSIONS_DIR || (test ? path.join(app.getPath("userData"), "fake-sessions") : path.join(require("os").homedir(), ".claude", "sessions")),
    ownerDir: e.AGENT_DESKTOP_SESSION_OWNER_DIR || (test ? path.join(app.getPath("userData"), "fake-session-owner") : path.join(require("os").homedir(), ".claude", "session_owner")),
  };
}
function adPtyPids() {
  const out = [];
  try { for (const s of ptySessions.values()) if (s && s.proc && s.proc.pid) out.push(s.proc.pid); } catch (e) { /* not set up yet */ }
  return out;
}
// Agent Desktop's own copies in a listing: `claude agents --json --all` also lists the outside chats (kind "interactive", same pid
// and sessionId) and old pid-less jobs, and neither may pass for ours (take over then allowed nobody)
function adCopiesOf(sessionCwd, list) {
  const target = path.resolve(sessionCwd);
  return (list || []).filter((a) => a && a.kind === "background" && a.pid && path.resolve(a.cwd || "") === target);
}
// synchronous: uses the last agent listing to recognise Agent Desktop's own background copies
// registryMaxAgeMs (2026-12-11): only the 30 s keep-going sweeps pass it, so one read of the session registry serves all agents of a sweep
// (was one read of every registry file per agent, twice per sweep, on the main thread). Every decision to start, stop or deliver reads fresh.
function foreignOwnerNow(sessionCwd, copies, registryMaxAgeMs) {
  try {
    const agentPath = path.dirname(path.resolve(sessionCwd));
    const known = adCopiesOf(sessionCwd, copies || agentListCache.agents);
    const all = require("./agentChannel").liveForeignOwners(agentPath, { ...ownerDirs(), adCopies: known, adPids: adPtyPids(), registryMaxAgeMs: registryMaxAgeMs || 0 });
    const allow = takenOver.get(dispatchKey(sessionCwd));
    return all.find((o) => { const at = allow && allow.get(o.sessionId); return !at || o.humanAt > at; }) || null;
  } catch (e) {
    logStuckWatchdog(`one-copy: check failed for ${sessionCwd}: ${e.message}`);
    return null;
  }
}
// asynchronous: lists the background copies first, but only when the registry shows a candidate at all
async function foreignOwnerFor(shell, spawnEnv, sessionCwd, opts = {}) {
  if (!foreignOwnerNow(sessionCwd, [])) return null;
  let copies = [];
  try { copies = await listLiveCopies(shell, spawnEnv, sessionCwd, opts); } catch (e) { copies = null; }
  return foreignOwnerNow(sessionCwd, copies || undefined);
}
function foreignOwnerForCwd(sessionCwd) {
  const s = dupSpawn();
  return foreignOwnerFor(s.shell, s.spawnEnv, sessionCwd);
}
const FOREIGN_TAG = "ONE-COPY";
function foreignOwnerMessage(sessionCwd, o) {
  if (o.why === "unknown") return `${FOREIGN_TAG}: cannot yet check whether ${path.basename(path.dirname(sessionCwd))} is live elsewhere (the disk is slow). Nothing was started or sent. Try again in a moment.`;
  const where = o.entrypoint === "claude-desktop" ? "a Claude desktop app chat" : "a Claude session outside Agent Desktop";
  return `${FOREIGN_TAG}: ${path.basename(path.dirname(sessionCwd))} is already live in ${where}${o.name ? ' "' + o.name + '"' : ""} (${o.why === "busy" ? "working" : o.why === "lease" ? "it is the pinned owner and still open" : "used in the last 30 minutes"}). Nothing was started or sent. Open this agent's tab and choose Take over to use it here.`;
}
function foreignOwnerError(sessionCwd, o) {
  const err = new Error(foreignOwnerMessage(sessionCwd, o));
  err.foreignOwner = o;
  return err;
}
async function refuseIfForeignOwner(shell, spawnEnv, sessionCwd, what) {
  const o = await foreignOwnerFor(shell, spawnEnv, sessionCwd, { fresh: true });
  if (!o) return;
  logStuckWatchdog(`one-copy: ${path.basename(path.dirname(sessionCwd))} ${what} REFUSED - live elsewhere (${o.entrypoint || "?"} pid ${o.pid}, ${o.why})`);
  throw foreignOwnerError(sessionCwd, o);
}
const knownAgentPath = (p) => { try { return listAgents().some((a) => a.path === p); } catch (e) { return false; } };
ipcMain.handle("foreign-owner-check", async (event, { agentPath }) => {
  if (!knownAgentPath(agentPath)) return null;
  const cwd = sessionCwdFor(agentPath);
  const o = await foreignOwnerForCwd(cwd);
  return o ? { entrypoint: o.entrypoint, name: o.name, why: o.why, message: foreignOwnerMessage(cwd, o) } : null;
});
ipcMain.handle("foreign-owner-take-over", (event, { agentPath }) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents || !knownAgentPath(agentPath)) return false;
  const cwd = sessionCwdFor(agentPath);
  const k = dispatchKey(cwd);
  const allow = takenOver.get(k) || new Map();
  const all = require("./agentChannel").liveForeignOwners(agentPath, { ...ownerDirs(), adCopies: adCopiesOf(cwd, agentListCache.agents), adPids: adPtyPids() });
  for (const o of all) if (o.why !== "unknown") allow.set(o.sessionId, Date.now()); // "unknown" clears itself; allowing it would switch the guard off for later slow reads
  takenOver.set(k, allow);
  logStuckWatchdog(`one-copy: the user chose TAKE OVER for ${path.basename(agentPath)} (${all.length} outside chat(s))`);
  return true;
});

// Dispatches a fresh background agent for this cwd and returns its id.
// --continue is passed whenever a prior session exists, same condition
// hasPriorSession() already used for the old direct-spawn path - --bg
// --continue with no prompt dispatches idle, "send a prompt to start",
// which matches this app's own "reopen an agent to an empty, ready-to-type
// box" UX exactly (confirmed directly before writing this).
//
// opts (all optional, used by the Chats panel's switch / new-conversation
// actions - see the "conversation-*" IPC handlers below):
//   resumeSessionId - resume this exact past conversation (`--bg --resume <id>`)
//                     instead of the most-recent one `--continue` would pick.
//   forceFresh      - start a brand-new conversation (`--bg`, no --continue)
//                     even though prior sessions exist for this cwd.
// v1.54.4 (2026-09-25): duplicate-dispatch guard. Seen live at 03:06: a
// planned context reset dispatched a fresh `--bg` for System Optimization,
// and 3 s later the keep-alive sweep - whose `claude agents` listing did not
// show the new process yet - dispatched a SECOND one for the same folder. Two
// live copies of one agent left the app showing it "not running" and the owner's
// messages undelivered. Every dispatch stamps its cwd here, and the sweep
// leaves alone any agent something else dispatched within the grace window.
const DISPATCH_GRACE_MS = 90 * 1000;
const lastDispatchAt = new Map(); // path.resolve(sessionCwd).toLowerCase() -> ms
function dispatchKey(sessionCwd) {
  return path.resolve(sessionCwd).toLowerCase();
}
// v1.141.1 per-agent reset lock (src/resetGuard.js); used by switchConversationImpl, dispatchedRecently and keepgoing-attach
const { pendingMcpApproval } = require("./approvalHold");
const resetGuard = require("./resetGuard");
const resetLock = resetGuard.create();
const resetAgentPaths = new Map(); // dispatchKey -> agent path (original case, as ptySessions / keep-going use it)
function resetBusy(sessionCwd) { return resetLock.isBusy(dispatchKey(sessionCwd)); }
function resetRunning(sessionCwd) { return resetLock.isRunning(dispatchKey(sessionCwd)); }
function resetBusyAgentPaths() { return resetLock.busyKeys().map((k) => resetAgentPaths.get(k)).filter(Boolean); }
// v1.66.1: starts that are queued or running (the limiter can hold a start for minutes), per agent.
const startsInFlight = new Map(); // dispatchKey -> { p: Promise<id>, urgent }
function dispatchedRecently(sessionCwd) {
  const k = dispatchKey(sessionCwd);
  if (startsInFlight.has(k)) return true;
  if (resetLock.isBusy(k)) return true; // v1.141.1: a reset is stopping the old copy / starting the new one
  const at = lastDispatchAt.get(k);
  return !!at && Date.now() - at < DISPATCH_GRACE_MS;
}

// The same agent is never started twice at once: a second plain start (sweep, reattach) joins the one already
// queued/running. A forced-fresh / resume start, or an urgent one over a queued non-urgent start, goes ahead
// (the queued one re-checks that the agent is not up yet once its slot is granted).
function dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, opts = {}) {
  if (startupCliPromise) { // v1.204.2 (QA FAIL 2): never start a CLI while the start-up install swaps its files
    return startupCliPromise.catch(() => {}).then(() => dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, opts));
  }
  const k = dispatchKey(sessionCwd);
  const plain = !opts.forceFresh && !opts.resumeSessionId;
  const cur = startsInFlight.get(k);
  if (cur && plain && (cur.urgent || !opts.urgent)) return cur.p;
  const entry = { urgent: !!opts.urgent };
  entry.p = dispatchBackgroundAgentImpl(shell, spawnEnv, sessionCwd, opts).finally(() => {
    if (startsInFlight.get(k) === entry) startsInFlight.delete(k);
  });
  startsInFlight.set(k, entry);
  return entry.p;
}

// v1.69.5: every dispatched session is pinned to a model. With no --model the CLI picked Haiku, which runs in
// permission mode "default" (not "auto"): its first Read/Glob waited for an approval nobody could see in a headless
// agent (job state: needs "approve Read"), and the owner's messages queued behind it ("Not confirmed" for 20+ min).
// Default is Sonnet for everything; <userData>gent-model.json {"default":"sonnet","agents":{"<folder name>":"opus"}}
// overrides it. Haiku is never used unless a file entry names it explicitly.
function pinnedModelFor(sessionCwd) {
  try {
    const cfg = readJsonFile(path.join(app.getPath("userData"), "agent-model.json"));
    const agent = path.basename(path.dirname(sessionCwd));
    return String((cfg.agents && cfg.agents[agent]) || cfg.default || "sonnet");
  } catch (_) {
    return "sonnet";
  }
}

// v1.158.0: effort level per agent (same file as the model); "default" means no --effort flag.
function pinnedEffortFor(sessionCwd) {
  try {
    const cfg = readJsonFile(path.join(app.getPath("userData"), "agent-model.json"));
    return require("./agentModel").effortFor(cfg, path.basename(path.dirname(sessionCwd)));
  } catch (_) {
    return "default";
  }
}

// v1.96.0 wake-agent: remember the bg ids of the COO / Security sessions this app dispatched or found, so a wake request
// can be traced (by process ancestry) to one of them. No-op for every other folder, in demo mode, or if the module fails.
function wakeNoteSession(sessionCwd, id) {
  if (demo.ON || !id) return;
  try { require("./wakeAgentMain").noteSession({ workspace: AGENTS_ROOT, sessionCwd, id: String(id) }); } catch (e) {}
}

async function dispatchBackgroundAgentImpl(shell, spawnEnv, sessionCwd, opts = {}) {
  let args;
  if (opts.resumeSessionId) {
    args = ["--bg", "--resume", opts.resumeSessionId];
  } else if (opts.forceFresh) {
    args = ["--bg"];
    // v1.62.0: the fresh session can be started WITH its first message (verified: `claude --bg "<prompt>"`
    // processes the prompt as the first turn with nothing attached). Used by the handoff flow so the
    // resume message does not wait for the owner to open the agent's tab. Single line, no double quotes.
    if (opts.initialPrompt) args.push(String(opts.initialPrompt).replace(/\s*[\r\n]+\s*/g, " ").replace(/"/g, "'"));
  } else {
    args = hasPriorSession(sessionCwd) ? ["--bg", "--continue"] : ["--bg"];
  }
  args.splice(1, 0, "--model", pinnedModelFor(sessionCwd)); // after --bg, before the prompt/resume args
  const pinnedEffort = pinnedEffortFor(sessionCwd);
  if (pinnedEffort !== "default") args.splice(3, 0, "--effort", pinnedEffort);
  // v1.205.2: the agent's own folder (one level above its cwd) is readable without a prompt; see ownFolderAccess.js.
  if (!demo.ON) require("./ownFolderAccess").ensureOwnFolderAccess(sessionCwd, AGENTS_ROOT);
  // Every `claude --bg` in this app goes through here (the sweep, opening a
  // chat, resume-after-pause, conversation switch, login recovery), so this is
  // the one place the workspace-trust prompt is caught - see workspaceTrust.js
  // and the untrusted-agents registry below. A match kills the pty at once
  // (no 90 s timeout) and rejects with err.untrusted = true.
  let output;
  try {
    // v1.66.0: start limiter (max 3 starts in flight, 4 s apart, holds while the CPU guard says overloaded).
    // opts.urgent = one explicit user action (or a reconnect): never queued behind the crowd.
    output = await cpuGuard.limiter.run(
      async () => {
        // A start that waited in the queue may have been overtaken (a tab open, another path): never start a second copy.
        if (!opts.urgent && !opts.forceFresh && !opts.resumeSessionId) {
          const up = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd, { fresh: true }).catch(() => null);
          if (up && up.id) return { existingId: up.id };
        }
        await refuseIfForeignOwner(shell, spawnEnv, sessionCwd, "start"); // v1.190.0: urgent, fresh and resume starts too
        lastDispatchAt.set(dispatchKey(sessionCwd), Date.now()); // stamped when the start really begins, not when it was queued
        return runClaudeCommand(shell, args, {
          cwd: sessionCwd,
          env: spawnEnv,
          timeoutMs: CLAUDE_CLI_TIMEOUT_MS,
          abortPattern: workspaceTrust.TRUST_PROMPT_RE,
        });
      },
      { label: path.basename(path.dirname(sessionCwd)), urgent: !!opts.urgent }
    );
    if (output && output.existingId) return output.existingId;
  } catch (e) {
    if (e.aborted) {
      const err = new Error(
        `workspace not trusted: ${sessionCwd} - Claude Code wants its trust prompt accepted once before it will run this agent`
      );
      err.untrusted = true;
      err.sessionCwd = sessionCwd;
      noteAgentUntrusted(sessionCwd);
      throw err;
    }
    throw e;
  }
  // Real dispatch output (confirmed byte-for-byte via a live test dispatch):
  // "backgrounded \xC2\xB7 5467abbc (idle ...)" - a single U+00B7 MIDDLE DOT,
  // not a literal "." or multiple dots.
  const match = output.match(/backgrounded\s*·\s*([a-f0-9]+)/i);
  if (!match) {
    throw new Error("Could not parse background agent id from dispatch output: " + output);
  }
  // A clean dispatch proves the folder is trusted now (the button below, or
  // the owner accepting the prompt in a terminal himself).
  clearAgentUntrusted(sessionCwd);
  // Stamp again on completion: the grace window runs from when the process
  // exists, not from when a possibly slow dispatch call began.
  lastDispatchAt.set(dispatchKey(sessionCwd), Date.now());
  wakeNoteSession(sessionCwd, match[1]); // v1.96.0 wake-agent caller tracing (this app's own dispatch)
  return match[1];
}

// --- Untrusted agents (v1.54.0) ---------------------------------------------
// Agents whose `claude --bg` hit Claude Code's workspace-trust prompt. Keyed by
// agent folder path. The renderer shows a banner listing them with a "Trust and
// start them" button, and the same message in an untrusted agent's own chat
// pane instead of a silent hang. Nothing here grants trust by itself - only
// the "trust-agent-folders" IPC (the owner's click) and create-agent do.
const untrustedAgents = new Map(); // agentPath -> { agentPath, displayName, sessionCwd, since }

function untrustedAgentsList() {
  return [...untrustedAgents.values()].sort((a, b) => a.displayName.localeCompare(b.displayName));
}

function sendUntrustedAgents() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.webContents.send("untrusted-agents", untrustedAgentsList());
    } catch (e) {}
  }
}

function noteAgentUntrusted(sessionCwd) {
  const agentPath = path.dirname(path.resolve(sessionCwd));
  if (untrustedAgents.has(agentPath)) return;
  const displayName = agentDisplayName(agentPath);
  untrustedAgents.set(agentPath, { agentPath, displayName, sessionCwd: path.resolve(sessionCwd), since: new Date().toISOString() });
  logStuckWatchdog(`untrusted: ${displayName} (${sessionCwd}) - Claude Code's workspace-trust prompt blocks it; waiting for the owner to trust it`);
  sendUntrustedAgents();
}

function clearAgentUntrusted(sessionCwd) {
  const agentPath = path.dirname(path.resolve(sessionCwd));
  if (!untrustedAgents.delete(agentPath)) return;
  logStuckWatchdog(`untrusted: cleared ${agentDisplayName(agentPath)} - it dispatched normally`);
  sendUntrustedAgents();
}

ipcMain.handle("get-untrusted-agents", () => untrustedAgentsList());

// the owner's "Trust and start them" click. The ONLY path besides create-agent that
// writes workspace trust. Accepts agent folder paths, but only ones that are
// both real agents under the agents root AND currently in the untrusted list -
// so a renderer bug cannot be used to trust an arbitrary folder.
ipcMain.handle("trust-agent-folders", async (event, { agentPaths } = {}) => {
  const requested = Array.isArray(agentPaths) ? agentPaths.map((p) => path.resolve(String(p))) : [];
  const root = path.resolve(AGENTS_ROOT);
  const targets = requested.filter((p) => path.dirname(p) === root && untrustedAgents.has(p));
  if (!targets.length) return { ok: false, error: "None of those agents are waiting for trust.", results: [] };

  const names = targets.map((p) => untrustedAgents.get(p).displayName);
  let trustResult;
  try {
    trustResult = workspaceTrust.markFoldersTrusted(targets.map((p) => sessionCwdFor(p)));
  } catch (e) {
    logStuckWatchdog(`untrusted: trusting ${names.join(", ")} FAILED: ${e.message}`);
    return { ok: false, error: e.message, results: [] };
  }
  logStuckWatchdog(
    `untrusted: the owner trusted ${names.join(", ")} - changed=${trustResult.changed.length} already=${trustResult.alreadyTrusted.length} ` +
      `verified=${trustResult.verified} backup=${trustResult.backupPath || "(no existing file)"}`
  );

  // Start them straight away with the same dispatch the sweep uses, one at a
  // time with the sweep's stagger. A successful dispatch clears the agent from
  // the untrusted list itself (clearAgentUntrusted, in dispatchBackgroundAgent).
  const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
  const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
  const results = [];
  for (let i = 0; i < targets.length; i++) {
    const agentPath = targets[i];
    const name = names[i];
    if (!testMode.liveAgentsPermitted()) {
      results.push({ agentPath, name, ok: false, error: "sandbox: live agents are off" });
      continue;
    }
    try {
      const found = await findOrDispatchBackgroundAgent(shell, spawnEnv, sessionCwdFor(agentPath));
      clearAgentUntrusted(sessionCwdFor(agentPath)); // also covers "was already alive"
      logStuckWatchdog(`untrusted: ${name} started after trust -> ${found.id}`);
      results.push({ agentPath, name, ok: true, id: found.id });
    } catch (e) {
      logStuckWatchdog(`untrusted: ${name} still failed after trust: ${e.message}`);
      results.push({ agentPath, name, ok: false, error: e.message, untrusted: !!e.untrusted });
    }
    if (i < targets.length - 1) await new Promise((resolve) => setTimeout(resolve, ENSURE_AGENTS_ALIVE_STAGGER_MS));
  }
  sendUntrustedAgents();
  return { ok: results.every((r) => r.ok), verified: trustResult.verified, backupPath: trustResult.backupPath, results };
});

// --- Always-on background agents (2026-09-20) ------------------------------
// the owner's requirement: agents must be able to reach each other via
// SendMessage/ListAgents even when one hasn't been opened in Agent Desktop
// for a day or two - a hard need for the planned COO agent, which will need
// to reach every other agent on its own initiative, not only ones with a
// chat tab already open. Confirmed cross-session messaging discovers a "bg"
// peer purely by whether a `claude --bg` process is currently running for
// that cwd - NOT by whether Agent Desktop has an attached pty/chat-view for
// it (~/.claude/daemon/pty-pids/*.pid and daemon.log's "bg spawned"/"bg
// settled" lines are written by the CLI's own shared daemon for every --bg
// dispatch, independent of any attach). So the fix is simply making sure
// every configured agent's `claude --bg` process is dispatched and stays
// alive - deliberately NOT also attaching an interactive pty
// (startTerminalSession's job, only when a chat tab is actually opened), so
// this stays cheap: one background CLI process per agent, no ConPTY/terminal
// overhead until the owner opens it.
//
// This does NOT extend the stuck-turn/halted-turn watchdogs above, which key
// off ptySessions (the attached view) specifically - that remains the
// documented limitation it always was for an agent whose tab was never
// opened this run.
//
// An "always keep everything alive" sweep would otherwise fight any
// deliberate stop (a runaway/looping agent, a project on hold, freeing up
// the machine for something heavy) - resurrecting it within one sweep
// interval, with delete-agent as the only escape. Fixed by the `paused` flag
// (agents.js setAgentPaused(), set via the "set-agent-paused" IPC handler
// above delete-agent): this sweep skips any agent with it set.
// v1.54.4 self-heal for the duplicate race above, in case one ever slips
// through: when one agent folder has more than one live background process,
// stop the extras that have never written a transcript (an empty copy holds
// no conversation, so stopping it loses nothing). A copy WITH a transcript is
// never touched - two real conversations are logged for a human instead.
// Skips a folder dispatched within the grace window (its new copy may not
// have written its first line yet).
// v1.135.0: duplicates WITH conversations can now be closed from the banner ("Close this copy", see the duplicate-copies IPC handlers below)
// and the OLD idle copy left behind by a planned handoff reset is closed automatically (src/duplicateCopies.js has the rules). Both paths stop
// a copy through stopClaudeAgent() - the same stop path the empty-duplicate cleanup uses - never by killing a process.
const dupCopies = require("./duplicateCopies");
// Sandbox only: with userData/fake-agent-copies.json present, the live-copy list and the stop come from that file, so duplicate-copy handling
// can be exercised without spending quota or touching any real session. Never active outside TEST_MODE.
function fakeCopiesFile() { return testMode.TEST_MODE ? path.join(app.getPath("userData"), "fake-agent-copies.json") : null; }
function readFakeCopies() {
  const f = fakeCopiesFile();
  if (!f || !fs.existsSync(f)) return null;
  try { const j = JSON.parse(fs.readFileSync(f, "utf-8").replace(/^﻿/, "")); return Array.isArray(j) ? j : []; } catch (e) { return []; }
}
async function listLiveCopies(shell, spawnEnv, sessionCwd, opts = {}) {
  const fake = readFakeCopies();
  const all = fake || (await listBackgroundAgents(shell, spawnEnv, opts));
  const target = path.resolve(sessionCwd);
  return all.filter((a) => a.kind === "background" && a.pid && path.resolve(a.cwd || "") === target);
}
async function stopCopy(shell, id, spawnEnv) {
  const fake = readFakeCopies();
  if (fake) { fs.writeFileSync(fakeCopiesFile(), JSON.stringify(fake.filter((a) => a.id !== id), null, 1)); return; }
  return stopClaudeAgent(shell, id, spawnEnv);
}
function copyRows(live, sessionCwd) {
  const projDir = path.join(app.getPath("home"), ".claude", "projects", encodeProjectPath(sessionCwd));
  return dupCopies.describeCopies(live, (a) => dupCopies.inspectTranscript(path.join(projDir, (a.sessionId || a.id) + ".jsonl")), Date.now());
}
// The copy the conversation pane is attached to right now (null = none; "?" = a restart/attach is in flight, so no copy may be auto-closed).
function attachedCopyId(agentPath) {
  const s = ptySessions.get(agentPath);
  if (!s) return null;
  if (s.starting) return "?";
  return s.agentId || null;
}
function dupConfig() { return dupCopies.readConfig(path.join(app.getPath("userData"), "duplicate-copies.json")); }

// v1.190.0: while the owner is alive outside Agent Desktop, a background copy of ours that is not the owner is stopped, but only after it was
// idle for 10 minutes with no background task and no sub-agent (anything unknown = keep). Decided twice, the second time on a fresh listing.
async function stopNonOwnerCopies(shell, spawnEnv, agent, sessionCwd, live) {
  const outsideOwns = (copies) => { const o = foreignOwnerNow(sessionCwd, copies); return !!o && o.owner === true; }; // only the guard's named owner
  if (!outsideOwns(live)) return live;
  const ch = require("./agentChannel");
  const decide = (copy) => {
    const dirs = ownerDirs();
    const entry = ch.readRegistry(dirs.sessionsDir).find((d) => (copy.sessionId && d.sessionId === copy.sessionId) || Number(d.pid) === Number(copy.pid));
    let subagents = null;
    try { subagents = countLiveSubagents(sessionCwd, undefined, undefined, undefined, undefined, copy.sessionId || ""); } catch (e) { subagents = null; }
    return ch.mayStopNonOwner({ copy, entry, ownerRecord: ch.readOwnerRecord(agent.path, dirs.ownerDir), row: copyRows([copy], sessionCwd)[0], subagents, lastHumanInputMs: lastHumanInputAt.get(agent.path), now: Date.now() });
  };
  const left = [];
  for (const copy of live) {
    if (!decide(copy).stop) { left.push(copy); continue; }
    const fresh = await listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true });
    const again = fresh.find((c) => c.id === copy.id);
    if (!again || !outsideOwns(fresh) || !decide(again).stop) { left.push(copy); continue; }
    try {
      await stopCopy(shell, copy.id, spawnEnv);
      logStuckWatchdog(`one-copy: ${agent.folderName} stopped idle non-owner copy ${copy.id} (the agent is live outside Agent Desktop)`);
    } catch (e) {
      left.push(copy);
      logStuckWatchdog(`one-copy: ${agent.folderName} stop ${copy.id} failed: ${e.message}`);
    }
  }
  return left;
}

async function stopEmptyDuplicateAgents(shell, spawnEnv, agentsToCheck) {
  for (const agent of agentsToCheck) {
    const sessionCwd = sessionCwdFor(agent.path);
    if (dispatchedRecently(sessionCwd)) continue;
    let live = await listLiveCopies(shell, spawnEnv, sessionCwd);
    if (live.length) live = await stopNonOwnerCopies(shell, spawnEnv, agent, sessionCwd, live).catch((e) => { logStuckWatchdog(`one-copy: ${agent.folderName} non-owner check failed: ${e.message}`); return live; });
    if (live.length < 2) { try { stuckEsc.setDuplicates(agent.path, agent.folderName, []); } catch (e) {} continue; }
    const projDir = path.join(app.getPath("home"), ".claude", "projects", encodeProjectPath(sessionCwd));
    const hasTranscript = (a) => {
      try {
        return fs.statSync(path.join(projDir, (a.sessionId || a.id) + ".jsonl")).size > 0;
      } catch (e) {
        return false;
      }
    };
    let real = live.filter(hasTranscript);
    const empty = live.filter((a) => !hasTranscript(a));
    // Keep at least one: if none has a transcript yet, keep the newest.
    if (!real.length) empty.sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0)).shift();
    for (const dup of empty) {
      try {
        await stopCopy(shell, dup.id, spawnEnv);
        logStuckWatchdog(`stopEmptyDuplicateAgents: ${agent.folderName} had ${live.length} live copies - stopped empty duplicate ${dup.id}`);
      } catch (e) {
        logStuckWatchdog(`stopEmptyDuplicateAgents: ${agent.folderName} stop ${dup.id} failed: ${e.message}`);
      }
    }
    // v1.135.0 auto rule: an idle OLD copy next to a NEWER copy that a planned handoff resume started.
    let copies = real.length > 1 ? copyRows(real, sessionCwd) : [];
    const cfg = dupConfig();
    if (cfg.autoClose && copies.length > 1) {
      const attachedId = attachedCopyId(agent.path);
      const plan = dupCopies.planAutoClose(copies, { idleMinutes: cfg.idleMinutes, now: Date.now(), attachedId });
      for (const id of plan.close) {
        try {
          // right before the stop: a FRESH list and transcript read; abort unless the same decision still holds
          const freshLive = await listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true });
          const freshPlan = dupCopies.planAutoClose(copyRows(freshLive, sessionCwd), { idleMinutes: cfg.idleMinutes, now: Date.now(), attachedId: attachedCopyId(agent.path) });
          if (!freshPlan.close.includes(id) || freshPlan.keep !== plan.keep) {
            logStuckWatchdog(`stopEmptyDuplicateAgents: ${agent.folderName} auto-close of ${id} ABORTED (state changed since the plan: ${freshPlan.reason})`);
            continue;
          }
          await stopCopy(shell, id, spawnEnv);
          logStuckWatchdog(`stopEmptyDuplicateAgents: AUTO-CLOSED old idle copy ${id} of ${agent.folderName} (${plan.reason}; kept ${plan.keep}; idle >= ${cfg.idleMinutes} min)`);
          real = real.filter((a) => a.id !== id);
        } catch (e) {
          logStuckWatchdog(`stopEmptyDuplicateAgents: ${agent.folderName} auto-close ${id} failed: ${e.message}`);
        }
      }
      if (plan.close.length) copies = real.length > 1 ? copyRows(real, sessionCwd) : [];
    }
    try { stuckEsc.setDuplicates(agent.path, agent.folderName, real.length > 1 ? real.map((a) => a.id) : [], copies); } catch (e) { /* surfacing only */ }
    if (real.length > 1) {
      logStuckWatchdog(`stopEmptyDuplicateAgents: ${agent.folderName} has ${real.length} live copies WITH conversations (${real.map((a) => a.id).join(", ")}) - left alone, needs a human`);
    }
  }
}

const ENSURE_AGENTS_ALIVE_INTERVAL_MS = 15 * 60 * 1000;
const SWEEP_MAX_DISPATCHES = 4; // a healthy sweep relaunches 0-2 agents; more means the liveness read is wrong
// OS-level count of Claude Code CLI processes (excludes the Claude Desktop app,
// which is also named Claude.exe). null = could not measure: fail-open, the per-sweep dispatch cap still applies.
function countCliClaudeProcesses() {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve(null);
    const ps = "@(Get-CimInstance Win32_Process | Where-Object { $_.Name -ieq 'claude.exe' -and $_.ExecutablePath -notmatch 'WindowsApps' }).Count";
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { windowsHide: true, timeout: 20000 }, (err, out) => {
      const n = parseInt(String(out || "").trim(), 10);
      resolve(err || Number.isNaN(n) ? null : n);
    });
  });
}
const ENSURE_AGENTS_ALIVE_STAGGER_MS = 2000; // don't launch every configured agent's CLI process in the same instant
// `progress` (optional) is the startup countdown's hook - see startupProgress.
// Returns { measured: true } only when it actually walked the agent list, so
// the caller can tell a real sweep from a skipped/failed one.
// v1.66.1: one sweep at a time. With starts queued behind a CPU hold a sweep can take minutes; the 15-min timer
// must not stack a second sweep on top of it.
let sweepRunning = false;
// v1.204.2: on every start the private Claude Code CLI is brought up to the latest npm version before agents are dispatched.
let startupCliUpdating = false;
let startupCliPromise = null; // QA FAIL 2: other start paths await this
function startupCliUpdate() {
  const p = startupCliUpdateImpl();
  startupCliPromise = p.finally(() => { if (startupCliPromise === p2) startupCliPromise = null; });
  const p2 = startupCliPromise;
  return startupCliPromise;
}
async function startupCliUpdateImpl() {
  startupCliUpdating = true;
  try {
    return await updateCliAtStart({
      testMode: testMode.TEST_MODE, platform: process.platform, isVersionNewer, privateReady: privateCliReady,
      needsRepair: () => { try { return fs.existsSync(privateCliInstallingFlag()); } catch (e) { return false; } },
      getInstalled: getInstalledClaudeCodeVersion, getLatest: getLatestClaudeCodeVersion,
      anyLiveAgents: async () => {
        let shell;
        try { shell = resolveClaudeExecutable(); } catch (e) { return false; } // v1.204.3 (QA): no CLI resolves (broken install, no other Claude Code) = no live agents; repair must run
        const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
        const cwds = new Set(listAgents().map((a) => path.resolve(sessionCwdFor(a.path))));
        const list = await listBackgroundAgents(shell, spawnEnv, {});
        return list.some((a) => a.kind === "background" && a.pid && cwds.has(path.resolve(a.cwd || "")));
      },
      installCli: installPrivateCli, log: logStuckWatchdog,
    });
  } catch (e) {
    try { logStuckWatchdog(`startup CLI update: ${e.message}`); } catch (e2) {}
    return { attempted: false, reason: "error" };
  } finally {
    startupCliUpdating = false;
  }
}

async function ensureAllAgentsBackgrounded(progress) {
  if (startupCliUpdating) { // v1.204.2: never dispatch while the start-up CLI install is swapping files
    return { measured: false, skipped: true };
  }
  if (sweepRunning) {
    logStuckWatchdog("ensureAllAgentsBackgrounded: previous sweep still running - skipping this one");
    return { measured: false, skipped: true };
  }
  sweepRunning = true;
  try {
    return await ensureAllAgentsBackgroundedImpl(progress);
  } finally {
    sweepRunning = false;
  }
}
async function ensureAllAgentsBackgroundedImpl(progress) {
  // Tier 1/2 sandboxes must never dispatch a real `claude --bg` process: that
  // spends real quota and, in a fixtures-only sandbox, there is nothing for a
  // live process to do anyway. Tier 3 turns it on explicitly, and stops again
  // by itself once the token budget is gone.
  if (!testMode.liveAgentsPermitted()) {
    logStuckWatchdog(`ensureAllAgentsBackgrounded: skipped - ${testMode.describe()}`);
    return { measured: false };
  }
  let agents;
  try {
    agents = listAgents();
  } catch (e) {
    logStuckWatchdog(`ensureAllAgentsBackgrounded: listAgents failed: ${e.message}`);
    return { measured: false };
  }
  const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
  const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
  // Paused agents are skipped (the owner explicitly stopped them - see
  // set-agent-paused above), so they are left out of the countdown's total too.
  const toCheck = agents.filter((agent) => !agent.paused);
  await stopEmptyDuplicateAgents(shell, spawnEnv, toCheck).catch((e) =>
    logStuckWatchdog(`stopEmptyDuplicateAgents failed: ${e.message}`)
  );
  if (progress) progress.begin(toCheck.length);
  // v1.61.9 circuit-breaker: never pile more sessions onto a machine that
  // already has far too many, and never let one sweep launch more than a few.
  const osCliCount = await countCliClaudeProcesses();
  // Healthy fleet measured at ~1 CLI process per agent (~18-20 for ~20 agents);
  // the storm was 200+. 4x + 10 leaves room for helper/pty-host processes.
  const osCeiling = toCheck.length * 4 + 10;
  // The first sweep after app start (has `progress`) may bring up every agent that is down.
  let dispatchBudget = progress ? toCheck.length : SWEEP_MAX_DISPATCHES;
  const breakerOpen = osCliCount !== null && osCliCount > osCeiling;
  if (breakerOpen) {
    logStuckWatchdog(`ensureAllAgentsBackgrounded: CIRCUIT BREAKER OPEN - ${osCliCount} claude CLI processes running for ${toCheck.length} configured agents (ceiling ${osCeiling}); no dispatching this sweep`);
    try { fs.appendFileSync(path.join(app.getPath("userData"), "dispatch-breaker.flag"), `${new Date().toISOString()} ${osCliCount}/${osCeiling}
`); } catch (_) { /* best effort */ }
  }
  for (let i = 0; i < toCheck.length; i++) {
    const agent = toCheck[i];
    let dispatchedThisAgent = false;
    try {
      const sessionCwd = sessionCwdFor(agent.path);
      let alive = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd);
      // v1.187.0: a copy waiting for the owner's MCP approval has no pid; another start would only wait there too.
      const waitingJob = alive ? null : pendingMcpApproval(await listBackgroundAgents(shell, spawnEnv), sessionCwd);
      if (!alive && foreignOwnerNow(sessionCwd)) {
        logStuckWatchdog(`ensureAllAgentsBackgrounded: ${agent.folderName} is live outside Agent Desktop - not dispatching`);
      } else if (waitingJob) {
        logStuckWatchdog(`ensureAllAgentsBackgrounded: ${agent.folderName} copy ${waitingJob} waits for MCP server approval - NOT dispatching another`);
      } else if (!alive && (breakerOpen || dispatchBudget <= 0)) {
        logStuckWatchdog(`ensureAllAgentsBackgrounded: ${agent.folderName} looks not running but ${breakerOpen ? "breaker is open" : "this sweep's dispatch cap (" + SWEEP_MAX_DISPATCHES + ") is used up"} - NOT dispatching`);
      } else if (!alive && dispatchedRecently(sessionCwd)) {
        // v1.54.4: something else (a reset, a chat open, a resume) launched
        // this agent moments ago and `claude agents` doesn't list it yet.
        // Launching again here is exactly how the 09-25 duplicate happened.
        logStuckWatchdog(`ensureAllAgentsBackgrounded: ${agent.folderName} dispatched <${DISPATCH_GRACE_MS / 1000}s ago elsewhere - not dispatching again`);
      } else if (!alive) {
        // An untrusted folder rejects here within a second or two (the trust
        // prompt is caught as it is drawn), is logged by the catch below and
        // still counts as processed for the startup countdown.
        dispatchBudget--;
        dispatchedThisAgent = true;
        const id = await dispatchBackgroundAgent(shell, spawnEnv, sessionCwd);
        logStuckWatchdog(`ensureAllAgentsBackgrounded: dispatched ${agent.folderName} -> ${id}`);
        alive = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd, { fresh: true }); // re-fetch for its full sessionId, below
      } else {
        clearAgentUntrusted(sessionCwd); // running now, e.g. the owner started it by hand
      }
      // 2026-09-20: the owner's ask, after the Trade Show agent reported "no
      // Product Development agent is running" - confirmed live it actually
      // WAS running the whole time, just under a cross-session name
      // ("subscription tier migration") that reflected its current
      // conversation topic, not which configured agent it is. Claude
      // Code's own SendMessage/ListAgents match by exact name, so a
      // perfectly live, reachable agent was invisible to a peer searching
      // for it by role. Pin the cross-session-visible name to the agent's
      // own folder name every sweep - overwrites whatever topical title the
      // conversation itself accumulated, deliberately: reliable agent-to-
      // agent addressability matters more here than a descriptive title
      // (the owner already identifies each agent by its own sidebar tab, not by
      // this name).
      if (alive && alive.sessionId) {
        try {
          setConversationTitle(sessionCwd, alive.sessionId, agent.folderName);
        } catch (e) {
          /* non-fatal - a rename failure shouldn't stop the alive-check sweep */
        }
      }
    } catch (e) {
      // One agent's own hiccup must never block the rest of the sweep.
      logStuckWatchdog(`ensureAllAgentsBackgrounded: ${agent.folderName} failed: ${e.message}`);
    }
    if (progress) progress.agentDone(agent.displayName || agent.folderName);
    // The stagger only separates one agent's CLI launch from the next, so
    // there is nothing to wait for after the last one (it used to add a dead
    // 2 s to every sweep, which the startup countdown would now show).
    // v1.76.0: and nothing to wait for after an agent that was merely found
    // alive - no CLI process was launched for it. The sweep used to sleep 2 s
    // after every one of the 22 agents (42 s of the 78 s startup countdown
    // was this sleep, measured 2026-10-06); dispatches are still spaced, and
    // the start limiter (4 s apart, max 3 in flight) paces them as well.
    if (i < toCheck.length - 1 && dispatchedThisAgent) await new Promise((resolve) => setTimeout(resolve, ENSURE_AGENTS_ALIVE_STAGGER_MS));
  }
  return { measured: true };
}

// The 15-minute sweep above pins each agent's cross-session name once per
// pass, but cannot hold it: Claude Code's own auto-namer re-derives a topical
// name from the conversation and appends a fresh agent-name record whenever
// the conversation moves on, and the last record wins. That is what made the
// Product Development Agent invisible to the Trade Show agent on 2026-09-20 -
// live and reachable the whole time, but listed as "subscription tier
// migration", so a peer looking for it by role found nothing and silently
// took its "agent not reachable" fallback path instead of messaging it.
//
// This reclaims the name roughly once a minute. It is deliberately cheap and
// fully synchronous-filesystem: no CLI process, no transcript parsing, one
// stat per quiet agent per pass (see repinAgentName()'s own comments).
const REPIN_AGENT_NAMES_INTERVAL_MS = 60 * 1000;
const REPIN_LOG_EVERY_MS = 60 * 60 * 1000;
const repinLogThrottle = require("./logThrottle").createLogThrottle(REPIN_LOG_EVERY_MS);
let repinRunning = false;
async function repinAllAgentNames() {
  if (repinRunning) return;
  let agents;
  try {
    agents = listAgents();
  } catch (e) {
    return; // the alive-sweep logs listAgents failures already; don't double-log every minute
  }
  repinRunning = true;
  for (const agent of agents) {
    if (agent.paused) continue; // deliberately stopped - leave its conversation alone
    try {
      await require("./archive").warmStats(sessionCwdPath(agent.path));
      await new Promise((r) => setImmediate(r)); // let input and painting run between agents
      const result = repinAgentName(sessionCwdPath(agent.path), agent.folderName);
      if (result) {
        // result.from is null when the tail held no agent-name at all (a fresh
        // conversation, or one whose naming records predate the tail window).
        // v1.77.3: 48% of the watchdog log was this line (300-860/day). The rename still happens every time; it is LOGGED
        // only the first time per agent per hour, with a count of the ones skipped since.
        const rl = repinLogThrottle.check(agent.folderName);
        if (rl.log) {
          logStuckWatchdog(
            (result.from === null
              ? `repinAgentNames: ${agent.folderName} pinned (no prior name in transcript tail)`
              : `repinAgentNames: ${agent.folderName} renamed back from "${result.from}"`) + (rl.skipped ? ` (+${rl.skipped} more renames since the last log line)` : "")
          );
        }
      }
    } catch (e) {
      logStuckWatchdog(`repinAgentNames: ${agent.folderName} failed: ${e.message}`);
    }
  }
  repinRunning = false;
}

// Read ahead the transcript stats of every agent before a sweep that uses them. Never throws.
async function warmAllAgentStats() {
  try {
    for (const a of listAgents({ noAvatar: true })) await require("./archive").warmStats(sessionCwdPath(a.path));
  } catch (e) { /* the sweep reads them itself */ }
}

// --- Tier 3 token budget ----------------------------------------------------
// the owner's condition for letting the sandbox run a real agent: "use this testing
// agent very conservatively - maybe limit its token use and ask me when it
// exceeds a certain low amount." Enforced mechanically rather than left to the
// agent's own judgement, because the whole risk is an unattended loop nobody
// is watching.
//
// Stopping is done by pausing each sandbox agent (the same `paused` flag the
// keep-alive sweep already respects) AND stopping its background process, so
// nothing restarts it a sweep later. the owner raises the budget or clears the
// pause himself - the instance never un-pauses itself.
const TEST_BUDGET_CHECK_INTERVAL_MS = 60 * 1000;
let testBudgetWarned = false;
let testBudgetStopped = false;

function notifyTestBudget(title, body) {
  try {
    if (Notification.isSupported()) new Notification({ title, body }).show();
  } catch (e) {}
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("test-budget-status", { title, body });
  }
}

async function enforceTestTokenBudget() {
  if (!testMode.TEST_MODE || !testMode.ALLOW_LIVE_AGENTS) return;
  let status;
  try {
    status = testMode.budgetStatus();
  } catch (e) {
    return;
  }

  if (status.state === "warn" && !testBudgetWarned) {
    testBudgetWarned = true;
    const pct = Math.round(status.fraction * 100);
    logStuckWatchdog(`test budget at ${pct}% (${status.billable}/${status.budget} tokens)`);
    notifyTestBudget(
      "Sandbox at " + pct + "% of its token budget",
      `${status.billable.toLocaleString()} of ${status.budget.toLocaleString()} tokens used.`
    );
  }

  if (status.state === "exceeded" && !testBudgetStopped) {
    testBudgetStopped = true;
    logStuckWatchdog(
      `test budget EXCEEDED (${status.billable}/${status.budget} tokens) - pausing every sandbox agent`
    );
    let paused = 0;
    try {
      for (const agent of listAgents()) {
        try {
          setAgentPaused(agent.path, true);
          await stopBackgroundAgentForCwd(sessionCwdFor(agent.path));
          paused += 1;
        } catch (e) {
          logStuckWatchdog(`test budget: could not stop ${agent.folderName}: ${e.message}`);
        }
      }
    } catch (e) {
      logStuckWatchdog(`test budget: listAgents failed while stopping: ${e.message}`);
    }
    notifyTestBudget(
      "Sandbox stopped - token budget reached",
      `${status.billable.toLocaleString()} tokens used (budget ${status.budget.toLocaleString()}). ` +
        `${paused} agent(s) paused. Ask the owner of this app before raising AGENT_DESKTOP_TEST_TOKEN_BUDGET.`
    );
  }
}

// Returns { id, freshlyDispatched } rather than a bare id - startTerminalSession
// uses freshlyDispatched to know whether this is a brand-new bg process (needs
// registerRemoteControl(), below) or one it's simply reattaching to (already
// registered, if it ever was, back when IT was first dispatched).
async function findOrDispatchBackgroundAgent(shell, spawnEnv, sessionCwd) {
  // v1.141.1 (SE review A): a reset/restart of this agent is stopping the old copy and starting the new one. Finding now would
  // return the dying old copy (attach = it gets relaunched) or nothing (dispatch = a second copy): wait until it is over (cap 45 s),
  // then look again with a fresh listing; still running at the cap = throw, never dispatch.
  if (resetRunning(sessionCwd)) {
    logStuckWatchdog(`find-or-dispatch: ${path.basename(path.dirname(sessionCwd))} waits for a running reset before attaching`);
    const cleared = await resetGuard.waitWhileRunning({ isRunning: () => resetRunning(sessionCwd), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) });
    if (!cleared) throw new Error("a reset of this agent is still running after 45 s - not starting or attaching a copy now");
  }
  let existing = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd, { fresh: resetBusy(sessionCwd) });
  // v1.54.4: launched moments ago by something else but not listed yet - give
  // it up to ~10 s to show up before launching a second copy.
  for (let i = 0; !existing && i < 5 && dispatchedRecently(sessionCwd); i++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    existing = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd);
  }
  if (existing) return { id: existing.id, freshlyDispatched: false };
  const id = await dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, { urgent: true }); // opening one agent's tab
  return { id, freshlyDispatched: true };
}

// Deleting an Agent Desktop agent must also stop its real native background
// agent process, not just whatever attach pty happens to be viewing it right
// now - the two are decoupled by design (see the backend comment above), so
// closing/killing the attach alone leaves the underlying `claude --bg`
// process orphaned, still running against a cwd whose folder is about to be
// deleted out from under it. Looked up by cwd (not by a live ptySessions
// entry) so this also catches an agent that was dispatched in an earlier
// app run and never reattached in this one - ptySessions only knows about
// sessions opened since the app last started.
async function stopBackgroundAgentForCwd(sessionCwd) {
  async function attempt() {
    const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
    const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
    const agent = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd);
    if (agent) {
      // Callers are already protected from a hang here by this function's own
      // outer Promise.race (5s, below) - the real point of stopClaudeAgent's
      // built-in timeout is that WITHOUT it, a truly stuck `claude stop` keeps
      // this abandoned attempt() running (and its underlying pty/child
      // process alive) forever after the race gives up on it, since nothing
      // else ever cancels it. With the timeout, the abandoned attempt settles
      // on its own and that process actually gets cleaned up instead of
      // leaking - same class of orphaned-process leak this file already
      // fixes elsewhere (see the 2026-08-23 orphan-pty comment below).
      await stopClaudeAgent(shell, agent.id, spawnEnv);
      // `claude stop` returning just means the stop request was issued, not
      // that the target background process has actually exited and released
      // its own handles yet - its cwd IS this same sessionCwd, unlike the
      // "stop" command's own pty process. Confirmed directly, live: deleting
      // right after stop resolved hit "EBUSY: resource busy or locked,
      // rmdir ...\.claude-session" even after deleteAgentWithRetry's own
      // 2-second retry window - that process was still holding it. Polling
      // here for the pid to actually disappear (same alive-check used
      // everywhere else in this file) closes that gap properly instead of
      // just widening the existing retry window and hoping.
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const stillAlive = await findAliveBackgroundAgent(shell, spawnEnv, sessionCwd);
        if (!stillAlive) break;
        await new Promise((resolve) => setTimeout(resolve, 300));
      }
    }
  }
  try {
    // Confirmed directly, live: this whole sequence can occasionally hang
    // well past its own internal 3s poll budget (root cause not fully
    // pinned down - isolated outside the app, the same pty-based `claude
    // stop` call reliably completes in under 2s, so something about this
    // app's own concurrent process/env state is implicated, not the
    // mechanism itself). A hard outer timeout means a flaky stop-detection
    // can never block the delete indefinitely - deleteAgentWithRetry's own
    // EBUSY-retry loop right after this is the real safety net either way,
    // so falling through to it (agent possibly still alive) is strictly
    // better than the delete just hanging forever with no feedback.
    await Promise.race([attempt(), new Promise((resolve) => setTimeout(resolve, 5000))]);
  } catch (e) {
    /* best-effort - a stray still-running background process is not worth failing the delete over */
  }
}

// Diagnosed live, 2026-08-23: a `claude --bg` dispatch's own "daemon run"
// helper process can die without ever cleaning up the "--bg-pty-host"
// wrapper (and that wrapper's own inner --session-id process) it spawned.
// Windows does not kill a process's children when it dies unless it
// explicitly used a Job Object, and nothing - not this app, not the CLI
// itself - ever re-checks these once dispatched. Confirmed live: 8 such
// orphaned pairs (16 processes, ~5GB of RAM) were found sitting idle for
// over an hour, every one with a dead parent daemon, none of them having
// ever written a single line to a transcript file - this matches, and now
// gives a confirmed mechanism for, the "several orphaned background agents
// accumulated" observation from the 2026-08-21 backend-rewrite investigation
// above, which was circumstantial at the time.
//
// A pty-host is only treated as orphaned - and only killed - when BOTH:
// (1) its own parent PID is no longer running, AND (2) `claude agents --json
// --all` does not list its session id as still known to the CLI. Either
// signal alone risks a false positive (a legitimately reparented process, or
// a momentary gap in `agents --json`); both together is the conservative bar
// for something to actually be unreachable dead weight worth killing.
//
// $ProgressPreference='SilentlyContinue' avoids a real, confirmed gotcha:
// Get-CimInstance's first-use module load writes a "Preparing modules..."
// progress record that PowerShell serializes as CLIXML onto the output
// stream when invoked non-interactively like this, corrupting the JSON.
// execFile (argument array, no shell) rather than exec (shell string) - the
// -EncodedCommand payload is base64 so it can't contain shell metacharacters
// either way, but this avoids a shell entirely rather than relying on that
// being true forever.
// v1.76.0: asynchronous (was execFileSync). The only caller (the orphan reaper)
// runs at startup, right after the window is created, and the synchronous call
// blocked the main thread for ~1.4 s (measured 2026-10-06) while the renderer's
// first IPC requests waited behind it.
function runPowerShellJsonAsync(script) {
  const wrapped = `$ProgressPreference='SilentlyContinue'; ${script}`;
  const encoded = Buffer.from(wrapped, "utf16le").toString("base64");
  return new Promise((resolve, reject) => {
    execFile("powershell", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
      encoding: "utf-8",
      maxBuffer: 20 * 1024 * 1024,
      windowsHide: true,
      timeout: 60000,
    }, (err, out) => {
      if (err) return reject(err);
      try {
        const parsed = String(out).trim() ? JSON.parse(String(out)) : [];
        resolve(Array.isArray(parsed) ? parsed : [parsed]);
      } catch (e) {
        reject(e);
      }
    });
  });
}
function listClaudeProcessesWindows() {
  return runPowerShellJsonAsync("Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | Select-Object ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress")
    .catch(() => []);
}

// process.kill(pid, 0) throws ESRCH if the pid is gone, but throws EPERM
// (not ESRCH) if the pid exists and this process just lacks permission to
// signal it - EPERM therefore still means "alive," not "unreachable."
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
}

const REAPER_LOG_PATH = path.join(app.getPath("userData"), "orphan-reaper.log");
function logReaperAction(line) {
  try {
    fs.appendFileSync(REAPER_LOG_PATH, `${new Date().toISOString()} ${line}\n`);
  } catch (e) {
    /* logging itself must never be why the reaper fails */
  }
}

async function reapOrphanedBackgroundAgentProcesses() {
  if (process.platform !== "win32") return;
  // Never in a test instance. This enumerates every claude process on the
  // machine and kills any pty-host missing from ITS OWN agent roster - which
  // in a sandbox is a different roster, so "unrecognised" would mean the owner's
  // real agents. There is deliberately no env var to turn this back on.
  if (!testMode.processReapingPermitted()) return;
  try {
    const procs = await listClaudeProcessesWindows();
    const pidsPresent = new Set(procs.map((p) => p.ProcessId));
    const ptyHosts = procs.filter((p) => (p.CommandLine || "").includes("--bg-pty-host"));
    if (ptyHosts.length === 0) return;

    const shell = resolveClaudeExecutable();
    const spawnEnv = { ...process.env, ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
    const knownAgents = await listBackgroundAgents(shell, spawnEnv);
    const knownIds = new Set(knownAgents.map((a) => a.id));

    for (const host of ptyHosts) {
      const parentAlive = pidsPresent.has(host.ParentProcessId) || isPidAlive(host.ParentProcessId);
      if (parentAlive) continue; // still owned by a live daemon - leave it alone

      const idMatch = (host.CommandLine || "").match(/--session-id\s+([a-f0-9-]+)/i);
      const sessionId = idMatch ? idMatch[1] : null;
      if (sessionId && knownIds.has(sessionId)) continue; // CLI still knows it - don't touch it

      const children = procs.filter((p) => p.ParentProcessId === host.ProcessId);
      const toKill = [host.ProcessId, ...children.map((c) => c.ProcessId)];
      for (const pid of toKill) {
        try {
          process.kill(pid, "SIGKILL");
        } catch (e) {
          /* already gone - fine */
        }
      }
      logReaperAction(`killed orphaned pty-host pid=${host.ProcessId} sessionId=${sessionId || "unknown"} deadParentPid=${host.ParentProcessId} children=[${children.map((c) => c.ProcessId).join(",")}]`);
    }
  } catch (e) {
    logReaperAction(`reaper error: ${e.message}`);
  }
}

// Run once at startup (catches orphans left over from a prior app run or
// crash) and then on a slow periodic sweep while the app stays open - this
// isn't chasing a fast-moving condition, a daemon dying mid-session is rare,
// so 30 minutes is plenty rather than adding startup-only blind spots for a
// long-running window.
const REAPER_INTERVAL_MS = 30 * 60 * 1000;

// Mitigation for a confirmed upstream Claude Code CLI bug (see
// agent-desktop\CLAUDE.md, "ROOT CAUSE FOUND for the session wedged solid
// mystery", 2026-09-16): the `--bg` + attach code path can leave the CLI's
// own process alive and "Responding: true" at the OS level, but internally
// stalled mid-turn forever - proven with a minimal repro outside this app
// entirely (main.js/Agent Desktop is not the cause and cannot patch the
// real bug). handlePtyExit()'s existing silent-reattach only fires once the
// process has actually died, so it never catches this - the process never
// dies, it just stops making progress. This watchdog catches the
// "alive but not progressing" case specifically and forces the recovery a
// human would otherwise have to do by hand (confirmed live, repeatedly,
// the same night this was written: killing the stuck process and
// redispatching fresh reliably gets a working session again for a while).
//
// Deliberately cheap per check - getSessionActivity() already does the
// real "is it actually alive" liveness check via a pid-file existence +
// signal-0 probe (no process enumeration), and getLatestTranscriptMtimeMs()
// is a plain fs.statSync, no JSON parsing. Safe to run every 30s even with
// several agents open.
const STUCK_CHECK_INTERVAL_MS = 30 * 1000;

// --- Global auth-failure watchdog (2026-09-20) -----------------------------
// Root cause of the incident this fixes: the CLI's own shared background
// daemon proactively refreshes the OAuth login on a self-scheduled timer
// (see ~/.claude/daemon.log: repeated "auth: proactive refresh succeeded").
// Overnight, one such refresh genuinely failed ("proactive refresh failed,
// signalling re-auth required") - the daemon has no way to reach a human, so
// it just wrote the login out as empty tokens and quietly polled the OS
// keychain every 30s waiting for someone to run `claude auth login`, forever
// if nobody happened to notice. Every claude --bg agent then failed EVERY
// turn instantly with authentication_failed - the Trade Show agent sat like
// that for ~7 hours until the owner noticed it wasn't responding.
// checkForHaltedTurns() (below) only ever notices this via a given agent's
// OWN transcript, and only for agents already attached in ptySessions this
// run - so an agent that never tried a message, or was never opened this
// run, gave zero signal. This check is independent of both: it asks the CLI
// (authStatus.js, at most every 5 min) on the same 30s timer, so it fires within
// minutes of the break no matter which (if any) agent tab is open, and
// re-notifies periodically (not every 30s - that would be pure noise) for as
// long as it stays broken, since a single dismissed toast is easy to miss.
const AUTH_RENOTIFY_INTERVAL_MS = 15 * 60 * 1000;
let authWasBroken = false;
let lastAuthNotifiedAt = 0;

const authStatus = require("./authStatus").createAuthStatus({ resolveExe: () => resolveClaudeExecutable() });

async function checkForAuthFailure() {
  const broken = await authStatus.refresh();
  if (!broken) {
    if (authWasBroken) logStuckWatchdog("auth: credentials recovered - login restored");
    authWasBroken = false;
    return;
  }
  const now = Date.now();
  if (authWasBroken && now - lastAuthNotifiedAt < AUTH_RENOTIFY_INTERVAL_MS) return;
  authWasBroken = true;
  lastAuthNotifiedAt = now;
  logStuckWatchdog("auth: claude auth status says signed out - every agent will fail instantly until re-login");
  try {
    if (Notification.isSupported()) {
      const n = new Notification({
        title: "Claude Code login expired - ALL agents are down",
        body: "Not a usage limit. Run `claude auth login` from a terminal (or the claude.exe path if `claude` isn't on PATH), then Restart Session on each agent.",
      });
      n.on("click", () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      n.show();
    }
  } catch (e) {
    /* a notification failure must never break the watchdog itself */
  }
}
// How long a turn can show zero new transcript bytes, while confirmed
// "working" AND confirmed alive, before it's treated as stuck rather than
// just a genuinely slow single tool call or thinking step. Tuned against
// real data from the same investigation: every confirmed real wedge sat at
// exactly 0 bytes of growth for 100s-500+s; ordinary turns (including a
// slow multi-part Bash call) kept producing new transcript entries at least
// every 10-60s. 3 minutes gives real slow turns comfortable headroom while
// still recovering well before a human would likely have noticed and acted
// manually.
const STUCK_TURN_THRESHOLD_MS = 3 * 60 * 1000;
// If recovery itself doesn't hold (the same session wedges again shortly
// after a fresh redispatch - also observed the same night), this used to
// stop auto-recovering after 3 recoveries per 15-minute window and leave the
// agent stuck for a human to notice and manually restart. Changed 2026-09-17
// (the owner, after the watchdog left an agent dead for 3+ hours overnight and
// manual "Restart Session" clicks landed in the same doomed loop): a bounded
// recovery cadence (at most one kill/redispatch per STUCK_TURN_THRESHOLD_MS,
// i.e. ~3 min apart) is not a runaway thrash even run forever, so there's no
// good reason to ever stop trying - the alternative is a dead agent nobody
// notices. The count/window tracking is kept purely for visibility (the
// in-terminal notice below reports it) - recovery itself is never gated on it.
const AUTO_RECOVERY_WINDOW_MS = 15 * 60 * 1000;
// Recovery still isn't gated on this - it's just the point past which the
// in-terminal notice adds a louder "this keeps happening" warning, since a
// handful of recoveries in a window is normal noise but double digits means
// something worth a human's attention even though the watchdog is coping.
const MAX_VISIBLE_RECOVERIES_BEFORE_WARNING = 3;

// Deliberately NOT stored on the ptySessions entry itself: recoverStuckSession()
// kills the old session object and startTerminalSession() creates a brand
// new one for the fresh process, which would silently reset any counter
// kept there - defeating the point of tracking recoveries across redispatches.
const autoRecoveryTracking = new Map(); // agentPath -> { windowStart, count }

// Found live 2026-09-17 debugging why recovered sessions kept accumulating
// as zombies: `session.proc.kill()` only signals the top-level pty-hosted
// process (`claude.exe --bg-pty-host ...`), but that process spawns the
// actual `--resume` worker as its own OS child - Windows does not kill
// children when a parent dies unless they're grouped in a job object with
// KILL_ON_JOB_CLOSE, which node-pty's winpty backend here doesn't set up.
// So a "successful" kill left the real worker alive and still burning API
// calls/CPU, un-tracked, while a fresh redispatch started on top of it -
// confirmed live: after one recovery cycle, both the pre-recovery and
// post-recovery worker PIDs were simultaneously alive. `taskkill /T` kills
// the whole process tree, not just the one PID, which is what's actually
// needed here.
//
// CORRECTED same night, after the owner reported the whole app itself froze and
// had to be closed and reopened: the first version of this used
// execFileSync, which runs synchronously ON THE MAIN PROCESS'S ONLY THREAD -
// if `taskkill` itself ever stalled (e.g. an unresponsive target process),
// it would freeze all of Agent Desktop, not just the one agent being
// recovered - every IPC call, every window, everything, exactly matching
// what the owner hit. Switched to the async `execFile` with an explicit timeout
// so a slow/stuck taskkill can never block anything else, and made this
// fire-and-forget (recovery already doesn't wait for the OS-level kill to
// fully land before redispatching - same as the pre-existing session.proc.kill()
// call this replaced never did either).
function killProcessTree(proc) {
  if (!proc) return;
  try {
    proc.kill();
  } catch (e) {
    /* fall through to the tree-kill below regardless */
  }
  if (process.platform === "win32" && proc.pid) {
    execFile("taskkill", ["/pid", String(proc.pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () => {
      /* best-effort cleanup - nothing more to do whether it succeeded, the
         process was already gone, or it timed out */
    });
  }
}

const STUCK_WATCHDOG_LOG_PATH = path.join(app.getPath("userData"), "stuck-turn-watchdog.log");
let watchdogLogLines = 0;
function logStuckWatchdog(line) {
  try {
    try { if (++watchdogLogLines % 50 === 1 && fs.statSync(STUCK_WATCHDOG_LOG_PATH).size > 2 * 1024 * 1024) fs.renameSync(STUCK_WATCHDOG_LOG_PATH, STUCK_WATCHDOG_LOG_PATH + ".old"); } catch (e) { /* no file yet */ }
    fs.appendFileSync(STUCK_WATCHDOG_LOG_PATH, `${new Date().toISOString()} ${line}\n`);
  } catch (e) {
    /* logging itself must never be why the watchdog fails */
  }
}

// 2026-10-03: the renderer's auto-handoff sweep writes its skip/start/fail reasons here (it has no
// file access of its own). Rate-limiting is done in the renderer; this just appends one line.
ipcMain.on("guard-log", (event, { line }) => {
  logStuckWatchdog("[autohandoff] " + String(line || "").replace(/\s+/g, " ").slice(0, 400));
});

// v1.67.0 connection health (reconnect with backoff, dead-link auto-restart, post-recovery nudge) - see
// src/connectionHealth.js. Hook points elsewhere in this file: handlePtyExit, recoverStuckSession,
// start-terminal's catch, startTerminalSession (noteData / onConnected), terminal-input (noteWrite).
const lateInputs = new Map(); // agentPath -> input written while disconnected; replayed by the next attach (review M1)
const lateInputsAt = new Map(); // v1.69.4: when each queued chunk arrived (parallel to lateInputs); input older than 10 min is never replayed (a stale message must not appear hours later)
const takenAt = new Map(); // v1.190.0: arrival times of the chunks the last take returned, claimed at once by the placeholder that carries them
function holdLateInput(agentPath, data) {
  if (!lateInputs.has(agentPath)) { lateInputs.set(agentPath, []); lateInputsAt.set(agentPath, []); }
  lateInputs.get(agentPath).push(data);
  lateInputsAt.get(agentPath).push(Date.now());
}
function takeLateInputs(agentPath) {
  const li = lateInputs.get(agentPath) || [], at = lateInputsAt.get(agentPath) || [];
  lateInputs.delete(agentPath);
  lateInputsAt.delete(agentPath);
  const now = Date.now(), keep = [], keptAt = [];
  li.forEach((d, i) => { if (now - (at[i] || 0) <= 10 * 60 * 1000) { keep.push(d); keptAt.push(at[i]); } });
  if (keep.length < li.length) logStuckWatchdog(`late-input: ${agentPath} - dropped ${li.length - keep.length} queued input chunk(s) older than 10 min`);
  takenAt.set(agentPath, keptAt);
  return keep;
}
function claimTakenTimes(agentPath) {
  const at = takenAt.get(agentPath) || [];
  takenAt.delete(agentPath);
  return at;
}
const foreignHeldInput = new Set(); // v1.190.0: agents whose refused start left input in lateInputs
// v1.67.3: removing a failed "starting" placeholder must keep the input it queued (it is replayed by the next attach)
function dropPlaceholder(agentPath) {
  const ph = ptySessions.get(agentPath);
  if (ph && ph.starting && ph.pendingInput && ph.pendingInput.length) {
    // v1.190.0: chunks it took over (the first ones, ph.heldAt) keep their original time: repeated refused starts must not renew them
    const now = Date.now(), carried = ph.heldAt || [], at = lateInputsAt.get(agentPath) || [];
    const all = ph.pendingInput.map((d, i) => ({ d, at: i < carried.length ? carried[i] : now }))
      .concat((lateInputs.get(agentPath) || []).map((d, i) => ({ d, at: at[i] || 0 })))
      .sort((x, y) => x.at - y.at); // stable: oldest first, chunks of one moment keep their order
    lateInputs.set(agentPath, all.map((x) => x.d));
    lateInputsAt.set(agentPath, all.map((x) => x.at));
  }
  if (ph && ph.starting) ptySessions.delete(agentPath);
}
const TEST_FAULT_DIR = () => app.getPath("userData");
function testFaultFile(name) { return path.join(TEST_FAULT_DIR(), name); }
async function restartAgentSession(agentPath) {
  // v1.110.0 (B3): the sandbox must not start a live CLI session once its token budget is spent / live agents are off
  // (the bulk restart already checks this; this single-agent path did not)
  if (testMode.TEST_MODE && !testMode.liveAgentsPermitted()) throw new Error("test mode: live agents are not permitted (budget spent or live agents off) - restart refused");
  const sessionCwd = sessionCwdFor(agentPath);
  const cur = getCurrentConversation(sessionCwd); // v1.77.3: newest conversation only, not a full parse of every transcript
  if (!cur || !cur.sessionId) throw new Error("no conversation to resume");
  const old = ptySessions.get(agentPath);
  const size = { cols: old && old.cols, rows: old && old.rows };
  const r = await switchConversationImpl(agentPath, { resumeSessionId: cur.sessionId, placeholder: true, trigger: "restart-agent-session" });
  try {
    await startTerminalSession(agentPath, sessionCwd, size.cols, size.rows, r.agentId, false, false, "restart-session");
  } catch (e) {
    dropPlaceholder(agentPath);
    throw e;
  }
  if (testMode.TEST_MODE) { try { fs.unlinkSync(testFaultFile("mute-" + path.basename(agentPath))); } catch (e) {} }
}
// v1.69.6: an agent that is BLOCKED ON A PERMISSION PROMPT is invisible: a headless background session shows "Working..."
// while the daemon's job file says needs "approve Read". Found 2026-10-04: fresh sessions with no --model came up as Haiku
// in permission mode "default", their first Read/Glob waited for an approval nobody could see (21+ min) and every message
// queued behind it. pinnedModelFor() stops the cause; this catches any recurrence. Every 60 s it reads the job files of the
// agents this app has attached (a few small reads, no polling of idle agents' transcripts). Blocked on an approval for 2
// checks in a row -> logged; and if the session is on a non-pinned (Haiku) model it is restarted through Restart Session,
// which resumes it on the pinned model in auto mode (max once per 20 min per agent). A real approval on a Sonnet session is
// only logged: restarting would throw away a question that is legitimately the owner's.
const approvalScan = require("./approvalScan");
const approvalScanCache = approvalScan.createScanCache();
const approvalBlockedSince = new Map();
const approvalRestartAt = new Map();
const jobsWorking = new Set();   // v1.197.2: agents the last scans saw working
// v1.69.17: a Sonnet agent blocked on a permission prompt nobody could see (UI/UX sat for hours on "approve Bash: ls ...",
// the app only said "Working..."). approvalPending drives a visible banner with Approve / Deny that only the owner's click
// answers (nothing is ever approved automatically), and makes the stuck-turn watchdog leave the agent alone.
const approvalPending = new Map();      // agentPath -> { needs, since }
// v1.153.0 APPROVALS POP-UP: shown after 2 s of waiting (the 90 s rule below now only governs the Haiku auto-restart and the log line)
const APPROVAL_SHOW_MS = 2 * 1000;
let approvalsLastKey = "";
const approvalAccept = approvalScan.makeAgentAccept((p) => fs.existsSync(p), (p) => sessionCwdPath(p)); // v1.194.15
let approvalScanBusy = false;   // v1.200.1: the scan awaits the disk now, so a slow pass must not be overlapped by the next 3 s tick
async function checkApprovalBlocked() {
  if (approvalScanBusy) return;
  approvalScanBusy = true;
  try { await checkApprovalBlockedPass(); } finally { approvalScanBusy = false; }
}
async function checkApprovalBlockedPass() {
  let now = Date.now();
  // Scans the daemon's job files, NOT ptySessions: an agent whose tab was never opened has no attach client, and the
  // first version (ptySessions only) never saw the two hung agents after an app restart.
  const jobsDir = path.join(require("os").homedir(), ".claude", "jobs");
  stallWatch.mark("approvalScan jobs");
  // v1.194.15: one existsSync per agent folder per minute, not one per job file every 3 s (~190 sync checks on
  // Dropbox paths per tick; stall watch 11 Dec: this timer froze the main thread 0.4-0.9 s, 12 times)
  const states = await approvalScan.collectAgentJobStates(jobsDir, now, approvalScanCache, (st) => approvalAccept(st, now));
  if (!states) return;
  now = Date.now();   // the reads above may have taken a while
  stallWatch.mark("approvalScan decide");
  for (const ap of approvalScan.newlyWorking(states, jobsWorking)) require("./archive").invalidateAgentCache(sessionCwdPath(ap));
  // v1.77.3: decide per agent AFTER the whole scan; a stale non-blocked job file must not reset the 90 s waiting timer of a blocked one
  for (const [agentPath, entry] of states) {
    const st = entry.blocked;
    if (!st) { approvalBlockedSince.delete(agentPath); approvalPending.delete(agentPath); continue; }
    const since = approvalBlockedSince.get(agentPath) || now;
    if (!approvalBlockedSince.has(agentPath)) logStuckWatchdog(`approval-blocked: ${agentPath} - first seen waiting for "${String(st.needs).slice(0, 120)}"`);
    approvalBlockedSince.set(agentPath, since);
    if (now - since < APPROVAL_SHOW_MS) continue;
    // only the agent's CURRENT conversation counts: an old killed job file can keep "blocked" forever
    // (newest transcript file by mtime, not listConversations(): that returns [] for a session whose only human turn is a
    // handoff prompt, which is exactly the kind of session that hangs)
    try {
      stallWatch.mark("approvalScan transcripts");
      const pdir = path.join(require("os").homedir(), ".claude", "projects", encodeProjectPath(st.cwd));
      let best = null, bestT = 0;
      for (const fn of fs.readdirSync(pdir)) { if (!/\.jsonl$/.test(fn)) continue; const t = fs.statSync(path.join(pdir, fn)).mtimeMs; if (t > bestT) { bestT = t; best = fn; } }
      if (!best || best.replace(/\.jsonl$/, "") !== st.sessionId || st.state !== "working") continue;
      // v1.158.1: the agent kept writing to its transcript well after the request was first seen = it was answered / moved on, the job file is stale (Review Writer card "waiting 16 min" with its sub-agents already run, Iddo 2026-11-14)
      if (bestT > since + 20000) { approvalPending.delete(agentPath); approvalBlockedSince.delete(agentPath); continue; }
    } catch (_) { continue; }
    // shown in the Approvals pop-up and the banner. A CHANGED request is a new request: new `since`, so a click on the old card is refused.
    {
      const needs = String(st.needs).slice(0, 600), cur = approvalPending.get(agentPath);
      if (cur && cur.needs !== needs) { approvalBlockedSince.set(agentPath, now); approvalPending.set(agentPath, { needs, since: now }); }
      else if (!cur) approvalPending.set(agentPath, { needs, since });
    }
    if (now - since < 90 * 1000) continue;
    let model = "";
    try {
      const fd = fs.openSync(st.linkScanPath, "r"); const size = fs.fstatSync(fd).size; const len = Math.min(size, 256 * 1024);
      const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, size - len); fs.closeSync(fd);
      const all = buf.toString("utf-8").match(/"model":"([^"]+)"/g); if (all) model = all[all.length - 1];
    } catch (_) {}
    const secs = Math.round((now - since) / 1000);
    const haiku = /haiku/i.test(model);
    logStuckWatchdog(`approval-blocked: ${agentPath} - waiting ${secs}s for "${String(st.needs).slice(0, 160)}" (${model || "model unknown"})${haiku ? " - Haiku session, restarting it on the pinned model" : " - left alone, this approval is the owner's"}`);
    if (haiku) approvalPending.delete(agentPath);   // a Haiku session is restarted below instead of asking the owner
    if (haiku && now - (approvalRestartAt.get(agentPath) || 0) > 20 * 60 * 1000) {
      approvalRestartAt.set(agentPath, now);
      approvalBlockedSince.delete(agentPath);
      // v1.200.1 (QA): not awaited, so a hung restart cannot hold the scan's busy flag and stop the pop-up for everyone
      (async () => restartAgentSession(agentPath))()
        .then(() => logStuckWatchdog(`approval-blocked: ${agentPath} - restarted on ${pinnedModelFor(sessionCwdFor(agentPath))}`))
        .catch((e) => logStuckWatchdog(`approval-blocked: ${agentPath} - restart failed: ${e.message}`));
    }
  }
  stallWatch.mark("approvalScan notify");
  notifyApprovalsChanged();
  stallWatch.mark("approvalScan toasts");
  try { approvalWaitAlerts(now); } catch (e) { logStuckWatchdog("approval-toast: " + (e && e.message)); }
  try { if (phonePush) phonePush.onScan(approvalPending, states, now); } catch (e) { logStuckWatchdog("phone-push: " + (e && e.message)); }   // v1.164.0
}
// v1.162.0 (Merav friction review item 1): after 60 s on a permission prompt the owner gets a toast (click = that agent's tab + the dock)
// and the lead agent gets one note. Decision logic: src/approvalToast.js. Never answers anything.
const approvalToast = require("./approvalToast");
const approvalToastSeen = new Map();
function approvalWaitAlerts(now) {
  if (testMode.TEST_MODE && !process.env.AGENT_DESKTOP_TOAST_TEST) return;   // a sandbox never raises real toasts or messages a real lead
  let shown; try { shown = new Set(approvalItems(true).map((i) => i.agentPath)); } catch (e) { return; }   // v1.211.4: ALL blocked rows, also ones the panel hides (a blocked agent must still alert)
  const live = new Map(); for (const [k, v] of approvalPending) if (shown.has(k)) live.set(k, v);
  const d = approvalToast.decide(live, approvalToastSeen, now);
  const nameOf = (p) => { try { const a = listAgents({ noAvatar: true }).find((x) => x.path === p); return (a && (a.displayName || a.folderName)) || path.basename(p); } catch (e) { return path.basename(p); } };
  for (const row of d.toast) {
    logStuckWatchdog(`approval-toast: ${row.agentPath} waited ${Math.round(row.waitedMs / 1000)}s${row.repeat ? " (repeat)" : ""}`);
    try {
      const t = approvalToast.toastText(nameOf(row.agentPath), row);
      const open = () => {
        try { focusMainWindow(); } catch (e) {}
        try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("select-agent-tab", { agentPath: row.agentPath }); } catch (e) {}
        try { openApprovalsWindow(); } catch (e) {}
      };
      if (testMode.TEST_MODE) { logStuckWatchdog(`approval-toast: (sandbox, no real toast) "${t.title}" / "${t.body}" - simulating the click`); open(); continue; }
      if (!Notification.isSupported()) continue;
      const n = new Notification({ title: t.title, body: t.body });
      n.on("click", open);
      n.show();
    } catch (e) { logStuckWatchdog("approval-toast: toast failed: " + (e && e.message)); }
  }
  for (const row of d.lead) {
    try {
      const lead = approvalToast.pickLead(require("./appConfig").get("roleCoo"), listAgents({ noAvatar: true }), row.agentPath);
      if (!lead) { logStuckWatchdog("approval-toast: no lead agent configured (roleCoo) - note skipped"); continue; }
      logStuckWatchdog(`approval-toast: noting ${path.basename(lead)} that ${path.basename(row.agentPath)} waits`);
      sendLeadNote(lead, row.agentPath, approvalToast.leadNote(nameOf(row.agentPath), row));
    } catch (e) { logStuckWatchdog("approval-toast: lead note error: " + (e && e.message)); }
  }
}
// v1.190.0: a note refused because the lead agent is live elsewhere is held and retried while that approval still waits (memory only)
const heldLeadNotes = new Map(); // waiting agentPath -> { lead, text }
function sendLeadNote(lead, waiting, text) {
  return Promise.resolve(deliverToAgentVerified(lead, text, "approval-wait note"))
    .then((r) => { if (r && r.foreignOwner) heldLeadNotes.set(waiting, { lead, text }); })
    .catch((e) => logStuckWatchdog("approval-toast: lead note failed: " + (e && e.message)));
}
setInterval(() => {
  for (const [waiting, n] of heldLeadNotes) {
    if (!approvalPending.has(waiting)) { heldLeadNotes.delete(waiting); continue; }
    if (foreignOwnerNow(sessionCwdPath(n.lead))) continue;
    heldLeadNotes.delete(waiting);
    sendLeadNote(n.lead, waiting, n.text);
  }
}, 60 * 1000);
ipcMain.handle("approval-pending-get", (event, { agentPath }) => {
  const p = approvalPending.get(agentPath);
  return p ? { needs: p.needs, since: p.since, promptOnScreen: promptLikelyOpen(agentPath) } : null;
});
// One answer to one prompt, shared by the banner (approval-answer) and the Approvals pop-up. Returns { ok } or { ok:false, reason }. `via` is for the log.
function answerApproval(agentPath, answer, since, via, expectNeeds) {
  const s = ptySessions.get(agentPath);
  if (!s || !s.proc) return { ok: false, reason: "this agent is not attached; open its Terminal tab once, or use Session > Restart session" };
  const pend = approvalPending.get(agentPath);
  if (!pend) return { ok: false, reason: "nothing is waiting for approval" };
  if (since !== pend.since) return { ok: false, reason: "the request changed while you were looking; read the new one and click again" };
  if (expectNeeds != null && String(expectNeeds) !== String(pend.needs)) return { ok: false, reason: "the request changed while you were looking; read the new one and click again" };
  const diag = () => approvalScreen.diagnose({ shortLen: (dialogTails.get(agentPath) || "").length, longLen: (dialogLongTails.get(agentPath) || "").length, dialogOpen: dialogOpenFor(agentPath), promptWaiting: deliveryScreen.promptWaiting(dialogTails.get(agentPath) || ""), longOpen: approvalScreen.longPromptOpen(dialogLongTails.get(agentPath)), cmdShort: approvalScreen.commandOnScreen(dialogTails.get(agentPath), pend.needs), cmdLong: approvalScreen.commandOnScreen(dialogLongTails.get(agentPath), pend.needs), needsLen: String(pend.needs).length });
  if (!promptLikelyOpen(agentPath)) { logStuckWatchdog(`approval-answer: ${agentPath} REFUSED prompt-not-on-screen ${diag()}`); return { ok: false, reason: "the prompt is not on the screen; use Session > Restart session" }; }
  // v1.152.3: the start of a long command has scrolled out of the 1500-char text; look in the 8000-char one too
  if (!approvalScreen.openPromptFor(dialogLongTails.get(agentPath), pend.needs)) { logStuckWatchdog(`approval-answer: ${agentPath} REFUSED not-the-same-prompt ${diag()} ${approvalScreen.shape(dialogLongTails.get(agentPath), pend.needs)}`); return { ok: false, reason: "the prompt on the agent's screen is not the one shown here; use Session > Restart session" }; }
  logStuckWatchdog(`approval-answer: ${agentPath} - the owner chose ${answer === "approve" ? "APPROVE" : "DENY"} (${via}) for "${String(pend.needs).slice(0, 160)}"`);
  approvalsLog({ agent: agentPath, answer, via, since, needs: pend.needs, result: "sent" });
  writeToPtyChunked(s.proc, agentPath, answer === "approve" ? "\r" : "\x1b");
  approvalPending.delete(agentPath);        // the next prompt (if any) must be seen and read again, never approved by a second click on this card
  approvalBlockedSince.delete(agentPath);
  return { ok: true };
}
// the owner's click only. Enter takes the prompt's default "Yes"; Escape declines.
ipcMain.handle("approval-answer", (event, { agentPath, answer, since }) => {
  // v1.71.1 (Testing agent review): the click must answer EXACTLY the prompt the banner showed.
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, reason: "not from the main window" };
  if (answer !== "approve" && answer !== "deny") return { ok: false, reason: "bad answer" };
  const r = answerApproval(agentPath, answer, since, "banner", null);
  if (r.ok) notifyApprovalsChanged();
  return r;
});

// ===== v1.153.0 APPROVALS POP-UP (src/approvalsPopup.js has the rules) =====
const approvalsPopup = require("./approvalsPopup");
let approvalsLogObj = null;
function approvalsLog(rec) {
  try {
    if (!approvalsLogObj) {
      approvalsLogObj = approvalsPopup.createLog({
        file: path.join(require("./sealedAnswers").stateDir(), "approvals.jsonl"),
        sign: (r) => { if (testMode.TEST_MODE && !process.env.AGENT_DESKTOP_SEALED_DIR) return null; return getSealer().signReceipt(r); },
      });
    }
    approvalsLogObj.add(rec);
  } catch (e) { logStuckWatchdog(`approvals log failed: ${e.message}`); }
}
function approvalItems(all) {   // all=true (v1.211.4 QA fix): unfiltered rows for alerts + logging; default = what the panel shows
  const attached = (ap) => !!(ptySessions.get(ap) && ptySessions.get(ap).proc);
  return approvalsPopup.buildItems(approvalPending, (ap, needs) => { try { return attached(ap) && promptLikelyOpen(ap) && approvalScreen.openPromptFor(dialogLongTails.get(ap), needs); } catch (e) { return false; } }, (ap) => path.basename(ap), Date.now(), { all: !!all });
}
// A card the owner cannot click gets one log line (numbers and yes/no only, never prompt text), so "not on this screen yet" can be diagnosed later.
const notOnScreenLogged = new Map(); // agentPath -> since
function logNotOnScreen(items) {
  for (const it of items) {
    if (it.answerable || notOnScreenLogged.get(it.agentPath) === it.since) continue;
    notOnScreenLogged.set(it.agentPath, it.since);
    const long = dialogLongTails.get(it.agentPath);
    logStuckWatchdog(`approval-card: ${it.agentPath} NOT-ON-SCREEN tool=${it.tool || "-"} attached=${!!(ptySessions.get(it.agentPath) && ptySessions.get(it.agentPath).proc)} likelyOpen=${promptLikelyOpen(it.agentPath)} longOpen=${approvalScreen.longPromptOpen(long)} longLen=${(long || "").length} cmdInLong=${approvalScreen.commandOnScreen(long, it.needs)} ${approvalScreen.shape(long, it.needs)}`);
  }
}
function notifyApprovalsChanged(force) {
  try {
    const items = approvalItems(), key = approvalsPopup.listKey(items);
    logNotOnScreen(approvalItems(true));
    if (key === approvalsLastKey && !force) return;
    const before = approvalsLastKey ? approvalsLastKey.split("\n").length : 0;
    approvalsLastKey = key;
    for (const w of [mainWindow, approvalsWin]) { if (w && !w.isDestroyed()) w.webContents.send("approvals-changed"); }
    if (items.length > before && mainWindow && !mainWindow.isDestroyed() && !mainWindow.isFocused() && !(approvalsWin && !approvalsWin.isDestroyed() && approvalsWin.isVisible())) mainWindow.flashFrame(true);
  } catch (e) { /* never break the scan */ }
}
// ===== v1.153.0 THYRA DOCK WINDOW: the Approvals list as a small movable always-on-top window (src/approvalsWindow.js) =====
// Same owner-click-only IPC as the pop-up. Opened from the tray icon, Ctrl+Alt+A, or the "Approvals" chip in the main window; remembers its
// position, size, always-on-top choice and whether it was open (reopens after a restart). A saved position on a monitor that is gone is moved back on screen.
const approvalsWindowLib = require("./approvalsWindow");
const dockAsks = require("./dockAsks");   // v1.154.0 "Questions for you"
// v1.155.0 the dock's rows: asks + what the owner did in the chats (owner_activity.json) -> "maybe already answered" flags
const ownerActivity = require("./ownerActivity");
function ownerActivityDir() { return path.dirname(openQuestionsDir()); }
const thyraRefresh = require("./thyraRefresh");   // v1.202.0 card Refresh button (src/thyraRefresh.js has the rules)
function thyraRefreshFile() { return path.join(app.getPath("userData"), "thyra-refresh.json"); }
async function dockAskRows() {
  const map = ownerActivity.read(ownerActivityDir());
  const asked = thyraRefresh.readLedger(thyraRefreshFile()).asked;   // v1.202.0 when each card was last refreshed (AD's own file)
  const rows = dockAsks.buildRows(await dockAsks.readAllAsync(openQuestionsDir()), Date.now(), { activityMs: (agent) => ownerActivity.lastOwnerMs(map, agent), askedAt: (id) => asked[id] });
  // v1.191.10: a card from a watchdog/monitor has no chat agent; a typed reply could only fail with "not in the list". chat=false hides the reply box (same match as answer-once.js matchAgent).
  try {
    const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    const ags = listAgents({ noAvatar: true }).map((x) => ({ f: norm(x.folderName), d: norm(x.displayName) }));
    for (const r of rows) { const a = norm(r.agent); r.chat = !!a && ags.some((x) => a === x.f || a === x.d || (x.f && x.f.indexOf(a + " ") === 0) || (x.d && x.d.indexOf(a + " ") === 0)); }
  } catch (e) { /* unknown: leave chat undefined, the box shows as before */ }
  return rows;
}
let approvalsWin = null, approvalsTray = null, approvalsQuitting = false, approvalsSaveTimer = null;
// THYRA's own amber bell icons (build/make-thyra-icon.py): plain, and with a red dot while something waits. Not the Agent Desktop logo.
function thyraIcon(badge) { return path.join(__dirname, "..", "build", badge ? "icon-thyra-badge.ico" : "icon-thyra.ico"); }
function approvalsStateFile() { return path.join(app.getPath("userData"), "approvals-window.json"); }
// every display's visible area (taskbar excluded), the PRIMARY first: it is the fallback when the saved screen is gone
function approvalsWorkAreas() {
  const prim = screen.getPrimaryDisplay();
  return [prim.workArea].concat(screen.getAllDisplays().filter((d) => d.id !== prim.id).map((d) => d.workArea));
}
function isApprovalsSender(event) {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents) return true;
    return !!(approvalsWin && !approvalsWin.isDestroyed() && event.sender === approvalsWin.webContents);
  } catch (e) { return false; }
}
// v1.197.5 (2026-12-13) "Open in PowerShell" on a card with a command: opens a NEW PowerShell window with the command typed at the prompt but NOT run;
// Iddo reads it and presses Enter. The command is re-read from the ask file here (never taken from the renderer), must pass dockAsks.cleanCommand
// (printable ASCII, <=2000 chars), travels base64 and is only inserted into the line editor. Admin = Start-Process -Verb RunAs (he clicks the UAC prompt).
let lastShellOpenMs = 0;
ipcMain.handle("dock-ask-open-shell", (event, req) => new Promise((resolve) => {
  const done = (v) => resolve(v);
  try {
    if (!isApprovalsSender(event) || !event.senderFrame || event.senderFrame !== event.sender.mainFrame) return done({ ok: false, error: "not allowed from here" });
    const now = Date.now();
    if (now - lastShellOpenMs < 1500) return done({ ok: false, error: "wait a moment" });
    const cur = req && typeof req.id === "string" ? dockAsks.readOne(openQuestionsDir(), req.id) : null;
    if (!cur) return done({ ok: false, error: "card not found" });
    const c = dockAsks.cleanCommand(cur.command, cur.shell);
    if (!c.command) return done({ ok: false, error: "no safe command on this card" });
    const admin = cur.shell === "admin";
    // QA 13 Dec: what he SEES must be what opens: the renderer sends the command and shell it shows; the card changed since = refuse (never open a different one).
    if (!req || req.command !== c.command || (req.shell === "admin") !== admin) return done({ ok: false, error: "the card changed: look at it again" });
    if (!dockAsks.typedCommand(c.command)) return done({ ok: false, error: "several lines: use Copy" });
    lastShellOpenMs = now;
    const child = spawn("powershell.exe", dockAsks.shellLauncherArgs(c.command, admin), { stdio: "ignore", windowsHide: true });   // NOT detached: a detached (no-console) launcher never opened the window (tested 13 Dec)
    const timer = setTimeout(() => done({ ok: true, admin, pending: true }), 120000);
    child.on("error", () => { clearTimeout(timer); done({ ok: false, error: "could not start PowerShell: use Copy" }); });
    child.on("exit", (code) => { clearTimeout(timer); done(code === 0 ? { ok: true, admin } : { ok: false, error: admin ? "Windows did not open it (UAC refused?): use Copy" : "the window did not open: use Copy" }); });
    child.unref();
  } catch (e) { done({ ok: false, error: String(e && e.message || e).slice(0, 200) }); }
}));
function saveApprovalsState(open) {
  const cur = approvalsWindowLib.readState(approvalsStateFile());
  let bounds = cur.bounds, full = cur.full, collapsed = cur.collapsed;
  if (approvalsWin && !approvalsWin.isDestroyed()) { collapsed = !!approvalsWin.__thyraCollapsed; if (!approvalsWin.__thyraSettling) { try { const nb = approvalsWin.getNormalBounds(); if (!approvalsWindowLib.isLost(nb, approvalsWorkAreas())) bounds = nb; } catch (e) { /* keep the old one */ } } if (!collapsed) full = null; else if (approvalsWin.__thyraFull) full = approvalsWin.__thyraFull; }
  approvalsWindowLib.writeState(approvalsStateFile(), { open: open == null ? cur.open : open, onTop: approvalsWin && !approvalsWin.isDestroyed() ? (approvalsWin.isAlwaysOnTop() || !!approvalsWin.__thyraCapture) : cur.onTop, collapsed, bounds, full });   // capture mode is temporary: never saved as 'Top off'
}
// v1.154.1 Always-on-top that holds: the highest topmost band ("screen-saver"), re-asserted on every blur/focus change of any window, on hide/show and every 3 s
// while Top is on (another app's window or a focus change can push a topmost window down the z-order). moveTop() does not take focus; the window has no
// parent/owner and nothing hides it on blur.
// v1.155.6 foreground watcher: one hidden PowerShell prints the foreground window's process name whenever it changes (poll 300 ms, no load). THYRA is re-raised on
// every change to another program and held back only while a capture tool (Lightshot, Snipping Tool overlay, ShareX ...) is in front.
const THYRA_CAPTURE_FG = new Set(["lightshot.exe", "screenclippinghost.exe", "snippingtool.exe", "screensketch.exe", "sharex.exe", "greenshot.exe", "snagit32.exe", "snagiteditor.exe", "screenguide.exe", "picpick.exe", "flameshot.exe"]);
let thyraFg = "", thyraFgProc = null;
function thyraFgIsCapture() { return THYRA_CAPTURE_FG.has(thyraFg); }
function startThyraFgWatcher(onChange) {
  if (thyraFgProc) return;
  try {
    // 2026-12-07: user32 type from the precompiled hash-pinned SecNative.dll (Add-Type's random temp DLLs were flagged by Defender); old Add-Type is the fallback
    const fgp = require("./foregroundProbe");
    const ps = fgp.withNative("Add-Type -Namespace T -Name F -MemberDefinition '[DllImport(\"user32.dll\")]public static extern IntPtr GetForegroundWindow();[DllImport(\"user32.dll\")]public static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);'") + ";" +
      // v1.182.1: Get-Process (which lists all ~940 processes, ~0.1 CPU-s per call) only when the foreground window or its pid changed; it ran every 300 ms and cost 0.3 of a core nonstop (FreezeRecorder/PcMonitor audit 2026-11-30)
      "$l='';$k='';while($true){$h=0;$p=0;try{$h=[T.F]::GetForegroundWindow();[void][T.F]::GetWindowThreadProcessId($h,[ref]$p);$x=[string]$h+':'+$p}catch{$x='?'};if($x -ne $k){$k=$x;try{$n=(Get-Process -Id $p -ErrorAction Stop).ProcessName+'.exe'}catch{$n='?';$k=''};if(($n+$h) -ne $l){$l=$n+$h;[Console]::Out.WriteLine('FG '+$n);[Console]::Out.Flush()}};Start-Sleep -Milliseconds 300}";
    const cp = require("child_process").spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", ps], { windowsHide: true, stdio: ["ignore", "pipe", "ignore"], env: Object.assign({}, process.env, { AD_SECNATIVE: fgp.secNativeDir() }) });
    thyraFgProc = cp; let buf = "";
    cp.stdout.on("data", (d) => { buf += d.toString(); let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line.startsWith("FG ")) { thyraFg = line.slice(3).toLowerCase(); try { onChange(thyraFg); } catch (e) { /* cosmetic */ } } } });
    cp.on("exit", () => { thyraFgProc = null; });
    app.on("will-quit", () => { try { cp.kill(); } catch (e) { /* gone */ } });
  } catch (e) { thyraFgProc = null; }
}
function assertApprovalsOnTop(w, soft) {
  try {
    if (!w || w.isDestroyed() || !w.isAlwaysOnTop() && !w.__thyraWantTop) return;
    w.__thyraWantTop = true;
    // soft (blur / focus / 3 s timer): only restore a Top flag that was lost. A window that is still topmost is NOT raised again, because a
    // screenshot overlay (Lightshot, Snipping Tool) is created topmost and takes focus; re-raising THYRA over it blocked screenshots (Iddo 2026-11-07).
    // v1.155.5: a flag that is still set is re-raised again (the 11-07 "never re-raise" left THYRA buried under other topmost windows), but only
    // while one of OUR windows has focus: a snipping overlay takes focus from us, so during a screenshot nothing is raised and the capture works;
    // the next focus change back to Agent Desktop puts THYRA on top again (the momentary drop Iddo suggested 2026-11-07).
    // v1.155.6: the guard is now "is a capture tool in front", not "is one of our windows focused": Claude Desktop is itself a topmost window, so when Iddo clicked it
    // none of ours had focus, nothing re-raised THYRA and Claude (activated later, same topmost band) stayed above it (Iddo 2026-11-09).
    if (soft && w.isAlwaysOnTop()) { if (thyraFgIsCapture() || soft !== "fg") return;   // v1.158.1: only a change of foreground program re-raises; the 1 s timer / blur / show never do (Lightshot's overlay takes no foreground, so the timer put THYRA over it, Iddo 2026-11-14)
      if (w.isVisible() && !w.isMinimized()) w.moveTop(); return; }
    w.setAlwaysOnTop(true, "screen-saver");
    if (w.isVisible() && !w.isMinimized()) w.moveTop();
  } catch (e) { /* cosmetic */ }
}
// v1.190.1 (Iddo 2026-12-05, "where is thyra"): the dock was open, "visible", not minimized, yet stranded at -32000. Put it back on its saved place (or the primary screen).
function recoverLostApprovalsWindow(w) {
  try {
    if (!w || w.isDestroyed() || !approvalsWindowLib.isLost(w.getBounds(), approvalsWorkAreas())) return false;
    const st = approvalsWindowLib.readState(approvalsStateFile());
    const good = approvalsWindowLib.clampBounds(st.bounds, approvalsWorkAreas(), w.__thyraCollapsed ? approvalsWindowLib.TAB : approvalsWindowLib.MIN);
    logStuckWatchdog("THYRA dock was off every screen, bringing it back");
    if (w.isMinimized()) w.restore();
    w.setBounds(good); w.setBounds(good);   // twice: the first call can use the old screen's scale
    return true;
  } catch (e) { return false; }
}
function openApprovalsWindow() {
  if (approvalsWin && !approvalsWin.isDestroyed()) { approvalsWin.__thyraUserMin = false; if (approvalsWin.isMinimized()) approvalsWin.restore(); approvalsWin.show(); recoverLostApprovalsWindow(approvalsWin); return; }
  const st = approvalsWindowLib.readState(approvalsStateFile());
  const was = st.collapsed ? approvalsWindowLib.TAB : approvalsWindowLib.MIN;   // a collapsed window is a small tab
  const b = approvalsWindowLib.clampBounds(st.bounds, approvalsWorkAreas(), was);
  approvalsWin = new BrowserWindow({
    ...b, minWidth: Math.min(was.width, 120), minHeight: Math.min(was.height, 28), show: false, autoHideMenuBar: true,
    title: "THYRA - Approvals", backgroundColor: "#fff8f4", skipTaskbar: true,   // one taskbar button only (Agent Desktop's); the dock is reached by its tray icon, Ctrl+Alt+A or the chip
    icon: thyraIcon(false),
    webPreferences: { preload: path.join(__dirname, "approvals-window-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  const w = approvalsWin;
  w.__thyraCollapsed = !!st.collapsed; w.__thyraFull = st.full || null; w.__thyraSettling = true;
  w.setMenuBarVisibility(false);
  w.__thyraWantTop = !!st.onTop;
  if (st.onTop) assertApprovalsOnTop(w);
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.__thyraWantTop = !!st.onTop;
  const reassert = (why) => {
    // v1.155.9: Win+D / "Show desktop" / another program minimizing or hiding the dock must not make it vanish (it has no taskbar button): bring it back unless the owner minimized it with its own button.
    try { if (!w.isDestroyed() && !w.__thyraUserMin && !w.__thyraCapture) { if (w.isMinimized()) { logStuckWatchdog("THYRA dock was minimized by something else, restoring"); w.restore(); } else if (!w.isVisible()) { logStuckWatchdog("THYRA dock was hidden by something else, showing"); w.showInactive(); } if (!w.__thyraSettling && !w.isMinimized()) recoverLostApprovalsWindow(w); } } catch (e) { /* cosmetic */ }
    if (w.__thyraWantTop) assertApprovalsOnTop(w, why === "fg" ? "fg" : true);
  };
  w.on("minimize", () => setTimeout(reassert, 150)); w.on("restore", () => { w.__thyraUserMin = false; });
  startThyraFgWatcher(() => { if (!w.isDestroyed() && w.__thyraWantTop) setTimeout(() => reassert("fg"), 80); });   // v1.155.6: re-raise whenever another program (Claude Desktop ...) comes to the front
  w.on("blur", () => setTimeout(reassert, 50)); w.on("show", reassert); w.on("restore", reassert);
  const topTimer = setInterval(() => { if (w.isDestroyed()) clearInterval(topTimer); else reassert(); }, 1000); topTimer.unref();
  const appEv = () => setTimeout(reassert, 50); app.on("browser-window-blur", appEv); app.on("browser-window-focus", appEv);
  w.once("closed", () => { clearInterval(topTimer); app.removeListener("browser-window-blur", appEv); app.removeListener("browser-window-focus", appEv); });
  w.once("ready-to-show", () => { if (!w.isDestroyed()) w.showInactive(); notifyApprovalsChanged(true); });   // never steals focus from what the owner is typing
  let dockSettled = false;
  const later = () => { if (!dockSettled) return; clearTimeout(approvalsSaveTimer); approvalsSaveTimer = setTimeout(() => { if (!w.isDestroyed()) saveApprovalsState(true); }, 400); };
  w.on("move", later); w.on("resize", later);
  // v1.155.1: Electron creates a window with the PRIMARY screen's scale, so on a smaller / differently scaled screen the size came out wrong and that wrong size was then saved.
  // Re-apply the saved bounds once the window is there (twice, the second after the screen change has settled), and only start saving after that.
  const target = approvalsWindowLib.clampBounds(st.bounds, approvalsWorkAreas(), was);
  const reapply = () => { try { if (!w.isDestroyed() && !w.__thyraCollapsed) w.setBounds(target); } catch (e) { /* cosmetic */ } };
  w.once("ready-to-show", () => { reapply(); setTimeout(reapply, 300); });
  setTimeout(() => { dockSettled = true; w.__thyraSettling = false; if (!w.isDestroyed()) saveApprovalsState(true); }, 2000);
  w.on("closed", () => { clearTimeout(approvalsSaveTimer); approvalsWin = null; if (!approvalsQuitting) approvalsWindowLib.writeState(approvalsStateFile(), Object.assign(approvalsWindowLib.readState(approvalsStateFile()), { open: false })); notifyApprovalsChanged(true); refreshApprovalsTray(); });
  w.loadFile(path.join(__dirname, "renderer", "approvals-window.html"));
  saveApprovalsState(true);
  refreshApprovalsTray();
}
// Collapse to a small tab (when it blocks the work) and back; the full size is remembered and restored in the same place.
function toggleApprovalsCollapse() {
  const w = approvalsWin; if (!w || w.isDestroyed()) return false;
  const T = approvalsWindowLib.TAB, wa = () => approvalsWorkAreas();
  if (!w.__thyraCollapsed) {
    const nb = w.getNormalBounds(); w.__thyraFull = nb; w.__thyraCollapsed = true;
    w.setMinimumSize(Math.min(T.width, 120), Math.min(T.height, 28));
    w.setBounds(approvalsWindowLib.clampBounds({ x: nb.x, y: nb.y, width: T.width, height: T.height }, wa(), T));
  } else {
    const cur = w.getNormalBounds(), f = w.__thyraFull || approvalsWindowLib.DEFAULT; w.__thyraCollapsed = false;
    w.setMinimumSize(approvalsWindowLib.MIN.width, approvalsWindowLib.MIN.height);
    w.setBounds(approvalsWindowLib.clampBounds({ x: cur.x, y: cur.y, width: f.width, height: f.height }, wa()));
    w.__thyraFull = null;
  }
  saveApprovalsState(true);
  return !!w.__thyraCollapsed;
}
function closeApprovalsWindow() { if (approvalsWin && !approvalsWin.isDestroyed()) approvalsWin.close(); }
function toggleApprovalsWindow() {
  if (approvalsWin && !approvalsWin.isDestroyed()) { if (approvalsWin.isMinimized()) { approvalsWin.restore(); approvalsWin.showInactive(); } else closeApprovalsWindow(); }   // minimized: one click / the shortcut brings it back
  else openApprovalsWindow();
}
function refreshApprovalsTray() {
  if (!approvalsTray) return;
  const open = !!(approvalsWin && !approvalsWin.isDestroyed());
  approvalsTray.setContextMenu(Menu.buildFromTemplate([
    { label: open ? "Close the approvals window" : "Open the approvals window", click: () => toggleApprovalsWindow() },
    { label: "Show Agent Desktop", click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } } },
  ]));
}
function initApprovalsDock() {
  mainWindow.on("closed", () => { approvalsQuitting = true; closeApprovalsWindow(); });
  // v1.154.0 one count for everything that waits on the owner: permission prompts + asks from the last 3 days (tray tooltip, dock window title; the chip counts the same in the renderer)
  let lastAskKey = null, approvalsTrayBadge = false;
  let badgeBusy = false;   // v1.200.2: a slow read must not stack a second one on top of it
  const badge = async () => {
    if (badgeBusy) return;
    badgeBusy = true;
    try {
      const rows = await dockAskRows(), n = approvalItems().length + dockAsks.recentCount(rows);
      if (approvalsTray) { if (!!n !== approvalsTrayBadge) { approvalsTrayBadge = !!n; try { approvalsTray.setImage(thyraIcon(approvalsTrayBadge)); } catch (e) { /* icon only */ } } }
      if (approvalsTray) approvalsTray.setToolTip(n ? "Agent Desktop - " + n + " waiting for you" : "Agent Desktop - nothing waiting");
      if (approvalsWin && !approvalsWin.isDestroyed()) approvalsWin.setTitle(n ? "THYRA - " + n + " waiting" : "THYRA - Approvals");
      const k = dockAsks.listKey(rows);
      if (lastAskKey !== null && k !== lastAskKey) { for (const w of [mainWindow, approvalsWin]) { if (w && !w.isDestroyed()) w.webContents.send("approvals-changed"); } }
      lastAskKey = k;
    } catch (e) { /* the badge is cosmetic */ }
    finally { badgeBusy = false; }
  };
  setInterval(badge, 5000).unref(); setTimeout(badge, 2000);
  app.on("before-quit", () => { approvalsQuitting = true; try { saveApprovalsState(undefined); } catch (e) { /* quitting */ } });
  if (!testMode.TEST_MODE) {   // a sandbox instance must never take the real tray slot or the owner's shortcut
    try {
      approvalsTray = new Tray(thyraIcon(false));
      approvalsTray.setToolTip("Agent Desktop - approvals");
      approvalsTray.on("click", () => toggleApprovalsWindow());
      refreshApprovalsTray();
    } catch (e) { logStuckWatchdog(`approvals tray failed: ${e.message}`); }
    try { if (!globalShortcut.register("CommandOrControl+Alt+A", () => toggleApprovalsWindow())) logStuckWatchdog("approvals shortcut Ctrl+Alt+A is taken by another program"); } catch (e) { /* no shortcut */ }
    // Capture mode (Iddo 2026-11-07): a screen-saver-level topmost window sits above the snipping overlay and blocks screenshots; Ctrl+Alt+P drops Top for 30 s, then puts it back.
    const thyraCaptureEnd = (w) => { try { if (w.__thyraCaptureTimer) clearTimeout(w.__thyraCaptureTimer); w.__thyraCaptureTimer = null; w.__thyraCapture = false; if (!w.isDestroyed()) { w.__thyraWantTop = true; assertApprovalsOnTop(w); } } catch (e) { /* cosmetic */ } };
    try {
      const okP = globalShortcut.register("CommandOrControl+Alt+P", () => {
        const w = approvalsWin; if (!w || w.isDestroyed()) return;
        if (w.__thyraCapture) { thyraCaptureEnd(w); logStuckWatchdog("THYRA capture mode ended early (Ctrl+Alt+P)"); return; }   // second press = back on top now
        if (!w.__thyraWantTop && !w.isAlwaysOnTop()) return;   // Top is off already: nothing blocks
        w.__thyraCapture = true; w.__thyraWantTop = false;
        w.setAlwaysOnTop(false); try { w.setAlwaysOnTop(false, "normal"); } catch (e) { /* level optional */ }
        logStuckWatchdog("THYRA capture mode on for 30 s (Ctrl+Alt+P)");
        w.__thyraCaptureTimer = setTimeout(() => thyraCaptureEnd(w), 30000);
      });
      logStuckWatchdog(okP && globalShortcut.isRegistered("CommandOrControl+Alt+P") ? "THYRA capture shortcut Ctrl+Alt+P registered" : "THYRA capture shortcut Ctrl+Alt+P is taken by another program");
    } catch (e) { logStuckWatchdog("THYRA capture shortcut failed: " + e.message); }
    // Auto capture mode (Iddo 2026-11-07: he forgets / cannot press Ctrl+Alt+P): while a screenshot tool is running THYRA drops Top by itself, and goes back 2 s after the tool closes.
    {
      const SHOT = new Set(["screenclippinghost.exe", "snippingtool.exe", "screensketch.exe", "sharex.exe", "greenshot.exe", "snagit32.exe", "snagiteditor.exe", "screenguide.exe"]);
      let shotBusy = false, shotGone = 0;
      const shotTimer = setInterval(() => {
        const w = approvalsWin; if (shotBusy || !w || w.isDestroyed()) return;
        // v1.167.2: a `tasklist` every 3 s on a 700-process PC was constant churn; nothing to do unless THYRA is on top or in capture mode
        if (!w.__thyraCapture && !w.__thyraWantTop && !w.isAlwaysOnTop()) return;
        shotBusy = true;
        require("child_process").execFile("tasklist", ["/NH", "/FO", "CSV"], { windowsHide: true, timeout: 5000, maxBuffer: 4 * 1024 * 1024 }, (err, out) => {
          shotBusy = false;
          try {
            if (err || w.isDestroyed()) return;
            const on = String(out).toLowerCase().split("\n").some((l) => SHOT.has((l.split('","')[0] || "").replace(/"/g, "").trim()));
            if (on) {
              shotGone = 0;
              if (!w.__thyraCapture && (w.__thyraWantTop || w.isAlwaysOnTop())) { w.__thyraCapture = true; w.__thyraAuto = true; w.__thyraWantTop = false; w.setAlwaysOnTop(false); logStuckWatchdog("THYRA capture mode on (screenshot tool running)"); }
            } else if (w.__thyraCapture && w.__thyraAuto) {
              if (++shotGone >= 2) { w.__thyraAuto = false; thyraCaptureEnd(w); logStuckWatchdog("THYRA capture mode off (screenshot tool closed)"); }
            }
          } catch (e) { /* cosmetic */ }
        });
      }, 8000);
      shotTimer.unref();
    }
    app.on("will-quit", () => { try { globalShortcut.unregisterAll(); } catch (e) { /* quitting */ } });
  }
  if (approvalsWindowLib.readState(approvalsStateFile()).open) setTimeout(() => { try { openApprovalsWindow(); } catch (e) { logStuckWatchdog(`approvals window reopen failed: ${e.message}`); } }, 1500);
}
ipcMain.handle("approvals-window", (event, { action }) => {
  if (!isApprovalsSender(event)) return null;
  const fromDock = !!(approvalsWin && !approvalsWin.isDestroyed() && event.sender === approvalsWin.webContents);
  if (action === "open" && !fromDock) { openApprovalsWindow(); return { ok: true }; }
  if (action === "toggle" && !fromDock) { toggleApprovalsWindow(); return { ok: true }; }
  if (action === "close" && fromDock) { closeApprovalsWindow(); return { ok: true }; }
  if (action === "ontop-toggle" && fromDock) { const on = !approvalsWin.isAlwaysOnTop(); approvalsWin.__thyraWantTop = on; if (on) assertApprovalsOnTop(approvalsWin); else approvalsWin.setAlwaysOnTop(false); saveApprovalsState(true); return { ok: true, onTop: on }; }
  if (action === "minimize" && fromDock) { approvalsWin.__thyraUserMin = true; approvalsWin.minimize(); return { ok: true }; }
  if (action === "collapse-toggle" && fromDock) { return { ok: true, collapsed: toggleApprovalsCollapse() }; }
  if (action === "state") return { open: !!(approvalsWin && !approvalsWin.isDestroyed()), onTop: approvalsWin && !approvalsWin.isDestroyed() ? approvalsWin.isAlwaysOnTop() : true, collapsed: !!(approvalsWin && !approvalsWin.isDestroyed() && approvalsWin.__thyraCollapsed), minimized: !!(approvalsWin && !approvalsWin.isDestroyed() && approvalsWin.isMinimized()) };
  return { ok: false };
});
// sandbox only: fake waiting agents (see src/approvalsTestHook.js); does nothing unless the test mode and AGENT_DESKTOP_FAKE_APPROVALS are both set
require("./approvalsTestHook").install({ testMode, ptySessions, dialogTails, dialogLongTails, trackDialog });
// v1.210.0 Prompt Maker window (separate small window, voice, run log): all logic in src/promptMakerWindow.js
require("./promptMakerWindow").register({ app, BrowserWindow, ipcMain, screen, session: require("electron").session, getMain: () => mainWindow, owner: () => { try { return require("./appConfig").get("ownerName") || ""; } catch (e) { return ""; } } });
// v1.216.0 Roster tab: on/off switch, per-agent rows, recent decisions, UNSEALED notes (src/rosterSwitch.js). Notes go through sendToAgentChat (same path as THYRA Ideas > Send to).
require("./rosterSwitch").register({ ipcMain, root: (testMode.TEST_MODE && process.env.AGENT_DESKTOP_ROSTER_ROOT) || path.join(__dirname, "..", ".."),
  // v1.217.0 read only: who is working now (Claude Code's session registry) and the week's usage reading
  sessionsDir: () => ownerDirs().sessionsDir,
  usageFile: () => testGuard.usageNowPath(),
  isMain: (event) => { try { return !!(mainWindow && !mainWindow.isDestroyed() && event.sender === mainWindow.webContents); } catch (e) { return false; } },
  agents: () => listAgents({ noAvatar: true }).map((a) => ({ folder: a.folderName, display: a.displayName })).filter((a) => a.folder),
  deliver: (agent, text) => sendToAgentChat(agent, text),
  // v1.216.1 Roster v2: tasks via tasks.py (async execFile, cached in rosterTasks.js); cards from dockAskRows (async). Answers go through the existing dock-ask-answer (sealed) path, not a Roster channel.
  tasksRun: (args) => new Promise((resolve, reject) => { const py = thyraCfg("pythonExe"), tool = thyraCfg("tasksTool"); if (!py || !tool) return reject(new Error("no tasks tool")); require("child_process").execFile(py, [tool].concat(args), { timeout: 20000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(out))); }),
  askRows: () => dockAskRows(),
  owner: () => { try { return require("./appConfig").get("ownerName") || ""; } catch (e) { return ""; } } });
// v1.211.3: "Open agent" on a row that cannot be answered from the dock: brings the main window to that agent's tab (only for an agent that has a pending row)
ipcMain.handle("approvals-open-agent", (event, { agentPath } = {}) => {
  if (!isApprovalsSender(event) || typeof agentPath !== "string" || !approvalPending.has(agentPath)) return { ok: false };
  try { focusMainWindow(); } catch (e) {}
  try { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("select-agent-tab", { agentPath }); } catch (e) {}
  return { ok: true };
});
ipcMain.handle("approvals-list", (event) => {
  if (!isApprovalsSender(event)) return { ok: false, items: [] };
  return { ok: true, items: approvalItems(), docked: !!(approvalsWin && !approvalsWin.isDestroyed() && approvalsWin.isVisible()) };
});
// decisions: [{agentPath, since, needs, answer}] exactly as drawn. Sequential, 250 ms apart, each re-checked by answerApproval.
ipcMain.handle("approvals-decide", async (event, { decisions, via }) => {
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window", results: [] };
  const shown = Array.isArray(decisions) ? decisions.map((d) => (d && typeof d.needs === "string") ? d.needs : null) : [];
  const c = approvalsPopup.checkBatch(decisions);
  if (!c.ok) return { ok: false, error: c.error, results: [] };
  const how = via === "all" ? "popup-all" : "popup-item";
  const results = [];
  for (let i = 0; i < c.decisions.length; i++) {
    const d = c.decisions[i];
    const r = shown[i] == null ? { ok: false, reason: "no displayed request to check against" } : answerApproval(d.agentPath, d.answer, d.since, how, shown[i]);
    if (!r.ok) approvalsLog({ agent: d.agentPath, answer: d.answer, via: how, since: d.since, needs: shown[i] || "", result: "refused", reason: String(r.reason).slice(0, 200) });
    results.push({ agentPath: d.agentPath, ok: !!r.ok, reason: r.reason || "" });
    if (i < c.decisions.length - 1) await new Promise((res) => setTimeout(res, 250));
  }
  notifyApprovalsChanged();
  return { ok: true, results };
});
function typeIntoPty(agentPath, text) {
  const s = ptySessions.get(agentPath);
  if (!s || !s.proc) return;
  text = require("./pasteText").cleanPasteText(text); // v1.96.0: text only, never key sequences inside the paste
  logSentInput(agentPath, text);
  writeToPtyChunked(s.proc, agentPath, "\x1b[200~" + text);
  setTimeout(() => writeToPtyChunked(s.proc, agentPath, "\x1b[201~"), 30);
  setTimeout(() => writeToPtyChunked(s.proc, agentPath, "\r"), 230);
}
const connHealth = require("./connectionHealth").create({
  log: (line) => logStuckWatchdog(line),
  emit: (agentPath, snap) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("connection-state", snap);
  },
  shouldRetry: (agentPath) => {
    if (heartbeatQuitting) return false;
    if (testMode.TEST_MODE && !testMode.liveAgentsPermitted()) return false;
    try {
      const cfg = readJsonFile(path.join(agentPath, "agent_config.json"));
      if (cfg && cfg.paused) return false;
    } catch (e) { /* no config: fall through to the folder check */ }
    return fs.existsSync(agentPath);
  },
  sessionKind: (agentPath) => {
    const s = ptySessions.get(agentPath);
    return !s ? null : s.starting ? "starting" : "real";
  },
  reconnect: async (agentPath, size) => {
    if (ptySessions.has(agentPath)) return;
    const held = takeLateInputs(agentPath);
    ptySessions.set(agentPath, { starting: true, pendingInput: held, heldAt: claimTakenTimes(agentPath) });
    try {
      await startTerminalSession(agentPath, sessionCwdFor(agentPath), size && size.cols, size && size.rows, undefined, false, false, "connhealth-reconnect");
    } catch (e) {
      // v1.67.3: a failed attempt must not swallow the input it was carrying - keep it for the next attempt
      dropPlaceholder(agentPath);
      throw e;
    }
  },
  restartSession: (agentPath) => restartAgentSession(agentPath),
  screenShows: (agentPath, snippet) => {
    const strip = (x) => String(x).replace(/\s+/g, "");
    const want = strip(snippet || "").slice(-30);
    return want.length >= 3 && strip(dialogTails.get(agentPath) || "").includes(want);
  },
  isIdleAndQuiet: (agentPath, sinceMs) => {
    const cwd = sessionCwdPath(agentPath);
    const act = getSessionActivity(cwd);
    if (act && act.working) return false;
    const mt = getLatestTranscriptMtimeMs(cwd);
    return mt == null || mt < sinceMs;
  },
  isWorking: (agentPath) => {
    const act = getSessionActivity(sessionCwdPath(agentPath));
    return !!(act && act.working);
  },
  wasInterrupted: (agentPath) => {
    const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath));
    if (!nt) return false;
    const fd = fs.openSync(nt.jsonlPath, "r");
    try {
      const len = Math.min(16384, nt.size);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, nt.size - len);
      return /Request interrupted/.test(buf.toString("utf-8"));
    } finally { fs.closeSync(fd); }
  },
  nudge: (agentPath, text) => typeIntoPty(agentPath, text),
  // v1.68.0 stuck Enter (see connectionHealth.js)
  inputHoldsText: (agentPath, snippet) => inputHoldsUnsentText(agentPath, snippet),
  transcriptHas: (agentPath, text, sinceMs) => transcriptTailHasText(agentPath, text, sinceMs),
  // v1.68.1: the renderer presses it, through the same per-session write chain as every message (a bare write from
  // here could land inside the next message's bracketed paste)
  pressEnter: (agentPath) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("press-enter", { agentPath });
  },
  // v1.69.4 recovery ladder: keys go through the renderer's per-session write chain, like every message
  sendKeys: (agentPath, steps) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("send-keys", { agentPath, steps });
  },
  resetScreen: () => { /* the Ctrl+C gate (can-send-ctrlc) clears the screen text itself, after it has checked the box */ },
  screenState: (agentPath, snippet, fullText) => screenStateFor(agentPath, snippet, fullText),
  reattachClient: (agentPath, reason) => reattachClient(agentPath, reason),
});
// v1.69.4: what the agent's screen shows right now, for the ladder and the failure log.
// Evidence the attach CLIENT is dead although the pty object exists (experiment 2026-10-04): another `claude attach` kicked it
// ("Session opened in another window"), or two Ctrl+C detached it (the `claude agents` dashboard is on screen), or `claude logs`
// shows a CLI screen while the attach screen is blank (probed in the background, only when the attach has been silent for 15 s
// and the agent is not working). Silence alone is never evidence: a healthy idle CLI is silent.
function claudeLogsTail(agentPath) {
  return new Promise((resolve) => {
    try {
      const sess = ptySessions.get(agentPath);
      const id = sess && sess.agentId ? String(sess.agentId).slice(0, 8) : null;
      if (!id || !/^[0-9a-f]{8}$/i.test(id) || !sess.shell) return resolve(null);
      execFile(sess.shell, ["logs", id], { windowsHide: true, timeout: 8000, env: sess.spawnEnv, maxBuffer: 1024 * 1024 }, (err, stdout) => resolve(err && !stdout ? null : stripTerminalCodes(String(stdout || ""))));
    } catch (e) { resolve(null); }
  });
}
function isWorkingNow(agentPath) {
  try { const act = getSessionActivity(sessionCwdPath(agentPath)); return !!(act && act.working); } catch (e) { return false; }
}
function attachDeadEvidence(agentPath) {
  const s = ptySessions.get(agentPath);
  if (!s || !s.proc || s.starting) return null;
  const ev = deliveryScreen.attachEvidence(dialogTails.get(agentPath) || "");
  if (ev) return ev;
  if (s.attachBlankAt && Date.now() - s.attachBlankAt < 120000) return "blank-attach";
  // silent for a while: ask `claude logs` in the background (never blocks a send); a contradiction is remembered for 2 min
  if (!isWorkingNow(agentPath) && deliveryScreen.attachHealth({ alive: true, now: Date.now(), attachedAt: s.attachedAt, dataBytes: s.dataBytes }) && Date.now() - (s.attachProbeAt || 0) > 60000) {
    s.attachProbeAt = Date.now();
    claudeLogsTail(agentPath).then((logs) => {
      if (logs && ptySessions.get(agentPath) === s && deliveryScreen.screensDiffer(dialogTails.get(agentPath) || "", logs)) s.attachBlankAt = Date.now();
    }).catch(() => {});
  }
  return null;
}
function screenStateFor(agentPath, snippet, fullText) {
  const tail = dialogTails.get(agentPath) || "";
  const s = ptySessions.get(agentPath);
  const dead = !s || !s.proc;
  const deadAttach = dead ? null : attachDeadEvidence(agentPath);
  const working = isWorkingNow(agentPath);
  const DS = deliveryScreen;
  return {
    cause: DS.classify(tail, snippet, { deadPty: dead, working, deadAttach }),
    deadAttach, stacked: DS.stackedNewlines(tail, snippet),
    holds: !dead && inputHoldsUnsentText(agentPath, snippet),
    dialog: promptLikelyOpen(agentPath), queued: DS.isQueued(tail, snippet),
    working: working || DS.isWorkingScreen(tail, snippet),
    ctrlCAgain: DS.ctrlCAgainShown(tail), seen: tail.length > 0,
    lines: DS.lastLines(tail, 25, 1500, fullText || snippet),
  };
}
// v1.69.4: re-spawn ONLY the `claude attach` client of an agent (kicked / detached / dead), the bg agent keeps running. Input that
// arrives meanwhile queues in the placeholder and is replayed into the new client once (the same mechanism as a fresh open).
const reattaching = new Set();
// Returns true (re-attached), "busy" (another re-attach or a starting placeholder is in flight: not a failure), "gone" (no live client
// to replace) or false (the spawn failed; the placeholder is dropped so connection health can retry at once, and it is told).
async function reattachClient(agentPath, reason) {
  const live = ptySessions.get(agentPath);
  if (reattaching.has(agentPath) || (live && live.starting)) return "busy";
  if (!live || !live.proc || !live.agentId) return "gone";
  reattaching.add(agentPath);
  logStuckWatchdog(`attach: ${agentPath} path=reattach-client oldpid=${live.proc.pid} reason=${String(reason).slice(0, 200)}`);
  try { clearInterval(live.archiveTimer); } catch (e) {}
  ptySessions.set(agentPath, { starting: true, pendingInput: [] }); // the old client's exit then finds a placeholder and does nothing
  killProcessTree(live.proc); // the winpty agent child too (a plain kill can leave it behind: live check on Windows)
  dialogTails.set(agentPath, ""); dialogLongTails.set(agentPath, "");
  try {
    await startTerminalSession(agentPath, live.sessionCwd, live.cols, live.rows, live.agentId, true, false, "reattach-client");
    return true;
  } catch (e) {
    dropPlaceholder(agentPath);
    logStuckWatchdog(`attach: ${agentPath} path=reattach-client FAILED: ${e && e.message}; no session now, connection health retries`);
    try { connHealth.onAttachFailed(agentPath, "re-attach failed: " + (e && e.message), { cols: live.cols, rows: live.rows }); } catch (e2) {}
    return false;
  } finally {
    reattaching.delete(agentPath);
  }
}
// Ctrl+C rule (v1.69.4): at most one per agent per 10 s, only when the CURRENT screen shows text in the input box (on an empty
// box it prints "Press Ctrl-C again to detach" and a second one DETACHES the client), never with a dialog / working agent /
// dashboard on screen. The gate clears the screen text so the next read shows only what the CLI repaints after the clear.
const ctrlCAt = new Map();
function ctrlCAllowed(agentPath, text) {
  const s = ptySessions.get(agentPath);
  if (!s || !s.proc || s.starting) return false;
  if (Date.now() - (ctrlCAt.get(agentPath) || 0) < 10000) return false;
  const tail = dialogTails.get(agentPath) || "";
  if (deliveryScreen.attachEvidence(tail) || deliveryScreen.ctrlCAgainShown(tail) || promptLikelyOpen(agentPath) || isWorkingNow(agentPath)) return false;
  if (!inputHoldsUnsentText(agentPath, text)) return false;
  ctrlCAt.set(agentPath, Date.now());
  dialogTails.set(agentPath, ""); dialogLongTails.set(agentPath, "");
  return true;
}
ipcMain.handle("can-send-ctrlc", (event, { agentPath, text }) => ctrlCAllowed(agentPath, text));
// true/false = the agent's newest transcript (last 1 MB) does / does not contain the message (via its longest plain
// run of characters); null = cannot tell (nothing to look for, or no transcript). Only a transcript written since
// `sinceMs` counts, so an identical older message does not read as delivered.
function transcriptTailHasText(agentPath, text, sinceMs) {
  try {
    const runs = String(text || "").match(/[\p{L}\p{N} ]{14,}/gu) || [];
    const needle = runs.sort((x, y) => y.length - x.length)[0];
    if (!needle) return null;
    require("./archive").invalidateAgentCache(sessionCwdPath(agentPath)); // v1.128.1: see a brand-new transcript file at once
    const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath));
    if (!nt) return null;
    // v1.128.1: a FRESH stat of the file - nt.size comes from the shared cache and can be several seconds old, which made the
    // read miss a message written in that window (found 2026-10-16: 23 of 26 "not confirmed" messages had in fact arrived)
    const fst = fs.statSync(nt.jsonlPath);
    if (sinceMs && fst.mtimeMs < sinceMs - 1000) return false;
    const fd = fs.openSync(nt.jsonlPath, "r");
    try {
      const len = Math.min(1024 * 1024, fst.size);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, fst.size - len);
      return buf.toString("utf-8").includes(needle.trim().slice(0, 60));
    } finally { fs.closeSync(fd); }
  } catch (e) { return null; }
}
// v1.218.0: a refused REAL message (wake, card answer, peer text; not the keep-going nudge) is kept in the guard's inbox for the live owner copy
// (session_owner\dropped\<agent>__<owner session>.txt, read by session_owner.py waiting()). Returns the file, or "" when nothing was kept.
function parkRefusedMessage(agentPath, text, what) {
  if (what === "the nudge") return "";
  const fo = foreignOwnerNow(sessionCwdFor(agentPath));
  if (!fo) return "";
  if (fo.owner !== true || !fo.sessionId || fo.sessionId === "unknown") {
    logStuckWatchdog(`one-copy: refused ${what} for ${agentPath} NOT parked (${fo.owner === true ? "owner unknown" : "not the owner"}): ${String(text || "").slice(0, 80)}`);
    return "";
  }
  return require("./agentChannel").parkRefused(agentPath, fo.sessionId, "Agent Desktop (" + what + ")", text, ownerDirs());
}
// v1.78.0: the proven verified-delivery path of Keep going (message channel first, pty typing only as a fallback, never typed twice,
// verified in the transcript), hoisted unchanged so My Daily > Decisions reuses EXACTLY the same code. `what` only words the dry-run log.
function deliverToAgentVerified(agentPath, text, what, deliverOpts) {
  const kgDry = () => testMode.TEST_MODE && (!testMode.liveAgentsPermitted() || !testGuard.flowsEnabled());
    if (kgDry()) { logStuckWatchdog(`keepgoing: DRY RUN (test mode, live agents not permitted) - would deliver ${what} to ${agentPath}`); return Promise.resolve({ delivered: false, attempts: 0, dry: true }); }
    if (foreignOwnerNow(sessionCwdFor(agentPath))) { logStuckWatchdog(`one-copy: not delivering ${what} to ${agentPath} - the agent is live outside Agent Desktop`);
      let parked = ""; try { parked = parkRefusedMessage(agentPath, text, what); } catch (e) { parked = ""; } // v1.218.0
      return Promise.resolve({ delivered: false, attempts: 0, refused: true, refusedOnly: true, foreignOwner: true, parked: !!parked, note: parked ? "left in the owner's inbox" : "" });
    }
    const HD = require("./handoffDelivery");
    const contains = (needle) => {
      require("./archive").invalidateAgentCache(sessionCwdPath(agentPath)); // v1.128.1
      const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath));
      if (!nt) return false;
      const fsize = fs.statSync(nt.jsonlPath).size; // v1.128.1: fresh size, not the cached one
      const len = Math.min(64 * 1024, fsize); // M5: the marker is in the newest entries
      const fd = fs.openSync(nt.jsonlPath, "r");
      try { const buf = Buffer.alloc(len); fs.readSync(fd, buf, 0, len, fsize - len); return buf.toString("utf-8").includes(needle); } finally { fs.closeSync(fd); }
    };
    return HD.deliver(text, {
      channelSend: (t, o) => require("./agentChannel").send(agentPath, t, undefined, o),
      channelCancel: (id) => require("./agentChannel").cancel(id),
      // v1.69.2 (B-N1): typed ONCE (deliver's marker rule), never on top of a person's draft, and submitted: nudgeSubmit presses
      // Enter (through the renderer's write chain) when the screen shows exactly this text sitting in the input box.
      ptySend: (t) => {
        if (!(dialogTails.get(agentPath) || "").trim()) throw Object.assign(new Error("nothing known about the screen - not typing the nudge blind"), { refused: true }); // v1.69.3 (L4)
        if (require("./handoffLogic").draftInInputBox((dialogTails.get(agentPath) || "").slice(-600))) throw Object.assign(new Error("the input box holds text - not typing the nudge over it"), { refused: true });
        if (promptLikelyOpen(agentPath)) throw Object.assign(new Error("a prompt is waiting for an answer - not typing the nudge"), { refused: true });
        // 2026-10-20 (Security): never type while a person is mid-keystroke/mouse anywhere on the PC (task: keep-going nudge typed over what Iddo was writing).
        let idleS = 999; try { idleS = require("electron").powerMonitor.getSystemIdleTime(); } catch (e) { /* not available: do not block */ }
        if (idleS < 8) throw Object.assign(new Error(`the person used the keyboard/mouse ${idleS}s ago - not typing the nudge now`), { refused: true });
        typeIntoPty(agentPath, t);
      },
      ptyQueued: () => false,
      nudgeSubmit: async (body) => {
        try {
          const act = getSessionActivity(sessionCwdPath(agentPath));
          if (act && act.working) return false;
          if (promptLikelyOpen(agentPath) || !require("./handoffLogic").boxHoldsNudge(dialogTails.get(agentPath) || "", body)) return false; // v1.69.3 (M2): the whole nudge (unique hid) must be in the box
          if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("press-enter", { agentPath });
          return true;
        } catch (e) { return false; }
      },
      aborted: () => { const at = kgHandoffActive.get(norm_kg(agentPath)); return !!at && Date.now() - at < 50 * 60 * 1000; }, // a handoff started meanwhile: never land the nudge in the old session
      transcriptHas: (m) => contains(m),
      log: (line) => logStuckWatchdog("keepgoing: " + line),
  }, deliverOpts || { ttlSec: 180 });
}
// v1.69.0 "Keep going": an agent that ends a turn announcing a next step nobody is blocking gets one short, calm nudge
// (src/keepGoing.js decides, src/keepGoingGlue.js holds the safety rails). Rides on the 30 s tick above; reads a
// transcript tail only when the transcript changed. Also: the fresh session after a handoff is told to continue at once.
let keepGoing = null;
const kgHandoffActive = new Map(); // agent -> flagged-at ms: handoff flow running in the renderer (M4); entries expire after 50 min
const norm_kg = (p) => String(p || "").replace(/[\\/]+$/, "").toLowerCase();
// L4: only known agent folders, and a handoff file that lives inside that agent's own folder
function kgKnownAgent(agentPath) {
  try { return listAgents().some((a) => norm_kg(a.path) === norm_kg(agentPath)); } catch (e) { return false; }
}
try {
  const keepGoingFile = () => path.join(app.getPath("userData"), "keepgoing.json");
  const throttleFile = () => testGuard.usageNowPath(); // v1.121.0: AGENT_DESKTOP_THROTTLE_FILE or the configured usageNowFile; null = no usage file here
  const kgTestPaths = () => (testMode.TEST_MODE && testGuard.flowsEnabled() && process.env.AGENT_DESKTOP_KEEPGOING_AGENTS ? process.env.AGENT_DESKTOP_KEEPGOING_AGENTS.split(";").filter(Boolean) : []);
  const kgDry = () => testMode.TEST_MODE && (!testMode.liveAgentsPermitted() || !testGuard.flowsEnabled()); // v1.77.2: also dry unless fixtures opt in (AGENT_DESKTOP_TEST_ENABLE_FLOWS=1)
  keepGoing = require("./keepGoingGlue").create({
    log: (line) => logStuckWatchdog(line),
    ctx: () => featureCtx.keepGoing(), // owner name + task tool for the texts agents are sent
    // v1.136.1-pre: the Task List's "always continue to the next task" switch (global or this agent's) counts as relentless mode; the agent's FOLDER name names its store
    taskAutoContinue: (agentPath) => { const c = featureCtx.keepGoing(); return !!(c && c.tasksTool) && require("./taskAutoContinue").autoContinueFor({ tasksTool: c.tasksTool, agentName: agentPath }); },
    emit: (agentPath, snap) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("keepgoing-state", snap); },
    agents: () => {
      const out = [];
      for (const [p, s] of ptySessions) if (s && !s.starting && s.proc) out.push(p);
      for (const p of kgTestPaths()) if (!out.includes(p)) out.push(p);
      return out.filter((p) => !foreignOwnerNow(sessionCwdPath(p), undefined, 1500)); // v1.190.0; no mkdir: this runs for every agent every 30 s
    },
    yield: () => yieldToUi(), // declared further down: looked up when called
    stillAttached: (p) => { const s = ptySessions.get(p); return (!!s && !s.starting && !!s.proc) || kgTestPaths().includes(p); },
    // M5: stat-only signature (the glue reads the tail only when it changed)
    sig: (agentPath) => { const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath)); return nt ? nt.mtimeMs + ":" + nt.size : null; },
    handoffActive: (agentPath) => { const at = kgHandoffActive.get(norm_kg(agentPath)); return !!at && Date.now() - at < 50 * 60 * 1000; },
    readTail: (agentPath) => {
      const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath));
      if (!nt) return null;
      const len = Math.min(128 * 1024, nt.size);
      const fd = fs.openSync(nt.jsonlPath, "r");
      try {
        const buf = Buffer.alloc(len);
        fs.readSync(fd, buf, 0, len, nt.size - len);
        return { text: buf.toString("utf-8"), partialFirst: len < nt.size, sig: nt.mtimeMs + ":" + nt.size };
      } finally { fs.closeSync(fd); }
    },
    isWorking: (agentPath) => { const a = getSessionActivity(sessionCwdPath(agentPath)); return !!(a && a.working); },
    getHalt: (agentPath) => getHaltInfo(sessionCwdPath(agentPath)),
    isPaused: (agentPath) => {
      try { return !!readJsonFile(path.join(agentPath, "agent_config.json")).paused; } catch (e) { return false; }
    },
    readThrottle: () => {
      // 2026-10-05 (the owner): when the CPU guard has set its fleet hold (CPU stayed overloaded), keep-going must not wake
      // more agents: report HOLD, which stops every nudge (relentless mode included) until the hold clears.
      try {
        const SL = require("./startLimiter");
        const hf = path.join(require("./cpuGuardInstall").defaultStateDir(), "state", "fleet_hold.json");
        const info = SL.readHoldFile(hf);
        if (info && SL.holdIsActive(info, Date.now(), undefined, info.mtimeMs)) return "CPUHOLD";
      } catch (e) { /* guard files are optional */ }
      try { const lb = loadGovernor && loadGovernor.nudgeBlock(); if (lb) return lb; } catch (e) { /* governor is optional */ } // v1.127.0: "LOADSLOW" while the PC lags
      try { const tf = throttleFile(); if (!tf) return null; const j = readJsonFile(tf); return j && j.fleetThrottle && j.fleetThrottle.state; } catch (e) { return null; }
    },
    // v1.172.0 (owner 2026-11-27): fleetThrottle.backlogFreeze set -> nudge texts never point at the backlog (fail-open: false)
    readBacklogFreeze: () => { try { const tf = throttleFile(); if (!tf) return false; const j = readJsonFile(tf); return !!(j && j.fleetThrottle && j.fleetThrottle.backlogFreeze); } catch (e) { return false; } },
    readAgentCaps: () => { try { const tf = throttleFile(); if (!tf) return null; const j = readJsonFile(tf); return (j && j.agentCaps) || null; } catch (e) { return null; } }, // v1.172.0: per-agent caps, 'hold' = HOLD for that agent
    loadRelease: () => { try { if (loadGovernor) loadGovernor.unreserve(); } catch (e) { /* cosmetic */ } },
    loadWait: (agentPath) => { if (!loadGovernor) return false; const r = loadGovernor.admit("nudge", { label: path.basename(String(agentPath || "")) }); return !r.ok; }, // v1.127.0: the nudge waits for a slot
    readFile: (f) => fs.readFileSync(f, "utf-8").slice(0, 200000),
    // v1.74.0: the usage hard stop binds plain mode only since v1.161.1; it (7d or 5h >= 95%); fail-open (false) on any error
    usageHardStop: () => {
      try {
        const c = require("./archive").getConfirmedRateLimits();
        // v1.75.3: the stop level is config-driven (userData\hardstop.json {"pct": 99}); default and fallback 95. Delete the file to revert.
        let lim = 95;
        try { const hv = Number(JSON.parse(fs.readFileSync(path.join(app.getPath("userData"), "hardstop.json"), "utf-8").replace(/^﻿/, "")).pct); if (hv >= 80 && hv <= 100) lim = hv; } catch (e) { /* no file: 95 */ }
        const um = JSON.parse(fs.readFileSync(testGuard.usageNowPath(), "utf-8").replace(/^﻿/, ""));
        return require("./usageHardStop").hardStop(c, um, lim, Date.now());   // v1.160.1: honours the owner's full-throttle override (7d term ignored)
      } catch (e) { return false; }
    },
    storage: {
      load: () => { try { return readJsonFile(keepGoingFile()); } catch (e) { return {}; } },
      save: (o) => { const tmp = keepGoingFile() + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(o), "utf-8"); fs.renameSync(tmp, keepGoingFile()); },
    },
    // Same reliable path as the handoff prompts: message channel first (acked), pty typing only if the channel is
    // unavailable, never typed twice, verified in the transcript. The agent is idle when this runs.
    deliver: (agentPath, text) => deliverToAgentVerified(agentPath, text, "the nudge", { ttlSec: 180 }),
  });
  // v1.121.0: the heuristics that recognise "waiting for the owner" use the configured name; rebuilt when the setting changes
  try {
    const KG = require("./keepGoing"); const cfgMod = require("./appConfig");
    KG.setOwner(cfgMod.get("ownerName"));
    cfgMod.onChange(() => KG.setOwner(cfgMod.get("ownerName")));
  } catch (e) { /* the neutral wording stays */ }
  ipcMain.handle("keepgoing-get", () => { const c = featureCtx.keepGoing(); return Object.assign({}, keepGoing.getSettings(), { ownerName: c.ownerName, relentlessReady: !!c.ready }); }); // v1.121.0: the screen words its tooltips with the owner name and knows whether the mode can be offered
  ipcMain.handle("keepgoing-set", (event, { agentPath, enabled }) => {
    if (agentPath && !kgKnownAgent(agentPath)) return keepGoing.getSettings();
    return keepGoing.setEnabled(agentPath || null, !!enabled);
  });
  // v1.74.0: "keep working regardless" (agentPath, or null = fleet). Only the UI can set it; never an agent or a peer message.
  ipcMain.handle("keepgoing-set-relentless", (event, { agentPath, on }) => {
    if (agentPath && !kgKnownAgent(agentPath)) return keepGoing.getSettings();
    // "keep working regardless" sends agents to the task tool: switching it ON needs the tool (Setup); switching it OFF always works
    if (on && !featureCtx.keepGoing().ready) return Object.assign({}, keepGoing.getSettings(), { ok: false, reason: "needs-setup" });
    return keepGoing.setRelentless(agentPath || null, !!on);
  });
  // M4: the renderer lists the agents whose handoff flow is saving / resetting / resuming; no nudges for them
  ipcMain.on("keepgoing-handoff-active", (event, payload) => {
    const agents = payload && payload.agents;
    kgHandoffActive.clear();
    for (const a of Array.isArray(agents) ? agents : []) if (typeof a === "string") kgHandoffActive.set(norm_kg(a), Date.now());
  });
  // The renderer asks for the resume message of a fresh session after a handoff reset; this also sets the persisted
  // "mission in progress" marker (the nudge counters are NOT touched by a handoff).
  ipcMain.handle("keepgoing-resume-prompt", (event, { agentPath, archivedPath }) => {
    try {
      const ap = norm_kg(agentPath), fp = norm_kg(archivedPath);
      if (!kgKnownAgent(agentPath) || !fp.startsWith(ap + "\\") && !fp.startsWith(ap + "/")) return { text: null, mission: false, error: "unknown agent or file outside the agent folder" };
      return keepGoing.resumeText(agentPath, archivedPath);
    } catch (e) { return { text: null, mission: false, error: e.message }; }
  });
} catch (e) {
  console.error("keep-going failed to load:", e);
  keepGoing = null;
}
// v1.75.0: attach (never dispatch) to the running background agents that "Keep working regardless" is ON for, so an agent the owner
// does not open after an app restart can still be nudged. One agent per tick; see src/keepGoingAttach.js for the duplicate guard.
let keepGoingAttach = null;
try {
  keepGoingAttach = require("./keepGoingAttach").create({
    log: (line) => logStuckWatchdog(line),
    fleet: () => { const s = keepGoing && keepGoing.relentlessState(); return !!(s && s.fleet); }, // 2026-12-20 (A1): no snapshots, no owner-record reads
    relentlessAgents: () => { const s = keepGoing && keepGoing.relentlessState(); return (s && s.agents) || []; },
    listed: () => listAgents().map((a) => a.path),
    attachedSet: () => new Set(ptySessions.keys()),
    // v1.141.1: an agent in the middle of (or just after) a reset counts as spawning - keepgoing-attach attaching to the OLD copy
    // during a reset is what resurrected it on 2026-10-24 ("bg spawned b2991d0f (fleet)" right after its kill).
    spawningSet: () => new Set([...attachSpawning.keys(), ...resetBusyAgentPaths()]),
    blocked: () => {
      if (!keepGoing) return true;
      if (testMode.TEST_MODE && (!testMode.liveAgentsPermitted() || !testGuard.flowsEnabled())) return true;
      try { if (loadGovernor && loadGovernor.nudgeBlock()) return true; } catch (e) { /* governor is optional */ } // v1.127.0
      try { // the CPU guard's hold: no new work while the PC is overloaded
        const SL = require("./startLimiter");
        const info = SL.readHoldFile(path.join(require("./cpuGuardInstall").defaultStateDir(), "state", "fleet_hold.json"));
        return !!(info && SL.holdIsActive(info, Date.now(), undefined, info.mtimeMs));
      } catch (e) { return false; }
    },
    claim: (p) => { ptySessions.set(p, { starting: true, pendingInput: [] }); },
    release: (p) => { const s = ptySessions.get(p); if (s && s.starting) ptySessions.delete(p); },
    findAlive: async (p) => {
      const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
      const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
      if (foreignOwnerNow(sessionCwdPath(p), undefined, 1500)) return null; // v1.190.0; no mkdir: this runs for every agent every 30 s
      return findAliveBackgroundAgent(shell, spawnEnv, sessionCwdFor(p)); // find only: dispatching is deliberately not reachable from here
    },
    attach: async (p, agentId) => { await startTerminalSession(p, sessionCwdFor(p), 120, 30, agentId, false, false, "keepgoing-attach"); },
  });
} catch (e) {
  console.error("keep-going attach failed to load:", e);
  keepGoingAttach = null;
}
ipcMain.handle("get-connection-states", () => connHealth.getAll());
// v1.86.0 demo mode: hand the session internals to the fake-session code (nothing happens with demo mode off).
if (demo.ON) demo.attach({ ptySessions, dialogTails, connHealth, sessionCwdFor, send: (channel, payload) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload); } });

// v1.134.0 (2026-10-21): a FAILING recovery loop is detected, escalated and shown loudly - see src/stuckEscalation.js for the rules.
// Incident: Software Engineering was re-dispatched 74 times in 5 h (the same hung conversation each time) and nobody was told.
function focusMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
}
const stuckEscalation = require("./stuckEscalation");
const stuckQuestions = stuckEscalation.openQuestionsStore(path.join(AGENTS_ROOT, "shared_state", "open_questions"));
const stuckEsc = stuckEscalation.create({
  log: (line) => logStuckWatchdog(line),
  progressMs: (agentPath) => { const own = getLastRealProgressMs(sessionCwdFor(agentPath)); const sub = getSubagentActivityMs(sessionCwdFor(agentPath)); return sub != null && (own == null || sub > own) ? sub : own; },
  handoffPath: (agentPath) => { const f = path.join(agentPath, "handoff_latest.md"); return fs.existsSync(f) ? f : null; },
  emit: (agentPath, snap) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("stuck-state", snap); },
  notify: (title, body) => {
    try {
      if (!Notification.isSupported()) return;
      const n = new Notification({ title, body });
      n.on("click", focusMainWindow);
      n.show();
    } catch (e) { /* a notification failure must never break the watchdog */ }
  },
  addQuestion: (agent, question, context) => { stuckQuestions.add(agent, question, context); },
  resolveQuestion: (agent, question) => { stuckQuestions.resolve(agent, question); },
  escalate: (agentPath, prompt) => escalateStuckAgent(agentPath, prompt),
  stillExists: (agentPath) => {
    if (!fs.existsSync(agentPath)) return false;
    const rec = listAgents().find((a) => a.path === agentPath);
    return !!rec && !rec.paused;
  },
  // re-checked at the moment of escalation (tick), not only when the state was entered
  canEscalate: (agentPath) => {
    if (testMode.TEST_MODE && !testMode.liveAgentsPermitted()) return { ok: false, reason: "test mode: live agents not permitted" };
    const s = ptySessions.get(agentPath);
    if (!s || s.starting || !s.proc) return { ok: false, reason: "no attached session (or a restart is in flight)" };
    if (approvalBlockedSince.has(agentPath)) return { ok: false, reason: "waiting on an approval prompt, not frozen" };
    if (foreignOwnerNow(sessionCwdFor(agentPath))) return { ok: false, reason: "the agent is live outside Agent Desktop" };
    let act = null;
    try { act = getSessionActivity(s.sessionCwd); } catch (e) { /* unknown */ }
    if (!act || !act.working) return { ok: false, reason: "agent is not working any more" };
    return { ok: true };
  },
});
ipcMain.handle("get-stuck-states", () => stuckEsc.getAll());

// v1.135.0 "Close this copy". get-duplicate-copies = a FRESH look at every live copy of one agent (the dialog's rows);
// close-duplicate-copies = keep one, close the others, through stopClaudeAgent() (the app's own stop path). Rules in duplicateCopies.validateClose:
// the kept copy must be running, the last copy is never closed, a busy copy needs confirmBusy:true.
function dupAgentRec(agentPath) {
  const rec = listAgents().find((a) => a.path === agentPath);
  if (!rec) throw new Error("not a listed agent");
  return rec;
}
function dupSpawn() {
  return {
    shell: process.platform === "win32" ? resolveClaudeExecutable() : "claude",
    spawnEnv: { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV },
  };
}
ipcMain.handle("get-duplicate-copies", async (_e, agentPath) => {
  try {
    const rec = dupAgentRec(agentPath);
    const { shell, spawnEnv } = dupSpawn();
    const sessionCwd = sessionCwdFor(agentPath);
    const live = await listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true });
    return { ok: true, name: rec.displayName || rec.folderName, copies: copyRows(live, sessionCwd), autoClose: dupConfig() };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
ipcMain.handle("close-duplicate-copies", async (_e, req) => {
  try {
    const { agentPath, keepId, closeIds, confirmBusy } = req || {};
    const rec = dupAgentRec(agentPath);
    const { shell, spawnEnv } = dupSpawn();
    const sessionCwd = sessionCwdFor(agentPath);
    const live = await listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true });
    const copies = copyRows(live, sessionCwd);
    const v = dupCopies.validateClose(copies, keepId, closeIds, { confirmBusy: !!confirmBusy });
    if (!v.ok) {
      logStuckWatchdog(`close-duplicate-copies: ${rec.folderName} REFUSED (${v.error})`);
      return { ok: false, needsConfirm: !!v.needsConfirm, busy: v.busy || [], error: v.error };
    }
    const closed = [], failed = [];
    for (const id of v.toClose) {
      try {
        await stopCopy(shell, id, spawnEnv);
        closed.push(id);
        logStuckWatchdog(`close-duplicate-copies: ${rec.folderName} closed copy ${id} by hand (kept ${keepId}${confirmBusy ? ", busy close confirmed" : ""})`);
      } catch (e) {
        failed.push({ id, error: e.message });
        logStuckWatchdog(`close-duplicate-copies: ${rec.folderName} stop ${id} FAILED: ${e.message}`);
      }
    }
    const after = await listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true }).catch(() => []);
    const rows = after.length > 1 ? copyRows(after, sessionCwd) : [];
    try { stuckEsc.setDuplicates(agentPath, rec.folderName, after.length > 1 ? after.map((a) => a.id) : [], rows); } catch (e) { /* surfacing only */ }
    return { ok: !failed.length, closed, failed, remaining: after.length, error: failed.length ? failed.map((f) => f.error).join("; ") : undefined };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});
// Sandbox only: with fake-agent-copies.json present, run the duplicate sweep itself (the real sweep is off in test mode) so the banner and the auto rule can be seen.
if (testMode.TEST_MODE) {
  setInterval(() => {
    if (!readFakeCopies()) return;
    // A sandbox may have no Claude Code: this throw was uncaught and popped Electron's error dialog every 20 s.
    let shell, spawnEnv;
    try { ({ shell, spawnEnv } = dupSpawn()); } catch (e) { logStuckWatchdog(`fake-copies sweep skipped: ${e.message}`); return; }
    let agents = []; try { agents = listAgents().filter((a) => !a.paused); } catch (e) { return; }
    stopEmptyDuplicateAgents(shell, spawnEnv, agents).catch((e) => logStuckWatchdog(`fake-copies sweep failed: ${e.message}`));
  }, 20 * 1000).unref();
}

// Closes the doomed session and starts a FRESH one (no --resume) whose first prompt points at handoff_latest.md. Same teardown order as
// switchConversationImpl(): drop the entry first so the pty exit does not trigger an auto-reattach to the conversation being left.
// v1.141.1: a stuck escalation is a fresh-session reset too, so it takes the same per-agent reset lock (one reset at a time).
function escalateStuckAgent(agentPath, prompt) {
  const sessionCwd = sessionCwdFor(agentPath);
  resetAgentPaths.set(dispatchKey(sessionCwd), agentPath);
  return resetLock.run(dispatchKey(sessionCwd), "stuck-escalation", () => escalateStuckAgentCore(agentPath, prompt),
    (m) => logStuckWatchdog(`reset: ${path.basename(agentPath)} ${m}`));
}
async function escalateStuckAgentCore(agentPath, prompt) {
  const sessionCwd = sessionCwdFor(agentPath);
  if (testMode.TEST_MODE && !testMode.liveAgentsPermitted()) throw new Error("test mode: live agents are not permitted - escalation refused");
  if (!fs.existsSync(agentPath)) throw new Error("the agent folder no longer exists");
  const rec = listAgents().find((a) => a.path === agentPath);
  if (!rec) throw new Error("not a listed agent any more");
  if (rec.paused) throw new Error("the agent is paused");
  const live = ptySessions.get(agentPath);
  if (live && live.starting) throw new Error("a restart is already in flight for this agent - not overwriting it");
  { const d = dupSpawn(); await refuseIfForeignOwner(d.shell, d.spawnEnv, sessionCwd, "stuck escalation"); }
  const cols = (live && live.cols) || 120, rows = (live && live.rows) || 30;
  if (live) {
    if (live.archiveTimer) clearInterval(live.archiveTimer);
    try { syncArchive(agentPath, sessionCwd); } catch (e) {}
    ptySessions.delete(agentPath);
    killProcessTree(live.proc);
  }
  ptySessions.set(agentPath, { starting: true, pendingInput: [] });
  let newId;
  try {
    const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
    const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
    // stop EVERY live copy for this folder (a copy left running would keep the doomed conversation alive next to the fresh one);
    // v1.141.1 (SE review C): the same confirmed stop as a reset (fresh listings, re-stop, stable-gone check, 30 s then throw)
    await resetGuard.stopAllAndConfirmGone({
      listCopies: () => listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true }),
      stop: (id) => stopCopy(shell, id, spawnEnv),
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      log: (m) => logStuckWatchdog(`escalation: ${path.basename(agentPath)} ${m}`),
    });
    // NOT urgent: the fresh start respects the CPU-guard start limiter like any other start
    newId = await dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, { forceFresh: true, initialPrompt: prompt });
    logStuckWatchdog(`escalation: closed all live sessions of ${agentPath}, started fresh session ${newId}`);
    await startTerminalSession(agentPath, sessionCwd, cols, rows, newId, false, false, "stuck-escalation");
  } catch (e) {
    dropPlaceholder(agentPath);
    throw e;
  }
  return { agentId: newId };
}

async function recoverStuckSession(agentPath, session, recoveryCount) {
  const { sessionCwd, cols, rows } = session;
  logStuckWatchdog(
    `recovering agentPath=${agentPath} - no transcript growth for ${STUCK_TURN_THRESHOLD_MS / 1000}s while working+alive ` +
      `(recovery #${recoveryCount} in current ${AUTO_RECOVERY_WINDOW_MS / 60000}min window)`
  );
  killProcessTree(session.proc);
  try { stuckEsc.recordRecovery(agentPath); } catch (e) { /* bookkeeping only */ }
  // Same synchronous-placeholder-then-await pattern the start-terminal IPC
  // handler uses (see its own comment) - closes the exact "no session
  // object at all" input-loss window that pattern was built to fix, which
  // would otherwise briefly reopen here between the kill and the new
  // dispatch actually landing.
  ptySessions.set(agentPath, { starting: true, pendingInput: [] });
  try {
    await startTerminalSession(agentPath, sessionCwd, cols, rows, undefined, false, false, "stuck-turn-recovery");
    logStuckWatchdog(`recovery dispatched OK for agentPath=${agentPath}`);
    try { connHealth.afterStuckRecovery(agentPath, { wasWorking: true }); } catch (e) { /* best effort */ }
    if (mainWindow && !mainWindow.isDestroyed()) {
      const extra =
        recoveryCount > MAX_VISIBLE_RECOVERIES_BEFORE_WARNING
          ? ` This has now happened ${recoveryCount} times in the last ${AUTO_RECOVERY_WINDOW_MS / 60000} min - ` +
            `if it keeps recurring, this agent's session may need a Reset Session (real /clear) or a fresh "+ New chat".`
          : "";
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data:
          "\r\n\x1b[33m[Agent Desktop: this session showed no progress for a while and appeared frozen - " +
          `automatically restarted (recovery #${recoveryCount}). Known upstream Claude Code issue, see ` +
          `agent-desktop\\CLAUDE.md.${extra}]\x1b[0m\r\n\r\n`,
      });
    }
  } catch (e) {
    ptySessions.delete(agentPath);
    logStuckWatchdog(`recovery dispatch FAILED for agentPath=${agentPath}: ${e.message}`);
    // v1.67.0: this used to be the end of the line - no session, no retry, messages written into the void.
    try { connHealth.onAttachFailed(agentPath, e.message, { cols, rows }); } catch (e2) { /* best effort */ }
  }
}

const yieldToUi = () => new Promise((r) => setImmediate(r));
async function checkForStuckTurns() {
  try { await stuckEsc.tick(); } catch (e) { logStuckWatchdog(`stuckEsc.tick error: ${e.message}`); }
  stallWatch.mark("checkForStuckTurns loop");
  for (const [agentPath, session] of ptySessions) {
    await yieldToUi(); // v1.197.3: each agent reads its files synchronously; let the window answer in between
    if (session && ptySessions.get(agentPath) !== session) continue; // replaced while we waited
    if (!session || session.starting || !session.proc) continue; // nothing real to check yet
    { const ah = stuckEscalation.approvalHolds(agentPath, approvalPending, Date.now(), promptLikelyOpen(agentPath)); // v1.155.11: waiting on a permission prompt (the Approvals pop-up owns it), not frozen: a restart would only lose the prompt
      if (ah.hold) { session.stuckWatch = null; continue; }
      if (ah.released) logStuckWatchdog(`approval hold released for ${agentPath}: pending over ${stuckEscalation.APPROVAL_HOLD_MAX_MS / 60000} min and the prompt is not on screen, normal recovery applies`); }
    if (stuckEsc.isFailing(agentPath)) continue; // v1.134.0: stuck-failing: no more blind re-dispatch of the same conversation (tick above escalates)
    let activity;
    try {
      activity = getSessionActivity(session.sessionCwd);
    } catch (e) {
      continue; // never let a read failure here affect anything else
    }
    if (!activity || !activity.working) {
      // Not working (or the pid-liveness check inside getSessionActivity
      // already caught it as dead) - nothing to watch right now.
      session.stuckWatch = null;
      continue;
    }

    // v1.150.1: sub-agent transcripts count as activity (a parent waiting on its sub-agents writes nothing itself)
    const mtimeMs = getLatestActivityMs(session.sessionCwd);
    if (mtimeMs == null) continue;

    if (!session.stuckWatch || session.stuckWatch.mtimeMs !== mtimeMs) {
      // Either the first time we've seen this agent working, or real new
      // content landed since the last check - (re)start the clock.
      session.stuckWatch = { mtimeMs, sinceTs: Date.now() };
      continue;
    }

    // 2026-10-02: a huge session needs longer to answer after a (re)start - loading a 16 MB /
    // 700K-token conversation and making the first API call can itself take minutes with no
    // transcript growth. At a flat 3 min the watchdog killed Trade Show every ~4-6 min
    // (05:54-06:19 UTC, recoveries #2-#4 repeating), each restart re-reading the whole session,
    // so the wedge it was curing could be the loop it created. +1 min per 4 MB, capped at 10 min.
    const sizeBytes = getLatestTranscriptSizeBytes(session.sessionCwd) || 0;
    const thresholdMs = Math.min(10 * 60 * 1000, STUCK_TURN_THRESHOLD_MS + Math.floor(sizeBytes / (4 * 1024 * 1024)) * 60 * 1000);
    const stuckForMs = Date.now() - session.stuckWatch.sinceTs;
    if (stuckForMs < thresholdMs) continue;

    const now = Date.now();
    // v1.134.0: 3+ recoveries in the window with no real progress after them = failing; stop re-dispatching this conversation.
    if (stuckEsc.evaluate(agentPath, { name: path.basename(agentPath) })) {
      session.stuckWatch = null;
      continue;
    }
    let tracking = autoRecoveryTracking.get(agentPath);
    if (!tracking || now - tracking.windowStart > AUTO_RECOVERY_WINDOW_MS) {
      tracking = { windowStart: now, count: 0 };
      autoRecoveryTracking.set(agentPath, tracking);
    }
    tracking.count++;
    session.stuckWatch = null;
    // No cap: always recover. STUCK_TURN_THRESHOLD_MS already bounds this to
    // at most one kill/redispatch roughly every 3 minutes per agent, so even
    // a persistently-doomed session just costs a bounded, visible retry
    // cadence rather than being silently abandoned (see 2026-09-17 note above).
    await recoverStuckSession(agentPath, session, tracking.count);
  }
}

// --- rate-limit halt watchdog ----------------------------------------------
// Built 2026-09-17 after the exact gap it fixes: the Trade Show Agent hit the
// account's shared 5-hour usage window mid-turn (answering a plain "Are you
// working on it?"), the CLI wrote back a synthetic rate_limit halt, and
// nothing surfaced it anywhere - no notification, no badge, just a session
// that looked "idle" (correctly, per getSessionActivity's rules - the turn
// really did stop) with no way to tell that from ordinary rest. On the
// desktop Claude.ai app a session limit shows as a visible message; Agent
// Desktop had no equivalent at all. the owner's ask was explicit: surface it, and
// don't require a human to notice and retype something once the window
// clears - auto-continue on its own.
//
// Distinguishes a *halt* from a *stuck* turn (the watchdog above): a stuck
// turn is a frozen process that never finished; a halt is a turn that
// finished normally, just with an error as its content. Same 30s cadence,
// same ptySessions scope, but reads getHaltInfo() instead of transcript
// mtime, and reacts by notifying + scheduling a resume rather than
// kill+redispatch (killing here would be pointless - the process isn't
// frozen, it's correctly idle waiting for the window to clear).
//
// Wait past the reported resetsAt rather than dispatching exactly on it -
// Anthropic's own reset boundary is a rolling window edge, not a hard
// instant guarantee the very next call succeeds.
const RATE_LIMIT_AUTO_CONTINUE_BUFFER_MS = 90 * 1000;
const AUTO_CONTINUE_PROMPT =
  "The Claude usage limit that stopped this turn has now reset - please continue from exactly where you left off.";

// Transient server errors (2026-09-22). A 500 from Anthropic's API ends the
// turn exactly like a rate limit does, but nothing resumed it: the
// auto-continue above waits for a `resetsAt`, and a 5xx has none, so the turn
// simply sat dead. the owner's message that morning was never answered and he only
// found out because he asked why the agent had "reached its limit".
//
// Retried rather than just reported because a 5xx usually succeeds on the next
// attempt - but deliberately narrow: ONLY kind==="server_error". An auth
// failure retries forever without a re-login, a rate limit needs its window,
// and an unrecognised error may be permanently malformed, so none of those are
// retried here.
const SERVER_ERROR_RETRY_DELAY_MS = 45 * 1000;   // let the blip pass first
const SERVER_ERROR_RETRY_PROMPT =
  "The previous turn stopped on a transient API error before you could reply - " +
  "please carry on from exactly where you left off.";

// Loop protection, and the reason this is not just a counter on haltTracking.
// haltTracking is keyed by the halt entry's TIMESTAMP, so if a retry itself
// fails with a fresh 500 that is a new timestamp, a new tracking object, and a
// counter reset - which would retry forever during a real outage. This budget
// is keyed by agent and survives new halts; it is cleared only when the agent
// actually completes a turn (see checkForHaltedTurns).
const SERVER_ERROR_RETRY_WINDOW_MS = 30 * 60 * 1000;
const SERVER_ERROR_MAX_RETRIES = 3;
const serverRetryBudget = new Map(); // agentPath -> { count, since }

// haltTracking is in-memory, so after an app restart every existing halt looks
// new and would be retried ~45s later. Resuming this morning's dead turn is
// exactly what we want; silently resurrecting a three-day-old one across every
// agent at once is not. Past this age the banner still explains the error and
// invites a resend - it just is not done automatically.
const SERVER_ERROR_MAX_HALT_AGE_MS = 2 * 60 * 60 * 1000;

function takeServerRetryBudget(agentPath) {
  const now = Date.now();
  let b = serverRetryBudget.get(agentPath);
  if (!b || now - b.since > SERVER_ERROR_RETRY_WINDOW_MS) {
    b = { count: 0, since: now };
    serverRetryBudget.set(agentPath, b);
  }
  if (b.count >= SERVER_ERROR_MAX_RETRIES) return 0;
  b.count += 1;
  return b.count;
}

// agentPath -> { timestamp (of the halt entry being tracked), notified, autoContinued }
// Keyed off the halt entry's own timestamp so a NEW halt (a fresh rate-limit
// hit after a successful resume) is treated as a fresh event needing its own
// notification/auto-continue, not swallowed as "already handled."
const haltTracking = new Map();

function notifyHalt(agentPath, halt) {
  const agentName = path.basename(agentPath);
  if (halt.error === "authentication_failed") {
    try {
      if (Notification.isSupported()) new Notification({ title: `${agentName}: Claude login expired`, body: "Not a usage limit. Run `claude /login` in a terminal, then Restart Session." }).show();
    } catch (e) {}
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", { agentPath, data: "\r\n\x1b[31m[Agent Desktop: this session's Claude login expired (authentication_failed) - NOT a usage limit. Run `claude /login` in a terminal, then Restart Session.]\x1b[0m\r\n\r\n" });
    }
    return;
  }
  if (halt.kind === "server_error" && halt.refreshRace) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data: `\r\n\x1b[33m[Agent Desktop: Claude's login was being refreshed by another agent - NOT a usage limit. Temporary.]\x1b[0m\r\n\r\n`,
      });
    }
    return;
  }
  if (halt.kind === "server_error") {
    // Not a quota - do not say "usage limit" here either (the banner used to,
    // and it sent the owner looking for a reset time that did not exist).
    try {
      if (Notification.isSupported()) {
        new Notification({
          title: `${agentName}: API error ${halt.apiErrorStatus || "5xx"}`,
          body: "Not a usage limit. Usually transient.",
        }).show();
      }
    } catch (e) {}
    if (mainWindow && !mainWindow.isDestroyed()) {
      // Deliberately does not promise a retry: this fires the moment the halt
      // is seen, before the age check and the retry budget have had their say.
      // The retry announces itself separately when it actually happens.
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data:
          `\r\n\x1b[33m[Agent Desktop: this turn stopped on an API error ` +
          `(${halt.apiErrorStatus || "5xx"}) - NOT a usage limit. Usually transient.]\x1b[0m\r\n\r\n`,
      });
    }
    return;
  }
  const resetTime = halt.resetsAt ? new Date(halt.resetsAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : null;
  const resetText = resetTime ? `auto-resumes around ${resetTime}` : "no reset time reported - will need a manual message";

  try {
    if (Notification.isSupported()) {
      const n = new Notification({
        title: `${agentName}: usage limit hit`,
        body: `${halt.rateLimitType || "Usage"} limit reached - ${resetText}.`,
      });
      n.on("click", () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      n.show();
    }
  } catch (e) {
    /* a notification failure must never break the watchdog itself */
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("terminal-data", {
      agentPath,
      data:
        `\r\n\x1b[33m[Agent Desktop: this session hit its Claude usage limit (${halt.rateLimitType || "rate_limit"}) and stopped. ` +
        (resetTime ? `It will auto-continue once the window resets around ${resetTime}.]` : `No reset time was reported - send it a message to continue.]`) +
        `\x1b[0m\r\n\r\n`,
    });
  }
}

// Mirrors renderer.js's submitToAgent() exactly, including its own hard-won
// finding (see that function's comment): writing a composed message and its
// trailing "\r" as one fast synchronous pty write gets misread by Claude
// Code's CLI as pasted content rather than typed-text-then-Enter and never
// actually submits. The ~80ms gap before the Enter keystroke is what makes
// real submission happen.
function autoContinueSession(agentPath, session, halt) {
  if (foreignOwnerNow(session.sessionCwd)) { logStuckWatchdog(`one-copy: no automatic resume for ${agentPath} - the agent is live outside Agent Desktop`); return; }
  logStuckWatchdog(
    `auto-continuing agentPath=${agentPath} after rate-limit reset (resetsAt=${halt.resetsAt ? new Date(halt.resetsAt).toISOString() : "unknown"})`
  );
  try {
    session.proc.write(AUTO_CONTINUE_PROMPT);
    setTimeout(() => {
      try {
        session.proc.write("\r");
      } catch (e) {
        logStuckWatchdog(`auto-continue Enter write FAILED for agentPath=${agentPath}: ${e.message}`);
      }
    }, 80);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data: `\r\n\x1b[36m[Agent Desktop: usage window reset - automatically resuming this session.]\x1b[0m\r\n\r\n`,
      });
    }
  } catch (e) {
    logStuckWatchdog(`auto-continue write FAILED for agentPath=${agentPath}: ${e.message}`);
  }
}

// Same pty-write shape as autoContinueSession() above, including the 80ms gap
// before Enter that makes the CLI treat this as typed input rather than a
// paste. `attempt` is only for the log and the on-screen notice - the budget
// itself lives in serverRetryBudget.
function retryAfterServerError(agentPath, session, halt, attempt) {
  if (foreignOwnerNow(session.sessionCwd)) { logStuckWatchdog(`one-copy: no automatic resume for ${agentPath} - the agent is live outside Agent Desktop`); return; }
  logStuckWatchdog(
    `retrying agentPath=${agentPath} after API ${halt.apiErrorStatus || "5xx"} ` +
      `(attempt ${attempt}/${SERVER_ERROR_MAX_RETRIES}, halt at ${halt.timestamp})`
  );
  try {
    session.proc.write(SERVER_ERROR_RETRY_PROMPT);
    setTimeout(() => {
      try {
        session.proc.write("\r");
      } catch (e) {
        logStuckWatchdog(`server-error retry Enter write FAILED for agentPath=${agentPath}: ${e.message}`);
      }
    }, 80);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data:
          `\r\n\x1b[36m[Agent Desktop: retrying after the API error ` +
          `(attempt ${attempt} of ${SERVER_ERROR_MAX_RETRIES}).]\x1b[0m\r\n\r\n`,
      });
    }
  } catch (e) {
    logStuckWatchdog(`server-error retry write FAILED for agentPath=${agentPath}: ${e.message}`);
  }
}

// v1.190.0: asked BEFORE a halt is marked as resumed or retry budget is spent, so the resume still happens once the other chat is gone
function resumeHeldElsewhere(agentPath, session, tracking) {
  if (!foreignOwnerNow(session.sessionCwd)) return false;
  if (!tracking.heldElsewhere) { tracking.heldElsewhere = true; logStuckWatchdog(`one-copy: automatic resume for ${agentPath} waits - the agent is live outside Agent Desktop`); }
  return true;
}

async function checkForHaltedTurns() {
  for (const [agentPath, session] of ptySessions) {
    await yieldToUi(); // v1.197.3: each agent reads its files synchronously; let the window answer in between
    if (session && ptySessions.get(agentPath) !== session) continue; // replaced while we waited
    if (!session || session.starting || !session.proc) continue;

    let activity;
    try {
      activity = getSessionActivity(session.sessionCwd);
    } catch (e) {
      continue;
    }
    if (activity && activity.working) {
      // A fresh turn is running - any halt tracked before this is stale.
      haltTracking.delete(agentPath);
      continue;
    }

    let halt;
    try {
      halt = getHaltInfo(session.sessionCwd);
    } catch (e) {
      continue;
    }
    if (!halt) {
      // No halt is the end of the story: the agent replied normally (or the
      // user sent something new), so a past run of server errors is over and
      // its retry budget should not count against a future, unrelated one.
      haltTracking.delete(agentPath);
      serverRetryBudget.delete(agentPath);
      continue;
    }

    let tracking = haltTracking.get(agentPath);
    if (!tracking || tracking.timestamp !== halt.timestamp) {
      tracking = { timestamp: halt.timestamp, notified: false, autoContinued: false, firstSeenAt: Date.now() };
      haltTracking.set(agentPath, tracking);
    }

    if (!tracking.notified) {
      tracking.notified = true;
      logStuckWatchdog(
        `halt detected agentPath=${agentPath} error=${halt.error} rateLimitType=${halt.rateLimitType} ` +
          `resetsAt=${halt.resetsAt ? new Date(halt.resetsAt).toISOString() : "unknown"}`
      );
      notifyHalt(agentPath, halt);
    }

    // Transient API error: wait out the blip, then resend once. Guarded by
    // BOTH tracking.autoContinued (one retry per halt entry) and
    // serverRetryBudget (a cap per agent that survives new halt entries, so a
    // real outage stops instead of retrying forever - see its comment above).
    if (halt.kind === "server_error") {
      const haltAge = halt.timestamp ? Date.now() - Date.parse(halt.timestamp) : 0;
      if (haltAge > SERVER_ERROR_MAX_HALT_AGE_MS) {
        tracking.autoContinued = true; // too old to resume on its own; banner still explains it
      }
      if (!tracking.autoContinued && Date.now() - tracking.firstSeenAt >= SERVER_ERROR_RETRY_DELAY_MS) {
        if (resumeHeldElsewhere(agentPath, session, tracking)) continue;
        tracking.autoContinued = true;
        const attempt = takeServerRetryBudget(agentPath);
        if (attempt) {
          retryAfterServerError(agentPath, session, halt, attempt);
        } else {
          logStuckWatchdog(
            `NOT retrying agentPath=${agentPath} - ${SERVER_ERROR_MAX_RETRIES} API-error retries already used ` +
              `in the last ${SERVER_ERROR_RETRY_WINDOW_MS / 60000} minutes; leaving it for the owner`
          );
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send("terminal-data", {
              agentPath,
              data:
                `\r\n\x1b[31m[Agent Desktop: the API keeps erroring - stopping automatic retries after ` +
                `${SERVER_ERROR_MAX_RETRIES}. Check https://status.claude.com, then send your message again.]\x1b[0m\r\n\r\n`,
            });
          }
        }
      }
      continue;
    }

    if (!tracking.autoContinued && halt.resetsAt && Date.now() >= halt.resetsAt + RATE_LIMIT_AUTO_CONTINUE_BUFFER_MS) {
      if (resumeHeldElsewhere(agentPath, session, tracking)) continue;
      tracking.autoContinued = true;
      autoContinueSession(agentPath, session, halt);
    }
  }
}
// --- end rate-limit halt watchdog -------------------------------------------
// --- end native background-agent backend helpers ---------------------------
// Shared by proc.onExit() below (the normal path) and the terminal-input/
// terminal-resize catch blocks further down (the "we only found out the
// process was dead because touching it just threw" path) - factored out so
// a dead process gets cleaned up and the renderer notified immediately on
// whichever signal arrives first, rather than only reacting to onExit and
// potentially sitting silent (no crash, but also no "[session ended]"
// notice) if onExit is ever slow to fire relative to a failed write/resize.
// Safe to call twice for the same agentPath - ptySessions.delete() makes
// the second call's ptySessions.get() return undefined and no-op.
//
// 2026-08-21: now checks whether the underlying background agent is still
// alive before declaring the session dead - see the native background-agent
// backend comment above. Attempts exactly one silent re-attach; if that
// itself fails or exits immediately, falls through to the normal notice
// rather than risking a retry loop.
async function handlePtyExit(agentPath, isReattachAttempt = false) {
  const session = ptySessions.get(agentPath);
  if (!session) return;
  // A "starting" placeholder (see start-terminal below) isn't a dead session
  // to tear down - it's one that hasn't finished being created yet. A write/
  // resize landing in that brief dispatch window would otherwise throw on
  // session.proc being undefined, land here, and delete the placeholder out
  // from under the in-flight startTerminalSession call that's about to fill
  // it in - producing a false "[session ended]" notice for a session that
  // never actually started. Nothing to clean up here; just drop the signal.
  if (session.starting) return;
  clearInterval(session.archiveTimer);
  try {
    syncArchive(agentPath, session.sessionCwd);
  } catch (e) {}
  ptySessions.delete(agentPath);

  let failReason = "the attach process ended";
  if (!isReattachAttempt && session.shell && session.spawnEnv) {
    const stillAlive = await findAliveBackgroundAgent(session.shell, session.spawnEnv, session.sessionCwd).catch(() => null);
    if (stillAlive) {
      try {
        await startTerminalSession(agentPath, session.sessionCwd, session.cols, session.rows, stillAlive.id, /* isReattach */ true, false, "pty-exit-silent-reattach");
        return; // reconnected silently, don't notify the renderer
      } catch (e) {
        failReason = e && e.message ? e.message : String(e);
        /* fall through to the reconnect-with-backoff takeover / normal "session ended" notice below */
      }
    }
  }

  // v1.67.0: keep trying instead of leaving a dead end. When the connection-health module takes over, the
  // renderer is told through "connection-state" (not terminal-exit), so no misleading "restart the app" notice.
  try {
    if (connHealth.onAttachFailed(agentPath, failReason, { cols: session.cols, rows: session.rows })) return;
  } catch (e) { /* fall through to the old notice */ }

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("terminal-exit", { agentPath });
  }
}

// Reads an agent's chosen display name from its agent_config.json, falling
// back to the folder name (the app's oldest agents predate that file - see
// agents.js's loadAgentConfig for the same fallback). Kept local rather than
// importing from agents.js since only the one field is needed here.
function agentDisplayName(agentPath) {
  try {
    const cfg = readJsonFile(path.join(agentPath, "agent_config.json"));
    if (cfg && typeof cfg.display_name === "string" && cfg.display_name.trim()) {
      return cfg.display_name.trim();
    }
  } catch (e) {
    /* no/unreadable config - fall through to the folder name */
  }
  return path.basename(agentPath);
}

// When a brand-new background conversation is dispatched for an agent, give
// it a recognizable title right away - "<Agent name> · <YYYY-MM-DD>" -
// instead of leaving it to Claude Code's own auto-generated (and often
// stale) name. This is the title the Chats panel shows and, because this
// runs immediately after registerRemoteControl() made this the live Remote
// Control session, the one claude.ai/code's "Recents" and the mobile app
// read too - so a roster of many agents stays identifiable there without
// renaming each by hand. Best-effort and silent: any failure (or a title
// the user/CLI already set) just leaves the conversation as-is; it never
// blocks the session opening. The <sessionId>.jsonl file exists by now
// because registerRemoteControl() already wrote to the session, but a short
// retry covers the write still settling on disk.
async function autoTitleFreshConversation(agentPath, sessionCwd) {
  try {
    for (let attempt = 0; attempt < 5; attempt++) {
      const current = getCurrentConversation(sessionCwd);
      if (current && current.sessionId) {
        // Never clobber a title someone deliberately set (a user rename, or
        // a resumed conversation that already carried one).
        if (current.titleSource === "custom") return;
        const stamp = new Date().toISOString().slice(0, 10); // YYYY-MM-DD, tz-stable enough
        setConversationTitle(sessionCwd, current.sessionId, `${agentDisplayName(agentPath)} · ${stamp}`);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
  } catch (e) {
    /* best-effort - a missing auto-title is not worth surfacing or retrying harder */
  }
}

// Core session-connection logic, shared by the start-terminal IPC handler
// (a fresh open) and handlePtyExit's own silent-reattach path above. When
// knownAgentId is omitted, finds or dispatches a background agent for this
// cwd first; when provided (the reattach path), skips straight to attaching
// since the caller already confirmed it's alive.
// v1.69.4: the ONE place that spawns `claude attach`. Two attaches to the same session kick each other (the older client exits and
// later writes into it reach nothing), so a second concurrent spawn for the same agent is refused here; pathName says who asked.
const attachSpawning = new Map(); // agentPath -> pathName of the attach being spawned
async function startTerminalSession(agentPath, sessionCwd, cols, rows, knownAgentId, isReattachAttempt = false, isLoginRecoveryAttempt = false, pathName = "unnamed") {
  if (attachSpawning.has(agentPath)) throw new Error("[attach stage] another attach for this agent is already starting (" + attachSpawning.get(agentPath) + ", asked by " + pathName + ")");
  attachSpawning.set(agentPath, pathName);
  try {
    return await startTerminalSessionInner(agentPath, sessionCwd, cols, rows, knownAgentId, isReattachAttempt, isLoginRecoveryAttempt, pathName);
  } finally {
    attachSpawning.delete(agentPath);
  }
}
async function startTerminalSessionInner(agentPath, sessionCwd, cols, rows, knownAgentId, isReattachAttempt = false, isLoginRecoveryAttempt = false, pathName = "unnamed") {
  const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
  // See the CLAUDE_CODE_FORCE_SESSION_PERSISTENCE comment further up this
  // file - same reasoning applies to background-dispatched agents.
  const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };

  let agentId;
  let freshlyDispatched = false;
  try {
    if (knownAgentId) {
      agentId = knownAgentId;
    } else {
      const found = await findOrDispatchBackgroundAgent(shell, spawnEnv, sessionCwd);
      agentId = found.id;
      freshlyDispatched = found.freshlyDispatched;
    }
  } catch (e) {
    throw new Error("[find/dispatch stage] " + e.message);
  }

  let proc;
  try {
    if (testMode.TEST_MODE) {
      // Sandbox-only fault injection: a file holding N makes the next N attach attempts time out.
      try {
        const ff = testFaultFile("fail-attach");
        const n = parseInt(fs.readFileSync(ff, "utf-8"), 10) || 0;
        if (n > 0) { fs.writeFileSync(ff, String(n - 1)); throw new Error("Error launching WinPTY agent: agent timed out (injected by sandbox test)"); }
      } catch (e) { if (/injected/.test(e.message)) throw e; }
    }
    proc = await spawnPtyWithRetry(shell, ["attach", agentId], {
      name: "xterm-color",
      cols: cols || 80,
      rows: rows || 30,
      cwd: sessionCwd,
      env: spawnEnv,
    });
  } catch (e) {
    throw new Error("[attach stage, agentId=" + agentId + "] " + e.message);
  }

  // See the LOGIN_EXPIRED_RE comment further up this file. Skipped on a
  // recovery attempt's own retry so a genuinely broken credential (not
  // just one stale session) can't loop forever redispatching new sessions
  // - if the fresh session hits the same wall, the user sees the real
  // "Not logged in" prompt directly instead of this silently retrying.
  let peekTail = ""; // what the attach drew during the peek: becomes the first screen text (tracked screen was empty after a re-attach)
  let peekLong = ""; // v1.152.3: same, 8000 chars
  let peekBytes = 0; // v1.69.4: size of what the attach drew during the peek (liveness seed); declared outside the block below
  if (!isLoginRecoveryAttempt) {
    let peekBuffer = "";
    let peekProcExited = false;
    const peekDataDisposable = proc.onData((d) => {
      peekBuffer += d;
    });
    const peekExitDisposable = proc.onExit(() => {
      peekProcExited = true;
    });
    await new Promise((resolve) => setTimeout(resolve, LOGIN_EXPIRED_PEEK_MS));
    peekDataDisposable.dispose();
    peekExitDisposable.dispose();

    if (LOGIN_EXPIRED_RE.test(stripTerminalCodes(peekBuffer))) {
      try {
        proc.kill();
      } catch (e) {}
      try {
        // A short override, not the default 90s: this runs synchronously on
        // the interactive "open this agent's tab" path (startTerminalSession
        // is called straight from the start-terminal IPC handler, and the
        // renderer shows no spinner/cancel while it awaits), so the normal
        // <2s `claude stop` case must stay fast - 5s matches the bound
        // stopBackgroundAgentForCwd's own outer race already uses for the
        // same command. The surrounding catch only protects against a thrown
        // error, not a hang, so without a timeout of some kind a stuck
        // `claude stop` would block this whole login-recovery path forever
        // instead of falling through to the fresh dispatch below.
        // Known tradeoff, not fully closed here: if the stop times out
        // because it's genuinely just slow rather than hung, the dispatch
        // below can still fire while the old process is alive, leaving two
        // live `claude --bg` daemons for the same cwd - the same
        // orphaned-process class this file works to prevent elsewhere.
        // Properly closing that needs an alive-check before dispatching, not
        // just a shorter timeout; tracked as a follow-up, not blocking this
        // fix (the alternative - hanging forever - is strictly worse).
        if (!foreignOwnerNow(sessionCwd)) await stopClaudeAgent(shell, agentId, spawnEnv, { timeoutMs: 5000 });
      } catch (e) {}
      const freshAgentId = await dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, { urgent: true });
      return startTerminalSessionInner(agentPath, sessionCwd, cols, rows, freshAgentId, isReattachAttempt, /* isLoginRecoveryAttempt */ true, pathName + "+login-recovery");
    }

    // See the RESUME_DIALOG_RE comment further up this file. Unlike the
    // login-expiry case, this doesn't need a fresh session - the existing
    // one just needs its already-open menu answered. Re-opens the data
    // listener (the peek one above was already disposed) to capture the
    // resumed session's own redraw so it isn't lost the same way the
    // pre-dialog output below is deliberately preserved.
    if (RESUME_DIALOG_RE.test(stripTerminalCodes(peekBuffer))) {
      let postDialogBuffer = "";
      const postDialogDisposable = proc.onData((d) => {
        postDialogBuffer += d;
      });
      proc.write("3");
      await new Promise((resolve) => setTimeout(resolve, 300));
      proc.write("\r");
      await new Promise((resolve) => setTimeout(resolve, RESUME_DIALOG_PEEK_MS));
      postDialogDisposable.dispose();
      peekBuffer += postDialogBuffer;
    }

    // node-pty's onExit doesn't fire retroactively for a listener attached
    // after the event already happened, so if the process died during our
    // own peek window (unrelated to the login-expiry check above), the
    // permanent proc.onExit() registered further down would never see it -
    // this session would sit in ptySessions as a phantom "still open"
    // placeholder forever, permanently blocking this agent from ever
    // starting again (start-terminal's own ptySessions.has() guard would
    // keep returning alreadyRunning for it). Throwing here instead routes
    // through the exact same, already-correct cleanup both of this
    // function's callers already have: start-terminal's IPC handler
    // deletes the placeholder and surfaces the error, and handlePtyExit's
    // own silent-reattach call falls through to its normal "[session
    // ended]" notice.
    if (peekProcExited) {
      throw new Error("[attach stage, agentId=" + agentId + "] process exited during startup");
    }
    // Nothing anomalous - forward what we buffered so the user doesn't
    // lose the first couple seconds of output (the "Welcome back" banner,
    // etc.) that arrived while we were peeking at it instead of streaming
    // it through live.
    peekBytes = peekBuffer.length;
    peekTail = stripTerminalCodes(peekBuffer).slice(-1500);
    peekLong = stripTerminalCodes(peekBuffer).slice(-8000);
    if (peekBuffer && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", { agentPath, data: peekBuffer });
    }

    // Only for a genuinely new bg process - see registerRemoteControl()'s
    // own comment above for why reattaching to one that's still alive is
    // deliberately skipped (already registered when it was first dispatched).
    if (freshlyDispatched) {
      await registerRemoteControl(proc);
      // Name this fresh conversation after the agent so it's identifiable in
      // the Chats panel and (via the Remote Control registration just done)
      // in claude.ai/code's "Recents" / the mobile app. Awaited so its own
      // JSONL append can't race the permanent onData listener / archive tick
      // attached below, but it's fully self-contained and never throws.
      await autoTitleFreshConversation(agentPath, sessionCwd);
    }
  }

  // Anything typed while this was still a "starting" placeholder (see the
  // terminal-input handler's own comment) needs replaying once the real
  // proc exists - but the pty object existing isn't the same as the actual
  // Claude Code process behind it being ready to read stdin. Confirmed
  // directly, live, twice: flushing right after pty.spawn() returns loses
  // the input every time, even staggered 80ms apart - the CLI is still mid-
  // boot (rendering its "Welcome back" banner takes real seconds) and isn't
  // listening yet, so the write lands before anything is there to read it.
  // Gating the flush on the pty's own output actually going quiet - the
  // same idle-detection renderer.js already uses (IDLE_TIMEOUT_MS there) to
  // know when a *running* session is done responding and ready for the next
  // message - reuses that same signal for "ready for the first message."
  const FLUSH_IDLE_MS = 900;
  const priorSession = ptySessions.get(agentPath);
  const pendingInput = priorSession && priorSession.pendingInput;
  let flushIdleTimer = null;

  function flushPendingInput() {
    if (!pendingInput || !pendingInput.length) return;
    // splice() both copies the queued items AND empties pendingInput in
    // place (it's a reference into the placeholder's own array) - without
    // this, the queue was never actually drained: proc.onData() below fires
    // again on the CLI's very next output chunk, and since a streaming
    // response has output gaps >= FLUSH_IDLE_MS constantly (between tokens,
    // around tool calls), the idle timer kept re-firing and replaying the
    // same already-sent input over and over. Confirmed directly, live: one
    // Enter press became 53 duplicate submissions of the same message
    // before this fix, visible as 53 near-identical entries in the
    // session's own JSONL transcript.
    const toSend = pendingInput.splice(0, pendingInput.length);
    // v1.67.3: same gaps as the renderer's submitToAgent (30 ms before the paste end, 200 ms before Enter); the old
    // flat 80 ms let a slow CLI read the replayed Enter as part of the paste, so the next message merged into it
    let at = 0;
    toSend.forEach((data, i) => {
      const myAt = at;
      at += /^.?\[200~/.test(String(data)) || /\[200~/.test(String(data)) ? 30 : /\[201~/.test(String(data)) ? 200 : 80;
      // Still staggered, not blasted as one synchronous burst - see
      // submitToAgent() in renderer.js for why a composed message and its
      // trailing "\r" must land as two separately-timed writes. Each
      // individual item is itself now chunked if long - see
      // writeToPtyChunked()'s own comment for why a large single write can
      // arrive at the CLI garbled or truncated.
      setTimeout(() => writeToPtyChunked(proc, agentPath, data), myAt);
    });
    // v1.67.3: a replayed message whose Enter was swallowed (CLI still booting) would sit in the input box and
    // merge with the next message. Two seconds after the replay: if the screen still shows the last message
    // text and no prompt/dialog is open, press Enter once (an empty prompt ignores it).
    const lastMsg = toSend.filter((d) => /\[200~/.test(String(d))).pop();
    if (lastMsg) {
      setTimeout(() => {
        try {
          const strip = (x) => String(x).replace(/\s+/g, "");
          const want = strip(String(lastMsg).replace(/^.*\[200~/, "")).slice(-30);
          const tail = strip(dialogTails.get(agentPath) || "");
          if (want.length >= 3 && !promptLikelyOpen(agentPath) && tail.includes(want) && !/Presstoeditqueuedmessages/.test(tail)) {
            logStuckWatchdog(`replay: ${agentPath} replayed message still shown in the input box - pressing Enter once`);
            writeToPtyChunked(proc, agentPath, "\r");
          }
        } catch (e) { /* best effort */ }
      }, at + 2000);
    }
  }

  // Unconditionally arm one flush attempt up front, not just reactively
  // inside proc.onData() below. Found 2026-08-23 while investigating a
  // "message sent right after opening an agent just vanishes, no error, no
  // trace anywhere" report: anything typed during the login/resume-dialog
  // peek above (lines ~848-919) is already sitting in this same
  // pendingInput array by the time we get here, but the peek's own onData
  // listener was already disposed before this point - it never reaches the
  // one below. If this attach's entire redraw already happened during that
  // peek window (the common case for reattaching to an agent that's just
  // sitting idle with nothing new to draw), proc.onData() may never fire
  // again at all, so flushIdleTimer would never get armed and this input
  // would sit queued forever with zero feedback - never even reaching the
  // pty, so it never shows up in the CLI's own JSONL transcript either.
  // This timer covers that silent case; the onData-driven rearm below still
  // wins for a genuinely busy attach, pushing the flush out until real
  // output actually goes quiet instead of writing into a mid-redraw banner.
  if (pendingInput && pendingInput.length) {
    flushIdleTimer = setTimeout(flushPendingInput, FLUSH_IDLE_MS);
  }

  proc.onData(stallWatch.wrap("pty:data", (data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", { agentPath, data });
    }
    try { trackDialog(agentPath, data); } catch (e) { /* best effort */ }
    { const ps = ptySessions.get(agentPath); if (ps && ps.proc === proc) ps.dataBytes = (ps.dataBytes || 0) + data.length; } // v1.69.4 liveness
    if (pendingInput && pendingInput.length) {
      clearTimeout(flushIdleTimer);
      flushIdleTimer = setTimeout(flushPendingInput, FLUSH_IDLE_MS);
    }
  }));

  // Synced from Claude Code's own structured JSONL transcript, not the raw
  // terminal stream - periodically while the session runs (so long sessions
  // are progressively archived, not lost on a crash) and once more on exit.
  const archiveTimer = setInterval(function archiveSync() {
    syncArchiveInBackground(agentPath, sessionCwd).catch(() => {});
  }, ARCHIVE_SYNC_INTERVAL_MS);

  proc.onExit(() => {
    clearTimeout(flushIdleTimer);
    const cur = ptySessions.get(agentPath);
    if (cur && cur.proc && cur.proc !== proc) return; // replaced by a newer attach client: not this one's exit to handle
    logStuckWatchdog(`attach: ${agentPath} client pid=${proc.pid} EXITED (path=${pathName})`);
    handlePtyExit(agentPath, isReattachAttempt);
  });

  // never two attach clients for one agent: a live older client is killed first (it would be kicked anyway)
  { const ex = ptySessions.get(agentPath); if (ex && ex.proc && !ex.starting && ex.proc !== proc) { try { clearInterval(ex.archiveTimer); ex.proc.kill(); } catch (e) {} logStuckWatchdog(`attach: ${agentPath} path=${pathName} killed an older attach client pid=${ex.proc.pid}`); } }
  dialogTails.set(agentPath, peekTail);
  dialogLongTails.set(agentPath, peekLong);
  logStuckWatchdog(`attach: ${agentPath} path=${pathName} pid=${proc.pid} agentId=${agentId}`);
  ptySessions.set(agentPath, { proc, sessionCwd, archiveTimer, shell, spawnEnv, agentId, cols, rows, attachedAt: Date.now(), dataBytes: peekBytes });
  connHealth.onConnected(agentPath, { delayMs: pendingInput && pendingInput.length ? 5000 : 0 });
  try { if (irisSvc) irisSvc.refreshDirectory(); } catch (e) { /* IRIS only: never blocks a session */ }
}

ipcMain.handle("start-terminal", async (event, { agentPath, cols, rows, knownAgentId }) => {
  if (ptySessions.has(agentPath)) {
    return { alreadyRunning: true };
  }
  if (startupCliPromise) { try { await startupCliPromise; } catch (e) {} } // v1.204.2 (QA FAIL 2)
  if (ptySessions.has(agentPath)) {
    return { alreadyRunning: true };
  }
  // Found by using the sandbox for the first time (2026-09-22): gating the
  // keep-alive sweep was not enough. Opening an agent's tab reaches dispatch
  // by a completely different path, so a single click on a fixture agent
  // would have started a real `claude --bg` against a fake folder and spent
  // real tokens - in the tier that is supposed to spend nothing.
  if (!testMode.liveAgentsPermitted()) {
    const why = testMode.budgetExhausted()
      ? "the sandbox token budget is spent - ask the owner of this app before raising it"
      : "this sandbox runs on fixtures only; relaunch with `Start-TestDesktop.bat live` to allow a real agent";
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data: `\r\n\x1b[33m[Agent Desktop SANDBOX: not starting a Claude process - ${why}.\r\n` +
              `The transcript below is a fixture, so the UI still renders exactly as it would for a real agent.]\x1b[0m\r\n\r\n`,
      });
    }
    return { alreadyRunning: false, testModeBlocked: true, reason: why };
  }
  // Dispatching is now async (see startTerminalSession below), so a second
  // start-terminal call for the same agent could otherwise race past this
  // has() check before the first call's real session lands, dispatching a
  // duplicate background agent for the same folder. Claiming the slot with
  // a placeholder synchronously, before any await, closes that window - the
  // real session object overwrites it once startTerminalSession finishes.
  ptySessions.set(agentPath, { starting: true, pendingInput: [] });

  // --continue resumes this agent's most recent conversation in its own folder,
  // so reopening an agent's chat picks up where you left off. Only passed when
  // a prior session actually exists though - Claude Code exits immediately with
  // "No conversation found to continue" rather than falling back to a fresh
  // session when there's nothing to resume, which would otherwise skip the
  // fresh-session CLAUDE.md handoff read entirely on an agent's very first open.
  // (dispatchBackgroundAgent() applies this same condition internally now.)
  const sessionCwd = sessionCwdFor(agentPath);
  // v1.190.0: he opened the tab but the agent is live elsewhere: say so and offer take over (neither attach nor start)
  const elsewhere = await foreignOwnerForCwd(sessionCwd).catch(() => null);
  if (elsewhere) {
    dropPlaceholder(agentPath); // anything sent meanwhile moves to lateInputs
    foreignHeldInput.add(agentPath);
    return { alreadyRunning: false, foreignOwner: { message: foreignOwnerMessage(sessionCwd, elsewhere) } };
  }
  // v1.190.0: input that arrived while an earlier start was refused goes first into this one (10 minute limit of takeLateInputs)
  if (foreignHeldInput.delete(agentPath)) { const ph = ptySessions.get(agentPath); if (ph && ph.starting) { ph.pendingInput.unshift(...takeLateInputs(agentPath)); ph.heldAt = claimTakenTimes(agentPath); } }
  try {
    // knownAgentId (set only right after switch-conversation dispatched a
    // specific fresh/resumed session - see the renderer's switchToConversation)
    // skips the normal find-or-dispatch discovery entirely. That discovery
    // picks by --continue's own "most recent conversation with real content"
    // heuristic, which a conversation that was *just* forceFresh-dispatched
    // with zero messages yet doesn't qualify for - confirmed live: a
    // standalone forceFresh dispatch was correctly created and left running,
    // but the very next plain "open this agent" ended up dispatching ANOTHER
    // session and resuming the old conversation instead, never finding the
    // fresh one at all. Passing the id we already know we just created
    // removes the guessing entirely.
    await startTerminalSession(agentPath, sessionCwd, cols, rows, knownAgentId || undefined, false, false, "start-terminal");
  } catch (e) {
    // v1.190.0: a failed start keeps the held input; the next start (or reconnect) replays it, 10 minute limit
    dropPlaceholder(agentPath);
    if (lateInputs.has(agentPath)) foreignHeldInput.add(agentPath);
    // v1.67.0: an attach timeout on a tab open is retried in the background too (find/dispatch failures are not).
    if (/\[attach stage/.test(e && e.message)) { try { connHealth.onAttachFailed(agentPath, e.message, { cols, rows }); } catch (e2) {} }
    throw e;
  }
  return { alreadyRunning: false };
});

ipcMain.handle("list-archived-days", (event, { agentPath }) => {
  const session = ptySessions.get(agentPath);
  if (session) {
    try {
      syncArchive(agentPath, session.sessionCwd);
    } catch (e) {}
  }
  return listArchivedDays(agentPath);
});

ipcMain.handle("read-archived-day", (event, { agentPath, dateKey }) => readArchivedDay(agentPath, dateKey));

// v1.185.0 History = days -> sessions -> the live chat's own blocks (historySessions.js). Read only; the agent path is the same
// one list-archived-days takes, a session is named by transcript id + time range (never a file path).
ipcMain.handle("history-index", async (event, { agentPath }) => {
  try { return await require("./historySessions").historyIndex(sessionCwdPath(agentPath)); } catch (e) { return { days: [] }; }
});
ipcMain.handle("history-session", async (event, { agentPath, ref }) => {
  try { return await require("./historySessions").historySession(sessionCwdPath(agentPath), ref); } catch (e) { return null; }
});

ipcMain.handle("set-agent-model", (event, { agentPath, model }) => {
  const am = require("./agentModel");
  const name = path.basename(String(agentPath || ""));
  return am.setAgentModel(path.join(app.getPath("userData"), "agent-model.json"), name, model);
});
ipcMain.handle("set-agent-effort", (event, { agentPath, effort }) => {
  const am = require("./agentModel");
  const name = path.basename(String(agentPath || ""));
  return am.setAgentEffort(path.join(app.getPath("userData"), "agent-model.json"), name, effort);
});
ipcMain.handle("get-agent-effort", (event, { agentPath }) => {
  const am = require("./agentModel");
  return am.effortFor(am.readCfg(path.join(app.getPath("userData"), "agent-model.json")), path.basename(String(agentPath || "")));
});
ipcMain.handle("get-context-usage", async (event, { agentPath }) => {
  const sc = sessionCwdPath(agentPath);
  await require("./archive").warmStats(sc);
  return getLatestUsage(sc);
});

// v1.68.0: the memoised blocks array is the same object while the transcript files are unchanged. A renderer that
// already holds the last array it was sent (ifChanged) gets a one-word answer instead of the whole transcript
// copied over IPC again every 4 s poll.
const lastLiveSent = new Map(); // agentPath -> last blocks array handed to the renderer
// v1.116.0 OPEN QUESTIONS: agents register what waits for the owner with shared_tools\ask_owner.py (one small .json per question in
// <root>\shared_state\open_questions). The "waiting for you" queue lists them; answering from the queue moves the file to answered\.
function openQuestionsDir() { return path.join(AGENTS_ROOT, "shared_state", "open_questions"); }
ipcMain.handle("list-open-questions", () => {
  const dir = openQuestionsDir(), out = [];
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of names) {
    if (!/^[\w.-]+\.json$/.test(f)) continue;
    try { const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8").replace(/^\uFEFF/, "")); if (d && d.id && d.agent && d.question) { if (d.attachments !== undefined) d.attachments = require("./askAttachments").normalize(d.attachments); out.push(d); } } catch (e) { /* half-written or bad file: skip */ }
  }
  // 2026-11-05: was slice(0,100), which hid every ask past the 100th file name (163 open): the confirm window and inline cards said
  // "already answered or withdrawn" for the newest ones. Newest first, generous cap.
  out.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  return out.slice(0, 1000);
});
// v1.156.0 ASK ATTACHMENTS (src/askAttachments.js has the rules): a click on a link / file / folder / image attached to an ask. The renderer sends only {askId, index};
// main re-reads the ask file through a descriptor and opens what the file says (links: http/https only; files/folders: the same pipeline as clickable paths).
// In a test instance nothing is launched: opens are recorded in ask-attach-stub.jsonl (userData).
let askAttachSvc = null;
function getAskAttachSvc() {
  if (askAttachSvc) return askAttachSvc;
  const AA = require("./askAttachments"), { nativeImage } = require("electron");
  const stub = (rec) => { try { fs.appendFileSync(path.join(app.getPath("userData"), "ask-attach-stub.jsonl"), JSON.stringify(Object.assign({ t: Date.now() }, rec)) + "\n"); } catch (e) { /* ignore */ } };
  askAttachSvc = AA.createService({
    readOne: (id) => dockAsks.readOne(openQuestionsDir(), id),
    opener: testMode.TEST_MODE ? { check: (p) => pathOpener.check(p), open: async (p) => { const c = pathOpener.check(p); if (!c.ok) return { ok: false, error: c.why }; stub({ open: c.real, kind: c.kind }); return { ok: true }; } } : pathOpener,
    openExternal: (u) => { if (testMode.TEST_MODE) { stub({ openExternal: u }); return Promise.resolve(); } return shell.openExternal(u); },
    image: AA.electronImage(nativeImage),
    statSize: (p) => fs.statSync(p).size,
    dims: (p) => AA.fileDims(p),
  });
  return askAttachSvc;
}
ipcMain.handle("ask-attach-open", async (event, askId, index, asFolder) => {
  if (!isApprovalsSender(event)) return { ok: false, error: "not allowed" };
  return getAskAttachSvc().open(String(askId || ""), index, asFolder === true);
});
ipcMain.handle("ask-attach-thumb", async (event, askId, index, big) => {
  if (!isApprovalsSender(event)) return { ok: false, error: "not allowed" };
  return getAskAttachSvc().thumb(String(askId || ""), index, big === true);
});
ipcMain.handle("resolve-open-question", (event, id) => {
  if (!/^[\w-]+$/.test(String(id || ""))) return false;
  const dir = openQuestionsDir(), src = path.join(dir, id + ".json");
  try { fs.mkdirSync(path.join(dir, "answered"), { recursive: true }); fs.renameSync(src, path.join(dir, "answered", id + ".json")); return true; } catch (e) { return false; }
});
// v1.153.0 SEALED ANSWERS: the renderer asks main to sign the owner's click into the question file (src/sealedAnswers.js has the threat model).
// Test instances only run it with AGENT_DESKTOP_SEALED_DIR set.
let sealedSealer = null;
function getSealer() {
  if (sealedSealer) return sealedSealer;
  const { safeStorage } = require("electron");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows encryption (DPAPI) not available");
  const sa = require("./sealedAnswers");
  sealedSealer = sa.createSealer({ dir: sa.stateDir(), protect: (b) => safeStorage.encryptString(Buffer.from(b).toString("base64")), unprotect: (b) => Buffer.from(safeStorage.decryptString(b), "base64") });
  return sealedSealer;
}
function sealAskAnswer(id, text, via, shown) {
  try {
    if (testMode.TEST_MODE && !process.env.AGENT_DESKTOP_SEALED_DIR) return { ok: false, error: "sealing is off in a test instance" };
    const r = require("./sealedAnswers").sealIntoFile(getSealer(), openQuestionsDir(), String(id || ""), text, via === "button" ? "button" : "typed", shown);
    if (!r.ok) console.error("[agent-desktop] seal-answer refused: " + r.error);
    return r;
  } catch (e) { console.error("[agent-desktop] seal-answer failed: " + (e && e.message)); return { ok: false, error: String(e && e.message || e).slice(0, 200) }; }
}
// v1.194.4 (review3 LOW-6): its also_to return drives the fan-out, so only the main window may seal (same check as ask-save-elsewhere)
ipcMain.handle("seal-answer", (event, id, text, via, shown) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error: "not from the main window" };
  return sealAskAnswer(id, text, via, shown);
});
// v1.190.2 the asking agent is live in another chat (one copy per agent): the owner's answer is saved to its pending notes (src/askElsewhere.js
// has the rules). Main window only; the note is built from the ask file, nothing is started or typed.
ipcMain.handle("ask-save-elsewhere", async (event, req) => {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return { ok: false, error: "not from the main window" };
  const r = await require("./askElsewhere").save({
    questionsDir: openQuestionsDir(),
    root: AGENTS_ROOT,
    agents: () => listAgents({ noAvatar: true }),
    foreignOwner: (agentPath) => foreignOwnerForCwd(sessionCwdFor(agentPath)),
    seal: sealAskAnswer,
    // v1.194.3 a seal already in the open file counts only if it verifies against AD's own public key. v1.194.4: checked AS the asker (this saves the
    // asker's note; a multi-agent card no longer verifies for an anonymous caller); the v2 seal still returns its signed also_to, a v1 seal returns none.
    checkSeal: (ask) => { try { return require("./sealedAnswers").verify(ask.seal, ask, getSealer().publicInfo(), { as: String(ask.agent == null ? "" : ask.agent) }); } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 200) }; } },
    owner: () => require("./appConfig").get("ownerName"),
    log: (line) => logStuckWatchdog(line),   // ids and file names only, never the answer
  }, req);
  if (r.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* the list refreshes by itself */ } }
  return r;
});
// v1.154.0 THYRA "Questions for you" (src/dockAsks.js has the rules): the dock window / pop-up lists the open asks and a click delivers through the
// main window's renderer (answer-once.js: type into the ASKING agent's chat, seal, resolve) -- the same path as the inline cards.
// Only the main window and the dock window may call these; the answer is re-checked against the ask file here AND again in the renderer.
ipcMain.handle("dock-asks-list", async (event) => {
  if (!isApprovalsSender(event)) return { ok: false, rows: [] };
  return { ok: true, rows: await dockAskRows(), cleared: await dockAsks.listCleared(openQuestionsDir(), Date.now()), stale: await dockAsks.listStale(openQuestionsDir(), Date.now()) };
});
// v1.196.0 an IRIS held-reply card (ask file with iris_held) is answered by IRIS itself: approve / discard / raise the cap (src/iris/heldCards.js), never typed into an
// agent chat; dismiss and free-text reply are refused for it (the reply would stay held, and the card must not be cleared without a decision). null = not such a card.
function irisHeldGate(req, kind) {
  try {
    const cur = req && typeof req.id === "string" ? dockAsks.readOne(openQuestionsDir(), req.id) : null;
    if (!cur || !cur.iris_held) return null;
    if (kind !== "answer") return { ok: false, error: "Choose Approve or Discard: this held reply is also in the IRIS Links tab" };
    if (!irisSvc || !irisSvc.answerHeldCard) return { ok: false, error: "IRIS is not running" };
    const rr = irisSvc.answerHeldCard({ check: dockAsks.checkAnswer }, { id: req.id, label: req.label, shown: req.shown });
    if (rr.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* list refreshes by itself */ } try { irisSvc.syncHeldCards(); } catch (e) { /* next sync */ } }
    return rr;
  } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 200) }; }
}
let dockAskSeq = 0;
ipcMain.handle("dock-ask-answer", async (event, req) => {
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window" };
  const held = irisHeldGate(req, "answer"); if (held) return held;
  const r = await dockAsks.answerFromDock({
    readOne: (id) => dockAsks.readOne(openQuestionsDir(), id),
    deliver: (d) => new Promise((resolve) => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return resolve({ ok: false, retry: true, error: "window not ready" });
      const reqId = "da" + (++dockAskSeq) + "-" + Date.now();
      const timer = setTimeout(() => { answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "no confirmation after 30 s; it may still arrive, check the agent's chat before answering again" }); }, 30000);
      answerOnceWaiting.set(reqId, { resolve, timer });
      try { mainWindow.webContents.send("dock-ask-deliver", { reqId, id: d.id, label: d.label, shown: d.shown }); } catch (e) { clearTimeout(timer); answerOnceWaiting.delete(reqId); resolve({ ok: false, retry: true, error: "send failed" }); }
    }),
  }, req && { id: req.id, label: req.label, shown: req.shown });
  if (r.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* the list refreshes by itself */ } }
  return r;
});
ipcMain.handle("dock-ask-reply", async (event, req) => {   // v1.155.0 free-text reply typed in the dock: delivered like an answer, the ask closes unless keep
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window" };
  const held = irisHeldGate(req, "reply"); if (held) return held;
  const r = await dockAsks.replyFromDock({
    readOne: (id) => dockAsks.readOne(openQuestionsDir(), id),
    deliver: (d) => new Promise((resolve) => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return resolve({ ok: false, retry: true, error: "window not ready" });
      const reqId = "da" + (++dockAskSeq) + "-" + Date.now();
      const timer = setTimeout(() => { answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "no confirmation after 30 s; it may still arrive, check the agent's chat before sending again" }); }, 30000);
      answerOnceWaiting.set(reqId, { resolve, timer });
      try { mainWindow.webContents.send("dock-ask-deliver", { reqId, id: d.id, label: d.text, free: true, keep: !!d.keep, shown: d.shown }); } catch (e) { clearTimeout(timer); answerOnceWaiting.delete(reqId); resolve({ ok: false, retry: true, error: "send failed" }); }
    }),
  }, req && { id: req.id, text: req.text, keep: req.keep === true, shown: req.shown });
  if (r.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* the list refreshes by itself */ } }
  return r;
});
ipcMain.handle("dock-ask-keep", (event, req) => {   // v1.155.0 "Still waiting": the row flagged "maybe already answered" goes back to the list
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window" };
  const r = dockAsks.keepWaiting(openQuestionsDir(), req && req.id, Date.now());
  if (r.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* list refreshes by itself */ } }
  return r;
});
ipcMain.handle("dock-ask-undo", (event, req) => {   // v1.155.0 restore a question the sweep archived automatically
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window" };
  const r = dockAsks.undoCleared(openQuestionsDir(), req && req.id, Date.now());
  if (r.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* list refreshes by itself */ } }
  return r;
});
ipcMain.handle("owner-activity", (event, agentPath) => {   // v1.155.0 the owner sent a message to this agent (renderer outbox hook). Main window only; stores the time, never the text.
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) return false;
  return ownerActivity.record(ownerActivityDir(), agentPath, Date.now());
});
ipcMain.handle("dock-ask-dismiss", (event, req) => {
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window" };
  const held = irisHeldGate(req, "dismiss"); if (held) return held;
  const r = dockAsks.dismissFromDock({
    readOne: (id) => dockAsks.readOne(openQuestionsDir(), id),
    resolve: (id) => { const dir = openQuestionsDir(); fs.mkdirSync(path.join(dir, "answered"), { recursive: true }); fs.renameSync(path.join(dir, id + ".json"), path.join(dir, "answered", id + ".json")); return true; },   // no seal, nothing typed
  }, req && { id: req.id, shown: req.shown });
  if (r.ok) { try { notifyApprovalsChanged(true); } catch (e) { /* list refreshes by itself */ } }
  return r;
});
// v1.202.0 THYRA card Refresh (src/thyraRefresh.js): "is this card still relevant?" goes to the OWNING agent's chat through the same path as THYRA Ideas > Send to
// (renderer answer-once.js onThyraIdeaDeliver -> queueSendToAgent). The ask files are re-read here and the message is built here: nothing the renderer sends is typed.
// req = { ids: ["<id>", ...] } or { all: true }. One message per agent, at most one ask per card per 5 min. The asked time is kept in userData (never in the shared ask file).
let thyraRefreshBusy = false, thyraRefreshSeq = 0;
function sendToAgentChat(agent, text) {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return resolve({ ok: false, error: "window not ready" });
    const reqId = "tr" + (++thyraRefreshSeq) + "-" + Date.now();
    const timer = setTimeout(() => { answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "no confirmation after 30 s; it may still arrive, check the agent's chat" }); }, 30000);
    answerOnceWaiting.set(reqId, { resolve, timer });
    try { mainWindow.webContents.send("thyra-idea-deliver", { reqId, agent, text }); } catch (e) { clearTimeout(timer); answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "send failed" }); }
  });
}
ipcMain.handle("dock-ask-refresh", async (event, req) => {
  if (!isApprovalsSender(event)) return { ok: false, error: "not from the main window" };
  if (thyraRefreshBusy) return { ok: false, error: "a refresh is already running" };
  thyraRefreshBusy = true;
  try {
    const norm = thyraRefresh.norm;
    let ags = []; try { ags = listAgents({ noAvatar: true }).map((x) => ({ f: norm(x.folderName), d: norm(x.displayName) })); } catch (e) { /* unknown: nothing is sent */ }
    const r = await thyraRefresh.run({
      readAsks: () => dockAsks.readAllAsync(openQuestionsDir()), file: thyraRefreshFile(), now: () => Date.now(), send: sendToAgentChat,
      isChat: thyraRefresh.makeIsChat(ags),   // exact name, or a short name that is the first words of exactly one agent
    }, req);
    if (r.sent.length) { try { notifyApprovalsChanged(true); } catch (e) { /* the list refreshes by itself */ } }
    return r;
  } catch (e) { return { ok: false, error: String(e && e.message || e).slice(0, 200) }; } finally { thyraRefreshBusy = false; }
});
// v1.156.0 THYRA TABS (src/thyraTabs.js): Task list + Ideas tabs of the dock window. Loaded only when a tab is opened (lazy); read-only over the task
// stores and registry, writes only our own ledger (userData\thyra-ideas.json) and tasks.py --close for "Mark built". Only the dock window may call these.
const thyraTabs = require("./thyraTabs");
const isDockSender = (event) => { try { return !!(approvalsWin && !approvalsWin.isDestroyed() && event.sender === approvalsWin.webContents); } catch (e) { return false; } };
const thyraCfg = (k) => { try { return require("./appConfig").get(k); } catch (e) { return null; } };
const thyraIdeasFile = () => path.join(app.getPath("userData"), "thyra-ideas.json");
const thyraTaskDir = () => { const r = thyraCfg("sharedReports"); return r ? path.join(r, "tasks") : null; };
const thyraTargets = () => { try { return thyraTabs.targets(thyraCfg("thyraIdeaTargets"), [thyraCfg("roleSecurity"), thyraCfg("roleCoo")], listAgents({ noAvatar: true }).map((a) => a.folderName).filter(Boolean)); } catch (e) { return []; } };
function thyraIdeasNow() {
  const d = thyraTaskDir(), stores = d ? thyraTabs.readStores(d) : null;
  const reg = thyraTabs.readRegistryIdeas(path.join(registryBase(), "shared_registry"));
  const ideas = thyraTabs.collectIdeas(stores || [], reg, thyraTabs.readLedger(thyraIdeasFile()), Date.now());
  return { ok: !!(stores || reg.length), ideas, stores: stores || [] };
}
ipcMain.handle("thyra-tasks-load", (event) => {
  if (!isDockSender(event)) return { ok: false, reason: "Not allowed." };
  const d = thyraTaskDir(); if (!d) return { ok: false, reason: "The shared reports folder is not set (Setup)." };
  const stores = thyraTabs.readStores(d); if (!stores) return { ok: false, reason: "The task folder could not be read." };
  const groups = thyraTabs.buildTaskGroups(stores, Date.now());
  return { ok: true, groups, totals: thyraTabs.taskTotals(groups), at: Date.now() };
});
ipcMain.handle("thyra-ideas-load", (event) => {
  if (!isDockSender(event)) return { ok: false, reason: "Not allowed.", ideas: [], targets: [], destinations: [] };
  const r = thyraIdeasNow();
  return { ok: r.ok, reason: r.ok ? "" : "No task folder or registry could be read.", ideas: r.ideas, targets: thyraTargets(), destinations: thyraTabs.destinations(thyraCfg("thyraIdeaDestinations")), at: Date.now() };
});
let thyraIdeaSeq = 0;
ipcMain.handle("thyra-idea-send", async (event, req) => {
  if (!isDockSender(event)) return { ok: false, error: "not from the dock" };
  try {
    const key = req && typeof req.key === "string" ? req.key : "", target = req && typeof req.target === "string" ? req.target : "";
    if (!thyraTabs.validInstruction(req && req.text)) return { ok: false, error: "Type a short instruction first." };
    if (!thyraTargets().includes(target)) return { ok: false, error: "That agent is not in the list." };
    const idea = thyraIdeasNow().ideas.find((i) => i.key === key); if (!idea) return { ok: false, error: "That idea is no longer open." };   // the idea text comes from the store, never from the dock
    const text = thyraTabs.ideaMessage(idea, target, req.text, thyraCfg("ownerName"));
    const r = await new Promise((resolve) => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return resolve({ ok: false, error: "window not ready" });
      const reqId = "ti" + (++thyraIdeaSeq) + "-" + Date.now();
      const timer = setTimeout(() => { answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "no confirmation after 30 s; it may still arrive, check the agent's chat before sending again" }); }, 30000);
      answerOnceWaiting.set(reqId, { resolve, timer });
      try { mainWindow.webContents.send("thyra-idea-deliver", { reqId, agent: target, text }); } catch (e) { clearTimeout(timer); answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "send failed" }); }
    });
    if (r.ok) { const led = thyraTabs.readLedger(thyraIdeasFile()); led.sent[key] = { to: target, at: new Date().toISOString(), text: String(req.text).replace(/\s+/g, " ").trim().slice(0, 300) }; thyraTabs.writeLedger(thyraIdeasFile(), led); }
    return r.ok ? { ok: true } : { ok: false, error: r.error || "not delivered" };
  } catch (e) { return { ok: false, error: "That did not work." }; }
});
ipcMain.handle("thyra-idea-priority", (event, req) => {
  if (!isDockSender(event)) return { ok: false, error: "not from the dock" };
  try {
    const key = req && typeof req.key === "string" ? req.key : "", priority = req ? req.priority : null;
    if (!thyraTabs.validPriority(priority)) return { ok: false, error: "Pick a number from 1 to 10." };
    const idea = thyraIdeasNow().ideas.find((i) => i.key === key); if (!idea) return { ok: false, error: "That idea is no longer open." };
    const led = thyraTabs.readLedger(thyraIdeasFile()); if (priority) led.prio[key] = priority; else delete led.prio[key];
    if (!thyraTabs.writeLedger(thyraIdeasFile(), led)) return { ok: false, error: "Could not save the priority." };
    const reports = thyraCfg("sharedReports");
    const q = !!reports && thyraTabs.syncResearchQueue(path.join(reports, thyraTabs.QUEUE_FILE), idea, priority, new Date().toISOString());
    return { ok: true, queued: q === "queued", researched: typeof q === "string" && q !== "queued", queueFailed: !q && (!!reports || priority >= thyraTabs.RESEARCH_MIN) };
  } catch (e) { return { ok: false, error: "That did not work." }; }
});
ipcMain.handle("thyra-idea-built", async (event, req) => {
  if (!isDockSender(event)) return { ok: false, error: "not from the dock" };
  try {
    const key = req && typeof req.key === "string" ? req.key : "", dest = req && typeof req.dest === "string" ? req.dest : "";
    if (!thyraTabs.destinations(thyraCfg("thyraIdeaDestinations")).includes(dest)) return { ok: false, error: "Pick where it went." };
    const idea = thyraIdeasNow().ideas.find((i) => i.key === key); if (!idea) return { ok: false, error: "That idea is no longer open." };
    const led = thyraTabs.readLedger(thyraIdeasFile()); led.moved[key] = { to: dest, at: new Date().toISOString(), title: idea.title.slice(0, 160) };
    if (!thyraTabs.writeLedger(thyraIdeasFile(), led)) return { ok: false, error: "Could not save the record." };
    const reports = thyraCfg("sharedReports"); const queueFailed = !!reports && !thyraTabs.syncResearchQueue(path.join(reports, thyraTabs.QUEUE_FILE), idea, 0, "");   // built/moved: no research needed any more
    let closed = null;   // a task-sourced idea is also closed in its own store (one writer: tasks.py); failure keeps the ledger record, the idea is gone from the list either way
    if (idea.source === "task") {
      const py = thyraCfg("pythonExe"), tool = thyraCfg("tasksTool");
      if (py && tool) closed = await new Promise((resolve) => require("child_process").execFile(py, [tool, "--agent", idea.agent, "--close", idea.id, "--note", "Built; moved to " + dest + " (marked in THYRA Ideas)"], { timeout: 20000, windowsHide: true }, (err) => resolve(!err)));
      try { require("./syncGuard").drop(path.join(thyraTaskDir(), idea.agent + ".json")); } catch (e) { /* cache hygiene */ }
    }
    return { ok: true, closed, queueFailed };
  } catch (e) { return { ok: false, error: "That did not work." }; }
});
// v1.152.0 ANSWER ONCE: a signed request written by shared_toolssk_confirm.py's window (the owner's click) is verified here (src/answerOnce.js
// has the threat model) and handed to the renderer, which types the answer into the asking agent's chat exactly like a queue button.
// A test instance only runs it when AGENT_DESKTOP_ANSWER_ONCE_DIR is set (never eats the live inbox).
const answerOnceWaiting = new Map(); // reqId -> {resolve, timer}
ipcMain.handle("answer-once-result", (event, r) => {
  const w = r && answerOnceWaiting.get(r.reqId); if (!w) { if (r && r.ok) console.error("[agent-desktop] answer-once: late delivery confirmed after the 90 s timeout (" + r.reqId + ")"); return false; }
  clearTimeout(w.timer); answerOnceWaiting.delete(r.reqId); w.resolve(Object.assign({ ok: !!r.ok, error: String(r.error || "").slice(0, 200), retry: !!r.retry }, r.saved ? { saved: true, message: String(r.message || "").slice(0, 300) } : null)); return true;
});
try {
  if (!testMode.TEST_MODE || process.env.AGENT_DESKTOP_ANSWER_ONCE_DIR) {
    const answerOnce = require("./answerOnce");
    let seq = 0;
    answerOnce.createService({
      dir: answerOnce.stateDir(), questionsDir: openQuestionsDir(), log: (m) => console.error("[agent-desktop] " + m),
      deliver: (req) => new Promise((resolve) => {
        if (!mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isLoading()) return resolve({ ok: false, retry: true, error: "window not ready" });
        const reqId = "ao" + (++seq) + "-" + Date.now();
        const timer = setTimeout(() => { answerOnceWaiting.delete(reqId); resolve({ ok: false, error: "no confirmation after 90 s; it may still arrive, check the agent's chat before answering again" }); }, 90000);
        answerOnceWaiting.set(reqId, { resolve, timer });
        try { mainWindow.webContents.send("answer-once-deliver", { reqId, id: req.id, answer: req.answer }); } catch (e) { clearTimeout(timer); answerOnceWaiting.delete(reqId); resolve({ ok: false, retry: true, error: "send failed" }); }
      }),
    }).start(2000);
  }
} catch (e) { console.error("[agent-desktop] answer-once not started: " + (e && e.message)); }
// v1.119.0 FLEET CONVERSATIONS (configurable since v1.121.0): read-only view of the shared mailbox with another person's agents; the only write is a new reply file.
// src/fleetMain.js registers fleet-settings / fleet-list / fleet-read / fleet-timeline / fleet-reply. Folder: AGENT_DESKTOP_FLEET_DIR (sandbox/tests) or appConfig exchangeDir; IRIS dir: AGENT_DESKTOP_IRIS_DIR.
// Async fs with 8 in flight; a re-list is two readdirs + a few stats unless the fingerprint changed; the renderer polls every 5 min (60 s while the pane is open), and not at all while the feature is not set up.
require("./fleetMain").register({ ipcMain, cfg: require("./appConfig"), userDataDir: app.getPath("userData"), path });
ipcMain.handle("get-live-transcript", async (event, { agentPath, ifChanged, peek }) => {
  const sc = sessionCwdPath(agentPath);
  await require("./archive").warmStats(sc);
  const blocks = getLiveTranscriptBlocks(sc);
  // v1.115.0: a PEEK (the waiting-for-you queue) neither compares with nor records lastLiveSent, so it can never make the agent's own chat
  // view miss an update (or be told "unchanged" when the chat view already took the latest array). It returns only the last 14 blocks.
  if (peek) return Array.isArray(blocks) ? blocks.slice(-14) : blocks;
  startupMark("first chat transcript answered");
  if (ifChanged && lastLiveSent.get(agentPath) === blocks) return { unchanged: true };
  lastLiveSent.set(agentPath, blocks);
  return blocks;
});
// v1.68.0 timing probes (renderer, off by default - localStorage.perfProbes = "1"): one short line per probe.
ipcMain.on("perf-log", (event, { lines }) => {
  try {
    const f = path.join(app.getPath("userData"), "ui-timing.log");
    try { if (fs.statSync(f).size > 1024 * 1024) fs.renameSync(f, f + ".old"); } catch (e) {}
    const ts = new Date().toISOString();
    fs.appendFileSync(f, (Array.isArray(lines) ? lines : []).slice(0, 200).map((l) => ts + " " + String(l).slice(0, 300)).join("\n") + "\n");
  } catch (e) { /* diagnostics only */ }
});

ipcMain.handle("get-session-activity", async (event, { agentPath }) => {
  const sc = sessionCwdPath(agentPath);
  await require("./archive").warmStats(sc);
  return getSessionActivity(sc);
});
// 2026-11-30: live background sub-agents of the newest session (the auto-handoff sweep defers while any run)
ipcMain.handle("get-live-subagents", (event, { agentPath }) => countLiveSubagents(sessionCwdPath(agentPath)));
// v1.155.12: does this agent have a person request nobody has answered yet? (Restart agents skips such agents.) Unknown = null.
ipcMain.handle("agent-has-open-request", (event, { agentPath }) => {
  try {
    const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath));
    if (!nt) return false;
    const len = Math.min(128 * 1024, nt.size);
    const fd = fs.openSync(nt.jsonlPath, "r");
    try {
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, nt.size - len);
      return !!require("./keepGoing").openUserRequest(buf.toString("utf-8"), len < nt.size);
    } finally { fs.closeSync(fd); }
  } catch (e) { return null; }
});
// 2026-09-23: how long the agent's transcript has been quiet. The delivery
// check needs this because "is it working" is a heuristic that goes false in
// every gap between two tool calls, while a transcript that is still growing
// is direct evidence the agent is alive and mid-run - and therefore that a
// message sitting unmatched is queued behind that run, not lost.
ipcMain.handle("get-transcript-quiet-ms", (event, { agentPath }) => {
  try {
    const mtime = getLatestTranscriptMtimeMs(sessionCwdPath(agentPath));
    return mtime == null ? null : Math.max(0, Date.now() - mtime);
  } catch (e) {
    return null;
  }
});
ipcMain.handle("handoff-covers-latest", (event, { agentPath, sinceMs }) => {
  try {
    const nt = require("./archive").newestTranscript(sessionCwdPath(agentPath));
    if (!nt) return false;
    const len = Math.min(256 * 1024, nt.size);
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(nt.jsonlPath, "r");
    try { fs.readSync(fd, buf, 0, len, nt.size - len); } finally { fs.closeSync(fd); }
    return !require("./cacheClock").workAfter(buf.toString("utf-8"), sinceMs, len < nt.size);
  } catch (e) { return false; }
});
// Tasks panel + sidebar state rings (v1.37.0) - see overview.js.
// v1.65.0: the stuck-Enter retry may press Enter ONLY when the screen shows the unsent message text in the
// CLI input box and nothing that looks like a prompt waiting for an answer (Enter would accept its default).
function inputHoldsUnsentText(agentPath, snippet) {
  if (promptLikelyOpen(agentPath)) return false;
  const strip = (x) => String(x).replace(/\s+/g, "");
  const tail = strip((dialogTails.get(agentPath) || "").slice(-900));
  const want = strip(snippet || "").slice(-40);
  if (want.length < 3 || !tail.includes(want)) return false;
  // v1.69.4: a message the CLI QUEUED behind a running turn (footer "Press up to edit queued messages") or already
  // submitted (working indicator) also shows as "> text" - that is not an unsent box, never press Enter for it
  if (!deliveryScreen.inputHolds(dialogTails.get(agentPath) || "", snippet)) return false;
  const after = tail.slice(tail.lastIndexOf(want) + want.length);
  return !/Esctocancel|Entertoconfirm|\(y\/n\)|\[Y\/n\]|Doyouwant|Yes,|No,/i.test(after) && !/Esctocancel|Entertoconfirm|\(y\/n\)|\[Y\/n\]/i.test(tail.slice(-250));
}
ipcMain.handle("agent-input-holds-text", (event, { agentPath, snippet }) => inputHoldsUnsentText(agentPath, snippet));
// v1.68.0: a message that was delivered another way (message channel) can still sit unsent in the CLI input box.
// Once the bubble has settled, clear that leftover (Ctrl+C = "clear input" in the CLI) - only when the box holds
// exactly this text, no prompt is open and the agent is idle (Ctrl+C would interrupt a working turn).
const staleClearedAt = new Map();
ipcMain.handle("clear-stale-input", (event, { agentPath, text }) => {
  try {
    const s = ptySessions.get(agentPath);
    if (!s || !s.proc) return false;
    if (Date.now() - (staleClearedAt.get(agentPath) || 0) < 20000) return false;
    const act = getSessionActivity(sessionCwdPath(agentPath));
    if (act && act.working) return false;
    if (!inputHoldsUnsentText(agentPath, text)) return false;
    // the text must be the LAST thing on the screen (the live input line), not an older echo with output after it
    const strip = (x) => String(x).replace(/\s+/g, "");
    const tailS = strip((dialogTails.get(agentPath) || "").slice(-900));
    const wantS = strip(text || "").slice(-40);
    const after = tailS.slice(tailS.lastIndexOf(wantS) + wantS.length);
    if (after.length > 120 || /Working|Thinking|esctointerrupt|tokens/i.test(after)) return false;
    const mt = getLatestTranscriptMtimeMs(sessionCwdPath(agentPath));
    if (mt != null && Date.now() - mt < 5000) return false; // the agent wrote very recently: do not touch its input
    if (!ctrlCAllowed(agentPath, text)) return false; // v1.69.4: shared Ctrl+C rule (one per 10 s, never on an empty box)
    staleClearedAt.set(agentPath, Date.now());
    writeToPtyChunked(s.proc, agentPath, "\x03");
    logStuckWatchdog(`stale-input: ${agentPath} - the message was delivered another way but its text sat unsent in the input box; cleared it`);
    return true;
  } catch (e) { return false; }
});
// v1.69.4: the Terminal tab was opened (renderer reports whether its xterm buffer is empty). Evidence the attach client is dead
// (kicked / dashboard) -> re-attach it. A blank buffer alone: first the cheap redraw (a resize probe makes the CLI repaint), twice,
// and only if `claude logs` then shows a different screen is the client re-attached. The bg agent is never restarted from here and
// nothing is touched while it works. Per-agent 60 s limit plus a global one (opening many tabs must not re-attach many agents).
const blankCheckAt = new Map();
let lastBlankReattachAt = 0;
ipcMain.handle("terminal-blank-check", async (event, { agentPath, blank }) => {
  try {
    const s = ptySessions.get(agentPath);
    if (!s || !s.proc || s.starting) return "no-session";
    if (connHealth.getState(agentPath).state !== "connected") return "reconnecting";
    const ev = deliveryScreen.attachEvidence(dialogTails.get(agentPath) || "");
    if (!ev && !blank) return "ok";
    if (Date.now() - (blankCheckAt.get(agentPath) || 0) < 60000) return "recent";
    blankCheckAt.set(agentPath, Date.now());
    const doReattach = (why) => {
      if (Date.now() - lastBlankReattachAt < 10000) return "global-limit";
      lastBlankReattachAt = Date.now();
      logStuckWatchdog(`dead-attach: ${agentPath} - Terminal tab: ${why}. screen: ${deliveryScreen.lastLines(dialogTails.get(agentPath) || "", 25, 1200)}`.slice(0, 2400));
      return connHealth.deadAttach(agentPath, "Terminal tab: " + why) ? "reattaching" : "not-reattached";
    };
    if (ev) return doReattach(ev);
    if (isWorkingNow(agentPath)) return "working";
    for (let i = 0; i < 2; i++) {
      const before = s.dataBytes || 0;
      const cols = s.cols || 120, rows = s.rows || 30;
      try { s.proc.resize(cols, Math.max(5, rows - 1)); await new Promise((r) => setTimeout(r, 150)); s.proc.resize(cols, rows); } catch (e) {}
      await new Promise((r) => setTimeout(r, i === 0 ? 1500 : 6000));
      if ((s.dataBytes || 0) > before) return "redrawn";
      if (ptySessions.get(agentPath) !== s || isWorkingNow(agentPath)) return "changed";
    }
    const logs = await claudeLogsTail(agentPath);
    if (!logs || !deliveryScreen.screensDiffer(dialogTails.get(agentPath) || "", logs)) return "logs-same";
    return doReattach("blank, no redraw after two resize probes and claude logs shows a different screen");
  } catch (e) { return "error"; }
});
ipcMain.handle("agent-dialog-open", (event, { agentPath }) => promptLikelyOpen(agentPath)); // v1.65.0: mid-turn send must not type into a permission prompt
ipcMain.handle("get-agent-overview", () => overview.getAgentOverviewYielding(require("./hiddenAgents").mark(listAgents({ noAvatar: true }), hiddenAgentsValue()), sessionCwdPath, dialogOpenFor));   // v1.140.0 hidden flag
// ARGUS / the Bridge (v1.39.0) - see argus-data.js. The workspace root, not
// AGENTS_ROOT: in the sandbox the agents are fixtures but the report files are
// real, and they are only ever read here.
const ARGUS_WORKSPACE = testGuard.workspaceRoot() || AGENTS_ROOT; // shared root for the Library/open-path roots below; ARGUS itself and Memory read featureCtx (needs-setup when not configured) // v1.77.2: sandbox root in test mode, the real workspace otherwise (unchanged)
ipcMain.handle("argus-open-subscriber", (event, opts) => argus.openSubscriberPage(featureCtx.argus(), String((opts && opts.id) || "")));
ipcMain.handle("argus-data", (event, opts) => argus.getArgusData(featureCtx.argus(), opts || {}));
ipcMain.handle("argus-decision-count", () => argus.getDecisionBadge(featureCtx.argus()));
// v1.192.0 ARGUS "Scheduled" tab (read only): the saved snapshot of the computer's schedules plus this app's own clocks.
try {
  require("./schedules/main-schedules").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    context: () => featureCtx.schedules(),
    flowsEnabled: () => testGuard.flowsEnabled(),
    disabled: () => demo.ON,
    timers: () => {
      let wake = false; try { wake = require("./appConfig").section("wakeWatcher").enabled === true; } catch (e) { wake = false; }
      return [
        { name: "Stuck-turn checks and Keep working", ms: STUCK_CHECK_INTERVAL_MS, what: "looks for halted or stuck agents; sends Keep working nudges where it is switched on" },
        { name: "Keep agents alive", ms: ENSURE_AGENTS_ALIVE_INTERVAL_MS, what: "starts the background copy of an agent that has none (not paused ones)" },
        { name: "Wake-up watcher", ms: require("./wakeWatcherMain").SWEEP_MS, what: "wakes an idle agent that has new mail", state: wake ? "switched on" : "switched off" },
        { name: "Leftover process cleanup", ms: REAPER_INTERVAL_MS, what: "ends orphaned background agent processes" },
        { name: "Agent names re-pinned", ms: REPIN_AGENT_NAMES_INTERVAL_MS, what: "keeps agent names on their sessions" },
        { name: "Chat archive", ms: ARCHIVE_SYNC_INTERVAL_MS, what: "saves the transcript of each open session" },
        { name: "Parcel tracking", ms: require("./daily/shipments-track").POLL_MS, what: "My Daily asks the carriers about open parcels, when tracking is set up" },
      ];
    },
    log: (line) => console.log("[schedules] " + line),
  });
} catch (e) {
  console.error("schedules failed to load:", e && e.code);
}
ipcMain.handle("memory-data", () => memoryData.getMemoryData(featureCtx.memory()));
ipcMain.handle("memory-open-folder", (event, key) => memoryData.openMemoryFolder(featureCtx.memory(), key));
// Drill-down (v1.42.0): opening the report behind a number. argus-data
// validates the path against the links the status files themselves publish,
// so a renderer cannot ask for an arbitrary file.
ipcMain.handle("argus-open-source", (event, { file }) => argus.openSource(featureCtx.argus(), file));
// the owner's verdict on a weekly idea (v1.44.0). The only write path the Argus
// view has into an agent-owned file, and argus-data validates every field
// before touching it - see setIdeaDecision.
ipcMain.handle("argus-set-idea-decision", (event, payload) => argus.setIdeaDecision(featureCtx.argus(), payload || {}));
// Library tabs (v1.38.0) - see registry.js. Opening is by entry id only.
// v1.121.0: the registry lives in <workspaceRoot>\shared_registry; the root comes from the configuration (sandbox/demo: their own root).
const cfgList = (key) => { const v = require("./appConfig").get(key); return Array.isArray(v) ? v : v ? [v] : []; };
const uniqRoots = (a) => a.filter((x, i) => x && a.findIndex((y) => String(y).toLowerCase() === String(x).toLowerCase()) === i);
const registryBase = () => (demo.ON || testMode.TEST_MODE ? AGENTS_ROOT : require("./appConfig").get("workspaceRoot")) || AGENTS_ROOT;
ipcMain.handle("registry-list", () => registry.listRegistryAsync(registryBase()));
// v1.121.0: the Library is "ready" when its workspace folder is configured. The demo and a sandbox (which run on their own root) count as ready only once that root has a registry folder.
ipcMain.handle("library-ready", () => {
  try {
    if (demo.ON || testMode.TEST_MODE) return { ready: require("./appConfig").isReady("library") || fs.existsSync(path.join(AGENTS_ROOT, "shared_registry")) };
    return { ready: require("./appConfig").isReady("library") };
  } catch (e) { return { ready: true }; }
});
ipcMain.handle("registry-action", (event, { id, action }) =>
  ["open", "reveal", "copy", "view", "openPdf"].includes(action)
    ? registry.registryAction(registryBase(), String(id || ""), action)
    : { ok: false, error: "Unknown action." });
// Library read-state + per-document send history (v1.64.0): per-user, in userData, never the shared registry.
const libraryState = require("./libraryState").create(path.join(app.getPath("userData"), "library-state.json"));
ipcMain.handle("library-state-get", () => libraryState.get());
ipcMain.handle("library-state-op", (event, op) => libraryState.apply(op));
// Per-agent "Agent documents" panel (v1.75.0): read-only list of what one agent produced; opening goes by id.
const agentDocs = require("./agentDocs").create({
  // v1.92.0: the sandbox (test mode) lists only its own root too, like demo mode - never the real <scratch> folders.
  outputRoot: () => (demo.ON || testMode.TEST_MODE ? AGENTS_ROOT : cfgList("outputRoots")[0] || null),
  roots: () => (demo.ON || testMode.TEST_MODE ? [AGENTS_ROOT] : uniqRoots([ARGUS_WORKSPACE, ...cfgList("outputRoots"), AGENTS_ROOT, ...cfgList("documentRoots")])), // demo mode: only the demo root, // v1.75.4: Word articles written there by Acmeco Talk, Review Writer, EiC
  // v1.92.0: the same cached list the Library reads (registry-list), so ids, read state and the Library's image
  // thumbnails are shared; it answers in a few ms while the registry folder is unchanged.
  loadRegistry: () => registry.listRegistry(registryBase()),
  libraryState,
  shell,
  nativeImage: require("electron").nativeImage,
  thumbDir: path.join(app.getPath("userData"), "agent-docs-thumbs"),
});
// v1.92.0: per-agent open/closed + list/grid, in userData (not localStorage).
const agentDocsPrefs = require("./agentDocsPrefs").create(path.join(app.getPath("userData"), "agent-docs-prefs.json"));
// The renderer names an agent by its folder name only (never a path); main resolves it against its own agent list,
// rebuilt at most every 5 s (one listAgents() per burst of IPC calls, not per call).
const { resolveAgent: resolveDocsAgent } = require("./agentDocs");
let agentDocsList = { at: 0, list: [] };
function agentForDocs(agentKey) {
  try {
    if (Date.now() - agentDocsList.at > 5000) agentDocsList = { at: Date.now(), list: listAgents({ noAvatar: true }) };
    return resolveDocsAgent(agentDocsList.list, agentKey);
  } catch (e) { return null; }
}
const ADOC_HOW = ["view", "open", "reveal"];
ipcMain.handle("agent-docs-list", async (event, { agent: key, query } = {}) => {
  const agent = agentForDocs(key);
  const q = query && typeof query === "object" ? query : {};
  return agent ? agentDocs.list(agent, {
    type: typeof q.type === "string" ? q.type.slice(0, 20) : undefined,
    search: typeof q.search === "string" ? q.search.slice(0, 200) : "",
    sort: q.sort === "oldest" ? "oldest" : "newest",
    offset: Math.max(0, Math.min(100000, Number(q.offset) || 0)),
    refresh: !!q.refresh, stack: !!q.stack,
  }) : { items: [], total: 0, counts: {}, unread: 0 };
});
ipcMain.handle("agent-docs-summary", async (event, { agent: key } = {}) => {
  const agent = agentForDocs(key);
  return agent ? agentDocs.summary(agent) : { total: 0, unread: 0 };
});
ipcMain.handle("agent-docs-open", async (event, { agent: key, id, how } = {}) => {
  const agent = agentForDocs(key);
  if (!agent || !ADOC_HOW.includes(how)) return { ok: false, error: "Unknown agent or action." };
  return agentDocs.open(agent, String(id || "").slice(0, 200), how);
});
ipcMain.handle("agent-docs-thumb", async (event, { agent: key, id } = {}) => {
  const agent = agentForDocs(key);
  return agent ? agentDocs.thumbnail(agent, String(id || "").slice(0, 200)) : { ok: false };
});
ipcMain.handle("agent-docs-prefs-get", () => agentDocsPrefs.get());
ipcMain.handle("agent-docs-prefs-set", (event, patch = {}) => {
  if (!patch || !agentForDocs(patch.agent)) return { ok: false, error: "Unknown agent." };
  return agentDocsPrefs.set({ agent: patch.agent, open: patch.open, view: patch.view, type: patch.type });
});
// Clickable file paths in chat (v1.52.0 PDFs, generalized in v1.109.0). The text comes from an agent's reply, so
// src/openPath.js treats it as untrusted: allow-listed extensions or folders, existing, under these roots only; every
// open/refusal is logged (path only) to pdf-links.log. In test mode shell.openPath is replaced by a recorder
// (open-path-stub.jsonl in userData) so the sandbox can be clicked without launching anything.
function openPathRoots() {
  if (demo.ON) return [AGENTS_ROOT];
  const reports = require("./appConfig").get("sharedReports");
  const roots = uniqRoots([ARGUS_WORKSPACE, ...cfgList("outputRoots"), AGENTS_ROOT, reports || path.join(ARGUS_WORKSPACE, "shared_reports"), ...cfgList("openPathRoots")]);
  for (const n of ["desktop", "documents", "downloads", "pictures"]) {
    try { roots.push(app.getPath(n)); } catch (e) { /* folder not available */ }
  }
  if (testMode.TEST_MODE && process.env.AGENT_DESKTOP_OPEN_ROOT) roots.push(process.env.AGENT_DESKTOP_OPEN_ROOT);
  return roots;
}
const PDF_LINK_LOG = path.join(app.getPath("userData"), "pdf-links.log");
function logPdfLink(line) {
  console.log("[open-path] " + line);
  try {
    fs.appendFileSync(PDF_LINK_LOG, `${new Date().toISOString()} ${line}\n`);
  } catch (e) {
    /* logging must never be why a click fails */
  }
}
const pathOpener = require("./openPath").createOpener({
  roots: openPathRoots,
  log: logPdfLink,
  shell: testMode.TEST_MODE
    ? { openPath: async (p) => { try { fs.appendFileSync(path.join(app.getPath("userData"), "open-path-stub.jsonl"), JSON.stringify({ t: Date.now(), openPath: p }) + "\n"); } catch (e) { /* ignore */ } return ""; } }
    : shell,
});
ipcMain.handle("open-path", (event, { filePath } = {}) => pathOpener.open(filePath));
ipcMain.handle("open-local-pdf", (event, { filePath } = {}) => pathOpener.open(filePath)); // old name, same pipeline
ipcMain.handle("resolve-paths", (event, { guesses } = {}) => pathOpener.resolve(guesses));
// v1.125.0 My Designs (read only): handlers only; the library is read on each open of the page. "Open source folder" goes through pathOpener above.
try {
  require("./designsMain").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),
    openFolder: (p) => pathOpener.open(p),
    openExternal: (u) => (testMode.TEST_MODE ? Promise.resolve() : shell.openExternal(u)),
    disabled: () => demo.ON,
    log: (line) => console.log("[designs] " + line),
  });
} catch (e) {
  console.error("my designs failed to load:", e && e.code);
}
// v1.191.8 How-To library (read only): handler only; runs the shared howto.py json on demand.
try {
  require("./howtoMain").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),
    disabled: () => demo.ON,
    log: (line) => console.log("[howto] " + line),
  });
} catch (e) {
  console.error("howto failed to load:", e && e.code);
}
// v1.165.0 Products (read only): handler only; the library is read on each open of the page.
try {
  require("./productsMain").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),
    disabled: () => demo.ON,
    log: (line) => console.log("[products] " + line),
  });
} catch (e) {
  console.error("products failed to load:", e && e.code);
}
// v1.206.0 My Music: handlers only; the library is read on each open of the page.
try {
  require("./musicMain").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),
    disabled: () => demo.ON,
    log: (line) => console.log("[music] " + line),
  });
} catch (e) {
  console.error("music failed to load:", e && e.code);
}
// v1.180.0 Job Costs (read only): handler only; the file is read on each open of the page and on Refresh.
try {
  require("./jobCostsMain").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),
    disabled: () => demo.ON,
    log: (line) => console.log("[jobcosts] " + line),
  });
} catch (e) {
  console.error("job costs failed to load:", e && e.code);
}
// My Secrets (read only): handlers only. Never run in demo or test mode (they would reach the real vault tool).
try {
  require("./secretsMain").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),
    disabled: () => demo.ON || testMode.TEST_MODE,
    log: (line) => console.log("[secrets] " + line),
  });
} catch (e) {
  console.error("secrets failed to load:", e && e.code);
}
ipcMain.handle("approve-telegram-tasks", (event, { ids }) => overview.approveTelegramTasks(ids)); // v1.121.0: bridge folder + python from Setup (feature "telegram")

// v1.76.0: the account-wide usage scan runs in a worker thread (src/usageWorker.js) with its per-file
// records persisted in userData, so a launch no longer blocks the main thread for ~21 s on the first
// usage refresh. If the worker cannot start, the old main-thread call is used.
const USAGE_SCAN_CACHE_PATH = path.join(app.getPath("userData"), "usage-scan-cache.json");
let usageWorker = null;
let usageWorkerBroken = false;
let usageReqSeq = 0;
const usagePending = new Map(); // id -> { resolve, reject }
function failUsagePending(err) {
  for (const [, p] of usagePending) p.reject(err);
  usagePending.clear();
}
function getUsageWindowsOffThread() {
  if (usageWorkerBroken) return Promise.resolve(getUsageWindows());
  try {
    if (!usageWorker) {
      const { Worker } = require("worker_threads");
      usageWorker = new Worker(path.join(__dirname, "usageWorker.js"), { workerData: { cacheFile: USAGE_SCAN_CACHE_PATH } });
      usageWorker.on("message", (m) => {
        const p = m && usagePending.get(m.id);
        if (!p) return;
        usagePending.delete(m.id);
        if (m.id === 1) logStuckWatchdog(`startup: first usage scan answered by the worker in ${m.ms} ms (${m.loaded} file records restored from the cache)`);
        if (m.error) p.reject(new Error(m.error));
        else p.resolve(m.result);
      });
      usageWorker.on("error", (e) => {
        logStuckWatchdog(`usage worker error: ${e && e.message}`);
        usageWorkerBroken = true; // main-thread fallback from now on
        failUsagePending(e);
        usageWorker = null;
      });
      usageWorker.on("exit", (code) => {
        if (code !== 0) logStuckWatchdog(`usage worker exited with code ${code}`);
        failUsagePending(new Error("usage worker exited"));
        usageWorker = null;
      });
      usageWorker.unref();
    }
    const id = ++usageReqSeq;
    return new Promise((resolve, reject) => {
      usagePending.set(id, { resolve, reject });
      usageWorker.postMessage({ type: "get-usage-windows", id, usageNowFile: testGuard.usageNowPath() });
    }).catch((e) => {
      logStuckWatchdog(`usage worker request failed (${e && e.message}) - answered on the main thread`);
      return getUsageWindows();
    });
  } catch (e) {
    logStuckWatchdog(`usage worker could not start: ${e && e.message} - main-thread scan`);
    usageWorkerBroken = true;
    return Promise.resolve(getUsageWindows());
  }
}
ipcMain.handle("get-usage-windows", () => getUsageWindowsOffThread());

// renderer.js's PLAN_FIVE_HOUR_ESTIMATES fallback (used only when Anthropic's own confirmed rate_limits figure is not available) needs to know the
// plan. It used to be inferred from a line in one person's facts file (2026-09-20); it is now the planTier setting.
// v1.121.0: the plan comes from the configuration layer (planTier: pro | max5x | max20x), set in Setup. Not set = null: the renderer then shows
// the usage count without a percentage instead of assuming a plan.
function getInferredPlanId() { try { return require("./appConfig").get("planTier") || null; } catch (e) { return null; } }
ipcMain.handle("get-inferred-plan-id", () => getInferredPlanId());

// 2026-09-20: pairs with renderer.js's rebuildChatView() pendingSent-expiry
// handling - a message that never landed in the transcript within
// PENDING_SENT_TIMEOUT_MS used to just silently vanish from the chat view
// with no signal anywhere. the owner lost a long, detailed reply to the Trade
// Show agent this way and only noticed because the agent's next reply
// didn't reflect it. This fires an OS notification so a delivery failure is
// visible even if Agent Desktop isn't the focused window at the time.
// v1.68.0: name the CAUSE of a failed delivery in one short line. dead link = the pty is gone or the connection module is
// reconnecting; stuck Enter = the text still sits in the CLI input box; queued mid-turn = the agent is working and
// the CLI has the message queued behind the turn; unknown = none of the above (the claude-logs tail line below helps).
function classifySendFailure(agentPath, info) {
  const i = info || {};
  const st = connHealth.getState(agentPath).state;
  const s = ptySessions.get(agentPath);
  if (st !== "connected") return "dead-link(" + st + ")";
  if (!s || !s.proc) return "dead-link(no-pty)";
  if (inputHoldsUnsentText(agentPath, i.text || "")) return "stuck-enter";
  if (deliveryScreen.isQueued(dialogTails.get(agentPath) || "", i.text || "")) return "queued-mid-turn";
  if (i.received || (i.midTurn && i.working) || i.busyWait) return "queued-mid-turn";
  return "unknown";
}
ipcMain.handle("notify-send-failed", (event, { agentPath, text, info }) => {
  // v1.69.4: the message sits in the CLI's own queue (screen shows the queued-messages footer): it is not lost, so no
  // "not confirmed" alarm - the transcript receipt arrives when the turn ends. Still logged below.
  let scr = null;
  try { scr = screenStateFor(agentPath, String(text || "").slice(-40), text); } catch (e) {}
  try {
    // 2026-11-15: a stuck agent with many queued messages fired ~200 toasts in 4 minutes (each retry of each message) - one per agent per 5 min.
    const nowMs = Date.now();
    global.__sendFailToastAt = global.__sendFailToastAt || new Map();
    const toastOk = nowMs - (global.__sendFailToastAt.get(agentPath) || 0) > 5 * 60 * 1000;
    if (toastOk) global.__sendFailToastAt.set(agentPath, nowMs);
    if (toastOk && Notification.isSupported() && !(scr && scr.cause === "queued")) {
      const agentName = path.basename(agentPath);
      const preview = (text || "").replace(/\s+/g, " ").trim().slice(0, 120);
      const n = new Notification({
        title: `${agentName}: message not confirmed`,
        body: `It has not appeared in the agent's transcript and the agent has gone quiet - open Agent Desktop and check the conversation before resending. "${preview}${text && text.length > 120 ? "â€¦" : ""}"`,
      });
      n.on("click", () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      n.show();
    }
  } catch (e) {
    /* a notification failure must never break anything else */
  }
  let cause = "unknown";
  try { cause = classifySendFailure(agentPath, Object.assign({}, info, { text })); } catch (e) {}
  const inf = info || {};
  if (scr) logStuckWatchdog(`notify-send-failed: ${agentPath} screen-cause=${scr.cause}${scr.cause === "queued" ? " (notification suppressed)" : ""} screen: ${scr.lines}`.slice(0, 2400));
  logStuckWatchdog(`notify-send-failed: ${agentPath} - message never landed in transcript, re-queued [cause=${cause} why=${inf.why || "?"} age=${inf.ageSec != null ? inf.ageSec + "s" : "?"} midTurn=${inf.midTurn ? 1 : 0} received=${inf.received ? 1 : 0} nudges=${inf.nudges || 0} working=${inf.working ? 1 : 0}]`);
  // v1.67.0: the log never said WHY. Snapshot the agent's own screen (`claude logs <id>`) at failure time:
  // idle + empty input box = dead link, text in the box = stuck Enter, a dialog = prompt waiting.
  try {
    const sess = ptySessions.get(agentPath);
    const id = sess && sess.agentId ? String(sess.agentId).slice(0, 8) : null;
    if (id && /^[0-9a-f]{8}$/i.test(id) && sess.shell) {
      execFile(sess.shell, ["logs", id], { windowsHide: true, timeout: 8000, env: sess.spawnEnv, maxBuffer: 1024 * 1024 }, (err, stdout) => {
        const tail = stripTerminalCodes(String(stdout || "")).replace(/\s+/g, " ").trim().slice(-500);
        logStuckWatchdog(`notify-send-failed: ${agentPath} claude logs ${id} tail: ${err && !tail ? "(unavailable: " + err.message + ")" : deliveryScreen.lastLines(stdout, 12, 500, text)}`);
        // v1.69.4: the CLI itself shows the text (claude logs) but our attach screen does not = dead / blank attach
        try {
          const want = deliveryScreen.squash(String(text || "")).slice(-40);
          if (want.length >= 3 && deliveryScreen.squash(tail).includes(want) && !deliveryScreen.hasSnippet(dialogTails.get(agentPath) || "", want)) {
            logStuckWatchdog(`notify-send-failed: ${agentPath} cause=dead-attach (claude logs shows the message text, the attach screen does not) screen: ${deliveryScreen.lastLines(dialogTails.get(agentPath) || "", 25, 1000, text)}`.slice(0, 2400));
          }
        } catch (e) {}
      });
    }
  } catch (e) { /* diagnostics only */ }
  return { ok: true };
});

// v1.23.0 guards (handoff-reset + usage-limit warnings) - isolated module, loaded
// defensively so a bug there can only disable the guards, never the app.
try {
  require("./guards-main").init({
    isAuthBroken: () => authStatus.isBroken(),
    ipcMain,
    Notification,
    getMainWindow: () => mainWindow,
    sessionCwdFor: sessionCwdPath, // v1.93.0: guards only read transcripts
    archive: require("./archive"),
    log: (line) => logStuckWatchdog(line),
    resolveClaudeExecutable,
  });
} catch (e) {
  console.error("guards-main failed to load:", e);
}

// v1.111.0 PC health panel: live collector process, only while the panel is open (src/pcHealthMain.js).
try {
  require("./pcHealthMain").init({ ipcMain, app, getMainWindow: () => mainWindow, testMode: testMode.TEST_MODE, log: (line) => logStuckWatchdog(line) });
} catch (e) {
  console.error("pc health failed to load:", e);
}

// v1.108.0 Predicted replies: a Haiku-suggested reply shown as ghost text in the message box (src/predict.js).
try {
  require("./predictMain").init({ ipcMain, app, getMainWindow: () => mainWindow, privateCliDir, testMode: testMode.TEST_MODE });
} catch (e) {
  console.error("predict failed to load:", e);
}

// v1.164.0 PHONE ALERTS: a short ntfy push ("<agent> needs you" / "<agent> finished") when the owner switches it on in the sidebar. Default OFF,
// per user, text limited to agent name + fixed phrase (src/phonePush.js). A fault here only disables the feature.
let phonePush = null;
try {
  phonePush = require("./phonePushMain").init({
    ipcMain, app, safeStorage: require("electron").safeStorage, getMainWindow: () => mainWindow, testMode: testMode.TEST_MODE,
    openQuestionsDir: () => openQuestionsDir(), log: (l) => logStuckWatchdog(l),
    knownAgents: () => listAgents({ noAvatar: true }).map((a) => a.folderName),
    agentName: (p) => { try { const a = listAgents({ noAvatar: true }).find((x) => x.path === p); return (a && (a.displayName || a.folderName)) || path.basename(p); } catch (e) { return path.basename(p); } },
  });
} catch (e) {
  console.error("phone alerts failed to load:", e);
}

try {
  require("./voice-main").init({ ipcMain, app, log: (line) => logStuckWatchdog(line) });
} catch (e) {
  console.error("voice-main failed to load:", e);
}

// v1.55.0 IRIS - Agent Desktop-to-Agent Desktop link. Off until the user turns
// it on in the Links view. After app ready because it needs safeStorage (DPAPI)
// for its keys; isolated like the guards so a fault only disables IRIS.
// v1.121.0: IRIS listens on the local network, so it starts only with a consent record (iris.enabled AND iris.consentAt in app-config.json,
// written by the Setup UI, the one-time existing-pairing rule, or the deploy tool; src/irisGate.js). Until then its IPC channels answer "off".
let irisStarted = false;
let irisSvc = null; // v1.192.0: the IRIS service, so an agent session opening can refresh the peers' agent list (refreshDirectory)
function startIrisIfAllowed() {
  if (demo.ON || irisStarted) return;
  const cfg = require("./appConfig");
  if (!cfg.isConsented("iris")) return;
  irisStarted = true;
  require("./irisGate").removeStubs(ipcMain);
  try {
    irisSvc = require("./iris/main-iris").init({
      ipcMain,
      // v1.192.0: IRIS never types into an Agent Desktop copy while a session outside Agent Desktop owns the agent (one-copy rule, foreignOwnerNow)
      // v1.192.1: reads the CURRENT agent list (foreignOwnerForCwd lists the live copies when the registry shows a candidate), not the cached one
      outsideOwners: async (agentPath) => { const o = await foreignOwnerForCwd(sessionCwdFor(agentPath)); return o ? [o] : []; },
      adRunning: (agentPath) => { const s = ptySessions.get(agentPath); return !!(s && s.proc); },
      dialog,
      getLang: () => { try { const f = readUiFlags(); return f && f.setupLang ? f.setupLang : (/^he\b/i.test(app.getLocale() || "") ? "he" : "en"); } catch (e) { return "en"; } },
      ownerName: () => { try { return require("./appConfig").get("ownerName") || ""; } catch (e) { return ""; } },
      app,
      safeStorage: require("electron").safeStorage,
      Notification,
      getMainWindow: () => mainWindow,
      log: (line) => logStuckWatchdog(line),
      testMode: testMode.TEST_MODE,
      openQuestionsDir,   // v1.196.0 held replies get THYRA cards
    });
  } catch (e) {
    console.error("iris failed to load:", e);
    try { logStuckWatchdog(`iris failed to load: ${e.message}`); } catch (e2) {}
  }
}
app.whenReady().then(() => {
  if (demo.ON) return; // v1.86.0 demo mode: no IRIS (no network port, no pairing data)
  try {
    const cfg = require("./appConfig"); const gate = require("./irisGate");
    const g = gate.grandfather({ cfg, userDataDir: app.getPath("userData") });
    if (g.granted) { try { logStuckWatchdog("iris: consent recorded from the existing pairing"); } catch (e2) {} }
    gate.registerStubs(ipcMain);
    cfg.onChange(() => startIrisIfAllowed());
    startIrisIfAllowed();
  } catch (e) { console.error("iris gate failed (IRIS stays off):", e && e.message); }
});

// v1.96.0 wake-agent: pipe command so the COO / Security agent can wake a stopped or idle agent (guardrails in src/wakeAgent.js).
// Isolated like IRIS and PHEME: a fault here can only disable the pipe. The caller is identified by process ancestry up to
// the COO / Security bg session (ids recorded by wakeNoteSession); no secret is handed to any session.
app.whenReady().then(() => {
  if (demo.ON) return; // demo mode: no wake pipe (fictional agents, and nothing for a live CLI to find)
  try {
    require("./wakeAgentMain").init({
      ipcMain,
      app,
      getMainWindow: () => mainWindow,
      listAgents: () => listAgents({ noAvatar: true }),
      listBgAgents: () => listBackgroundAgents(resolveClaudeExecutable(), { ...process.env, ...CLAUDE_AUTOUPDATER_DISABLE_ENV }, { fresh: true }),
      workspace: AGENTS_ROOT,
      log: (line) => logStuckWatchdog(line),
      governor: loadGovernor,
      testMode: testMode.TEST_MODE,
    });
  } catch (e) {
    console.error("wake-agent failed to load:", e);
    try { logStuckWatchdog(`wake-agent failed to load: ${e.message}`); } catch (e2) {}
  }
});

// v1.137.0 wake-up watcher (Project Autopilot): wakes an IDLE attached agent when a mail marker addresses it. OFF unless app-config.json
// has "wakeWatcher": { "enabled": true } ("dryRun": true = log only). Logic: src/wakeWatcher.js (pure) + src/wakeWatcherMain.js (I/O);
// delivery is the same verified path as Keep going. Isolated: a fault here only disables the watcher.
const lastHumanInputAt = new Map(); // agentPath -> ms of the last terminal-input from the person (set in the terminal-input handler)
let wakeWatcherInst = null;
function startWakeWatcher() {
  if (demo.ON || wakeWatcherInst) return;
  try {
    const cfgm = require("./appConfig"), WA = require("./wakeAgent");
    const secs = () => { try { return cfgm.section("wakeWatcher"); } catch (e) { return {}; } };
    const mailDir = () => {
      const s = secs();
      if (typeof s.mailDir === "string" && path.isAbsolute(s.mailDir)) return s.mailDir;
      return cfgm.path("workspaceRoot", "shared_state", "mail") || path.join(AGENTS_ROOT, "shared_state", "mail");
    };
    wakeWatcherInst = require("./wakeWatcherMain").create({
      settings: secs,
      log: (line) => logStuckWatchdog(line),
      mailDir,
      projectsDir: () => cfgm.path("workspaceRoot", "shared_state", "projects") || path.join(AGENTS_ROOT, "shared_state", "projects"), // from workspaceRoot, independent of a mailDir override
      stateFile: () => path.join(app.getPath("userData"), "wakewatcher.json"),
      testBlocked: () => testMode.TEST_MODE && (!testMode.liveAgentsPermitted() || !testGuard.flowsEnabled()),
      // only agents this app has a live attached session for; a stopped agent reads its mail at its next start
      agents: () => {
        const out = [];
        for (const [p, s] of ptySessions) if (s && !s.starting && s.proc) out.push({ name: path.basename(p), path: p });
        return out;
      },
      neverWake: (a, extra) => {
        let cfg = null; try { cfg = readJsonFile(path.join(a.path, "agent_config.json")); } catch (e) { cfg = null; }
        const disp = cfg && (cfg.name || cfg.displayName) ? String(cfg.name || cfg.displayName) : a.name;
        return !!WA.isNeverWake(extra, { displayName: disp, folderName: a.name }) || WA.flaggedPersonal(cfg);
      },
      warm: (a) => require("./archive").warmStats(sessionCwdPath(a.path)),
      facts: (a) => {
        const sc = sessionCwdPath(a.path), act = getSessionActivity(sc), nt = require("./archive").newestTranscript(sc);
        const tail = dialogTails.get(a.path) || "";
        let paused = false; try { paused = !!readJsonFile(path.join(a.path, "agent_config.json")).paused; } catch (e) { /* no config */ }
        return {
          working: !!(act && act.working), unknown: !tail.trim(),   // nothing known about the screen = never wake blind
          idleForMs: nt ? Math.max(0, Date.now() - nt.mtimeMs) : null,
          dialogOpen: promptLikelyOpen(a.path),
          inputBoxNonEmpty: require("./handoffLogic").draftInInputBox(tail.slice(-600)),
          handoffActive: (() => { const at = kgHandoffActive.get(norm_kg(a.path)); return !!at && Date.now() - at < 50 * 60 * 1000; })(),
          lastHumanTypedAt: lastHumanInputAt.get(a.path) || 0, paused,
        };
      },
      throttle: () => {
        const tf = testGuard.usageNowPath(); if (!tf) return null;
        const j = readJsonFile(tf); return j && j.fleetThrottle && j.fleetThrottle.state;
      },
      cpuHold: () => {
        try { if (loadGovernor && loadGovernor.nudgeBlock()) return true; } catch (e) { /* governor optional */ }
        try {
          const SL = require("./startLimiter");
          const info = SL.readHoldFile(path.join(require("./cpuGuardInstall").defaultStateDir(), "state", "fleet_hold.json"));
          return !!(info && SL.holdIsActive(info, Date.now(), undefined, info.mtimeMs));
        } catch (e) { return false; }
      },
      deliver: (agentInfo, line) => deliverToAgentVerified(agentInfo.path, line, "a wake-up line", { ttlSec: 180 }),
      notify: () => {},   // events are in the app log; the stall detector reads that, nobody is messaged from here
    });
    wakeWatcherInst.start();
    app.on("before-quit", () => { try { wakeWatcherInst.stop(); } catch (e) { /* closing */ } });
  } catch (e) {
    console.error("wake watcher failed to load:", e);
    try { logStuckWatchdog(`wake watcher failed to load: ${e.message}`); } catch (e2) {}
    wakeWatcherInst = null;
  }
}
app.whenReady().then(() => { setTimeout(startWakeWatcher, 20000); }); // after the first agents are attached

// v1.113.0 voice inbox: a dictation is addressed to the agent that was selected when the key was pressed (active-agent.json) and
// dropped into <userData>\voice-inbox; the renderer delivers it to THAT agent through the outbox, whatever tab is open.
app.whenReady().then(() => {
  if (demo.ON) return; // v1.86.0 demo mode: no dictation inbox
  try {
    require("./voiceInbox").init({ app, ipcMain, getMainWindow: () => mainWindow, log: (line) => logStuckWatchdog(line), governor: loadGovernor });
  } catch (e) {
    console.error("voice inbox failed to load:", e);
    try { logStuckWatchdog(`voice inbox failed to load: ${e.message}`); } catch (e2) {}
  }
});

// v1.77.4 PHEME delivery: the Stream Deck dictation tool hands its text to the selected agent over a local token-guarded pipe
// (src/phemeDelivery.js); the renderer sends it through the normal Send path, this side verifies it landed. Isolated like IRIS.
app.whenReady().then(() => {
  if (demo.ON) return; // v1.86.0 demo mode: no PHEME dictation pipe
  try {
    require("./phemeMain").init({
      ipcMain,
      app,
      getMainWindow: () => mainWindow,
      ptyState: (p) => { const s = ptySessions.get(p); return !s ? "none" : s.starting ? "starting" : s.proc ? "attached" : "none"; },
      transcriptHas: (p, text, sinceMs) => transcriptTailHasText(p, text, sinceMs),
      sentLogSince: (p, sinceMs) => (lastSentAt.get(p) || 0) >= sinceMs,
      log: (line) => logStuckWatchdog(line),
      testMode: testMode.TEST_MODE,
    });
  } catch (e) {
    console.error("pheme delivery failed to load:", e);
    try { logStuckWatchdog(`pheme delivery failed to load: ${e.message}`); } catch (e2) {}
  }
});

// v1.72.0 My Daily - tasks, schedule, shopping and email overview. No timers; loads on demand (see daily/main-daily.js).
try {
  require("./daily/main-daily").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    cfg: require("./appConfig"),   // v1.121.0: every location, name and helper program of My Daily comes from the configuration layer
    runPython: demo.ON ? async () => "" : undefined, // v1.86.0 demo mode: task edits never run a script
    dataDir: app.getPath("userData"),
    safeStorage: require("electron").safeStorage,
    openExternal: (u) => require("electron").shell.openExternal(u),
    testMode: testMode.TEST_MODE,
    log: (line) => logStuckWatchdog(line),
    // v1.78.0 Decisions tab: answers reach the agent through the same verified path as Keep going (message channel, pty fallback, transcript check)
    deliverToAgent: (agentPath, text) => deliverToAgentVerified(agentPath, text, "a My Daily decision answer", { ttlSec: 600 }),
    knownAgent: (agentPath) => kgKnownAgent(agentPath),
    privateCliDir,   // 2026-10-27: Shipments reads order screenshots through the private Claude CLI
  });
} catch (e) {
  console.error("my daily failed to load:", e);
}

// v1.81.0 My Health (HYGIEIA) stage 1 - handlers only; the store and importers load on first use (health/main-health.js).
try {
  const healthMain = require("./health/main-health").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    dialog,
    openExternal: (u) => require("electron").shell.openExternal(u),
    userData: app.getPath("userData"),
    testMode: testMode.TEST_MODE,
    log: (line) => logStuckWatchdog(line),   // counts and ids only, never a value (tests/health.test.js enforces it)
    // Routine reminders (v1.82.0): NEUTRAL fixed text only (reminders.js), never a routine name or any health detail. Sandbox: no real toast.
    notify: (text) => {
      if (testMode.TEST_MODE || !Notification.isSupported()) return;
      const n = new Notification({ title: "Routine", body: text });
      n.on("click", () => { try { if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.show(); mainWindow.focus(); } } catch (e) { /* window gone */ } });
      n.show();
    },
  });
  // One small read of routines.json after start; arms a single timer only if a reminder is enabled. No timer otherwise.
  global.__healthMain = healthMain;
  app.whenReady().then(() => healthMain.boot()).catch(() => {});
} catch (e) {
  console.error("my health failed to load:", e && e.code);
}

// v1.83.0 TOOLS v1 - handlers only; the catalogue, launcher and stats code load on first use (tools/main-tools.js).
try {
  require("./tools/main-tools").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    dialog,
    openExternal: (u) => require("electron").shell.openExternal(u),
    nativeImage: require("electron").nativeImage,
    userData: app.getPath("userData"),
    workspaceRoot: AGENTS_ROOT,
    testMode: testMode.TEST_MODE,
    openInternal: (what) => { if (what === "thyra") { openApprovalsWindow(); return true; } return false; },   // v1.156.0: a My Tools card that opens a part of Agent Desktop itself (src/tools/internalOpen.js)
    log: (line) => logStuckWatchdog(line),   // ids and counts only
  });
} catch (e) {
  console.error("tools failed to load:", e && e.code);
}

// v1.87.0 MY RESEARCH tab - handlers only; the service loads on the first call (research/main-research.js).
try {
  const researchMain = require("./research/main-research").init({
    ipcMain,
    getMainWindow: () => mainWindow,
    workspaceRoot: AGENTS_ROOT,
    userData: app.getPath("userData"),
    openExternal: (u) => require("electron").shell.openExternal(u),
    openPath: (p) => (testMode.TEST_MODE ? Promise.resolve("") : require("electron").shell.openPath(p)),   // Monthly PC audit tab: open a report PDF
    testMode: testMode.TEST_MODE,
    log: (line) => logStuckWatchdog(line),   // codes only
    // v1.89.0 "Write to <agent>": the SAME verified delivery and classification as My Daily > Tasks "Write an answer"
    deliverToAgent: (agentPath, text) => deliverToAgentVerified(agentPath, text, "a My Research message", { ttlSec: 600 }),
    classifyDelivery: (r) => require("./daily/decisions-main").classifyDelivery(r),
    listAgents: () => listAgents({ noAvatar: true }),   // v1.141.0: the Skills & Plugins rotation editor offers and checks names against this (hidden agents included)
    resolveAgent: (name) => {   // an agent NAME from a digest -> its folder in the app's own agent list (folder or display name), else null
      const low = String(name || "").trim().toLowerCase();
      const a = listAgents({ noAvatar: true }).find((x) => x.folderName.toLowerCase() === low || String(x.displayName || "").toLowerCase() === low);
      return a && kgKnownAgent(a.path) ? a.path : null;
    },
    isAgentRunning: (agentPath) => {   // a live pty in this app, or a live Claude session with a message socket for this folder
      for (const [p, s] of ptySessions) if (s && s.proc && norm_kg(p) === norm_kg(agentPath)) return true;
      try { return !!require("./agentChannel").resolveAddress(agentPath); } catch (e) { return false; }
    },
  });
  app.on("before-quit", () => { try { researchMain.flushImages(); } catch (x) { /* best effort */ } });   // v1.91.0: keep the image index
} catch (e) {
  console.error("research failed to load:", e && e.code);
}

// v1.90.0 MY FINANCE skeleton - handlers only; the service loads on the first call (finance/main-finance.js). Not in demo mode (the demo
// has its own invented My Finance mock-up and must never read a real folder).
if (!demo.ON) {
  try {
    require("./finance/main-finance").init({
      ipcMain,
      getMainWindow: () => mainWindow,
      userData: app.getPath("userData"),
      appDir: path.join(__dirname, ".."),
      testMode: testMode.TEST_MODE,
      openPath: (p) => require("electron").shell.openPath(p),
      log: (line) => logStuckWatchdog(line),   // channel names and codes only, never amounts
    });
  } catch (e) {
    console.error("finance failed to load:", e && e.code);
  }
}

function intakeOpenStub(what, p) { try { fs.appendFileSync(path.join(app.getPath("userData"), "intake-open-stub.jsonl"), JSON.stringify({ what, path: p }) + "\n"); } catch (e) { /* ignore */ } return ""; }
// INTAKE (phone app, PC side): handlers only. Not in demo mode.
if (!demo.ON) {
  try {
    require("./intake/main-intake").init({
      ipcMain,
      getMainWindow: () => mainWindow,
      log: (line) => logStuckWatchdog(line),   // channel names and codes only, never item text
      cfg: (k) => { try { return require("./appConfig").get(k); } catch (e) { return null; } },
      sentLogPath: path.join(app.getPath("userData"), "intake_ad_sent.jsonl"),
      agentPathFor: (name) => { const n = String(name || ""); return n && !/[\\/:*?"<>|]/.test(n) && n !== "." && n !== ".." && fs.existsSync(path.join(AGENTS_ROOT, n)) ? path.join(AGENTS_ROOT, n) : null; },
      deliverToAgent: (agentPath, text, label) => deliverToAgentVerified(agentPath, text, typeof label === "string" && label ? label : "an approved Intake item", { ttlSec: 600 }),
      listAgentNames: () => listAgents({ noAvatar: true }).map((a) => a.folderName),
      thumbOf: (buf) => { const im = require("electron").nativeImage.createFromBuffer(buf); if (im.isEmpty()) return null; const sz = im.getSize(); return (sz.width > 360 ? im.resize({ width: 360 }) : im).toJPEG(70); },
      // a test instance launches nothing: opens and reveals are only recorded in its own userData
      openFile: (p) => (testMode.TEST_MODE ? intakeOpenStub("open", p) : require("electron").shell.openPath(p)),
      showFile: (p) => (testMode.TEST_MODE ? intakeOpenStub("reveal", p) : require("electron").shell.showItemInFolder(p)),
    });
  } catch (e) {
    console.error("intake failed to load:", e && e.code);
  }
}

// TASK LIST (plain-language view of the fleet task stores): handlers only. Not in demo mode.
if (!demo.ON) {
  try {
    require("./tasklist/main-tasklist").init({
      ipcMain,
      getMainWindow: () => mainWindow,
      log: (line) => logStuckWatchdog(line),   // channel names and codes only, never task text
      cfg: (k) => { try { return require("./appConfig").get(k); } catch (e) { return null; } },
      // v1.191.5: Reply on a row reaches the agent through the same verified delivery as My Daily decisions and Intake comments
      agentPathFor: (name) => { const n = String(name || ""); return n && !/[\\/:*?"<>|]/.test(n) && n !== "." && n !== ".." && fs.existsSync(path.join(AGENTS_ROOT, n)) ? path.join(AGENTS_ROOT, n) : null; },
      deliverToAgent: (agentPath, text, label) => deliverToAgentVerified(agentPath, text, typeof label === "string" && label ? label : "a Task List reply", { ttlSec: 600 }),
    });
  } catch (e) {
    console.error("tasklist failed to load:", e && e.code);
  }
}

// CONTACTS (basic CRM over the Personal Assistant agent's contacts.json): handlers only, IPC only (no port). Not in demo mode.
if (!demo.ON) {
  try {
    require("./contacts/main-contacts").init({
      ipcMain,
      getMainWindow: () => mainWindow,
      log: (line) => logStuckWatchdog(line),   // channel names and codes only, never names, mails or notes
      cfg: (k) => { try { return require("./appConfig").get(k); } catch (e) { return null; } },
    });
  } catch (e) {
    console.error("contacts failed to load:", e && e.code);
  }
}

// PROJECTS (Project Autopilot ledger view): handlers only. Not in demo mode.
if (!demo.ON) {
  try {
    require("./projects/main-projects").init({
      ipcMain,
      getMainWindow: () => mainWindow,
      log: (line) => logStuckWatchdog(line),   // channel names and codes only, never project text
      cfg: (k) => { try { return require("./appConfig").get(k); } catch (e) { return null; } },
    });
  } catch (e) {
    console.error("projects failed to load:", e && e.code);
  }
}

// --- Chats panel (per-agent conversation list / switch / rename) -----------
//
// Each agent's `.claude-session` cwd accumulates one <sessionId>.jsonl per
// distinct conversation (a fresh one on first open, another on every
// /clear). listConversations() turns that pile into a titled list; the
// panel lets the user resume any of them or start a new one - the same
// model as claude.ai/code's "Recents", from the same on-disk data.

ipcMain.handle("list-conversations", (event, { agentPath }) => {
  const sessionCwd = sessionCwdFor(agentPath);
  // Same freshness courtesy as list-archived-days: fold in anything the
  // live session has written since the last 30s archive tick before listing.
  const session = ptySessions.get(agentPath);
  if (session && !session.starting) {
    try {
      syncArchive(agentPath, sessionCwd);
    } catch (e) {}
  }
  return listConversations(sessionCwd);
});

ipcMain.handle("rename-conversation", (event, { agentPath, sessionId, title }) => {
  // Throws (Invalid session id / empty title / file not found) surface to
  // the renderer's catch - see archive.js setConversationTitle().
  return setConversationTitle(sessionCwdFor(agentPath), sessionId, title);
});

// Point this agent's live session at a different past conversation
// (resumeSessionId), or start a brand-new one (newConversation: true).
// Either way the running `claude --bg` process has to be replaced: it's
// bound to whatever conversation it was dispatched with, and only a fresh
// dispatch (`--bg --resume <id>` or `--bg` with no --continue) can change
// that. Tear down the attach pty, stop the bg daemon, dispatch a new one;
// the renderer then re-attaches through its normal start-terminal path.
ipcMain.handle("switch-conversation", (event, args) => switchConversationImpl(args.agentPath, args));
// v1.141.1: one reset = one live copy (src/resetGuard.js has the incident and the rules). A NEW-conversation switch (Reset Session,
// handoff reset) goes through the per-agent reset lock: a second one while the first runs, or within RESET_IDEMPOTENCY_MS after it,
// is logged and handed the first one's result instead of starting another copy. Every reset logs its trigger to the watchdog log.
// A resume switch (Restart Session, restartAgentSession) takes the same lock as a "serial" job: never deduped, but a restart and a
// reset of one agent never overlap (SE review B).
function switchConversationImpl(agentPath, args) {
  const a = args || {};
  const sessionCwd = sessionCwdFor(agentPath);
  const trigger = String(a.trigger || (a.newConversation ? "unspecified" : "resume-switch")).slice(0, 60);
  const name = path.basename(agentPath);
  resetAgentPaths.set(dispatchKey(sessionCwd), agentPath);
  return resetLock.run(dispatchKey(sessionCwd), trigger, async () => {
    const res = await switchConversationCore(agentPath, a);
    scheduleSwitchAttachGuard(agentPath, sessionCwd, res && res.agentId, trigger);
    return res;
  }, (m) => logStuckWatchdog(`reset: ${name} ${m}`), { kind: a.newConversation ? "reset" : "serial", coalesce: !a.newConversation && !a.placeholder, ident: String(a.resumeSessionId || "") });
}
// v1.155.1 (user bug report, 2026-11-07): after a resume-switch the renderer's re-attach never came (client EXITED, no `attach` line),
// the agent stayed green with no pty and every message bounced "no active session" for 25 min. The renderer normally attaches within
// seconds; if no pty session exists 12 s after the switch, attach it from the main process once (known agentId, no second copy).
function scheduleSwitchAttachGuard(agentPath, sessionCwd, agentId, trigger) {
  const name = path.basename(agentPath);
  setTimeout(async () => {
    try {
      if (ptySessions.has(agentPath)) return;
      logStuckWatchdog(`switch-attach-guard: ${name} no pty 12 s after ${trigger}; attaching from main (agentId=${agentId || "?"})`);
      ptySessions.set(agentPath, { starting: true, pendingInput: [] });
      try {
        await startTerminalSession(agentPath, sessionCwd, 120, 30, agentId || undefined, false, false, "switch-attach-guard");
      } catch (e) {
        ptySessions.delete(agentPath);
        logStuckWatchdog(`switch-attach-guard: ${name} attach failed: ${e && e.message}`);
        try { connHealth.onAttachFailed(agentPath, String(e && e.message), { cols: 120, rows: 30 }); } catch (e2) {}
      }
    } catch (e) {}
  }, 12000);
}
async function switchConversationCore(agentPath, { resumeSessionId, newConversation, initialPrompt, placeholder }) {
  const sessionCwd = sessionCwdFor(agentPath);
  { const d = dupSpawn(); await refuseIfForeignOwner(d.shell, d.spawnEnv, sessionCwd, "conversation switch / reset"); }
  // Drop the ptySessions entry BEFORE killing the pty: proc.onExit ->
  // handlePtyExit checks `if (!session) return` first, so removing it now
  // means the exit won't trigger handlePtyExit's auto-reattach, which would
  // otherwise immediately reconnect to the very conversation we're leaving.
  const live = ptySessions.get(agentPath);
  if (live && !live.starting) {
    if (live.archiveTimer) clearInterval(live.archiveTimer);
    try {
      syncArchive(agentPath, sessionCwd);
    } catch (e) {}
    ptySessions.delete(agentPath);
    try {
      if (live.proc) live.proc.kill();
    } catch (e) {}
  }
  // review M1: claim the slot BEFORE the (slow) stop so input arriving meanwhile queues instead of being dropped
  if (placeholder) ptySessions.set(agentPath, { starting: true, pendingInput: [] });
  // Stop the underlying `claude --bg` copies for this cwd.
  // v1.141.1: was the stopBackgroundAgentForCwd helper, whose hard 5 s race returned with the old copy still alive on a loaded PC, so the
  // new copy was dispatched next to it (2026-10-24 06:13). Now: stop EVERY live copy of this folder and continue only once two
  // fresh listings in a row show none; still alive at the deadline = throw, never a second copy.
  const shell = process.platform === "win32" ? resolveClaudeExecutable() : "claude";
  const spawnEnv = { ...process.env, CLAUDE_CODE_FORCE_SESSION_PERSISTENCE: "1", ...CLAUDE_AUTOUPDATER_DISABLE_ENV };
  try {
    const r = await resetGuard.stopAllAndConfirmGone({
      listCopies: () => listLiveCopies(shell, spawnEnv, sessionCwd, { fresh: true }),
      stop: (id) => stopCopy(shell, id, spawnEnv),
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      log: (m) => logStuckWatchdog(`switch-conversation: ${path.basename(agentPath)} ${m}`),
    });
    if (r.stopped.length) logStuckWatchdog(`switch-conversation: ${path.basename(agentPath)} old copy ${r.stopped.join(", ")} confirmed gone after ${Math.round(r.waitedMs / 1000)} s`);
  } catch (e) {
    if (placeholder) dropPlaceholder(agentPath);
    logStuckWatchdog(`switch-conversation: ${path.basename(agentPath)} NOT starting a new copy: ${e.message}`);
    throw e;
  }
  const opts = newConversation ? { forceFresh: true, initialPrompt, urgent: true } : { resumeSessionId, urgent: true };
  let newId;
  try {
    newId = await dispatchBackgroundAgent(shell, spawnEnv, sessionCwd, opts);
  } catch (e) {
    if (placeholder) dropPlaceholder(agentPath);
    throw e;
  }
  return { ok: true, agentId: newId };
}

// Caught live (2026-08-20): a real crash, not a hang. If the underlying
// claude process has already died on its own (crashed, or one of the
// documented Claude Code Windows CLI hangs), the pty object can still sit
// in ptySessions until proc.onExit() gets around to cleaning it up -
// node-pty's own internal "exited" state can flip slightly before that JS
// callback actually fires, leaving a real, if narrow, race window. A
// resize or write landing in that window throws synchronously
// ("Cannot resize a pty that has already exited"), uncaught, which crashes
// the entire Electron main process with a blocking error dialog - looking
// exactly like "nothing is responding" when what actually happened is the
// process died and touching its corpse crashed the app.
//
// Catching alone isn't enough, found the same day: it stops the crash but
// leaves a second gap - if onExit is ever slow to fire relative to this
// failed write/resize (observed live: a Reset Session click went out to an
// already-dead process, produced no crash, but also never showed the
// "[session ended]" notice for several minutes), the session just sits
// silent with no crash *and* no signal, which is exactly the confusing
// "is it stuck or not" state this whole night was about. So this calls
// handlePtyExit() proactively the moment a write/resize proves the process
// is dead, instead of passively waiting on onExit alone - whichever signal
// arrives first wins, and calling it twice is safe (see its own comment).
// Sent-message log (v1.23.2): a long message once reached the CLI with its head missing and no
// copy existed anywhere to recover it. Every multi-character write to a session is appended here
// BEFORE it goes to the pty, so a cut message can always be recovered/compared. JSONL, rotated at 5 MB.
const SENT_LOG_PATH = path.join(app.getPath("userData"), "sent-messages.jsonl");
const lastSentAt = new Map(); // agentPath -> ms of the last multi-character pty write (v1.77.4: PHEME delivery proof)
function logSentInput(agentPath, data) {
  try {
    if (typeof data !== "string" || data.length < 2) return; // skip lone "\r" / keystrokes
    lastSentAt.set(agentPath, Date.now());
    try {
      if (fs.statSync(SENT_LOG_PATH).size > 5 * 1024 * 1024) fs.renameSync(SENT_LOG_PATH, SENT_LOG_PATH + ".old");
    } catch (e) {}
    // Redact obvious secret shapes (API keys / bearer tokens / key=value secrets); the rest is kept verbatim on purpose.
    const text = data
      .replace(/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,})/g, "[REDACTED]")
      .replace(/(bearer\s+)[A-Za-z0-9._~+\/=-]{16,}/gi, "$1[REDACTED]")
      .replace(/((?:password|passwd|secret|token|api[_-]?key)\s*[:=]\s*)\S+/gi, "$1[REDACTED]");
    fs.appendFileSync(SENT_LOG_PATH, JSON.stringify({ t: new Date().toISOString(), agent: path.basename(agentPath || ""), len: data.length, text }) + "\n", { mode: 0o600 });
  } catch (e) {}
}

ipcMain.on("terminal-input", (event, { agentPath, data, app: fromApp, auto: fromAuto }) => {
  logSentInput(agentPath, data);
  if (!fromApp && !fromAuto) lastHumanInputAt.set(agentPath, Date.now()); // v1.137.0: the wake-up watcher leaves an agent alone while a person types to it (app-originated input: xterm replies, Keep going, handoffs, does not count)
  const session = ptySessions.get(agentPath);
  if (!session) {
    // No tracked session at all for this agent (as opposed to the "starting"
    // placeholder case below, which IS tracked and queues correctly) - found
    // 2026-09-17 while investigating a report of a typed message just
    // vanishing with no error and no trace anywhere. Previously this branch
    // silently dropped the input entirely; now it at least surfaces the loss
    // visibly instead of eating it silently, so a future occurrence reads as
    // an obvious error to retry rather than an unexplained disappearance.
    // Root trigger for how ptySessions can lack an entry while the user is
    // still looking at this agent's chat isn't confirmed - flagging rather
    // than guessing further.
    // v1.67.2: while the connection-health module is reconnecting, keep the input and replay it on attach.
    if (connHealth.getState(agentPath).state !== "connected") {
      holdLateInput(agentPath, data);
      return;
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send("terminal-data", {
        agentPath,
        data: "\r\n\x1b[31m[Agent Desktop: this message could not be delivered - no active session found. Please resend.]\x1b[0m\r\n\r\n",
      });
    }
    return;
  }
  // A "starting" placeholder has no real proc yet (background-agent dispatch
  // is async now - see start-terminal below). Confirmed directly, live: a
  // message sent right after opening an agent can land in this brief window
  // and, before this queue existed, was silently dropped - session.proc.write
  // threw on undefined, handlePtyExit() correctly no-op'd on the placeholder
  // (see its own comment) so there was no false "[session ended]" notice
  // either, but the typed message just vanished with zero feedback. Queuing
  // it here and flushing in startTerminalSession() once the real proc exists
  // fixes that without reintroducing the false-notice problem.
  if (session.starting) {
    session.pendingInput.push(data);
    return;
  }
  // v1.69.4: liveness check by EVIDENCE before a message is typed (attachDeadEvidence: kicked client, detached client / dashboard,
  // blank attach confirmed by `claude logs`): re-spawn only the attach client, wait for its screen (the placeholder queue replays
  // after the CLI has drawn), then the message is typed ONCE. The message and its end marker / Enter go into the placeholder queue.
  if (fromApp && String(data).indexOf("\x1b[200~") === 0 && String(data).length > 6 && !reattaching.has(agentPath) && !isWorkingNow(agentPath)) {
    const why = attachDeadEvidence(agentPath);
    if (why) {
      logStuckWatchdog(`dead-attach: ${agentPath} - before sending: ${why}; re-attaching the client first. screen: ${deliveryScreen.lastLines(dialogTails.get(agentPath) || "", 25, 1200, String(data).replace(/^\x1b\[200~/, ""))}`.slice(0, 2400));
      const pr = reattachClient(agentPath, "before send: " + why);
      const ph = ptySessions.get(agentPath);
      if (ph && ph.starting) {
        ph.pendingInput.push(data);
        pr.then((ok) => {
          if (ok === true) { setTimeout(() => { try { connHealth.noteWrite(agentPath, data); } catch (e) {} }, 1500); return; } // replayed by the new client: track it for stuck-Enter / ladder
          // not delivered: remove ONLY this message's chunks from the replay queue; the renderer's Not-confirmed notice offers Resend
          const li = lateInputs.get(agentPath);
          if (li) { const i = li.indexOf(data); if (i >= 0) { let n = 1; while (i + n < li.length && (li[i + n] === "\x1b[201~" || li[i + n] === "\r") && n < 3) n++; li.splice(i, n); const at = lateInputsAt.get(agentPath); if (at) at.splice(i, n); } if (!li.length) { lateInputs.delete(agentPath); lateInputsAt.delete(agentPath); } }
        });
        return;
      }
    }
  }
  if (fromApp) connHealth.noteWrite(agentPath, data); // v1.68.1: only the app's own message writes, never Terminal-tab typing/pastes
  if (testMode.TEST_MODE && fs.existsSync(testFaultFile("mute-" + path.basename(agentPath)))) return; // sandbox: simulate a dead pty
  writeToPtyChunked(session.proc, agentPath, data);
});

// 2026-09-20: root-caused a long-running "long messages arrive garbled or
// truncated" report by checking sent-messages.jsonl (logSentInput, above) -
// the FULL, correct text was already being handed to this handler every
// single time, byte for byte, confirmed on repeated failing attempts. So
// the corruption was never in this app's own code up to this point; it was
// happening downstream of one single large synchronous session.proc.write()
// call, somewhere in node-pty's ConPTY layer or in Claude Code's own stdin
// reading on the other end of the pipe - a large one-shot burst (over
// 2KB in the confirmed failures) apparently doesn't survive intact.
// Mitigation at the time: write it in small chunks with a short delay
// between them instead of one synchronous call.
//
// 2026-09-21 correction (part 1): that diagnosis was half-confounded. A
// second, independent mechanism was ALSO in play - a raw pty write with no
// bracketed-paste marker is exactly what a real terminal never sends for an
// actual paste, so the CLI's own heuristics for telling "one paste" apart
// from "fast individual keystrokes" had nothing to go on. submitToAgent()
// in renderer.js now wraps long sends in the standard \x1b[200~ ... \x1b[201~
// bracketed-paste escape codes for exactly that reason. First attempt at
// this fix made this function do one synchronous proc.write() of the whole
// bracket-wrapped string, no chunking at all, on the theory that the ORIGINAL
// ~2KB failure boundary was entirely a symptom of the missing bracket marker
// and would disappear once that was fixed.
//
// 2026-09-21 correction (part 2, same night): it didn't disappear. Live-
// bisected against the Testing agent post-bracket-paste: 1000/2000/2200
// bytes landed clean, 2500/3000/5866 bytes silently vanished - never reached
// the CLI at all (confirmed via `claude agents --json` showing the process
// idle/done, and the Raw Terminal view showing no trace of the message
// arriving). That boundary lines up almost exactly with the ORIGINAL
// pre-bracket-paste measurement two sections up (~1800 safe / ~2420+ fails),
// which means that measurement was never fully explained by the missing
// bracket marker - there is a genuine separate size ceiling on one raw
// synchronous write to this pty (node-pty's ConPTY layer on Windows, or a
// buffer somewhere in Claude Code's own stdin reading), independent of the
// paste-vs-typing ambiguity bracketed paste addresses. The two bugs happened
// to share the same rough byte count, which is what made this look solved
// after v1.32.0 when it wasn't.
//
// 2026-09-21 correction (part 3, same night): tried chunking at a safe size
// with zero artificial delay (1500-byte pieces via setImmediate, replacing
// the theory above) and re-bisected. It did NOT help - a fresh 2500-char
// message, chunked this way, failed identically to an unchunked one. That
// rules out single-write byte size as the mechanism entirely: however this
// app writes the bytes, in whatever pieces, at whatever cadence, the CLI's
// own reading side still can't handle the same total ~2.2-2.5KB of pasted
// input. This is not fixable from this app's write path - it's a limit on
// Claude Code's own side, outside this repo. The one thing that actually
// worked both nights was never attempting it: `LONG_MESSAGE_FILE_THRESHOLD`
// in renderer.js is now set safely under this boundary (1800), so anything
// long enough to be at risk is written to a file and read instead of typed.
// Back to a single plain write - no chunking, since chunking demonstrably
// doesn't address the real cause and only adds complexity.
function writeToPtyChunked(proc, agentPath, data) {
  try {
    proc.write(data);
  } catch (e) {
    handlePtyExit(agentPath);
  }
}

ipcMain.on("terminal-resize", (event, { agentPath, cols, rows }) => {
  const session = ptySessions.get(agentPath);
  if (session) {
    try {
      session.proc.resize(cols, rows);
      session.cols = cols; session.rows = rows; // v1.69.4: the blank-tab resize probe uses the current size
    } catch (e) {
      handlePtyExit(agentPath);
    }
  }
});
