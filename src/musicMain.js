// My Music IPC (v1.206.0, main process). The library folder comes from the configuration (musicLibrary); the renderer sends only a track id (and a
// rating / favorite / note), never a path. Channels: music-load, music-audio {id} (bytes of ONE audio file inside the library), music-set {id,...}
// (the only write: library.json rating/favorite/note), music-dispute {id} (text for the clipboard).
"use strict";
const M = require("./musicData");

function init({ ipcMain, getMainWindow, cfg, disabled, log }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  const libDir = () => { try { return cfg.isReady("music") ? cfg.get("musicLibrary") : null; } catch (e) { return null; } };
  const okId = (a) => (a && typeof a.id === "string" && /^[A-Za-z0-9_.-]{1,120}$/.test(a.id) ? a.id : null);
  const wrap = (name, fn) => ipcMain.handle(name, async (event, arg) => {
    if (!guard(event)) { say(name + " refused: not the main window"); return { ok: false, reason: "refused" }; }
    try { if (disabled && disabled()) return { ok: false, reason: "needs-setup" }; return await fn(arg); }
    catch (e) { say(name + " failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "failed" }; }
  });
  wrap("music-load", async () => { const r = M.load(libDir()); return r.ok ? { ok: true, items: r.items } : { ok: false, reason: r.reason }; });
  wrap("music-audio", async (arg) => {
    const id = okId(arg); if (!id) return { ok: false, reason: "bad-input" };
    const dir = libDir(), t = dir ? M.rawTrack(dir, id) : null; if (!t) return { ok: false, reason: "no-such-track" };
    const a = M.resolveAudio(dir, t.file); if (!a) return { ok: false, reason: "no-audio" };
    const data = require("fs").readFileSync(a.abs);
    return { ok: true, mime: a.mime, data };
  });
  wrap("music-set", async (arg) => {
    const id = okId(arg); if (!id) return { ok: false, reason: "bad-input" };
    const dir = libDir(); if (!dir) return { ok: false, reason: "needs-setup" };
    const patch = {}; if (arg.rating !== undefined) patch.rating = arg.rating; if (arg.favorite !== undefined) patch.favorite = arg.favorite; if (arg.note !== undefined) patch.note = arg.note;
    return M.setFields(dir, id, patch);
  });
  wrap("music-dispute", async (arg) => {
    const id = okId(arg); if (!id) return { ok: false, reason: "bad-input" };
    const dir = libDir(), txt = dir ? M.disputePack(dir, id) : null; return txt ? { ok: true, text: txt } : { ok: false, reason: "no-such-track" };
  });
}
module.exports = { init };
