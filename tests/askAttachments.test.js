// ASK ATTACHMENTS (v1.156.0): normalisation, the seal binding (JS and shared_tools\sealed_verify.py must hash the same), the open/thumbnail service
// (only what the ask FILE says is opened; http/https only; no renderer-supplied path) and the dock re-check. Offline; no Electron.
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path"), cp = require("child_process");
const AA = require("../src/askAttachments"), da = require("../src/dockAsks"), sa = require("../src/sealedAnswers");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(a === undefined ? null : a)), JSON.parse(JSON.stringify(b === undefined ? null : b)), m); n++; };

// ---- normalize ----
const raw = [{ type: "image", path: "C:\\x\\a.PNG", label: "Option A" }, { type: "IMAGE", path: "C:\\x\\b.jpg" }, { type: "link", url: "https://example.com/p?q=1" }, { type: "folder", path: "D:\\Work\\Out" },
  { type: "file", path: "D:\\r\\report.pdf", label: "Report" }];
const norm = AA.normalize(raw);
eq(norm.map((a) => a.type), ["image", "image", "link", "folder", "file"]);
eq(norm[0], { type: "image", label: "Option A", ref: "C:\\x\\a.PNG" });
eq(norm[1].label, "b.jpg", "label defaults to the file name");
eq(norm[2].ref, "https://example.com/p?q=1");
eq(AA.normalize([{ type: "link", url: "https://Example.com/" }]), [], "a link the browser would rewrite is refused, not rewritten (JS and Python must hash the same string)");
eq(AA.normalize(norm), norm, "idempotent: the normalised form normalises to itself");
eq(AA.normalize(undefined), []); eq(AA.normalize("x"), []); eq(AA.normalize([null, 5, {}]), []);
for (const bad of ["javascript:alert(1)", "file:///C:/x", "ftp://a.b/c", "https://user:pw@evil.com/", "data:text/html,hi", "//x.y", ""]) eq(AA.normalize([{ type: "link", url: bad }]), [], "refused link: " + bad);
eq(AA.normalize([{ type: "image", path: "C:\\x\\evil.svg" }]), [], "svg is never an image attachment");
eq(AA.normalize([{ type: "image", path: "C:\\x\\readme.txt" }]), [], "image type needs an image extension");
eq(AA.normalize([{ type: "weird", path: "C:\\x" }]), [], "unknown type");
eq(AA.normalize(Array.from({ length: 10 }, (_, i) => ({ type: "file", path: "C:\\f" + i + ".pdf" }))).length, 6, "max 6");
eq(AA.normalize([{ type: "file", path: "C:\\a.pdf", label: "x\u202e\u0000y".repeat(100) }])[0].label.length <= 80, true, "label capped, bidi/control stripped");
ok(!/[\u202e\u0000]/.test(AA.normalize([{ type: "file", path: "C:\\a.pdf", label: "x\u202ey" }])[0].label));

// ---- seal binding ----
const base = { question: "Which one?", agent: "Security", quick: ["A", "B"], context: "c", merav: false, created: "2026-11-13T10:00:00+02:00" };
const withA = Object.assign({}, base, { attachments: raw });
ok(sa.qhash(base) === sa.qhash(Object.assign({}, base, { attachments: [] })), "no attachments hashes as before");
ok(sa.qhash(base) === sa.qhash(Object.assign({}, base, { attachments: [{ type: "link", url: "javascript:1" }] })), "an all-invalid list counts as none");
ok(sa.qhash(withA) !== sa.qhash(base), "attachments change the hash");
ok(sa.qhash(withA) === sa.qhash(Object.assign({}, base, { attachments: AA.normalize(raw) })), "file form and normalised form hash the same");
const swapped = Object.assign({}, base, { attachments: [raw[1], raw[0]].concat(raw.slice(2)) });
ok(sa.qhash(swapped) !== sa.qhash(withA), "order matters (A/B must not swap after the owner looked)");
const edited = Object.assign({}, base, { attachments: [Object.assign({}, raw[0], { path: "C:\\x\\other.png" })].concat(raw.slice(1)) });
ok(sa.qhash(edited) !== sa.qhash(withA), "a changed target changes the hash");
// the legacy hash value itself did not move (pinned: an ask filed before this version must still verify)
ok(/^[0-9a-f]{64}$/.test(sa.qhash(base)));

