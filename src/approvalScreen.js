// v1.152.3: the Approve banner's "is the prompt on the agent's screen?" test, made robust for LONG prompts.
// Merav's PC, 2026-10-31: chained Bash lines and heredoc writes made the banner say "The prompt is not on this screen yet"
// and Approve did nothing for 17 min to 17.8 h. Cause: main's rolling screen text (dialogTails) keeps only 1500 characters
// and promptLikelyOpen() looks at the last 600/900 of it. A long command is repainted by the CLI together with the dialog,
// so the command start (what approval-answer matches to be sure it answers THIS prompt) scrolls out of the 1500, and any
// repaint chatter after the footer pushes "Esc to cancel" out of the last 600. The CLI still waits; the app thinks not.
// Pure functions on a longer rolling text (dialogLongTails, 8000 chars). Nothing here sends keys or reads prompt text out.
"use strict";
const squash = (s) => String(s || "").replace(/\s+/g, "");
// v1.194.1 (Security, 2026-12-09, rc-6b037a17): the Claude Code permission dialog draws the command inside a frame and starts EVERY
// wrapped row with a "│ " gutter (real capture, tests/fixtures/bash_long_dialog_raw.txt). The daemon's "needs" text has no gutter, so any
// command longer than one screen row (about 108 characters) never matched its own dialog unless an un-framed copy (the tool echo, the typed
// message) happened to sit in the rolling text: "the prompt on the agent's screen is not the one shown here". Fix at the root: compare with
// frame glyphs (box drawing U+2500-257F, block U+2580-259F, the tool-result elbow U+23BF) removed from BOTH sides. ASCII "|" is kept: it can
// be part of a command. Only used to find the command; the dialog markers and everything after them are still read exactly as before.
// Review (2026-12-09): remove the glyphs ONLY as a row-leading or row-trailing gutter of the SCREEN text, never inside a row and never from
// the card's text, so a command that itself contains such a glyph cannot be confused with one that does not.
const GUT = "[\\u2500-\\u259f\\u23bf]";
const GUT_LEAD = new RegExp("(^|[\\r\\n])[ \\t]*" + GUT + "+", "g"), GUT_TRAIL = new RegExp(GUT + "+[ \\t]*(?=[\\r\\n]|$)", "g");
const screenNorm = (s) => squash(String(s || "").replace(GUT_LEAD, "$1").replace(GUT_TRAIL, ""));
const norm = squash;   // the card's text (needs): whitespace only
const DLG = ["esctocancel", "doyouwanttoproceed", "entertoconfirm"];
const LONG_KEEP = 8000;

// the rolling long text: append, strip nothing here (caller strips terminal codes), keep the last LONG_KEEP chars
function appendLong(prev, chunk) { return (String(prev || "") + String(chunk || "")).slice(-LONG_KEEP); }

// the newest dialog marker is newer than the newest "esc to interrupt" (working) marker, and not stale-far-back
function longPromptOpen(longText) {
  const s = squash(longText).toLowerCase();
  let iDlg = -1;
  for (const m of DLG) iDlg = Math.max(iDlg, s.lastIndexOf(m));
  if (iDlg < 0) return false;
  return iDlg > s.lastIndexOf("esctointerrupt");
}

// v1.158.1: the text to look for on the screen. "approve Bash: ls -la" -> "ls -la"; a name-only request such as "approve Agent"
// (a sub-agent launch has no argument text) -> "Agent". The old regex (approve\s*\w*\s*:?) ate the tool name when there was no colon,
// left "", and refused every such card as "not the same prompt" (Review Writer, 2026-11-14: Approve never worked for Agent launches).
function wantedText(needs) {
  const t = String(needs || "").trim();
  const m = /^approve\s+\w+\s*:\s*([\s\S]*)$/i.exec(t);
  if (m) return m[1];
  return t.replace(/^approve\s+/i, "");
}

// the start of the pending command (first 30 non-space chars, as approval-answer already compares) is anywhere in the long text
function commandOnScreen(longText, needs) {
  const want = norm(wantedText(needs)).slice(0, 30);
  return want.length >= 3 && screenNorm(longText).includes(want);
}

