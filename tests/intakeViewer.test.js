"use strict";
// Intake item viewer against temp folders: attachment bytes for pictures / voice / video (path confinement, links, signatures, size caps), the open and
// show-in-folder fallbacks, full long text, and released capture notes (read from a known agent's capture_inbox only).
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "inview-"));
const dir = path.join(root, "intake"); fs.mkdirSync(path.join(dir, "pending_commands"), { recursive: true });
const agentDir = path.join(root, "Marketing"), outside = path.join(root, "outside");
const inbox = path.join(agentDir, "phone_inbox"), box = path.join(agentDir, "capture_inbox"), A = "20261121-191053_8b3d2c";
const item = path.join(inbox, A);
for (const d of [item, box, outside, path.join(outside, "capture_inbox")]) fs.mkdirSync(d, { recursive: true });
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(300 * 1024, 1)]);
const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 2)]);
const long = "A long message. ".repeat(3000) + "THE-END";
const put = (n, b) => fs.writeFileSync(path.join(item, n), b);
put("message.md", long);
put("photo1.jpg", jpg); put("photo2.png", png); put("photo3.jpg", "<svg onload=alert(1)>"); put("video.mp4", "vid-bytes"); put("voice.webm", "snd-bytes");
put("page.html", "<script>1</script>"); put("draw.svg", "<svg/>"); put("run.exe", "MZ"); put("paper.pdf", "%PDF-1.4");
fs.truncateSync((put("photo4.jpg", jpg), path.join(item, "photo4.jpg")), 16 * 1024 * 1024);
fs.writeFileSync(path.join(outside, "secret.jpg"), jpg);
fs.linkSync(path.join(outside, "secret.jpg"), path.join(item, "hard.jpg"));
fs.mkdirSync(path.join(item, "sub.jpg"));
let junction = false;
try { fs.symlinkSync(outside, path.join(inbox, "linked_1"), "junction"); junction = true; } catch (e) { /* no link rights */ }
fs.writeFileSync(path.join(inbox, "index.jsonl"), [A, "linked_1"].map((id) => JSON.stringify({ id, at: "2026-11-22T02:14:36+02:00", status: "new", preview: "(attachment only)" })).join("\n") + "\n");

const note = "---\nsource: phone\n---\nThe whole released note, second line included.\nAnd a third.\n";
const rel = path.join(box, "20261122_note.md"); fs.writeFileSync(rel, note);
fs.writeFileSync(path.join(outside, "capture_inbox", "x.md"), "outside text");
fs.writeFileSync(path.join(agentDir, "CLAUDE.md"), "agent instructions");
fs.writeFileSync(path.join(box, "big.md"), Buffer.alloc(70 * 1024, 65));
fs.linkSync(path.join(outside, "capture_inbox", "x.md"), path.join(box, "hard.md"));
const ix = (id, p, extra) => Object.assign({ id, ts: "2026-11-22T02:00:00+02:00", kind: "command", title: "cut title " + id, path: p, status: "sent" }, extra);
fs.writeFileSync(path.join(dir, "intake_index.jsonl"), [
  ix("rel", rel), ix("out", path.join(outside, "capture_inbox", "x.md")), ix("home", path.join(agentDir, "CLAUDE.md")), ix("trav", box + "\\..\\CLAUDE.md"),
  ix("big", path.join(box, "big.md")), ix("hard", path.join(box, "hard.md")), ix("pend", rel, { status: "pending_approval" }),
].map((l) => JSON.stringify(l)).join("\n") + "\n");

