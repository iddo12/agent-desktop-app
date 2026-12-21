# v1.203.0 - Slash commands in the chat box: pick-list, terminal note, /clear confirm

Branch `feat/chat-slash-commands-20261221`. Iddo: "why not allow / commands in AD?"

- Typing `/` in the chat box opens a pick-list of 11 commands (/mcp /config /permissions /model /resume /help /context /cost /status /compact /clear), filtered as you type (English or Hebrew by system language). Up/Down move, Tab/Enter pick, Esc closes.
- Menu commands (/mcp /config /permissions /model /resume /help, bare form): sent to the agent exactly as before, then a note "This opens a menu in the terminal tab." with an Open terminal button (switches to the raw terminal view). No automatic switch: the command can still be queued behind a busy agent.
- /clear (also /reset, /new): never sent without a dialog "This kills running helper agents and loses their reports. Continue?"; Cancel has the focus, Esc/click outside cancels, the text stays in the box.
- /context /cost /status /compact (and a menu command with arguments, e.g. `/model opus`): sent as before.
- Normal messages, attachments, multi-line text and paths such as `/etc/hosts` are untouched. No permission/security behaviour changed.
- Files: `src/slashCommands.js` (pure logic + en/he words), `src/renderer/slash-ui.js`, `src/renderer/styles-slash.css`, hooks in `renderer.js` (sendChatInput, selectAgent, setRawTerminalMode, init). Test: `tests/slashCommands.test.js`. Rollback: git revert.
- CLAUDE.md is gitignored in this repo: add the heading `## v1.203.0 - Slash commands in the chat box (pick-list, terminal note, /clear confirm)` to the live CLAUDE.md (check-changelog reads it).
