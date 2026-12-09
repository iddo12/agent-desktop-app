// IRIS per-agent delivery, review fixes (v1.192.1) - run with:  node --test tests/irisDeliver2.test.js
require("./helpers/tmpCleanup");
// Relay is a two-step hand-over (written != delivered), no flip to the Agent Desktop copy while the outside owner lives, follow-ups in a thread bound
// by routing, state-unknown results never repeated, restart persistence, housekeeping, wiring of main.js. Mock data in temp folders only: no network,
// no app, no registry of this PC, no real IRIS message.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { IrisService } = require("../src/iris/service");
const gw = require("../src/iris/gateway");
const route = require("../src/iris/deliveryRoute");
const mainIris = require("../src/iris/main-iris");
const agentChannel = require("../src/agentChannel");

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `irisdel2-${tag}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60 * 1000;
const NOW0 = Date.parse("2026-12-08T10:00:00Z");
const ON = { enabled: true, mode: "all", allow: [], deny: [], dailyCap: 60, person: "Merav", relation: "partner" };
const AGENTS = ["Security", "Research", "Video Editing", "SEO & Web", "Finance"];
const isSensitive = (n) => String(n).toLowerCase() === "finance";
const resolveAgent = (n) => { const a = AGENTS.find((x) => x.toLowerCase() === String(n).toLowerCase()) || null; return a && !isSensitive(a) ? a : null; };

// A service whose hand-over is the REAL createDirectDelivery with a fake relay (the relay "writes" requests and we decide what happened to them).
function relayFixture(over) {
  const clock = { t: NOW0 };
  const userData = tmp("ud"), agentPath = path.join(tmp("agents"), "Security");
  fs.mkdirSync(agentPath, { recursive: true });
  const st = { owners: [{ pid: 4242, owner: true, why: "busy" }], relayUp: true, sessionAlive: true, status: {}, sent: [], cancelled: [], notified: [], seq: 0 };
  const routeFor = async (p, o) => route.chooseRoute({
    agentPath: p, liveOwners: () => st.owners, relayAlive: () => st.relayUp, resolveAddressByPid: () => ({ socketPath: "\\\\.\\pipe\\x" }),
    stickyOwnerPid: o && o.stickyOwnerPid, ownerSessionAlive: () => st.sessionAlive, adRunning: () => true,
  });
  const deliver = mainIris.createDirectDelivery({
    userData, listAgents: () => [{ folderName: "Security", path: agentPath }], isSensitive, say: () => {}, now: () => clock.t, routeFor,
    relaySend: async (p, text, pid) => { const id = "req" + (++st.seq); st.sent.push({ id, pid, text }); st.status[id] = "queued"; return { ok: true, queued: true, id }; },
    relayStatus: (id) => st.status[id] || "unknown",
    relayCancel: (id) => { st.cancelled.push(id); },
  });
  const dir = tmp("svc");
  const svc = new IrisService(Object.assign({
    dir, name: "Test PC", resolveAgent, isSensitive, listAgents: () => AGENTS.filter((a) => !isSensitive(a)), ownerName: () => "Iddo", toolCommand: "node iris.js",
    now: () => clock.t, deliverDirect: deliver, notifyWaiting: (peer, q) => st.notified.push(q.envId),
  }, over));
  svc.peers.PEER1 = { id: "PEER1", name: "Merav PC", direct: Object.assign({}, ON) };
  svc.state.enabled = true;
  svc._sendDirectory = async () => {};
  const q = { envId: "envRelay1", peerId: "PEER1", agent: "Security", framed: "FRAMED", who: "Merav", tries: 0, nextAt: 0, expires: NOW0 + 12 * 3600 * 1000 };
  svc.state.directQueue.push(q);
  svc.chats.add({ id: q.envId, peerId: "PEER1", thread: "thread-aaaa0001", dir: "in", at: new Date(NOW0).toISOString(), text: "hi", localAgent: "Security", remoteAgent: "COO", status: "received" });
  const step = async (ms) => { clock.t += ms; await svc._pumpDirect(); };
  return { svc, clock, st, q, step, agentPath, userData, dir };
}
const audits = (fx, ev) => fx.svc.readLog(200).filter((e) => e.event === ev);

// ---------------------------------------------------------------- MAJOR 1: relay ok:true is not delivery
test("relay: request written (ok) but never delivered -> relay-pending, then re-sent ONCE with a new id, then waiting-owner; never marked done", async () => {
  const fx = relayFixture();
  await fx.svc._pumpDirect();
  assert.equal(fx.st.sent.length, 1);
  assert.equal(fx.q.relay.id, "req1"); assert.equal(fx.q.relay.count, 1);
  assert.equal(fx.q.done, undefined, "file written is not delivered");
  assert.equal(fx.svc.chats.get(fx.q.envId).status, "received");
  assert.equal(fx.svc.chats.get(fx.q.envId).waitingFor, "relay-pending");
  assert.equal(audits(fx, "handed-to-agent").length, 0);
  assert.equal(fx.q.nextAt - fx.clock.t, 1 * MIN, "re-checked after a minute, not after the long backoff");
  await fx.step(1 * MIN); // still queued, inside the ttl: just keep waiting, no second request
  assert.equal(fx.st.sent.length, 1); assert.equal(fx.q.relay.id, "req1");
  // the relay never touches the file: past ttl (600 s) + grace the request is withdrawn and ONE new one (new id) goes out
  await fx.step(11 * MIN);
  assert.deepEqual(fx.st.cancelled, ["req1"]);
  assert.equal(fx.st.sent.length, 2); assert.equal(fx.q.relay.id, "req2"); assert.equal(fx.q.relay.count, 2);
  assert.equal(fx.q.done, undefined);
  // the second one FAILS: withdrawn, no third request, the message waits for the owner (never lost, never done)
  fx.st.status.req2 = "failed";
  await fx.step(1 * MIN);
  assert.deepEqual(fx.st.cancelled, ["req1", "req2"]);
  assert.equal(fx.st.sent.length, 2, "at most 2 relay requests per message");
  assert.equal(fx.q.relay.id, null); assert.equal(fx.q.relay.count, 2);
  assert.equal(fx.svc.chats.get(fx.q.envId).waitingFor, "waiting-owner");
  assert.equal(fx.q.done, undefined); assert.equal(fx.q.failedKeep, undefined);
  assert.equal(audits(fx, "handed-to-agent").length, 0);
  assert.equal(fx.svc.waitingForOwner().length, 1);
  // the file the owner can read is still there
  assert.equal(fs.readdirSync(path.join(fx.agentPath, ".claude-session", "iris-inbox")).length, 1);
});

test("relay: the relay moves the request to done -> only then the message is handed over (how owner-relay)", async () => {
  const fx = relayFixture();
  await fx.svc._pumpDirect();
  fx.st.status.req1 = "done";
  await fx.step(1 * MIN);
  assert.equal(fx.q.done, true); assert.equal(fx.svc.chats.get(fx.q.envId).status, "with-agent");
  const ev = audits(fx, "handed-to-agent"); assert.equal(ev.length, 1); assert.equal(ev[0].how, "owner-relay");
  assert.equal(fx.st.sent.length, 1);
});

test("relay: relay heartbeat dies while a request is out -> the request is withdrawn and the message waits (no new send without a relay)", async () => {
  const fx = relayFixture();
  await fx.svc._pumpDirect();
  fx.st.relayUp = false;
  await fx.step(1 * MIN);
  assert.deepEqual(fx.st.cancelled, ["req1"]); assert.equal(fx.st.sent.length, 1);
  assert.equal(fx.svc.chats.get(fx.q.envId).waitingFor, "waiting-owner"); assert.equal(fx.q.done, undefined);
  // the relay comes back later: the one remaining request is allowed (count 1 -> 2)
  fx.st.relayUp = true;
  await fx.step(2 * MIN);
  assert.equal(fx.st.sent.length, 2); assert.equal(fx.q.relay.count, 2);
});

test("relay: the owner goes away while a request is out -> done is honoured, an unfinished one is withdrawn BEFORE the pty path is used", async () => {
  const fx = relayFixture();
  await fx.svc._pumpDirect();
  fx.st.owners = []; fx.st.sessionAlive = false; // outside session gone: the route is ad-pty now
  fx.st.status.req1 = "done";
  await fx.step(1 * MIN);
  assert.equal(fx.q.done, true, "relay had delivered: no second delivery through the pty");
  const fx2 = relayFixture();
  await fx2.svc._pumpDirect();
  fx2.st.owners = []; fx2.st.sessionAlive = false; fx2.st.status.req1 = "failed";
  await fx2.step(1 * MIN);
  assert.deepEqual(fx2.st.cancelled, ["req1"]);
  assert.equal(fx2.svc.chats.get(fx2.q.envId).waitingFor, "no-inbox", "ad-pty path reached (no Agent Desktop inbox in this mock), retried later");
});

// ---------------------------------------------------------------- MAJOR 2: no flip to the Agent Desktop copy while the owner lives
test("route: a message that waits for an outside owner stays on outside-owner while that session's process exists, even when idle > 30 min", () => {
  const dep = (over) => Object.assign({ agentPath: "p", liveOwners: () => [], relayAlive: () => false, adRunning: () => true }, over);
  assert.equal(route.chooseRoute(dep({})).route, "ad-pty", "no owner and nothing known: unchanged");
  const r = route.chooseRoute(dep({ stickyOwnerPid: 77, ownerSessionAlive: (p, pid) => pid === 77 }));
  assert.equal(r.route, "outside-owner"); assert.equal(r.owner.pid, 77); assert.equal(r.owner.why, "still-open");
  assert.equal(route.chooseRoute(dep({ stickyOwnerPid: 77, ownerSessionAlive: () => false })).route, "ad-pty", "owner session gone: now the pty may be used");
  assert.equal(route.chooseRoute(dep({ stickyOwnerPid: 77, ownerSessionAlive: () => { throw new Error("x"); } })).route, "ad-pty");
});

test("service: waiting-owner survives 30+ minutes of owner idleness (liveOwners empty) and only moves to the pty when the owner session is gone", async () => {
  const fx = relayFixture();
  fx.st.relayUp = false;
  const vdir = path.join(fx.userData, "voice-inbox"); fs.mkdirSync(vdir, { recursive: true });
  fs.writeFileSync(path.join(fx.userData, "active-agent.json"), JSON.stringify({ voiceInbox: true, inboxDir: vdir })); // a pty path that WOULD accept
  await fx.svc._pumpDirect();
  assert.equal(fx.q.ownerPid, 4242); assert.equal(fx.svc.chats.get(fx.q.envId).waitingFor, "waiting-owner");
  fx.st.owners = []; // the owner is idle for more than 30 minutes: liveForeignOwners no longer lists it, the process still exists
  for (let i = 0; i < 8; i++) await fx.step(35 * MIN);
  assert.deepEqual(fs.readdirSync(vdir), [], "never typed into an Agent Desktop copy while the owner process lives");
  assert.equal(fx.q.done, undefined); assert.equal(fx.svc.chats.get(fx.q.envId).waitingFor, "waiting-owner");
  // the owner session closes: the next attempt may use the Agent Desktop path
  fx.st.sessionAlive = false;
  fx.clock.t += 35 * MIN;
  const p = fx.svc._pumpDirect();
  let req = null;
  for (let i = 0; i < 60 && !req; i++) { await sleep(40); req = fs.readdirSync(vdir).find((n) => n.endsWith(".json")) || null; }
  assert.ok(req, "now the voice inbox gets it");
  fs.mkdirSync(path.join(vdir, "processed"), { recursive: true });
  fs.writeFileSync(path.join(vdir, "processed", req), JSON.stringify({ result: { ok: true, how: "sent" } }));
  await p;
  assert.equal(fx.q.done, true);
});

test("agentChannel.ownerSessionAlive: registry row inside the agent folder with a live pid; not a bg copy, not another folder, not a dead pid", () => {
  const dir = tmp("reg"), agent = path.join(tmp("ag"), "Security");
  fs.writeFileSync(path.join(dir, "1.json"), JSON.stringify({ pid: process.pid, cwd: agent, kind: "interactive" }));
  fs.writeFileSync(path.join(dir, "2.json"), JSON.stringify({ pid: process.pid + 1, cwd: agent, kind: "bg" }));
  fs.writeFileSync(path.join(dir, "3.json"), JSON.stringify({ pid: 999999, cwd: agent }));
  assert.equal(agentChannel.ownerSessionAlive(agent, process.pid, dir), true);
  assert.equal(agentChannel.ownerSessionAlive(agent, process.pid + 1, dir), false, "background copy is not an outside owner");
  assert.equal(agentChannel.ownerSessionAlive(agent, 999999, dir), false, "dead pid");
  assert.equal(agentChannel.ownerSessionAlive(path.join(agent, "..", "Other"), process.pid, dir), false, "other folder");
  assert.equal(agentChannel.ownerSessionAlive(agent, 1234, path.join(dir, "nope")), false);
});

test("wait is visible: one audit event + one toast per message, the Chats payload source lists it, the strings are localized", async () => {
  const fx = relayFixture();
  fx.st.relayUp = false;
  await fx.svc._pumpDirect();
  for (let i = 0; i < 4; i++) await fx.step(35 * MIN);
  assert.equal(audits(fx, "direct-waiting-owner").length, 1, "once, not on every retry");
  assert.deepEqual(fx.st.notified, [fx.q.envId]);
  const w = fx.svc.waitingForOwner();
  assert.equal(w.length, 1); assert.equal(w[0].agent, "Security"); assert.equal(w[0].reason, "waiting-owner"); assert.ok(w[0].since);
  const src = fs.readFileSync(path.join(__dirname, "..", "src", "iris", "main-iris.js"), "utf8");
  assert.match(src, /waitingForOwner: svc\.waitingForOwner\(\)/);
  assert.match(src, /"direct-waiting-owner"/);
  assert.match(src, /notifyWaiting:/); assert.match(src, /timeoutType: "never"/);
  const strings = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "iris-direct-strings.js"), "utf8");
  assert.equal((strings.match(/"waiting-owner":/g) || []).length, 2, "English and Hebrew");
});

// ---------------------------------------------------------------- MAJOR 3: follow-up in a thread bound by routing
function gwState(direct) { return { enabled: true, peers: { PEER1: { id: "PEER1", direct: Object.assign({}, ON, direct || {}) } }, seen: {}, counts: {} }; }
function svcFx(over) {
  const clock = { t: NOW0 }, handed = [];
  const svc = new IrisService(Object.assign({
    dir: tmp("svc3"), name: "Test PC", resolveAgent, isSensitive, listAgents: () => AGENTS.filter((a) => !isSensitive(a)), ownerName: () => "Iddo", toolCommand: "node iris.js",
    now: () => clock.t, deliverDirect: async (r) => { handed.push(r); return { ok: true, how: "sent" }; },
  }, over));
  svc.peers.PEER1 = { id: "PEER1", name: "Merav PC", direct: Object.assign({}, ON) };
  svc.state.enabled = true; svc._sendDirectory = async () => {};
  return { svc, clock, handed, peer: svc.peers.PEER1 };
}
let n = 0;
const env = (over) => Object.assign({ id: "in" + (++n) + "abcdefgh".slice(0, 8), type: "request", text: "hello", hop: 0, sent: new Date(NOW0).toISOString(), expires: new Date(NOW0 + 3600000).toISOString(), toAgent: "Security", fromAgent: "COO", thread: "thr-follow0001" }, over);
// what _onFrame does for a message that passed the seal: gateway check with the service's own context, then _acceptDirect
function receive(fx, e) {
  const svc = fx.svc, peer = fx.peer;
  const res = gw.checkInbound(svc._gwState(), peer.id, e, svc.now(), {
    resolveAgent: svc.opts.resolveAgent, isSensitive: svc.opts.isSensitive,
    threadAgent: (pid, th) => { const r = svc.state.threads[`${pid}:${th}`]; return r ? r.agent : null; },
    threadRoutedFrom: (pid, th) => { const r = svc.state.threads[`${pid}:${th}`]; return r ? r.routedFrom || null : null; },
  });
  if (res.ok) svc._acceptDirect(peer, e, res);
  return res;
}

test("follow-up after text routing: a later message in the thread addressed to the funnel is accepted and re-routed to the bound agent; a third agent stays refused", async () => {
  const fx = svcFx();
  const first = env({ text: "To Video Editing: please check the render" });
  assert.equal(receive(fx, first).ok, true);
  await sleep(5);
  const t = fx.svc.state.threads["PEER1:thr-follow0001"];
  assert.equal(t.agent, "Video Editing"); assert.equal(t.routedFrom, "Security", "the funnel is remembered");
  assert.equal(fx.handed[0].agent, "Video Editing");
  // the COO answers in the same thread, addressed to Security (the funnel) again
  const second = env({ text: "and the audio too" });
  const r2 = receive(fx, second);
  assert.equal(r2.ok, true, JSON.stringify(r2)); assert.equal(r2.agent, "Video Editing"); assert.equal(r2.reroutedFrom, "Security");
  await sleep(5);
  assert.equal(fx.handed[1].agent, "Video Editing");
  assert.equal(fx.svc.chats.get(second.id).localAgent, "Video Editing");
  const ev = fx.svc.readLog(10).find((e) => e.event === "direct-received" && e.id === second.id);
  assert.equal(ev.routed, "thread-bound"); assert.equal(ev.addressedTo, "Security"); assert.equal(ev.to, "Video Editing");
  assert.equal(fx.svc.state.threads["PEER1:thr-follow0001"].routedFrom, "Security", "binding survives");
  // a THIRD agent is still refused
  const third = env({ toAgent: "Research", text: "x" });
  const r3 = receive(fx, third);
  assert.deepEqual([r3.ok, r3.reason], [false, "thread-agent-mismatch"]);
  // text routing inside the bound thread cannot move it again
  const fourth = env({ text: "To Research: sneaky" });
  assert.equal(receive(fx, fourth).agent, "Video Editing");
  await sleep(5); assert.equal(fx.handed[fx.handed.length - 1].agent, "Video Editing");
});

test("follow-up: same checks as before - not when the peer may no longer reach the bound agent, not for a sensitive agent, not for a thread bound without routing", async () => {
  const fx = svcFx();
  assert.equal(receive(fx, env({ text: "To Video Editing: x" })).ok, true);
  fx.peer.direct = Object.assign({}, ON, { mode: "only", allow: ["Security"] }); // Video Editing no longer allowed
  assert.equal(receive(fx, env({ text: "more" })).reason, "thread-agent-mismatch");
  fx.peer.direct = Object.assign({}, ON, { deny: ["Video Editing"] });
  assert.equal(receive(fx, env({ text: "more" })).reason, "thread-agent-mismatch");
  fx.peer.direct = Object.assign({}, ON);
  // thread bound to Research directly (no routing): a message to Security there is still a mismatch
  assert.equal(receive(fx, env({ thread: "thr-direct00001", toAgent: "Research" })).ok, true);
  assert.equal(receive(fx, env({ thread: "thr-direct00001", toAgent: "Security" })).reason, "thread-agent-mismatch");
  // a binding to a sensitive agent never accepts a funnel follow-up
  fx.svc.state.threads["PEER1:thr-sens000001"] = { agent: "Finance", routedFrom: "Security", replyTarget: "COO", lastEnvId: "x", at: NOW0 };
  assert.equal(receive(fx, env({ thread: "thr-sens000001", toAgent: "Security" })).reason, "thread-agent-mismatch");
});

// ---------------------------------------------------------------- MAJOR 4: unsure results, upgraded entries, restart
test("state-unknown: never retried, never re-queued by itself, no matter how much time passes; the manual Retry still works", async () => {
  let calls = 0;
  const fx = svcFx({ deliverDirect: async () => { calls++; return { ok: false, reason: "timeout-state-unknown" }; } });
  const q = { envId: "envUnsure1", peerId: "PEER1", agent: "Security", framed: "F", who: "M", tries: 0, nextAt: 0, expires: NOW0 + 12 * 3600 * 1000 };
  fx.svc.state.directQueue.push(q);
  fx.svc.chats.add({ id: q.envId, peerId: "PEER1", thread: "thread-aaaa0002", dir: "in", at: new Date(NOW0).toISOString(), text: "hi", localAgent: "Security", remoteAgent: "COO", status: "received" });
  for (let i = 0; i < 10; i++) { await fx.svc._pumpDirect(); fx.clock.t += 40 * MIN; }
  assert.equal(calls, 1);
  assert.equal(q.failedKeep, true); assert.equal(fx.svc.chats.get(q.envId).status, "not-delivered");
  assert.match(q.lastReason, /^timeout-state-unknown/);
  fx.svc.opts.deliverDirect = async () => { calls++; return { ok: true, how: "sent" }; };
  assert.equal(fx.svc.retryMessage(q.envId).ok, true);
  await sleep(10); await fx.svc._pumpDirect();
  assert.equal(calls, 2); assert.equal(fx.svc.chats.get(q.envId).status, "with-agent");
});

test("upgraded queue entry: failedKeep without lastReason (written before 1.192.0) or with an unsure reason is NOT automatically re-delivered", async () => {
  let calls = [];
  const fx = svcFx({ deliverDirect: async (r) => { calls.push(r.envId); return { ok: true, how: "sent" }; } });
  const mk = (id, over) => { const q = Object.assign({ envId: id, peerId: "PEER1", agent: "Security", framed: "F", who: "M", tries: 6, nextAt: 0, failedKeep: true, expires: NOW0 + 3600 * 1000 }, over); fx.svc.state.directQueue.push(q); fx.svc.chats.add({ id, peerId: "PEER1", thread: "thr-" + id.padEnd(8, "x"), dir: "in", at: new Date(NOW0).toISOString(), text: "t", localAgent: "Security", status: "not-delivered", reason: "timeout-state-unknown" }); return q; };
  const old = mk("oldNoReason");
  const unsure = mk("oldUnsure", { lastReason: "timeout-state-unknown" });
  const interrupted = mk("oldInterrupted", { lastReason: "interrupted-state-unknown (x)" });
  const known = mk("knownReason", { lastReason: "could-not-start-session" });
  await fx.svc._pumpDirect(); await fx.svc._pumpDirect();
  assert.deepEqual(calls, ["knownReason"]);
  for (const q of [old, unsure, interrupted]) assert.equal(q.failedKeep, true, q.envId);
  assert.equal(fx.svc.chats.get("oldNoReason").status, "not-delivered");
});

test("a hand-over that was running when the app stopped (inflight) is Not delivered after the restart, never repeated automatically", async () => {
  let calls = 0;
  const fx = svcFx({ deliverDirect: async () => { calls++; return { ok: true, how: "sent" }; } });
  const q = { envId: "envInflight", peerId: "PEER1", agent: "Security", framed: "F", who: "M", tries: 1, nextAt: 0, inflight: NOW0 - 1000, expires: NOW0 + 3600 * 1000 };
  fx.svc.state.directQueue.push(q);
  fx.svc.chats.add({ id: q.envId, peerId: "PEER1", thread: "thread-aaaa0003", dir: "in", at: new Date(NOW0).toISOString(), text: "t", localAgent: "Security", status: "received" });
  await fx.svc._pumpDirect(); await fx.svc._pumpDirect();
  assert.equal(calls, 0);
  assert.equal(q.failedKeep, true); assert.match(q.lastReason, /^interrupted-state-unknown/);
  assert.equal(fx.svc.chats.get(q.envId).status, "not-delivered");
});

test("state is saved after EACH queue item, and inflight is written before the hand-over starts", async () => {
  let seenInflight = null;
  const fx = svcFx();
  fx.svc.opts.deliverDirect = async (r) => {
    const onDisk = JSON.parse(fs.readFileSync(path.join(fx.svc.dir, "state.json"), "utf8")).directQueue.find((x) => x.envId === r.envId);
    if (r.envId === "second") seenInflight = onDisk.inflight; else assert.ok(onDisk.inflight, "marked in flight on disk before the call");
    return { ok: true, how: "sent" };
  };
  for (const id of ["first", "second"]) {
    fx.svc.state.directQueue.push({ envId: id, peerId: "PEER1", agent: "Security", framed: "F", who: "M", tries: 0, nextAt: 0, expires: NOW0 + 3600 * 1000 });
    fx.svc.chats.add({ id, peerId: "PEER1", thread: "thr-" + id.padEnd(8, "x"), dir: "in", at: new Date(NOW0).toISOString(), text: "t", localAgent: "Security", status: "received" });
  }
  await fx.svc._pumpDirect();
  // "first" was already saved as handed over when "second" started
  assert.ok(seenInflight, "second item marked in flight");
  assert.equal(fx.svc.state.directQueue.length, 0);
});

test("restart: relay id, owner pid, waiting state and thread routing survive reloading the service from the same folder", async () => {
  const fx = relayFixture();
  await fx.svc._pumpDirect();
  assert.equal(fx.q.relay.id, "req1");
  fx.svc.state.threads["PEER1:thr-persist001"] = { agent: "Video Editing", routedFrom: "Security", replyTarget: "COO", lastEnvId: "x", at: NOW0 };
  fx.svc._save();
  const calls = [];
  const svc2 = new IrisService({ dir: fx.dir, name: "Test PC", resolveAgent, isSensitive, listAgents: () => [], now: () => fx.clock.t, deliverDirect: async (r) => { calls.push(r); return { ok: true, how: "owner-relay" }; } });
  const q2 = svc2.state.directQueue.find((x) => x.envId === "envRelay1");
  assert.ok(q2, "the queue entry is back");
  assert.deepEqual([q2.relay.id, q2.relay.count, q2.ownerPid], ["req1", 1, 4242]);
  assert.equal(svc2.state.threads["PEER1:thr-persist001"].routedFrom, "Security");
  assert.equal(svc2.waitingForOwner().length, 1);
  fx.clock.t += 2 * MIN;
  svc2.peers = svc2.peers || {};
  await svc2._pumpDirect();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].relay.id, "req1", "the pending relay id is handed back to the delivery step"); assert.equal(calls[0].ownerPid, 4242);
  assert.equal(q2.done, true, "queue entry done after the confirmed hand-over");
});

test("request ids are never reused: every voice-inbox attempt gets a fresh id even within one millisecond", async () => {
  const userData = tmp("ud"), agentPath = path.join(tmp("agents"), "Security"); fs.mkdirSync(agentPath, { recursive: true });
  const vdir = path.join(userData, "voice-inbox"); fs.mkdirSync(vdir, { recursive: true });
  fs.writeFileSync(path.join(userData, "active-agent.json"), JSON.stringify({ voiceInbox: true, inboxDir: vdir }));
  const deliver = mainIris.createDirectDelivery({ userData, listAgents: () => [{ folderName: "Security", path: agentPath }], isSensitive: () => false, say: () => {}, now: (() => { let t = NOW0; return () => t; })() });
  const REQ = { agent: "Security", framed: "F", envId: "same", who: "M", owner: "I" };
  const a = deliver(REQ); await sleep(60);
  const b = deliver(REQ); await sleep(60);
  const ids = fs.readdirSync(vdir).filter((x) => x.endsWith(".json")).map((x) => x.replace(/\.json$/, ""));
  assert.equal(ids.length, 2); assert.notEqual(ids[0], ids[1]);
  fs.mkdirSync(path.join(vdir, "processed"), { recursive: true });
  for (const id of ids) fs.writeFileSync(path.join(vdir, "processed", id + ".json"), JSON.stringify({ result: { ok: true, how: "sent" } }));
  assert.equal((await a).ok, true); assert.equal((await b).ok, true);
});

// ---------------------------------------------------------------- minor items
test("housekeeping: iris inbox files and agent iris-inbox files older than 7 days are removed; newer ones and other files stay", () => {
  const userData = tmp("hk"), agentPath = path.join(tmp("agents"), "Security");
  const inbox = path.join(userData, "iris", "inbox"), aInbox = path.join(agentPath, ".claude-session", "iris-inbox");
  fs.mkdirSync(inbox, { recursive: true }); fs.mkdirSync(aInbox, { recursive: true });
  const old = Date.now() - 8 * 24 * 3600 * 1000, fresh = Date.now() - 2 * 24 * 3600 * 1000;
  const put = (p, t) => { fs.writeFileSync(p, "x"); fs.utimesSync(p, new Date(t), new Date(t)); };
  put(path.join(inbox, "old.md"), old); put(path.join(inbox, "new.md"), fresh);
  put(path.join(aInbox, "iris-direct-old.md"), old); put(path.join(aInbox, "iris-direct-new.md"), fresh); put(path.join(aInbox, "notes-mine.md"), old);
  assert.equal(mainIris.cleanupIrisFiles({ userData, agents: [{ path: agentPath }] }), 2);
  assert.deepEqual(fs.readdirSync(inbox), ["new.md"]);
  assert.deepEqual(fs.readdirSync(aInbox).sort(), ["iris-direct-new.md", "notes-mine.md"]);
  assert.equal(mainIris.IRIS_FILE_KEEP_MS, 7 * 24 * 3600 * 1000); assert.equal(mainIris.OLD_SWEEP_EVERY_MS, 24 * 3600 * 1000);
  assert.equal(mainIris.cleanupIrisFiles({ userData: path.join(userData, "nope"), agents: [{ path: path.join(agentPath, "x") }] }), 0);
});

test("lead record stuck at needs-approval with no pending approval is closed; a still-pending one is left alone", async () => {
  const fx = svcFx();
  const mk = (id) => fx.svc.chats.add({ id, peerId: "PEER1", thread: null, dir: "out", at: new Date(NOW0).toISOString(), text: "t", localAgent: "Research", status: "needs-approval", lead: true });
  mk("stuck1"); mk("pending1");
  fx.svc.pendingSends.push({ peerId: "PEER1", env: { id: "pending1" }, queuedAt: new Date(NOW0).toISOString() });
  await fx.svc._pumpDirect();
  assert.equal(fx.svc.chats.get("stuck1").status, "failed"); assert.equal(fx.svc.chats.get("pending1").status, "needs-approval");
});

test("wiring in main.js: current agent list for outside owners, 60 s pump timer, directory refresh on attach, sticky route inputs", () => {
  const main = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
  assert.match(main, /outsideOwners: async \(agentPath\) => \{ const o = await foreignOwnerForCwd\(sessionCwdFor\(agentPath\)\)/);
  assert.ok(!/outsideOwners: \(agentPath\) => \{ const o = foreignOwnerNow\(/.test(main), "no more cached-list lookup for outside owners");
  assert.match(main, /irisSvc\.refreshDirectory\(\)/);
  assert.match(main, /adRunning: \(agentPath\) =>/);
  const svc = fs.readFileSync(path.join(__dirname, "..", "src", "iris", "service.js"), "utf8");
  assert.match(svc, /const RETRY_MS = 60 \* 1000;/);
  assert.match(svc, /setInterval\(\(\) => \{[\s\S]*?this\._pumpDirect\(\);[\s\S]*?\}, RETRY_MS\)/);
  assert.ok(!/UNSURE_MAX_TRIES/.test(svc));
  const mi = fs.readFileSync(path.join(__dirname, "..", "src", "iris", "main-iris.js"), "utf8");
  assert.match(mi, /stickyOwnerPid: o && o\.stickyOwnerPid/); assert.match(mi, /relayStatus: agentChannel\.relayOutcome/); assert.match(mi, /relayCancel: agentChannel\.cancel/);
  assert.match(mi, /setInterval\(sweepOld, OLD_SWEEP_EVERY_MS\)/);
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.ok(pkg.version.split(".").map(Number).reduce((a, n, i) => a + n * [1e6, 1e3, 1][i], 0) >= 1192001, "version is at least 1.192.1"); assert.match(pkg.scripts.test, /tests\/irisDeliver2\.test\.js/);
});
