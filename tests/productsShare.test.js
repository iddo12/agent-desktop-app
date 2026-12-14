// v1.201.0: the SmallRig page switch. products-share runs only products.py share <id> on|off --partner SmallRig; bad input never reaches it.
"use strict";
const assert = require("assert");
const path = require("path"), fs = require("fs"), os = require("os");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pshare-"));
fs.mkdirSync(path.join(dir, "products"));
fs.writeFileSync(path.join(dir, "products", "products.py"), "#");
const py = path.join(dir, "py.exe"); fs.writeFileSync(py, "");
const handlers = {}; const calls = [], envs = [];
const win = { webContents: { mainFrame: null }, isDestroyed: () => false };
const ev = { sender: win.webContents };
const cfg = { isReady: () => true, get: (k) => ({ sharedTools: dir, pythonExe: py, productsLibrary: dir, workspaceRoot: dir })[k] };
require("../src/productsMain").init({ ipcMain: { handle: (c, f) => { handlers[c] = f; } }, getMainWindow: () => win, cfg, disabled: () => false, log: () => {},
  execFile: (exe, args, opts, cb) => { calls.push(args.slice(1)); envs.push(opts && opts.env && opts.env.PRODUCTS_LIBRARY_DIR); cb(null, "", ""); } });
  fs.writeFileSync(path.join(dir, "products.json"), JSON.stringify({ products: [{ id: 1, name: "a", shared_with: ["SmallRig"] }, { id: 2, name: "b" }, { id: 9, name: "mine", kind: "personal" }] }));
(async () => {
  let r = await handlers["products-share"](ev, { id: 1, on: true });
  assert.strictEqual(r.ok, true); assert.deepStrictEqual(calls[0], ["share", "1", "on", "--partner", "SmallRig"]);
  r = await handlers["products-share"](ev, { id: 1, on: false }); assert.deepStrictEqual(calls[1], ["share", "1", "off", "--partner", "SmallRig"]);
  for (const bad of [{ id: "7; rm", on: true }, { id: 0, on: true }, { id: 1.5, on: true }, { id: 3, on: "yes" }, null]) { r = await handlers["products-share"](ev, bad); assert.strictEqual(r.ok, false); }
  r = await handlers["products-share"]({ sender: {} }, { id: 1, on: true }); assert.strictEqual(r.ok, false);
  const P = require("../src/productsData");
  r = await handlers["products-share"](ev, { id: 9, on: true }); assert.strictEqual(r.reason, "personal");
  r = await handlers["products-share"](ev, { id: 77, on: true }); assert.strictEqual(r.reason, "no-such-product");
  assert.strictEqual(calls.length, 2); assert.deepStrictEqual(envs, [dir, dir]);   // the configured products folder reaches products.py
  const l = P.load(dir, []); assert.strictEqual(l.items[0].sharedSmallRig, true); assert.strictEqual(l.items[1].sharedSmallRig, false);
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("productsShare tests passed");
})().catch((e) => { console.error(e); process.exit(1); });
