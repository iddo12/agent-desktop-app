// IRIS per-agent delivery (v1.192.0) - run with:  node --test tests/irisDeliver.test.js
require("./helpers/tmpCleanup");
// Route choice (outside owner never gets an AD-copy delivery), retry backoff, stale re-queue, reply routing by sender, directory refresh.
// All mock data in temp folders; no network, no app, no registry of this PC.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { IrisService } = require("../src/iris/service");
const route = require("../src/iris/deliveryRoute");
const mainIris = require("../src/iris/main-iris");
const agentChannel = require("../src/agentChannel");

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `irisdel-${tag}-`));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MIN = 60 * 1000;

// ---------------------------------------------------------------- chooseRoute (pure)
test("route: an outside owner is live -> outside-owner, never ad-pty; no relay unless heartbeat AND the owner's address", () => {
  const owner = { pid: 111, owner: true, why: "busy", name: "main chat" };
  let r = route.chooseRoute({ agentPath: "C:\\a\\Security", liveOwners: () => [owner], relayAlive: () => false });
  assert.equal(r.route, "outside-owner"); assert.equal(r.relay, false); assert.equal(r.owner.pid, 111);
  r = route.chooseRoute({ agentPath: "C:\\a\\Security", liveOwners: () => [owner], relayAlive: () => true, resolveAddressByPid: () => null });
  assert.equal(r.route, "outside-owner"); assert.equal(r.relay, false, "relay alive but the owner has no socket address");
  r = route.chooseRoute({ agentPath: "C:\\a\\Security", liveOwners: () => [owner], relayAlive: () => true, resolveAddressByPid: (p, pid) => (pid === 111 ? { socketPath: "x" } : null) });
  assert.equal(r.route, "outside-owner"); assert.equal(r.relay, true);
  // the named owner wins over another outside session
  r = route.chooseRoute({ agentPath: "p", liveOwners: () => [{ pid: 5, owner: false }, { pid: 6, owner: true }], relayAlive: () => false });
  assert.equal(r.owner.pid, 6);
  // a throwing relay probe means "no relay", never "deliver into the copy"
  r = route.chooseRoute({ agentPath: "p", liveOwners: () => [owner], relayAlive: () => { throw new Error("x"); } });
  assert.equal(r.route, "outside-owner"); assert.equal(r.relay, false);
});

test("route: no outside owner -> ad-pty (or none when nothing runs it); a failing probe falls back to ad-pty and says so", () => {
  assert.equal(route.chooseRoute({ agentPath: "p", liveOwners: () => [] }).route, "ad-pty");
  assert.equal(route.chooseRoute({ agentPath: "p", liveOwners: () => [], adRunning: () => true }).route, "ad-pty");
  assert.equal(route.chooseRoute({ agentPath: "p", liveOwners: () => [], adRunning: () => false }).route, "none");
  assert.equal(route.chooseRoute({ agentPath: "p" }).route, "ad-pty");
  const r = route.chooseRoute({ agentPath: "p", liveOwners: () => { throw new Error("registry unreadable"); } });
  assert.equal(r.route, "ad-pty"); assert.match(r.probeError, /registry unreadable/);
});

test("backoff: 1, 2, 5, 10, then 30 minutes; retryable reasons", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 20].map(route.backoffMs), [1, 2, 5, 10, 30, 30, 30].map((m) => m * MIN));
  assert.equal(route.backoffMs(0), 1 * MIN);
  for (const r of ["no-inbox", "could-not-start-session", "waiting-owner", "relay-pending", "never-wake-agent-not-running (Finance)", "rate-limited"]) assert.equal(route.isRetryable(r), true, r);
  // v1.192.1: "state unknown" is never retried by itself (it may have been typed already)
  for (const r of ["not-available-sensitive-agent", "agent-not-in-list", "expired", "timeout-state-unknown", "interrupted-state-unknown", "", undefined]) assert.equal(route.isRetryable(r), false, String(r));
});

