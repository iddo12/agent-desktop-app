// RISK TAG on a waiting permission prompt: "read" | "write" | "destructive". A HINT for the owner, never a permission decision:
// nothing may approve, deny, order or hide a request because of it.
// The costly mistake is calling something harmless when it is not, so "read" is given only to what is clearly read-only
// (a short allow list), anything unknown is "write", and a match on a destructive pattern wins over everything.
"use strict";

const TAGS = ["read", "write", "destructive"];

const READ_TOOLS = new Set(["read", "glob", "grep", "ls", "notebookread", "websearch", "toolsearch", "listagents",
  "listmcpresourcestool", "readmcpresourcetool", "taskget", "tasklist"]);
const SHELL_TOOLS = new Set(["bash", "powershell"]);

// Looked for anywhere in a shell command (also inside quotes, after pipes, behind ssh ...): over-warning is fine.
const DESTRUCTIVE = [
  /(^|[^\w-])(rm|rmdir|rd|del|erase|shred|mkfs(\.\w+)?|diskpart)(\.exe)?(?![\w-])/i,
  /(^|[^\w-])(remove-item|ri|clear-content|clear-recyclebin|format-volume|clear-disk|remove-partition|uninstall-\w+|remove-\w+)(?![\w-])/i,
  /(^|[^\w-])format(\.com)?\s+[a-z]:/i,
  /\bgit\b[^\n]*\b(reset\s+--hard|clean\s+-\w*f|push\b[^\n]*(\s--force(-with-lease)?\b|\s-f\b|\s--delete\b|\s\+\S)|branch\s+-D\b|checkout\s+(--\s|\.)|restore\s|stash\s+(drop|clear)|filter-branch|update-ref\s+-d)/i,
  /\b(drop\s+(table|database|schema)|truncate\s+table|delete\s+from)\b/i,
  /\bfind\b[^\n]*\s-delete\b/i,
  /\brobocopy\b[^\n]*\s\/(mir|purge|move)\b/i,
  /\brsync\b[^\n]*\s--(delete|remove-source-files)\b/i,
  /(^|[^\w-])dd\s+[^\n]*\bof=/i,
  /\breg(\.exe)?\s+delete\b/i,
  /\.(delete|delete_file|rmtree|unlink|rmsync|unlinksync)\s*\(|\brmtree\b|\bos\.remove\s*\(/i,
  /\bgit\b[^\n]*\bpush\b[^\n]*(\s--mirror\b|\s:\S)/i,
  /(^|[^\w-])(kill|pkill|taskkill|stop-process|stop-computer|restart-computer|shutdown)(\.exe)?(?![\w-])/i,
  /\bschtasks\b[^\n]*\s\/delete\b/i,
  /\bcurl\b[^\n]*\s(-X\s*|--request[\s=]+)["']?delete\b/i,
  /\b(npm|pnpm|yarn|pip|pip3|winget|choco)\b[^\n]*\s(uninstall|remove)\b/i,
  /\bwp\b[^\n]*\b(delete|db\s+reset)\b/i,
];
// MCP and other named tools
const DESTRUCTIVE_TOOL = /(^|_)(delete|remove|drop|purge|destroy|wipe|trash|uninstall)(_|$)/i;

// A shell command is "read" only in one very narrow form: a look-only command followed by nothing but known harmless flags.
// Why so narrow: the request text we get is the daemon's one-line summary. Line breaks may already be folded into spaces
// ("ls\ntouch x" arrives as "ls touch x"), so any bare word could be a second command; and quotes, "=" or shortened
// options can hide a writing flag from a deny list. So: no file names, no quotes, no values.
const READ_COMMAND = /^(ls|dir|pwd|get-location|get-childitem|get-process|git (status|log|diff|show))( (-[alhRt1]+|--oneline|--stat|--short|--porcelain|--all|--name-only|--cached|--staged))*$/i;
// approvalScreen.js: the daemon may cut a request at 300 characters ("approve PowerShell: " included): the end is then unknown
const MAX_READ_ACTION = 260;

function riskTag(tool, action) {
  const t = String(tool || "").trim().toLowerCase();
  const a = String(action || "").trim();
  if (SHELL_TOOLS.has(t)) {
    if (DESTRUCTIVE.some((re) => re.test(a))) return "destructive";
    if (a.length < MAX_READ_ACTION && READ_COMMAND.test(a)) return "read";
    return "write";
  }
  if (DESTRUCTIVE_TOOL.test(t)) return "destructive";
  if (READ_TOOLS.has(t)) return "read";
  return "write";
}

module.exports = { riskTag, TAGS };
