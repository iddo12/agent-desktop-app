// PLAIN WORDS on an approval card (Iddo, 25 Dec 2026): say what the agent wants in everyday language, with a question.
// DISPLAY ONLY, rule based. The exact request stays on the card; nothing here decides, orders, hides or signs anything.
// When unsure it says so: a vague true sentence beats a specific wrong one.
/* global module */
"use strict";
(function (root) {
  // names and paths come from the agent: no control or direction characters, and short
  const clean = (s) => String(s || "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const fileName = (a) => short(a.replace(/["']/g, "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "", 60);

  // looked up only when the request is ONE command (no ; | & > ` $( ), otherwise the first word would hide the rest
  const COMMANDS = [
    [/^git commit\b/i, "save a code change (git commit)"],
    [/^git push\b/i, "send code to the server (git push)"],
    [/^git merge\b/i, "combine code changes (git merge)"],
    [/^git (pull|fetch|clone)\b/i, "download code (git)"],
    [/^(npm|pnpm|yarn) (i|install|ci|add)\b|^(pip3? install|winget install|choco install)\b/i, "install software"],
    [/^(npm (test|run)|pytest|node --test)\b/i, "run the project's tests or scripts"],
    [/^(ssh|scp|sftp)\b/i, "connect to another computer"],
    [/^(curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)\b/i, "contact a website or online service"],
    [/^(python3?|py|node|pwsh|powershell)(\.exe)?\b/i, "run a program script"],
    [/^(mkdir|md|new-item)\b/i, "create a new file or folder"],
    [/^(cp|copy|copy-item|robocopy|rsync)\b/i, "copy files"],
    [/^(mv|move|move-item|ren|rename-item)\b/i, "move or rename files"],
    [/^(schtasks|register-scheduledtask|start-scheduledtask)\b/i, "change or run a scheduled task"],
  ];

  function wants(tool, action, risk) {
    const t = tool.toLowerCase(), a = action;
    if (t === "bash" || t === "powershell") {
      if (risk === "destructive") return "run a command that can delete or overwrite something, or stop a program";
      if (risk === "read") return "run a command that only looks and changes nothing";
      const hit = !/[;|&<>`]|\$\(/.test(a) && COMMANDS.find(([re]) => re.test(a));
      return hit ? "run a command to " + hit[1] : "run a command on this PC that may change files or settings";
    }
    const f = fileName(a);
    if (t === "edit" || t === "multiedit" || t === "notebookedit") return f ? "change the file “" + f + "”" : "change a file";
    if (t === "write") return f ? "create or replace the file “" + f + "”" : "create or replace a file";
    if (t === "read" || t === "glob" || t === "grep") return "read files on this PC";
    if (t === "webfetch") { const m = /https?:\/\/([^/\s"')]+)/i.exec(a); return m ? "open a web page on " + short(m[1].split("@").pop(), 60) : "open a web page"; }
    if (t === "websearch") return "search the web";
    if (t === "sendmessage") return "send a message to another agent";
    if (t === "agent" || t === "task" || t === "workflow") return "start helper agents (this uses extra budget)";
    const mcp = /^mcp__(.+?)__(.+)$/i.exec(tool);
    const what = mcp ? "the “" + short(mcp[1].replace(/[_-]+/g, " "), 40) + "” connection (" + short(mcp[2].replace(/[_-]+/g, " "), 40) + ")" : "the tool “" + short(tool, 40) + "”";
    return "use " + what + (risk === "destructive" ? ", which can delete or remove something" : "");
  }

  // item: a row from approvalsPopup.buildItems ({ name, tool, action, risk })
  function plain(item) {
    const it = item || {}, who = short(clean(it.name), 60) || "An agent", tool = clean(it.tool), action = clean(it.action);
    if (!tool) return who + " is waiting for your permission. The exact request is below. Allow it?";
    return who + " wants to " + wants(tool, action, it.risk) + ". Allow it?";
  }

  if (typeof module === "object" && module.exports) module.exports = { plain };
  else root.ApprovalPlain = { plain };
})(typeof window === "object" ? window : this);
