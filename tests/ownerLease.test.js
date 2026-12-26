"use strict";
// v1.217.0 owner lease. Mock data only: never reads the live ~/.claude/sessions or session_owner.
const assert = require("assert");
const fs = require("fs"), path = require("path"), os = require("os");
const ch = require("../src/agentChannel");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "lease-"));
const sessionsDir = path.join(tmp, "sessions"), ownerDir = path.join(tmp, "owner"), projectsDir = path.join(tmp, "projects"), agent = path.join(tmp, "ws", "Alpha");
for (const d of [sessionsDir, ownerDir, agent]) fs.mkdirSync(d, { recursive: true });
const NOW = Date.now(), MIN = 60000, H = 60 * MIN;
let alivePids = new Set([100]);
const opts = () => ({ sessionsDir, ownerDir, projectsDir, now: NOW, alive: (p) => alivePids.has(p), startOf: () => null });
function setup(ageMs, lease) {
  for (const d of [sessionsDir, ownerDir]) for (const f of fs.readdirSync(d)) if (f !== "dropped") fs.unlinkSync(path.join(d, f));
  fs.writeFileSync(path.join(sessionsDir, "0.json"), JSON.stringify({ pid: 100, sessionId: "s0", cwd: agent, entrypoint: "claude-desktop", status: "idle", statusUpdatedAt: NOW - ageMs }));
  fs.writeFileSync(path.join(ownerDir, "Alpha.json"), JSON.stringify({ sessionId: "s0", pid: 100, beat: (NOW - ageMs) / 1000, human_at: (NOW - ageMs) / 1000 }));
  if (lease !== undefined) fs.writeFileSync(path.join(ownerDir, "config.json"), JSON.stringify({ mode: "enforce", lease }));
}
const find = () => ch.liveForeignOwner(agent, opts());
let fails = 0, n = 0;
const t = (name, fn) => { n++; try { fn(); console.log("ok - " + name); } catch (e) { fails++; console.log("FAIL - " + name + ": " + e.message); } };

for (const [label, age] of [["31 minutes", 31 * MIN], ["7 hours", 7 * H], ["48 hours", 48 * H]]) {
  t("lease on: live owner idle " + label + " is still the owner (refused)", () => {
    alivePids = new Set([100]); setup(age, true);
    const o = find(); assert.ok(o, "owner must count"); assert.strictEqual(o.why, "lease"); assert.strictEqual(o.owner, true);
  });
  t("lease off: owner idle " + label + " is free (old behaviour)", () => {
    alivePids = new Set([100]); setup(age, false); assert.strictEqual(find(), null);
  });
}
t("lease key absent (no config.json): old behaviour", () => { alivePids = new Set([100]); setup(7 * H); assert.strictEqual(find(), null); });
t("lease on, owner process dead: allowed (no foreign owner)", () => { alivePids = new Set(); setup(48 * H, true); assert.strictEqual(find(), null); });
t("lease on does not make a non-owner chat count", () => {
  alivePids = new Set([100, 101]); setup(48 * H, true);
  fs.writeFileSync(path.join(sessionsDir, "1.json"), JSON.stringify({ pid: 101, sessionId: "s1", cwd: agent, entrypoint: "claude-desktop", status: "idle", statusUpdatedAt: NOW - 48 * H }));
  const o = ch.liveForeignOwners(agent, opts()); assert.strictEqual(o.length, 1); assert.strictEqual(o[0].sessionId, "s0");
});
t("lease on, owner within 30 minutes keeps its old reason", () => { alivePids = new Set([100]); setup(5 * MIN, true); assert.strictEqual(find().why, "recent-owner"); });
t("parkRefused writes the guard's format and appends", () => {
  const file = ch.parkRefused(agent, "s0", "Agent Desktop (a wake-up line)", "hello wake", { ownerDir, now: NOW });
  assert.strictEqual(path.basename(file), "Alpha__s0.txt");
  ch.parkRefused(agent, "s0", "Agent Desktop (a card)", "second", { ownerDir, now: NOW });
  const txt = fs.readFileSync(file, "utf8");
  assert.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d Agent Desktop \(a wake-up line\)\nhello wake\n\n/.test(txt), txt);
  assert.ok(txt.includes("second"));
});
t("parkRefused writes nothing for empty text or unknown owner", () => {
  assert.strictEqual(ch.parkRefused(agent, "unknown", "x", "text", { ownerDir }), "");
  assert.strictEqual(ch.parkRefused(agent, "s0", "x", "  ", { ownerDir }), "");
});
t("main.js parks real messages but not the keep-going nudge", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
  assert.ok(/if \(what === "the nudge"\) return "";[\s\S]{0,200}\.parkRefused\(agentPath, fo\.sessionId/.test(src));
  assert.ok(src.includes("left in the owner's inbox"));
});
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
