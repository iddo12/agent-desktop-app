# Phone alerts - design note (Agent Desktop v1.164.0)

Task: phone-push-notifications-for-merav-and-iddo-agen. Branch `feat/phone-push` (worktree `E:\Claude work\Security\phone_push\wt`). NOT merged, NOT enabled for real users.

## What it does
A short push to the owner's phone when an agent **needs you** (a new open question, or a permission prompt unanswered for 30 s) or has **finished** (a turn that worked 90 s or more). One checkbox in the sidebar, "Phone alerts", per user, **default OFF**. Turning it on opens the setup dialog (the in-product instructions).

## Route chosen: ntfy (https://ntfy.sh, or the user's own ntfy server)
| Option | Verdict |
|---|---|
| **ntfy** | CHOSEN. Free, open source, no account, free iOS + Android apps, plain HTTPS JSON POST, self-hostable (same code, just a different server URL). |
| Pushover / Pushbullet | paid or account + API token to store; a token is a credential. |
| Telegram / WhatsApp bot | needs a bot token (credential) and a personal account link. |
| Email-to-SMS / SMS gateways | cost, carrier limits, phone numbers in config. |
| Web Push / FCM from AD | needs a hosted service worker and keys; far more to build. |
| Existing in the workspace | no phone push exists (searched `ntfy`/push in AD source; the older "phone" items are Intake captures, not alerts). |

## Privacy reasoning
1. **Text**: the only text that leaves the PC is `"<agent name> needs you"`, `"<agent name> finished"` or a fixed test line, with title "Agent Desktop". `message()` in `src/phonePush.js` builds it from nothing else; question text, commands, paths and answers never reach the sender (the detectors pass only an agent name). Names are stripped of control and bidi characters and capped at 40 characters. Tested (a hostile name, secrets in asks and commands do not appear).
2. **No credential**: ntfy needs none. The one secret is the **topic**: 128 random bits (`adp-` + 22 base64url chars), generated locally, shown only in the setup dialog. It is stored **wrapped by Electron safeStorage (Windows DPAPI)**, never as plain text, never logged (log lines hold the agent name and ok/FAILED only). If the secure store is unavailable the feature refuses to turn on.
3. **Residual risk, stated plainly**: on the public ntfy.sh anyone who learns the topic can read the alerts (agent names + the two phrases) and could publish fake alerts. Mitigations: unguessable topic; a "New topic" button rotates it; a self-hosted server with access control is a one-field change (https only, plain http only on loopback). ntfy.sh also sees the traffic metadata (IP of the PC and the phone). No business content is exposed even in the worst case, which is why the text is so short.
4. **Rate limits**: per agent+kind cooldown (needs 5 min, finished 10 min) and 20 pushes an hour overall, so a runaway loop cannot flood a phone or ntfy.
5. **Per user**: preferences live in the user's own userData (`phone-push.json`); Merav's and Iddo's installs each have their own switch and their own topic. Default off.
6. **Who can change it**: IPC accepts only the main window; there is no way for an agent or a file to turn it on or read the topic.

## Events
- **Ask**: new file in `shared_state\open_questions` (polled every 5 s). The first scan after the switch goes on only records, so old asks are never replayed.
- **Approval**: `approvalPending` entry unanswered 30 s (the owner is not at the PC; the existing 60 s toast and THYRA are unchanged).
- **Finished**: the daemon job scan (every 3 s) sees working -> not working after >= 90 s of work, and the agent is not blocked on a prompt.

## Not done on purpose (follow-ups)
- "Only when I am away from the PC" (idle detection) - would cut noise; needs an idle signal that is reliable on both PCs.
- Tap-to-open from the phone back into Agent Desktop (needs a reachable address; Tailscale / IRIS).
- Per-agent mute list.

## Rollback
Do not merge, or `git revert` the merge. Unticking the checkbox stops everything; deleting `<userData>\phone-push.json` removes the topic.
