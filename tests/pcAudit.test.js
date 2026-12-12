// node tests/pcAudit.test.js - Monthly PC audit tab: the read-only service (months newest first, bad files skipped, PDF path stays inside the
// folder), the next-run date, plus static guards on the renderer and the wiring. Temp folders only.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const S = require("../src/pcaudit/service");
let n = 0, fails = 0;
const queue = [];
const t = (name, fn) => queue.push([name, fn]);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "adpcaudit-"));
const dir = path.join(tmp, "pc_audit");
const put = (m, file, text) => { fs.mkdirSync(path.join(dir, m), { recursive: true }); fs.writeFileSync(path.join(dir, m, file), text); };
put("2026-12", "summary.json", "﻿" + JSON.stringify({ date: "2026-12-02", headline: "H", pdf: "report.pdf", counts: { open: 12, fixed: 3, back: -1 }, needsOwner: [{ text: "decide A", askId: "a1" }, { text: "" }, 7, { text: "done B", done: true }], fixed: [{ text: "f", undo: "u" }], canStart: [{ text: "c" }] }));
put("2026-12", "report.pdf", "%PDF-1.4");
put("2027-01", "summary.json", JSON.stringify({ pdf: "..\\..\\evil.pdf", counts: { open: 9 } }));
put("2027-02", "summary.json", "{not json");
put("notamonth", "summary.json", "{}");
// legacy folder (the first audit, made before the convention) and a PDF-only month
const legacyDir = path.join(tmp, "use_the_week_2026-12-02", "PC_audit");
fs.mkdirSync(legacyDir, { recursive: true }); fs.writeFileSync(path.join(legacyDir, "PC_audit_2026-12-02.pdf"), "%PDF-1.4");
const dir2 = path.join(tmp, "pc_audit2");
fs.mkdirSync(path.join(dir2, "2027-02"), { recursive: true });
fs.writeFileSync(path.join(dir2, "2027-02", "PC_audit_2027-02-05.pdf"), "%PDF-1.4"); fs.writeFileSync(path.join(dir2, "2027-02", "PC_audit_2027-02-01.pdf"), "%PDF-1.4");
fs.mkdirSync(path.join(dir2, "2027-03"), { recursive: true });   // empty folder = not a report
fs.mkdirSync(path.join(dir2, "2027-04"), { recursive: true });
fs.writeFileSync(path.join(dir2, "2027-04", "summary.json"), JSON.stringify({ headline: "x", needsOwner: [{ id: "disk!!", text: "free space?", owner: "System Optimization", askId: "20270405-1" }, { text: "no owner here" }, { id: "d", text: "old", owner: "A", done: true }] }));
fs.writeFileSync(path.join(dir2, "2027-04", "PC_audit_2027-04-02.pdf"), "%PDF-1.4");
const NOW = new Date(2026, 11, 2, 20, 0, 0).getTime();
const svc = S.createService({ dir, now: () => NOW });

