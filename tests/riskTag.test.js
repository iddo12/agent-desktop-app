"use strict";
const assert = require("assert");
const { riskTag } = require("../src/riskTag");
const toast = require("../src/approvalToast");
const push = require("../src/phonePush");
const popup = require("../src/approvalsPopup");

const is = (tag, tool, action) => assert.strictEqual(riskTag(tool, action), tag, tool + " " + action + " should be " + tag);

for (const a of ["ls -la", "git status", "git log --oneline", "git diff --stat --cached", "Get-ChildItem", "pwd"]) is("read", "Bash", a);
is("read", "Read", "x.txt"); is("read", "Grep", "");
for (const a of ["rm -rf build", "cd x && rm y", "Remove-Item -Recurse x", "git push --force origin main", "git push -f", "git push origin +main",
  "git reset --hard HEAD~1", "git clean -fd", "git branch -D x", "find . -name a -delete", "python -c \"import shutil; shutil.rmtree('x')\"",
  "mysql -e 'DROP TABLE a'", "ssh host 'rm x'", "robocopy a b /MIR", "format e:", "del a.txt"]) is("destructive", "PowerShell", a);
is("destructive", "mcp__claude-artifacts__delete_artifact", "");
// never "read" for anything that can write or run something, or whose end is unknown
for (const a of ["cat a > b", "ls; python x.py", "ls | xargs touch", "echo $(touch x)", "git diff --output=f", "rg --pre ./run foo", "rg --hostname-bin ./run foo", "echo (New-Item x)", "ls\ntouch x",
  "python build.py", "git push origin main", "lsblk-thing", "cat " + "a".repeat(600), "cat a...", ""]) is("write", "Bash", a);
// security review 22 Dec: folded line breaks, cut requests, quoted / shortened flags
for (const a of ["ls touch x", "git status python x.py", "ls -la node evil.js", "git diff --out=f", "git diff --outp f", 'git log "--output=f"',
  "git diff \\--output f", 'rg "--pre" ./run foo', "rg foo", "cat a.txt", "ls " + "-a ".repeat(90).trim(), "ls -a".padEnd(300, " -a")]) is("write", "Bash", a);
for (const a of ["git push origin :old", "git push --mirror", "Stop-Process -Id 1", "taskkill /F /PID 1", "kill 1", "schtasks /delete /tn x",
  "curl -X DELETE http://x", "npm uninstall y", "pip uninstall y"]) is("destructive", "Bash", a);
is("write", "Write", "x"); is("write", "Edit", "x"); is("write", "SendMessage", ""); is("write", "", "approve something odd"); is("write", "mcp__x__send_mail", "");

const rows = popup.buildItems(new Map([["a", { needs: "approve Bash: rm -rf x", since: 0 }]]), () => true, () => "A", 1000);
assert.strictEqual(rows[0].risk, "destructive");
assert.ok(toast.toastText("A", { needs: "approve Bash: ls", waitedMs: 60000 }).title.endsWith("(read)"));
assert.ok(toast.leadNote("A", { needs: "approve Write", waitedMs: 60000 }).includes("[write]"));
assert.strictEqual(push.message("needs", "Security Agent", "destructive").message, "Security needs you (destructive)");
assert.strictEqual(push.message("needs", "Security Agent", "rm -rf /secret").message, "Security needs you");   // only the three fixed words
assert.strictEqual(push.message("finished", "Security Agent", "write").message, "Security finished");
const due = push.approvalsDue(new Map([["a", { needs: "approve Bash: ls", since: 0 }]]), new Map(), 10 * 60 * 1000);
assert.strictEqual(due[0].needs, "approve Bash: ls");
console.log("riskTag: all ok");
