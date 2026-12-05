// REPLY ACK (v1.180.0): did the agent act on a note Iddo sent from My Research / Recommendations / How to improve?
// A pending note carries a line "<!-- reply-id: rw-YYYYMMDDHHMM-xxxxxx -->". The agent (shared_tools\reply_ack.py, or by hand) adds under it
//   "> READ <date> by <agent>"   and later   "> ANSWERED <date> by <agent>: <what was done>".
// Everything here is pure: text in, state out. The state is shown beside the sent message in the UI instead of "waiting for reply".
"use strict";
const crypto = require("crypto");

const ID_RX = /^rw-\d{12}-[0-9a-f]{6}$/;
const MARK_RX = /<!--\s*reply-id:\s*(rw-\d{12}-[0-9a-f]{6})\s*-->/;
const HDR_RX = /^## /m;

function makeId(ms, agent, fid, text) {
  const d = new Date(ms), p = (x) => String(x).padStart(2, "0");
  const stamp = d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes());
  const h = crypto.createHash("sha1").update([agent, fid, text].join("\u0001")).digest("hex").slice(0, 6);
  return "rw-" + stamp + "-" + h;
}
const markerLine = (id) => "<!-- reply-id: " + id + " -->";

// split a notes file into "## ..." blocks: [{start, end, head, body}]
function blocks(text) {
  const t = String(text || ""), out = []; let last = null;
  for (const m of t.matchAll(/^## .*$/gm)) { if (last) last.end = m.index; last = { start: m.index, end: t.length, head: m[0] }; out.push(last); }
  out.forEach((b) => { b.body = t.slice(b.start, b.end); });
  return out;
}
function stateOfBody(body) {
  // upper case + a date: a quoted "> Read the PDF" line inside the owner's own text never counts
  const ans = body.match(/^>[ \t]*ANSWERED[ \t]+(\d{4}-\d{2}-\d{2}.*)$/m), rd = body.match(/^>[ \t]*READ[ \t]+(\d{4}-\d{2}-\d{2}.*)$/m);
  if (ans) return { state: "answered", detail: ans[1].trim().slice(0, 300) };
  if (rd) return { state: "read", detail: rd[1].trim().slice(0, 120) };
  return { state: "unread", detail: "" };
}
// state of the note with this id in the file text; {state:"missing"} when the block is gone
function ackFor(fileText, id) {
  if (!ID_RX.test(String(id))) return { state: "missing", detail: "" };
  for (const b of blocks(fileText)) { const m = b.body.match(MARK_RX); if (m && m[1] === id) return stateOfBody(b.body); }
  return { state: "missing", detail: "" };
}
// every note from the owner that is not answered yet (with or without an id), for the watcher / audit
function unanswered(fileText, ownerRx) {
  const rx = ownerRx || /from Iddo|via My Research|via My Recommendations|via THYRA/i;
  const out = [];
  for (const b of blocks(fileText)) {
    if (!rx.test(b.head)) continue;
    const s = stateOfBody(b.body); if (s.state === "answered") continue;
    const m = b.body.match(MARK_RX), d = b.head.match(/^## (\d{4}-\d{2}-\d{2})(?: (\d{2}:\d{2}))?/);
    out.push({ id: m ? m[1] : null, head: b.head.slice(3, 160), state: s.state, date: d ? d[1] + (d[2] ? " " + d[2] : "") : "" });
  }
  return out;
}
module.exports = { makeId, markerLine, ackFor, unanswered, blocks, stateOfBody, ID_RX, MARK_RX };
