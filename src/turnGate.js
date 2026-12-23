// Turn gate: a HARD cap on how many agents rotate at once. The load governor's own waits are all bounded (they release after 1-5 min),
// so under a full cap everything got through anyway. With the gate on, a start / nudge / hand-off / wake of a non-exempt agent stays
// held until a slot is free. Off by default; the names and numbers come from the app settings.
//
// Holds only what goes THROUGH Agent Desktop. Agent-to-agent messages and cron wakes inside Claude Code never pass here.
//
// Pure logic: clock, timers, the file store and the "who is working" list are injected (tests/turnGate.test.js).
// Fail-open: any error in here admits. Ceiling: nothing is held longer than maxHoldMs.

"use strict";

const DEFAULTS = { hard: false, alwaysAllow: [], maxRotating: 1, releaseGapMs: 5000, reserveMs: 60000, maxHoldMs: 30 * 60 * 1000, maxQueued: 20, retryMs: 15000 };

const norm = (s) => String(s == null ? "" : s).trim().toLowerCase().replace(/ agent$/, "").trim();

function sanitize(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const list = Array.isArray(r.alwaysAllow) ? r.alwaysAllow : String(r.alwaysAllow || "").split(/[,;\n]/);
  const n = Number(r.maxRotating);
  return {
    hard: r.hard === true || /^(true|1|on|yes)$/i.test(String(r.hard || "")),
    alwaysAllow: list.map(norm).filter(Boolean),
    maxRotating: r.maxRotating !== "" && r.maxRotating != null && Number.isInteger(n) && n >= 0 && n <= 50 ? n : DEFAULTS.maxRotating,
  };
}

