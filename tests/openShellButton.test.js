// v1.197.5: "Open PowerShell" button on a THYRA card with a command: launcher arguments + wiring.
const fs = require("fs"), path = require("path"), da = require("../src/dockAsks");
let n = 0; function ok(c, m) { if (!c) { console.error("FAIL: " + m); process.exit(1); } n++; }
const decode = (b) => Buffer.from(b, "base64").toString("utf16le");
for (const admin of [false, true]) {
  const cmd = "Get-Date; Write-Host 'a \"b\" `c $d'";
  const a = da.shellLauncherArgs(cmd, admin);
  ok(a[a.length - 2] === "-EncodedCommand" && a.includes("Hidden"), "outer launcher is hidden and encoded");
  const launcher = decode(a[a.length - 1]);
  ok(/^try { Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-EncodedCommand','[A-Za-z0-9+/=]+'( -Verb RunAs)? -ErrorAction Stop } catch { exit 1 }$/.test(launcher), "launcher has the expected shape, exits 1 on failure (" + admin + ")");
  ok(/ -Verb RunAs -ErrorAction/.test(launcher) === admin, "RunAs only for admin");
  const inner = decode(launcher.match(/'-EncodedCommand','([^']+)'/)[1]);
  const b64 = inner.match(/FromBase64String\('([^']+)'\)/)[1];
  ok(Buffer.from(b64, "base64").toString("utf8") === cmd, "command round-trips exactly");
  ok(inner.indexOf("Get-Date") < 0 && launcher.indexOf("Get-Date") < 0 && a.join(" ").indexOf("Get-Date") < 0, "the command text never appears in clear in any argument");
  ok(/PSConsoleReadLine\]::Insert\(/.test(inner) && !/Invoke-Expression|\biex\b|AcceptLine/i.test(inner), "inserts only, never executes");
  // 1.197.8: screen-reader PC (PSReadLine off): clipboard fallback, the command still never runs
  ok(inner.includes("Get-Module PSReadLine") && /catch \{ Set-Clipboard/.test(inner), "checks PSReadLine is usable; Insert failure falls back to the clipboard");
  ok((inner.match(/Command copied\. Press Ctrl\+V, then Enter\./g) || []).length === 2, "fallback line printed on both fallback paths (no module / Insert fails)");
  ok(/if \(\$m\) \{ Register-EngineEvent/.test(inner) && /\} else \{ Set-Clipboard -Value \$c;/.test(inner), "no PSReadLine -> clipboard at once");
  ok(/Blind Access/.test(inner) && /if \(-not \$sr\) \{ try \{ Import-Module PSReadLine/.test(inner), "screen-reader flag is read first; PSReadLine is not even imported when it is on (Insert would type ^@ and not throw)");
  ok(!/Start-Process|Invoke-Command|&\s*\$c|\.\s*\$c|Invoke-Expression|\biex\b/.test(inner), "fallback never executes the command");
}
const main = fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");
const h = main.slice(main.indexOf('ipcMain.handle("dock-ask-open-shell"'), main.indexOf("function saveApprovalsState"));
ok(h.includes("isApprovalsSender(event)") && h.includes("senderFrame") && h.includes("dockAsks.readOne") && h.includes("dockAsks.cleanCommand"), "handler checks sender, re-reads the ask file, cleans the command");
ok(h.includes("shellLauncherArgs(c.command, admin)") && !/shellLauncherArgs\(\s*req/.test(h) && /const admin = cur\.shell/.test(h), "what is launched comes from the ask file (c.command, cur.shell), never from the renderer");
ok(fs.readFileSync(path.join(__dirname, "../src/preload.js"), "utf8").includes('"dock-ask-open-shell"'), "preload exposes it");
ok(fs.readFileSync(path.join(__dirname, "../src/approvals-window-preload.js"), "utf8").includes('"dock-ask-open-shell"'), "the THYRA window's own preload exposes it too (1.197.6: it was missing, so the button never showed there)");
ok(fs.readFileSync(path.join(__dirname, "../src/renderer/thyra-asks.js"), "utf8").includes("dockAskOpenShell"), "card has the button");
ok(h.includes("req.command !== c.command") && h.includes("req.shell"), "handler refuses when the shown command/shell differ from the card file now");
ok(h.includes("child.on(\"exit\"") && h.includes("code === 0"), "result follows the launcher exit code (UAC refused is not reported as opened)");
const css = fs.readFileSync(path.join(__dirname, "../src/renderer/styles.css"), "utf8"), css2 = fs.readFileSync(path.join(__dirname, "../src/renderer/approvals-window.css"), "utf8");
ok([css, css2].every((c) => /.ap-cmd-head { flex-wrap: wrap/.test(c) && /.ap-cmd-shell { flex: 1 1 100%/.test(c) && /.ap-cmd-head button { max-width: 100%; white-space: normal/.test(c)), "narrow-card layout rules in both CSS files");
console.log("openShellButton: " + n + " checks passed");
