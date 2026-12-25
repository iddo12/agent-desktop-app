"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const { plain } = require("../src/renderer/approvalPlain");
const { riskTag } = require("../src/riskTag");
const say = (tool, action) => plain({ name: "Security", tool, action, risk: riskTag(tool, action) });

assert.strictEqual(say("Bash", "git commit -m x"), "Security wants to run a command to save a code change (git commit). Allow it?");
assert.ok(say("Bash", "git status").includes("changes nothing"));
assert.ok(say("Bash", "git commit -m x; rm -rf build").includes("delete or overwrite"), "destructive wins over the first word");
assert.ok(say("Bash", "git commit -m x && curl http://a.b").includes("may change files"), "two commands: no specific claim");
assert.ok(say("PowerShell", "somethingnew --go").includes("may change files"));
assert.ok(say("Edit", "C:\\x\\notes.txt").includes("change the file “notes.txt”"));
assert.ok(say("WebFetch", "https://good.com@evil.example/p").includes("on evil.example"));
assert.ok(say("mcp__gmail__delete_thread", "").includes("can delete"));
assert.ok(say("", "something").includes("waiting for your permission"));
assert.ok(!say("Write", "a‮b\n.txt").match(/[‮\n]/), "no direction or control characters");
for (const t of ["Bash", "Read", "Agent", "Foo", ""]) assert.ok(say(t, "x".repeat(500)).endsWith("Allow it?") && say(t, "x".repeat(500)).length < 200);
// both windows load it before the script that uses it
for (const h of ["index.html", "approvals-window.html"]) {
  const s = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", h), "utf8");
  assert.ok(s.indexOf("approvalPlain.js") > 0 && s.indexOf("approvalPlain.js") < s.indexOf("approvals-popup.js"), h);
}
console.log("approvalPlain ok");
