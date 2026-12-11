// v1.190.2 AN OWNER CLICK IS NEVER LOST (main process; no electron import, everything is injected). The asking agent is live in another chat
// (one-copy rule, v1.190.0), so nothing may be typed or started. The owner's answer is SAVED instead: a real click is sealed as usual, a note
// goes into the agent's <slug>_pending_notes.md (listed and answered with shared_tools\reply_ack.py), then the question is moved to answered\.
// RULES: the renderer only says WHICH ask and WHAT he chose; the note is built here from the ask FILE as it is now. The agent must really be
// live elsewhere (checked again here). If the note cannot be written nothing is resolved, and a seal made for this save is taken back.
"use strict";
const fs = require("fs"), path = require("path");
const DA = require("./dockAsks");
const RA = require("./research/replyAck");
const { pendingFileFor } = require("./research/write");
const AT = require("./renderer/also-to");

// one line, no control / direction characters: text from an ask file can never start a "## " header or a "> ANSWERED" line in the notes
const oneLine = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max || 600);
const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// the same matching as renderer/answer-once.js: folder or display name equal, or one starts with the ask's agent plus a space
// v1.194.3: an exact name wins over a prefix match anywhere in the list (a prefix could otherwise pick a longer-named agent first)
function matchAgent(askAgent, agents) {
  const a = norm(askAgent); if (!a) return null; const list = agents || [];
  return list.find((x) => a === norm(x.folderName) || a === norm(x.displayName))
    || list.find((x) => { const f = norm(x.folderName), d = norm(x.displayName); return f.indexOf(a + " ") === 0 || d.indexOf(a + " ") === 0; }) || null;
}

// read through a descriptor: src/syncGuard.js may serve readFileSync(path) from a cache (see dockAsks.readOne)
function readRaw(file) { const fd = fs.openSync(file, "r"); try { return fs.readFileSync(fd); } finally { fs.closeSync(fd); } }
function replaceFile(file, data) { const tmp = file + ".save.tmp"; fs.writeFileSync(tmp, data); try { fs.renameSync(tmp, file); } catch (e) { try { fs.unlinkSync(tmp); } catch (e2) { /* gone */ } throw e; } }

// request = { id, label, free, keep, click, shown }; current = the ask file as read just now
function check(r, current) {
  const c = r.free ? DA.checkReply({ id: r.id, text: r.label, shown: r.shown }, current) : DA.checkAnswer({ id: r.id, label: r.label, shown: r.shown }, current);
  if (!c.ok) return c;
  const answer = String(r.free ? c.text : r.label).trim();
  if (!answer) return { ok: false, error: "empty answer" };
  if (current.seal && (r.keep || String(current.seal.answer) !== answer)) return { ok: false, error: "this question already carries a different sealed answer" };
  return { ok: true, answer, ask: current };
}

function stamp(ms) { const d = new Date(ms), p = (x) => String(x).padStart(2, "0"); return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()); }

