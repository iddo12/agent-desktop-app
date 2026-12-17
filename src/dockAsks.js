// THYRA DOCK "QUESTIONS FOR YOU" (v1.154.0, Security, 2026-11-05). The asks that agents register with shared_tools\ask_iddo.py (one .json per question in
// shared_state\open_questions) shown under the permission prompts in the THYRA dock window, so the owner has ONE box for everything that waits on him.
// Pure logic only (list, filter, check); main.js wires the IPC, src/renderer/thyra-asks.js draws it.
//
// RULES (read before changing):
//  1. A click delivers through the SAME path as the inline cards in answer-once.js: the label is typed into the ASKING agent's chat as the owner's own
//     message, sealed (sealedAnswers, via "button", bound to the question that was SHOWN), then the file moves to answered\. Nothing is invented here.
//  2. Before anything is sent, main re-reads the ask FILE and refuses if it is missing (answered/withdrawn), differs from what was drawn (question, agent,
//     quick answers, context, merav, created) or the label is not one of ITS quick answers. The dock's own copy is never trusted.
//  3. Only the owner's real (isTrusted) click reaches this; nothing is answered on a timer, and an ask with no quick answers has no button at all.
"use strict";
const fs = require("fs"), path = require("path");
const AA = require("./askAttachments");   // v1.156.0 clickable links / image thumbnails on an ask
const AT = require("./renderer/also-to");    // v1.194.2 the ONE also_to rule (shared with answer-once.js and the seal gate)

const RECENT_MS = 3 * 24 * 3600 * 1000, MAX_ROWS = 1000, ID_RX = /^[\w-]+$/;

// 2026-10-14T00:13:22+03:00 -> ms; falls back to the id (YYYYMMDD-HHMMSS-xxxx, local time) when "created" is missing or unreadable; 0 when neither works
function createdMs(ask) {
  const t = Date.parse(String(ask && ask.created || ""));
  if (isFinite(t)) return t;
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})/.exec(String(ask && ask.id || ""));
  if (m) { const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(); if (isFinite(d)) return d; }
  return 0;
}
function quickOf(ask) { return Array.isArray(ask && ask.quick) ? ask.quick : []; }   // as in the file: the seal compares it as written
// exactly the fields the seal binds (sealedAnswers shown-binding), normalised the way answer-once.js builds them
function shownOf(ask) {
  const o = { question: String(ask.question), agent: String(ask.agent), quick: quickOf(ask), context: String(ask.context || ""), merav: !!ask.merav, created: String(ask.created || "") };
  const att = AA.normalize(ask.attachments); if (att.length) o.attachments = att;   // only when present: an ask without attachments is shown/sealed exactly as before
  const al = AT.normalize(ask.also_to, o.agent); if (al.length) o.also_to = al;    // v1.194.2 the agents that also get the answer: shown, checked and sealed like the question
  return o;
}

// Reads every open ask in dir (same file rule as the "waiting for you" list). Newest first, capped.
function readAll(dir) {
  const out = []; let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return out; }
  for (const f of names) {
    if (!/^[\w.-]+\.json$/.test(f)) continue;
    try { const d = JSON.parse(fs.readFileSync(path.join(dir, f), "utf-8").replace(/^﻿/, "")); if (d && d.id && d.agent && d.question && ID_RX.test(String(d.id))) out.push(d); } catch (e) { /* half-written or bad file: skip */ }
  }
  out.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  return out.slice(0, MAX_ROWS);
}
// v1.200.2: the same list without blocking the main thread (the badge and dock-asks-list read every open ask; on a slow disk that froze the window for seconds).
// fs.promises is not served from syncGuard's cache, so what it returns is current.
async function inBatches(names, one) { for (let i = 0; i < names.length; i += 8) await Promise.all(names.slice(i, i + 8).map(one)); }
async function readAllAsync(dir) {
  const out = []; let names = [];
  try { names = await fs.promises.readdir(dir); } catch (e) { return out; }
  await inBatches(names.filter((f) => /^[\w.-]+\.json$/.test(f)), async (f) => {
    try { const d = JSON.parse((await fs.promises.readFile(path.join(dir, f), "utf-8")).replace(/^\uFEFF/, "")); if (d && d.id && d.agent && d.question && ID_RX.test(String(d.id))) out.push(d); } catch (e) { /* half-written or bad file: skipped, as in readAll */ }
  });
  out.sort((a, b) => String(b.id).localeCompare(String(a.id)));
  return out.slice(0, MAX_ROWS);
}
// One ask by id from its own file, or null (answered, withdrawn, unreadable).
// Read through a file descriptor ON PURPOSE: main.js installs src/syncGuard.js, whose readFileSync(path) may return a copy up to 10 s old (or older, refreshed in the
// background) for files under the agents folder, and an agent that edits or the owner who answers an ask elsewhere is written by ANOTHER process. The check that decides
// whether a click may be delivered must see the file as it is now; a numeric fd is never cached.
function readOne(dir, id) {
  if (!ID_RX.test(String(id || ""))) return null;
  let fd = null;
  try {
    fd = fs.openSync(path.join(dir, id + ".json"), "r");
    const d = JSON.parse(fs.readFileSync(fd, "utf-8").replace(/^﻿/, ""));
    return d && d.id === id && d.agent && d.question ? d : null;
  } catch (e) { return null; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } } }
}

