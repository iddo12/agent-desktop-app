// node tests/argusWeekLabel.test.js - ARGUS Ideas card week label (regression check for recurrence rc-fdc9af4b).
// The card showed a bare "2026-W47" because index.html loaded argus.js without research-filter.js before it.
// Checks: index.html loads research-filter.js BEFORE argus.js; argus.js uses researchFilter.weekLabel; weekLabel gives a date range.
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const RF = require("../src/renderer/research-filter");
let n = 0, fails = 0;
const t = (name, fn) => { n++; try { fn(); console.log("ok   " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); } };
const html = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "index.html"), "utf8");
const argus = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "argus.js"), "utf8");

t("index.html loads research-filter.js before argus.js", () => {
  const rf = html.search(/<script\s+src="research-filter\.js"/);
  const ar = html.search(/<script\s+src="argus\.js"/);
  assert.ok(rf >= 0, "research-filter.js script tag missing");
  assert.ok(ar >= 0, "argus.js script tag missing");
  assert.ok(rf < ar, "research-filter.js must come before argus.js");
});

t("argus.js formats the Ideas week with researchFilter.weekLabel", () => {
  assert.ok(/researchFilter/.test(argus) && /weekLabel\(recs\.week\)/.test(argus), "argus.js no longer calls weekLabel(recs.week)");
});

t("weekLabel turns 2026-W47 into a date range with the week number", () => {
  const s = RF.weekLabel("2026-W47");
  assert.ok(/Nov/.test(s) && /2026/.test(s) && /\(W47\)$/.test(s), "got: " + s);
  assert.notStrictEqual(s, "2026-W47");
});

console.log(`\n${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
