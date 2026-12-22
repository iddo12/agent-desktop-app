// Prompt Maker window (v1.210.0): a small separate always-on-top window (like the THYRA dock) with a Record button, the task box, a live prompt
// preview, Copy, and the list of recent runs. Main-process side: window + remembered place + IPC. The prompt text itself is built by
// src/promptMaker.js, the run log by src/promptMakerStore.js. Nothing here touches other agents; it only reads/writes its own log and temp audio.
"use strict";
const fs = require("fs"), path = require("path"), cp = require("child_process");
const win = require("./approvalsWindow");
const store = require("./promptMakerStore");

const SIZE = { width: 420, height: 560 }, MIN = { width: 320, height: 380 };
const MAX_AUDIO = 25 * 1024 * 1024;

// The run log holds task text (may be private / client data): it lives under the workspace config's scratch_root (a local drive, never Dropbox/NAS),
// the same key report_outcome.py reads. PM_RUNS_LOG overrides it; without a config it falls back to the app's own userData folder.
function runsLog(root, userData) {
  if (process.env.PM_RUNS_LOG) return process.env.PM_RUNS_LOG;
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "shared_tools", "workspace_config.json"), "utf8").replace(/^﻿/, ""));
    if (cfg && typeof cfg.scratch_root === "string" && cfg.scratch_root) return path.join(cfg.scratch_root, "prompt_maker", "runs.jsonl");
  } catch (e) { /* no config: fall through */ }
  return path.join(userData, "prompt-maker-runs.jsonl");
}

// workspace-relative locations (AD lives two folders below the workspace root; nothing is hard-coded to a machine)
function paths(userData) {
  const root = path.join(__dirname, "..", "..");
  return {
    state: path.join(userData, "prompt-maker-window.json"),
    tmp: path.join(userData, "prompt-maker-tmp"),
    log: runsLog(root, userData),
    transcribe: path.join(root, "shared_tools", "transcribe", "transcribe.py"),
    report: path.join(root, "shared_tools", "prompt_maker", "report_outcome.py"),   // absolute: agents run from their own folder
  };
}

// register(deps): deps = { app, BrowserWindow, ipcMain, screen, session, getMain, owner }  (all injected so tests and AD 2.0 can reuse it)
function register(deps) {
  const { app, BrowserWindow, ipcMain, screen, session } = deps;
  const P = paths(app.getPath("userData"));
  let w = null, saveTimer = null, settled = false;
  const workAreas = () => { const prim = screen.getPrimaryDisplay(); return [prim.workArea].concat(screen.getAllDisplays().filter((d) => d.id !== prim.id).map((d) => d.workArea)); };
  const mine = (e) => !!(w && !w.isDestroyed() && e.sender === w.webContents);
  const fromMain = (e) => { try { const m = deps.getMain && deps.getMain(); return !!(m && !m.isDestroyed() && e.sender === m.webContents); } catch (x) { return false; } };
  const save = (open) => {
    if (!w || w.isDestroyed()) return;
    win.writeState(P.state, { open: !!open, onTop: w.isAlwaysOnTop(), collapsed: false, bounds: w.getNormalBounds(), full: null });
  };

  function open() {
    if (w && !w.isDestroyed()) { if (w.isMinimized()) w.restore(); w.show(); w.focus(); return; }
    const st = win.readState(P.state);
    const b = win.clampBounds(st.bounds || { x: 0, y: 0, width: SIZE.width, height: SIZE.height }, workAreas(), MIN);
    const partition = "persist:prompt-maker";   // its own session so the microphone permission is limited to this window
    const ses = session.fromPartition(partition);
    ses.setPermissionRequestHandler((wc, perm, cb) => cb(perm === "media" && w && !w.isDestroyed() && wc === w.webContents));
    ses.setPermissionCheckHandler((wc, perm) => perm === "media" && !!w && !w.isDestroyed() && wc === w.webContents);
    w = new BrowserWindow({
      ...b, minWidth: MIN.width, minHeight: MIN.height, show: false, autoHideMenuBar: true, title: "Prompt Maker", backgroundColor: "#f6f8fb", skipTaskbar: true,
      webPreferences: { preload: path.join(__dirname, "prompt-window-preload.js"), contextIsolation: true, nodeIntegration: false, sandbox: true, partition },
    });
    const me = w;
    me.setMenuBarVisibility(false);
    if (st.onTop) me.setAlwaysOnTop(true, "floating");
    me.webContents.on("will-navigate", (e) => e.preventDefault());
    me.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    const target = b, reapply = () => { try { if (!me.isDestroyed()) me.setBounds(target); } catch (e) { /* cosmetic */ } };
    me.once("ready-to-show", () => { if (!me.isDestroyed()) me.showInactive(); reapply(); setTimeout(reapply, 300); });
    settled = false; setTimeout(() => { settled = true; save(true); }, 2000);
    const later = () => { if (!settled) return; clearTimeout(saveTimer); saveTimer = setTimeout(() => save(true), 400); };
    me.on("move", later); me.on("resize", later);
    me.on("closed", () => { clearTimeout(saveTimer); w = null; });
    me.loadFile(path.join(__dirname, "renderer", "prompt-window.html"));
  }

  ipcMain.handle("pm-open", (e) => { if (!fromMain(e) && !mine(e)) return { ok: false }; open(); return { ok: true }; });
  ipcMain.handle("pm-window", (e, req) => {
    if (!mine(e)) return { ok: false };
    const a = req && req.action;
    if (a === "close") { save(false); w.close(); return { ok: true }; }
    if (a === "ontop-toggle") { const on = !w.isAlwaysOnTop(); w.setAlwaysOnTop(on, on ? "floating" : "normal"); save(true); return { ok: true, onTop: on }; }
    if (a === "state") return { ok: true, onTop: w.isAlwaysOnTop() };
    return { ok: false };
  });
  ipcMain.handle("pm-info", (e) => {
    if (!mine(e)) return { ok: false };
    let owner = ""; try { owner = String(deps.owner ? deps.owner() : "") || ""; } catch (x) { /* none */ }
    return { ok: true, owner, reportCmd: 'python "' + P.report + '"', runId: store.newId(new Date()) };
  });
  ipcMain.handle("pm-save-run", (e, rec) => {
    if (!mine(e) || !rec || typeof rec !== "object") return { ok: false };
    try { store.appendRun(P.log, rec); return { ok: true }; } catch (x) { return { ok: false, error: String(x && x.message || x) }; }
  });
  ipcMain.handle("pm-runs", (e) => { if (!mine(e)) return { ok: false, runs: [] }; return { ok: true, runs: store.readRuns(P.log, Date.now(), 30) }; });
  ipcMain.handle("pm-transcribe", (e, req) => {
    if (!mine(e)) return Promise.resolve({ ok: false, error: "not allowed" });
    return transcribe(P, req);
  });
  return { open, paths: P };
}

