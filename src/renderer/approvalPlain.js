// PLAIN WORDS on an approval card (Iddo, 25 Dec 2026): say what the agent wants in everyday language, with a question.
// DISPLAY ONLY, rule based. The exact request stays on the card; nothing here decides, orders, hides or signs anything.
// When unsure it says so: a vague true sentence beats a specific wrong one.
/* global module */
"use strict";
(function (root) {
  // names and paths come from the agent: no control or direction characters, and short
  const clean = (s) => String(s || "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g, " ").replace(/\s+/g, " ").trim();
  const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  // keep both ends of a long name, so the extension is never cut off
  const middle = (s) => (s.length > 60 ? s.slice(0, 35) + "…" + s.slice(-24) : s);
  const fileName = (a) => middle(a.replace(/["']/g, "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || "");
  const CUT_AT = 300;   // the daemon may cut a request here: the end is then unknown

  // the site really contacted (not what stands after ?@ or #@); a long one is cut on the LEFT, the owner of a name is at its end
  function host(a) {
    const m = /https?:\/\/\S+/i.exec(a);   // everything up to a space: URL() decides where the host is
    try { const h = m ? new URL(m[0].replace(/["'<>)\]]+$/, "")).hostname : ""; return h.length > 60 ? "…" + h.slice(-59) : h; } catch (e) { return ""; }
  }
  // The first word(s), quoted as they are. NEVER turned into a claim of what the command does: line breaks may be folded
  // into spaces, so anything can follow "git commit".
  function start(a) {
    const m = /^([A-Za-z][\w.-]{0,30})(?: ([a-z][a-z-]{0,20})(?![^ ]))?/.exec(a);
    return m ? " It starts with “" + m[1] + (m[2] ? " " + m[2] : "") + "”." : "";
  }

  // returns [what it wants, an extra sentence]
  function wants(tool, action, risk, cut) {
    const t = tool.toLowerCase(), a = action;
    if (t === "bash" || t === "powershell") {
      if (risk === "destructive") return ["run a command that can delete or overwrite something, or stop a program", ""];
      if (risk === "read" && !cut) return ["run a command that only looks and changes nothing", ""];
      const hidden = /\b(powershell|pwsh)(\.exe)?\b.*\s-(e|ec|en|enc|encodedcommand)\s+[A-Za-z0-9+/=]{16,}/i.test(a) ? " Part of it is encoded, so it cannot be read here." : "";
      return ["run a command that may change files or settings, or send data out", start(a) + hidden];
    }
    const f = cut ? "" : fileName(a);
    if (t === "edit" || t === "multiedit" || t === "notebookedit") return [f ? "change the file “" + f + "”" : "change a file", ""];
    if (t === "write") return [f ? "create or replace the file “" + f + "”" : "create or replace a file", ""];
    if (t === "read" || t === "glob" || t === "grep") return ["read files on this PC", ""];
    if (t === "webfetch") { const h = cut ? "" : host(a); return [h ? "open a web page on " + h : "open a web page", ""]; }
    if (t === "websearch") return ["search the web", ""];
    if (t === "sendmessage") return ["send a message to another agent", ""];
    if (t === "agent" || t === "task" || t === "workflow") return ["start helper agents (this uses extra budget)", ""];
    const mcp = /^mcp__(.+?)__(.+)$/i.exec(tool);
    const what = mcp ? "the “" + short(mcp[1].replace(/[_-]+/g, " "), 40) + "” connection (" + short(mcp[2].replace(/[_-]+/g, " "), 40) + ")" : "the tool “" + short(tool, 40) + "”";
    return ["use " + what + (risk === "destructive" ? ", which can delete or remove something" : ""), ""];
  }

  // item: a row from approvalsPopup.buildItems ({ name, tool, action, risk })
  function plain(item) {
    const it = item || {}, who = short(clean(it.name), 60) || "An agent", tool = clean(it.tool), action = clean(it.action);
    if (!tool) return who + " is waiting for your permission. The exact request is below. Allow it?";
    const cut = String(it.needs || "").length >= CUT_AT || action.length >= CUT_AT - 20;
    const w = wants(tool, action, it.risk, cut);
    return who + " wants to " + w[0] + "." + w[1] + (cut ? " The request is cut off, so its end is unknown." : "") + " Allow it?";
  }

  if (typeof module === "object" && module.exports) module.exports = { plain };
  else root.ApprovalPlain = { plain };
})(typeof window === "object" ? window : this);
