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
// v1.194.7 (Security, 2026-12-11, QA LOW on 1.194.5): strip ONE gutter glyph per row end, not a run, so "echo abc ───" wrapped onto "def"
// no longer equals "echo abc def". The CLI (2.1.323, real capture) draws the command between two DASHED rule rows ("\u254c\u254c\u254c"); such a row becomes
// the RULE mark, so the command's exact start and end can be checked (openPromptFor). A SOLID rule row ("\u2500\u2500\u2500\u2500", the dialog's top border,
// other boxes) is removed whole, as before; it is never a command frame (a Write card's path sits between the top border and a preview).
const RULE = "\u0001";
const RULE_ROW = /(^|[\r\n])[ \t]*[\u254c\u254d\u2504\u2505\u2508\u2509]{3,}[ \t]*(?=[\r\n]|$)/g;
const SOLID_ROW = /(^|[\r\n])[ \t]*[\u2500-\u257f]{3,}[ \t]*(?=[\r\n]|$)/g;
const GUT_LEAD = new RegExp("(^|[\\r\\n])[ \\t]*" + GUT, "g"), GUT_TRAIL = new RegExp(GUT + "[ \\t]*(?=[\\r\\n]|$)", "g");
const screenNorm = (s) => squash(String(s || "").replace(/\u0001/g, "").replace(RULE_ROW, "$1" + RULE).replace(SOLID_ROW, "$1").replace(GUT_LEAD, "$1").replace(GUT_TRAIL, ""));
// the daemon cuts the request text at 300 characters (real approvals.jsonl, 2026-12-11): a card that long may hold only the command's start
const CLIP = 300;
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
  if (!exactFit(l, i, needs, longText)) return false;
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
  let rest = seg.slice(k).replace(/[\s!-\/:-@\[-`{-~\u2500-\u257f\u276f\u00b7\u000f\u0001]/g, "");
  for (const w of CHROME.slice().sort((a, b) => b.length - a.length)) rest = rest.split(w).join("");
  return rest === "";
}
// v1.194.7 (Security, 2026-12-11): the 120-character prefix let a card for "echo hi" answer a dialog for "echo hi; rm -rf /" (reviewer,
// pre-existing). The current CLI draws the command between two rule rows. When the card's text sits inside such a frame and the card is
// not cut (shorter than CLIP), the whole framed text must equal the whole card: one character more or less on screen and the click is
// refused. The frame is found around the match, not only at its start: "echo hi" also sits at the END of a framed "echo hi; echo hi".
// No frame around it (other tools, older CLI), a "frame" that holds dialog text, or a cut card: the old prefix rule stays.
function frameAround(l, i) {
  if (i < 1) return null;
  const a = l.lastIndexOf(RULE, i - 1), b = l.indexOf(RULE, i);
  if (a < 0 || b < 0) return null;
  const block = l.slice(a + 1, b);
  // QA LOW-1 (2026-12-11): a dashed frame that holds dialog words is refused (returned as a frame that matches nothing), never a fall-back
  // to the prefix rule: "echo hi; rm -rf / # esc to cancel" must not pass for an "echo hi" card
  return DLG.some((m) => block.includes(m)) || block.includes("esctointerrupt") ? "\u0000" : block;
}
// v1.194.8 (Security, 2026-12-11, QA PRE-EXISTING): the squashed, lower-cased compare let a card "rm -rf ./build" answer a screen showing
// "rm -rf . /build" (a space that changes the command) and "echo A" answer "echo a". Inside a dashed frame the framed rows are now compared
// with their spaces and letter case kept: runs of spaces collapse to one on both sides, each row is trimmed (indent, padding, right border),
// and only a ROW BREAK may stand for one space or none (the CLI hard-wraps mid-word, so a break cannot tell). Locating the command still uses
// the loose compare; this only adds a stricter yes/no once a frame is found.
const ws1 = (t) => String(t || "").replace(/\s+/g, " ").trim();
function frameRows(longText, l, i) {
  const a = l.lastIndexOf(RULE, i - 1);
  const k = l.slice(0, a).split(RULE).length;           // the frame is the k-th RULE-separated segment
  const u = String(longText || "").replace(/\u0001/g, "").replace(RULE_ROW, "$1" + RULE).replace(SOLID_ROW, "$1").replace(GUT_LEAD, "$1").replace(GUT_TRAIL, "");
  const seg = u.split(RULE)[k];
  if (seg === undefined) return null;
  // QA 1.194.10 re-check (CLI 2.1.341, real 80-col captures): the CLI may draw the break space at the START of the next row (" │  http..."),
  // and trimming hid it. Remember which rows are indented more than the frame's usual gutter space: at such a break the card must have a space.
  const raw = seg.split(/\r?\n|\r/).filter((r) => ws1(r) !== "");
  const lead = raw.map((r) => /^[ \t]*/.exec(r)[0].length);
  const base = Math.min(...lead);
  const rows = raw.map(ws1);
  rows.extra = lead.map((n) => n > base);
  return rows;
}
// v1.194.10 (Security, 2026-12-11, QA LOW-3): a row break with NO space in the card was accepted anywhere, so a card "rm -rf ./build" answered
// a screen "rm -rf ." / "/build" (a real space drawn at the break). Real CLI captures (80 columns, 2.1.323): the dialog WORD-wraps; it breaks
// inside a word only when that word is longer than a whole row (a hard break), and a space at the break is not drawn distinguishably from
// padding. So a break with no space is accepted only when the card's word around it is longer than the widest framed row (or runs to the
// end of a cut card, whose last word may be clipped) AND the row before the break is (nearly) full: a hard break fills its row (the real
// capture shows 75 and 76 of 76 columns, so 2 columns of slack). A short word split by a break means the screen had a space there.
function breakInWord(card, p, maxRow, prefix, prevLen) {
  if (prevLen < maxRow - 2) return false;
  const s = card.lastIndexOf(" ", p - 1) + 1;
  let e = card.indexOf(" ", p);
  if (e < 0) e = card.length;
  if (prefix && e === card.length) return true;
  return e - s > maxRow;
}
function rowsFit(rows, card, prefix, why) {
  const no = (r, p) => { if (why) { why.row = r; why.at = p; } return false; };
  let p = 0;
  const maxRow = Math.max(0, ...rows.map((x) => x.length));
  for (let r = 0; r < rows.length; r++) {
    if (r > 0 && card[p] === " ") p++;                   // a row break may stand for the one space the card has there
    else if (r > 0 && rows.extra && rows.extra[r] && !(prefix && p >= card.length)) return no(r, p);   // the screen drew a space at the start of this row; the card has none (a cut card that ended at the break has nothing left to check: QA LOW-4)
    else if (r > 0 && p > 0 && p < card.length && !breakInWord(card, p, maxRow, prefix, rows[r - 1].length)) return no(r, p);
    if (prefix && p >= card.length) return true;
    const row = rows[r];
    if (card.startsWith(row, p)) { p += row.length; continue; }
    return (prefix && row.startsWith(card.slice(p))) || no(r, p);   // a cut card may end inside a row
  }
  return p === card.length || no(rows.length, p);
}
function exactFit(l, i, needs, longText) {
  // only "approve Tool: argument" cards carry the whole argument; a name-only card ("approve Agent", "approve Entering worktree") is a prefix by design
  if (!/^approve\s+\w+\s*:/i.test(String(needs || "").trim())) return true;
  const block = frameAround(l, i);
  if (block === null) return true;
  const card = norm(wantedText(needs)).toLowerCase();
  // security review 2026-12-11: a card the daemon may have cut (raw >= CLIP) must still be the framed command's start IN FULL, not only
  // its first 120 characters; a whole card must equal the frame.
  const cut = String(needs || "").length >= CLIP;
  if (!(cut ? block.startsWith(card) : block === card)) return false;
  const rows = frameRows(longText, l, i);
  return rows !== null && rowsFit(rows, ws1(wantedText(needs)), cut);
}
// v1.197.1: WHY a framed card did not fit, numbers and yes/no only (never prompt text): is it the text compare (blockEq, first
// differing position) or the row-break rule (failing row, card position, row widths)? Added after two unexplained exactFit=false refusals.
function fitWhy(l, i, needs, longText) {
  const block = i >= 0 ? frameAround(l, i) : null;
  if (block === null) return "";
  const card = norm(wantedText(needs)).toLowerCase(), cut = String(needs || "").length >= CLIP;
  let d = 0;
  while (d < card.length && d < block.length && card[d] === block[d]) d++;
  const eq = cut ? block.startsWith(card) : block === card;
  let out = " cardLen=" + card.length + " blockLen=" + block.length + " blockEq=" + eq + " diffAt=" + (eq ? -1 : d);
  const rows = frameRows(longText, l, i);
  if (rows === null) return out + " rows=none";
  const why = { row: -1, at: -1 };
  rowsFit(rows, ws1(wantedText(needs)), cut, why);
  return out + " failRow=" + why.row + " failAt=" + why.at + " rowWidths=" + rows.slice(0, 12).map((x) => x.length).join(",") + " indented=" + rows.extra.slice(0, 12).map(Number).join("");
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
  return "nameAt=" + i + " lastInterruptAt=" + w + " nameAfterInterrupt=" + (i > w) + " footersAfterName=" + c("esctocancel") + " dialogsAfterName=" + (c("doyouwanttoproceed") + c("entertoconfirm")) + " onlyRepaints=" + (i >= 0 && onlyRepaints(seg)) + " framed=" + (i >= 0 && frameAround(l, i) !== null) + " exactFit=" + (i >= 0 && exactFit(l, i, needs, longText)) + fitWhy(l, i, needs, longText);
}

module.exports = { shape, wantedText, appendLong, longPromptOpen, commandOnScreen, openPromptFor, likelyOpen, diagnose, LONG_KEEP, squash };
