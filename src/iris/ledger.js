"use strict";
// IRIS outbox ledger (v1.200.0): one json line per message an agent sends to a linked peer, NO message content.
// Append-only event log: a "sent" line, then update lines {id, status:"delivered"} (folded by the Python checker).
// The text of a message that was NOT delivered is kept in ledger_pending_text.json beside the ledger, only until delivered.
const fs = require("fs");
const path = require("path");

function defaultPath() {
  return path.resolve(__dirname, "..", "..", "..", "shared_state", "iris_ledger", "ledger.jsonl");
}
function ledgerPath() { return process.env.IRIS_LEDGER_PATH || defaultPath(); }
function pendingPath(lp) { return path.join(path.dirname(lp || ledgerPath()), "ledger_pending_text.json"); }

// "From Security: hello" -> {agent:"Security", subject:"hello"}; no prefix -> agent "unknown"
function mask(t) { return String(t).replace(/[A-Za-z0-9_\-]{20,}/g, "[hidden]").replace(/(key|token|password|secret)\s*[:=]\s*\S+/gi, "$1=[hidden]"); }
function parse(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  const m = /^From\s+([^:]{1,60}?)\s*:\s*(.*)$/i.exec(t);
  return m ? { agent: m[1].trim(), subject: mask(m[2]).slice(0, 60) } : { agent: "unknown", subject: mask(t).slice(0, 60) };
}
function append(lp, rec) {
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  fs.appendFileSync(lp, JSON.stringify(rec) + "\n", "utf8");
}
function readPending(lp) {
  try { const d = JSON.parse(fs.readFileSync(pendingPath(lp), "utf8")); return d && typeof d === "object" ? d : {}; } catch (e) { return {}; }
}
function writePending(lp, d) {
  const p = pendingPath(lp);
  if (!Object.keys(d).length) { try { fs.unlinkSync(p); } catch (e) {} return; }
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(d), "utf8");
}

// Record a send. opts: {id, peer, text, delivered, resendOf, path, now}. Returns the ledger id.
function recordSend(opts) {
  const lp = opts.path || ledgerPath();
  const now = (opts.now || new Date()).toISOString();
  const pend = readPending(lp);
  let id = opts.id;
  if (opts.resendOf) {                       // the checker resent an old message: update that entry, do not create a new one
    id = opts.resendOf;
    append(lp, { id, ts: now, status: opts.delivered ? "delivered" : "sent", resent: true, iris_id: opts.id || null });
  } else {
    const p = parse(opts.text);
    append(lp, { id, ts: now, from: p.agent, peer: String(opts.peer || ""), subject: p.subject, status: "sent" });
    if (opts.delivered) append(lp, { id, ts: now, status: "delivered" });
  }
  if (opts.delivered || opts.refused) delete pend[id]; else pend[id] = String(opts.text || "");
  writePending(lp, pend);
  return id;
}

module.exports = { ledgerPath, pendingPath, parse, recordSend, readPending };
