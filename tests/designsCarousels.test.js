// node tests/designsCarousels.test.js - My Designs carousels (v1.198.0): type filter, slide-name validation, slide loading, renderer wiring. Temp folders only.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const D = require("../src/designsData");
const F = require("../src/designsFilter");
let n = 0, fails = 0;
const t = (name, fn) => { n++; try { fn(); console.log("ok   " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); } };

t("isSafeSlideName: bare png/jpg/jpeg/webp names only", () => {
  for (const ok of ["M-1_s1.png", "slide 2.JPG", "a.jpeg", "x(1).webp", "M-12_s12.webp"]) assert.ok(F.isSafeSlideName(ok), ok);
  for (const bad of ["../a.png", "a/b.png", "a\b.png", "C:\a.png", "C:a.png", "..a.png", "a..b.png", ".hidden.png", "a.gif", "a.mp4", "a.exe", "a.png.exe", "a", "", " a.png", null, 5, {}, "a".repeat(130) + ".png"]) assert.ok(!F.isSafeSlideName(bad), String(bad));
});
t("cleanSlideNames: drops unsafe names, keeps order, caps at 12, tolerates non-arrays", () => {
  assert.deepStrictEqual(F.cleanSlideNames(["a.png", "../b.png", "c.webp", 7]), ["a.png", "c.webp"]);
  assert.strictEqual(F.cleanSlideNames(Array.from({ length: 20 }, (_, i) => "s" + i + ".png")).length, 12);
  assert.deepStrictEqual(F.cleanSlideNames("a.png"), []); assert.deepStrictEqual(F.cleanSlideNames(undefined), []);
  assert.strictEqual(F.slideLabel(2, 8), "Slide 3 of 8");
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adcarousel-"));
const lib = path.join(tmp, "lib"), pp = path.join(lib, "partner", "previews");
fs.mkdirSync(path.join(lib, "previews"), { recursive: true }); fs.mkdirSync(pp, { recursive: true });
fs.writeFileSync(path.join(lib, "styles.json"), JSON.stringify({ styles: [{ id: 1, name: "Own still", group: "Stills", type: "still" }] }));
for (let i = 1; i <= 3; i++) fs.writeFileSync(path.join(pp, "M-1_s" + i + ".png"), "x");
fs.writeFileSync(path.join(pp, "M-1.png"), "x");              // contact sheet
fs.writeFileSync(path.join(pp, "M-2_s1.png"), "x");
fs.writeFileSync(path.join(pp, "M-3_s1.png"), Buffer.alloc(3 * 1024 * 1024 + 1));   // over 3 MB
fs.writeFileSync(path.join(pp, "M-3_s2.png"), "x");
fs.writeFileSync(path.join(lib, "secret.png"), "x");
const mst = [
  { id: "M-1", origin: "partner", name: "Shoot-Eat week", group: "קרוסלות לאינסטגרם (Shoot-Eat)", type: "carousel", palette: ["#111111"], preview: "partner/previews/M-1.png", slides: ["M-1_s1.png", "M-1_s2.png", "M-1_s3.png", "../../secret.png", "M-1_s9.png", "x.gif"] },
  { id: "M-2", origin: "partner", name: "No sheet", group: "G", type: "carousel", slides: ["M-2_s1.png"] },
  { id: "M-3", origin: "partner", name: "Big slide", group: "G", type: "carousel", slides: ["M-3_s1.png", "M-3_s2.png"] },
  { id: "M-4", origin: "partner", name: "Plain still", group: "G", type: "still", slides: ["M-1_s1.png"] },
];
fs.writeFileSync(path.join(lib, "partner", "styles.json"), JSON.stringify({ styles: mst }));
const items = D.load(lib).items, by = Object.fromEntries(items.map((e) => [e.label, e]));

t("load: type carousel is kept (not turned into still/motion)", () => { assert.strictEqual(by["M-1"].type, "carousel"); assert.strictEqual(by["M-2"].type, "carousel"); });
t("load: slides resolved inside partner/previews, in order; escape, missing file and gif dropped", () => {
  assert.deepStrictEqual(by["M-1"].slides.map((p) => path.basename(p)), ["M-1_s1.png", "M-1_s2.png", "M-1_s3.png"]);
  assert.ok(by["M-1"].slides.every((p) => path.isAbsolute(p) && p.startsWith(fs.realpathSync.native(pp))));
});
t("load: a slide over 3 MB is dropped, the other stays", () => { assert.deepStrictEqual(by["M-3"].slides.map((p) => path.basename(p)), ["M-3_s2.png"]); });
t("thumbnail: the entry's own preview wins; without one slide 1 is used", () => {
  assert.strictEqual(path.basename(by["M-1"].previewFile), "M-1.png");
  assert.strictEqual(path.basename(by["M-2"].previewFile), "M-2_s1.png"); assert.strictEqual(by["M-2"].previewKind, "image");
});
t("publicItem exposes slides (array of absolute paths); entries without slides get []", () => {
  assert.strictEqual(D.publicItem(by["M-1"]).slides.length, 3);
  assert.deepStrictEqual(D.publicItem(items.find((e) => e.id === 1)).slides, []);
});
t("own-list carousel: slides come from <library>/previews", () => {
  fs.writeFileSync(path.join(lib, "previews", "own_1.webp"), "x");
  fs.writeFileSync(path.join(lib, "styles.json"), JSON.stringify({ styles: [{ id: 7, name: "Own carousel", type: "carousel", slides: ["own_1.webp", "nope.png"] }] }));
  const r = D.load(lib).items.find((e) => e.id === 7);
  assert.strictEqual(r.type, "carousel"); assert.deepStrictEqual(r.slides.map((p) => path.basename(p)), ["own_1.webp"]);
});
t("filter: Carousels shows only type=carousel; other types unaffected; group filter still works", () => {
  const L = items.map(D.publicItem);
  assert.deepStrictEqual(F.apply(L, { type: "carousel", src: "all" }).map((e) => e.label), ["M-1", "M-2", "M-3"]);
  assert.deepStrictEqual(F.apply(L, { type: "still", src: "all" }).map((e) => e.label), ["#1", "M-4"]);
  assert.deepStrictEqual(F.apply(L, { type: "carousel", src: "all", group: "קרוסלות לאינסטגרם (Shoot-Eat)" }).map((e) => e.label), ["M-1"]);
  assert.strictEqual(F.apply(L, { type: "all", src: "all" }).length, 5);
});
t("renderer wiring: Carousels button, slide viewer, Left/Right keys, 'Slide N of M'", () => {
  const js = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "designs.js"), "utf8");
  assert.ok(js.includes('["carousel", "Carousels"]')); assert.ok(js.includes("renderSlides")); assert.ok(js.includes("ArrowLeft") && js.includes("ArrowRight")); assert.ok(js.includes("F.slideLabel"));
});