// deps: getSettings() -> {hard, alwaysAllow, maxRotating}; workingNames() -> [agent folder names] | null;
//       load() -> [items]; save(items); now, setTimeout, clearTimeout, log
//       deliver(item) -> Promise<{ok} | {drop:true} | {retry:true, counted}>
function create(deps) {
  const d = deps || {};
  const now = d.now || Date.now;
  const setT = d.setTimeout || setTimeout;
  const clearT = d.clearTimeout || clearTimeout;
  let deliver = d.deliver || null;                       // set later when the wake handler exists
  const log = (line) => { try { if (d.log) d.log("turn gate: " + line); } catch (e) { /* logging never decides */ } };

  const reserved = new Map(); // name -> admitted at (counts as working until the transcript shows it)
  const asking = new Map();   // name -> { since, last }: re-polling callers (start / nudge / hand-off), FIFO by since
  let held = [];              // wake requests: { name, meta:{caller, reason, ownerRequested}, since, tries }, data only
                              // notBefore / blocked: a delivery that is not possible yet; it blocks nobody while it waits
  let lastReleaseAt = -Infinity, timer = null, delivering = false, stopped = false;

  // The file is NOT trusted (any process of the same user can write it, encrypted or not), so it holds no caller, text or
  // owner claim: a restored item only says "a wake for this agent was being held".
  const stored = (i) => ({ name: i.name, since: i.since, tries: i.tries });
  const revive = (i) => (i && typeof i.name === "string" && i.name && Number.isFinite(i.since)
    ? { name: i.name, meta: { restored: true }, since: i.since, tries: Number.isInteger(i.tries) && i.tries > 0 ? i.tries : 0 } : null);
  const persist = () => { try { if (d.save) d.save(held.map(stored)); } catch (e) { log("cannot save the queue (" + e.message + ")"); } };

  function S() {
    let raw = null;
    try { raw = d.getSettings ? d.getSettings() : null; } catch (e) { raw = null; }
    return sanitize(raw);
  }
  const exempt = (name) => S().alwaysAllow.includes(norm(name));

  // saved wakes are read once, when delivery becomes possible (the app is ready then); with the gate off they are discarded
  let loaded = false;
  function restore() {
    if (loaded) return;
    loaded = true;
    try {
    const x = d.load ? d.load() : [];
    if (Array.isArray(x) && x.length) {
      const seen = new Set();
      if (S().hard) held = x.map(revive).filter((i) => i && !seen.has(norm(i.name)) && seen.add(norm(i.name))).slice(0, DEFAULTS.maxQueued);
      if (held.length < x.length) { log("discarded " + (x.length - held.length) + " saved wake(s)"); persist(); }
    }
  } catch (e) { log("cannot read the saved queue (" + e.message + ")"); }
  }

  function rotating(s) {
    const t = now();
    for (const [k, at] of reserved) if (t - at > DEFAULTS.reserveMs) reserved.delete(k);
    const w = d.workingNames ? d.workingNames() : null;
    if (!Array.isArray(w)) return null;
    const set = new Set(w.map(norm));
    for (const k of reserved.keys()) set.add(k);
    for (const k of s.alwaysAllow) set.delete(k);
    return set;
  }

  // true = this agent may get a turn now. No side effects.
  function hasSlot(name, s) {
    const set = rotating(s);
    if (set === null) return true;                 // cannot count: fail-open
    if (set.has(norm(name))) return true;          // already rotating: no extra turn
    return set.size < s.maxRotating && now() - lastReleaseAt >= DEFAULTS.releaseGapMs;
  }
  function take(name) { reserved.set(norm(name), now()); lastReleaseAt = now(); }

  // start / nudge / hand-off: the caller asks again until it gets ok. o = { urgent } (the owner's own action).
  function admit(kind, name, o) {
    try {
      const s = S();
      if (!s.hard || (o && o.urgent) || s.alwaysAllow.includes(norm(name))) return { ok: true, reason: "" };
      const t = now(), key = norm(name);
      for (const [k, v] of asking) if (t - v.last > 180000) asking.delete(k); // stopped asking
      let a = asking.get(key);
      if (!a) { a = { since: t, last: t }; asking.set(key, a); log("holding " + kind + " " + name); }
      a.last = t;
      const late = t - a.since >= DEFAULTS.maxHoldMs;
      // nobody overtakes: an older held wake or an older asker goes first
      const older = held.some((h) => !h.blocked && h.since < a.since) || [...asking.values()].some((v) => v.since < a.since);
      if (!late && (older || !hasSlot(name, s))) return { ok: false, reason: "turn gate: " + s.maxRotating + " rotating agent(s) at a time" };
      asking.delete(key); take(name);
      log("released " + kind + " " + name + " after " + Math.round((t - a.since) / 1000) + " s" + (late ? " (maximum hold)" : ""));
      return { ok: true, reason: "" };
    } catch (e) { log("error, admitting (" + e.message + ")"); return { ok: true, reason: "" }; }
  }

  // wake request: { ok:true } = deliver now; { ok:false, queued:true } = kept here and delivered later; full = refused.
  function wake(name, meta) {
    try {
      const s = S();
      if (!s.hard || s.alwaysAllow.includes(norm(name))) return { ok: true };
      if (!held.some((h) => !h.blocked) && !asking.size && hasSlot(name, s)) { take(name); return { ok: true }; }
      const same = held.find((h) => h.name === name && h.meta.reason === meta.reason && h.meta.caller === meta.caller && h.meta.ownerRequested === meta.ownerRequested);
      if (same) return { ok: false, queued: true, duplicate: true };
      if (held.length >= DEFAULTS.maxQueued) { log("queue full, refused wake " + name); return { ok: false, full: true }; }
      held.push({ name, meta: { caller: meta.caller, reason: meta.reason, ownerRequested: meta.ownerRequested === true }, since: now(), tries: 0 });
      persist(); log("queued wake " + name + " (" + held.length + " waiting)");
      schedule();
      return { ok: false, queued: true };
    } catch (e) { log("error, admitting (" + e.message + ")"); return { ok: true }; }
  }

  function schedule() {
    if (timer || stopped || !held.length) return;
    timer = setT(() => { timer = null; drain(); }, 1000);
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  // one release per pass; the item leaves the saved queue only after it was delivered or refused for good
  function drain() {
    if (stopped || delivering || !held.length) return Promise.resolve();
    const head = held.find((h) => !h.notBefore || h.notBefore <= now());
    if (!deliver || !head) { schedule(); return Promise.resolve(); }
    let go = false;
    try {
      const s = S(), t = now();
      const askerFirst = [...asking.values()].some((v) => v.since < head.since && t - v.last <= 180000);
      // past the maximum hold the slot count no longer applies, the gap between two releases still does
      if (!s.hard || t - head.since >= DEFAULTS.maxHoldMs) go = t - lastReleaseAt >= DEFAULTS.releaseGapMs;
      else go = !askerFirst && hasSlot(head.name, s);
    } catch (e) { log("error, releasing (" + e.message + ")"); go = true; }
    if (!go) { schedule(); return Promise.resolve(); }
    delivering = true;
    const before = lastReleaseAt;
    take(head.name);
    return Promise.resolve()
      .then(() => deliver(head))
      .catch((e) => ({ ok: false, retry: true, counted: true, reason: e && e.message }))
      .then((r) => {
        delivering = false;
        const waited = Math.round((now() - head.since) / 1000) + " s";
        const counted = !(r && r.retry) || !!r.counted;
        if (!(r && r.ok)) { reserved.delete(norm(head.name)); if (!counted || (r && r.drop)) lastReleaseAt = before; }
        if (!(r && (r.ok || r.drop)) && counted) head.tries += 1;
        if ((r && (r.ok || r.drop)) || head.tries >= 3) {
          held = held.filter((h) => h !== head);
          log((r && r.ok ? "delivered wake " : r && r.drop ? "dropped wake " : "GAVE UP on wake ") + head.name + " after " + waited + (r && r.ok ? "" : " (" + (r && r.reason) + ")"));
        } else {
          head.blocked = true;
          head.notBefore = now() + DEFAULTS.retryMs;
        }
        persist(); schedule();
      });
  }

  function start() { stopped = false; schedule(); }
  function stop() { stopped = true; if (timer) clearT(timer); timer = null; } // the saved queue is delivered after the next start
  function waiting() { return held.map((h) => h.name).concat([...asking.keys()]); }

  function setDeliver(fn) { deliver = fn; restore(); schedule(); }

  return { admit, wake, exempt, waiting, start, stop, drain, setDeliver };
}

module.exports = { create, sanitize, DEFAULTS };