// The rows the dock draws, newest first. older = created more than 3 days ago (hidden until the owner asks for them).
// opts.activityMs(agent) -> ms of the owner's last message to that agent (0 = none). maybeAnswered = he wrote to the agent after the ask was filed and has not said
// "still waiting" since (ask.still_waiting): such a row leaves the main list and the count, and the sweep archives it 24 h later. stale14 = no deadline and 14+ days old.
// A command the owner pastes into a (maybe elevated) shell must be exactly what he sees: printable ASCII plus newline/tab only, max 2000 chars.
// Anything else (bidi controls, zero-width, C0/C1 controls, non-ASCII look-alikes) => no box, and the card says why (security review 2026-12-13).
function cleanCommand(cmd, shell) {
  if (typeof cmd !== "string" || !cmd.trim() || (shell !== "ps" && shell !== "admin")) return { command: "", bad: false };
  const t = cmd.replace(/\r\n/g, "\n").replace(/\s+$/, "");   // a trailing newline would run the command the moment it is pasted (QA low 3)
  if (t.length > 2000 || /[^\x20-\x7E\n\t]/.test(t)) return { command: "", bad: true };
  return { command: t, bad: false };
}

function buildRows(asks, now, opts) {
  const o = opts || {};
  const rows = (asks || []).map((a) => {
    const t = createdMs(a), s = shownOf(a);
    const act = typeof o.activityMs === "function" ? (o.activityMs(s.agent) || 0) : 0, sw = Date.parse(String(a.still_waiting || "")) || 0;
    return { id: String(a.id), agent: s.agent, question: s.question, context: s.context, quick: s.quick, merav: s.merav, created: s.created, attachments: s.attachments || [], ageMs: t ? Math.max(0, now - t) : 0, older: !t || now - t > RECENT_MS, _t: t,
      kind: "ask", seq: Number.isInteger(a.seq) && a.seq > 0 ? a.seq : 0, recommend: typeof a.recommend === "string" && s.quick.indexOf(a.recommend) >= 0 ? a.recommend : "", blocks: a.blocks === true, blocksAgent: a.blocks === true && typeof a.blocks_agent === "string" ? a.blocks_agent.replace(/\s+/g, " ").trim().slice(0, 60) : "", command: cleanCommand(a.command, a.shell).command, commandBad: cleanCommand(a.command, a.shell).bad, shell: a.shell === "admin" ? "admin" : "ps", alsoTo: s.also_to || [], askedAt: typeof o.askedAt === "function" ? (Number(o.askedAt(String(a.id))) || 0) : 0, confirmedAt: Date.parse(String(a.confirmed_at || "")) || 0, confirmedBy: typeof a.confirmed_by === "string" ? a.confirmed_by.replace(/\s+/g, " ").trim().slice(0, 60) : "", maybeAnswered: !!(t && act > t && act > sw), stale14: !!(t && !a.deadline && now - t > 14 * 86400000) };
  });
  rows.sort((a, b) => b._t - a._t || (a.id < b.id ? 1 : -1));
  return rows.map((r) => { delete r._t; return r; });
}
function recentCount(rows) { return rows.filter((r) => !r.older).length; }   // maybeAnswered is only a hint on the row (critic B2): it stays in the list and the count
// repaint key: asks, their wording and which are older (age does not count)
function listKey(rows) { return rows.map((r) => [r.id, r.older ? 1 : 0, r.quick.join("\u0001"), r.seq, r.recommend, r.blocks ? 1 : 0, r.blocksAgent || "", r.command || "", r.shell || "", r.commandBad ? 1 : 0, r.askedAt || 0, r.confirmedAt || 0, (r.attachments || []).map((a) => a.type + a.ref).join("\u0002")].join("|")).join("\n"); }