t("months newest first; unreadable month counted, other folders ignored", async () => { const r = await svc.load(); assert.strictEqual(r.ok, true); assert.deepStrictEqual(r.months.map((m) => m.month), ["2027-01", "2026-12"]); assert.strictEqual(r.skipped, 1); });
t("fields are cleaned", async () => {
  const m = (await svc.load()).months[1];
  assert.deepStrictEqual(m.counts, { open: 12, fixed: 3, back: null });
  assert.deepStrictEqual(m.needsOwner.map((x) => [x.text, x.done]), [["decide A", false], ["done B", true]]);
  assert.strictEqual(m.hasPdf, true);
});
t("a PDF name with a path is refused", async () => { const m = (await svc.load()).months[0]; assert.strictEqual(m.pdf, ""); assert.strictEqual(m.hasPdf, false); assert.strictEqual(await svc.pdfPath("2027-01"), null); });
t("pdfPath only for a real month name with a real file", async () => {
  assert.strictEqual(await svc.pdfPath("2026-12"), path.join(dir, "2026-12", "report.pdf"));
  for (const bad of ["..", "2026-12\\..", "2026-13", "", null, 5, "2027-02"]) assert.strictEqual(await svc.pdfPath(bad), null);
});
t("no folder yet = empty list, not an error; no setting = a reason", async () => {
  const r = await S.createService({ dir: path.join(tmp, "none") }).load(); assert.strictEqual(r.ok, true); assert.deepStrictEqual(r.months, []);
  assert.strictEqual((await S.createService({ dir: null }).load()).ok, false);
});
t("legacy December folder is listed (PDF only, no summary) and opens; the month folder wins when it exists", async () => {
  const s = S.createService({ dir: path.join(tmp, "none"), legacy: [{ month: "2026-12", dir: legacyDir }, { month: "bad", dir: legacyDir }] });
  const r = await s.load(); assert.deepStrictEqual(r.months.map((m) => m.month), ["2026-12"]);
  assert.strictEqual(r.months[0].hasPdf, true); assert.strictEqual(r.months[0].hasSummary, false); assert.strictEqual(r.months[0].counts.open, null);
  assert.strictEqual(await s.pdfPath("2026-12"), path.join(legacyDir, "PC_audit_2026-12-02.pdf"));
  const both = S.createService({ dir, legacy: [{ month: "2026-12", dir: legacyDir }] });
  assert.strictEqual(await both.pdfPath("2026-12"), path.join(dir, "2026-12", "report.pdf"));
});
t("a month folder with only PC_audit_*.pdf uses the newest; an empty folder is skipped", async () => {
  const s = S.createService({ dir: dir2 }); const r = await s.load();
  assert.deepStrictEqual(r.months.map((m) => m.month), ["2027-04", "2027-02"]); assert.strictEqual(r.skipped, 1);
  assert.strictEqual(await s.pdfPath("2027-02"), path.join(dir2, "2027-02", "PC_audit_2027-02-05.pdf"));
});
t("an empty or broken pc_audit month falls back to the legacy folder; repeated ids get unique suffixes", async () => {
  const d3 = path.join(tmp, "pc_audit3"); fs.mkdirSync(path.join(d3, "2026-12"), { recursive: true });   // created by the job, still empty
  const s = S.createService({ dir: d3, legacy: [{ month: "2026-12", dir: legacyDir }] });
  assert.strictEqual(await s.pdfPath("2026-12"), path.join(legacyDir, "PC_audit_2026-12-02.pdf"));
  fs.mkdirSync(path.join(d3, "2027-06"), { recursive: true });
  fs.writeFileSync(path.join(d3, "2027-06", "summary.json"), JSON.stringify({ needsOwner: [{ id: "a", text: "one", owner: "X" }, { id: "a", text: "two", owner: "X" }, { text: "three", owner: "X" }, { id: "n3", text: "four", owner: "X" }] }));
  const ids = (await s.load()).months.find((m) => m.month === "2027-06").needsOwner.map((x) => x.id);
  assert.strictEqual(new Set(ids).size, 4, ids.join());
  assert.strictEqual((await s.findItem("2027-06", ids[1])).text, "two");
  assert.ok(!("mdir" in JSON.parse(JSON.stringify((await s.load()).months[0]))));
});
t("findItem: ids cleaned, owner kept, unknown / bad input = null", async () => {
  const s = S.createService({ dir: dir2 });
  const a = await s.findItem("2027-04", "disk"); assert.strictEqual(a.owner, "System Optimization"); assert.strictEqual(a.askId, "20270405-1"); assert.strictEqual(a.done, false);
  assert.strictEqual((await s.findItem("2027-04", "n2")).owner, ""); assert.strictEqual((await s.findItem("2027-04", "d")).done, true);
  for (const bad of [["2027-04", "zzz"], ["..", "disk"], [null, "disk"], ["2027-04", 5], ["2027-05", "disk"]]) assert.strictEqual(await s.findItem(bad[0], bad[1]), null);
});
t("answers use the shared writer: audit item -> agent's pending notes (agent not running), wrong agent / done item refused", async () => {
  const root = path.join(tmp, "ws"); const agentDir = path.join(root, "System Optimization"); fs.mkdirSync(agentDir, { recursive: true });
  const s = S.createService({ dir: dir2 });
  const findRef = async (week, agent, fid) => {   // same rule as pcAuditRef in main-research.js
    const m = fid.match(/^audit:(\d{4}-\d{2}):([A-Za-z0-9_.-]{1,40})$/); const it = m ? await s.findItem(m[1], m[2]) : null;
    return !it || it.done || !it.owner || it.owner.toLowerCase() !== String(agent).trim().toLowerCase() ? null : { title: "Monthly PC audit " + it.month + ": " + it.text };
  };
  const w = require("../src/research/write").createWriter({ researchDir: path.join(tmp, "res"), root, owner: () => "Iddo", findRef, resolveAgent: (n) => (n === "System Optimization" ? agentDir : null), isRunning: () => false, deliver: async () => ({ delivered: true }) });
  const ok = await w.write({ week: "2027-W14", agent: "System Optimization", findingId: "audit:2027-04:disk", text: "Yes, clean it" });
  assert.strictEqual(ok.ok, true); assert.strictEqual(ok.delivery, "pending");
  const note = fs.readFileSync(path.join(root, "system_optimization_pending_notes.md"), "utf8");
  assert.ok(note.includes("monthly PC audit item") && note.includes("free space?") && note.includes("Yes, clean it"));
  assert.strictEqual((await w.write({ week: "2027-W14", agent: "Other", findingId: "audit:2027-04:disk", text: "x" })).ok, false);
  assert.strictEqual((await w.write({ week: "2027-W14", agent: "System Optimization", findingId: "audit:2027-04:d", text: "x" })).ok, false);
  assert.strictEqual((await w.write({ week: "2027-W14", agent: "System Optimization", findingId: "audit:2027-04:n2", text: "x" })).ok, false);
});
t("next run: first Friday 03:00, first one 1 Jan 2027, then 5 Feb 2027", () => {
  assert.strictEqual(S.nextRun(NOW), new Date(2027, 0, 1, 3).getTime());
  assert.strictEqual(S.nextRun(new Date(2027, 0, 1, 4).getTime()), new Date(2027, 1, 5, 3).getTime());
  assert.strictEqual(S.nextRun(new Date(2027, 11, 20).getTime()), new Date(2028, 0, 7, 3).getTime());
});
t("renderer and wiring guards", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const r = read("src/renderer/pcaudit.js");
  assert.ok(!/innerHTML|insertAdjacentHTML|setInterval/.test(r));
  assert.ok(/pcaudit: \{ script: "pcaudit\.js", css: "styles-pcaudit\.css"/.test(read("src/renderer/research.js")));
  assert.ok(read("src/preload.js").includes('ipcRenderer.invoke("pcaudit-open", { month })'));
  const main = read("src/research/main-research.js");
  assert.ok(main.includes('handle("pcaudit-load"') && main.includes('handle("pcaudit-open"') && main.includes('handle("pcaudit-write"'));
  assert.ok(main.includes('startsWith("audit:") ? pcAuditRef(agent, fid)') && main.includes("it.owner.toLowerCase() !== agent.trim().toLowerCase()") && main.includes("use_the_week_2026-12-02"));
  assert.ok(read("src/preload.js").includes('ipcRenderer.invoke("pcaudit-write"') && r.includes("api.pcAuditWrite(") && r.includes("ep !== epoch"));
  assert.ok(read("src/main.js").includes("openPath: (p) =>"));
});

(async () => {
  for (const [name, fn] of queue) { n++; try { await fn(); console.log("ok  " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n  " + e.message); } }
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log((n - fails) + "/" + n + " passed");
  process.exit(fails ? 1 : 0);
})();
