// IRIS HELD-REPLY THYRA CARDS (v1.196.0, Security, 2026-12-12; Iddo 11 Dec: "this should be posted for me on Thyra").
// A reply an auto-sending agent composed after the peer's hourly cap was used up is held (pending-sends, held:"cap"). Each such reply gets ONE THYRA ask card
// (shared_state\open_questions\<id>.json, agent "IRIS") with Approve / Discard / "Approve and raise cap to N", showing "17 of 20 this hour".
//
// RULES (read before changing):
//  1. Only the owner's trusted click acts (main.js dock-ask-answer, isApprovalsSender). Nothing here runs on a timer except WRITING and WITHDRAWING cards.
//  2. The card file is writable by any agent, so a click is acted on only when the card's question + context equal what THIS code builds from the REAL pending
//     send right now (cardFor); a forged or edited card, or one whose send is gone, is refused. Approving goes through svc.approveSend (the normal IRIS path).
//  3. The cap is raised only by the third button, only upwards, at most 100, through svc.raiseAutoPerHour (audited). Discard = svc.rejectSend.
//  4. At most MAX_OPEN cards are open at once (THYRA's per-agent rule); further held replies get theirs when a slot frees up, and the first card says "+N more".
//  5. A held reply approved or discarded elsewhere (Links tab) has its card withdrawn (moved to answered\ with resolved_by "iris-held-auto").
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const USAGE_RX = /\((\d+) of (\d+) this hour\)\. Send it\?/, USAGE_STRIP = /\(\d+ of \d+ this hour\)\. Send it\?/;
const AGENT = "IRIS", MAX_OPEN = 5, RAISE_STEP = 10, ID_RX = /^[\w-]+$/;
const L_APPROVE = "Approve", L_DISCARD = "Discard";
const raiseLabel = (n) => `Approve and raise cap to ${n}`;
const clip = (t, n) => { const s = String(t == null ? "" : t).replace(/[()]/g, "|").replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]+/g, " ").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// What the card says, built only from the pending item + the usage numbers. Deterministic so a click can re-derive it.
// info = { peerName, used, cap, held (how many cap-held replies wait now) }. Question <= 500 chars, one "?", as THYRA's writer rules want.
function cardFor(item, info) {
  const next = Math.min(100, info.cap + RAISE_STEP);
  const quick = [L_APPROVE, L_DISCARD];
  if (next > info.cap) quick.push(raiseLabel(next));
  const used = Math.min(info.used, info.cap);
  const question = `IRIS held a reply to ${clip(info.peerName, 40)} (${used} of ${info.cap} this hour). Send it? "${clip(item.env.text, 240)}"`;
  const more = info.held > 1 ? `${info.held - 1} more held repl${info.held - 1 === 1 ? "y" : "ies"} waiting. ` : "";
  const context = `${more}Approve sends this one now. Discard drops it. The last button also lets agents send up to ${next} an hour from now on. Also in the Links tab.`;
  return { question, context, quick };
}

