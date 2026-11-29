// node tests/terminalMask.test.js - v1.178.0: the Terminal tab's bottom mask covers exactly Claude Code's input box,
// never the running tool box above it (Iddo 2026-11-30, "again": the PowerShell box looked cut off while it ran).
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const M = require("../src/terminalMask.js");
let n = 0, fails = 0;
function t(name, fn) { n++; try { fn(); } catch (e) { fails++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } }
const R = "\u2500".repeat(80);
const pad = (k) => Array(k).fill("");

t("current CLI layout: rule / prompt / rule / footer -> top border row", () => {
  const rows = [...pad(10), "\u25cf PowerShell(Get-ChildItem -Recurse E:\\x)", "  \u23bf  Running\u2026", "", "\u273b Running\u2026 (esc to interrupt)", "", R, "> ", R, "  \u23f5\u23f5 auto mode on (shift+tab to cycle)"];
  assert.strictEqual(M.findInputBoxTop(rows), rows.length - 4);
});
t("short footer no longer hides the running tool box (old fixed 5 rows did)", () => {
  const rows = [...pad(10), "\u25cf PowerShell(long command)", "  \u23bf  Running\u2026", R, "> ", R];
  const top = M.findInputBoxTop(rows);
  assert.strictEqual(top, 12);
  assert.ok(rows.length - top < 5, "mask now covers 3 rows here, the tool box rows stay visible");
});
t("long footer: the whole box is still covered from its top border", () => {
  const rows = [...pad(5), "out", R, "> ", R, "  footer 1", "  footer 2", "  footer 3"];
  assert.strictEqual(M.findInputBoxTop(rows), 6);
});
t("old rounded box with side borders and the \u276f prompt", () => {
  const rows = [...pad(5), "\u256d" + "\u2500".repeat(60) + "\u256e", "\u2502 \u276f type here" + " ".repeat(48) + "\u2502", "\u2570" + "\u2500".repeat(60) + "\u256f", "  ? for shortcuts"];
  assert.strictEqual(M.findInputBoxTop(rows), 5);
});
t("multi-line draft in the CLI box", () => {
  const rows = [...pad(5), R, "> line one", "  line two", "  line three", R, "  footer"];
  assert.strictEqual(M.findInputBoxTop(rows), 5);
});
t("no box (permission dialog, scrolled up, plain output) -> -1, mask hidden", () => {
  assert.strictEqual(M.findInputBoxTop([...pad(5), R, " Bash command", "   rm x", " Do you want to proceed?", " \u276f 1. Yes", "   2. No", R]), -1);
  assert.strictEqual(M.findInputBoxTop(["a", "b", "c"]), -1);
  assert.strictEqual(M.findInputBoxTop([]), -1);
  assert.strictEqual(M.findInputBoxTop(null), -1);
});
t("a quoted '> ' under a divider higher up never beats the real box below", () => {
  const rows = [R, "> quoted text in output", R, ...pad(20), R, "> ", R, "  footer"];
  assert.strictEqual(M.findInputBoxTop(rows), rows.length - 4);
});
t("review: markdown hr / blockquote / hr with live output after it is not the box", () => {
  const rows = [...pad(4), "answer text", R, "> quoted line", R, "more answer", "● PowerShell(cmd)", "  ⎿  Running…", "", "✻ Running…", "x", "y", "z"];
  assert.strictEqual(M.findInputBoxTop(rows), -1);
  const dashes = "-".repeat(40);
  assert.strictEqual(M.findInputBoxTop([...pad(4), dashes, "> a", dashes, "out 1", "out 2", "out 3", "out 4", "out 5"]), -1);
});
t("trailing blank rows under the footer are free", () => {
  assert.strictEqual(M.findInputBoxTop([...pad(4), "out", R, "> ", R, "  footer", "", "", "", "", "", ""]), 5);
});
t("a box higher than the bottom 16 rows is not the input box", () => {
  const rows = [R, "> ", R, ...pad(30)];
  assert.strictEqual(M.findInputBoxTop(rows), -1);
});
t("short dashes are not a border", () => {
  assert.ok(!M.isRule("-----"));
  assert.ok(M.isRule("  " + R + "  "));
  assert.ok(!M.isRule("\u2500\u2500 Title \u2500\u2500" + "\u2500".repeat(30)));
});
t("geometry: covers from the box top to the mask bottom; hidden when no box", () => {
  assert.deepStrictEqual(M.maskGeometry(20, 100, 17, 100 + 24 * 17 + 5), { show: true, height: 4 * 17 + 5 });
  assert.deepStrictEqual(M.maskGeometry(-1, 100, 17, 600), { show: false, height: 0 });
  assert.deepStrictEqual(M.maskGeometry(5, 100, 0, 600), { show: false, height: 0 });
  assert.deepStrictEqual(M.maskGeometry(50, 100, 17, 600), { show: false, height: 0 });
});
t("wiring: CSS no longer fixes 92px, renderer re-places the mask on render/scroll/refit, script tag loaded", () => {
  const css = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "styles.css"), "utf8");
  const rule = /#terminal-bottom-mask \{[^}]*\}/.exec(css)[0];
  assert.ok(/height: 0;/.test(rule) && !/92px/.test(rule));
  const js = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "renderer.js"), "utf8");
  assert.ok(/term\.onRender\(/.test(js) && /term\.onScroll\(/.test(js));
  assert.ok(/function refitActiveTerminal\(\)[\s\S]{0,400}scheduleTerminalMask\(\)/.test(js));
  assert.ok(/TerminalMask\.findInputBoxTop/.test(js) && /TerminalMask\.SCAN_ROWS/.test(js));
  const html = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "index.html"), "utf8");
  assert.ok(html.indexOf("../terminalMask.js") > 0 && html.indexOf("../terminalMask.js") < html.indexOf("renderer.js\""));
});

console.log(`terminalMask: ${n - fails}/${n} passed`);
if (fails) process.exit(1);