test("agentChannel.resolveAddressByPid: only the named live session, only inside the agent folder", () => {
  const dir = tmp("reg");
  const me = process.pid;
  const agent = path.join(tmp("ag"), "Security");
  fs.writeFileSync(path.join(dir, "1.json"), JSON.stringify({ pid: me, cwd: agent, messagingSocketPath: "\\\\.\\pipe\\mine" }));
  fs.writeFileSync(path.join(dir, "2.json"), JSON.stringify({ pid: me + 1, cwd: agent, messagingSocketPath: "\\\\.\\pipe\\other" }));
  fs.writeFileSync(path.join(dir, "3.json"), JSON.stringify({ pid: me, cwd: path.join(agent, "..", "Elsewhere"), messagingSocketPath: "\\\\.\\pipe\\wrongfolder" }));
  assert.equal(agentChannel.resolveAddressByPid(agent, me, dir).socketPath, "\\\\.\\pipe\\mine");
  assert.equal(agentChannel.resolveAddressByPid(agent, 987654, dir), null);
  assert.equal(agentChannel.resolveAddressByPid(path.join(agent, "..", "Nope"), me, dir), null);
});

// ---------------------------------------------------------------- createDirectDelivery with a route
function deliveryFixture(over) {
  const userData = tmp("ud"), agentsRoot = tmp("agents");
  const agentPath = path.join(agentsRoot, "Security");
  fs.mkdirSync(agentPath, { recursive: true });
  const roster = [{ folderName: "Security", path: agentPath }];
  const calls = { relay: [] };
  const deliver = mainIris.createDirectDelivery(Object.assign({
    userData, listAgents: () => roster, isSensitive: () => false, say: () => {},
    relaySend: async (p, text, pid) => { calls.relay.push({ p, text, pid }); return { ok: true, id: "rq" + calls.relay.length }; },
  }, over));
  return { userData, agentPath, deliver, calls, roster };
}
const REQ = { agent: "Security", framed: "FRAMED TEXT", envId: "Abc123_x", who: "Merav", owner: "Iddo" };

test("delivery: outside owner live, no relay -> waiting-owner, framed file copied into the agent's iris-inbox, NOTHING in the voice inbox", async () => {
  let f;
  f = deliveryFixture({ routeFor: () => ({ route: "outside-owner", owner: { pid: 7 }, relay: false }) });
  // an Agent Desktop voice inbox that WOULD accept the message: it must stay empty
  const vdir = path.join(f.userData, "voice-inbox"); fs.mkdirSync(vdir, { recursive: true });
  fs.writeFileSync(path.join(f.userData, "active-agent.json"), JSON.stringify({ voiceInbox: true, inboxDir: vdir }));
  const r = await f.deliver(REQ);
  assert.equal(r.ok, false); assert.equal(r.reason, "waiting-owner");
  assert.deepEqual(fs.readdirSync(vdir), [], "never typed into an Agent Desktop copy");
  const inbox = path.join(f.agentPath, ".claude-session", "iris-inbox");
  const files = fs.readdirSync(inbox);
  assert.equal(files.length, 1); assert.equal(fs.readFileSync(path.join(inbox, files[0]), "utf8"), "FRAMED TEXT");
  assert.equal(f.calls.relay.length, 0);
  // a retry does not make a second file
  assert.equal((await f.deliver(REQ)).reason, "waiting-owner");
  assert.equal(fs.readdirSync(inbox).length, 1);
});

test("delivery: outside owner live + relay alive -> sent to the OWNER's pid through the relay (how owner-relay); a failing relay -> waiting-owner", async () => {
  let f = deliveryFixture({ routeFor: () => ({ route: "outside-owner", owner: { pid: 4242 }, relay: true }) });
  const r = await f.deliver(REQ);
  // v1.192.1: the request file only means "written": relay-pending, not delivered (the two-step is tested in irisDeliver2.test.js)
  assert.equal(r.ok, false); assert.equal(r.reason, "relay-pending");
  assert.equal(f.calls.relay.length, 1); assert.equal(f.calls.relay[0].pid, 4242);
  assert.match(f.calls.relay[0].text, /iris-direct-Abc123_x\.md/);
  assert.match(f.calls.relay[0].text, /NOT from Iddo/);
  f = deliveryFixture({ routeFor: () => ({ route: "outside-owner", owner: { pid: 1 }, relay: true }), relaySend: async () => ({ ok: false, reason: "no relay" }) });
  assert.equal((await f.deliver(REQ)).reason, "waiting-owner");
});

