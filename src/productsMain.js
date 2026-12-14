// Products IPC (v1.165.0, main process). Read only: one channel, no argument. The library folder comes from the configuration (productsLibrary);
// the renderer can never make main read or open anything else.
"use strict";
const P = require("./productsData");

function init({ ipcMain, getMainWindow, cfg, disabled, log, execFile: execFileImpl }) {
  const say = typeof log === "function" ? log : () => {};
  const guard = (event) => {
    const w = typeof getMainWindow === "function" ? getMainWindow() : null;
    const wc = w && !(typeof w.isDestroyed === "function" && w.isDestroyed()) ? w.webContents : null;
    return !!(wc && event && event.sender === wc && (!event.senderFrame || !wc.mainFrame || event.senderFrame === wc.mainFrame));
  };
  const libDir = () => { try { return cfg.isReady("products") ? cfg.get("productsLibrary") : null; } catch (e) { return null; } };
  const roots = () => { try { const w = cfg.get("workspaceRoot"); return w ? [w] : []; } catch (e) { return []; } };
  // v1.201.0 products-share {id, on}: the ONLY write. Main runs the shared tool "products.py share <id> on|off --partner SmallRig" (fixed arguments,
  // id must be a whole number, on a boolean); products.json is never written from here. The tool alone decides what is stored.
  const sharePlan = () => {
    try {
      const tools = cfg.get("sharedTools"), py = cfg.get("pythonExe");
      if (!tools || !py) return null;
      const script = require("path").join(tools, "products", "products.py"), fs = require("fs");
      return fs.statSync(script).isFile() && fs.statSync(py).isFile() ? { python: py, script } : null;
    } catch (e) { return null; }
  };
  ipcMain.handle("products-share", async (event, arg) => {
    if (!guard(event)) { say("products-share refused: not the main window"); return { ok: false, reason: "refused" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      const id = arg && Number.isInteger(arg.id) && arg.id > 0 ? arg.id : null;
      if (id == null || !arg || typeof arg.on !== "boolean") return { ok: false, reason: "bad-input" };
      const plan = sharePlan();
      if (!plan) return { ok: false, reason: "not-available" };
      const cur = P.load(libDir(), roots());
      const ent = cur.ok ? cur.items.find((x) => x.id === id) : null;
      if (!ent) return { ok: false, reason: "no-such-product" };
      if (ent.kind === "personal") return { ok: false, reason: "personal" };
      const run = execFileImpl || require("child_process").execFile;
      return await new Promise((resolve) => {
        run(plan.python, [plan.script, "share", String(id), arg.on ? "on" : "off", "--partner", "SmallRig"], { timeout: 20000, windowsHide: true, encoding: "utf8", shell: false, env: Object.assign({}, process.env, libDir() ? { PRODUCTS_LIBRARY_DIR: libDir() } : {}) }, (err) => {
          if (err) { say("products-share failed: code=" + (err.code != null ? err.code : "unknown")); resolve({ ok: false, reason: "failed" }); return; }
          resolve({ ok: true, id, on: arg.on });
        });
      });
    } catch (e) { say("products-share failed: code=" + (e && e.code ? e.code : "unknown")); return { ok: false, reason: "failed" }; }
  });
  ipcMain.handle("products-load", async (event) => {
    if (!guard(event)) { say("products-load refused: not the main window"); return { ok: false, reason: "unreadable" }; }
    try {
      if (disabled && disabled()) return { ok: false, reason: "needs-setup" };
      const r = P.load(libDir(), roots());
      if (!r.ok) return { ok: false, reason: r.reason };
      return { ok: true, canShare: !!sharePlan(), items: r.items.map((e) => ({ id: e.id, name: e.name, kind: e.kind, stage: e.stage, summary: e.summary, notes: e.notes, images: e.images, tags: e.tags, added: e.added, demo: e.demo, sharedSmallRig: !!e.sharedSmallRig, modelMissing: !!e.modelMissing, model: e.model ? { kind: e.model.kind, name: e.model.name, size: e.model.size } : null })) };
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