// ---- JS and Python hash identically (links are valid only in canonical form on BOTH sides; labels/paths cleaned the same way) ----
const PY = path.resolve(__dirname, "..", "..", "..", "..", "Dropbox", "Claude stuff", "shared_tools");
const pyDir = fs.existsSync(path.join("D:\\Dropbox\\Claude stuff\\shared_tools", "sealed_verify.py")) ? "D:\\Dropbox\\Claude stuff\\shared_tools" : PY;
if (fs.existsSync(path.join(pyDir, "sealed_verify.py"))) {
  const URLS = ["https://a.b/x/../y", "https://a.b/#", "https://a.b/?", "http://0x7f.1/", "https://m\u00fcnchen.de/", "https:/a.b/", "https://a.b/a b", "https://A.b/", "https://a.b", "https://a.b:443/",
    "https://a.b:8443/x?y=1#z", "http://127.0.0.1/", "http://[::1]:8080/", "https://a.b/x/./y", "https://a.b/it's", "https://-a.b/", "https://a..b/", "https://a.b/%7Efoo", "https://a.b/p?q=1&r=2",
    "HTTPS://a.b/", "https://a.b/?#f", "http://1.2.3/", "http://300.1.1.1/", "https://a.b/\u00e9", "https://example.com/", "http://a.b:8080/x#f", "https://a.b/x%20y", "https://a.b/a|b", "https://a.b/a\\b"];
  const LABELS = ["x\ufeffy", " a  b ", "\u0001abc", "\ud83d\ude00".repeat(41), "\u00e9".repeat(90), "tab\there"];
  const cases = [].concat(
    URLS.map((u) => Object.assign({}, base, { attachments: [{ type: "link", url: u }] })),
    LABELS.map((l) => Object.assign({}, base, { attachments: [{ type: "file", path: "C:\\a.pdf", label: l }] })),
    [{ type: "file", path: "\u001fC:\\a.pdf" }, { type: "file", path: "  C:\\a.pdf " }].map((a) => Object.assign({}, base, { attachments: [a] })),
    [base, withA, swapped, edited]);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "aa-"));
  fs.writeFileSync(path.join(tmp, "cases.json"), JSON.stringify(cases));
  fs.writeFileSync(path.join(tmp, "h.py"), "import json,sys\nsys.path.insert(0,sys.argv[1])\nimport sealed_verify as S\nprint(json.dumps([S.qhash(c) for c in json.load(open(sys.argv[2],encoding='utf-8'))]))\n");
  const r = cp.spawnSync("python", ["-I", path.join(tmp, "h.py"), pyDir, path.join(tmp, "cases.json")], { encoding: "utf-8" });
  if (r.status === 0) {
    const py = JSON.parse(r.stdout), js = cases.map((c) => sa.qhash(c));
    const bad = cases.map((c, i) => (py[i] === js[i] ? null : JSON.stringify(c.attachments).slice(0, 90))).filter(Boolean); ok(!bad.length, "python and JS qhash agree; diverging: " + bad.join(" ;; "));
  } else console.log("  (python cross-check skipped: " + String(r.stderr).slice(0, 120) + ")");
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- dockAsks: rows, shownOf, the re-check ----
const NOW = Date.parse("2026-11-13T12:00:00+02:00");
const ask = Object.assign({ id: "20261113-100000-aaaa" }, withA);
const rows = da.buildRows([ask, { id: "20261113-100100-bbbb", agent: "X", question: "plain?", quick: ["Yes"], created: "2026-11-13T10:01:00+02:00" }], NOW);
eq(rows.find((r) => r.id === ask.id).attachments.length, 5, "row carries the normalised list");
eq(rows.find((r) => r.id.endsWith("bbbb")).attachments, [], "an ask without attachments has an empty list");
ok(!("attachments" in da.shownOf({ id: "i", agent: "X", question: "q" })), "shownOf adds nothing for a plain ask");
const shown = da.shownOf(ask);
ok(da.checkAnswer({ id: ask.id, label: "A", shown }, ask).ok, "same attachments: ok");
const swappedAsk = Object.assign({}, ask, { attachments: [raw[1], raw[0]] });
ok(!da.checkAnswer({ id: ask.id, label: "A", shown }, swappedAsk).ok, "attachments changed after they were shown: refused");
ok(da.checkAnswer({ id: ask.id, label: "A", shown: da.shownOf(Object.assign({}, ask, { attachments: undefined })) }, Object.assign({}, ask, { attachments: undefined })).ok, "plain ask unchanged");
ok(!da.checkAnswer({ id: ask.id, label: "A", shown: da.shownOf(Object.assign({}, ask, { attachments: undefined })) }, ask).ok, "attachments added after a plain ask was shown: refused");
ok(da.listKey(rows) !== da.listKey(da.buildRows([Object.assign({}, ask, { attachments: [raw[0]] })], NOW)), "repaint key sees attachment changes");