test("delivery: no outside owner -> the voice-inbox path (ad-pty) as before; no inbox running -> no-inbox (retryable)", async () => {
  const f = deliveryFixture({ routeFor: () => ({ route: "ad-pty" }) });
  assert.equal((await f.deliver(REQ)).reason, "no-inbox");
  const vdir = path.join(f.userData, "voice-inbox"); fs.mkdirSync(vdir, { recursive: true });
  fs.writeFileSync(path.join(f.userData, "active-agent.json"), JSON.stringify({ voiceInbox: true, inboxDir: vdir }));
  const p = f.deliver(REQ);
  let req = null;
  for (let i = 0; i < 50 && !req; i++) { await sleep(40); req = fs.readdirSync(vdir).find((n) => n.endsWith(".json")) || null; }
  assert.ok(req, "a request reached the voice inbox");
  const body = JSON.parse(fs.readFileSync(path.join(vdir, req), "utf8"));
  assert.equal(body.agentPath, f.agentPath); assert.equal(body.source, "iris");
  fs.mkdirSync(path.join(vdir, "processed"), { recursive: true });
  fs.writeFileSync(path.join(vdir, "processed", req), JSON.stringify({ result: { ok: true, how: "sent" } }));
  const r = await p;
  assert.equal(r.ok, true); assert.equal(r.how, "sent"); assert.equal(r.route, "ad-pty");
  assert.ok(!fs.existsSync(path.join(f.agentPath, ".claude-session", "iris-inbox")), "ad-pty route writes nothing into the agent folder");
});

test("delivery: a throwing route probe falls back to the old path; sensitive and unknown agents are still refused first", async () => {
  const f = deliveryFixture({ routeFor: () => { throw new Error("boom"); }, isSensitive: (n) => n === "Finance" });
  assert.equal((await f.deliver(REQ)).reason, "no-inbox");
  assert.equal((await f.deliver(Object.assign({}, REQ, { agent: "Finance" }))).reason, "not-available-sensitive-agent");
  assert.equal((await f.deliver(Object.assign({}, REQ, { agent: "Nobody" }))).reason, "agent-not-in-list");
});

// ---------------------------------------------------------------- service: retry, re-queue, routing, directory
const ON = { enabled: true, mode: "all", allow: [], deny: [], dailyCap: 60, person: "Merav", relation: "partner" };
const AGENTS = ["Security", "Research", "Video Editing", "SEO & Web", "Finance"];
const isSensitive = (n) => String(n).toLowerCase() === "finance";
const resolveAgent = (n) => { const a = AGENTS.find((x) => x.toLowerCase() === String(n).toLowerCase()) || null; return a && !isSensitive(a) ? a : null; };
const NOW0 = Date.parse("2026-12-07T10:00:00Z");

function svcFixture(over) {
  const clock = { t: NOW0 };
  const handed = [];
  const svc = new IrisService(Object.assign({
    dir: tmp("svc"), name: "Test PC", resolveAgent, isSensitive, listAgents: () => AGENTS.filter((a) => !isSensitive(a)), ownerName: () => "Iddo", toolCommand: "node iris.js",
    now: () => clock.t, deliverDirect: async (r) => { handed.push(r); return { ok: true, how: "sent" }; },
  }, over));
  const peer = { id: "PEER1", name: "Merav PC", direct: Object.assign({}, ON) };
  svc.peers.PEER1 = peer;
  svc.state.enabled = true;
  svc._sendDirectory = async () => {}; // directory traffic is tested separately
  return { svc, clock, handed, peer };
}
const queueItem = (svc, clock, over) => {
  const q = Object.assign({ envId: "env" + Math.random().toString(36).slice(2, 10), peerId: "PEER1", agent: "Security", framed: "F", who: "Merav", tries: 0, nextAt: 0, expires: clock.t + 12 * 60 * MIN }, over);
  svc.state.directQueue.push(q);
  svc.chats.add({ id: q.envId, peerId: "PEER1", thread: "thread-aaaa0001", dir: "in", at: new Date(clock.t).toISOString(), text: "hi", localAgent: "Security", remoteAgent: "COO", status: "received" });
  return q;
};

