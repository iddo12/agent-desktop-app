# v1.165.0 - Known problems (step 1 of "crash reports and friendly fixes")

Branch `se/known-problems` (Software Engineering, for Security review). Scope: `Software Engineering Agent\docs\agent_desktop_crash_reports_and_friendly_fixes_scope_2026-11-26.pdf`.

**What it does:** when the app already sees a failure it knows, the sidebar shows one plain card (English or Hebrew, by the Setup language) with a Fix button and Dismiss.
- `cfa-blocked`: Windows Controlled Folder Access refused a write (reported by bugReportMain's Desktop-fallback branch). Fix opens `windowsdefender://threat`; the card gives the clicks.
- `node-missing`: npm not found (onDepStatus) or no Node at startup (8 s after load). Fix opens `https://nodejs.org/en/download`.
- Not included on purpose: Claude Code missing (renderer `checkClaudeCliHealth` already covers it), Windows-reserved port (the app has no fixed-port listener), not signed in (no clean hook).

**Security shape**
- `src/knownProblems.js` is pure. The fix address comes only from the frozen `FIX_TARGETS`, checked against `^(https://nodejs\.org/|windowsdefender://[a-z]+$)`.
- `src/knownProblemsMain.js`: 3 IPC channels, main window + main frame only. The renderer sends a catalog id, never an address. Errors become `{ok:false}`.
- Renderer `known-problems.js`: textContent only.
- Test mode: Fix writes `<userData>/known-problems-stub.jsonl` and opens nothing. `AGENT_DESKTOP_KP_SIMULATE=cfa,node` is read only in test mode.
- Nothing leaves the machine.
- The same problem is announced at most once per 10 minutes. Dismiss lasts until it happens again after that.

**Files:** new `src/knownProblems.js`, `src/knownProblemsMain.js`, `src/renderer/known-problems.js`, `src/renderer/known-problems-strings.js`, `src/renderer/styles-known-problems.css` and `tests/knownProblems.test.js` (16 tests, in `npm test`). Changed: `src/main.js` (wiring), `src/bugReportMain.js` (reportProblem hook), `src/preload.js` (`api.knownProblems`), `src/renderer/index.html`, `package.json` (test list only; version left to the merger).

**Verified:** `npm test` passes in full (exit 0). The sandbox smoke (`E:\Claude work\Software Engineering\ad_known_problems\smoke.js`, real Electron in TEST MODE, Playwright clicks) passes 8/8: two cards, Fix writes the stub line, Dismiss, a forged id refused, Hebrew RTL after reload, no page errors. Screenshots at 1400 and 390 were looked at.

**For the AD CLAUDE.md (merger):** "v1.165.0 Known problems: catalog `src/knownProblems.js` (add a row + words in `known-problems-strings.js` en+he + a FIX_TARGETS entry matching SAFE_TARGET); main hook `reportKnownProblem(signal)`; test with `AGENT_DESKTOP_KP_SIMULATE`."

**Node check and limited PATH (Security condition 1, checked 2026-11-26):** the startup check uses `launchEnv.node()`. That tries the appConfig `nodeExe` setting, then `where node.exe`, then the registry (Node.js install folder), then `%ProgramFiles%` / `%ProgramW6432%` / `%LOCALAPPDATA%\Programs\nodejs`. Tested on the owner's PC:
- PATH cut to `C:\Windows\system32;C:\Windows` (a scheduled-task-like start): node found at `C:\Program Files\nodejs\node.exe`, npm next to it.
- PATH cut and ProgramFiles/ProgramW6432/LOCALAPPDATA pointed at a missing folder: still found through the registry.

So no false card here. On a clean machine with the installer and no Node.js, the card is correct: the app needs Node for its npm dependency installs (Electron's built-in Node is not a `node.exe` that npm can use). A person who has Node in an unusual folder can set `nodeExe` in Setup, and the card then stops.
