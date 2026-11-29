// node tests/usage7dEpoch.test.js - v1.177.0: sessions first seen before plan_epoch.json (plan change / Full reset) are ignored
// for the 5h/7d badges, and the shared single cache is not trusted while such sessions exist (30 Nov: 95-96% vs real 2%).
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "u7d-"));
fs.mkdirSync(path.join(home, ".claude")); fs.mkdirSync(path.join(home, "um"));
process.env.USERPROFILE = home; process.env.HOME = home;
const usageNow = path.join(home, "um", "usage_now.json");
process.env.AGENT_DESKTOP_THROTTLE_FILE = usageNow;
const archive = require(path.join(__dirname, "..", "src", "archive.js"));
let n = 0, fails = 0;
function t(name, fn) { n++; try { fn(); } catch (e) { fails++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } }
const now = Date.now(), H = 3600e3, R = Math.round(now / 1000) + 3 * 86400, iso = (ms) => new Date(ms).toISOString();
const EPOCH = now - 3 * H;
const row = (p7, firstAgoH, changedAgoMin) => ({ p5: null, r5: null, p7, r7: R, firstSeenAt: iso(now - firstAgoH * H), changedAt: iso(now - changedAgoMin * 60e3), seenAt: iso(now - changedAgoMin * 60e3) });
function setup(rows, { epoch = EPOCH, legacy7 = 95, model7 = 3 } = {}) {
  const o = {}; rows.forEach((r, i) => { o["s" + i] = r; });
  fs.writeFileSync(path.join(home, ".claude", "agent-desktop-rate-limits-by-session.json"), JSON.stringify(o));
  fs.writeFileSync(path.join(home, ".claude", "agent-desktop-rate-limits.json"), JSON.stringify({ sevenDayUsedPct: legacy7, sevenDayResetsAt: R, updatedAt: iso(now) }));
  fs.writeFileSync(usageNow, JSON.stringify({ at: iso(now), windows: { "7d": { usedPct: model7, resetsAt: iso(R * 1000), basis: "live" } } }));
  const pe = path.join(home, "um", "plan_epoch.json");
  if (epoch) fs.writeFileSync(pe, JSON.stringify({ planChangedAt: iso(epoch) })); else if (fs.existsSync(pe)) fs.unlinkSync(pe);
}
let clock = 0;   // step past the 10 s / 60 s memos between cases
const read = () => { clock += 120000; const real = Date.now; Date.now = () => real() + clock; try { return archive.getConfirmedRateLimits(); } finally { Date.now = real; } };
t("pre-epoch sessions newest with 95/96: badge uses the post-epoch session", () => {
  setup([row(95, 50, 1), row(96, 5, 2), row(2, 2, 4)]);
  const s = read().sevenDay; assert.strictEqual(s.usedPct, 2); assert.strictEqual(s.source, "session");
});
t("only pre-epoch sessions: polluted single cache skipped, usage model answers", () => {
  setup([row(95, 50, 1), row(96, 5, 2)]);
  const s = read().sevenDay; assert.strictEqual(s.usedPct, 3); assert.strictEqual(s.source, "usage-model");
});
t("post-epoch sessions that never changed still count; highest wins, aged by seenAt", () => {
  const unchanged = (p7, firstAgoMin, seenAgoMin) => ({ p5: null, r5: null, p7, r7: R, firstSeenAt: iso(now - firstAgoMin * 60e3), changedAt: iso(now - firstAgoMin * 60e3), seenAt: iso(now - seenAgoMin * 60e3) });
  setup([row(95, 50, 1), unchanged(1, 120, 60), unchanged(2, 60, 3), unchanged(2, 30, 1)]);
  const s = read().sevenDay; assert.strictEqual(s.usedPct, 2); assert.ok(s.ageSeconds < 15 * 60, "fresh by seenAt");
});
t("no plan_epoch.json: old behaviour (newest change wins)", () => {
  setup([row(40, 50, 1), row(2, 2, 4)], { epoch: 0 });
  assert.strictEqual(read().sevenDay.usedPct, 40);
});
console.log(`${n - fails}/${n} passed`);
fs.rmSync(home, { recursive: true, force: true });
process.exit(fails ? 1 : 0);