test("retry: waiting-owner is retried by time (1, 2, 5, 10, 30 min), not by count, until the envelope expires", async () => {
  let reason = "waiting-owner", calls = 0;
  const { svc, clock } = svcFixture({ deliverDirect: async () => { calls++; return { ok: false, reason }; } });
  const q = queueItem(svc, clock);
  await svc._pumpDirect(); assert.equal(calls, 1);
  assert.equal(q.nextAt - clock.t, 1 * MIN);
  assert.match(svc.chats.get(q.envId).waitingFor, /waiting-owner/);
  clock.t += 30 * 1000; await svc._pumpDirect(); assert.equal(calls, 1, "not due yet");
  const waits = [];
  for (let i = 0; i < 8; i++) { clock.t = q.nextAt; await svc._pumpDirect(); waits.push(q.nextAt - clock.t); }
  assert.deepEqual(waits.slice(0, 5), [2, 5, 10, 30, 30].map((m) => m * MIN));
  assert.equal(calls, 9, "far more than the old 6 tries");
  assert.equal(svc.chats.get(q.envId).status, "received", "still waiting, not failed");
  // the owner session goes away: the next attempt gets through
  reason = null;
  svc.opts.deliverDirect = async () => { calls++; return { ok: true, how: "sent" }; };
  clock.t = q.nextAt; await svc._pumpDirect();
  assert.equal(svc.chats.get(q.envId).status, "with-agent");
  assert.ok(svc.readLog(50).some((e) => e.event === "handed-to-agent" && e.how === "sent"));
});

test("retry: at expiry the message becomes Not delivered (expired); a non-retryable reason fails at once; an unsure result is never retried (v1.192.1)", async () => {
  let reason = "could-not-start-session";
  const { svc, clock } = svcFixture({ deliverDirect: async () => ({ ok: false, reason }) });
  const q = queueItem(svc, clock, { expires: NOW0 + 20 * MIN });
  await svc._pumpDirect();
  for (let i = 0; i < 6 && !q.failedKeep; i++) { clock.t = Math.min(q.nextAt, q.expires); await svc._pumpDirect(); }
  assert.equal(q.failedKeep, true); assert.equal(svc.chats.get(q.envId).status, "not-delivered");
  assert.equal(svc.chats.get(q.envId).reason, "expired");
  const q2 = queueItem(svc, clock); reason = "not-available-sensitive-agent";
  await svc._pumpDirect(); assert.equal(q2.failedKeep, true);
  const q3 = queueItem(svc, clock); reason = "timeout-state-unknown"; let n = 0;
  svc.opts.deliverDirect = async (r) => { if (r.envId === q3.envId) n++; return { ok: false, reason }; };
  for (let i = 0; i < 6; i++) { clock.t = Math.max(clock.t, q3.nextAt); await svc._pumpDirect(); }
  assert.equal(n, 1, "v1.192.1: never a second automatic try after a state-unknown result"); assert.equal(q3.failedKeep, true);
});