t("isSafeSlideName: Hebrew, leading underscore, comma, ampersand allowed; separators, control chars, colon, odd marks refused", () => {
  for (const ok of ["שקף 1.png", "קרוסלה_שבוע-12.JPG", "_cover.png", "a, b & c.webp", "שלום (2).jpeg", "x.y.png", "é1.png"]) assert.ok(F.isSafeSlideName(ok), ok);
  for (const bad of ["a/b.png", "a\\b.png", "C:\\a.png", "a:b.png", "a\u0000b.png", "a\nb.png", "a\tb.png", "a\u202eb.png", "a<b>.png", "a|b.png", "a?b.png", "a*b.png", "a\"b.png", ",a.png", "&a.png", ".a.png", "-a.png", "שקף.gif", "שקף", ".png", "a\u2028b.png", "א".repeat(130) + ".png"]) assert.ok(!F.isSafeSlideName(bad), JSON.stringify(bad));
});
t("README states the allowed slide-name characters and has no form-feed", () => {
  const rd = process.env.DESIGNS_README; if (!rd || !fs.existsSync(rd)) return;   // optional: point DESIGNS_README at the shared style_library README
  const s = fs.readFileSync(rd, "utf8"); assert.ok(!/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s), "no control characters"); assert.ok(/Hebrew/.test(s) && /underscore/.test(s));
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
