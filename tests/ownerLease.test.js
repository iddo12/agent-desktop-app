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

for (const [label, age] of [["31 minutes", 31 * MIN], ["7 hours", 7 * H], ["47 hours", 47 * H]]) {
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
  alivePids = new Set([100, 101]); setup(47 * H, true);
  fs.writeFileSync(path.join(sessionsDir, "1.json"), JSON.stringify({ pid: 101, sessionId: "s1", cwd: agent, entrypoint: "claude-desktop", status: "idle", statusUpdatedAt: NOW - 47 * H }));
  const o = ch.liveForeignOwners(agent, opts()); assert.strictEqual(o.length, 1); assert.strictEqual(o[0].sessionId, "s0");
});
t("lease on, owner within 30 minutes keeps its old reason", () => { alivePids = new Set([100]); setup(5 * MIN, true); assert.strictEqual(find().why, "recent-owner"); });
t("lease on, owner quiet 49 hours (hung): lease ends, allowed", () => { alivePids = new Set([100]); setup(49 * H, true); assert.strictEqual(find(), null); });
t("lease off or on, 47 hours is refused, 49 hours allowed (cap boundary)", () => {
  alivePids = new Set([100]); setup(47 * H, true); assert.strictEqual(find().why, "lease");
  setup(49 * H, true); assert.strictEqual(find(), null);
});
t("lease fails SAFE: ETIMEDOUT reading config = lease ON, not cached", () => {
  alivePids = new Set([100]); setup(7 * H, false);
  const bad = () => { const e = new Error("slow"); e.code = "ETIMEDOUT"; throw e; };
  assert.strictEqual(ch.leaseEnabled(ownerDir, undefined, bad), true);
  const o = ch.liveForeignOwner(agent, { ...opts(), leaseReader: bad }); assert.ok(o && o.why === "lease");
  assert.strictEqual(ch.leaseEnabled(ownerDir), false, "failure must not have been cached");
  const enoent = () => { const e = new Error("none"); e.code = "ENOENT"; throw e; };
  assert.strictEqual(ch.leaseEnabled(ownerDir, undefined, enoent), false);
});
t("an injected now/reader never writes the lease cache", () => {
  setup(7 * H, false); ch.leaseEnabled(ownerDir); // caches false
  assert.strictEqual(ch.leaseEnabled(ownerDir, NOW, () => ({ lease: true })), true);
  assert.strictEqual(ch.leaseEnabled(ownerDir), false);
});
t("parkRefused writes one unique file per message in the guard's readable name pattern", () => {
  const f1 = ch.parkRefused(agent, "s0", "Agent Desktop (a wake-up line)", "hello wake", { ownerDir, now: NOW });
  const f2 = ch.parkRefused(agent, "s0", "Agent Desktop (a card)", "second", { ownerDir, now: NOW });
  assert.ok(f1 && f2 && f1 !== f2);
  for (const f of [f1, f2]) assert.ok(/^Alpha__s0__.*\.txt$/.test(path.basename(f)), f);
  const txt = fs.readFileSync(f1, "utf8");
  assert.ok(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d Agent Desktop \(a wake-up line\)\nhello wake\n\n/.test(txt), txt);
  assert.ok(fs.readFileSync(f2, "utf8").includes("second"));
});
t("parkRefused agent part matches session_owner.py safe(): spaces, & and _ are removed", () => {
  const f = ch.parkRefused(path.join(os.tmpdir(), "QA Verifier & Co_Agent"), "s9", "x", "name pattern text", { ownerDir, now: NOW });
  assert.ok(/^QAVerifierCoAgent__s9__.*\.txt$/.test(path.basename(f)), f);
});
t("parkRefused dedupes identical text", () => {
  const a = ch.parkRefused(agent, "s0", "x", "same text dup", { ownerDir, now: NOW });
  const b = ch.parkRefused(agent, "s0", "x", "same text dup", { ownerDir, now: NOW });
  assert.ok(a); assert.strictEqual(b, "");
  const n2 = fs.readdirSync(path.join(ownerDir, "dropped")).filter((f) => fs.readFileSync(path.join(ownerDir, "dropped", f), "utf8").includes("same text dup")).length;
  assert.strictEqual(n2, 1);
});
t("parkRefused writes nothing for empty text or unknown owner", () => {
  assert.strictEqual(ch.parkRefused(agent, "unknown", "x", "text", { ownerDir }), "");
  assert.strictEqual(ch.parkRefused(agent, "s0", "x", "  ", { ownerDir }), "");
});
t("main.js parks real messages but not the keep-going nudge", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
  assert.ok(/if \(what === "the nudge"\) return "";[\s\S]{0,700}\.parkRefused\(agentPath, fo\.sessionId/.test(src));
  assert.ok(/if \(fo\.owner !== true \|\| !fo\.sessionId \|\| fo\.sessionId === "unknown"\)[\s\S]{0,300}NOT parked[\s\S]{0,200}slice\(0, 80\)/.test(src), "non-owner / unknown must be logged, not parked");
  assert.ok(src.includes("left in the owner's inbox"));
});
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* ignore */ }
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