test("stale failedKeep entries get ONE automatic re-queue when the envelope has not expired", async () => {
  let calls = [];
  const { svc, clock } = svcFixture({ deliverDirect: async (r) => { calls.push(r.envId); return { ok: true, how: "sent" }; } });
  const stale = queueItem(svc, clock, { failedKeep: true, tries: 6, lastReason: "could-not-start-session" });
  svc.chats.setStatus(stale.envId, "not-delivered", "could-not-start-session");
  const expired = queueItem(svc, clock, { failedKeep: true, tries: 6, lastReason: "no-inbox", expires: clock.t - 1000 });
  const already = queueItem(svc, clock, { failedKeep: true, tries: 6, lastReason: "no-inbox", autoRequeued: true });
  await svc._pumpDirect();
  assert.deepEqual(calls, [stale.envId]);
  assert.equal(svc.chats.get(stale.envId).status, "with-agent");
  assert.ok(svc.readLog(50).some((e) => e.event === "direct-requeued" && e.id === stale.envId));
  assert.equal(expired.failedKeep, true); assert.equal(already.failedKeep, true);
  // a second failure after the one automatic chance stays failed (no loop)
  svc.opts.deliverDirect = async () => ({ ok: false, reason: "not-available-sensitive-agent" });
  const again = queueItem(svc, clock, { failedKeep: true, autoRequeued: true, lastReason: "no-inbox" });
  await svc._pumpDirect(); await svc._pumpDirect();
  assert.equal(again.failedKeep, true);
});

function inbound(over) {
  return Object.assign({ id: "in" + Math.random().toString(36).slice(2, 12).padEnd(8, "x"), type: "request", text: "hello", hop: 0, sent: new Date(NOW0).toISOString(), expires: new Date(NOW0 + 3600000).toISOString(), toAgent: "Security", fromAgent: "COO", thread: "thr-" + Math.random().toString(36).slice(2, 10) }, over);
}
async function accept(fx, env) {
  fx.svc._acceptDirect(fx.peer, env, { kind: "agent", agent: "Security", hop: 0 });
  await sleep(5);
  return fx.handed[fx.handed.length - 1];
}

test("reply routing by text: To|For|Re|From <roster agent> on the first line re-addresses the message; audit says routed-by-text", async () => {
  const fx = svcFixture();
  for (const [line, want] of [["To Video Editing: please check the render", "Video Editing"], ["For research - the 3 sites", "Research"], ["Re: SEO & Web, new robots.txt", "SEO & Web"], ["From Video Editing: done", "Video Editing"], ["\n\n  to  Research", "Research"]]) {
    const env = inbound({ text: line + "\nmore text" });
    const r = await accept(fx, env);
    assert.equal(r.agent, want, line);
    assert.equal(fx.svc.chats.get(env.id).localAgent, want);
    assert.equal(fx.svc.state.threads[`PEER1:${env.thread}`].agent, want);
    const ev = fx.svc.readLog(5).find((e) => e.event === "direct-received" && e.id === env.id);
    assert.equal(ev.routed, "routed-by-text"); assert.equal(ev.addressedTo, "Security"); assert.equal(ev.to, want);
    assert.match(r.framed, new RegExp("--thread PEER1\\." + env.thread));
  }
});

test("reply routing by text: sensitive agents, non-roster names, partial names and a first-line mention elsewhere never re-route", async () => {
  const fx = svcFixture();
  for (const text of ["To Finance: the invoice", "To Nobody: x", "To Researcher: x", "Hello, for Research please", "Security status: all fine\nTo Research", "From Security: report", "To Research"]) {
    const env = inbound({ text });
    const r = await accept(fx, env);
    if (text === "To Research") { assert.equal(r.agent, "Research"); continue; }
    assert.equal(r.agent, "Security", text);
    assert.ok(!fx.svc.readLog(8).some((e) => e.id === env.id && e.routed), text);
  }
});

