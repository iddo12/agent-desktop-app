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
  // 1.197.9: typed onto the new window's own prompt with WriteConsoleInputW; no Enter, never executed, clipboard only if the injection throws
  ok(/WriteConsoleInputW/.test(inner) && /GetStdHandle\(-10\)/.test(inner) && /Register-EngineEvent -SourceIdentifier PowerShell\.OnIdle/.test(inner), "injects key events into the window's own STD_INPUT_HANDLE on the first idle prompt");
  ok(!/PSConsoleReadLine|Import-Module PSReadLine|Blind Access/.test(inner), "independent of PSReadLine and of the screen-reader flag");
  ok(/\.D = 1;/.test(inner) && /\.D = 0;/.test(inner) && /\.C = s\[i\]/.test(inner) && /s\.Length \* 2/.test(inner), "one key-down and one key-up record per character, unicode char field");
  ok(!/\.K = |\.S = |\.L = |0x0D|0x0d|VK_RETURN|\\r|\\n|AcceptLine|SendKeys|SendWait/.test(inner.replace(/-split '\\r\?\\n'/, "")), "no Enter / virtual-key / newline is ever injected");
  const inner2 = decode(decode(da.shellLauncherArgs("a\nb", admin).slice(-1)[0]).match(/'-EncodedCommand','([^']+)'/)[1]);
  ok(da.flattenCommand("a\nb").text === "a; b" && /2 lines joined with ;/.test(inner2), "multi-line command is joined with '; ' (a newline would run it) and the window says so");
  ok(inner.indexOf('$c -replace \'[\\x00-\\x1F\\x7F-\\x9F\\u2028\\u2029]\',\' \'') >= 0 || inner.indexOf("$c -replace '[\\x00-\\x1F\\x7F-\\x9F\\u2028\\u2029]',' '") >= 0, "layer 2: the inner script re-sanitises the decoded text");
  ok(/char\.IsControl\(c\)/.test(inner) && /0x2028/.test(inner) && /0x2029/.test(inner) && /throw new ArgumentException/.test(inner), "layer 3: the C# Type() throws on a control char");
  ok(/finally \{ Remove-Variable AdTypedCmd, c -Scope Global/.test(inner), "the typed-text variables are removed after typing or fallback");
  ok(/\$w -ne \$t\.Length \* 2/.test(inner) && /if \(!WriteConsoleInputW\(/.test(inner) && /throw new System\.ComponentModel\.Win32Exception/.test(inner), "a failed or short write throws");
  ok(/catch \{ Set-Clipboard -Value \$global:AdTypedCmd; Write-Host 'Command copied\. Press Ctrl\+V, then Enter\.'/.test(inner), "clipboard fallback present, last resort in the catch only");
  ok((inner.match(/Set-Clipboard/g) || []).length === 1 && !/Start-Process|Invoke-Command|&\s*\$c|\.\s*\$c|Invoke-Expression|\biex\b/.test(inner), "the command is never executed on any path");
  ok(/\$global:AdTypedCmd = \$c; Register-EngineEvent/.test(inner) && !/-MessageData/.test(inner), "command handed to the idle action through a global ($Event.MessageData arrived empty in the live test)");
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
// v1.197.10: control characters in untrusted card text must never reach the console input buffer
const innerOf = (cmd, admin) => { const a = da.shellLauncherArgs(cmd, !!admin); const l = decode(a[a.length - 1]); return decode(l.match(/'-EncodedCommand','([^']+)'/)[1]); };
const typedOf = (cmd) => { const i = innerOf(cmd); return Buffer.from(i.match(/FromBase64String\('([^']*)'\)/)[1], "base64").toString("utf8"); };
const BAD = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
for (const [name, ch] of [["CR", "\r"], ["LF", "\n"], ["CRLF", "\r\n"], ["Ctrl-C", "\x03"], ["ESC", "\x1b"], ["NUL", "\x00"], ["NEL", "\x85"], ["LS", "\u2028"], ["PS", "\u2029"], ["TAB", "\t"], ["DEL", "\x7f"], ["BEL", "\x07"], ["Ctrl-Z", "\x1a"]]) {
  const cmd = "Write-Output safe-1" + ch + "Write-Output CANARY-RUN";
  const t = typedOf(cmd);
  ok(!BAD.test(t), name + ": no control character reaches the typed text");
  ok(t.indexOf("safe-1") >= 0 && t.indexOf("CANARY-RUN") >= 0, name + ": the visible text is still there");
  ok(da.flattenCommand(cmd).text === t, name + ": base64 payload equals the flattened text");
  ok(innerOf(cmd).indexOf("CANARY-RUN") < 0, name + ": still no clear text in the script");
}
ok(typedOf("a\x03b\x1bc\x00d\x85e\u2028f\tg") === "a b c d e f g", "every control char becomes exactly one space");
ok(typedOf("one\r\ntwo\rthree\nfour") === "one; two; three; four", "CRLF, lone CR and LF all join with '; '");
ok(typedOf("Get-Date\n# a comment\nGet-Item x") === "Get-Date; Get-Item x", "pure-comment lines are dropped from the join");
ok(typedOf("# only a comment") === "", "only comments -> empty (the typer falls back / types nothing)");
ok(typedOf("Get-ChildItem `\n  -Recurse `\n  -Force") === "Get-ChildItem -Recurse -Force", "a trailing backtick is removed and the next line continues with a space, no backtick-semicolon");
ok(typedOf("Get-Date # trailing comment\nGet-Item x") === "Get-Date # trailing comment; Get-Item x", "a trailing comment on a code line is left alone (the user sees it)");
ok(!/`; /.test(typedOf("a `\nb")), "no backtick-semicolon is ever produced");
ok(typedOf("echo hi") === "echo hi" && typedOf("Get-Date; Write-Host 'a \"b\"'") === "Get-Date; Write-Host 'a \"b\"'", "clean single-line commands are unchanged");
console.log("openShellButton: " + n + " checks passed");
