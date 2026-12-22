// node tests/promptMaker.test.js - Prompt Maker (v1.208.0, window v1.210.0): prompt builder, validation, wiring. Pure, no temp files.
"use strict";
const fs = require("fs"), path = require("path"), assert = require("assert");
const P = require("../src/promptMaker");
let n = 0, fails = 0;
const t = (name, fn) => { n++; try { fn(); console.log("ok   " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); } };
const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");
const NOW = new Date(2026, 11, 22, 22, 30, 0);

t("parseTasks strips bullets/numbers/checkboxes, drops blanks, handles CRLF", () => {
  assert.deepStrictEqual(P.parseTasks("1. a\r\n- b\n\n  * c\n[ ] d\n[x] e\n2) f\nplain"), ["a", "b", "c", "d", "e", "f", "plain"]);
  assert.deepStrictEqual(P.parseTasks(null), []);
});
t("a task that merely starts with a number word is kept whole", () => assert.deepStrictEqual(P.parseTasks("2026 report\n3d model"), ["2026 report", "3d model"]));
t("parseHours accepts 8, 7.5, 7,5 and rejects text, negatives and empty", () => {
  assert.strictEqual(P.parseHours("8"), 8); assert.strictEqual(P.parseHours("7.5"), 7.5); assert.strictEqual(P.parseHours("7,5"), 7.5);
  for (const bad of ["", "abc", "-2", "1e3", "8h", null, "0x10"]) assert.ok(Number.isNaN(P.parseHours(bad)), String(bad));
});
t("validate: empty tasks, hours out of range, too many tasks, too long", () => {
  assert.strictEqual(P.validate("  \n ", 5).ok, false);
  assert.strictEqual(P.validate("a", 0).ok, false); assert.strictEqual(P.validate("a", 49).ok, false); assert.strictEqual(P.validate("a", "x").ok, false);
  assert.strictEqual(P.validate(Array(41).fill("a").join("\n"), 5).ok, false);
  assert.strictEqual(P.validate("x".repeat(6001), 5).ok, false);
  assert.strictEqual(P.validate("a", 0.5).ok, true); assert.strictEqual(P.validate("a", 48).ok, true);
});
t("build: numbered tasks, hours, end time (next day), all required rules present", () => {
  const r = P.build("fix A\n- fix B", "8", NOW, "Iddo"); assert.ok(r.ok);
  assert.strictEqual(r.until, "06:30 tomorrow");
  const p = r.prompt;
  assert.ok(p.includes("1. fix A\n2. fix B"));
  assert.ok(p.includes("away for 8 hours"));
  for (const must of ["Never ask Iddo anything", "PARKED", "next task that needs no Iddo", "every remaining item truly needs Iddo", "Never publish, send, delete or merge", "BLOCKED: <one-line reason>", "DONE: <summary>", "every 2 minutes", "about 06:30 tomorrow"]) assert.ok(p.includes(must), must);
});
t("build: same-day end time, singular hour, 'days' for long runs", () => {
  assert.strictEqual(P.build("a", 1, new Date(2026, 11, 22, 9, 0)).until, "10:00");
  assert.ok(P.build("a", 1, NOW).prompt.includes("away for 1 hour "));
  assert.strictEqual(P.build("a", 30, new Date(2026, 11, 22, 9, 0)).until, "15:00 tomorrow");
});
t("QA fixes: bare bullets dropped, '- [ ] x' cleaned, 0.96 h is '1 hour', owner defaults neutral", () => {
  assert.deepStrictEqual(P.parseTasks("1.\n*\n- [ ] x\n- [x] y\n[ ] z"), ["x", "y", "z"]);
  assert.ok(P.build("a", "0.96", NOW).prompt.includes("away for 1 hour "));
  const d = P.build("a", 2, NOW).prompt; assert.ok(d.includes("the owner is away") && d.includes("Never ask the owner anything") && !/Iddo/.test(d));
});
t("build refuses bad input with a reason and no prompt", () => { const r = P.build("", 5, NOW); assert.strictEqual(r.ok, false); assert.ok(r.reason); assert.strictEqual(r.prompt, undefined); });
t("task text is passed through as plain text (no template expansion)", () => { const r = P.build("echo ${x} $(whoami) <b>", 2, NOW); assert.ok(r.prompt.includes("1. echo ${x} $(whoami) <b>")); });
t("module has no DOM/fs/require use", () => { const s = R("promptMaker.js"); assert.ok(!/require\(|document\.|window\.|fs\./.test(s.replace(/^\s*\/\/.*$/gm, "").replace(/typeof window[^;]*;/g, "").replace(/typeof module[^;]*;/g, ""))); });
t("wiring: nav button, window opener, overlay list no longer holds the old panel, index.html", () => {
  assert.ok(R("renderer", "index.html").includes("prompt-nav.js") && R("renderer", "index.html").includes("styles-prompt-nav.css"));
  assert.ok(!R("renderer", "viewmanager.js").includes('id: "prompt"'));
  assert.ok(!R("renderer", "renderer.js").includes('"prompt-open"'));
  assert.ok(R("renderer", "prompt-nav.js").includes("promptMakerOpen") && R("renderer", "prompt-window.html").includes("../promptMaker.js"));
  assert.ok(R("renderer", "leftpane.js").includes("prompt:"));
  const sc = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8")).scripts.test;
  assert.ok(sc.includes("tests/promptMaker.test.js") && sc.includes("tests/promptMakerStore.test.js"));
});
t("pickHours: digits, number words one..twenty-four, and nothing else", () => {
  assert.strictEqual(P.pickHours("I will be away for three hours."), "3");
  assert.strictEqual(P.pickHours("gone for about 2.5 hours"), "2.5");
  assert.strictEqual(P.pickHours("away for twenty-four hours"), "24");
  assert.strictEqual(P.pickHours("for twenty two hrs"), "22");
  assert.strictEqual(P.pickHours("for some hours"), null);
  assert.strictEqual(P.pickHours("check the NAS"), null);
});
console.log("\n" + (n - fails) + "/" + n + " passed"); process.exit(fails ? 1 : 0);
