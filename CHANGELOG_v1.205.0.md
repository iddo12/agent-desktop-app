# v1.205.0 - Risk tags on approvals

Every waiting permission prompt gets a tag: read, write or destructive. Shown in the Approvals pop-up and window, the Windows
toast title, the note to the lead agent, and the phone push ("<agent> needs you (destructive)").

- src/riskTag.js: a hint only; nothing approves, denies, orders or hides a request because of it.
- "read" only for a short allow list (read tools, plain look-only shell commands with no chaining, redirect or cut-off end).
  Unknown is "write"; a destructive pattern anywhere wins.
- Phone push privacy: only one of the three fixed words is added, never request text.
- Test: tests/riskTag.test.js. Screenshots at 1400 and 390 px checked.