// channel names and booleans only, never prompt text
function diagnose(o) {
  return `short=${o.shortLen} long=${o.longLen} dialogOpen=${!!o.dialogOpen} promptWaiting=${!!o.promptWaiting} longOpen=${!!o.longOpen} cmdInShort=${!!o.cmdShort} cmdInLong=${!!o.cmdLong} needsLen=${o.needsLen}`;
}

// v1.152.3 review: bind the click to the OPEN dialog. The command (first 120 non-space chars, the daemon may clip the rest) must
// sit AFTER the last "esc to interrupt" (an earlier, answered prompt does not count) and at most one dialog footer may follow it
// (a second prompt with the same start, drawn later, fails because its own text is the last occurrence and the old one is before
// a working marker; two dialogs after the command mean we cannot tell which one the click would answer).
function openPromptFor(longText, needs) {
  const want = norm(wantedText(needs)).slice(0, 120);
  if (want.length < 3) return false;
  const s = screenNorm(longText), l = s.toLowerCase();
  const i = l.lastIndexOf(want.toLowerCase());
  if (i < 0 || i <= l.lastIndexOf("esctointerrupt")) return false;
  const seg = l.slice(i + want.length);
  const count = (m) => seg.split(m).length - 1;
  if (!longPromptOpen(longText) || count("esctocancel") < 1) return false;
  if (count("doyouwanttoproceed") + count("entertoconfirm") <= 1 && count("esctocancel") === 1) return true;
  return onlyRepaints(seg);
}
// v1.191.9 (Security, 2026-12-07): the CLI repaints the same open dialog (resize, a queued message arriving, tab switch). A repaint can
// re-draw the footer and option rows WITHOUT the line that carries the tool name, so the old "exactly one footer after the name" rule
// refused a prompt that really was the shown one ("the prompt on the agent's screen is not the one shown here", SE "Entering worktree",
// 7 Dec 2026). Still never guess: after the first footer only dialog chrome may follow; any other text could be a second, different prompt.
const CHROME = ["tabtoamend", "ctrlxrtoreportunwantedprompt", "doyouwanttoproceed", "esctocancel", "entertoconfirm", "yesanddontaskagain", "1yes", "2yes", "2no", "3no", "yes", "no"];
function onlyRepaints(seg) {
  const k = seg.indexOf("esctocancel");
  if (k < 0) return false;
  // only ASCII punctuation/space and box-drawing glyphs are ignored: digits and non-ASCII letters (e.g. a Hebrew command) count as content
  const before = seg.slice(0, k);
  if (before.split("doyouwanttoproceed").length - 1 + before.split("entertoconfirm").length - 1 > 1) return false;   // two dialog bodies before the first footer
  let rest = seg.slice(k).replace(/[\s!-\/:-@\[-`{-~\u2500-\u257f\u276f\u00b7\u000f]/g, "");
  for (const w of CHROME.slice().sort((a, b) => b.length - a.length)) rest = rest.split(w).join("");
  return rest === "";
}
// the whole promptLikelyOpen decision, pure so it is testable: o = { dialogOpen, shortWaiting, pending, long }
function likelyOpen(o) {
  if (o.dialogOpen || o.shortWaiting) return true;
  return !!o.pending && longPromptOpen(o.long);
}

// v1.191.9: structure only (numbers, never prompt text) so the next refusal says WHICH rule failed
function shape(longText, needs) {
  const want = norm(wantedText(needs)).slice(0, 120).toLowerCase(), l = screenNorm(longText).toLowerCase();
  const i = want.length >= 3 ? l.lastIndexOf(want) : -1, w = l.lastIndexOf("esctointerrupt");
  const seg = i < 0 ? "" : l.slice(i + want.length), c = (m) => seg.split(m).length - 1;
  return "nameAt=" + i + " lastInterruptAt=" + w + " nameAfterInterrupt=" + (i > w) + " footersAfterName=" + c("esctocancel") + " dialogsAfterName=" + (c("doyouwanttoproceed") + c("entertoconfirm")) + " onlyRepaints=" + (i >= 0 && onlyRepaints(seg));
}

module.exports = { shape, wantedText, appendLong, longPromptOpen, commandOnScreen, openPromptFor, likelyOpen, diagnose, LONG_KEEP, squash };
