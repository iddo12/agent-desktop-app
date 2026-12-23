# v1.210.2 - Fewer freezes on a slow disk

Branch `se/adfreeze3` (Software Engineering), from main v1.210.0. 1.210.1 is Security's (uncommitted on main at branch time).

**Cause (stall watch, 23 Dec):** single sync stat / readdir / readFileSync calls on `~/.claude` and synced-drive files blocked the main thread for up to 172 s (slow disk).

**Changes:**
- `archive.warmStats()`: reads an agent's transcript listing and stats with async fs, so the sync readers that follow find them cached. Used by the wake watcher, name re-pin, halted/keep-going timer, context usage, session activity, live transcript and overview.
- `wakeWatcherMain`: folder scans and marker reads are async, one agent per event-loop turn.
- `syncGuard` `volatileRoots`: CLI session / pid / owner / credential files are read fresh in a pool thread with a time limit; the last good copy is returned only when the disk does not answer.

**Still open:** other sync sweeps in main.js (not covered by this change).

**At merge:** add `## v1.210.2 - Fewer freezes on a slow disk` to CLAUDE.md (untracked, so not in this branch).

Needs a full restart. Rollback: git revert.

## Review fixes (one read-only reviewer)
- An overlapping chat rebuild can no longer put an older transcript back.
- syncGuard: AD's own writes and oversize files forget the last good copy; `thyra-refresh.json` is no longer a volatile path (stale ledger risk).
- Wake watcher re-reads each agent's facts right before deciding, so typing that starts mid-pass is respected.
- warmStats: cache invalidation wins over a pending warm; waits at most 5 s; one pending warm per folder.

QA follow-up: a state file the disk does not deliver in time now means "unknown" to the one-copy check (starts and deliveries are held and retried), and the chat readers of a warmed agent no longer stat on the main thread.