// audio (ArrayBuffer / Uint8Array webm) -> temp file -> transcribe.py -> text; temp files are always deleted
function transcribe(P, req) {
  return new Promise((resolve) => {
    let buf; try { buf = Buffer.from(req && req.audio); } catch (e) { return resolve({ ok: false, error: "no audio" }); }
    if (!buf.length || buf.length > MAX_AUDIO) return resolve({ ok: false, error: buf.length ? "audio too long" : "no audio" });
    const lang = req.lang === "he" ? "he" : "en";
    const base = path.join(P.tmp, "pm-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6)), audio = base + ".webm", txt = base + ".txt";
    const clean = () => { for (const f of [audio, txt]) { try { fs.unlinkSync(f); } catch (e) { /* gone */ } } };
    try { fs.mkdirSync(P.tmp, { recursive: true }); fs.writeFileSync(audio, buf); } catch (e) { return resolve({ ok: false, error: "cannot write temp file" }); }
    const args = [P.transcribe, audio].concat(lang === "he" ? ["--lang", "he"] : []);
    let done = false;
    const finish = (r) => { if (done) return; done = true; clean(); resolve(r); };
    let child;
    try { child = cp.spawn("python", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] }); } catch (e) { return finish({ ok: false, error: "python not available" }); }
    const timer = setTimeout(() => { try { child.kill(); } catch (e) { /* gone */ } finish({ ok: false, error: "transcription timed out" }); }, 120000);
    let err = ""; if (child.stderr) child.stderr.on("data", (d) => { if (err.length < 4000) err += d; });
    child.on("error", () => { clearTimeout(timer); finish({ ok: false, error: "python not available" }); });
    child.on("close", () => {
      clearTimeout(timer);
      let text = ""; try { text = fs.readFileSync(txt, "utf8").trim(); } catch (e) { /* none */ }
      finish(text ? { ok: true, text } : { ok: false, error: /faster_whisper/.test(err) ? "the Hebrew engine (faster-whisper) is not installed for this Python; use English or type" : "no text came back" });
    });
  });
}
module.exports = {
  runsLog, register, transcribe, paths, SIZE, MIN };