test("reply routing: never to an agent the peer is not allowed to reach, nor out of a thread bound to another agent", async () => {
  const fx = svcFixture();
  fx.peer.direct = Object.assign({}, ON, { mode: "only", allow: ["Security", "Research"] });
  assert.equal((await accept(fx, inbound({ text: "To Video Editing: x" }))).agent, "Security", "not on the allow list");
  assert.equal((await accept(fx, inbound({ text: "To Research: x" }))).agent, "Research");
  fx.peer.direct = Object.assign({}, ON, { deny: ["Research"] });
  assert.equal((await accept(fx, inbound({ text: "To Research: x" }))).agent, "Security", "denied");
  fx.peer.direct = Object.assign({}, ON);
  const th = "thr-bound0001";
  fx.svc.state.threads["PEER1:" + th] = { agent: "Security", replyTarget: "COO", lastEnvId: "old", at: NOW0 };
  assert.equal((await accept(fx, inbound({ thread: th, text: "To Research: x" }))).agent, "Security", "thread stays with its agent");
  // direct (non-lead) kinds are not touched: a message to the person is not re-routed
  const before = fx.handed.length;
  fx.svc._acceptDirect(fx.peer, inbound({ toAgent: "@person", text: "To Research: x" }), { kind: "person", hop: 0 });
  await sleep(5); assert.equal(fx.handed.length, before);
});

test("reply routing by replyTo: our outbound record of agent X wins; lead sends are recorded with localAgent X", async () => {
  const fx = svcFixture();
  // an agent's lead message (no toAgent): recorded for routing when fromAgent is a real, non-sensitive agent
  const s1 = fx.svc.send({ peerId: "PEER1", text: "question for you", fromAgent: "Video Editing", viaAgent: true });
  assert.equal(s1.ok, true); assert.equal(s1.pending, true);
  const rec = fx.svc.chats.get(s1.id);
  assert.equal(rec.localAgent, "Video Editing"); assert.equal(rec.dir, "out"); assert.equal(rec.status, "needs-approval");
  fx.svc.approveSend(s1.id);
  assert.equal(fx.svc.chats.get(s1.id).status, "queued");
  assert.equal(fx.svc.send({ peerId: "PEER1", text: "x", fromAgent: "Somebody Unknown", viaAgent: true }).ok, true);
  assert.equal(fx.svc.chats.messages.filter((m) => m.localAgent === "Somebody Unknown").length, 0, "unresolvable label: not recorded");
  const sFin = fx.svc.send({ peerId: "PEER1", text: "x", fromAgent: "Finance", viaAgent: true });
  assert.equal(fx.svc.chats.get(sFin.id), null, "sensitive agent: not recorded");
  // the COO answers by replyTo, addressed to the funnel
  const env = inbound({ replyTo: s1.id, text: "Yes, go ahead" });
  const r = await accept(fx, env);
  assert.equal(r.agent, "Video Editing");
  assert.equal(fx.svc.readLog(5).find((e) => e.event === "direct-received" && e.id === env.id).routed, "routed-by-reply");
  // replyTo of someone else's message / of a human's own message does not route
  fx.svc.chats.add({ id: "hum1", peerId: "PEER1", thread: "thr-hum00001", dir: "out", at: new Date(NOW0).toISOString(), text: "t", localAgent: null, byHuman: true, status: "sent" });
  assert.equal((await accept(fx, inbound({ replyTo: "hum1", text: "x" }))).agent, "Security");
  assert.equal((await accept(fx, inbound({ replyTo: "doesNotExist", text: "x" }))).agent, "Security");
  // a record from another peer does not route
  fx.svc.chats.add({ id: "other1", peerId: "PEER2", thread: null, dir: "out", at: new Date(NOW0).toISOString(), text: "t", localAgent: "Research", status: "sent" });
  assert.equal((await accept(fx, inbound({ replyTo: "other1", text: "x" }))).agent, "Security");
});

