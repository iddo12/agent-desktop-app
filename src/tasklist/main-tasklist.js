// TASK LIST IPC (main process). Reads the fleet task stores (<sharedReports>/tasks/<agent>.json) and changes them ONLY through tasks.py
// (one writer logic: lock + atomic replace live there). The renderer sends an agent name and an action, never a path. Live updates: the store
// folder is watched and the window is told "tasklist-changed" (debounced); the view re-reads. Nothing leaves this PC.
"use strict";
const fs = require("fs");
const path = require("path");
const L = require("./tasklistLogic");
const { isSyncConflictCopy } = require("../syncConflict");
const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_ROWS = 400;

function init({ ipcMain: raw, getMainWindow, log, cfg, run, now, watch, setupHint, deliverToAgent, agentPathFor }) {
  // Host-specific wording for "where to fix this" (Agent Desktop has a Setup screen; the standalone app has a Choose folder button).
  const hint = setupHint || { workspace: "Open Setup and fill in sharedReports.", tool: "Open Setup." };
  const say = typeof log === "function" ? log : () => {};
  const localIso = () => { const d = new Date(), z = (n) => String(n).padStart(2, "0"); return d.getFullYear() + "-" + z(d.getMonth() + 1) + "-" + z(d.getDate()) + "T" + z(d.getHours()) + ":" + z(d.getMinutes()) + ":" + z(d.getSeconds()); };   // tasks.py writes LOCAL dates; a UTC clock showed 'done today' as 0 between 00:00 and 02:00
  const clock = now || localIso;
  const wc = () => { try { const w = getMainWindow(); return w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null; } catch (e) { return null; } };
  const handle = (channel, fn) => raw.handle(channel, async (event, arg) => {
    try {
      const c = wc();
      if (!c || !event || event.sender !== c || !event.senderFrame || event.senderFrame !== c.mainFrame) { say(channel + " refused: not the main window"); return { ok: false, reason: "Not allowed." }; }
      if (arg !== undefined && arg !== null) { if (typeof arg !== "object" || Array.isArray(arg)) return { ok: false, reason: "Bad request." }; if (JSON.stringify(arg).length > 2000) return { ok: false, reason: "That request is too large." }; }
    } catch (x) { return { ok: false, reason: "Not allowed." }; }
    try { return await fn(arg || {}); } catch (x) { say(channel + " failed: code=" + (x && x.code ? x.code : "unknown")); return { ok: false, reason: "That did not work." }; }
  });

  const owner = () => cfg("ownerName") || "the user";
  const storeDir = () => { const r = cfg("sharedReports"); return r ? path.join(r, "tasks") : null; };
  // tasks.py is a separate process: the app's read cache (syncGuard) does not see its writes, so a re-read right after a move returned the OLD order
  // and the dropped task snapped back (Iddo 2026-10-22). Forget the cached copy of the store that tool run just changed.
  const forget = (args) => { try { const i = args.indexOf("--agent"), d = storeDir(); if (i >= 0 && d && typeof args[i + 1] === "string") require("../syncGuard").drop(path.join(d, args[i + 1] + ".json")); } catch (e) { /* cache hygiene only */ } };
  const runRaw = run || ((args) => new Promise((resolve) => {
    const py = cfg("pythonExe"), tool = cfg("tasksTool");
    if (!py || !tool) return resolve({ ok: false, reason: "Python or tasks.py is not set up. " + hint.tool });
    require("child_process").execFile(py, [tool].concat(args), { timeout: 20000, windowsHide: true }, (err, out, errOut) => resolve(err ? { ok: false, reason: "The task tool did not accept that." } : { ok: true, out: String(out || "") }));
  }));
  const runTool = async (args) => { const r = await runRaw(args); forget(args); return r; };

  function agentNames() {
    const d = storeDir(); if (!d) return null;
    try { return fs.readdirSync(d).filter((f) => /\.json$/i.test(f) && !/\.tmp$/i.test(f) && !isSyncConflictCopy(f)).map((f) => f.slice(0, -5)).filter((n) => L.AGENT_OK.test(n)).sort((a, b) => a.localeCompare(b)).slice(0, 200); }
    catch (e) { return e && e.code === "ENOENT" ? [] : null; }
  }
  function readStore(agent) {
    const d = storeDir(); if (!d) return null;
    try {
      const f = path.join(d, agent + ".json");
      if (path.dirname(path.resolve(f)).toLowerCase() !== path.resolve(d).toLowerCase()) return null;
      const st = fs.statSync(f); if (!st.isFile() || st.size > MAX_STORE_BYTES) return null;
      const j = JSON.parse(fs.readFileSync(f, "utf8").replace(/^﻿/, ""));
      return { agent, items: Array.isArray(j.items) ? j.items : [], archive: Array.isArray(j.archive) ? j.archive : [], auto: !!(j.settings && j.settings.autoContinue) };
    } catch (e) { return null; }
  }
  // Iddo's switch "always continue to the next task, even after a handoff": the global flag lives next to the task folder, the per-agent flag in the store
  function globalAuto() {
    const r = cfg("sharedReports"); if (!r) return false;
    try { const f = path.join(r, "task_list_settings.json"); if (fs.statSync(f).size > 4096) return false; return JSON.parse(fs.readFileSync(f, "utf8").replace(/^\uFEFF/, "")).autoContinue === true; } catch (e) { return false; }
  }
  const known = (agent) => { const n = agentNames(); return typeof agent === "string" && n && n.includes(agent); };

  let watcher = null, timer = null;
  function startWatch() {
    if (watcher) return; const d = storeDir(); if (!d) return;
    try {
      const w = (watch || fs.watch);
      watcher = w(d, { persistent: false }, () => { clearTimeout(timer); timer = setTimeout(() => { const c = wc(); if (c) { try { c.send("tasklist-changed"); } catch (e) { /* window gone */ } } }, 500); });
      if (watcher && watcher.on) watcher.on("error", () => { watcher = null; });
    } catch (e) { watcher = null; }
  }

  handle("tasklist-load", (a) => {
    const d = storeDir(); if (!d) return { ok: false, reason: "The shared reports folder is not set. " + hint.workspace };
    const names = agentNames(); if (!names) return { ok: false, reason: "The task folder could not be read." };
    startWatch();
    const want = a.agent && a.agent !== "all" ? (known(a.agent) ? [a.agent] : []) : names;
    if (a.agent && a.agent !== "all" && !want.length) return { ok: false, reason: "That agent has no task list." };
    const stores = want.map(readStore).filter(Boolean);
    const sum = L.summarize(stores, clock());
    const perAgent = names.map((n) => { const s = stores.find((x) => x.agent === n); return { agent: n }; });
    return { ok: true, agents: perAgent, counts: sum.counts, rows: sum.rows.slice(0, MAX_ROWS), truncated: sum.rows.length > MAX_ROWS, canReorder: want.length === 1, auto: { global: globalAuto(), agent: want.length === 1 && stores[0] ? stores[0].auto : null }, canWrite: !!(cfg("pythonExe") && cfg("tasksTool")), at: clock() };
  });

  handle("tasklist-move", async (a) => {
    if (!known(a.agent)) return { ok: false, reason: "Pick one agent first." };
    if (!["up", "down", "top", "bottom", "to", "before", "after"].includes(a.dir) || typeof a.id !== "string") return { ok: false, reason: "Bad request." };
    const s = readStore(a.agent); if (!s) return { ok: false, reason: "That task list could not be read." };
    const rows = L.summarize([s], clock()).rows;
    const args = L.moveArgs(rows, a.id, a.dir, a.target); if (!args) { say("tasklist-move: no move computed for dir=" + a.dir); return { ok: true, changed: false }; }
    say("tasklist-move: " + a.dir + " run " + args.slice(2).join(" ").length + "ch");
    let r = await runTool(["--agent", a.agent].concat(args)); if (!r.ok) say("tasklist-move: tasks.py failed");
    // Drag and drop must STICK: re-read the store and check the task really sits where it was dropped; if not, say so in the log and run the move once more (Iddo 2026-10-22: the first drop snapped back).
    if (r.ok && (a.dir === "before" || a.dir === "after") && typeof a.target === "string") {
      const placed = () => { const s2 = readStore(a.agent); if (!s2) return null; const live = L.summarize([s2], clock()).rows.filter((x) => x.group !== "finished"); const i = live.findIndex((x) => x.id === a.id), t = live.findIndex((x) => x.id === a.target); return i < 0 || t < 0 ? null : (a.dir === "before" ? i + 1 === t : i === t + 1); };
      let ok = placed();
      if (ok === false) { try { const s3 = readStore(a.agent), lv = L.summarize([s3], clock()).rows.filter((x) => x.group !== "finished"), i3 = lv.findIndex((x) => x.id === a.id), t3 = lv.findIndex((x) => x.id === a.target); say("tasklist-move: DIAG i=" + i3 + " t=" + t3 + " live=" + lv.length + " around=" + lv.slice(Math.max(0, Math.min(i3, t3) - 1), Math.max(i3, t3) + 2).map((x) => x.id.slice(0, 12) + ":" + x.group[0] + ":" + x.order).join(",")); } catch (e) { say("tasklist-move: DIAG failed"); } say("tasklist-move: NOT applied, retrying once; out=" + String(r.out || "").slice(0, 80)); const rows2 = L.summarize([readStore(a.agent) || s], clock()).rows; const args2 = L.moveArgs(rows2, a.id, a.dir, a.target); if (args2) { r = await runTool(["--agent", a.agent].concat(args2)); ok = placed(); } say("tasklist-move: after retry placed=" + ok); }
      else say("tasklist-move: placed=" + ok);
    }
    return r.ok ? { ok: true, changed: true } : r;
  });
  // Remove a task nobody needs any more: tasks.py --cancel moves it to the archive (kept, not counted as done); the batch id lets Undo bring it back.
  handle("tasklist-cancel", async (a) => {
    say("tasklist-cancel: called");
    if (!known(a.agent)) return { ok: false, reason: "That agent has no task list." };
    if (typeof a.id !== "string" || !L.ID_OK.test(a.id)) return { ok: false, reason: "Bad request." };
    const s = readStore(a.agent); if (!s || !s.items.some((i) => i && i.id === a.id)) return { ok: false, reason: "That task is not in the list any more." };
    const batch = require("crypto").randomBytes(8).toString("hex");
    const r = await runTool(["--agent", a.agent, "--cancel", a.id, "--batch", batch]); say("tasklist-cancel: " + (r.ok ? "ok" : "FAILED")); return r.ok ? { ok: true, batch } : r;
  });
  // ---- Row actions for Iddo (v1.191.5). Every one goes through tasks.py; the renderer sends an agent, a task id and an action name, never a path or a date.
  const itemOf = (agent, id) => { const s = readStore(agent); return s ? s.items.find((i) => i && i.id === id) || null : null; };
  const rowOk = (a) => { if (!known(a.agent)) return { ok: false, reason: "That agent has no task list." }; if (typeof a.id !== "string" || !L.ID_OK.test(a.id)) return { ok: false, reason: "Bad request." }; const it = itemOf(a.agent, a.id); return it ? { ok: true, it } : { ok: false, reason: "That task is not in the list any more." }; };
  // Done: tasks.py --close (it also clears the questions that task raised). Undo = --reopen --keep-started (+ back to blocked when it was), nothing else is touched.
  handle("tasklist-done", async (a) => {
    const c = rowOk(a); if (!c.ok) return c; if (c.it.status === "done") return { ok: false, reason: "That task is already finished." };
    const r = await runTool(["--agent", a.agent, "--close", a.id, "--note", "Closed by " + owner() + " from the Task List"]); say("tasklist-done: " + (r.ok ? "ok" : "FAILED"));
    if (!r.ok) return r;
    // --close prints "resolved N linked question(s): id, id" for the THYRA questions it closed; Undo must reopen exactly those (never answered ones)
    const m = /linked question\(s\): ([^\r\n]*)/.exec(String(r.out || "")), asks = m ? m[1].split(",").map((x) => x.trim()).filter((x) => /^[A-Za-z0-9._-]{1,80}$/.test(x)).slice(0, 20) : [];
    return { ok: true, was: c.it.status === "blocked" ? "blocked" : "open", asks };
  });
  handle("tasklist-reopen", async (a) => {
    const c = rowOk(a); if (!c.ok) return c; if (c.it.status !== "done") return { ok: true };
    const asks = Array.isArray(a.asks) ? a.asks.filter((x) => typeof x === "string" && /^[A-Za-z0-9._-]{1,80}$/.test(x)).slice(0, 20) : [];
    let r = await runTool(["--agent", a.agent, "--reopen", a.id, "--keep-started"].concat(asks.length ? ["--restore-asks", asks.join(",")] : []));
    if (r.ok && a.was === "blocked") r = await runTool(["--agent", a.agent, "--update", a.id, "--status", "blocked"]);
    return r.ok ? { ok: true } : r;
  });
  // Snooze: hide until a day (today + days, computed here) - tasks.py --snooze stores snoozeUntil; the task is not changed otherwise.
  handle("tasklist-snooze", async (a) => {
    const c = rowOk(a); if (!c.ok) return c;
    const days = a.days === undefined ? 7 : a.days; if (!Number.isInteger(days) || days < 1 || days > 365) return { ok: false, reason: "Bad request." };
    const until = L.addDays(L.dayOf(clock()), days);
    const r = await runTool(["--agent", a.agent, "--snooze", a.id, "--until", until]); say("tasklist-snooze: " + (r.ok ? "ok" : "FAILED"));
    return r.ok ? { ok: true, until } : r;
  });
  handle("tasklist-unsnooze", async (a) => { const c = rowOk(a); if (!c.ok) return c; const r = await runTool(["--agent", a.agent, "--unsnooze", a.id]); return r.ok ? { ok: true } : r; });
  // Reply: the text goes to the owning agent through the same verified delivery as My Daily decision answers / Intake comments (deliverToAgent), THEN
  // it is saved as a note on the task and "needs Iddo" is cleared (tasks.py --reply). A failed delivery records nothing, so the box can be sent again.
  // Without a delivery function (standalone app) it is saved as a note only and the answer says so. One reply per task at a time.
  const replyBusy = new Set();
  handle("tasklist-reply", async (a) => {
    const c = rowOk(a); if (!c.ok) return c; if (c.it.status === "done") return { ok: false, reason: "That task is already finished." };
    const text = typeof a.text === "string" ? L.clip(a.text.replace(/\r\n?/g, "\n"), 1500).trim() : ""; if (!text) return { ok: false, reason: "Write your answer first." };
    const key = a.agent + "/" + a.id; if (replyBusy.has(key)) return { ok: false, reason: "Wait a moment, then try again." };
    replyBusy.add(key);
    try {
      let sent = false;
      if (typeof deliverToAgent === "function" && typeof agentPathFor === "function") {
        const ap = agentPathFor(a.agent); if (!ap) return { ok: false, reason: "That agent was not found, so nothing was sent." };
        const title = L.clip(String(c.it.plain || c.it.title || ""), 200).replace(/\s+/g, " ");
        const msg = "Reply from " + owner() + " on your task \"" + title + "\" (id " + a.id + "):\n\n" + text + "\n\n(Sent from the Task List. It is saved as a note on the task and the task no longer shows as needing " + owner() + ".)";
        let res = null; try { res = await deliverToAgent(ap, msg, owner() + "'s reply from the Task List"); } catch (e) { res = null; }
        if (res && res.dry) return { ok: false, reason: "Test mode: nothing was sent." };
        if (!(res && (res.delivered || (res.via && !res.aborted)))) { say("tasklist-reply: delivery failed"); return { ok: false, reason: a.agent + " did not take the message (it may not be running, or its input is busy). Nothing was saved; try again." }; }
        sent = true;
      }
      const r = await runTool(["--agent", a.agent, "--reply", a.id, "--note", text]); say("tasklist-reply: sent=" + sent + " note=" + (r.ok ? "ok" : "FAILED"));
      if (!r.ok) return sent ? { ok: true, sent: true, noteSaved: false } : r;
      return { ok: true, sent, noteSaved: true };
    } finally { replyBusy.delete(key); }
  });
  // Clear tags what it archives with one batch id and reports which agents it really cleared; Undo restores exactly that batch (never an older clear).
  handle("tasklist-clear", async (a) => {
    const targets = a.agent && a.agent !== "all" ? (known(a.agent) ? [a.agent] : []) : (agentNames() || []);
    const batch = require("crypto").randomBytes(8).toString("hex");
    const cleared = []; let failed = 0;
    for (const ag of targets) {
      const s = readStore(ag); if (!s || !s.items.some((i) => i && i.status === "done")) continue;
      const r = await runTool(["--agent", ag, "--clear-finished", "--batch", batch]); if (r.ok) cleared.push(ag); else failed++;
    }
    return failed ? { ok: false, reason: "Some lists could not be cleared." } : { ok: true, cleared: cleared.length, batch: cleared.length ? batch : null, agents: cleared };
  });
  handle("tasklist-undo", async (a) => {
    if (typeof a.batch !== "string" || !/^[0-9a-f]{8,64}$/.test(a.batch)) return { ok: false, reason: "Nothing to undo." };
    let failed = 0;
    for (const ag of agentNames() || []) {
      const s = readStore(ag); if (!s || !s.archive.some((i) => i && i.archiveBatch === a.batch)) continue;
      const r = await runTool(["--agent", ag, "--unarchive-batch", a.batch]); if (!r.ok) failed++;
    }
    return failed ? { ok: false, reason: "Some lists could not be restored." } : { ok: true };
  });
  handle("tasklist-auto", async (a) => {
    if (typeof a.on !== "boolean") return { ok: false, reason: "Bad request." };
    const all = !a.agent || a.agent === "all";
    if (!all && !known(a.agent)) return { ok: false, reason: "That agent has no task list." };
    const r = await runTool((all ? [] : ["--agent", a.agent]).concat(["--auto-continue", a.on ? "on" : "off"], all ? ["--global"] : []));
    return r.ok ? { ok: true } : r;
  });
  return { stop() { clearTimeout(timer); try { if (watcher && watcher.close) watcher.close(); } catch (e) { /* closed */ } watcher = null; } };
}

module.exports = { init };
