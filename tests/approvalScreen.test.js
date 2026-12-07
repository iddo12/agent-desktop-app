// Run: node tests/approvalScreen.test.js
// v1.152.3: long chained / heredoc permission prompts (Merav's PC 2026-10-31): the 1500-char screen text lost the command start
// and the 600-char window lost "Esc to cancel"; the 8000-char text must still see the prompt.
const assert = require("assert");
const A = require("../src/approvalScreen");
const DS = require("../src/deliveryScreen");

const heredoc = "cat > report.md <<'EOF'\n" + Array.from({ length: 60 }, (_, i) => `line ${i} of the long document body text here`).join("\n") + "\nEOF";
const dialog = " Bash command\n   " + heredoc + "\n Do you want to proceed?\n ❯ 1. Yes\n   2. Yes, and don't ask again\n   3. No\n Esc to cancel · Tab to amend\n";
const chatter = "x".repeat(0) + " ctx 41% · opus ".repeat(60); // repaint chatter after the footer (no marker)
const stream = dialog + chatter;
const short = stream.slice(-1500), long = A.appendLong("", stream);
const needs = "approve Bash: cat > report.md <<'EOF' line 0 of the long document";

// old behaviour reproduced: short text neither shows the prompt nor the command start
assert.strictEqual(DS.promptWaiting(short), false, "600-char window lost the footer");
assert.strictEqual(A.commandOnScreen(short, needs), false, "command start scrolled out of 1500");
// new: long text sees both
assert.strictEqual(A.longPromptOpen(long), true);
assert.strictEqual(A.commandOnScreen(long, needs), true);
// unrelated command is not accepted
assert.strictEqual(A.commandOnScreen(long, "approve Bash: rm -rf something_else_entirely"), false);
// after approval the CLI shows the working indicator: no longer open
assert.strictEqual(A.longPromptOpen(A.appendLong(long, "\n* Working... (esc to interrupt)")), false);
// no dialog at all
assert.strictEqual(A.longPromptOpen("just some output"), false);
assert.strictEqual(A.longPromptOpen(""), false);
// buffer is capped
assert.strictEqual(A.appendLong("a".repeat(9000), "b").length, A.LONG_KEEP);
// diagnose carries no text
const d = A.diagnose({ shortLen: 1, longLen: 2, dialogOpen: false, promptWaiting: false, longOpen: true, cmdShort: false, cmdLong: true, needsLen: 5 });
assert.ok(/longOpen=true/.test(d) && !/report/.test(d));

// --- review round: bound to the OPEN dialog, Merav's real command wrapped at 100 columns ---
const wrap = (t, n) => t.match(new RegExp(".{1," + n + "}", "gs")).join("\r\n");
const real = 'cd "C:/Merav work/video" && ls -l --time-style=full-iso ~/AppData/Local/CapCut/User\ Data/Projects/com.lveditor.draft/1030_v4/draft_content.json; tasklist | grep -ic "^capcut.exe"; python -I -X utf8 cmp_v4.py';
const dlg = (cmd) => "\r\n Bash command\r\n\r\n   " + wrap(cmd, 96) + "\r\n   Run cmp\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel · Tab to amend\r\n";
const needsReal = "approve Bash: " + real;
const w = dlg(real) + " ctx 41% ".repeat(80);
assert.strictEqual(DS.promptWaiting(w.slice(-1500)), false, "old 600-char test fails on the real example");
assert.strictEqual(A.openPromptFor(A.appendLong("", w), needsReal), true, "real example passes");
const B = real.slice(0, 40) + " && rm -rf /something_else; python other.py";
const seq = dlg(real) + "\n* Working (esc to interrupt)\n" + dlg(B);
assert.strictEqual(A.openPromptFor(A.appendLong("", seq), needsReal), false, "A's needs against B's screen refused");
assert.strictEqual(A.openPromptFor(A.appendLong("", seq), "approve Bash: " + B), true, "B's needs accepted");
assert.strictEqual(A.openPromptFor(A.appendLong("", dlg(real) + "\n* Working (esc to interrupt)\n"), needsReal), false);
assert.strictEqual(A.openPromptFor(A.appendLong("", dlg(real) + dlg("echo hi")), needsReal), false);
assert.strictEqual(A.openPromptFor(A.appendLong("", dlg(real) + dlg(real)), needsReal), true);
const L = A.appendLong("", w);
assert.strictEqual(A.likelyOpen({ dialogOpen: false, shortWaiting: false, pending: true, long: L }), true);
assert.strictEqual(A.likelyOpen({ dialogOpen: false, shortWaiting: false, pending: false, long: L }), false, "no daemon block, no long-text rescue");
assert.strictEqual(A.likelyOpen({ dialogOpen: true, shortWaiting: false, pending: false, long: "" }), true);
assert.strictEqual(A.likelyOpen({ dialogOpen: false, shortWaiting: false, pending: true, long: "" }), false);

