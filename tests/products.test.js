// node tests/products.test.js - Products tile (v1.165.0): loader (validation, containment, stage), tab filters, config + wiring. Temp folders only.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const P = require("../src/productsData");
const F = require("../src/productsFilter");
const { createAppConfig } = require("../src/appConfig");
const features = require("../src/features");
let n = 0, fails = 0;
const pending = [];
const t = (name, fn) => {
  n++;
  const ok = () => console.log("ok   " + name);
  const bad = (e) => { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); };
  try { const r = fn(); if (r && typeof r.then === "function") pending.push(r.then(ok, bad)); else ok(); } catch (e) { bad(e); }
};
const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adproducts-"));
const lib = path.join(tmp, "lib"); fs.mkdirSync(path.join(lib, "images"), { recursive: true });
const outside = path.join(tmp, "outside.png"); fs.writeFileSync(outside, "x");
for (const f of ["a1.png", "a2.jpg", "b1.webp", "c1.png"]) fs.writeFileSync(path.join(lib, "images", f), "x");
fs.writeFileSync(path.join(lib, "images", "bad.exe"), "x");
const products = [
  { id: 1, name: "Idea one", stage: "idea", summary: "just a sketch", tags: ["clamp", "x"], images: ["images/a1.png"] },
  { id: 2, name: "Proto two", stage: "prototype", summary: "printed", notes: "v2 fits", images: ["images/a2.jpg", "images/b1.webp", "../outside.png", "images/bad.exe", "images/missing.png", "images/a2.jpg"] },
  { id: 3, name: "Done three", stage: "released", images: ["images/c1.png"] },
  { id: 6, name: "Cad six", stage: "cad" }, { id: 7, name: "Old name", stage: "product" },
  { id: 4, name: "Weird stage", stage: "banana", images: [] },
  { id: 5, name: "Escapes", stage: "idea", images: ["../outside.png"] },
  { id: 1, name: "Duplicate id" }, { id: "x", name: "Bad id" }, { id: 0, name: "zero" }, null, "str",
];
fs.writeFileSync(path.join(lib, "products.json"), "﻿" + JSON.stringify({ schema: "lensvid.products", products }));

t("load: valid entries sorted, duplicate/bad ids dropped, BOM tolerated", () => {
  const r = P.load(lib); assert.ok(r.ok); assert.deepStrictEqual(r.items.map((e) => e.id), [1, 2, 3, 4, 5, 6, 7]);
});
t("images: path escape, wrong type, missing file and repeats refused; cover is the first valid one", () => {
  const e = P.load(lib).items.find((x) => x.id === 2);
  assert.strictEqual(e.images.length, 2); assert.ok(e.images.every((f) => path.isAbsolute(f) && f.startsWith(fs.realpathSync.native(lib))));
  assert.ok(e.images[0].endsWith("a2.jpg")); assert.deepStrictEqual(P.load(lib).items.find((x) => x.id === 5).images, []);
});
t("symlink escape refused (when the OS allows a link)", () => {
  try { fs.symlinkSync(outside, path.join(lib, "images", "link.png")); } catch (e) { return; }
  assert.strictEqual(P.resolveImage(lib, "images/link.png", fs.realpathSync.native(lib)), null);
});
t("stage: unknown stage becomes idea (the entry is never hidden)", () => {
  const by = Object.fromEntries(P.load(lib).items.map((e) => [e.id, e]));
  assert.strictEqual(by[4].stage, "idea"); assert.strictEqual(by[2].stage, "prototype"); assert.strictEqual(by[3].stage, "released"); assert.strictEqual(by[6].stage, "cad"); assert.strictEqual(by[7].stage, "released", "the old name product maps to released");
});
t("text is clipped and control characters removed", () => {
  const d = path.join(tmp, "clip"); fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, "products.json"), JSON.stringify([{ id: 1, name: "a".repeat(500) + "\u0001", summary: "s".repeat(900), notes: "n".repeat(9000), tags: ["t".repeat(99)] }]));
  const e = P.load(d).items[0]; assert.strictEqual(e.name.length, 200); assert.strictEqual(e.summary.length, 300); assert.strictEqual(e.notes.length, 3000); assert.strictEqual(e.tags[0].length, 40);
});
t("missing / unreadable / not-a-list / needs-setup / too big", () => {
  assert.deepStrictEqual(P.load(path.join(tmp, "nothing")), { ok: false, reason: "missing" });
  const d = path.join(tmp, "empty"); fs.mkdirSync(d); assert.strictEqual(P.load(d).reason, "missing");
  fs.writeFileSync(path.join(d, "products.json"), "{nope"); assert.strictEqual(P.load(d).reason, "unreadable");
  fs.writeFileSync(path.join(d, "products.json"), JSON.stringify({ products: "x" })); assert.strictEqual(P.load(d).reason, "unreadable");
  fs.writeFileSync(path.join(d, "products.json"), JSON.stringify([])); assert.deepStrictEqual(P.load(d).items, []);
  assert.strictEqual(P.load(null).reason, "needs-setup"); assert.strictEqual(P.load("").reason, "needs-setup");
  fs.writeFileSync(path.join(d, "products.json"), " ".repeat(4 * 1024 * 1024 + 1)); assert.strictEqual(P.load(d).reason, "too-big");
});

