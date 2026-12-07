// Repro harness (Security, 2026-12-07): open a REAL Claude Code permission dialog for the EnterWorktree tool in a pty, feed the
// raw stream through the same strip + 8000-char rolling text that Agent Desktop keeps, and test approvalScreen.openPromptFor over time.
// Usage: node repro_enterworktree.js <outfile>   (needs paste-test lib; spends ~1 short model turn; denies the prompt at the end)
const fs = require("fs");
const { sleep, start, screen } = require("E:/Claude work/Security/paste-test/lib.js");
const scr = require("../src/approvalScreen.js");
const strip = (s) => s.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, "");
const out = process.argv[2] || "repro_out.txt";
const log = (m) => { fs.appendFileSync(out, m + "\n"); console.log(m); };
(async () => {
  const s = await start({ args: ["--model", "sonnet"], cols: 150, rows: +(process.env.ROWS||40) });
  let long = "", short = "";
  s.p.onData((d) => { const c = strip(String(d)); long = scr.appendLong(long, c); short = (short + c).slice(-1500); });
  await sleep(9000);
  s.send("\x1b[200~Call the EnterWorktree tool with path E:/Claude work/Security/ad-approval-match and nothing else.\x1b[201~"); await sleep(300); s.send("\r");
  const needs = "approve Entering worktree";
  for (let i = 0; i < 12; i++) {
    await sleep(8000);
    log(`t=${(i + 1) * 8}s longOpen=${scr.longPromptOpen(long)} cmdLong=${scr.commandOnScreen(long, needs)} openPromptFor=${scr.openPromptFor(long, needs)} esc2cancel=${(scr.squash(long).toLowerCase().split("esctocancel").length - 1)} dlg=${(scr.squash(long).toLowerCase().split("doyouwanttoproceed").length - 1)} label=${(scr.squash(long).toLowerCase().split("enteringworktree").length - 1)}`);
    if (i === 3) { s.send("hello queued"); log("typed text into the box while the dialog is open"); }
    if (i === 6) { s.p.resize(110, +(process.env.ROWS||40)+2); log("resized pty to 120x36"); }
  }
  fs.writeFileSync(out + ".long.txt", long);
  fs.writeFileSync(out + ".screen.txt", screen(s, 40));
  s.send("\x1b"); await sleep(1500); s.kill(); process.exit(0);
})();
