# v1.210.0 - Prompt Maker v2: separate window, voice, run log

Branch `feat/prompt-maker-window` (Security). Replaces the v1.208.0 sidebar panel. The sidebar tile now opens a small separate always-on window (like THYRA) that can be parked on any monitor.

**Window:** 420x560, remembers its bounds and monitor (clamped if a monitor disappears), always-on-top toggle, own sandboxed session partition (`persist:prompt-maker`); the microphone is allowed for that window only.

**Voice:** Record -> webm -> temp file -> `shared_tools\transcribe\transcribe.py` (Parakeet; `--lang he` for Hebrew) -> text appended to the Tasks box, "for N hours" fills the hours. Audio and text temp files are deleted. Typing still works.

**Run log:** Copy saves one line per prompt (task text, generated prompt, target agent, time, source voice/typed) to `<scratch_root>\prompt_maker\runs.jsonl` (a local drive from the workspace config, never Dropbox or the NAS: it holds task text and stays out of free cloud AI) (append-only JSONL). The prompt tells the agent to call `shared_tools\prompt_maker\report_outcome.py --id ... --status ... --done N --total M --minutes X --turns T --stuck ... --note ...` as its last action (and once with `--partial` at half time). The window shows recent runs: running / done / stuck / blocked / no report (nothing reported after hours + 1 h).

**Shape:** logic in standalone modules (`promptMaker.js`, `promptMakerStore.js`, `promptMakerWindow.js`) so it can move into the AD 2.0 plugin. Removed `renderer/prompt.js` and `styles-prompt.css` (the panel).

**Tests:** new `tests/promptMakerStore.test.js` (15, includes the real report script); `promptMaker.test.js` 11; no-hard-coded test covers the new files.

Needs a full restart. Rollback: git revert.

**Review follow-ups:** report_outcome.py takes its path from workspace_config.py (PM_RUNS_LOG overrides), appends under an OS file lock (8 simultaneous reports tested), and the prompt asks the agent to keep --stuck/--note to plain words in single quotes (no quotes, $, backticks, copied text).

## QA fixes (6a26e3a FAIL, 2026-12-22)
- H1: the REPORT BACK command now holds the full quoted path of report_outcome.py (agents run from their own folder).
- M2: spoken numbers one..twenty-four ("for three hours") now fill Hours (PromptMaker.pickHours, tested).
- M1: when the Hebrew engine (faster-whisper) is missing the window now says so instead of "no text came back". The engine itself is a shared-tool matter (LOGOS bd18468 finds a Python that has it), not fixed here.