// o = { t, owner, folder, where, ask, answer, free, keep, sealed, why, noteId }
function noteBlock(o) {
  const who = o.owner, id = o.ask.id;
  const seal = o.keep ? "Not sealed: " + who + " chose to keep the question open. It is still open; resolve it when settled (python shared_tools\\ask_iddo.py resolve " + id + ")."
    : o.sealed ? "Sealed. Check it before acting: python shared_tools\\ask_iddo.py verify " + id + " --as \"" + oneLine(o.ask.agent, 60).replace(/["\\`$%#>]/g, "") + "\" (--as = your own agent name; required when the card names extra agents)"
    : "UNSEALED: " + o.why + " ask_iddo.py verify will not confirm it.";
  return "\n## " + stamp(o.t) + " - from " + who + " via THYRA (ask " + id + ")\n" +
    "Saved here because " + o.folder + " is working in " + o.where + ": nothing was typed or started. Read it at your next step and answer " + who + ".\n" +
    RA.markerLine(o.noteId) + "\n" +
    "When you have acted on it, run: python shared_tools\\reply_ack.py answered " + o.noteId + " --agent \"" + o.folder + "\" --note \"<what you did>\" (or add a line \"> ANSWERED <date> by <you>: <what you did>\" under this block).\n\n" +
    "Question: " + oneLine(o.ask.question, 1500) + "\n" +
    (oneLine(o.ask.context) ? "Context: " + oneLine(o.ask.context, 1000) + "\n" : "") +
    (o.free ? "His typed reply: " : "His answer (quick button): ") + oneLine(o.answer) + "\n" +
    seal + "\n";
}

function appendNote(file, folder, block) {
  let st = null;
  try { st = fs.lstatSync(file); } catch (e) { if (e.code !== "ENOENT") throw e; }
  if (st && !st.isFile()) throw Object.assign(new Error("not a file"), { code: "ENOTFILE" });
  fs.appendFileSync(file, (st ? "" : "# " + folder + " - pending notes\n") + block, "utf8");
}

// deps = { questionsDir, root, agents()->[{path,folderName,displayName}], foreignOwner(agentPath)->Promise<info|null>,
//          seal(id,text,via,shown)->{ok,error?}, owner()->string, now()?, log(line)? }
async function save(deps, request) {
  const r = request && typeof request === "object" ? request : {};
  const req = { id: typeof r.id === "string" ? r.id : "", label: typeof r.label === "string" ? r.label : "", free: r.free === true, keep: r.free === true && r.keep === true, click: r.click === true, shown: r.shown };
  const say = deps.log || (() => {});
  const no = (error) => { say("ask-save-elsewhere: " + (req.id.replace(/[^\w-]/g, "") || "?") + " not saved - " + error); return { ok: false, error }; };
  const read = () => DA.readOne(deps.questionsDir, req.id);
  const first = check(req, read());
  if (!first.ok) return no(first.error);
  let hit, other;
  try { hit = matchAgent(first.ask.agent, deps.agents()); } catch (e) { hit = null; }
  if (!hit || !hit.path || path.resolve(path.dirname(hit.path)).toLowerCase() !== path.resolve(deps.root).toLowerCase()) return no("the asking agent is not a known agent folder");
  try { other = await deps.foreignOwner(hit.path); } catch (e) { return no("could not check where the agent is live"); }
  if (!other) return no("the agent is not live in another chat");
  // synchronous from here on: no second save or click can slip in between the re-read and the move
  const c = check(req, read());
  if (!c.ok) return no(c.error);
  const ask = c.ask, answer = c.answer, folder = path.basename(hit.path), file = path.join(deps.questionsDir, req.id + ".json");
  let original;
  try { original = readRaw(file); } catch (e) { return no("could not read the question file"); }
  // v1.194.3: "sealed" is only ever the result of a real seal check: a seal made here, or a seal already in the file that VERIFIES (deps.checkSeal);
  // a planted seal object no longer counts. sealedAlso = the also_to list that seal signed (the renderer fans out only from it).
  let sealed = false, sealedAlso = [], madeSeal = false, why = "answered from the confirm window.";
  if (ask.seal) {
    let v; try { v = deps.checkSeal ? deps.checkSeal(ask) : { ok: false, error: "no seal check available" }; } catch (e) { v = { ok: false, error: e && e.message }; }
    sealed = !!(v && v.ok); if (sealed) sealedAlso = Array.isArray(v.also_to) ? v.also_to.slice() : [];
    else why = "the seal already in the question file does not verify (" + oneLine(v && (v.error || v.reason), 200) + ").";
  } else if (!req.keep && req.click) {
    let s; try { s = deps.seal(req.id, answer, req.free ? "typed" : "button", req.shown); } catch (e) { s = { ok: false, error: e && e.message }; }
    sealed = madeSeal = !!(s && s.ok);
    if (sealed) sealedAlso = Array.isArray(s.also_to) ? s.also_to.slice() : [];
    else why = "sealing his click failed (" + oneLine(s && s.error, 200) + ").";
  }
  const t = deps.now ? deps.now() : Date.now();
  const owner = oneLine(deps.owner && deps.owner(), 60) || "the user";
  const where = other.entrypoint === "claude-desktop" ? "a Claude desktop chat" : "a Claude session outside Agent Desktop";
  const noteId = RA.makeId(t, folder, req.id, answer);
  let notes;
  try {
    notes = pendingFileFor(deps.root, folder);
    appendNote(notes, folder, noteBlock({ t, owner, folder, where, ask, answer, free: req.free, keep: req.keep, sealed, why, noteId }));
  } catch (e) {
    // keep the ask exactly as it was: a sealed but still open file would refuse his next, different answer
    if (madeSeal) { try { replaceFile(file, original); } catch (e2) { say("ask-save-elsewhere: " + req.id + " could not take the seal back: " + (e2 && e2.code)); } }
    return no("the pending-notes file could not be written (" + ((e && e.code) || "error") + ")");
  }
  // v1.194.4 (review3 LOW-4): a list to fan out only for a real CLICK on a sealed, closing answer, and only names not already handed to a fan-out
  // (also_to_fanned_out in the question file): a seal left in an open file by an earlier save never fans out twice. Recorded BEFORE it is returned;
  // if the record cannot be written nothing is fanned out. v1.194.4 (review4 LOW-1): the record is {nonce, names} and counts only when its nonce is
  // the nonce of the seal that already verified here (never for a seal made in this save), so a marker planted before his click cannot suppress
  // the fan-out. (review4 LOW-2) every sealed name not fanned out is returned in fan_skipped with the real reason, for the card to show.
  let fan = [];
  const fanSkipped = [];
  const skip = (names, why) => names.forEach((name) => fanSkipped.push({ name, why }));
  if (sealed && !req.keep && req.click && sealedAlso.length) {
    let d = null;
    try { d = JSON.parse(readRaw(file).toString("utf8").replace(/^\ufeff/, "")); } catch (e) { d = null; }
    const nonce = d && d.seal && typeof d.seal.nonce === "string" ? d.seal.nonce : "";
    const prior = !madeSeal && ask.seal && typeof ask.seal.nonce === "string" ? ask.seal.nonce : null;
    const m = d && d.also_to_fanned_out;
    const done = prior && m && typeof m === "object" && m.nonce === prior && Array.isArray(m.names) ? m.names.filter((x) => typeof x === "string") : [];
    if (d && nonce) {
      const seen = new Set(done.map((x) => AT.key(x)));
      const todo = sealedAlso.filter((n) => !seen.has(AT.key(n)));
      skip(sealedAlso.filter((n) => seen.has(AT.key(n))), "already sent when this answer was first saved");
      if (todo.length) {
        try { d.also_to_fanned_out = { nonce, names: done.concat(todo) }; replaceFile(file, JSON.stringify(d, null, 1)); fan = todo; }
        catch (e) { skip(todo, "the fan-out record could not be written"); say("ask-save-elsewhere: " + req.id + " extras not fanned out: could not record them (" + (e && e.code) + ")"); }
      }
    } else { skip(sealedAlso, "the question file could not be read back"); say("ask-save-elsewhere: " + req.id + " extras not fanned out: the question file or its seal could not be read"); }
  }
  let resolved = false;
  if (!req.keep) {
    try {
      if (!sealed) {   // record what he chose (never a seal), so the answered file and the answer watchers show it
        const d = JSON.parse(readRaw(file).toString("utf8").replace(/^\ufeff/, ""));
        d.answer = answer; d.answered = new Date(t).toISOString(); d.answered_by = (req.click ? "Agent Desktop click" : "confirm window") + " (unsealed), saved to " + path.basename(notes);
        replaceFile(file, JSON.stringify(d, null, 1));
      }
    } catch (e) { say("ask-save-elsewhere: " + req.id + " could not record the answer in the question file: " + (e && e.code)); }
    try { fs.mkdirSync(path.join(deps.questionsDir, "answered"), { recursive: true }); fs.renameSync(file, path.join(deps.questionsDir, "answered", req.id + ".json")); resolved = true; }
    catch (e) { say("ask-save-elsewhere: " + req.id + " saved but could not be closed: " + (e && e.code)); }
  }
  const message = "Saved: " + oneLine(ask.agent, 80) + " is working in " + where + " and will read it from its notes" +
    (req.keep ? " (question stays open)" : resolved ? "" : " (the question could not be closed and may come back)");
  say("ask-save-elsewhere: " + req.id + " saved to " + path.basename(notes) + " (" + noteId + ", " + (sealed ? "sealed" : "unsealed") + (req.keep ? ", kept open" : "") + ")");
  return { ok: true, saved: true, message, resolved, kept: req.keep, sealed, also_to: fan, fan_skipped: fanSkipped, file: path.basename(notes), noteId };
}

module.exports = { save, matchAgent, noteBlock, check };
