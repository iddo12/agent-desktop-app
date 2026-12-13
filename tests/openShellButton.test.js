// v1.197.5: "Open PowerShell" button on a THYRA card with a command: launcher arguments + wiring.
const fs = require("fs"), path = require("path"), da = require("../src/dockAsks");
let n = 0; function ok(c, m) { if (!c) { console.error("FAIL: " + m); process.exit(1); } n++; }
const decode = (b) => Buffer.from(b, "base64").toString("utf16le");
for (const admin of [false, true]) {
  const cmd = "Get-Date; Write-Host 'a \"b\" `c $d'";
  const a = da.shellLauncherArgs(cmd, admin);
  ok(a[a.length - 2] === "-EncodedCommand" && a.includes("Hidden"), "outer launcher is hidden and encoded");
  const launcher = decode(a[a.length - 1]);
  ok(/^Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-EncodedCommand','[A-Za-z0-9+\/=]+'( -Verb RunAs)?$/.test(launcher), "launcher has the expected shape (" + admin + ")");
  ok(/ -Verb RunAs$/.test(launcher) === admin, "RunAs only for admin");
  const inner = decode(launcher.match(/'-EncodedCommand','([^']+)'/)[1]);
  const b64 = inner.match(/FromBase64String\('([^']+)'\)/)[1];
  ok(Buffer.from(b64, "base64").toString("utf8") === cmd, "command round-trips exactly");
  ok(inner.indexOf("Get-Date") < 0 && launcher.indexOf("Get-Date") < 0 && a.join(" ").indexOf("Get-Date") < 0, "the command text never appears in clear in any argument");
  ok(/PSConsoleReadLine\]::Insert\(/.test(inner) && !/Invoke-Expression|\biex\b|AcceptLine/i.test(inner), "inserts only, never executes");
}
const main = fs.readFileSync(path.join(__dirname, "../src/main.js"), "utf8");
const h = main.slice(main.indexOf('ipcMain.handle("dock-ask-open-shell"'), main.indexOf("function saveApprovalsState"));
ok(h.includes("isApprovalsSender(event)") && h.includes("senderFrame") && h.includes("dockAsks.readOne") && h.includes("dockAsks.cleanCommand"), "handler checks sender, re-reads the ask file, cleans the command");
ok(!/req\.command|req\.shell/.test(h), "handler never trusts a command from the renderer");
ok(fs.readFileSync(path.join(__dirname, "../src/preload.js"), "utf8").includes('"dock-ask-open-shell"'), "preload exposes it");
ok(fs.readFileSync(path.join(__dirname, "../src/renderer/thyra-asks.js"), "utf8").includes("dockAskOpenShell"), "card has the button");
console.log("openShellButton: " + n + " checks passed");
