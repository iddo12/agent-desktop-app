# v1.204.1 - Web links inside code are clickable

Iddo 2026-12-21: agents write links such as `http://127.0.0.1:8796` in backticks and they were plain text (only file paths in code were links).

- `PathLinks.findUrls()` (src/pathLinks.js) finds http(s) links; `appendTextWithPathLinks` (src/renderer/path-links.js) turns them into real `<a>` links in inline code AND fenced code blocks, and the text between them still gets path links. Same open-in-browser behaviour as the existing bare-URL links; no new IPC.
- Test: tests/clickablePaths.test.js (new URL section). Needs a full restart. Rollback: git revert.
