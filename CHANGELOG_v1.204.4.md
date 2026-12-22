# v1.204.4 - QA round 2
- anyLiveAgents returns false when no Claude Code resolves, so a broken private CLI with no other install is repaired at the next start instead of "skipped: agents are running".
- oneCopy test harness gets the new startupCliPromise param (22/22). 30 update tests pass.