// request = { id, label, shown } as the dock drew it; current = the ask file as read just now (or null).
function checkAnswer(request, current) {
  const r = request || {};
  if (typeof r.id !== "string" || !ID_RX.test(r.id)) return { ok: false, error: "bad question id" };
  if (typeof r.label !== "string" || !r.label) return { ok: false, error: "no answer chosen" };
  if (!current) return { ok: false, error: "that question is already answered or withdrawn" };
  if (!r.shown || typeof r.shown !== "object") return { ok: false, error: "no displayed question to check against" };
  const now = shownOf(current), sh = r.shown;
  const same = String(sh.question) === now.question && String(sh.agent) === now.agent && JSON.stringify(Array.isArray(sh.quick) ? sh.quick : null) === JSON.stringify(now.quick) &&
    String(sh.context || "") === now.context && !!sh.merav === now.merav && String(sh.created || "") === now.created && AA.sameList(sh.attachments, now.attachments) &&
    AT.same(sh.also_to, String(sh.agent), now.also_to, now.agent);
  if (!same) return { ok: false, error: "the question changed since it was shown" };
  if (now.quick.indexOf(r.label) < 0) return { ok: false, error: "not one of the question's quick answers" };
  return { ok: true, shown: now };
}
// v1.190.2 saved = not typed into the chat (the agent is live elsewhere) but written to its pending notes: the dock must say so
function delivered(d) { return d.saved ? { ok: true, saved: true, message: String(d.message || "Saved to the agent's notes") } : { ok: true }; }
// deps = { readOne(id)->ask|null, deliver({id,label,shown})->Promise<{ok,error?,retry?}> }. The one entry point main.js calls on a click.
async function answerFromDock(deps, request) {
  const r = request || {};
  const c = checkAnswer(r, typeof r.id === "string" ? deps.readOne(r.id) : null);
  if (!c.ok) return { ok: false, error: c.error };
  let d;
  try { d = await deps.deliver({ id: r.id, label: r.label, shown: c.shown }); } catch (e) { d = { ok: false, error: String(e && e.message || e).slice(0, 200) }; }
  return d && d.ok ? delivered(d) : { ok: false, error: String(d && d.error || "unknown error").slice(0, 200), retry: !!(d && d.retry) };
}

// "No longer needed": clears an ask WITHOUT sending anything and WITHOUT a seal (the file just moves to answered\, like `ask_iddo.py resolve`).
// Same re-read rules as an answer: the file must still exist and still be what the dock drew. deps = { readOne(id), resolve(id)->bool }.
function checkDismiss(request, current) {
  const r = request || {};
  if (typeof r.id !== "string" || !ID_RX.test(r.id)) return { ok: false, error: "bad question id" };
  if (!current) return { ok: false, error: "that question is already answered or withdrawn" };
  const c = checkAnswer({ id: r.id, label: quickOf(current)[0] || "-", shown: r.shown }, current);
  if (!c.ok && !/quick answers/.test(c.error)) return c;    // a no-quick ask has no label to match; every other refusal stands
  return { ok: true };
}
function dismissFromDock(deps, request) {
  const r = request || {};
  const c = checkDismiss(r, typeof r.id === "string" ? deps.readOne(r.id) : null);
  if (!c.ok) return { ok: false, error: c.error };
  let done = false; try { done = !!deps.resolve(r.id); } catch (e) { done = false; }
  return done ? { ok: true } : { ok: false, error: "could not move the question file" };
}

