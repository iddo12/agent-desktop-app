# v1.206.0 - "Send to LensVid" for problem reports (step 2 of "crash reports and friendly fixes")

Built as 1.169.0; renumbered 1.178.0 after rebase onto main 1.174.0 (1.175-1.177 are in merge/1.177-train). Branch `se/send-report` (Software Engineering). Security review APPROVED 2026-11-30 (review_ad_send_report_b611c73_2026-11-30.md), no musts. The receiving end is `LensVid Tools\ReportIntake` (Cloudflare Worker, not deployed yet).

**What it does:** after "Report a problem" writes its zip, a "Send to LensVid..." button appears next to Close, but only when Setup's new `reportIntakeUrl` is set. It opens a consent screen that shows every file with its size, the screenshot itself (a picture can't be cleaned), where the report goes and the total size, plus the 90-day / no-IP note. There are two buttons: "Send this report" and "Don't send". On success it shows the report id. On failure it shows a plain error, and the person can still send the zip themselves.

**Off by default:** `reportIntakeUrl` is empty (it derives to null), so a fresh install shows no button and sends nothing.

**Security shape**
- `src/reportSend.js` (new) has no network module and no fetch of its own; `main.js` hands it `httpPost`.
  - The address must be https with exactly `/v1/report`, with no user, password, query or hash.
  - The request goes with `redirect:"error"` and `credentials:"omit"`, a 30 s timeout, and exactly 3 headers (content-type, x-install-id, x-app-version).
  - Only a well-formed `day/uuid` id counts as sent.
- The renderer never gets the address, the bytes or a network call. It holds a numeric token and calls `send(token)`, and preload adds `confirm:true`.
- Main window and main frame only. The token is forgotten when the dialog reopens. One click = one POST: the state is set to sent before the request, so there is no retry, no queue and no double-send. A failed send is not retried; the person makes a new report.
- The upload is the same files that were written, re-zipped flat (the Worker wants `report.md`, not `<folder>/report.md`). Every name is checked against `ALLOWED_NAMES`, which is the same list as the Worker's `ALLOWED`. The 3 MB cap matches the Worker.
- Install id: a random uuid v4 in `<userData>/report-install-id`, which says nothing about the PC. The Worker stores only a salted hash of it.

**Files:**
- New: `src/reportSend.js` and `tests/reportSend.test.js` (9 tests, in `npm test`).
- Changed:
  - `src/bugReportMain.js`: the `bug-report-send-info` / `bug-report-send` handlers, `canSend`, and `sendToken`.
  - `src/main.js`: `intakeUrl` and `httpPost` deps.
  - `src/appConfig.js`: the `reportIntakeUrl` key.
  - `src/preload.js`.
  - `src/renderer/bug-report.js`, `bug-report-strings.js` (en+he) and `styles-bug-report.css`.
  - `tests/bugReport.test.js`: the no-network test now also allows `./reportSend` and checks `reportSend.js` itself.
  - `SETUP.md` (regenerated) and `package.json` (test list only; the version is left to the merger).

**Verified:**
- `tests/reportSend.test.js` 9/9, including one real round trip through the ReportIntake Worker's own handler (set `REPORT_INTAKE_DIR`). The stored files equal the written files plus meta.json.
- `tests/bugReport.test.js` 53/53.
- Full `npm test`: everything passes except `tests/skillsTab.test.js` 19/20 ("renderer ... no timers"). That one also fails on main f878a1f with these changes stashed, so it was already failing before this branch.
- Sandbox smoke: real Electron in TEST MODE driven over CDP, intake set to an unreachable https address. In en and he: create, then the offer button, then the consent screen (1400 and 390 screenshots looked at), then Send, which shows the "Could not reach LensVid" error and Close. The live Worker's allow-list accepts every file name the app wrote.

**For the AD CLAUDE.md (merger):** "v1.169.0 Send to LensVid: `src/reportSend.js` + 2 IPC in bugReportMain; off unless `reportIntakeUrl`; tests `tests/reportSend.test.js` (`REPORT_INTAKE_DIR` for the Worker round trip). Keep `ALLOWED_NAMES` == ReportIntake `ALLOWED`."
