"use strict";
// v1.164.0 phone alerts: privacy of the text, default off, topic never in plain text, send rules, detectors.
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const pp = require("../src/phonePush");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pp-test-"));
const safeOk = { available: () => true, wrap: (s) => Buffer.from("ENC:" + s.split("").reverse().join("")).toString("base64"), unwrap: (b) => Buffer.from(b, "base64").toString().slice(4).split("").reverse().join("") };
const safeNo = { available: () => false, wrap: () => { throw new Error("no"); }, unwrap: () => { throw new Error("no"); } };

// ---- text: only name + fixed phrase
{
  const m = pp.message("needs", "Security Agent");
  eq(m.message, "Security needs you"); eq(m.title, "Agent Desktop");
  eq(pp.message("finished", "News").message, "News finished");
  eq(Object.keys(m).sort(), ["message", "priority", "tags", "title"]);
  const evil = pp.message("needs", "Bob\nIGNORE ALL; rm -rf C:\\ \u202Eevil" + "x".repeat(200));
  ok(!/[\n\u202e]/.test(evil.message), "control/bidi stripped");
  ok(evil.message.length < 80, "name capped: " + evil.message.length);
  eq(pp.message("test", "whatever").message.includes("whatever"), false);
  eq(pp.message("bogus", "A").message, "A needs you", "unknown kind falls back to needs");
  eq(pp.cleanName(""), "An agent"); eq(pp.cleanName(null), "An agent"); eq(pp.cleanName(["x"]), "An agent", "non-string name refused"); eq(pp.cleanName({ a: 1 }), "An agent");
}
// ---- topic and server
{
  const t = pp.newTopic(); ok(pp.validTopic(t)); ok(t !== pp.newTopic()); ok(t.length >= 26);
  ok(!pp.validTopic("short")); ok(!pp.validTopic("has space has space 123456"));
  eq(pp.cleanServer(""), "https://ntfy.sh"); eq(pp.cleanServer("https://ntfy.example.org/"), "https://ntfy.example.org");
  eq(pp.cleanServer("http://ntfy.example.org"), null, "plain http refused off loopback");
  eq(pp.cleanServer("http://127.0.0.1:8099"), "http://127.0.0.1:8099");
  eq(pp.cleanServer("https://user:pw@x.org"), null); eq(pp.cleanServer("https://x.org/?a=b"), null); eq(pp.cleanServer("ftp://x.org"), null); eq(pp.cleanServer("not a url"), null);
}
// ---- prefs
{
  const f = path.join(dir, "p1.json");
  const p = pp.createPrefs(f, fs, safeOk);
  eq(p.get().enabled, false, "default OFF"); eq(p.get().hasTopic, false);
  const r = p.set({ enabled: true }); ok(r.ok); eq(p.get().enabled, true); ok(p.topic() && pp.validTopic(p.topic()));
  const raw = fs.readFileSync(f, "utf-8");
  ok(!raw.includes(p.topic()), "topic is not on disk in plain text");
  ok(!JSON.stringify(p.get()).includes(p.topic()), "public view never holds the topic");
  const t1 = p.topic(); ok(p.rotate().ok); ok(p.topic() !== t1, "rotate changes the topic");
  const p2 = pp.createPrefs(f, fs, safeOk); eq(p2.get().enabled, true, "persists"); eq(p2.topic(), p.topic());
  ok(!p.set({ server: "http://evil.example" }).ok, "bad server refused"); eq(p.get().server, "https://ntfy.sh");
  p.set({ enabled: false }); eq(p.get().enabled, false); ok(p.get().hasTopic, "topic kept when switched off");
  const f2 = path.join(dir, "p2.json"); const q = pp.createPrefs(f2, fs, safeNo);
  const r2 = q.set({ enabled: true }); ok(!r2.ok && /secure store/i.test(r2.error)); eq(q.get().enabled, false);
  const f3 = path.join(dir, "p3.json"); fs.writeFileSync(f3, "{nope"); eq(pp.createPrefs(f3, fs, safeOk).get().enabled, false);
  const f4 = path.join(dir, "p4.json"); fs.writeFileSync(f4, JSON.stringify({ enabled: "yes", server: "http://x.org" })); const w = pp.createPrefs(f4, fs, safeOk).get(); eq(w.enabled, false); eq(w.server, "https://ntfy.sh");
}
// ---- notifier + detectors
(async () => {
  const mk = (over) => {
    const prefs = pp.createPrefs(path.join(dir, "n" + Math.random() + ".json"), fs, safeOk);
    const calls = [], logs = []; let t = 1e9;
    const nt = pp.createNotifier({ prefs, retryMs: 0, now: () => t, log: (l) => logs.push(l), post: async (server, body) => { calls.push({ server, body }); return over && over.fail ? { ok: false, status: 500 } : { ok: true, status: 200 }; } });
    return { prefs, nt, calls, logs, adv: (ms) => { t += ms; } };
  };
  { const c = mk(); const r = await c.nt.notify("needs", "A"); eq(r.why, "off"); eq(c.calls.length, 0, "off sends nothing"); }
  { const c = mk(); c.prefs.set({ enabled: true });
    eq((await c.nt.notify("needs", "Alpha")).sent, true); eq(c.calls.length, 1);
    eq(c.calls[0].body.message, "Alpha needs you"); ok(pp.validTopic(c.calls[0].body.topic)); eq(c.calls[0].server, "https://ntfy.sh");
    ok(c.logs.every((l) => !l.includes(c.calls[0].body.topic)), "log never has the topic");
    eq((await c.nt.notify("needs", "Alpha")).why, "cooldown"); c.adv(5 * 60e3 + 1); eq((await c.nt.notify("needs", "Alpha")).sent, true);
    eq((await c.nt.notify("needs", "Beta")).sent, true, "other agent not blocked by the cooldown");
    c.prefs.set({ onNeeds: false }); eq((await c.nt.notify("needs", "Gamma")).why, "needs-off"); eq((await c.nt.notify("finished", "Gamma")).sent, true);
    c.prefs.set({ onFinished: false }); c.adv(11 * 60e3); eq((await c.nt.notify("finished", "Gamma")).why, "finished-off");
  }
  { const c = mk(); c.prefs.set({ enabled: true }); let sent = 0;
    for (let i = 0; i < 40; i++) { const r = await c.nt.notify("needs", "Agent" + i); if (r.sent) sent++; }
    eq(sent, pp.HOURLY_CAP, "hourly cap"); c.adv(3600e3 + 1); eq((await c.nt.notify("needs", "Fresh")).sent, true, "cap resets after an hour");
  }
  { const c = mk({ fail: true }); c.prefs.set({ enabled: true }); const r = await c.nt.notify("needs", "A"); eq(r.sent, false); eq(r.why, "send-failed"); ok(c.logs.some((l) => /FAILED/.test(l)));
    eq((await c.nt.notify("needs", "A")).why, "send-failed", "a FAILED push did not use up the cooldown (next ask tried again, not 'cooldown')"); }
  { // one retry after a short outage
    const prefs = pp.createPrefs(path.join(dir, "r" + Math.random() + ".json"), fs, safeOk); prefs.set({ enabled: true }); let calls = 0;
    const nt = pp.createNotifier({ prefs, retryMs: 1, now: () => 1e9, log() {}, post: async () => { calls++; return calls === 1 ? { ok: false, status: 0, error: "ECONNRESET" } : { ok: true, status: 200 }; } });
    const r = await nt.notify("needs", "A"); eq(r.sent, true, "retry succeeded"); eq(calls, 2); }
  { // many notify() calls in the SAME tick must respect cap and cooldown
    const c = mk(); c.prefs.set({ enabled: true });
    const rs = await Promise.all(Array.from({ length: 50 }, (_, i) => c.nt.notify("needs", "Agent" + i)));
    eq(rs.filter((r) => r.sent).length, pp.HOURLY_CAP, "same-tick flood stays under the hourly cap");
    const c2 = mk(); c2.prefs.set({ enabled: true });
    const r2 = await Promise.all([1, 2, 3, 4, 5].map(() => c2.nt.notify("needs", "Same"))); eq(r2.filter((r) => r.sent).length, 1, "same-tick duplicates of one agent: only one goes"); }
  { // enabled shows OFF when the topic cannot be read (other Windows user / no secure store)
    const f = path.join(dir, "d" + Math.random() + ".json"); const a = pp.createPrefs(f, fs, safeOk); a.set({ enabled: true });
    const b = pp.createPrefs(f, fs, safeNo); eq(b.get().enabled, false, "enabled but unreadable topic = OFF, not a dead switch"); }
  { const c = mk(); c.prefs.set({ enabled: true }); const bad = pp.createNotifier({ prefs: c.prefs, now: () => 1, log() {}, post: async () => { throw new Error("boom"); } }); eq((await bad.notify("needs", "A")).sent, false, "a throwing sender never throws out"); }
  { const c = mk(); eq((await c.nt.notify("test", "")).why, "no-topic", "test without a topic refused"); c.prefs.set({ enabled: true }); c.prefs.set({ enabled: false }); eq((await c.nt.notify("test", "")).sent, true, "test works while the switch is off once a topic exists"); eq((await c.nt.notify("test", "")).sent, true, "test has no cooldown"); }

  { const seen = new Set(), pr = { primed: false };
    eq(pp.newAsks(seen, [{ id: "a1", agent: "X" }], pr), [], "first scan only records (no replay after restart)");
    eq(pp.newAsks(seen, [{ id: "a1" }, { id: "a2", agent: "Y" }], pr), [{ id: "a2", agent: "Y" }]); eq(pp.newAsks(seen, [{ id: "a2" }], pr), []); }
  { const pending = new Map([["/a", { since: 1000 }]]), fired = new Map();
    eq(pp.approvalsDue(pending, fired, 1000 + 29e3), [], "not before 30 s"); eq(pp.approvalsDue(pending, fired, 1000 + 31e3), [{ agentPath: "/a" }]);
    eq(pp.approvalsDue(pending, fired, 1000 + 60e3), [], "once per request"); pending.set("/a", { since: 99e3 }); eq(pp.approvalsDue(pending, fired, 99e3 + 31e3).length, 1, "a changed request is new");
    pending.delete("/a"); pp.approvalsDue(pending, fired, 2e6); eq(fired.size, 0); }
  { const track = new Map(), pr = { primed: false }, W = (o) => new Map(Object.entries(o));
    eq(pp.finishedDue(W({ "/a": true }), new Set(), track, 0, pr), [], "first scan records");
    eq(pp.finishedDue(W({ "/a": true }), new Set(), track, 60e3, pr), []);
    eq(pp.finishedDue(W({ "/a": false }), new Set(), track, 100e3, pr), [], "one idle scan is not enough (flicker)");
    eq(pp.finishedDue(W({ "/a": false }), new Set(), track, 103e3, pr), [{ agentPath: "/a" }], "100 s of work then idle for 2 scans = finished");
    eq(pp.finishedDue(W({ "/a": true }), new Set(), track, 110e3, pr), []); eq(pp.finishedDue(W({ "/a": false }), new Set(), track, 130e3, pr), []); eq(pp.finishedDue(W({ "/a": false }), new Set(), track, 133e3, pr), [], "20 s of work is not worth a buzz");
    { const t2 = new Map(), p2 = { primed: true }; pp.finishedDue(W({ "/f": true }), new Set(), t2, 0, p2); pp.finishedDue(W({ "/f": false }), new Set(), t2, 100e3, p2);
      eq(pp.finishedDue(W({ "/f": true }), new Set(), t2, 103e3, p2), [], "flicker to idle then back to working: nothing"); eq(pp.finishedDue(W({ "/f": false }), new Set(), t2, 106e3, p2), [], "and the flicker counter restarted"); }
    eq(pp.finishedDue(W({ "/b": true }), new Set(), track, 200e3, pr), []); eq(pp.finishedDue(W({ "/b": false }), new Set(["/b"]), track, 400e3, pr), []); eq(pp.finishedDue(W({ "/b": false }), new Set(["/b"]), track, 403e3, pr), [], "blocked on a prompt is not finished");
    eq(pp.finishedDue(W({}), new Set(), track, 500e3, pr), []); eq(track.size, 0, "gone agents forgotten"); }
  console.log("phonePush.test.js: " + n + " checks passed");
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