// FREE-TEXT REPLY (v1.155.0): the owner types his own words to the asking agent from the dock. Same re-read rules as an answer (file still there and still what
// was drawn); the text may be anything (1..1000 chars, one line, no control characters). keep=true sends WITHOUT closing the ask (no seal: a seal is final).
const MAX_REPLY = 600;   // = the seal limit (sealedAnswers MAX_ANSWER), so every reply can be sealed (critic S1)
function cleanReply(t) { return String(t == null ? "" : t).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_REPLY); }
function checkReply(request, current) {
  const r = request || {};
  if (typeof r.id !== "string" || !ID_RX.test(r.id)) return { ok: false, error: "bad question id" };
  const text = cleanReply(r.text);
  if (!text) return { ok: false, error: "type something first" };
  if (/^[\/!#]/.test(text)) return { ok: false, error: "do not start with / ! or # (the agent would run it as a command): add a word first" };
  const c = checkAnswer({ id: r.id, label: quickOf(current || {})[0] || "-", shown: r.shown }, current);
  if (!c.ok && !/quick answers/.test(c.error)) return c;      // free text needs no quick answer; every other refusal stands
  return { ok: true, text, shown: shownOf(current) };
}
async function replyFromDock(deps, request) {
  const r = request || {};
  const c = checkReply(r, typeof r.id === "string" ? deps.readOne(r.id) : null);
  if (!c.ok) return { ok: false, error: c.error };
  let d;
  try { d = await deps.deliver({ id: r.id, text: c.text, keep: r.keep === true, shown: c.shown }); } catch (e) { d = { ok: false, error: String(e && e.message || e).slice(0, 200) }; }
  return d && d.ok ? delivered(d) : { ok: false, error: String(d && d.error || "unknown error").slice(0, 200), retry: !!(d && d.retry) };
}

// STILL WAITING / CLEARED AUTOMATICALLY (v1.155.0)
// keepWaiting: the owner says an ask flagged "maybe already answered" is still open: stamps ask.still_waiting (not part of the sealed binding) so it returns to the list.
// listCleared: asks the sweep archived in the last 7 days (answered\<id>.json with resolved_by "auto-sweep"), newest first, so he can see what vanished and Undo it.
// undoCleared: moves one back to the open folder, only if it really was auto-archived (never an owner answer, never a sealed one).
// read through an fd, never the syncGuard cache (see readOne)
function readJsonFd(p) { let fd = null; try { fd = fs.openSync(p, "r"); return JSON.parse(fs.readFileSync(fd, "utf-8").replace(/^﻿/, "")); } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } } } }
const CLEARED_MS =7 * 24 * 3600 * 1000, MAX_CLEARED = 40;
function keepWaiting(dir, id, now) {
  if (!ID_RX.test(String(id || ""))) return { ok: false, error: "bad question id" };
  const file = path.join(dir, id + ".json"); let d;
  try { d = readJsonFd(file); } catch (e) { return { ok: false, error: "that question is already answered or withdrawn" }; }
  if (!d || d.id !== id) return { ok: false, error: "bad question file" };
  d.still_waiting = new Date(now || Date.now()).toISOString();
  try { const tmp = file + ".sw.tmp"; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, file); } catch (e) { return { ok: false, error: "could not save" }; }
  return { ok: true };
}
// v1.194.9 (stall-watch 11 Dec: dock-asks-list was 18 of 33 main-thread stalls, up to 4.3 s): answered\ holds 2,000+ files and every dock refresh
// stat-ed all of them. The scan is now kept while the folder's own mtime is unchanged (a file added, removed or renamed there changes it) and
// redone at least every CLEARED_RESCAN_MS (an in-place edit does not touch the folder). The 7-day window is applied on every call.
const CLEARED_RESCAN_MS = 5 * 60 * 1000;
let clearedCache = null, clearedGen = 0;   // { base, dirM, at, items: [{..., _m}] }
// v1.202.0 a card the agent closed with `ask_iddo.py resolve <id> --reason stale` (answer to a THYRA Refresh): same scan, kept apart from the auto-swept ones
function staleItem(d, mtimeMs) {
  return d && d.id && ID_RX.test(String(d.id)) && d.resolved_reason === "stale" && !d.seal ? { id: String(d.id), agent: String(d.agent || ""), question: String(d.question || ""), reason: "stale", at: String(d.resolved_at || ""), by: String(d.resolved_by || ""), stale: true, _m: mtimeMs } : null;
}
function clearedItem(d, mtimeMs) {
  return staleItem(d, mtimeMs) || (d && d.id && ID_RX.test(String(d.id)) && d.resolved_by === "auto-sweep" && !d.seal ? { id: String(d.id), agent: String(d.agent || ""), question: String(d.question || ""), reason: String(d.auto_reason || ""), at: String(d.auto_at || ""), _m: mtimeMs } : null);
}
async function scanCleared(base, now) {
  const items = []; let names = [];
  try { names = await fs.promises.readdir(base); } catch (e) { return null; }
  await inBatches(names.filter((f) => /^[\w.-]+\.json$/.test(f)), async (f) => {
    try {
      const p = path.join(base, f), st = await fs.promises.stat(p); if (now - st.mtimeMs > CLEARED_MS) return;
      const it = clearedItem(JSON.parse((await fs.promises.readFile(p, "utf-8")).replace(/^\uFEFF/, "")), st.mtimeMs);
      if (it) items.push(it);
    } catch (e) { /* skip */ }
  });
  return items;
}
async function listCleared(dir, now) { return (await listAnsweredScan(dir, now)).filter((r) => !r.stale).slice(0, MAX_CLEARED).map((r) => ({ id: r.id, agent: r.agent, question: r.question, reason: r.reason, at: r.at })); }
// v1.202.0 "Closed as stale": agent + time + reason, newest first, last 7 days (read from the same cached scan as the auto-cleared list)
async function listStale(dir, now) { return (await listAnsweredScan(dir, now)).filter((r) => r.stale).slice(0, MAX_CLEARED).map((r) => ({ id: r.id, agent: r.agent, question: r.question, reason: r.reason, at: r.at || new Date(r._m).toISOString(), by: r.by })); }
async function listAnsweredScan(dir, now) {
  const base = path.join(dir, "answered");
  let dirM; try { dirM = (await fs.promises.stat(base)).mtimeMs; } catch (e) { resetClearedCache(); return []; }
  const c = clearedCache; let items;
  if (c && c.base === base && c.dirM === dirM && now >= c.at && now - c.at < CLEARED_RESCAN_MS) items = c.items;
  else {
    const gen = clearedGen;
    items = await scanCleared(base, now);
    if (!items) { resetClearedCache(); return []; }
    if (gen === clearedGen) clearedCache = { base, dirM, at: now, items };   // an undo during the scan must not be overwritten by it
  }
  return items.filter((r) => now - r._m <= CLEARED_MS).sort((a, b) => b._m - a._m).slice(0, MAX_CLEARED * 2);
}
function resetClearedCache() { clearedCache = null; clearedGen++; }
// QA LOW-1 (1.194.9): EVERY undo outcome drops the cached cleared list, so a refused row (sealed/answered/missing since the scan) leaves the list at once.
function undoCleared(dir, id, now) {
  try { return undoClearedOnce(dir, id, now); } finally { resetClearedCache(); }
}
function undoClearedOnce(dir, id, now) {
  if (!ID_RX.test(String(id || ""))) return { ok: false, error: "bad question id" };
  const src = path.join(dir, "answered", id + ".json"), dst = path.join(dir, id + ".json"); let d;
  try { d = readJsonFd(src); } catch (e) { return { ok: false, error: "not in the cleared list" }; }
  if (!d || d.id !== id || d.resolved_by !== "auto-sweep" || d.seal || d.answer || d.answered || d.answered_by) return { ok: false, error: "only automatically cleared questions can be restored" };
  if (fs.existsSync(dst)) return { ok: false, error: "already open" };
  for (const k of ["resolved_by", "resolved_at", "auto_reason", "auto_at"]) delete d[k];
  d.restored_by_owner = true; d.still_waiting = new Date(now || Date.now()).toISOString();    // restored by hand: it must not be flagged "maybe answered" again
  try { const tmp = dst + ".undo.tmp"; fs.writeFileSync(tmp, JSON.stringify(d, null, 1)); fs.renameSync(tmp, dst); fs.unlinkSync(src); } catch (e) { return { ok: false, error: "could not restore" }; }
  return { ok: true };
}