function idNow(now) { const d = new Date(now), p = (n, w) => String(n).padStart(w || 2, "0"); return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${crypto.randomBytes(2).toString("hex")}`; }
function readAsk(file) { try { return JSON.parse(fs.readFileSync(file, "utf-8").replace(/^﻿/, "")); } catch (e) { return null; } }
function writeAtomic(file, obj) { const tmp = file + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(obj, null, 1)); fs.renameSync(tmp, file); }
function archive(dir, id, patch) {
  if (!ID_RX.test(String(id))) throw new Error("bad id");
  const src = path.join(dir, id + ".json"), d = readAsk(src);
  try { fs.mkdirSync(path.join(dir, "answered"), { recursive: true }); } catch (e) { /* exists */ }
  if (d && patch) writeAtomic(src, Object.assign(d, patch));
  fs.renameSync(src, path.join(dir, "answered", id + ".json"));
}
function ourCards(dir) {
  const out = []; let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of names) {
    if (!/^[\w.-]+\.json$/.test(f)) continue;
    const d = readAsk(path.join(dir, f));
    // the id must be the file's own name (never a value from the body: archive() builds a path from it)
    if (d && typeof d.id === "string" && ID_RX.test(d.id) && f === d.id + ".json" && d.agent === AGENT && d.iris_held && typeof d.iris_held.sendId === "string") out.push(d);
  }
  return out;
}

// Bring the open cards in line with the pending held replies. svc = IrisService (status().pendingSends, pendingSends, autoUsage, peers). Returns { created, withdrawn }.
function sync(dir, svc, now) {
  const t = now || Date.now(), res = { created: 0, withdrawn: 0 };
  if (!dir) return res;
  try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { return res; }
  const held = svc.pendingSends.filter((p) => p.held === "cap" && p.env && ID_RX.test(String(p.env.id)));
  const cards = ourCards(dir), byId = new Map(held.map((p) => [p.env.id, p]));
  for (const c of cards) {
    if (!byId.has(c.iris_held.sendId)) { try { archive(dir, c.id, { resolved_by: "iris-held-auto", resolved_at: new Date(t).toISOString() }); res.withdrawn++; } catch (e) { /* retried next sync */ } }
  }
  const genuine = (c) => {
    const p = byId.get(c.iris_held.sendId); if (!p) return false;
    const m = USAGE_RX.exec(String(c.question)); if (!m || +m[2] !== svc.autoPerHour()) return false;
    const peer = svc._peer ? svc._peer(p.peerId) : null, f = cardFor(p, { peerName: (peer && peer.name) || p.peerId, used: +m[1], cap: +m[2], held: 0 });
    const strip = (x) => String(x || "").replace(/^\d+ more held repl(?:y|ies) waiting\. /, "");
    return f.question.replace(USAGE_STRIP, "()") === String(c.question).replace(USAGE_STRIP, "()") && JSON.stringify(f.quick) === JSON.stringify(c.quick) && strip(f.context) === strip(c.context);
  };
  const have = new Set(cards.filter(genuine).map((c) => c.iris_held.sendId));
  // a card that points at a held reply but is not what IRIS would write (forged or stale after a cap change) is withdrawn so the real one can take its place
  for (const c of cards) if (byId.has(c.iris_held.sendId) && !genuine(c)) { try { archive(dir, c.id, { resolved_by: "iris-held-auto", resolved_at: new Date(t).toISOString() }); res.withdrawn++; } catch (e) { /* next sync */ } }
  const stale = (c) => { const m = USAGE_RX.exec(String(c.question)); return !!m && +m[2] !== svc.autoPerHour(); };   // made under an older cap: IRIS rewrites it
  for (const k of Object.keys(svc.state.heldCarded || {})) if (!have.has(k) && cards.some((c) => c.iris_held.sendId === k && stale(c))) delete svc.state.heldCarded[k];
  let open = have.size;
  const carded = svc.state.heldCarded = svc.state.heldCarded || {};
  for (const k of Object.keys(carded)) if (!byId.has(k)) delete carded[k];
  for (const p of held) {
    if (open >= MAX_OPEN) break;
    if (have.has(p.env.id) || carded[p.env.id]) continue;   // a card made once is never remade (a dismissed/swept card must not come back every minute)
    const peer = svc._peer ? svc._peer(p.peerId) : null, u = svc.autoUsage(p.peerId);
    const c = cardFor(p, { peerName: (peer && peer.name) || p.peerId, used: u.used, cap: u.cap, held: held.length });
    const id = idNow(t + res.created * 1000);
    try {
      writeAtomic(path.join(dir, id + ".json"), { id, agent: AGENT, question: c.question, context: c.context, quick: c.quick, merav: false, default: "", created: new Date(t).toISOString(), kind: "ask", iris_held: { sendId: p.env.id, peerId: p.peerId } });
      carded[p.env.id] = t; res.created++; open++;
    } catch (e) { /* retried next sync */ }
  }
  if (res.created) { try { svc._save(); } catch (e) { /* in memory anyway */ } }
  return res;
}

// The owner clicked `label` on card `id`. req = { id, label, shown } as the dock drew it. deps = { dir, svc, check(request, current) -> {ok,error?} (dockAsks.checkAnswer), now }.
function answer(deps, req) {
  const dir = deps.dir, id = String(req && req.id || "");
  if (!ID_RX.test(id)) return { ok: false, error: "bad question id" };
  const cur = readAsk(path.join(dir, id + ".json"));
  if (!cur || cur.id !== id) return { ok: false, error: "that question is already answered or withdrawn" };
  if (cur.agent !== AGENT || !cur.iris_held) return { ok: false, error: "not an IRIS held-reply card" };
  const chk = deps.check({ id, label: req.label, shown: req.shown }, cur);
  if (!chk.ok) return { ok: false, error: chk.error };
  const svc = deps.svc, sendId = cur.iris_held && cur.iris_held.sendId;
  const item = svc.pendingSends.find((p) => p.env && p.env.id === sendId && p.held === "cap");
  if (!item) { try { archive(dir, id, { resolved_by: "iris-held-auto", resolved_at: new Date().toISOString() }); } catch (e) { /* ignore */ } return { ok: false, error: "that reply is no longer held (sent or discarded in the Links tab)" }; }
  // rule 2: the file must say exactly what the real pending send would make it say, with the numbers the card was made with
  const m = USAGE_RX.exec(String(cur.question)), live = svc.autoPerHour();
  const cap0 = m ? +m[2] : 0, used0 = m ? Math.min(+m[1], live) : 0;   // the cap must be the LIVE one (a forged "5 of 99" is refused); used is only informational
  if (cap0 !== live) return { ok: false, error: "the card does not match the held reply (the cap changed); it was not acted on" };
  const peer = svc._peer ? svc._peer(item.peerId) : null;
  const first = cardFor(item, { peerName: (peer && peer.name) || item.peerId, used: used0, cap: cap0, held: 0 });
  const stem = (q) => String(q).replace(USAGE_STRIP, "()");
  const sameQ = stem(first.question) === stem(cur.question) && JSON.stringify(first.quick) === JSON.stringify(cur.quick) ;
  const strip = (c) => String(c || "").replace(/^\d+ more held repl(?:y|ies) waiting\. /, "");
  const ctxOk = strip(cur.context) === strip(first.context);
  if (!sameQ || !ctxOk) return { ok: false, error: "the card does not match the held reply; it was not acted on" };
  const label = String(req.label);
  let r;
  if (label === L_DISCARD) r = svc.rejectSend(sendId);
  else if (label === L_APPROVE) r = svc.approveSend(sendId);
  else {
    const m2 = /^Approve and raise cap to (\d+)$/.exec(label);
    if (!m2) return { ok: false, error: "unknown answer" };
    const target = Math.min(100, +m2[1]);
    if (target !== Math.min(100, live + RAISE_STEP) || target <= live) return { ok: false, error: "the raise does not match the live cap" };
    { const rr = svc.raiseAutoPerHour(target); if (!rr.ok) return { ok: false, error: "could not raise the cap: " + rr.reason }; }
    r = svc.approveSend(sendId);
  }
  if (!r || !r.ok) return { ok: false, error: "IRIS refused: " + (r && r.reason || "unknown") };
  try { archive(dir, id, { answer: label, answered_by: "owner-click", answered_at: new Date().toISOString(), via: "thyra-button", resolved_by: "iris-held" }); } catch (e) { /* the action is done; sync will tidy */ }
  return { ok: true };
}

module.exports = { AGENT, MAX_OPEN, RAISE_STEP, cardFor, sync, answer, ourCards, raiseLabel };
