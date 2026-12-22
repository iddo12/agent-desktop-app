# v1.204.2 - Claude Code updates itself on every Agent Desktop start

Iddo 2026-12-21: v1.204.0 only updated the private Claude Code CLI when the update banner was clicked, so a plain restart left it stale (private CLI 2.1.280, latest 2.1.354).

- On every start, in the background and BEFORE the first agent sweep, `startupCliUpdate()` (src/main.js) checks the private CLI (userData\cli, agent-desktop-cli.json) against the npm registry and, if older, runs the existing `installPrivateCli()`. Logic: `updateCliAtStart()` in src/oneRestartUpdate.js (reuses `decideCliUpdate`).
- Skipped (and retried on the next start, at most one attempt per start): test mode (never runs npm), no private CLI, offline / check failed, already latest, or any background agent of ours still alive (the install stops agents, so running work is never killed). A failed install leaves the old CLI in use (marker is written only after verification) and logs one line starting "startup CLI update:" in the watchdog log.
- The agent sweep (and its interval) waits while the start-up install runs.
- Test: tests/oneRestartUpdate.test.js (new "start:" cases + wiring guard). Needs a full restart. Rollback: git revert.