const h = {}, wc = { mainFrame: {} }, ev = { sender: wc, senderFrame: wc.mainFrame };
const opened = [], shown = [];
require("../src/intake/main-intake").init({
  ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }),
  cfg: (k) => (k === "intakeDir" ? dir : null), listAgentNames: () => ["Marketing"], agentPathFor: (n) => (n === "Marketing" ? agentDir : null),
  deliverToAgent: async () => ({ delivered: true }), openFile: async (p) => { opened.push(p); return ""; }, showFile: async (p) => { shown.push(p); },
  sentLogPath: path.join(root, "sent.jsonl"), localApprovalsPath: path.join(root, "local.jsonl"),
});
(async () => {
  const q = (name, extra) => Object.assign({ agent: "Marketing", id: A, name }, extra);
  const media = (name, extra) => h["intake-history-media"](ev, q(name, extra));
  const no = { sender: {}, senderFrame: {} };
  for (const c of ["intake-history-media", "intake-history-reveal"]) assert.deepStrictEqual(await h[c](no, q("photo1.jpg")), { ok: false, reason: "Not allowed." });
  // full text, beyond the old 20,000 character cut
  const it = await h["intake-history-item"](ev, { agent: "Marketing", id: A });
  assert.ok(it.ok && it.text.endsWith("THE-END") && it.text.length === long.length && !it.truncated && !("folder" in it));
  const kinds = Object.fromEntries(it.files.map((f) => [f.name, f.kind]));
  assert.deepStrictEqual([kinds["photo1.jpg"], kinds["video.mp4"], kinds["voice.webm"], kinds["paper.pdf"], kinds["page.html"], kinds["draw.svg"], kinds["run.exe"]], ["image", "video", "audio", "doc", "other", "other", "other"]);
  assert.ok(!("hard.jpg" in kinds) && !("sub.jpg" in kinds));
  // bytes: the exact file, MIME fixed by the app
  let m = await media("photo1.jpg"); assert.ok(m.ok && m.mime === "image/jpeg" && Buffer.compare(m.data, jpg) === 0);
  m = await media("photo2.png"); assert.ok(m.ok && m.mime === "image/png");
  m = await media("video.mp4"); assert.ok(m.ok && m.kind === "video" && m.mime === "video/mp4" && m.data.toString() === "vid-bytes");
  m = await media("voice.webm"); assert.ok(m.ok && m.mime === "audio/webm");
  // never shown: wrong signature, active or unknown types, text, too large, links, folders, traversal, other agents or ids
  for (const n of ["photo3.jpg", "photo4.jpg", "page.html", "draw.svg", "run.exe", "paper.pdf", "message.md", "hard.jpg", "sub.jpg", "..\\..\\CLAUDE.md", "../index.jsonl", path.join(outside, "secret.jpg"), "photo1.jpg:ads", "PHOTO1.JPG", "", null]) {
    assert.strictEqual((await media(n)).ok, false, "media " + n);
  }
  assert.strictEqual((await media("photo1.jpg", { agent: "../outside" })).ok, false);
  assert.strictEqual((await media("photo1.jpg", { id: ".." })).ok, false);
  if (junction) assert.strictEqual((await media("secret.jpg", { id: "linked_1" })).ok, false);
  // open: media and plain documents only; show-in-folder: any listed file; neither ever leaves the item folder
  for (const n of ["paper.pdf", "video.mp4"]) assert.strictEqual((await h["intake-history-open"](ev, q(n))).ok, true, n);
  for (const n of ["page.html", "draw.svg", "run.exe", "hard.jpg", "message.md", "..\\..\\CLAUDE.md"]) assert.strictEqual((await h["intake-history-open"](ev, q(n))).ok, false, n);
  assert.deepStrictEqual(opened.map((p) => path.basename(p)), ["paper.pdf", "video.mp4"]);
  assert.strictEqual((await h["intake-history-reveal"](ev, q("run.exe"))).ok, true);
  for (const n of ["hard.jpg", "message.md", "..\\..\\CLAUDE.md", "nothing.bin"]) assert.strictEqual((await h["intake-history-reveal"](ev, q(n))).ok, false, n);
  assert.deepStrictEqual(shown, [path.join(item, "run.exe")]);
  // released capture notes: full text for a sent item inside a known agent's capture_inbox, the cut title for everything else
  const full = async (id) => { const r = await h["intake-item"](ev, { id }); assert.ok(r.ok, id + " " + r.reason); return r; };
  let r = await full("rel");
  assert.ok(r.full.includes("second line included.") && r.full.includes("And a third.") && !r.full.includes("source: phone"));
  for (const id of ["out", "home", "trav", "big", "hard", "pend"]) { r = await full(id); assert.strictEqual(r.full, "", id); assert.strictEqual(r.text, "cut title " + id, id); }
  // wiring
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", "src", f), "utf8");
  const pre = read("preload.js"), rend = read("renderer/intake.js"), main = read("main.js"), css = read("renderer/styles-intake.css");
  for (const c of ["intake-history-media", "intake-history-reveal"]) assert.ok(pre.includes(c), c);
  assert.ok(/URL\.createObjectURL/.test(rend) && /URL\.revokeObjectURL/.test(rend) && /controls = true/.test(rend) && !/innerHTML/.test(rend.slice(rend.indexOf("// ---- Item viewer"), rend.indexOf("function renderMessages"))));
  assert.ok(/showFile:/.test(main) && /testMode\.TEST_MODE \? intakeOpenStub\("open"/.test(main) && /testMode\.TEST_MODE \? intakeOpenStub\("reveal"/.test(main));
  assert.ok(/\.in-m-video/.test(css));
  new Function(rend);
  fs.rmSync(root, { recursive: true, force: true });
  console.log("intakeViewer.test.js: all passed" + (junction ? "" : " (junction case skipped)"));
})().catch((e) => { console.error(e); process.exit(1); });
