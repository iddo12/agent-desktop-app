# v1.204.3 - QA fixes for the start-up Claude Code update
- Interrupted install no longer leaves a broken CLI marked ready: marker is removed before npm, restored only if the old CLI still runs, `privateCliReady()` also requires `claude.cmd`; an `agent-desktop-cli.installing` flag makes the next start repair (reinstall).
- `start-terminal` and `dispatchBackgroundAgent` wait for the start-up update promise.
- 29 tests pass (3 new).