test("directory refresh: debounced into one send per burst; only direct-enabled peers; unreachableAgents lists what the peer may not message", async () => {
  const fx = svcFixture({ directoryDebounceMs: 25 });
  let sent = [];
  fx.svc._sendDirectory = async (p) => { sent.push(p.id); };
  fx.svc.peers.PEER2 = { id: "PEER2", name: "Off PC", direct: { enabled: false } };
  assert.equal(fx.svc.refreshDirectory(), true);
  assert.equal(fx.svc.refreshDirectory(), false); assert.equal(fx.svc.refreshDirectory(), false);
  assert.deepEqual(sent, []);
  await sleep(80);
  assert.deepEqual(sent, ["PEER1"]);
  assert.equal(fx.svc.refreshDirectory(), true, "a new burst after the first one fired");
  await sleep(80); assert.deepEqual(sent, ["PEER1", "PEER1"]);
  // the allow list is never changed by a refresh
  const before = JSON.stringify(fx.svc.peers.PEER1.direct);
  fx.svc.refreshDirectory(); await sleep(80);
  assert.equal(JSON.stringify(fx.svc.peers.PEER1.direct), before);
  // unreachable agents (display only)
  fx.peer.direct = Object.assign({}, ON, { mode: "only", allow: ["Research"] });
  assert.deepEqual(fx.svc.unreachableAgentsFor("PEER1").sort(), ["SEO & Web", "Security", "Video Editing"]);
  assert.deepEqual(fx.svc.unreachableAgentsFor("PEER2"), []);
  fx.peer.direct = Object.assign({}, ON);
  assert.deepEqual(fx.svc.unreachableAgentsFor("PEER1"), []);
  await fx.svc.stop();
});

test("directory dedupe (v1.194.2): an unchanged list is sent once per 6 h; a changed list, the 6-h refresh and a re-enable still send", async () => {
  let roster = AGENTS.filter((a) => !isSensitive(a));
  const fx = svcFixture({ listAgents: () => roster });
  fx.svc._sendDirectory = IrisService.prototype._sendDirectory; // the real one
  const sent = [];
  fx.svc.sendDirect = (o) => { sent.push(JSON.parse(o.text).agents); return { ok: true }; };
  await fx.svc._sendDirectory(fx.peer);
  await fx.svc._sendDirectory(fx.peer);
  fx.clock.t += 60 * MIN; await fx.svc._sendDirectory(fx.peer);
  assert.equal(sent.length, 1, "same list within 6 h: one send");
  roster = roster.concat(["Photo Desk"]);
  await fx.svc._sendDirectory(fx.peer);
  assert.equal(sent.length, 2, "changed list: sent");
  assert.ok(sent[1].includes("Photo Desk"));
  await fx.svc._sendDirectory(fx.peer);
  assert.equal(sent.length, 2, "changed list is then deduped too");
  fx.clock.t += 6 * 60 * MIN + 1; await fx.svc._sendDirectory(fx.peer);
  assert.equal(sent.length, 3, "after 6 h: resent even though unchanged");
  // the 6-h path in the pump still fires for an unchanged list
  fx.clock.t += 6 * 60 * MIN + 1; await fx.svc._pumpDirect();
  assert.equal(sent.length, 4, "pump 6-h refresh");
  await fx.svc._pumpDirect();
  assert.equal(sent.length, 4, "pump does not resend before 6 h");
  // re-enable (setDirect with enabled) forces a send of the same list
  assert.equal(fx.svc.setDirect("PEER1", { enabled: true }, { humanConfirmed: true }).ok, true);
  await sleep(10);
  assert.equal(sent.length, 5, "re-enable: sent");
  // a failed send is not remembered: the next call tries again
  fx.svc.sendDirect = (o) => { sent.push(JSON.parse(o.text).agents); return { ok: false, reason: "x" }; };
  roster = roster.slice(1);
  await fx.svc._sendDirectory(fx.peer); await fx.svc._sendDirectory(fx.peer);
  assert.equal(sent.length, 7, "failed sends are retried");
  await fx.svc.stop();
});

test("no new polling: the service has one retry timer (60 s), refreshDirectory leaves no timer behind after it fires", async () => {
  const fx = svcFixture({ directoryDebounceMs: 10 });
  fx.svc.refreshDirectory(); await sleep(40);
  assert.equal(fx.svc._dirTimer, null);
  assert.equal(fx.svc.retryTimer, null);
});
