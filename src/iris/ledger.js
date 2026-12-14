"use strict";
// IRIS outbox ledger (v1.200.0): one json line per message an agent sends to a linked peer, NO message content.
// Append-only event log: a "sent" line, then update lines {id, status} with status delivered | queued | pending | refused
// (queued / pending = the app took it and retries or waits for approval itself: the checker never resends those).
// The text of a message that did NOT reach the app is kept one file per id in <ledger dir>\ledger_pending\<id>.txt,
// only until it is delivered (one file per id: concurrent sends cannot overwrite each other).
const fs = require("fs");
const path = require("path");

function defaultPath() {
  return path.resolve(__dirname, "..", "..", "..", "shared_state", "iris_ledger", "ledger.jsonl");
}
function ledgerPath() { return process.env.IRIS_LEDGER_PATH || defaultPath(); }
function pendingDir(lp) { return path.join(path.dirname(lp || ledgerPath()), "ledger_pending"); }
function safeId(id) { return String(id).replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80); }
function pendingFile(lp, id) { return path.join(pendingDir(lp), safeId(id) + ".txt"); }

// Hide token-like strings and "key/token/password/secret = value" in the stored subject.
function mask(t) {
  return String(t)
    .replace(/\b[A-Za-z0-9_\-]{20,}\b/g, "[hidden]")
    .replace(/\b\w*(key|token|password|secret)\w*\s*[:=]\s*\S+/gi, (m, k) => k.toLowerCase() + "=[hidden]");
}
// "From Security: hello" -> {agent:"Security", subject:"hello"}; no prefix -> agent = fallback or "unknown"
function parse(text, fallbackAgent) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const m = /^From\s+([^:]{1,60}?)\s*:\s*(.*)$/i.exec(t);
  return m ? { agent: m[1].trim(), subject: mask(m[2]).slice(0, 60) } : { agent: fallbackAgent || "unknown", subject: mask(t).slice(0, 60) };
}
function append(lp, rec) {
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  fs.appendFileSync(lp, JSON.stringify(rec) + "\n", "utf8");
}
function readPending(lp) {
  const out = {};
  try {
    for (const f of fs.readdirSync(pendingDir(lp))) {
      if (!f.endsWith(".txt")) continue;
      try { out[f.slice(0, -4)] = fs.readFileSync(path.join(pendingDir(lp), f), "utf8"); } catch (e) {}
    }
  } catch (e) {}
  return out;
}
function setPending(lp, id, text) {
  if (text === null) { try { fs.unlinkSync(pendingFile(lp, id)); } catch (e) {} try { fs.rmdirSync(pendingDir(lp)); } catch (e) {} return; }
  fs.mkdirSync(pendingDir(lp), { recursive: true });
  fs.writeFileSync(pendingFile(lp, id), String(text), "utf8");
}

// Secret-looking text. strict=true (drop the text, never resend): the gateway filter, a short JWT, or keyword + (is|:|=)? + a value that has a digit.
// strict=false (only hides the 60-char ledger subject): any keyword followed by a word, so ordinary sentences are never dropped by it.
function looksSecret(text, strict) {
  const t = String(text || "");
  if (!t) return false;
  try { if (require("./gateway").findSecret(t)) return true; } catch (e) {}
  if (/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/.test(t)) return true;  // JWT, even a short one
  const kw = "(bearer|passw(or)?d|pwd|passcode|pin(\\s*code)?|token|secret|api[\\s_-]?key)";
  return new RegExp("\\b" + kw + "\\b\\s*(is|[:=])?\\s*" + (strict ? "\\S*\\d\\S*" : "\\S{3,}"), "i").test(t);
}
// Record a send. opts: {id, peer, text, state, fromAgent, resendOf, path, now}.
// state: "delivered" | "queued" | "pending" | "refused" | "undelivered" (never reached the app). Returns the ledger id.
function recordSend(opts) {
  const lp = opts.path || ledgerPath();
  const now = (opts.now || new Date()).toISOString();
  const state = opts.state || (opts.delivered ? "delivered" : opts.refused ? "refused" : "undelivered");
  let id = opts.id;
  if (opts.resendOf) {                       // the checker resent an old message: update that entry, do not create a new one
    id = opts.resendOf;
    append(lp, { id, ts: now, status: state === "undelivered" ? "sent" : state, resent: true, iris_id: opts.id || null });
  } else {
    const p = parse(opts.text, opts.fromAgent);
    // 1.200.6: a refused send, or text the secret filter recognises, never leaves even its first 60 chars in the (synced) ledger.
    const hide = state === "refused" || looksSecret(opts.text, false);
    if (hide) p.subject = "[hidden]";
    append(lp, { id, ts: now, from: p.agent, peer: String(opts.peer || ""), subject: p.subject, status: "sent" });
    if (state !== "undelivered") append(lp, { id, ts: now, status: state });
  }
  setPending(lp, id, state === "undelivered" && opts.text ? String(opts.text) : null);
  return id;
}

module.exports = { looksSecret, ledgerPath, pendingDir, pendingFile, parse, mask, recordSend, readPending };
