// Products IPC (v1.165.0, main process). Read only: one channel, no argument. The library folder comes from the configuration (productsLibrary);
// the renderer can never make main read or open anything else.
"use strict";
const P = require("./productsData");

function init({ ipcMain, getMainWindow, cfg, disabled, log }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  const libDir = () => { try { return cfg.isReady("products") ? cfg.get("productsLibrary") : null; } catch (e) { return null; } };
  const roots = () => { try { const w = cfg.get("workspaceRoot"); return w ? [w] : []; } catch (e) { return []; } };
  ipcMain.handle("products-load", async (event) => {
    if (!guard(event)) { say("products-load refused: not the main window"); return { ok: false, reason: "unreadable" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      const r = P.load(libDir(), roots());
      if (!r.ok) return { ok: false, reason: r.reason };
      return { ok: true, items: r.items.map((e) => ({ id: e.id, name: e.name, kind: e.kind, stage: e.stage, summary: e.summary, notes: e.notes, images: e.images, tags: e.tags, added: e.added, demo: e.demo, modelMissing: !!e.modelMissing, model: e.model ? { kind: e.model.kind, name: e.model.name, size: e.model.size } : null })) };
    } catch (e) { say("products-load failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "unreadable" }; }
  });
  // products-model {id}: the 3D model of ONE product. The renderer sends only an id; main re-reads products.json, re-checks the path and returns the bytes
  // (STL or GLB, at most 80 MB). Anything wrong -> { ok:false, reason } and the page just keeps showing the picture.
  ipcMain.handle("products-model", async (event, arg) => {
    if (!guard(event)) { say("products-model refused: not the main window"); return { ok: false, reason: "refused" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      const id = arg && Number.isInteger(arg.id) ? arg.id : null;
      if (id == null) return { ok: false, reason: "bad-id" };
      const r = P.load(libDir(), roots());
      if (!r.ok) return { ok: false, reason: r.reason };
      const e = r.items.find((x) => x.id === id);
      if (!e || !e.model) return { ok: false, reason: "no-model" };
      const buf = await require("fs").promises.readFile(e.model.abs);
      return { ok: true, kind: e.model.kind, name: e.model.name, data: new Uint8Array(buf.buffer, buf.byteOffset, buf.length) };
    } catch (e) { say("products-model failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "unreadable" }; }
  });
}

module.exports = { init };
