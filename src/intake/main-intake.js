// INTAKE IPC registration (main process). Reads intake_index.jsonl (written by the phone watcher), APPENDS ONLY to intake_approvals.jsonl, and,
// for an item sent to a non-default agent, reads the held note and delivers it through the same verified path as the other panes.
// The folder comes from the configuration layer (intakeDir), never from the renderer. Sealed items carry no text and have no Send-to.
"use strict";
const fs = require("fs");
const path = require("path");
const L = require("./intakeLogic");
const MAX_ARG_CHARS = 6000;
const MAX_DECIDE_CHARS = 8500000;   // intake-message-decide: up to 200 ids with notes and edited text/transcript (20000 characters each)
const MAX_EDIT_CHARS = 20000;
const MAX_DECIDE_IDS = 200, MAX_NOTE_CHARS = 2000, MAX_THUMB_BYTES = 150 * 1024, MAX_THUMBS = 8, MAX_TRANSCRIPT = 16000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_NOTE_BYTES = 64 * 1024;

function init({ localApprovalsPath, ipcMain: raw, getMainWindow, log, cfg, agentPathFor, deliverToAgent, listAgentNames, sentLogPath, now, thumbOf, openFile, showFile, inlineMediaMax }) {
  const say = typeof log === "function" ? log : () => {};
  const clock = now || (() => new Date().toISOString());
  const handle = (channel, fn, maxChars) => raw.handle(channel, async (event, arg) => {
    try {
      const w = typeof getMainWindow === "function" ? getMainWindow() : null;
      const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
      if (!wc || !event || event.sender !== wc || !event.senderFrame || event.senderFrame !== wc.mainFrame) { say(channel + " refused: not the main window"); return { ok: false, reason: "Not allowed." }; }
      if (arg !== undefined && arg !== null) { if (typeof arg !== "object" || Array.isArray(arg)) return { ok: false, reason: "Bad request." }; if (JSON.stringify(arg).length > (maxChars || MAX_ARG_CHARS)) return { ok: false, reason: "That request is too large." }; }
    } catch (x) { return { ok: false, reason: "Not allowed." }; }
    try { return await fn(arg || {}); } catch (x) { say(channel + " failed: code=" + (x && x.code ? x.code : "unknown")); return { ok: false, reason: "That did not work." }; }
  });

  const owner = () => cfg("ownerName") || "the user";
  const dir = () => cfg("intakeDir");
  const indexFile = () => path.join(dir(), "intake_index.jsonl");
  const approvalsFile = () => path.join(dir(), "intake_approvals.jsonl");
  // The synced file is only the hand-off for the watcher: anyone who can write the sync folder could forge a line in it. AD itself trusts only this local copy.
  const localApprovals = localApprovalsPath || (sentLogPath ? path.join(path.dirname(sentLogPath), "intake_ad_approvals.jsonl") : null);
  const writeApproval = (rec) => { if (localApprovals) appendLine(localApprovals, rec); appendLine(approvalsFile(), rec); };
  const opts = () => ({ requireVerified: cfg("intakeRequireVerified") === "yes", defaultAgent: cfg("intakeDefaultAgent") || "" });

  // -> {ok, events} ; a missing file is an empty list. Lines that do not parse are skipped (untrusted-ish input).
  function readJsonl(file) {
    if (!dir()) return { ok: false, reason: "The Intake folder is not set. Open Setup and fill in intakeDir." };
    let text;
    let fd = null;
    try {
      if (fs.lstatSync(file).isSymbolicLink()) return { ok: false, reason: "An Intake file is a link and was refused." };
      fd = fs.openSync(file, "r");   // one handle for the size check and the read: no stat/read race
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > MAX_FILE_BYTES) return { ok: false, reason: "An Intake file is too large." };
      const buf = Buffer.alloc(st.size); fs.readSync(fd, buf, 0, st.size, 0); text = buf.toString("utf8");
    } catch (e) { return e && e.code === "ENOENT" ? { ok: true, events: [], empty: true } : { ok: false, reason: "An Intake file could not be read." }; }
    finally { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } } }
    const events = [];
    for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) { if (!line.trim()) continue; try { events.push(JSON.parse(line)); } catch (e) { /* skip */ } }
    return { ok: true, events, empty: false };
  }
  const state = () => {
    const ix = readJsonl(indexFile()); if (!ix.ok) return ix;
    const ap = localApprovals ? readJsonl(localApprovals) : readJsonl(approvalsFile()); if (!ap.ok) return ap;
    const approvals = L.foldApprovals(ap.events);
    const sent = readSent();
    for (const id of sent) if (approvals[id]) approvals[id] = Object.assign({}, approvals[id], { delivered: true });
    const items = L.foldIndex(ix.events);
    const sealedPaths = new Set(); for (const i of items) for (const q of i.sealedPaths || []) sealedPaths.add(noteKey(q));
    for (const it of items) { const note = it.sealed ? null : noteOf(it, sealedPaths); it.hash = it.sealed ? "" : L.sha256(L.buildMessage(it, note || it.title, owner())); it.priorHash = it.sealed ? "" : L.sha256(L.buildMessage(it, note || it.title, L.PRIOR_OWNER)); it.legacyHash = it.sealed ? "" : L.sha256(L.legacyMessage(it, note, L.PRIOR_OWNER)); }
    return { ok: true, items, approvals, empty: ix.empty, sealedPaths };
  };
  function readSent() {
    const out = new Set();
    if (!sentLogPath) return out;
    try { for (const line of fs.readFileSync(sentLogPath, "utf8").split(/\r?\n/)) { try { const j = JSON.parse(line); if (j && typeof j.id === "string") out.add(j.id); } catch (e) { /* skip */ } } } catch (e) { /* none yet */ }
    return out;
  }
  const appendLine = (file, obj) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(obj) + "\n", "utf8"); };

  // The list. Sealed rows carry no text at all.
  handle("intake-load", () => {
    const s = state(); if (!s.ok) return s;
    const sum = L.summarize(s.items, s.approvals);
    say("intake-load dir=" + dir() + " items=" + s.items.length + " empty=" + !!s.empty);   // v1.155.6: kept so a wrong Intake folder is visible in the log (paths only, never item text)
    const rows = sum.rows.map((r) => ({ id: r.id, kind: r.kind, sub: r.sub, status: r.status, tab: r.tab, created: r.created, verified: r.verified, sealed: r.sealed, held: r.held, suggestedAgent: r.suggestedAgent, title: r.title }));
    return { ok: true, counts: sum.counts, rows, empty: !!s.empty, defaultAgent: opts().defaultAgent, requireVerified: opts().requireVerified, synced: isSynced() };
  });
  // one item opened: the held note text, read from inside the Intake folder only
  handle("intake-item", (a) => {
    const s = state(); if (!s.ok) return s;
    const it = s.items.find((x) => x.id === a.id);
    if (!it) return { ok: false, reason: "That item is gone." };
    const st = L.effectiveStatus(it, s.approvals);
    let text = "";
    if (!it.sealed && it.path) text = noteOf(it, s.sealedPaths) || "";
    return { ok: true, item: { id: it.id, kind: it.kind, sub: it.sub, status: st, sealed: it.sealed }, text: L.cleanText(text, MAX_NOTE_BYTES) || it.title, full: L.cleanText(text.replace(/\r\n?/g, "\n"), MAX_NOTE_BYTES), message: L.buildMessage(it, text || it.title, owner()), retry: !!(s.approvals[it.id] && s.approvals[it.id].to_other && st === "approved"), hash: it.hash, defaultAgent: opts().defaultAgent, changed: st === "sent" && L.changedSinceApproval(it, s.approvals) };
  });
  // Notes are read ONLY as a plain file name directly inside <intakeDir>/pending_commands (never cwd-relative, never a sealed item's file, never a link),
  // or, once the watcher has moved a released note on, directly inside a known agent's capture_inbox (releasedNote below).
  const NOTES_SUB = "pending_commands";   // where the phone watcher keeps held notes (the index `path` points there)
  const NOTE_NAME = /^[A-Za-z0-9_.-]+$/;
  const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;   // Windows device names
  const noteKey = (p) => path.basename(String(p || "")).toLowerCase();
  // The watcher puts a fixed "---" header (kind: command) on top of a held note. Only that exact shape is hidden: every line must be an allowlisted
  // key with a short plain value. Anything else in the header means the whole note is shown, so nothing the agent receives is ever hidden from Iddo.
  const META_KEYS = /^(kind|sub|media|source|type):[ \t]*[A-Za-z0-9_-]{1,24}[ \t]*$/;
  function stripMeta(x) {
    const m = /^\uFEFF?---[ \t]*\r?\n([\s\S]{0,200}?)\r?\n---[ \t]*(\r?\n|$)/.exec(x);
    if (!m) return x;
    const hl = m[1].split(/\r?\n/);
    if (hl.length > 5 || !hl.every((l) => META_KEYS.test(l))) return x;
    return x.slice(m[0].length);
  }
  const readNote = (p, sealedPaths) => { try { return readNoteIn(path.join(dir(), NOTES_SUB), p, sealedPaths); } catch (e) { return null; } };
  function readNoteIn(notesDir, p, sealedPaths) {
    try {
      const name = path.basename(String(p || ""));
      if (!NOTE_NAME.test(name) || name.startsWith(".") || /[. ]$/.test(name) || RESERVED.test(name) || (sealedPaths && sealedPaths.has(name.toLowerCase()))) return null;
      const full = path.join(notesDir, name);
      if (path.isAbsolute(String(p)) && path.dirname(path.resolve(String(p))).toLowerCase() !== path.resolve(notesDir).toLowerCase()) return null;
      if (fs.lstatSync(notesDir).isSymbolicLink() || fs.lstatSync(full).isSymbolicLink()) return null;
      const real = fs.realpathSync(full);
      if (sealedPaths && sealedPaths.has(path.basename(real).toLowerCase())) return null;
      if (path.dirname(real).toLowerCase() !== fs.realpathSync(notesDir).toLowerCase()) return null;
      const fd = fs.openSync(real, "r");
      try {
        const st = fs.fstatSync(fd); if (!st.isFile() || st.nlink > 1 || st.size > MAX_NOTE_BYTES) return null;
        // same file by identity (dev+ino), not just by name: Windows name tricks (short names, trailing dots) cannot reach a sealed file
        for (const sn of sealedPaths || []) for (const d of [notesDir, path.join(dir(), NOTES_SUB)]) { try { const ss = fs.statSync(path.join(d, sn)); if (ss.ino && ss.ino === st.ino && ss.dev === st.dev) return null; } catch (e) { /* no such sealed file here */ } } const buf = Buffer.alloc(st.size); fs.readSync(fd, buf, 0, st.size, 0); return stripMeta(buf.toString("utf8")); }
      finally { fs.closeSync(fd); }
    } catch (e) { return null; }
  }
  // A released note: the watcher moves an approved (or never held) capture note out of pending_commands into the capture_inbox of one agent and records the new
  // full path in the index. Without this the item shows only its cut-off title. Accepted ONLY as <a known agent's folder>\capture_inbox\<plain name>.md, for an
  // item the index calls sent (or new and not held); the same name, link, size and sealed checks as above apply.
  function releasedNote(it, sealedPaths) {
    try {
      if (!it.path || it.sealed || !(it.status === "sent" || (it.status === "new" && !it.held))) return null;
      const p = String(it.path); if (!path.isAbsolute(p) || !/\.md$/i.test(p)) return null;
      const box = path.dirname(path.resolve(p)); if (path.basename(box).toLowerCase() !== "capture_inbox") return null;
      const home = path.dirname(box), name = path.basename(home);
      if (!knownAgents().includes(name)) return null;
      const ap = typeof agentPathFor === "function" ? agentPathFor(name) : null;
      if (!ap || path.resolve(ap).toLowerCase() !== home.toLowerCase()) return null;
      return readNoteIn(box, p, sealedPaths);
    } catch (e) { return null; }
  }
  let known = { at: 0, names: [] };   // state() folds the whole index: list the agents once, not once per released note
  const knownAgents = () => { if (Date.now() - known.at > 5000) known = { at: Date.now(), names: typeof listAgentNames === "function" ? listAgentNames() : [] }; return known.names; };
  const noteOf = (it, sealedPaths) => { if (!it.path) return null; const n = readNote(it.path, sealedPaths); return n === null ? releasedNote(it, sealedPaths) : n; };
  function messageOf(it, sealedPaths) { const note = noteOf(it, sealedPaths); return L.buildMessage(it, note || it.title, owner()); }
  handle("intake-agents", () => ({ ok: true, agents: typeof listAgentNames === "function" ? listAgentNames() : [], defaultAgent: opts().defaultAgent }));
  // action: approve | reject. `agent` other than the default -> AD delivers the held note itself (to_other).
  const inFlight = new Set();   // one decision per id at a time: no double delivery
  handle("intake-decide", async (a) => {
    if (typeof a.id !== "string" || inFlight.has(a.id)) return { ok: false, reason: "That item is already being handled." };
    inFlight.add(a.id);
    try { return await decideOne(a); } finally { inFlight.delete(a.id); }
  });
  async function decideOne(a) {
    const s = state(); if (!s.ok) return s;
    const it = s.items.find((x) => x.id === a.id);
    const d = L.decide({ action: a.action, to: a.agent, hash: a.hash }, it, s.approvals, opts(), clock());
    if (!d.ok) return d;
    if (!d.deliver) {
      if (d.record.action === "approve" && L.effectiveStatus(it, s.approvals) !== "pending_approval" && L.effectiveStatus(it, s.approvals) !== "new") return { ok: false, reason: "Already handled." };
      writeApproval(d.record); return { ok: true, sent: false };
    }
    const ap = typeof agentPathFor === "function" ? agentPathFor(d.deliver.agent) : null;
    if (!ap) return { ok: false, reason: "That agent was not found." };
    const msg = messageOf(it, s.sealedPaths);        // the exact text whose hash was approved
    const again = state();                           // re-check right before writing: the files may have changed under us
    if (!again.ok) return again;
    const it2 = again.items.find((x) => x.id === a.id);
    const st2 = it2 ? L.effectiveStatus(it2, again.approvals) : "";
    if (!it2 || it2.hash !== a.hash || (st2 === "approved" && !d.retry) || st2 === "sent") return { ok: false, reason: "This item changed. Open it again to review." };
    if (L.sha256(msg) !== a.hash) return { ok: false, reason: "This item changed. Open it again to review." };   // delivered bytes = approved bytes
    if (!d.retry) writeApproval(d.record);           // the approval is on record BEFORE anything is delivered
    let res = null;
    try { res = await deliverToAgent(ap, msg); } catch (e) { res = null; }
    if (res && res.delivered) { if (sentLogPath) { try { appendLine(sentLogPath, { id: it.id, to: d.deliver.agent, at: clock() }); } catch (e) { /* log is best effort */ } } return { ok: true, sent: true }; }
    return { ok: true, sent: false, reason: "Approved, but " + d.deliver.agent + " did not confirm receipt." };
  }
  // Messages the owner sent from the phone TO an agent (Message-to-Agent). They never pass through intake_index.jsonl: the PC watcher puts each one in
  // <agent folder>\phone_inbox\ and appends to that folder's index.jsonl ({id, at, status:"new", preview}, later {id, status:"handled"}). Read-only here.
  const MSG_MAX_ROWS = 100, MSG_PREVIEW = 300, MSG_STATUS = { new: 1, handled: 1 };
  function readAgentMessages(agent) {
    const ap = typeof agentPathFor === "function" ? agentPathFor(agent) : null;
    if (!ap) return [];
    const file = path.join(ap, "phone_inbox", "index.jsonl");
    let text;
    try {
      if (fs.lstatSync(file).isSymbolicLink()) return [];
      const st = fs.statSync(file); if (!st.isFile() || st.size > MAX_FILE_BYTES) return [];
      text = fs.readFileSync(file, "utf8");
    } catch (e) { return []; }
    const byId = new Map();
    for (const line of text.replace(/^﻿/, "").split(/\r?\n/)) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch (e) { continue; }
      if (!j || typeof j !== "object" || typeof j.id !== "string" || j.id.length > 80) continue;
      const cur = byId.get(j.id) || { id: j.id, agent, at: "", status: "new", preview: "" };
      if (typeof j.at === "string") cur.at = j.at.slice(0, 40);
      if (typeof j.preview === "string") cur.preview = j.preview.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").slice(0, MSG_PREVIEW);
      if (typeof j.status === "string" && MSG_STATUS[j.status]) cur.status = j.status;
      byId.set(j.id, cur);
    }
    return [...byId.values()];
  }
  // HELD phone messages (Iddo 2026-10-31): the PC watcher keeps each new message in its own LOCAL folder and lists it in message_held_index.jsonl (status held / approved /
  // rejected). Nothing reaches an agent until a line {id, action, at, note?} is appended to message_approvals.jsonl here. That file must be local: if the Intake folder is
  // inside a synced folder anyone who can write it could approve (or read) messages, so AD refuses to decide and says why.
  // "Synced" = the folder or its real location has a sync-product name in its path, or any parent holds a sync marker file (.dropbox, Syncthing's .stfolder ...).
  const SYNCED_RX = /dropbox|onedrive|google ?drive|icloud|syncthing|box sync/i, SYNC_MARKERS = [".dropbox", ".dropbox.cache", ".stfolder", ".sync"];
  function isSynced() {
    const d = String(dir() || ""); if (!d) return false;
    let real = d; try { real = fs.realpathSync(d); } catch (e) { /* not created yet: judge the given path */ }
    for (const c of new Set([path.resolve(d), real])) {
      if (SYNCED_RX.test(c)) return true;
      for (let cur = c, prev = ""; cur !== prev; prev = cur, cur = path.dirname(cur)) for (const m of SYNC_MARKERS) { try { if (fs.existsSync(path.join(cur, m))) return true; } catch (e) { /* unreadable parent */ } }
    }
    return false;
  }
  const msgApprovalsFile = () => path.join(dir(), "message_approvals.jsonl");
  const ID_RX = /^[A-Za-z0-9_-]{1,80}$/;
  // control characters and every Unicode format character (zero-width, bidi, tag block): invisible text must not reach the person who approves
  const stripCtl = (t, keepNl) => String(t == null ? "" : t).replace(keepNl ? /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\p{Cf}]/gu : /[\u0000-\u001f\u007f\p{Cf}]/gu, keepNl ? "" : " ");
  const readSmall = (file, max) => { try { if (fs.lstatSync(file).isSymbolicLink()) return null; const st = fs.statSync(file); if (!st.isFile() || st.size > max) return null; return fs.readFileSync(file); } catch (e) { return null; } };
  const AGENT_ID_RX = /^[a-z0-9][a-z0-9-]{0,39}$/;
  const heldDir = (agent, id) => (AGENT_ID_RX.test(String(agent)) && ID_RX.test(String(id)) ? path.join(dir(), "message_held", agent, id) : null);
  const heldState = () => {   // -> {held: Map id -> row (still held), queued: Map id -> action}
    const held = new Map(), queued = new Map();
    if (!dir()) return { held, queued };
    const ix = readJsonl(path.join(dir(), "message_held_index.jsonl"));
    if (!ix.ok) return { held, queued };
    const byId = new Map();
    for (const j of ix.events) { if (j && typeof j === "object" && typeof j.id === "string" && ID_RX.test(j.id)) byId.set(j.id, Object.assign(byId.get(j.id) || {}, j)); }
    for (const [id, j] of byId) {
      if (j.status !== "held" || typeof j.agent !== "string") continue;
      const rawText = String(j.text == null ? "" : j.text), text = stripCtl(rawText, true).slice(0, 4000);
      const row = { id, agent: stripCtl(j.agent).slice(0, 60), at: typeof j.at === "string" ? j.at.slice(0, 40) : "", status: "held", preview: stripCtl(j.preview).slice(0, MSG_PREVIEW),
        text, hidden: !!j.hidden || text !== rawText.slice(0, 4000).replace(/\r/g, ""), voice: !!j.voice, photos: Math.min(99, Number(j.photos) || 0), thumbs: Math.min(MAX_THUMBS, Number(j.thumbs) || 0), video: !!j.video,
        videoName: j.video ? stripCtl(j.video_name).slice(0, 40) : "", videoBytes: j.video ? Math.max(0, Number(j.video_bytes) || 0) : 0, deliveryFailed: !!j.delivery_failed };
      if (row.voice) {   // transcript made by the watcher at hold time: transcript.txt, or transcript.failed, or still pending
        const hd = heldDir(j.agent, id);
        const tb = hd ? readSmall(path.join(hd, "transcript.txt"), MAX_TRANSCRIPT) : null;   // 4000 characters at most, up to 3 bytes each in Hebrew
        if (tb) { row.transcript = stripCtl(tb.toString("utf8"), true).slice(0, 4000); row.transcriptState = "ready"; }
        else row.transcriptState = hd && fs.existsSync(path.join(hd, "transcript.failed")) ? "failed" : hd && fs.existsSync(path.join(hd, "transcript.waiting")) ? "waiting" : "pending";
      }
      held.set(id, row);
    }
    const ap = readJsonl(msgApprovalsFile());
    if (ap.ok) for (const r of ap.events) if (r && typeof r.id === "string" && held.has(r.id) && (r.action === "approve" || r.action === "reject")) queued.set(r.id, r.action);   // the latest line counts, as in the watcher
    return { held, queued };
  };
  handle("intake-messages", () => {
    const names = typeof listAgentNames === "function" ? listAgentNames() : [];
    let rows = [];
    for (const n of names) rows = rows.concat(readAgentMessages(n));
    rows.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const hs = heldState();
    const heldRows = [...hs.held.values()].map((r) => Object.assign(r, hs.queued.has(r.id) ? { queued: hs.queued.get(r.id) } : {}))
      .sort((a, b) => String(b.at).localeCompare(String(a.at)));   // ALL held rows, no cut
    const delivered = rows.slice(0, MSG_MAX_ROWS);
    return { ok: true, rows: heldRows.concat(delivered).sort((a, b) => String(b.at).localeCompare(String(a.at))), total: rows.length + hs.held.size, waiting: rows.filter((r) => r.status === "new").length,
      held: heldRows.filter((r) => !r.queued).length, synced: isSynced() };
  });
  // {ids:[...], action: approve|reject, notes?: {id: text}} -> per-id results. Only ids that are held right now and not already decided; one line per id; notes only on approve.
  handle("intake-message-decide", (a) => {
    if (!dir()) return { ok: false, reason: "The Intake folder is not set. Open Setup and fill in intakeDir." };
    if (isSynced()) return { ok: false, reason: "The Intake folder is inside a synced folder (Dropbox, OneDrive or similar), so approving here would not be safe. Move it to a local, unsynced folder in Setup (intakeDir)." };
    if (a.action !== "approve" && a.action !== "reject") return { ok: false, reason: "Bad request." };
    if (!Array.isArray(a.ids) || !a.ids.length || a.ids.length > MAX_DECIDE_IDS) return { ok: false, reason: "Choose between 1 and " + MAX_DECIDE_IDS + " messages." };
    const notes = a.notes && typeof a.notes === "object" && !Array.isArray(a.notes) ? a.notes : {};
    const edits = a.edits && typeof a.edits === "object" && !Array.isArray(a.edits) ? a.edits : {};
    const hs = heldState();
    const seen = new Set(), results = [];
    for (const id of a.ids) {
      if (typeof id !== "string" || !ID_RX.test(id)) { results.push({ id: String(id).slice(0, 20), ok: false, reason: "Bad id." }); continue; }
      if (seen.has(id)) continue;
      seen.add(id);
      if (!hs.held.has(id)) { results.push({ id, ok: false, reason: "Not waiting (already handled or gone)." }); continue; }
      const q = hs.queued.get(id), hr = hs.held.get(id);
      // a decision is waiting for the PC: only a Reject may follow an approval whose delivery failed
      if (q && !(q === "approve" && hr.deliveryFailed && a.action === "reject")) { results.push({ id, ok: false, reason: "Already decided; the PC is processing it." }); continue; }
      const rec = { id, action: a.action, at: clock() };
      const note = a.action === "approve" && typeof notes[id] === "string" ? stripCtl(notes[id], true).trim().slice(0, MAX_NOTE_CHARS) : "";
      if (note) rec.note = note;
      // edited phone text / transcript: approve only, strings only, same character cleaning as notes, at most MAX_EDIT_CHARS each (an empty string is a real edit: cleared)
      const ed = a.action === "approve" && edits[id] && typeof edits[id] === "object" ? edits[id] : null;
      if (ed && typeof ed.text === "string") rec.text_edit = stripCtl(ed.text, true).replace(/\r\n?/g, "\n").trim().slice(0, MAX_EDIT_CHARS);
      if (ed && typeof ed.transcript === "string" && hr.voice) rec.transcript_edit = stripCtl(ed.transcript, true).replace(/\r\n?/g, "\n").trim().slice(0, MAX_EDIT_CHARS);
      try { appendLine(msgApprovalsFile(), rec); results.push({ id, ok: true, note: !!note }); } catch (e) { results.push({ id, ok: false, reason: "Could not record the decision." }); }
    }
    return { ok: true, action: a.action, results, done: results.filter((r) => r.ok).length };
  }, MAX_DECIDE_CHARS);
  // small preview pictures of ONE held message, made by the watcher (thumbN.jpg); only for an id that is held now; data URLs, each <= 150 KB, JPEG signature checked
  handle("intake-message-thumbs", (a) => {
    if (typeof a.id !== "string" || !ID_RX.test(a.id)) return { ok: false, reason: "Bad request." };
    const row = heldState().held.get(a.id); if (!row) return { ok: false, reason: "Not waiting." };
    const hd = heldDir(row.agent, a.id); if (!hd) return { ok: false, reason: "Bad request." };
    const thumbs = [];
    for (let i = 1; i <= Math.min(row.thumbs || row.photos, MAX_THUMBS); i++) {
      const b = readSmall(path.join(hd, "thumb" + i + ".jpg"), MAX_THUMB_BYTES);
      if (b && b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) thumbs.push("data:image/jpeg;base64," + b.toString("base64"));
    }
    return { ok: true, thumbs };
  });
  // ---- HISTORY (v1.179.0): everything already delivered to an agent stays viewable. READ-ONLY except the comment, which goes out through deliverToAgent (the same
  // verified delivery the approved items use). Every path is built here from a validated agent name + id + a file name that must appear in the real folder listing.
  const HIST_PAGE = 50, HIST_MAX_SCAN = 3000, HIST_TEXT_MAX = 150000, HIST_Q_MAX = 100, HIST_PHOTO_MAX = 12 * 1024 * 1024, HIST_NOTE_MAX = 2000, HIST_FILES_MAX = 60;
  const MEDIA_EXT = { jpg: "image", jpeg: "image", png: "image", gif: "image", webp: "image", mp3: "audio", m4a: "audio", wav: "audio", ogg: "audio", opus: "audio", aac: "audio", mp4: "video", mov: "video", webm: "video", "3gp": "video", mkv: "video", pdf: "doc", txt: "doc" };
  // what the viewer may show inside the app. The MIME type is fixed HERE (pictures: from the file's own first bytes), never taken from the file name or content
  // as markup: HTML, SVG and anything not listed is only ever "other" (Show in folder).
  const PLAY_MIME = { mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", aac: "audio/aac", mp4: "video/mp4", mov: "video/mp4", webm: "video/webm", "3gp": "video/3gpp", mkv: "video/x-matroska" };
  const SHOW_MAX = { image: 15 * 1024 * 1024, audio: 20 * 1024 * 1024, video: 120 * 1024 * 1024 };
  const imageMime = (b) => (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : b.length > 8 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "image/png"
    : b.length > 6 && /^GIF8[79]a$/.test(b.toString("latin1", 0, 6)) ? "image/gif" : b.length > 12 && b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : "");
  const FILE_NAME_RX = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$/;
  // all pictures / sound / video the viewer loads for ONE item stay within this total; the rest keep the Open file / Show in folder buttons
  const INLINE_TOTAL_MAX = inlineMediaMax || 200 * 1024 * 1024;
  const showable = (f) => Object.hasOwn(SHOW_MAX, f.kind) && (f.kind === "image" || Object.hasOwn(PLAY_MIME, f.ext)) && f.size <= SHOW_MAX[f.kind];
  function inlineNames(it) {
    const ok = new Set(); let total = 0, listed = 0;
    for (const n of histNames(it)) {
      if (n === "message.md" || listed >= HIST_FILES_MAX) continue;
      const f = histFile(it, n); if (!f) continue;
      listed++;
      if (showable(f) && total + f.size <= INLINE_TOTAL_MAX) { total += f.size; ok.add(n); }
    }
    return ok;
  }
  let mediaGen = 0;   // bumped when the viewer closes: reads still running are dropped and send nothing back
  handle("intake-history-media-stop", () => { mediaGen++; return { ok: true }; });
  const sameDir = (a, b) => a.toLowerCase() === b.toLowerCase();
  // -> {agent, ap, folder, row} for a delivered row, else null. The agent must be a known agent; the id must be in that agent's own index.
  // ctx (optional, for the search loop): {names, rowById: Map agent -> Map id -> row} computed ONCE per request, so a search does not re-read every agent per row.
  function histItem(a, ctx) {
    if (!a || typeof a.agent !== "string" || typeof a.id !== "string" || !ID_RX.test(a.id)) return null;
    const names = ctx ? ctx.names : typeof listAgentNames === "function" ? listAgentNames() : [];
    if (!names.includes(a.agent)) return null;
    const ap = typeof agentPathFor === "function" ? agentPathFor(a.agent) : null; if (!ap) return null;
    const row = ctx ? (ctx.rowById.get(a.agent) || new Map()).get(a.id) : readAgentMessages(a.agent).find((r) => r.id === a.id); if (!row) return null;
    try {
      const inbox = path.join(ap, "phone_inbox"), folder = path.join(inbox, a.id);
      if (fs.lstatSync(inbox).isSymbolicLink() || fs.lstatSync(folder).isSymbolicLink() || !fs.statSync(folder).isDirectory()) return null;
      const rf = fs.realpathSync(folder);
      if (!sameDir(path.dirname(rf), fs.realpathSync(inbox)) || path.basename(rf).toLowerCase() !== a.id.toLowerCase()) return null;
      return { agent: a.agent, ap, folder, row };
    } catch (e) { return null; }
  }
  // a file that sits directly in the item folder, is listed there, is not a link and is a plain file -> {full, size, ext, kind}
  function histFile(it, name) {
    if (typeof name !== "string" || !FILE_NAME_RX.test(name) || /[. ]$/.test(name) || RESERVED.test(name)) return null;
    try {
      if (!fs.readdirSync(it.folder).includes(name)) return null;
      const full = path.join(it.folder, name), ls = fs.lstatSync(full);
      if (ls.isSymbolicLink() || !ls.isFile() || ls.nlink > 1) return null;   // a hard link is a second name for a file that may live anywhere
      if (!sameDir(path.dirname(fs.realpathSync(full)), fs.realpathSync(it.folder))) return null;
      const ext = (name.split(".").pop() || "").toLowerCase();
      return { full, size: ls.size, ext, kind: /^voice\./i.test(name) && Object.hasOwn(PLAY_MIME, ext) ? "audio" : Object.hasOwn(MEDIA_EXT, ext) ? MEDIA_EXT[ext] : "other" };   // a voice note in a .webm / .3gp box is sound
    } catch (e) { return null; }
  }
  const histRaw = (it) => { const f = histFile(it, "message.md"); const b = f ? readSmall(f.full, 512 * 1024) : null; return b ? stripCtl(b.toString("utf8"), true).replace(/\r\n?/g, "\n") : ""; };
  const histText = (it) => histRaw(it).slice(0, HIST_TEXT_MAX);
  // search text cache: message.md path -> {mtimeMs, size, low}; a delivered message rarely changes, so repeat searches skip the disk read. Bounded.
  const HIST_CACHE_MAX = 5000, histCache = new Map();
  const histLow = (it) => {
    const f = path.join(it.folder, "message.md");
    let st = null; try { st = fs.statSync(f); } catch (e) { return ""; }
    const c = histCache.get(f);
    if (c && c.mtimeMs === st.mtimeMs && c.size === st.size) return c.low;
    const low = histText(it).toLowerCase();
    if (histCache.size >= HIST_CACHE_MAX) histCache.delete(histCache.keys().next().value);
    histCache.set(f, { mtimeMs: st.mtimeMs, size: st.size, low });
    return low;
  };
  const histYield = () => new Promise((r) => setImmediate(r));
  const histNames = (it) => { try { return fs.readdirSync(it.folder).sort(); } catch (e) { return []; } };
  handle("intake-history", async (a) => {
    const names = typeof listAgentNames === "function" ? listAgentNames() : [];
    const q = typeof a.q === "string" ? stripCtl(a.q).trim().toLowerCase().slice(0, HIST_Q_MAX) : "";
    const only = typeof a.agent === "string" && names.includes(a.agent) ? a.agent : "";
    const byAgent = new Map(); for (const n of names) byAgent.set(n, readAgentMessages(n));
    let rows = [];
    for (const n of only ? [only] : names) rows = rows.concat(byAgent.get(n));
    rows.sort((x, y) => String(y.at).localeCompare(String(x.at)));
    const total = rows.length;
    let truncated = false;
    if (q) {
      const ctx = { names, rowById: new Map() };
      for (const [n, list] of byAgent) ctx.rowById.set(n, new Map(list.map((r) => [r.id, r])));
      const hit = [];
      let scanned = 0, seen = 0;
      for (const r of rows) {
        if (++seen % 50 === 0) await histYield();   // keep the main process responsive on big inboxes
        let ok = (r.agent + " " + r.at + " " + r.id + " " + r.preview).toLowerCase().includes(q);
        if (!ok) {
          if (scanned < HIST_MAX_SCAN) { scanned++; const it = histItem({ agent: r.agent, id: r.id }, ctx); if (it && histLow(it).includes(q)) ok = true; }
          else truncated = true;
        }
        if (ok) hit.push(r);
      }
      rows = hit;
    }
    const page = Math.max(0, Math.min(1e6, Number(a.page) | 0)), start = page * HIST_PAGE;
    const agents = names.filter((n) => byAgent.get(n).length);
    return { ok: true, rows: rows.slice(start, start + HIST_PAGE).map((r) => ({ id: r.id, agent: r.agent, at: r.at, status: r.status, preview: r.preview })), matched: rows.length, total, page, pageSize: HIST_PAGE, agents, truncated, scanMax: HIST_MAX_SCAN };
  });
  // one delivered item opened: the full text and its attachment list (names, kinds, sizes). No file contents here.
  handle("intake-history-item", (a) => {
    const it = histItem(a); if (!it) return { ok: false, reason: "That item is gone." };
    const files = [], inline = inlineNames(it);
    for (const n of histNames(it)) { if (n === "message.md" || files.length >= HIST_FILES_MAX) continue; const f = histFile(it, n); if (f) files.push({ name: n, kind: f.kind, bytes: f.size, inline: inline.has(n) }); }
    const raw = histRaw(it);
    const unread = !raw && fs.existsSync(path.join(it.folder, "message.md"));
    return { ok: true, text: raw.slice(0, HIST_TEXT_MAX), truncated: raw.length > HIST_TEXT_MAX, unread, files };
  });
  // preview pictures of one delivered item (lazy: only when the item is opened); each <= 150 KB, signature checked
  handle("intake-history-thumbs", (a) => {
    const it = histItem(a); if (!it) return { ok: false, reason: "That item is gone." };
    const thumbs = [];
    let tried = 0;   // cap ATTEMPTS, not successes: a folder of broken or oversize photos must not make us read all of them
    for (const n of histNames(it)) {
      if (thumbs.length >= MAX_THUMBS || tried >= MAX_THUMBS * 2) break;
      const f = histFile(it, n); if (!f || f.kind !== "image" || f.size > HIST_PHOTO_MAX) continue;
      tried++;
      let b = readSmall(f.full, HIST_PHOTO_MAX); if (!b) continue;
      let mime = b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : b.length > 8 && b.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? "image/png" : "";
      if (!mime) continue;
      if (typeof thumbOf === "function") { try { const t = thumbOf(b); if (t && t.length > 3 && t[0] === 0xff && t[1] === 0xd8 && t[2] === 0xff) { b = t; mime = "image/jpeg"; } } catch (e) { /* keep the original if it is small enough */ } }
      if (b.length > MAX_THUMB_BYTES) continue;
      thumbs.push({ name: n, url: "data:" + mime + ";base64," + b.toString("base64") });
    }
    return { ok: true, thumbs };
  });
  // the bytes of ONE attachment, to show or play inside the viewer. Read through one open handle that is checked again after opening (plain file, one name only,
  // still the listed file inside this item's folder, size cap). The renderer gets bytes and a MIME type from the table above, never a path.
  handle("intake-history-media", async (a) => {
    const it = histItem(a); if (!it) return { ok: false, reason: "That item is gone." };
    const gen = mediaGen, closed = { ok: false, reason: "The item was closed." };
    const f = histFile(it, a.name); if (!f || !Object.hasOwn(SHOW_MAX, f.kind) || (f.kind !== "image" && !Object.hasOwn(PLAY_MIME, f.ext))) return { ok: false, reason: "That file cannot be shown here." };
    if (f.size > SHOW_MAX[f.kind] || !inlineNames(it).has(a.name)) return { ok: false, reason: "Too large to show here. Use Open file." };
    let h = null;
    try {
      h = await fs.promises.open(f.full, "r");
      const st = await h.stat({ bigint: true }), ls = fs.lstatSync(f.full, { bigint: true });
      if (!st.isFile() || st.nlink > 1n || st.size > BigInt(SHOW_MAX[f.kind]) || ls.isSymbolicLink() || ls.ino !== st.ino || !histItem(a) || !histFile(it, a.name)) return { ok: false, reason: "That file cannot be shown here." };
      const buf = Buffer.alloc(Number(st.size));
      let off = 0; while (off < buf.length && gen === mediaGen) { const r = await h.read(buf, off, Math.min(4 * 1024 * 1024, buf.length - off), off); if (!r.bytesRead) break; off += r.bytesRead; }
      if (gen !== mediaGen) return closed;
      if (off !== buf.length) return { ok: false, reason: "That file changed while it was read. Open the item again." };
      const mime = f.kind === "image" ? imageMime(buf) : f.kind === "audio" ? PLAY_MIME[f.ext].replace(/^video\//, "audio/") : PLAY_MIME[f.ext];
      if (!mime) return { ok: false, reason: "This is not a picture the app can show. Use Show in folder." };
      return { ok: true, kind: f.kind, mime, data: buf };
    } catch (e) { return { ok: false, reason: "That file could not be read." }; }
    finally { if (h) { try { await h.close(); } catch (e) { /* closed */ } } }
  });
  // any listed file: show it selected in the file manager (runs nothing): the fallback for types the app will not open itself
  handle("intake-history-reveal", async (a) => {
    const it = histItem(a); if (!it) return { ok: false, reason: "That item is gone." };
    const f = histFile(it, a.name); if (!f || a.name === "message.md") return { ok: false, reason: "That file is not there." };
    if (typeof showFile !== "function") return { ok: false, reason: "Not available." };
    try { await showFile(f.full); } catch (e) { return { ok: false, reason: "The PC could not show that file." }; }
    return { ok: true };
  });
  // open one voice / video / photo / PDF / text file with the PC's default app. Only a listed file of those types inside this item's own folder; never message.md or anything executable.
  handle("intake-history-open", async (a) => {
    const it = histItem(a); if (!it) return { ok: false, reason: "That item is gone." };
    const f = histFile(it, a.name); if (!f || f.kind === "other" || a.name === "message.md") return { ok: false, reason: "That file cannot be opened here." };
    if (typeof openFile !== "function") return { ok: false, reason: "Not available." };
    let err = ""; try { err = await openFile(f.full); } catch (e) { err = "x"; }
    return err ? { ok: false, reason: "The PC could not open that file." } : { ok: true };
  });
  // Iddo's comment on a past item -> a message to the agent that received it, delivered by the same verified delivery as approved items. Text typed by Iddo in this window
  // (the sender is checked above); the file paths are built here, not taken from the renderer. One per item at a time.
  const commentBusy = new Set(); let lastComment = 0;
  handle("intake-history-comment", async (a) => {
    const it = histItem(a); if (!it) return { ok: false, reason: "That item is gone." };
    const note = typeof a.note === "string" ? stripCtl(a.note, true).replace(/\r\n?/g, "\n").trim().slice(0, HIST_NOTE_MAX) : "";
    if (!note) return { ok: false, reason: "Write a comment first." };
    if (typeof deliverToAgent !== "function") return { ok: false, reason: "Not available." };
    const key = it.agent + "/" + it.row.id;
    if (commentBusy.has(key) || Date.now() - lastComment < 1500) return { ok: false, reason: "Wait a moment, then try again." };
    commentBusy.add(key);
    try {
      const paths = [];
      for (const n of histNames(it)) { if (paths.length >= HIST_FILES_MAX) break; if (n === "message.md" || histFile(it, n)) paths.push(path.join(it.folder, n)); }
      const msg = "# Comment from " + owner() + " on a phone message\n\nRe: " + it.row.id + " (sent " + stripCtl(it.row.at) + ")\nFiles:\n" + paths.map((p) => "- " + p).join("\n") + "\n\n" + owner() + "'s note:\n" + note + "\n";
      lastComment = Date.now();   // set BEFORE the await so a second click during delivery is spaced too
      let res = null; try { res = await deliverToAgent(it.ap, msg, owner() + "'s comment on a past phone message"); } catch (e) { res = null; }
      if (res && res.delivered) { if (sentLogPath) { try { appendLine(sentLogPath, { id: "comment-" + it.row.id, to: it.agent, at: clock() }); } catch (e) { /* best effort */ } } return { ok: true, sent: true }; }
      return { ok: true, sent: false, reason: it.agent + " did not confirm receipt." };
    } finally { commentBusy.delete(key); }
  });
  handle("intake-audit", () => { const ap = localApprovals ? readJsonl(localApprovals) : readJsonl(approvalsFile()); return ap.ok ? { ok: true, records: ap.events.slice(-100).filter((r) => r && typeof r.id === "string").map((r) => ({ id: r.id, action: r.action, to: r.to || "", at: r.at })) } : ap; });
}

module.exports = { init };