// v1.197.5: the hidden launcher's arguments for "open a PowerShell window with this command typed, not run" (command already passed cleanCommand).
// v1.197.9: the command is TYPED onto the new window's own prompt: key events written into that console's input buffer (kernel32 WriteConsoleInputW, key-down + key-up per character, NO Enter).
// Works with PSReadLine on or off (a screen-reader PC starts with it off and PSReadLine Insert only types ^@) and in the elevated window (same process, no UIPI). Runs on the first idle prompt.
// A multi-line command is refused (see typedCommand). Only if the injection throws: command on the clipboard + one line telling him to paste (1.197.8 behaviour). Never executed on any path.
const TYPER_CS = "using System; using System.Runtime.InteropServices; namespace AdTyped1197 { [StructLayout(LayoutKind.Explicit, Size = 20)] public struct IR { [FieldOffset(0)] public short T; [FieldOffset(4)] public int D; [FieldOffset(8)] public short R; [FieldOffset(10)] public short K; [FieldOffset(12)] public short S; [FieldOffset(14)] public char C; [FieldOffset(16)] public int L; } " +
  "public static class W { [DllImport(\"kernel32.dll\", SetLastError = true)] static extern IntPtr GetStdHandle(int n); [DllImport(\"kernel32.dll\", SetLastError = true)] static extern bool WriteConsoleInputW(IntPtr h, IR[] b, int n, out int w); " +
  "public static int Type(string s) { foreach (char c in s) { if (char.IsControl(c) || c == (char)0x2028 || c == (char)0x2029) throw new ArgumentException(\"control character\"); } IntPtr h = GetStdHandle(-10); IR[] b = new IR[s.Length * 2]; for (int i = 0; i < s.Length; i++) { b[2*i].T = 1; b[2*i].D = 1; b[2*i].R = 1; b[2*i].C = s[i]; b[2*i+1] = b[2*i]; b[2*i+1].D = 0; } int w; if (!WriteConsoleInputW(h, b, b.Length, out w)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error()); return w; } } }";
