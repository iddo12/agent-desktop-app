// node tests/usage5hNoLimit.test.js - v1.177.0: usage_now.json windows.5h.notApplicable (no 5-hour limit on the plan)
// sets getUsageWindows().fiveHourNotApplicable, so the 5h bar reads "no limit" instead of a message estimate.
"use strict";
require("./helpers/tmpCleanup");
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "u5h-"));
fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true }); fs.mkdirSync(path.join(home, "um"));
process.env.USERPROFILE = home; process.env.HOME = home;
const usageNow = path.join(home, "um", "usage_now.json");
process.env.AGENT_DESKTOP_THROTTLE_FILE = usageNow;
const archive = require(path.join(__dirname, "..", "src", "archive.js"));
const iso = (ms) => new Date(ms).toISOString();
let n = 0, clock = 0;
function check(name, doc, want) {
  n++;
  if (doc === null) { try { fs.unlinkSync(usageNow); } catch (e) {} } else fs.writeFileSync(usageNow, "\uFEFF" + JSON.stringify(doc));
  clock += 120000; const real = Date.now; Date.now = () => real() + clock;   // step past the 60 s memo
  let w; try { w = archive.getUsageWindows(); } finally { Date.now = real; }
  assert.strictEqual(w.fiveHourNotApplicable, want, name);
}
const now = Date.now();
check("flag set, fresh file", { at: iso(now), windows: { "5h": { notApplicable: true, usedPct: null } } }, true);
check("flag absent", { at: iso(now), windows: { "5h": { usedPct: 40 } } }, false);
check("flag set but file 2 days old", { at: iso(now - 48 * 3600e3), windows: { "5h": { notApplicable: true } } }, false);
check("no usage_now.json", null, false);
console.log(n + "/" + n + " usage5hNoLimit checks passed");