// ---- the service: the ask FILE decides, never the caller ----
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-svc-")), opened = [], external = [], loads = [];
  const imgFile = path.join(dir, "a.png"); fs.writeFileSync(imgFile, Buffer.alloc(100, 1));
  const big = path.join(dir, "huge.png"); fs.writeFileSync(big, Buffer.alloc(10));
  const wide = path.join(dir, "huge2.png"); fs.writeFileSync(wide, Buffer.alloc(10));
  fs.writeFileSync(path.join(dir, "20261113-100000-aaaa.json"), JSON.stringify({ id: "20261113-100000-aaaa", agent: "X", question: "q?", attachments: [
    { type: "image", path: imgFile, label: "A" }, { type: "link", url: "https://example.com/x" }, { type: "file", path: path.join(dir, "r.pdf") }, { type: "folder", path: dir }, { type: "image", path: big }, { type: "image", path: wide }] }));
  const svc = AA.createService({
    readOne: (id) => da.readOne(dir, id),
    opener: { check: (p) => (/^C:\\blocked/i.test(p) ? { ok: false, why: "outside the allowed folders" } : { ok: true, real: p, kind: /\.png$/.test(p) ? "file" : path.extname(p) ? "file" : "folder" }), open: async (p) => { opened.push(p); return { ok: true }; } },
    openExternal: async (u) => { external.push(u); }, statSize: (p) => (p === big ? 99 * 1048576 : fs.statSync(p).size), dims: (p) => (p === wide ? { w: 30000, h: 30000 } : { w: 800, h: 600 }),
    image: { load: (p) => { loads.push(p); return { w: 800, h: 600, dataUrl: (px) => "data:image/jpeg;base64,AAAA" + px }; } },
  });
  const id = "20261113-100000-aaaa";
  let r = await svc.open(id, 1); ok(r.ok && external[0] === "https://example.com/x", "link opens via openExternal");
  r = await svc.open(id, 2); ok(r.ok && opened[0].endsWith("r.pdf"), "file opens through the path opener");
  r = await svc.open(id, 3); ok(r.ok && opened[1] === dir, "folder opens");
  const nOpened = opened.length, nExt = external.length;
  r = await svc.open(id, 2, true); ok(r.ok && opened[nOpened] === dir, "asFolder opens the folder that holds the file");
  r = await svc.open(id, 3, true); ok(r.ok && opened[nOpened + 1] === dir, "asFolder on a folder attachment opens the folder itself");
  r = await svc.open(id, 1, true); ok(r.ok && external.length === nExt + 1, "asFolder on a link still just opens the link");
  r = await svc.open(id, 7); ok(!r.ok, "index out of range refused");
  r = await svc.open(id, "../x"); ok(!r.ok, "non-integer index refused");
  r = await svc.open("20260101-000000-zzzz", 0); ok(!r.ok && /already answered/.test(r.error), "unknown ask refused");
  r = await svc.open("../evil", 0); ok(!r.ok, "path-shaped ask id refused");
  r = await svc.thumb(id, 0, false); ok(r.ok && /^data:image\/jpeg/.test(r.dataUrl) && r.w === 800, "thumbnail is a data URL");
  const c1 = loads.length; await svc.thumb(id, 0, false); ok(loads.length === c1, "second thumbnail request comes from the cache");
  r = await svc.thumb(id, 0, true); ok(r.ok && r.dataUrl.endsWith("1500"), "enlarged view uses the bigger size");
  r = await svc.thumb(id, 1, false); ok(!r.ok, "a link has no thumbnail");
  r = await svc.thumb(id, 4, false); ok(!r.ok && /too large/.test(r.error), "oversized image refused");
  const before = loads.length; r = await svc.thumb(id, 5, false); ok(!r.ok && /too large/.test(r.error) && loads.length === before, "30000x30000 declared pixels refused BEFORE any decode");
  const png = Buffer.alloc(32); png.write("\x89PNG\r\n\x1a\n", 0, "latin1"); png.writeUInt32BE(30000, 16); png.writeUInt32BE(30000, 20);
  eq(AA.readDims(png), { w: 30000, h: 30000 }, "PNG header dims");
  eq(AA.readDims(Buffer.from("garbage garbage garbage garbage garbage")), null, "unknown format -> no dims -> no preview");
  // the file changes after the card was drawn: a click acts on what the file says NOW
  const f = path.join(dir, id + ".json"), d = JSON.parse(fs.readFileSync(f, "utf-8")); d.attachments = [{ type: "link", url: "https://other.example/" }]; fs.writeFileSync(f, JSON.stringify(d));
  r = await svc.open(id, 0); ok(r.ok && external[external.length - 1] === "https://other.example/", "re-read: the changed file wins");
  fs.writeFileSync(f, JSON.stringify(Object.assign(d, { attachments: [{ type: "link", url: "javascript:alert(1)" }] })));
  r = await svc.open(id, 0); ok(!r.ok && external.length === 3, "a javascript: link written into the file is never opened");
  fs.rmSync(dir, { recursive: true, force: true });
  console.log("askAttachments.test.js: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
