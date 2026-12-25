"use strict";
// Intake History handlers against temp folders: delivered items stay viewable (text, photo previews, media list), safe open, comment delivery.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "inhist-"));
const dir = path.join(root, "intake"); fs.mkdirSync(dir);
const agentDir = path.join(root, "Marketing"), otherDir = path.join(root, "Coo");
const inbox = path.join(agentDir, "phone_inbox"); fs.mkdirSync(inbox, { recursive: true });
fs.mkdirSync(path.join(otherDir, "phone_inbox"), { recursive: true });
const A = "20261121-191053_8b3d2c", B = "20261101-184510_4c7ed5", C = "20261101-182749_a3eb24";
const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 1)]);
for (const id of [A, B, C]) fs.mkdirSync(path.join(inbox, id));
fs.writeFileSync(path.join(inbox, A, "message.md"), "# Phone message\n\n> samsung studio TV details\u200b\u0007\n");
fs.writeFileSync(path.join(inbox, A, "photo1.jpg"), jpg);
fs.writeFileSync(path.join(inbox, A, "photo2.jpg"), Buffer.from("not a jpeg"));
fs.writeFileSync(path.join(inbox, A, "photo3.jpg"), Buffer.concat([jpg, Buffer.alloc(200 * 1024)]));   // too big and no resizer: skipped
fs.writeFileSync(path.join(inbox, A, "voice.m4a"), "aud");
fs.writeFileSync(path.join(inbox, A, "run.exe"), "MZ");
fs.writeFileSync(path.join(inbox, B, "message.md"), "second note about the lens");
fs.writeFileSync(path.join(inbox, C, "message.md"), "x");
fs.writeFileSync(path.join(inbox, "index.jsonl"), [
  { id: A, at: "2026-11-22T02:14:36+02:00", status: "new", preview: "our samsung studio tv details" },
  { id: B, at: "2026-11-22T02:14:37+02:00", status: "new", preview: "Okay checking" }, { id: B, status: "handled" },
  { id: C, at: "2026-11-21T01:00:00+02:00", status: "new", preview: "third" },
  { id: "../evil", at: "2026-11-23T00:00:00+02:00", status: "new", preview: "evil" },
  { id: "ghost_1", at: "2026-11-24T00:00:00+02:00", status: "new", preview: "no folder" },
].map((l) => JSON.stringify(l)).join("\n") + "\n");
const h = {}, wc = { mainFrame: {} }, ev = { sender: wc, senderFrame: wc.mainFrame };
const sent = [], opened = []; let namesCalls = 0;
require("../src/intake/main-intake").init({
  ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }),
  cfg: (k) => (k === "intakeDir" ? dir : k === "ownerName" ? "Iddo" : null), listAgentNames: () => { namesCalls++; return ["Marketing", "Coo"]; },
  agentPathFor: (n) => (n === "Marketing" ? agentDir : n === "Coo" ? otherDir : null),
  deliverToAgent: async (p, t, label) => { sent.push([p, t, label]); return { delivered: true }; },
  openFile: async (p) => { opened.push(p); return ""; },
  sentLogPath: path.join(root, "sent.jsonl"),
});
(async () => {
  const no = { sender: {}, senderFrame: {} };
  for (const c of ["intake-history", "intake-history-item", "intake-history-thumbs", "intake-history-open", "intake-history-comment"]) assert.deepStrictEqual(await h[c](no, { agent: "Marketing", id: A }), { ok: false, reason: "Not allowed." });
  // list: no cap, newest first, hostile id kept out of file access, agents listed
  let l = await h["intake-history"](ev, {});
  assert.ok(l.ok && l.total === 5 && l.rows[0].id === "ghost_1" && l.agents.join() === "Marketing");
  l = await h["intake-history"](ev, { q: "LENS" });                       // found by the FULL text (not in the preview)
  assert.deepStrictEqual(l.rows.map((r) => r.id), [B]);
  assert.strictEqual((await h["intake-history"](ev, { q: "studio tv" })).matched, 1);
  assert.strictEqual((await h["intake-history"](ev, { q: "2026-11-21" })).matched, 1);   // by date
  assert.strictEqual((await h["intake-history"](ev, { agent: "Coo" })).total, 0);
  assert.strictEqual((await h["intake-history"](ev, { agent: "../x" })).total, 5);   // unknown agent = all, never a path
  // paging past 100: 130 rows
  fs.appendFileSync(path.join(inbox, "index.jsonl"), Array.from({ length: 130 }, (_, i) => JSON.stringify({ id: "bulk_" + i, at: "2026-10-01T00:00:" + String(i % 60).padStart(2, "0") + "+02:00", status: "new", preview: "b" + i })).join("\n") + "\n");
  l = await h["intake-history"](ev, { page: 1 });
  assert.ok(l.total === 135 && l.rows.length === 50 && l.pageSize === 50);
  assert.strictEqual((await h["intake-history"](ev, { page: 2 })).rows.length, 35);
  // item: cleaned full text, files listed (symlink-free), exe is "other"
  const it = await h["intake-history-item"](ev, { agent: "Marketing", id: A });
  assert.ok(it.ok && it.text.includes("samsung studio TV details") && !/[\u200b\u0007]/.test(it.text));
  assert.deepStrictEqual(it.files.map((f) => [f.name, f.kind]), [["photo1.jpg", "image"], ["photo2.jpg", "image"], ["photo3.jpg", "image"], ["run.exe", "other"], ["voice.m4a", "audio"]]);
  for (const bad of [{ agent: "Marketing", id: "ghost_1" }, { agent: "Marketing", id: "../Coo" }, { agent: "Nobody", id: A }, { agent: "Coo", id: A }, { agent: "Marketing" }, { agent: 5, id: A }]) assert.strictEqual((await h["intake-history-item"](ev, bad)).ok, false);
  // thumbs: only the valid small JPEG; others skipped
  const th = await h["intake-history-thumbs"](ev, { agent: "Marketing", id: A });
  assert.ok(th.ok && th.thumbs.length === 1 && th.thumbs[0].name === "photo1.jpg" && th.thumbs[0].url.startsWith("data:image/jpeg;base64,"));
  // open: listed media only
  assert.ok((await h["intake-history-open"](ev, { agent: "Marketing", id: A, name: "voice.m4a" })).ok);
  assert.strictEqual(opened.length, 1);
  for (const n of ["run.exe", "message.md", "../index.jsonl", "..\\x.m4a", "nothere.mp3", "C:\\Windows\\notepad.exe", "voice.m4a ", 7]) assert.strictEqual((await h["intake-history-open"](ev, { agent: "Marketing", id: A, name: n })).ok, false, String(n));
  assert.strictEqual(opened.length, 1);
  // a link inside an item folder is refused (skipped when the OS will not let a test create one)
  let linked = false;
  try { fs.symlinkSync(path.join(inbox, B, "message.md"), path.join(inbox, A, "link.mp3")); linked = true; } catch (e) { /* no privilege */ }
  if (linked) {
    assert.ok(!(await h["intake-history-item"](ev, { agent: "Marketing", id: A })).files.some((f) => f.name === "link.mp3"));
    assert.strictEqual((await h["intake-history-open"](ev, { agent: "Marketing", id: A, name: "link.mp3" })).ok, false);
    fs.unlinkSync(path.join(inbox, A, "link.mp3"));
  }
  // a junction needs no privilege on Windows, so this runs even when file symlinks are not allowed: an index id that is really a link to another folder
  let junc = false;
  try { fs.symlinkSync(path.join(inbox, C), path.join(inbox, "linkdir"), "junction"); junc = true; } catch (e) { /* not supported here */ }
  if (process.platform === "win32") assert.ok(junc, "junction creation should work on Windows");
  if (junc) {
    fs.appendFileSync(path.join(inbox, "index.jsonl"), JSON.stringify({ id: "linkdir", at: "2026-11-25T00:00:00+02:00", status: "new", preview: "l" }) + "\n");
    assert.strictEqual((await h["intake-history-item"](ev, { agent: "Marketing", id: "linkdir" })).ok, false);
    assert.strictEqual((await h["intake-history"](ev, { q: "third-x" })).matched, 0);   // search does not read through the link either
  }
  // comment: empty refused, cleaned, paths built in main, one message to the right agent, nothing logged with the text
  assert.strictEqual((await h["intake-history-comment"](ev, { agent: "Marketing", id: A, note: "   " })).ok, false);
  assert.strictEqual((await h["intake-history-comment"](ev, { agent: "Marketing", id: "ghost_1", note: "hi" })).ok, false);
  assert.strictEqual((await h["intake-history-comment"](ev, { agent: "Marketing", id: A, note: 5 })).ok, false);
  assert.strictEqual(sent.length, 0);
  const c1 = await h["intake-history-comment"](ev, { agent: "Marketing", id: A, note: "Is this the right model?\u202e\u0007 " + "z".repeat(3000) });
  assert.ok(c1.ok && c1.sent && sent.length === 1 && sent[0][0] === agentDir);
  assert.ok(/comment/i.test(sent[0][2]) && !/approved/i.test(sent[0][2]), "comment delivery has its own label");
  const m = sent[0][1];
  assert.ok(m.includes("Re: " + A) && m.includes(path.join(inbox, A, "photo1.jpg")) && m.includes(path.join(inbox, A, "message.md")) && m.includes("Is this the right model?") && !/[\u202e\u0007]/.test(m));
  assert.ok(m.split("Iddo's note:\n")[1].trim().length === 2000);
  const logged = fs.readFileSync(path.join(root, "sent.jsonl"), "utf8"); assert.ok(logged.includes("comment-" + A) && !logged.includes("right model"));
  // rapid second comment is held back
  assert.strictEqual((await h["intake-history-comment"](ev, { agent: "Marketing", id: B, note: "again" })).ok, false);
  assert.strictEqual(sent.length, 1);
  // search reads the agent list once per request, not once per row (review fix: was up to 3000 listAgents() calls)
  namesCalls = 0;
  await h["intake-history"](ev, { q: "nothing-matches-this" });
  assert.ok(namesCalls <= 1, "listAgentNames calls per search: " + namesCalls);
  // full-text cap: more than 3000 non-matching rows -> truncated is reported; matches by preview still count
  assert.strictEqual((await h["intake-history"](ev, { q: "nothing-matches-this" })).truncated, false);
  fs.appendFileSync(path.join(inbox, "index.jsonl"), Array.from({ length: 3100 }, (_, i) => JSON.stringify({ id: "cap_" + i, at: "2025-01-01T00:00:00+02:00", status: "new", preview: i === 3099 ? "needle-in-preview" : "c" })).join("\n") + "\n");
  let cap = await h["intake-history"](ev, { q: "nothing-matches-this" });
  assert.ok(cap.ok && cap.truncated === true && cap.scanMax === 3000 && cap.matched === 0);
  cap = await h["intake-history"](ev, { q: "needle-in-preview" });
  assert.ok(cap.matched === 1 && cap.rows[0].id === "cap_3099");
  assert.ok(/d\.truncated/.test(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "intake.js"), "utf8")), "renderer shows the truncated note");
  // wiring: every channel the renderer can call is registered, exposed in preload, and the renderer file still parses
  const pre = fs.readFileSync(path.join(__dirname, "..", "src", "preload.js"), "utf8"), rend = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "intake.js"), "utf8");
  for (const c of ["intake-history", "intake-history-item", "intake-history-thumbs", "intake-history-open", "intake-history-comment"]) { assert.ok(h[c], c); assert.ok(pre.includes('"' + c + '"'), c); }
  new Function(rend);
  assert.ok(/\["history", "History"\]/.test(rend) && !/innerHTML/.test(rend.split("// ---- History")[1].split("function renderMessages")[0]));
  console.log("intakeHistory.test.js: all passed");
  fs.rmSync(root, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
