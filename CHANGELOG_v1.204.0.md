# v1.204.0 - One click updates Agent Desktop and Claude Code, with ONE restart

Branch `feat/one-restart-update`. Iddo: updating the app and Claude Code meant two clicks and two restarts.

- The "New version vX ready - click to update" flow (`app-update-apply`) now also installs a newer Claude Code into Agent Desktop's private CLI dir after the app update is applied and BEFORE the single relaunch. Uses the existing getInstalledClaudeCodeVersion / getLatestClaudeCodeVersion / isVersionNewer (same logic as check-claude-code-update). No extra dialog: the banner click is the choice, and the overlay still waits for idle agents first.
- Steps 1-4 of `update-claude-cli` (stop this app's own agents + ptys, npm install into the private prefix, verify `--version`, write the marker) moved into `installPrivateCli({progress})`; the manual "Update Claude Code" button behaves as before (dialog, then the helper, then relaunch).
- If the CLI step fails the app update is NOT blocked: the app still restarts, the failure is logged (logStuckWatchdog) and returned as `cliError`; the overlay says Claude Code was not updated and to use the manual button.
- Test mode never runs npm or relaunches. Non-Windows, unknown installed/latest version, or already up to date: no CLI step.
- Overlay shows "Updating Agent Desktop and Claude Code..." plus the CLI stage (cli-update-progress); expect 2-3 extra minutes when a CLI update exists.
- Files: `src/oneRestartUpdate.js` (pure decision + orchestration, deps injected), `src/main.js`, `src/renderer/app-update-overlay.js`. Test: `tests/oneRestartUpdate.test.js` (16 checks).
- Risk: the CLI step stops all this app's background agents (same as the manual button), so an agent mid-task is cut off; the overlay's wait-for-idle covers the normal path, "Restart now" does not wait.
- Rollback: git revert of the commit (or `git revert` on main after merge).
- CLAUDE.md is gitignored: add the heading `## v1.204.0 - One click updates Agent Desktop and Claude Code, one restart` to the live CLAUDE.md (check-changelog reads it).