// v1.197.10 (security review, human-in-the-loop bypass): the text is untrusted card text. Layer 1 (here): turn EVERY control char into a space, so no CR/LF/ESC/Ctrl-C/NUL/NEL/LS/PS can reach the console as Enter or a break.
// Layer 2: the inner script repeats the replace on the decoded text. Layer 3: the C# Type() throws on a control char (-> clipboard fallback).
const CTRL_RX = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
// v1.197.11: NEVER rewrite a command. Joining lines, dropping "#" lines or folding backtick continuations made PowerShell run something other than
// what the card shows (parser differential), so a command with more than one line is not typed at all ("" = use Copy).
function typedCommand(command) {
  const t = String(command).replace(/\s+$/, "");
  if (/[\r\n\u0085\u2028\u2029]/.test(t)) return "";
  return t.replace(CTRL_RX, " ");
}
function shellLauncherArgs(command, admin) {
  const text = typedCommand(command);
  if (!text) throw new Error("several lines: use Copy");
  const b64cmd = Buffer.from(text, "utf8").toString("base64");
  const fb = "Set-Clipboard -Value $global:AdTypedCmd; Write-Host 'Command copied. Press Ctrl+V, then Enter.'";   // the OnIdle action runs in its own scope: it gets the command as $global:AdTypedCmd
  const act = "try { $t = [string]$global:AdTypedCmd; if ($t.Length -lt 1) { throw 'empty' }; Add-Type -TypeDefinition '" + TYPER_CS + "'; $w = [AdTyped1197.W]::Type($t); if ($w -ne $t.Length * 2) { throw 'short write' } } catch { " + fb + " } finally { Remove-Variable AdTypedCmd, c -Scope Global -ErrorAction SilentlyContinue }";
  const inner = "$c = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + b64cmd + "')); $c = $c -replace '[\\x00-\\x1F\\x7F-\\x9F\\u2028\\u2029]',' '; " +
    "$global:AdTypedCmd = $c; Register-EngineEvent -SourceIdentifier PowerShell.OnIdle -MaxTriggerCount 1 -Action { " + act + " } | Out-Null";
  const enc = Buffer.from(inner, "utf16le").toString("base64");
  const launcher = "try { Start-Process powershell -ArgumentList '-NoExit','-NoProfile','-EncodedCommand','" + enc + "'" + (admin ? " -Verb RunAs" : "") + " -ErrorAction Stop } catch { exit 1 }";   // exit 1 = UAC refused / window not opened
  return ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(launcher, "utf16le").toString("base64")];
}
module.exports = { readAllAsync, shellLauncherArgs, typedCommand, cleanCommand, keepWaiting, listCleared, listStale, resetClearedCache, CLEARED_RESCAN_MS, undoCleared, CLEARED_MS, cleanReply, checkReply, replyFromDock, MAX_REPLY, checkDismiss, dismissFromDock, createdMs, readAll, readOne, buildRows, recentCount, listKey, checkAnswer, answerFromDock, shownOf, RECENT_MS, MAX_ROWS };