// v1.158.1: a name-only request ("approve Agent": sub-agent launch, no argument text) must be matchable; the old regex stripped the tool name and left "" (Review Writer 2026-11-14)
assert.strictEqual(A.wantedText("approve Agent"), "Agent");
assert.strictEqual(A.wantedText("approve Bash: ls -la /x"), "ls -la /x");
const agentScreen = "x Esc to interrupt\n Agent(Write Maxima full writeup)\n Do you want to proceed?\n 1. Yes\n Esc to cancel";
assert.strictEqual(A.openPromptFor(agentScreen, "approve Agent"), true, "Agent launch prompt on screen is recognised");
assert.strictEqual(A.openPromptFor(agentScreen + "\n Esc to interrupt", "approve Agent"), false, "answered and working again: not open");
assert.strictEqual(A.openPromptFor("working Esc to interrupt", "approve Agent"), false, "no dialog: not open");

console.log("approvalScreen ok");

// --- v1.191.9: repainted footer without the name line (SE "Entering worktree", 7 Dec 2026) ---
{
  const raw = require("fs").readFileSync(require("path").join(__dirname, "fixtures", "enter_worktree_repaint_raw.txt"), "utf8"); // real CLI 2.1.323 pty text, dialog repainted after a resize
  const nd = "approve Entering worktree";
  assert.strictEqual(A.openPromptFor(A.appendLong("", raw), nd), true, "real repaint of the same dialog is still the shown prompt");
  const foot = "\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend\n";
  const one = "● Entering worktree(E-x)\n Tool use\n Entering worktree(E-x)\n │ note" + foot;
  assert.strictEqual(A.openPromptFor(A.appendLong("", one), nd), true, "single paint still passes");
  assert.strictEqual(A.openPromptFor(A.appendLong("", one + foot + foot), nd), true, "footer-only repaints pass");
  // a DIFFERENT prompt drawn after the first one must still be refused (Enter would answer it, owner never saw it)
  const other = "\n Bash command\n   rm -rf something_else\n" + foot;
  assert.strictEqual(A.openPromptFor(A.appendLong("", one + other), nd), false, "second different prompt refused");
  // answered prompt then working marker: not open
  assert.strictEqual(A.openPromptFor(A.appendLong("", one + foot + "\n* Working (esc to interrupt)"), nd), false);
}
console.log("approvalScreen: v1.191.9 repaint cases ok");

// review round (security-guidance): non-ASCII / digit-only text and two dialog bodies before one footer must NOT count as a repaint
{
  const nd = "approve Entering worktree";
  const foot = "\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel · Tab to amend\n";
  const one = "Entering worktree(E-x)\n note" + foot;
  assert.strictEqual(A.openPromptFor(A.appendLong("", one + foot), nd), true, "pure footer repaint still ok");
  assert.strictEqual(A.openPromptFor(A.appendLong("", one + "\n מחק הכל" + foot), nd), false, "Hebrew-only second prompt refused");
  assert.strictEqual(A.openPromptFor(A.appendLong("", one + "\n 12345 / 678" + foot), nd), false, "digit-only text refused");
  const twoBodies = "Entering worktree(E-x)\n Do you want to proceed?\n 1. Yes\n 2. No\n Do you want to proceed?\n 1. Yes\n 2. No\n Esc to cancel\n Esc to cancel\n";
  assert.strictEqual(A.openPromptFor(A.appendLong("", twoBodies), nd), false, "two dialog bodies before the first footer refused");
}
console.log("approvalScreen: review-round cases ok");
