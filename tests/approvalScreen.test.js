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
// v1.194.10: the CLI WORD-wraps framed commands (real 80-column captures); a word is split only when it is longer than a row,
// and then from where the row stands (wrap-ansi hard mode). Synthetic framed screens use this, not a fixed-width cut.
const ww = (t, n) => {
  const out = []; let line = "";
  for (let w of String(t).split(" ")) {
    if (line !== "" && line.length + 1 + w.length <= n) { line += " " + w; continue; }
    if (line !== "" && w.length <= n) { out.push(line); line = w; continue; }
    if (line !== "") line += " ";
    while (line.length + w.length > n) { const k = n - line.length; if (k <= 0) { out.push(line); line = ""; continue; } out.push(line + w.slice(0, k)); line = ""; w = w.slice(k); }
    line += w;
  }
  out.push(line); return out;
};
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

// v1.194.1 (Security, 2026-12-09, rc-6b037a17): a long Bash command wrapped over several rows, every row starting with the dialog's "│ " gutter.
// Real CLI 2.1.323 capture (haiku, 120 columns); the daemon's "needs" text has no gutter. Before the fix: "not the one shown here" (nameAt=-1).
{
  const fs = require("fs"), path = require("path");
  const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
  const raw = strip(fs.readFileSync(path.join(__dirname, "fixtures", "bash_long_dialog_raw.txt"), "utf8"));
  const cmd = fs.readFileSync(path.join(__dirname, "fixtures", "bash_long_dialog_cmd.txt"), "utf8");
  const dialogOnly = raw.slice(raw.lastIndexOf("Bash command"));       // no un-framed echo of the command anywhere in the text
  assert.ok(/\n │ Agent\/concepts/.test(dialogOnly), "fixture really has the gutter on wrapped rows");
  const Ld = A.appendLong("", dialogOnly), Lall = A.appendLong("", raw);
  // v1.194.7: the whole command is accepted; a card that is only its start (and short enough not to be the daemon's 300-char cut) is
  // refused, because the framed dialog shows more than the card says ("echo hi" must not answer "echo hi; rm -rf /")
  for (const n of [284]) {
    const needs = "approve Bash: " + cmd.slice(0, n);
    assert.strictEqual(A.openPromptFor(Ld, needs), true, "gutter dialog, needs of " + n + " chars");
    assert.strictEqual(A.openPromptFor(Lall, needs), true, "whole capture, needs of " + n + " chars");
  }
  for (const n of [40, 100, 119, 120, 269]) {
    const needs = "approve Bash: " + cmd.slice(0, n);
    assert.strictEqual(A.openPromptFor(Ld, needs), false, "gutter dialog, card is only the first " + n + " chars: refused");
    assert.strictEqual(A.openPromptFor(Lall, needs), false, "whole capture, card is only the first " + n + " chars: refused");
    assert.ok(/framed=true exactFit=false/.test(A.shape(Ld, needs)), "shape names the rule that refused");
  }
  // a card the daemon cut at 300 characters (the command on screen is longer) keeps the prefix rule
  {
    const longCmd = cmd + "; echo " + "z".repeat(60);
    const scrL = "\r\n Bash command\r\n Describe\r\n╌╌╌╌╌╌╌╌╌╌\r\n" + ww(longCmd, 96).map((r) => " │ " + r).join("\r\n") + "\r\n╌╌╌╌╌╌╌╌╌╌\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel · Tab to amend\r\n";
    const cut = ("approve Bash: " + longCmd).slice(0, 300);
    assert.strictEqual(A.openPromptFor(A.appendLong("", scrL), cut), true, "300-char cut card still answers its long command");
    assert.strictEqual(A.openPromptFor(A.appendLong("", scrL), cut.slice(0, 299)), false, "299 chars is not a daemon cut: exact rule");
    // security review: a cut card differing AFTER char 120 is refused (its whole text must start the frame)
    const bad = cut.slice(0, 200) + "Q" + cut.slice(201);
    assert.strictEqual(A.openPromptFor(A.appendLong("", scrL), bad), false, "cut card wrong after 120 chars refused");
  }
  // the daemon clips at 600 and may fold newlines: whitespace of any kind is irrelevant
  assert.strictEqual(A.openPromptFor(Ld, "approve Bash: " + cmd.replace(/; /g, ";\n")), true);
  // still never a guess: a different command (differs inside the first 120 chars) is refused, with or without gutters
  const other = cmd.slice(0, 90) + "X" + cmd.slice(91);
  assert.strictEqual(A.openPromptFor(Ld, "approve Bash: " + other), false, "different command refused");
  assert.strictEqual(A.openPromptFor(Ld, "approve Bash: rm -rf /"), false);
  // answered (working marker after it) or two different dialogs: refused as before
  assert.strictEqual(A.openPromptFor(A.appendLong(Ld, "\n* Working (esc to interrupt)\n"), "approve Bash: " + cmd), false);
  // synthetic: other widths, Hebrew, and an extra description / tip line; every wrapped row framed
  const frame = (t, n) => ww(t, n).map((r) => " │ " + r).join("\r\n");
  const heb = 'echo "שלום עולם, זו פקודה ארוכה מאוד שנכתבה בעברית כדי לבדוק גלישת שורות" > "E:/Claude work/x/out.txt"; ls -la "E:/Claude work/x"; cat "E:/Claude work/x/out.txt"';
  for (const [c, wd] of [[cmd, 50], [cmd, 70], [heb, 45], [heb, 100]]) {
    const scr = "\r\n Bash command\r\n Tip: something\r\n Describe the thing\r\n╌╌╌╌╌╌╌╌╌╌\r\n" + frame(c, wd) + "\r\n╌╌╌╌╌╌╌╌╌╌\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel · Tab to amend\r\n";
    assert.strictEqual(A.openPromptFor(A.appendLong("", scr), "approve Bash: " + c), true, "synthetic width " + wd);
    assert.strictEqual(A.openPromptFor(A.appendLong("", scr), "approve Bash: " + c.slice(0, 20) + "ZZZ" + c.slice(23)), false, "synthetic different command refused");
  }
  // commandOnScreen / shape use the same comparison
  assert.strictEqual(A.commandOnScreen(Ld, "approve Bash: " + cmd), true);
  assert.ok(/nameAt=\d+/.test(A.shape(Ld, "approve Bash: " + cmd)) && !/nameAt=-1/.test(A.shape(Ld, "approve Bash: " + cmd)));
}
console.log("approvalScreen: v1.194.1 framed long-command cases ok");
// review hardening: a glyph INSIDE a command is content, not gutter: card "cat ─a/b/c/dddd" must not match a screen showing "cat a/b/c/dddd"
{
  const foot = "\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel · Tab to amend\n";
  const scr = "\n Bash command\n │ cat a/b/c/dddd" + foot;
  assert.strictEqual(A.openPromptFor(A.appendLong("", scr), "approve Bash: cat a/b/c/dddd"), true);
  assert.strictEqual(A.openPromptFor(A.appendLong("", scr), "approve Bash: cat ─a/b/c/dddd"), false, "glyph inside the card's command is not stripped");
}
console.log("approvalScreen: v1.194.1 review hardening ok");
// v1.194.7 (Security, 2026-12-11): a card's command must FILL the framed block, and only one gutter glyph is stripped per row end
{
  const R = "╌".repeat(40);
  const box = (rows) => "\r\n Bash command\r\n Say hi\r\n" + R + "\r\n" + rows.map((r) => " │ " + r).join("\r\n") + "\r\n" + R + "\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel · Tab to amend\r\n";
  const L = (rows) => A.appendLong("", box(rows));
  assert.strictEqual(A.openPromptFor(L(["echo hi"]), "approve Bash: echo hi"), true, "same command accepted");
  assert.strictEqual(A.openPromptFor(L(["echo hi; rm -rf /"]), "approve Bash: echo hi"), false, "card 'echo hi' refuses screen 'echo hi; rm -rf /'");
  assert.strictEqual(A.openPromptFor(L(["echo hi; rm -rf /"]), "approve Bash: echo hi; rm -rf /"), true);
  assert.strictEqual(A.openPromptFor(L(["git push"]), "approve Bash: git push --force"), false, "card longer than screen refused");
  assert.strictEqual(A.openPromptFor(L(["echo hi; echo hi"]), "approve Bash: echo hi"), false, "card text repeated at the END of a longer framed command: still refused");
  assert.strictEqual(A.openPromptFor(L(["ls x; rm -rf /; ls x"]), "approve Bash: ls x"), false);
  // QA LOW-1: dialog words inside the framed command do not switch the check off
  const bare = (c) => A.appendLong("", "\r\n Bash command\r\n" + R + "\r\n │ " + c + "\r\n" + R + "\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel\r\n");
  assert.strictEqual(A.openPromptFor(bare("echo hi; rm -rf / # esc to cancel"), "approve Bash: echo hi"), false, "dialog words in the frame refused");
  // QA LOW (1.194.5): a glyph run at the end of a wrapped row is content, not gutter
  assert.strictEqual(A.openPromptFor(L(["echo abc ───", "def"]), "approve Bash: echo abc def"), false, "glyph run at a wrap point kept");
  // at a row end a glyph cannot be told from a right border, so one is dropped: this rare card is refused (the safe side), never a wrong match
  assert.strictEqual(A.openPromptFor(L(["echo abc ───", "def"]), "approve Bash: echo abc ─── def"), false);
  // a right border (one glyph after padding) is still stripped
  assert.strictEqual(A.openPromptFor(A.appendLong("", box(["echo abc        │", "def             │"])), "approve Bash: echo abc def"), true, "right border stripped");
  // name-only and non-framed cards keep the old prefix rule
  assert.strictEqual(A.openPromptFor(L(["Agent(do the thing)"]), "approve Agent"), true, "name-only card unchanged");
  const plain = "\n Bash command\n   echo hi; rm -rf /\n Do you want to proceed?\n ❯ 1. Yes\n Esc to cancel\n";
  assert.strictEqual(A.openPromptFor(A.appendLong("", plain), "approve Bash: echo hi"), true, "no frame drawn: old prefix rule (nothing better known)");
}
{
  // the dialog's SOLID top border is not a command frame: a Write card's path between it and a DASHED preview frame still answers
  const D = "╌".repeat(40), T = "─".repeat(100);
  const wr = "\r\n" + T + "\r\n Create file\r\n E:/x/notes.md\r\n" + D + "\r\n  1 hello\r\n  2 world\r\n" + D + "\r\n Do you want to create notes.md?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel\r\n";
  assert.strictEqual(A.openPromptFor(A.appendLong("", wr), "approve Write: E:/x/notes.md"), true, "Write path outside the dashed frame: prefix rule");
  assert.ok(/framed=false/.test(A.shape(A.appendLong("", wr), "approve Write: E:/x/notes.md")));
  // the real capture's top border + dashed frame: the whole command passes, its start alone does not
  const T2 = "\r\n" + T + "\r\n Bash command\r\n Say hi\r\n" + D + "\r\n │ echo hi; rm -rf /\r\n" + D + "\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n Esc to cancel\r\n";
  assert.strictEqual(A.openPromptFor(A.appendLong("", T2), "approve Bash: echo hi"), false);
  assert.strictEqual(A.openPromptFor(A.appendLong("", T2), "approve Bash: echo hi; rm -rf /"), true);
}
console.log("approvalScreen: v1.194.7 exact-fit cases ok");
// v1.194.8 (Security, 2026-12-11, QA PRE-EXISTING): inside a dashed frame, spaces and letter case count; only a row break may stand for a space
{
  const R = "╌".repeat(40);
  const box = (rows) => A.appendLong("", "\r\n Bash command\r\n Say hi\r\n" + R + "\r\n" + rows.map((r) => " │ " + r).join("\r\n") + "\r\n" + R + "\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel · Tab to amend\r\n");
  assert.strictEqual(A.openPromptFor(box(["rm -rf . /build"]), "approve Bash: rm -rf ./build"), false, "space added on screen refused");
  assert.strictEqual(A.openPromptFor(box(["rm -rf ./build"]), "approve Bash: rm -rf . /build"), false, "space missing on screen refused");
  assert.strictEqual(A.openPromptFor(box(["rm -rf ./build"]), "approve Bash: rm -rf ./build"), true);
  assert.strictEqual(A.openPromptFor(box(["echo a"]), "approve Bash: echo A"), false, "case differs: refused");
  assert.strictEqual(A.openPromptFor(box(["Echo A"]), "approve Bash: Echo A"), true);
  assert.strictEqual(A.openPromptFor(box(["git push origin Main"]), "approve Bash: git push origin main"), false);
  // a hard wrap mid-word and a wrap at a space both still pass; indent, padding and a right border are ignored
  // v1.194.10 (QA LOW-3): a SHORT word is never split by the CLI, so "./bu" / "ild" means the screen had a space at the break: refused
  assert.strictEqual(A.openPromptFor(box(["rm -rf ./bu", "ild"]), "approve Bash: rm -rf ./build"), false, "short word split at a break: refused");
  assert.strictEqual(A.openPromptFor(box(["rm -rf .", "/build"]), "approve Bash: rm -rf ./build"), false, "LOW-3: space at the break, card has none");
  assert.strictEqual(A.openPromptFor(box(["rm -rf .", "/build"]), "approve Bash: rm -rf . /build"), true, "same screen, card with the space");
  const lw = "x/" + "abcdefghij".repeat(5);
  assert.strictEqual(A.openPromptFor(box(["rm -rf " + lw.slice(0, 20), lw.slice(20)]), "approve Bash: rm -rf " + lw), false, "52-char word split at 27: rows are only 27 wide, refused");
  const lw2 = lw + "klmnopqrstuvwxyz0123456789";
  assert.strictEqual(A.openPromptFor(box(["rm " + lw2.slice(0, 50), lw2.slice(50)]), "approve Bash: rm " + lw2), true, "78-char word on 53-wide rows: a hard break passes");
  assert.strictEqual(A.openPromptFor(box(["rm " + lw.slice(0, 50), lw.slice(50)]), "approve Bash: rm " + lw), false, "52-char word fits a 53-wide row: never split, refused");
  assert.strictEqual(A.openPromptFor(box(["rm -rf", "./build"]), "approve Bash: rm -rf ./build"), true, "wrap at the space");
  assert.strictEqual(A.openPromptFor(box(["  rm -rf ./build     │"]), "approve Bash: rm -rf ./build"), true, "indent + right border");
  // the daemon folds newlines and runs of spaces: one space either side is the same
  assert.strictEqual(A.openPromptFor(box(["cd x", "ls"]), "approve Bash: cd x\nls"), true, "multi-line command");
  assert.strictEqual(A.openPromptFor(box(["echo  a"]), "approve Bash: echo a"), true, "space runs collapse on both sides");
  // a space inside a ROW is never ignored, even next to a wrap
  assert.strictEqual(A.openPromptFor(box(["rm -rf . /bu", "ild"]), "approve Bash: rm -rf ./build"), false);
  // a cut card (>= 300 chars) keeps case and spaces too
  const long = "echo " + "abcdefghij".repeat(40);
  const rows = long.match(/.{1,90}/g);
  const cut = ("approve Bash: " + long).slice(0, 300);
  assert.strictEqual(A.openPromptFor(box(rows), cut), true, "cut card, same text");
  assert.strictEqual(A.openPromptFor(box(rows), cut.toUpperCase().replace("APPROVE BASH:", "approve Bash:")), false, "cut card, other case");
  const sp = rows.slice(); sp[1] = sp[1].slice(0, 10) + " " + sp[1].slice(10);
  assert.strictEqual(A.openPromptFor(box(sp), cut), false, "cut card, screen has an extra space");
}
console.log("approvalScreen: v1.194.8 whitespace and case cases ok");
// v1.194.10 (QA LOW-3): real CLI 2.1.323 dialogs at 80 columns. "space": the command has a space exactly at the row break
// (drawn as nothing / padding); "word": one long word hard-broken over 4 rows.
{
  const fs = require("fs"), path = require("path");
  const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?<>]*[a-zA-Z]/g, "");
  for (const k of ["space", "word"]) {
    const raw = strip(fs.readFileSync(path.join(__dirname, "fixtures", "bash_wrap80_" + k + "_raw.txt"), "utf8"));
    const cmd = fs.readFileSync(path.join(__dirname, "fixtures", "bash_wrap80_" + k + "_cmd.txt"), "utf8").trim();
    const L = A.appendLong("", raw.slice(raw.lastIndexOf("Bash command")));
    assert.strictEqual(A.openPromptFor(L, "approve Bash: " + cmd), true, k + ": the real command answers its dialog");
    assert.ok(/framed=true exactFit=true/.test(A.shape(L, "approve Bash: " + cmd)), k + ": framed and exact");
  }
  const raw = strip(fs.readFileSync(path.join(__dirname, "fixtures", "bash_wrap80_space_raw.txt"), "utf8"));
  const cmd = fs.readFileSync(path.join(__dirname, "fixtures", "bash_wrap80_space_cmd.txt"), "utf8").trim();
  const L = A.appendLong("", raw.slice(raw.lastIndexOf("Bash command")));
  const glued = cmd.replace("abcde http", "abcdehttp");
  assert.notStrictEqual(glued, cmd);
  // left by design: here the break follows a FULL row and the joined word would be 140 chars, so the CLI could have drawn "abcdehttp..."
  // the very same way (hard break): the screen cannot tell, both cards pass. Only a short word or a non-full row proves the space.
  assert.strictEqual(A.openPromptFor(L, "approve Bash: " + glued), true, "ambiguous by the drawing itself (documented)");
  assert.strictEqual(A.openPromptFor(L, "approve Bash: " + cmd.replace("-s -m 1", "-s -m1")), false, "a space inside a row still counts");
}
console.log("approvalScreen: v1.194.10 row-break (LOW-3) cases ok");
// QA re-check of 1.194.10 (CLI 2.1.341, real 80-col captures by QA Verifier): a first word of 75/76 chars puts the break space at the
// START of row 2 (" │  http://..."). The card without that space must be refused; the real command still passes.
{
  const fs = require("fs"), path = require("path");
  const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?<>]*[a-zA-Z]/g, "");
  for (const n of [75, 76]) {
    const raw = strip(fs.readFileSync(path.join(__dirname, "fixtures", "bash_wrap80_lead" + n + "_raw.txt"), "utf8"));
    const cmd = fs.readFileSync(path.join(__dirname, "fixtures", "bash_wrap80_lead" + n + "_cmd.txt"), "utf8").trim();
    const L = A.appendLong("", raw.slice(raw.lastIndexOf("Bash command")));
    assert.strictEqual(A.openPromptFor(L, "approve Bash: " + cmd), true, n + ": real command answers its dialog");
    const k = cmd.indexOf(" http://127.0.0.1:9/yy_");
    assert.ok(k > 0);
    const glued = cmd.slice(0, k) + cmd.slice(k + 1);
    assert.strictEqual(A.openPromptFor(L, "approve Bash: " + glued), false, n + ": space drawn at the start of row 2, card without it refused");
  }
}
console.log("approvalScreen: v1.194.10 leading break-space (CLI 2.1.341) cases ok");
// QA LOW-4 (re-check of 4d7609f): a genuine cut card (300+ chars) whose cut lands exactly at a row break, where the next row starts
// with the drawn space, must still be accepted; a card with a break space removed is still refused. Modeled on QA's cut_probe.js.
{
  const R = "╌".repeat(76), W = 76;
  const box = (rows) => "\r\n Bash command\r\n Say hi\r\n" + R + "\r\n" + rows.map((r) => " │ " + r).join("\r\n") + "\r\n" + R +
    "\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. Yes, and don’t ask again for: echo *\r\n   3. Yes, and switch to auto mode\r\n   4. No\r\n tab to amend · esc to cancel\r\n";
  const wrapLead = (cmd) => { const out = []; let cur = "";
    for (const w of cmd.split(" ")) { if (!cur) { cur = w; continue; } if (cur.length + 1 + w.length <= W) cur += " " + w; else { out.push(cur); cur = " " + w; } }
    if (cur) out.push(cur); return out; };
  const words = []; let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  while (words.join(" ").length < 700) words.push("w" + "abcdefghij".slice(0, 1 + Math.floor(rnd() * 9)) + Math.floor(rnd() * 1000));
  const cmd = "echo " + words.join(" ");
  const rows = wrapLead(cmd), L = A.appendLong("", box(rows));
  let atBreak = 0;
  for (let n = 286; n <= 520; n++) {
    const card = cmd.slice(0, n);
    if (("approve Bash: " + card).length < 300) continue;
    assert.strictEqual(A.openPromptFor(L, "approve Bash: " + card), true, "cut card of " + n + " chars accepted");
    if (rows.some((_, r) => r > 0 && rows.slice(0, r).join("").length === n)) atBreak++;
  }
  assert.ok(atBreak > 0, "the sweep includes cuts exactly at a row break");
  let forged = 0;
  for (let r = 1; r < rows.length; r++) {
    const at = rows.slice(0, r).join("").length;
    if (cmd[at] !== " " || at >= 399) continue;
    forged++;
    assert.strictEqual(A.openPromptFor(L, "approve Bash: " + (cmd.slice(0, at) + cmd.slice(at + 1)).slice(0, 400)), false, "forged card (break space " + r + " removed) refused");
  }
  assert.ok(forged > 0);
}
console.log("approvalScreen: v1.194.10 cut card ending at a row break (QA LOW-4) cases ok");
// v1.197.1: the refusal log says WHY a framed card did not fit (text compare or row break), numbers only
{
  const R = "╌".repeat(40), dlg = (rows) => A.appendLong("", "\r\n Bash command\r\n" + R + "\r\n" + rows.map((x) => " │ " + x).join("\r\n") + "\r\n" + R + "\r\n Do you want to proceed?\r\n ❯ 1. Yes\r\n   2. No\r\n Esc to cancel\r\n");
  const L = dlg(["cd /tmp && mv alpha.png beta.old"]);
  assert.ok(/blockEq=true diffAt=-1 failRow=-1/.test(A.shape(L, "approve Bash: cd /tmp && mv alpha.png beta.old")), "a fitting card");
  assert.ok(/blockEq=false diffAt=\d+/.test(A.shape(L, "approve Bash: cd /tmp && mv alpha.png")), "text differs: says where");
  const W = dlg(["rm -rf .", "/build"]), why = A.shape(W, "approve Bash: rm -rf ./build");
  assert.strictEqual(A.openPromptFor(W, "approve Bash: rm -rf ./build"), false);
  assert.ok(/blockEq=true diffAt=-1 failRow=1 failAt=8 rowWidths=8,6 indented=00/.test(why), "row break: says which row: " + why);
  assert.ok(!/build|alpha|tmp/.test(why + A.shape(L, "approve Bash: cd /tmp && mv alpha.png")), "no prompt text in the log line");
}
console.log("approvalScreen: v1.197.1 refusal-reason numbers ok");