const items = P.load(lib).items;
t("tab filters: All = everything, one tab per stage (ideas, cad, prototype, released); all five tabs exist", () => {
  assert.deepStrictEqual(F.TABS, ["all", "ideas", "cad", "prototype", "released"]);
  assert.deepStrictEqual(F.apply(items, { tab: "all" }).map((e) => e.id), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepStrictEqual(F.apply(items, { tab: "prototype" }).map((e) => e.id), [2]);
  assert.deepStrictEqual(F.apply(items, { tab: "cad" }).map((e) => e.id), [6]);
  assert.deepStrictEqual(F.apply(items, { tab: "released" }).map((e) => e.id), [3, 7]);
  assert.deepStrictEqual(F.apply(items, { tab: "ideas" }).map((e) => e.id), [1, 4, 5]);
  assert.deepStrictEqual(F.apply(items, {}).map((e) => e.id), [1, 2, 3, 4, 5, 6, 7], "no tab = all");
  assert.deepStrictEqual(F.counts(items), { all: 7, ideas: 3, cad: 1, prototype: 1, released: 2 });
});
t("search: words ANDed over name/summary/notes/tags/stage; a number matches the id exactly; combines with the tab", () => {
  assert.deepStrictEqual(F.apply(items, { q: "clamp" }).map((e) => e.id), [1]);
  assert.deepStrictEqual(F.apply(items, { q: "printed v2" }).map((e) => e.id), [2]);
  assert.deepStrictEqual(F.apply(items, { q: "#3" }).map((e) => e.id), [3]);
  assert.deepStrictEqual(F.apply(items, { q: "idea", tab: "prototype" }).map((e) => e.id), []);
  assert.deepStrictEqual(F.apply(items, { q: "prototype", tab: "prototype" }).map((e) => e.id), [2]);
});
t("config: productsLibrary defaults under the workspace, feature products needs-setup until the folder exists", () => {
  const ws = path.join(tmp, "ws"); fs.mkdirSync(ws); const ud = path.join(tmp, "ud"); fs.mkdirSync(ud);
  const c = createAppConfig({ userDataDir: ud, env: { AGENT_DESKTOP_WORKSPACE_ROOT: ws } }); c.setRegistry(features);
  assert.strictEqual(c.feature("products").state, "needs-setup");
  fs.mkdirSync(path.join(ws, "shared_assets", "products"), { recursive: true });
  assert.strictEqual(c.feature("products").state, "ready");
  assert.strictEqual(c.get("productsLibrary"), path.join(ws, "shared_assets", "products"));
  assert.strictEqual(features.list().find((f) => f.id === "products").tileId, "products");
});
t("main: IPC refuses any sender but the main window; answers with public fields only", async () => {
  let handler; const wc = {}; const win = { webContents: wc, isDestroyed: () => false };
  const M = require("../src/productsMain");
  M.init({ ipcMain: { handle: (ch, fn) => { if (ch === "products-load") handler = fn; } }, getMainWindow: () => win, cfg: { isReady: () => true, get: () => lib }, disabled: () => false });
  const bad = await handler({ sender: {} }); assert.strictEqual(bad.ok, false);
  const good = await handler({ sender: wc }); assert.ok(good.ok && good.items.length === 7);
  let h2; M.init({ ipcMain: { handle: (c, f) => { if (c === "products-load") h2 = f; } }, getMainWindow: () => win, cfg: { isReady: () => false, get: () => lib }, disabled: () => false });
  assert.strictEqual((await h2({ sender: wc })).reason, "needs-setup");
});
function glb(doc) {   // smallest valid .glb: 12-byte header + one JSON chunk
  const j = Buffer.from(JSON.stringify(doc)); const h = Buffer.alloc(20);
  h.write("glTF", 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(20 + j.length, 8); h.writeUInt32LE(j.length, 12); h.write("JSON", 16);
  return Buffer.concat([h, j]);
}
t("3D model: a .glb that points outside itself (buffer or image uri that is not data:) or is not a glb is refused", () => {
  const d = path.join(tmp, "glbs"); fs.mkdirSync(d, { recursive: true });
  const put = (n, b) => { fs.writeFileSync(path.join(d, n), b); return P.resolveModel([d], n); };
  assert.ok(put("self.glb", glb({ buffers: [{ byteLength: 4 }], images: [{ uri: "data:image/png;base64,AA==" }] })));
  assert.strictEqual(put("http.glb", glb({ images: [{ uri: "https://example.com/a.png" }] })), null);
  assert.strictEqual(put("file.glb", glb({ buffers: [{ uri: "../secret.bin", byteLength: 4 }] })), null);
  assert.strictEqual(put("num.glb", glb({ buffers: [{ uri: 5 }] })), null);
  assert.strictEqual(put("junk.glb", Buffer.from("glTF")), null);
  // a second JSON chunk (the loader would use it), and buffers/images that are not arrays
  const two = Buffer.concat([glb({ asset: { version: "2.0" } }), glb({ images: [{ uri: "https://example.com/a.png" }] }).subarray(12)]);
  two.writeUInt32LE(two.length, 8);
  assert.strictEqual(put("two.glb", two), null);
  assert.strictEqual(put("objb.glb", glb({ buffers: { 0: { uri: "https://example.com/a.bin" } } })), null);
  assert.strictEqual(put("obji.glb", glb({ images: { 0: { uri: "https://example.com/a.png" } } })), null);
});
t("3D model: resolveModel keeps only stl/glb really inside an allowed root (library first, then extra roots); escapes, absolute paths, bad types, empty, huge refused", () => {
  const lib = path.join(tmp, "mlib"), ws = path.join(tmp, "mws"); fs.mkdirSync(lib, { recursive: true }); fs.mkdirSync(path.join(ws, "concepts"), { recursive: true });
  fs.mkdirSync(path.join(lib, "models"), { recursive: true });
  fs.writeFileSync(path.join(lib, "models", "a.stl"), "solid x"); fs.writeFileSync(path.join(lib, "models", "b.GLB"), glb({ asset: { version: "2.0" } }));
  fs.writeFileSync(path.join(lib, "models", "c.obj"), "x"); fs.writeFileSync(path.join(lib, "models", "empty.stl"), "");
  fs.writeFileSync(path.join(ws, "concepts", "w.stl"), "solid y"); fs.writeFileSync(path.join(tmp, "out.stl"), "solid z");
  assert.strictEqual(P.resolveModel([lib], "models/a.stl").kind, "stl");
  assert.strictEqual(P.resolveModel([lib], "models/b.GLB").kind, "glb");
  assert.strictEqual(P.resolveModel([lib, ws], "concepts/w.stl").name, "w.stl", "found under the second root");
  assert.strictEqual(P.resolveModel([lib], "concepts/w.stl"), null, "not under the library alone");
  for (const bad of ["../out.stl", "models/c.obj", "models/empty.stl", "models/missing.stl", path.join(tmp, "out.stl"), "", null, 5, "x".repeat(400) + ".stl"])
    assert.strictEqual(P.resolveModel([lib, ws], bad), null, String(bad).slice(0, 30));
  assert.ok(P.MAX_MODEL === 80 * 1024 * 1024);
  try { fs.symlinkSync(path.join(tmp, "out.stl"), path.join(lib, "models", "link.stl")); assert.strictEqual(P.resolveModel([lib], "models/link.stl"), null, "symlink out refused"); } catch (e) { if (e.code !== "EPERM") throw e; }
  const items2 = [{ id: 9, name: "With model", stage: "cad", model: "models/a.stl" }, { id: 10, name: "Bad model", stage: "cad", model: "../out.stl" }];
  fs.writeFileSync(path.join(lib, "products.json"), JSON.stringify({ products: items2 }));
  const r = P.load(lib, [ws]); assert.ok(r.ok); assert.strictEqual(r.items[0].model.kind, "stl"); assert.strictEqual(r.items[1].model, null);
});
t("3D model: IPC products-model is main-window only, takes only an id, returns the bytes; other cases give a plain reason", async () => {
  const lib = path.join(tmp, "ilib"); fs.mkdirSync(path.join(lib, "models"), { recursive: true }); fs.writeFileSync(path.join(lib, "models", "a.stl"), "solid x");
  fs.writeFileSync(path.join(lib, "products.json"), JSON.stringify({ products: [{ id: 9, name: "M", stage: "cad", model: "models/a.stl" }, { id: 10, name: "N", stage: "cad" }] }));
  const h = {}; const wc = {}; const win = { webContents: wc, isDestroyed: () => false };
  require("../src/productsMain").init({ ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => win, cfg: { isReady: () => true, get: (k) => (k === "workspaceRoot" ? tmp : lib) }, disabled: () => false });
  assert.strictEqual((await h["products-model"]({ sender: {} }, { id: 9 })).reason, "refused");
  assert.strictEqual((await h["products-model"]({ sender: wc }, { id: "9" })).reason, "bad-id");
  assert.strictEqual((await h["products-model"]({ sender: wc }, { id: 10 })).reason, "no-model");
  assert.strictEqual((await h["products-model"]({ sender: wc }, { id: 99 })).reason, "no-model");
  const ok = await h["products-model"]({ sender: wc }, { id: 9 });
  assert.ok(ok.ok && ok.kind === "stl" && ok.name === "a.stl" && Buffer.from(ok.data).toString() === "solid x" && !("abs" in ok));
  const ld = await h["products-load"]({ sender: wc }); assert.deepStrictEqual(ld.items.find((x) => x.id === 9).model, { kind: "stl", name: "a.stl", size: 7 });
});
t("3D model: viewer is vendored locally (no CDN), loaded only by a dynamic import, three.js license kept, failure keeps the picture", () => {
  const v = path.join(__dirname, "..", "src", "vendor", "three");
  for (const f of ["three.module.min.js", "STLLoader.js", "GLTFLoader.js", "OrbitControls.js", "BufferGeometryUtils.js", "LICENSE.txt"]) assert.ok(fs.existsSync(path.join(v, f)), f);
  for (const f of ["STLLoader.js", "GLTFLoader.js", "OrbitControls.js", "BufferGeometryUtils.js"]) assert.ok(!/from\s+['"]three['"]|from\s+['"]\.\.\//.test(fs.readFileSync(path.join(v, f), "utf8")), f + " has an import that needs a bundler");
  const viewer = R("renderer", "modules", "products-viewer.js"), page = R("renderer", "products.js"), html = R("renderer", "index.html");
  assert.ok(!/https?:\/\//.test(viewer.replace(/\/\/.*$/gm, "")), "no URL in the viewer");
  assert.ok(/import\("\.\/modules\/products-viewer\.js"\)/.test(page) && !html.includes("products-viewer") && !html.includes("vendor/three"), "lazy: only imported when a model is opened");
  assert.ok(/model3dFail/.test(page) && /could not be shown/.test(page), "fallback note");
  assert.ok(!/requestAnimationFrame\(\s*loop|setInterval/.test(viewer), "no animation loop");
  assert.ok(R("preload.js").includes("products-model"));
  assert.ok(/if \(e\.model\) top\.appendChild\(badge3d\(\)\)/.test(page) && /bar\.appendChild\(badge3d\(\)\)/.test(page), "3D badge only for products with a model: card cover and panel bar");
});
t("personal use: kind coerced (default product), filter scopes are separate lists, counts and search never mix them, old files unchanged", () => {
  const l2 = path.join(tmp, "plib"); fs.mkdirSync(l2, { recursive: true });
  fs.writeFileSync(path.join(l2, "products.json"), JSON.stringify({ products: [{ id: 1, name: "Real", stage: "cad" }, { id: 2, name: "Mine", stage: "idea", kind: "personal" }, { id: 3, name: "Odd", stage: "idea", kind: "banana" }, { id: 4, name: "Mine cad", stage: "cad", kind: "personal" }] }));
  const it = P.load(l2).items; assert.deepStrictEqual(it.map((e) => e.kind), ["product", "personal", "product", "personal"]);
  assert.deepStrictEqual(F.apply(it, {}).map((e) => e.id), [1, 3], "default scope = products only");
  assert.deepStrictEqual(F.apply(it, { scope: "personal" }).map((e) => e.id), [2, 4]);
  assert.deepStrictEqual(F.apply(it, { scope: "personal", tab: "cad" }).map((e) => e.id), [4]);
  assert.deepStrictEqual(F.apply(it, { q: "mine" }).map((e) => e.id), [], "a search in Products never finds personal items");
  assert.deepStrictEqual(F.counts(it), { all: 2, ideas: 1, cad: 1, prototype: 0, released: 0 });
  assert.deepStrictEqual(F.counts(it, "personal"), { all: 2, ideas: 1, cad: 1, prototype: 0, released: 0 });
  assert.strictEqual(F.inScope(it, "personal").length, 2);
  const page = R("renderer", "products.js"); assert.ok(/pd-scope-b/.test(page) && /Personal use/.test(page) && /No personal items yet/.test(page));
});
t("wiring: lazy view (only nav script/css at startup), view manager, overlay class, preload, main, no hard-coded paths", () => {
  const html = R("renderer", "index.html");
  assert.ok(html.includes("products-nav.js") && html.includes("styles-products-nav.css") && !/"products\.js"/.test(html) && !html.includes("styles-products.css"));
  assert.ok(R("renderer", "viewmanager.js").includes("products-open") && R("preload.js").includes("products-load") && R("main.js").includes("productsMain"));
  assert.ok(R("renderer", "renderer.js").includes("\"products-open\"") && R("renderer", "leftpane.js").includes("products: ["));
  for (const f of ["productsData.js", "productsFilter.js", "productsMain.js", "renderer/products.js", "renderer/modules/products-viewer.js", "renderer/products-nav.js", "renderer/styles-products.css"])
    assert.ok(!/(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[A-Za-z]/.test(R(...f.split("/")).replace(/https?:\/\/\S+/g, "")), f + " names a drive or UNC path");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(R("renderer", "products.js")), "textContent only");
});
Promise.all(pending).then(() => { fs.rmSync(tmp, { recursive: true, force: true }); console.log(`\n${n - fails}/${n} passed`); process.exit(fails ? 1 : 0); });
