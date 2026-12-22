# v1.208.0 - Prompt Maker panel

Branch `feat/prompt-maker` (Security). Sidebar entry "Prompt Maker": type the tasks (one per line) and how many hours Iddo is away; **Copy prompt** puts a paste-ready autonomous-run prompt on the clipboard for any agent.

**The prompt says:** never ask Iddo anything; keep working through the list; a blocked item is parked (note PARKED + reason) and the next task that needs no Iddo is taken; stop early only when every remaining item truly needs him (end `BLOCKED: <one-line reason>`); work until about the computed end time; no live production changes, credentials or spend; status every 2 minutes; handoff hourly and at the end; end with one `DONE:` or `BLOCKED:` line plus a done/parked/needs-you table. Based on the night prompt of 2026-12-22.

**Shape:** same lazy pattern as My Music. Only the nav button runs at startup; the view and CSS load on the first click. No IPC, no timers, no network; the typed text stays in the page and in localStorage on this PC. The prompt logic is a pure module (`src/promptMaker.js`, no DOM/fs) so it can move into the AD 2.0 plugin unchanged.

**Files:** new `src/promptMaker.js`, `src/renderer/prompt-nav.js`, `prompt.js`, `styles-prompt-nav.css`, `styles-prompt.css`, `tests/promptMaker.test.js` (10 tests, in `npm test`). Edited: `index.html`, `viewmanager.js`, `renderer.js` (overlay class), `leftpane.js` and `styles-leftpane.css` (icon + tile), `jobcosts-nav.js` (anchor), `package.json`.

Needs a full restart. Rollback: git revert.
