// IRIS service - one per Agent Desktop install. Owns the keys, the peer list,
// the LAN listener, pairing, the outbox/retry queue and the audit log.
// Plain Node (no Electron imports) so tests can run two services side by side;
// main-iris.js wires it into the app.
//
// Wire format: one JSON line per TCP connection, one JSON line back, close.
//   pairing : {kind:"pair-hello"}  -> {kind:"pair-welcome"} | {kind:"pair-error"}
//   message : sealed frame {v,from,to,n,c}  -> sealed ack frame | nothing
// A connection that isn't a valid frame from a paired peer gets closed with
// no information back.
//
// Security review 2026-09-25 (all fixed here): inbox file names no longer use
// any peer-supplied text; a peer's address is only learned from a message that
// passed every check; hard per-connection deadlines + per-IP concurrency cap
// (slow-trickle DoS); pairing errors are uniform and bad proofs lock out only
// the sending IP; proofs cover name and port; peers live in a prototype-less
// map; replies carry the hop count forward so two COOs can't ping-pong.
const fs = require("fs");
const path = require("path");
const net = require("net");
const os = require("os");
const crypto = require("crypto");
const ic = require("./crypto");
const gw = require("./gateway");
const { ChatStore } = require("./chats");
const route = require("./deliveryRoute");

const DEFAULT_PORT = 47321;
// v1.126.0 direct agent messaging
const CHAT_LIFETIME_MS = 12 * 3600 * 1000;      // a chat message waits this long for the other PC before "Not delivered"
const DIRECTORY_EVERY_MS = 6 * 3600 * 1000;      // how often we re-tell a peer which agents they may message
// v1.192.0: a hand-over that cannot happen yet is retried by TIME (backoff 1, 2, 5, 10, then 30 min, see deliveryRoute.backoffMs) until the
// envelope expires, not after 6 tries. v1.192.1: a result the app could not read in time (timeout-state-unknown, interrupted-state-unknown) may
// already have arrived: it is NEVER retried or re-queued by the service (straight to "Not delivered" + the manual Retry, which is the person's
// choice). A hand-over that was running when the app stopped (q.inflight) counts as unsure after the restart. A queue entry without lastReason
// (written before 1.192.0 recorded it) is treated as unsure too: no automatic re-queue.
const DIRECTORY_DEBOUNCE_MS = 5 * 1000;          // refreshDirectory(): many agent sessions opening at once send the list once
const THREAD_KEEP_MS = 8 * 24 * 3600 * 1000;
const AUTO_REPLY_MAX_CHARS = 4000;               // longer agent replies are held for the owner's click
const INVITE_TTL_MS = 10 * 60 * 1000;
const INVITE_MAX_TRIES = 20;          // across all IPs, valid-looking hellos only
const INVITE_MAX_BAD_PER_IP = 3;
const MAX_LINE = 256 * 1024;
const DEADLINE_MS = 10000;            // hard, from connect - not an idle timeout
const RETRY_MS = 60 * 1000;
const CONN_PER_MIN_PER_IP = 60;
const CONN_CONCURRENT_PER_IP = 4;

const has = gw.has;

function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  fs.renameSync(tmp, file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) { return fallback; }
}
function nullProto(obj) {
  const out = Object.create(null);
  for (const [k, v] of Object.entries(obj || {})) if (k !== "__proto__") out[k] = v;
  return out;
}

// Send one line, read one line back, all within DEADLINE_MS.
function exchange(host, port, obj) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let buf = "";
    let done = false;
    const finish = (err, val) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => finish(new Error("timeout")), DEADLINE_MS);
    sock.on("error", (e) => finish(e));
    sock.on("connect", () => sock.write(JSON.stringify(obj) + "\n"));
    sock.on("data", (d) => {
      buf += d.toString("utf8");
      if (buf.length > MAX_LINE) return finish(new Error("reply-too-large"));
      const nl = buf.indexOf("\n");
      if (nl >= 0) {
        try { finish(null, JSON.parse(buf.slice(0, nl))); } catch (e) { finish(new Error("bad-reply")); }
      }
    });
    sock.on("end", () => finish(new Error("closed-without-reply")));
  });
}

// Peer names are chosen by the other side and later shown to our COO inside
// the fixed frame - keep them to plain, short, single-line text. Allowlist,
// not a denylist (security review 2026-10-02, finding 3): a denylist of a
// handful of punctuation characters let ESC, DEL and other control bytes
// through untouched.
const NAME_CHAR_RE = /[^A-Za-z0-9 .()_-]/g;
function cleanName(n) {
  return gw.stripInvisible(String(n || "Agent Desktop")).replace(NAME_CHAR_RE, " ").replace(/\s+/g, " ").trim().slice(0, 60) || "Agent Desktop";
}

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family === "IPv4" && !a.internal) out.push(a.address);
    }
  }
  // Home networks are almost always 10.x or 192.168.x. 172.16-31.x is mostly
  // Hyper-V / WSL / Docker virtual adapters on Windows, which the other PC
  // can't reach - only fall back to those when there is nothing else.
  const home = out.filter((ip) => /^(10\.|192\.168\.)/.test(ip));
  return home.length ? home : out;
}

// The listener binds 0.0.0.0 so any device on the LAN (a phone running an
// invite scanner, say) can reach it, but that means it would otherwise also
// accept a connection routed in from the internet. Security review
// 2026-10-02, finding 4: only accept traffic to/from a private/LAN address.
// `host` must already be a bare IPv4 literal or loopback name - IRIS invites
// only ever carry an IP (see lanAddresses()/join() below), never a hostname,
// so anything else is refused rather than guessed at.
function isPrivateHost(host) {
  const h = String(host || "").replace(/^::ffff:/i, "");
  if (h === "127.0.0.1" || h === "::1" || h === "localhost") return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const a = Number(m[1]), b = Number(m[2]);
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  if (a === 10) return true;                          // 10.0.0.0/8
  if (a === 172 && b >= 16 && b <= 31) return true;    // 172.16.0.0/12
  if (a === 192 && b === 168) return true;             // 192.168.0.0/16
  if (a === 127) return true;                          // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true;             // 169.254.0.0/16 link-local
  if (a === 100 && b >= 64 && b <= 127) return true;    // 100.64.0.0/10 (Tailscale CGNAT)
  return false;
}

// Agent messages per peer per rolling hour that may skip the human click once autoSend is on.
const AUTO_SEND_PER_HOUR = 20;
const AUTO_SEND_PER_HOUR_MAX = 100;   // v1.196.0: the owner can raise the hourly cap from the THYRA card (state.autoPerHour), never above this

class IrisService {
  // opts: { dir, name, port, bindHost, protect, unprotect, deliver(peer, env, framed, inboxFile), log(line), now(),
  //   v1.126.0 (direct agent messaging, all optional - without them direct messages are simply refused):
  //   resolveAgent(name) -> canonical agent folder name | null, listAgents() -> [folder names],
  //   deliverDirect({ peerId, agent, framed, envId }) -> Promise<{ ok, reason? }>, ownerName() -> string, toolCommand }
  constructor(opts) {
    this.dir = opts.dir;
    this.opts = opts;
    this.log = typeof opts.log === "function" ? opts.log : () => {};
    this.now = opts.now || (() => Date.now());
    this.protect = opts.protect || ((s) => ({ plain: s }));
    this.unprotect = opts.unprotect || ((o) => o.plain);
    this.server = null;
    this.invite = null;
    this.connLog = new Map();
    this.openConns = new Map();
    this.dropAudit = new Map();
    this.retryTimer = null;
    this.listeners = new Set();
    fs.mkdirSync(path.join(this.dir, "log"), { recursive: true });
    fs.mkdirSync(path.join(this.dir, "inbox"), { recursive: true });
    this._loadIdentity();
    this.peers = nullProto(readJson(this._p("peers.json"), {}));
    for (const [id, p] of Object.entries(this.peers)) if (!ic.validKeys(p) || p.id !== id) delete this.peers[id];
    // Direct access settings carry a seal made with a key only this install has. A peers.json edited by hand (or by a script)
    // fails the check and direct access is switched OFF for that peer: the setting can only be widened through setDirect().
    this._sealTampered = [];
    // v1.126.0 review fix 6: the seal covers everything that decides what a peer may make our agents do: direct access, autoSend,
    // paused and trust. A mismatch fails closed: direct off, autoSend off, peer paused (the owner resumes it with a click).
    // A peer with no seal yet (paired before this version) is sealed as it is - nothing could be checked against.
    for (const p of Object.values(this.peers)) {
      if (typeof p.seal !== "string") { p.seal = this._seal(p); continue; }
      if (!this._sealOk(p)) { this._sealTampered.push(p.id); p.direct = gw.normalizeDirect({}); p.autoSend = false; p.paused = true; p.seal = this._seal(p); }
    }
    this.state = Object.assign({ enabled: false, port: opts.port || DEFAULT_PORT, seen: {}, counts: {}, receivedHops: {}, threads: {}, directQueue: [] }, readJson(this._p("state.json"), {}));
    this.state.seen = nullProto(this.state.seen);
    this.state.counts = nullProto(this.state.counts);
    this.state.receivedHops = nullProto(this.state.receivedHops);
    this.state.threads = nullProto(this.state.threads);
    if (!Array.isArray(this.state.directQueue)) this.state.directQueue = [];
    this.chats = new ChatStore({ dir: this.dir, now: this.now });
    this._autoDirect = {};
    this._deliverTimers = new Set();
    for (const id of this._sealTampered) this._audit({ event: "direct-seal-mismatch", peer: id });
    if (opts.port) this.state.port = opts.port;
    this.outbox = readJson(this._p("outbox.json"), []);
    // Replies an agent composed on its own initiative, held for a human click
    // before they leave the machine (security review 2026-10-02, finding 1).
    this.pendingSends = readJson(this._p("pending-sends.json"), []);
  }

  _p(f) { return path.join(this.dir, f); }

  _loadIdentity() {
    const f = this._p("identity.json");
    const stored = readJson(f, null);
    if (stored && stored.secret) {
      const sec = JSON.parse(this.unprotect(stored.secret));
      this.me = Object.assign({}, stored.public, sec);
      return;
    }
    this.me = ic.generateIdentity(this.opts.name);
    const pub = ic.publicPart(this.me);
    pub.created = this.me.created;
    const secret = this.protect(JSON.stringify({ signSk: this.me.signSk, boxSk: this.me.boxSk }));
    atomicWrite(f, JSON.stringify({ public: pub, secret }, null, 2));
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  _changed(what) { for (const fn of this.listeners) { try { fn(what); } catch (e) {} } }

  _save() {
    for (const p of Object.values(this.peers)) p.seal = this._seal(p); // memory is the truth; the seal is what a file edit cannot match
    atomicWrite(this._p("peers.json"), JSON.stringify(this.peers, null, 2));
    atomicWrite(this._p("state.json"), JSON.stringify(this.state));
    atomicWrite(this._p("outbox.json"), JSON.stringify(this.outbox, null, 2));
    atomicWrite(this._p("pending-sends.json"), JSON.stringify(this.pendingSends, null, 2));
  }

  _audit(entry) {
    const e = Object.assign({ at: new Date(this.now()).toISOString() }, entry);
    const f = path.join(this.dir, "log", `${e.at.slice(0, 7)}.jsonl`);
    try { fs.appendFileSync(f, JSON.stringify(e) + "\n", "utf8"); } catch (err) { this.log(`iris audit write failed: ${err.message}`); }
    this._changed("log");
  }

  // Noisy events from strangers are audited at most once a minute per IP+reason.
  _auditLimited(key, entry) {
    const t = this.now();
    const last = this.dropAudit.get(key) || 0;
    if (t - last < 60000) return;
    this.dropAudit.set(key, t);
    this._audit(entry);
  }

  // Gateway state view: peers' pause/caps + enabled + seen/counts.
  _gwState() {
    const peers = Object.create(null);
    for (const [id, p] of Object.entries(this.peers)) peers[id] = { paused: !!p.paused, dailyCap: p.dailyCap, dailyCharCap: p.dailyCharCap, direct: p.direct };
    return { enabled: this.state.enabled, peers, seen: this.state.seen, counts: this.state.counts };
  }

  _peer(id) { return has(this.peers, id) ? this.peers[id] : null; }

  // Peer by id, or by exact display name (case-insensitive) when that is unambiguous.
  _findPeer(key) {
    key = String(key || "");
    const p = this._peer(key);
    if (p) return { peer: p };
    const byName = Object.values(this.peers).filter((x) => x.name.toLowerCase() === key.toLowerCase() || (x.direct && x.direct.person && x.direct.person.toLowerCase() === key.toLowerCase()));
    if (byName.length > 1) return { error: "ambiguous-peer-name - use the peer id" };
    return byName[0] ? { peer: byName[0] } : { error: "unknown-peer" };
  }

  // ---------- direct agent access: settings (v1.126.0) ----------
  _sealKey() { return crypto.createHash("sha256").update("iris-direct-seal|" + this.me.signSk).digest(); }
  _seal(p) {
    const body = JSON.stringify({ direct: gw.normalizeDirect(p.direct), autoSend: !!p.autoSend, paused: !!p.paused, trust: String(p.trust || "") });
    return crypto.createHmac("sha256", this._sealKey()).update(`${p.id}|${body}`).digest("base64");
  }
  _sealOk(p) {
    if (typeof p.seal !== "string") return false;
    const want = Buffer.from(this._seal(p)), got = Buffer.from(p.seal);
    return want.length === got.length && crypto.timingSafeEqual(want, got);
  }

  directOf(peerId) { const p = this._peer(peerId); return p ? gw.normalizeDirect(p.direct) : null; }

  // Change a peer's direct access. Anything that gives the peer MORE reach (switching on, un-denying or allowing an agent,
  // "only" -> "all", a higher cap) is refused unless the caller says a person confirmed it at this PC: main-iris passes
  // humanConfirmed:true only after its native dialog, and only for an IPC call from the app window. The agent pipe has no
  // command that reaches this method.
  setDirect(peerId, patch, o) {
    o = o || {};
    const p = this._peer(peerId);
    if (!p) return { ok: false, reason: "unknown-peer" };
    const before = gw.normalizeDirect(p.direct);
    const next = gw.normalizeDirect(Object.assign({}, before, patch || {}));
    const agents = typeof this.opts.listAgents === "function" ? this.opts.listAgents() : [];
    const widening = gw.isWidening(before, next, agents);
    // who the peer is called, and how they are described to the agents, is also part of the trust: changing it needs the same confirmation
    const relabel = before.enabled && (before.person !== next.person || before.relation !== next.relation);
    if ((widening || relabel) && o.humanConfirmed !== true) {
      this._audit({ event: "direct-change-refused", peer: peerId, reason: "needs-human-confirmation" });
      return { ok: false, reason: "needs-human-confirmation" };
    }
    // never-wake and personal-data agents cannot be put on an allow list: they are not reachable in any mode
    if (typeof this.opts.isSensitive === "function") next.allow = next.allow.filter((n) => !this.opts.isSensitive(n));
    p.direct = next;
    this._save();
    this._audit({ event: "direct-settings-changed", peer: peerId, by: widening || relabel ? "person-at-this-pc" : "narrowing", enabled: next.enabled, mode: next.mode, allow: next.allow, deny: next.deny, dailyCap: next.dailyCap });
    this._changed("status");
    if (next.enabled) { p.directorySentAt = 0; delete p.directorySentNames; this._sendDirectory(p).catch(() => {}); }
    return { ok: true, direct: next };
  }

  // Tell the peer which of our agents they may message (shown to them as a pick list; never as a chat).
  async _sendDirectory(p) {
    if (!p.direct || !p.direct.enabled || typeof this.opts.listAgents !== "function") return;
    const names = (this.opts.listAgents() || []).filter((n) => gw.directAllows(p.direct, n, this.opts.isSensitive)).slice(0, 300);
    // v1.194.2: the same list again within DIRECTORY_EVERY_MS is not re-sent. Every "@directory" message counts against the
    // peer's daily direct cap, so re-sending an unchanged list on each agent session start used up the cap (9 Dec: 111 in 24 h).
    // A changed list, the 6-h refresh and a (re)enable (which clears directorySentNames) still go out.
    if (Array.isArray(p.directorySentNames) && JSON.stringify(p.directorySentNames) === JSON.stringify(names)
        && this.now() - (p.directorySentAt || 0) < DIRECTORY_EVERY_MS) return;
    const r = this.sendDirect({ peerId: p.id, toAgent: "@directory", text: JSON.stringify({ agents: names }), byHuman: true, lifetimeMs: 3600 * 1000, internal: true });
    if (r.ok) { p.directorySentAt = this.now(); p.directorySentNames = names; this._save(); }
  }

  // v1.192.0: an agent session opened (or any roster change): tell every direct-enabled peer the new list of agents they may message.
  // Debounced (one send per DIRECTORY_DEBOUNCE_MS burst); it only re-sends what the peer is ALREADY allowed - it never changes the allow list.
  refreshDirectory() {
    if (this._dirTimer) return false;
    this._dirTimer = setTimeout(() => {
      this._dirTimer = null;
      for (const p of Object.values(this.peers)) {
        if (p.direct && p.direct.enabled) this._sendDirectory(p).catch(() => {});
      }
    }, this.opts.directoryDebounceMs != null ? this.opts.directoryDebounceMs : DIRECTORY_DEBOUNCE_MS);
    if (this._dirTimer.unref) this._dirTimer.unref();
    return true;
  }

  // Agents of this PC that this peer cannot message (not allowed by its direct settings). Display only: widening stays a human click.
  unreachableAgentsFor(peerId) {
    const p = this._peer(peerId);
    if (!p || !p.direct || !p.direct.enabled || typeof this.opts.listAgents !== "function") return [];
    return (this.opts.listAgents() || []).filter((n) => !gw.directAllows(p.direct, n, this.opts.isSensitive)).slice(0, 300);
  }

  // ---------- status / settings ----------
  status() {
    return {
      enabled: this.state.enabled,
      listening: !!this.server,
      port: this.state.port,
      me: { id: this.me.id, name: this.me.name },
      addresses: lanAddresses(),
      invite: this.invite && this.invite.expiresAt > this.now()
        ? { code: this.invite.code, expiresAt: this.invite.expiresAt, strings: this.invite.strings } : null,
      peers: Object.values(this.peers).map((p) => ({
        id: p.id, name: p.name, addr: p.addr, trust: p.trust, paused: !!p.paused, autoSend: !!p.autoSend,
        pairedAt: p.pairedAt, fingerprint: ic.fingerprint(this.me, p), lastSeen: p.lastSeen || null,
        direct: gw.normalizeDirect(p.direct), remoteAgents: Array.isArray(p.remoteAgents) ? p.remoteAgents.slice() : [],
        unreadChats: this.chats.unreadCount(p.id),
      })),      outbox: this.outbox.map((o) => ({ id: o.env.id, peer: o.peerId, status: o.status, tries: o.tries, lastError: o.lastError || null })),
      pendingSends: this.pendingSends.map((p) => ({
        id: p.env.id, peer: p.peerId, peerName: (this._peer(p.peerId) || {}).name || p.peerId,
        type: p.env.type, text: p.env.text, replyTo: p.env.replyTo || null, queuedAt: p.queuedAt, held: p.held === "cap" ? "cap" : "",
      })),
      autoPerHour: this.autoPerHour(),
    };
  }

  async setEnabled(on) {
    this.state.enabled = !!on;
    this._save();
    this._audit({ event: on ? "iris-on" : "iris-off" });
    if (on) await this.start(); else await this.stop();
    return this.status();
  }

  setMyName(name) {
    const n = String(name || "").trim() ? cleanName(name) : "";
    if (!n) return this.status();
    this.me.name = n;
    const f = this._p("identity.json");
    const stored = readJson(f, null);
    if (stored) { stored.public.name = n; atomicWrite(f, JSON.stringify(stored, null, 2)); }
    return this.status();
  }

  setPeer(peerId, patch) {
    const p = this._peer(peerId);
    if (!p) return { ok: false, reason: "unknown-peer" };
    patch = patch || {};
    if (has(patch, "paused")) p.paused = !!patch.paused;
    // autoSend: the HUMAN's standing decision that this machine's agents may message this peer without a click
    // each time (the owner 2026-10-04). Settable only here (the Links tab); the agent pipe has no command for it.
    if (has(patch, "autoSend")) p.autoSend = !!patch.autoSend;
    if (has(patch, "name") && String(patch.name).trim()) p.name = this._uniqueName(cleanName(patch.name), p.id);
    if (has(patch, "dailyCap") && Number.isInteger(patch.dailyCap) && patch.dailyCap >= 0 && patch.dailyCap <= 1000) p.dailyCap = patch.dailyCap;
    // trust is recorded now; Tier 1 (charters) only exists from Stage 2.
    if (has(patch, "trust") && ["household", "remote"].includes(patch.trust)) p.trust = patch.trust;
    this._save();
    this._audit({ event: "peer-updated", peer: peerId, patch: { paused: patch.paused, name: patch.name, dailyCap: patch.dailyCap, trust: patch.trust, autoSend: patch.autoSend } });
    return { ok: true };
  }

  unpair(peerId) {
    const p = this._peer(peerId);
    if (!p) return { ok: false, reason: "unknown-peer" };
    delete this.peers[peerId];
    this.outbox = this.outbox.filter((o) => o.peerId !== peerId);
    this.pendingSends = this.pendingSends.filter((o) => o.peerId !== peerId);
    this.state.directQueue = this.state.directQueue.filter((q) => q.peerId !== peerId);
    for (const k of Object.keys(this.state.threads)) if (k.startsWith(peerId + ":")) delete this.state.threads[k];
    // the conversation history stays readable (the page marks the person as unlinked); only the key and anything still moving are gone
    for (const m of this.chats.forPeer(peerId)) if (m.status === "queued" || m.status === "needs-approval") this.chats.setStatus(m.id, "failed", "unpaired");
    this._save();
    this._audit({ event: "unpaired", peer: peerId, name: p.name });
    return { ok: true };
  }

  // Two peers must never share a display name - replies are addressed by id,
  // but people pick peers by name in the UI.
  _uniqueName(name, selfId) {
    const taken = new Set(Object.values(this.peers).filter((p) => p.id !== selfId).map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const n = `${name.slice(0, 55)} (${i})`;
      if (!taken.has(n.toLowerCase())) return n;
    }
    return `${name.slice(0, 50)} ${crypto.randomBytes(3).toString("hex")}`;
  }

  // ---------- listener ----------
  async start() {
    if (this.server || !this.state.enabled) return;
    const host = this.opts.bindHost || "0.0.0.0";
    await new Promise((resolve, reject) => {
      const srv = net.createServer((sock) => this._onConnection(sock));
      srv.maxConnections = 64;
      srv.once("error", reject);
      srv.listen(this.state.port, host, () => { srv.removeListener("error", reject); this.server = srv; resolve(); });
    });
    this.log(`iris listening on ${host}:${this.state.port}`);
    this.retryTimer = setInterval(() => {
      this.flushOutbox().catch(() => {});
      this._pruneConnLog();
      this._pumpDirect();
    }, RETRY_MS);
    this.flushOutbox().catch(() => {});
    this._pumpDirect();
    this._changed("status");
  }

  async stop() {
    if (this.retryTimer) clearInterval(this.retryTimer);
    this.retryTimer = null;
    if (this._dirTimer) clearTimeout(this._dirTimer);
    this._dirTimer = null;
    this.invite = null;
    if (this.server) {
      const s = this.server;
      this.server = null;
      await new Promise((r) => s.close(() => r()));
    }
    this._changed("status");
  }

  _pruneConnLog() {
    const t = this.now();
    for (const [ip, arr] of this.connLog) {
      const keep = arr.filter((x) => t - x < 60000);
      if (keep.length) this.connLog.set(ip, keep); else this.connLog.delete(ip);
    }
    for (const [k, ts] of this.dropAudit) if (t - ts > 60000) this.dropAudit.delete(k);
  }

  _rateLimited(ip) {
    const t = this.now();
    const arr = (this.connLog.get(ip) || []).filter((x) => t - x < 60000);
    arr.push(t);
    this.connLog.set(ip, arr);
    return arr.length > CONN_PER_MIN_PER_IP || (this.openConns.get(ip) || 0) >= CONN_CONCURRENT_PER_IP;
  }

  _onConnection(sock) {
    const ip = (sock.remoteAddress || "").replace(/^::ffff:/, "");
    if (!isPrivateHost(ip)) {
      this._auditLimited(`${ip}|non-private-source`, { event: "frame-dropped", ip, reason: "non-private-source" });
      return sock.destroy();
    }
    if (this._rateLimited(ip)) return sock.destroy();
    this.openConns.set(ip, (this.openConns.get(ip) || 0) + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(deadline);
      const n = (this.openConns.get(ip) || 1) - 1;
      if (n > 0) this.openConns.set(ip, n); else this.openConns.delete(ip);
    };
    const deadline = setTimeout(() => sock.destroy(), DEADLINE_MS);
    sock.on("close", release);
    sock.on("error", () => {});
    let buf = "";
    let handled = false;
    sock.on("data", (d) => {
      if (handled) return;
      buf += d.toString("utf8");
      if (buf.length > MAX_LINE) return sock.destroy();
      const nl = buf.indexOf("\n");
      if (nl < 0) return;
      handled = true;
      let obj;
      try { obj = JSON.parse(buf.slice(0, nl)); } catch (e) { return sock.destroy(); }
      Promise.resolve(this._handle(obj, ip))
        .then((reply) => { if (reply) sock.end(JSON.stringify(reply) + "\n"); else sock.destroy(); })
        .catch((e) => { this.log(`iris handler error: ${e.message}`); sock.destroy(); });
    });
  }

  async _handle(obj, ip) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    if (obj.kind === "pair-hello") return this._onPairHello(obj, ip);
    if (obj.v === 1) return this._onFrame(obj, ip);
    return null;
  }

  // ---------- pairing ----------
  createInvite() {
    if (!this.state.enabled || !this.server) return { ok: false, reason: "iris-off" };
    const code = ic.newInviteCode();
    const addrs = this.opts.bindHost === "127.0.0.1" ? ["127.0.0.1"] : lanAddresses();
    const strings = addrs.map((a) => `IRIS1:${a}:${this.state.port}:${code}`);
    this.invite = { code, expiresAt: this.now() + INVITE_TTL_MS, tries: 0, badByIp: new Map(), strings };
    this._audit({ event: "invite-created", expiresAt: new Date(this.invite.expiresAt).toISOString() });
    this._changed("status");
    return { ok: true, code, strings, expiresAt: this.invite.expiresAt };
  }

  cancelInvite() { this.invite = null; this._changed("status"); return { ok: true }; }

  _onPairHello(msg, ip) {
    // One reply for every failure: a stranger learns nothing about whether an
    // invite is open or why they were refused.
    const FAIL = { kind: "pair-error", reason: "pair-failed" };
    const inv = this.invite;
    if (!inv || inv.expiresAt <= this.now()) return FAIL;
    const pub = msg.pub && typeof msg.pub === "object" ? msg.pub : {};
    const port = Number.isInteger(msg.port) && msg.port > 0 && msg.port < 65536 ? msg.port : null;
    // Malformed hellos don't cost the invite anything.
    if (typeof pub.id !== "string" || typeof pub.signPk !== "string" || typeof pub.boxPk !== "string" ||
        typeof pub.name !== "string" || !port || !ic.validKeys(pub) || ic.peerIdFor(pub) !== pub.id || typeof msg.proof !== "string") {
      return FAIL;
    }
    if ((inv.badByIp.get(ip) || 0) >= INVITE_MAX_BAD_PER_IP) return FAIL;
    inv.tries += 1;
    if (inv.tries > INVITE_MAX_TRIES) { this.invite = null; this._changed("status"); return FAIL; }
    const joiner = { id: pub.id, signPk: pub.signPk, boxPk: pub.boxPk, name: pub.name, port };
    if (!ic.proofMatches(ic.pairingProof(inv.code, "join", joiner, null), msg.proof)) {
      inv.badByIp.set(ip, (inv.badByIp.get(ip) || 0) + 1);
      this._audit({ event: "pair-rejected", ip, reason: "bad-proof" });
      return FAIL;
    }
    if (pub.id === this.me.id) return FAIL;
    const peer = {
      id: pub.id, name: this._uniqueName(cleanName(pub.name), pub.id), signPk: pub.signPk, boxPk: pub.boxPk,
      addr: { host: ip, port }, trust: "remote", paused: false, pairedAt: new Date(this.now()).toISOString(),
    };
    this.peers[peer.id] = peer;
    this.invite = null; // one use
    this._save();
    this._audit({ event: "paired", peer: peer.id, name: peer.name, role: "inviter", ip });
    this._changed("status");
    const mine = Object.assign(ic.publicPart(this.me), { port: this.state.port });
    return { kind: "pair-welcome", pub: ic.publicPart(this.me), port: this.state.port, proof: ic.pairingProof(inv.code, "welcome", mine, joiner) };
  }

  async join(inviteString) {
    if (!this.state.enabled || !this.server) return { ok: false, reason: "iris-off" };
    const m = /^IRIS1:([^:]+):(\d{1,5}):([0-9A-Za-z-]+)$/.exec(String(inviteString || "").trim());
    if (!m) return { ok: false, reason: "bad-invite-format" };
    const [, host, portStr, code] = m;
    if (!isPrivateHost(host)) return { ok: false, reason: "non-private-host" };
    const port = Number(portStr);
    const mine = Object.assign(ic.publicPart(this.me), { port: this.state.port });
    let reply;
    try {
      reply = await exchange(host, port, { kind: "pair-hello", pub: ic.publicPart(this.me), port: this.state.port, proof: ic.pairingProof(code, "join", mine, null) });
    } catch (e) {
      return { ok: false, reason: `unreachable: ${e.message}` };
    }
    if (!reply || reply.kind !== "pair-welcome") return { ok: false, reason: "refused (wrong or expired invite, or the invite was already used)" };
    const pub = reply.pub && typeof reply.pub === "object" ? reply.pub : {};
    const rport = Number.isInteger(reply.port) && reply.port > 0 && reply.port < 65536 ? reply.port : null;
    if (typeof pub.name !== "string" || !rport || !ic.validKeys(pub) || ic.peerIdFor(pub) !== pub.id) return { ok: false, reason: "bad-keys" };
    const inviter = { id: pub.id, signPk: pub.signPk, boxPk: pub.boxPk, name: pub.name, port: rport };
    if (!ic.proofMatches(ic.pairingProof(code, "welcome", inviter, mine), reply.proof)) {
      this._audit({ event: "pair-rejected", reason: "bad-welcome-proof", host });
      return { ok: false, reason: "bad-welcome-proof" };
    }
    const peer = {
      id: pub.id, name: this._uniqueName(cleanName(pub.name), pub.id), signPk: pub.signPk, boxPk: pub.boxPk,
      addr: { host, port: rport }, trust: "remote", paused: false,
      pairedAt: new Date(this.now()).toISOString(),
    };
    this.peers[peer.id] = peer;
    this._save();
    this._audit({ event: "paired", peer: peer.id, name: peer.name, role: "joiner", host });
    this._changed("status");
    return { ok: true, peer: { id: peer.id, name: peer.name }, fingerprint: ic.fingerprint(this.me, peer) };
  }

  // ---------- messages ----------
  send({ peerId, text, type = "info", replyTo = null, fromAgent = null, lifetimeMs, viaAgent = false }) {
    const key = String(peerId || "");
    let peer = this._peer(key);
    if (!peer) {
      const byName = Object.values(this.peers).filter((p) => p.name.toLowerCase() === key.toLowerCase());
      if (byName.length > 1) return { ok: false, reason: "ambiguous-peer-name - use the peer id" };
      peer = byName[0] || null;
    }
    if (!peer) return { ok: false, reason: "unknown-peer" };
    if (!["info", "request", "reply"].includes(type)) return { ok: false, reason: "bad-type" };
    // A reply continues the chain it answers: hop = the received message's hop + 1.
    let hop = 0;
    if (replyTo) {
      const rk = `${peer.id}:${replyTo}`;
      if (has(this.state.receivedHops, rk)) hop = this.state.receivedHops[rk].hop + 1;
      if (hop >= gw.LIMITS.maxHop) {
        this._audit({ event: "send-blocked", peer: peer.id, reason: "hop-limit" });
        return { ok: false, reason: "hop-limit (this conversation has gone back and forth enough - ask your user)" };
      }
    }
    const chk = gw.checkOutbound(this._gwState(), peer.id, text, this.now());
    if (!chk.ok) {
      this._audit({ event: "send-blocked", peer: peer.id, reason: chk.reason });
      this._save();
      return chk;
    }
    const now = this.now();
    const life = Math.min(Number(lifetimeMs) || gw.LIMITS.defaultLifetimeMs, gw.LIMITS.maxLifetimeMs);
    const env = {
      id: crypto.randomBytes(12).toString("base64url"),
      type, text, hop,
      sent: new Date(now).toISOString(),
      expires: new Date(now + life).toISOString(),
    };
    if (replyTo) env.replyTo = String(replyTo);
    if (fromAgent) env.fromAgent = String(fromAgent).slice(0, 80);
    const bad = gw.validateEnvelope(env);
    if (bad) return { ok: false, reason: bad };
    // A reply is a message an agent composed on its own initiative, addressed
    // to the LAN - it only leaves after a human clicks approve in the Links
    // tab (security review 2026-10-02, finding 1). A fresh info/request made
    // through the Links tab's own send box is the human acting directly, so
    // it still queues immediately. The gate is keyed on the sender (viaAgent,
    // hard-coded true only by the agent pipe handler), not on whether the
    // caller happened to set replyTo - an agent send with no replyTo must not
    // be able to skip the human click (security review 2026-10-02, follow-up
    // on finding 1).
    // autoSend is not unlimited: at most AUTO_SEND_PER_HOUR agent messages per peer per rolling hour skip the
    // click, so two auto-sending agents cannot ping-pong all day (security review 2026-10-04); the rest wait.
    let autoOk = false, capHit = false;
    if (peer.autoSend && (replyTo || viaAgent)) {
      const cutoff = now - 3600 * 1000;
      this._autoTimes = this._autoTimes || {};
      const recent = (this._autoTimes[peer.id] || []).filter((t) => t > cutoff);
      if (recent.length < this.autoPerHour()) { recent.push(now); autoOk = true; } else capHit = true;
      this._autoTimes[peer.id] = recent;
    }
    if ((replyTo || viaAgent) && !autoOk) {
      this.pendingSends.push(Object.assign({ peerId: peer.id, env, queuedAt: new Date(now).toISOString() }, capHit ? { held: "cap" } : {}));
      this._recordLead(peer, env, "needs-approval");
      this._save();
      this._audit({ event: "send-pending-approval", peer: peer.id, id: env.id, type, hop, text });
      this._changed("pending-sends");
      return { ok: true, pending: true, id: env.id, peer: peer.name, reason: "awaiting-approval" };
    }
    this.outbox.push({ peerId: peer.id, env, status: "pending", tries: 0 });
    this._recordLead(peer, env, "queued");
    this._save();
    this._audit({ event: "queued", dir: "out", peer: peer.id, id: env.id, type, hop, text });
    this.flushOutbox().catch(() => {});
    return { ok: true, id: env.id, peer: peer.name };
  }

  // v1.192.0: remember WHICH of our agents sent an (unaddressed) lead message, so the other side's answer can find its way back to that agent
  // (_routeInbound, rule "routed-by-reply"). Only when fromAgent is a real, non-sensitive agent of this PC; a label we cannot resolve is not recorded.
  // The record carries no thread (lead messages have none), so the Chats page lists it as a one-message conversation.
  _recordLead(peer, env, status) {
    try {
      if (!env.fromAgent || typeof this.opts.resolveAgent !== "function") return;
      const real = this.opts.resolveAgent(env.fromAgent);
      if (!real) return;
      this.chats.add({ id: env.id, peerId: peer.id, thread: null, dir: "out", at: env.sent, text: env.text, localAgent: real, remoteAgent: null, status, replyTo: env.replyTo || null, byHuman: false, expires: env.expires, hop: env.hop || 0, lead: true });
    } catch (e) { /* the chat page can be wrong, the transport must not */ }
  }

  // ---------- direct agent messaging (v1.126.0, design v3) ----------
  // Send a chat message to a peer's named agent (toAgent = their agent folder name) or to the person there ("@person").
  // byHuman: the person at this PC typed it on the Chats page - it leaves at once. An agent's message waits for a click
  // unless autoSend is on, or it is a reply to a direct message from a peer the owner allowed (directReply).
  sendDirect({ peerId, toAgent, text, fromAgent = null, thread = null, replyTo = null, byHuman = false, directReply = false, lifetimeMs, internal = false }) {
    const f = this._findPeer(peerId);
    if (!f.peer) return { ok: false, reason: f.error };
    const peer = f.peer;
    if (!gw.isTarget(toAgent)) return { ok: false, reason: "bad-toAgent" };
    if (thread != null && !/^[0-9A-Za-z_-]{8,64}$/.test(String(thread))) return { ok: false, reason: "bad-thread" };
    const now = this.now();
    let hop = 0;
    if (!byHuman && replyTo) {
      const rk = `${peer.id}:${replyTo}`;
      if (has(this.state.receivedHops, rk)) hop = this.state.receivedHops[rk].hop + 1;
      if (hop >= gw.LIMITS.maxHop) {
        this._audit({ event: "send-blocked", peer: peer.id, reason: "hop-limit" });
        return { ok: false, reason: "hop-limit (this conversation has gone back and forth enough - ask your user)" };
      }
    }
    const chk = gw.checkOutbound(this._gwState(), peer.id, text, now, { direct: true });
    if (!chk.ok) {
      this._audit({ event: "send-blocked", peer: peer.id, reason: chk.reason });
      this._save();
      return chk;
    }
    let label = byHuman ? "@person" : String(fromAgent || "").replace(/[^\p{L}\p{N} ._()&'-]/gu, " ").trim().slice(0, 80);
    if (!label) return { ok: false, reason: "no-sending-agent" };
    // an agent speaks as itself: the name must be a real, non-sensitive agent of this PC (a reply uses the thread's own addressed agent)
    if (!byHuman && !internal && !directReply && typeof this.opts.resolveAgent === "function") {
      const real = this.opts.resolveAgent(label);
      if (!real) return { ok: false, reason: "unknown-sending-agent" };
      label = real;
    }
    const life = Math.min(Number(lifetimeMs) || CHAT_LIFETIME_MS, gw.LIMITS.maxLifetimeMs);
    const env = {
      id: crypto.randomBytes(12).toString("base64url"),
      type: replyTo ? "reply" : "request", text, hop,
      sent: new Date(now).toISOString(), expires: new Date(now + life).toISOString(),
      toAgent, fromAgent: label,
    };
    if (!internal) env.thread = thread ? String(thread) : crypto.randomBytes(9).toString("base64url");
    if (replyTo) env.replyTo = String(replyTo);
    const bad = gw.validateEnvelope(env);
    if (bad) return { ok: false, reason: bad };

    let release = byHuman || internal;
    // only plain, short text leaves without a click (review 2026-10-15, HIGH 2): a long reply waits for the owner
    if (!release && directReply && text.length <= AUTO_REPLY_MAX_CHARS && gw.normalizeDirect(peer.direct).enabled) {
      const recent = (this._autoDirect[peer.id] || []).filter((t) => t > now - 3600 * 1000);
      if (recent.length < gw.LIMITS.directAutoPerHour) { recent.push(now); release = true; }
      this._autoDirect[peer.id] = recent;
    }
    let capHit = false;
    if (!release && peer.autoSend) {
      this._autoTimes = this._autoTimes || {};
      const recent = (this._autoTimes[peer.id] || []).filter((t) => t > now - 3600 * 1000);
      if (recent.length < this.autoPerHour()) { recent.push(now); release = true; } else capHit = true;
      this._autoTimes[peer.id] = recent;
    }
    const chatMsg = internal ? null : {
      id: env.id, peerId: peer.id, thread: env.thread, dir: "out", at: env.sent, text,
      localAgent: byHuman ? null : label, remoteAgent: toAgent === "@person" ? null : toAgent,
      status: release ? "queued" : "needs-approval", replyTo: env.replyTo || null, byHuman, expires: env.expires, hop,
    };
    if (chatMsg) this.chats.add(chatMsg);
    if (!release) {
      this.pendingSends.push(Object.assign({ peerId: peer.id, env, queuedAt: new Date(now).toISOString() }, capHit ? { held: "cap" } : {}));
      this._save();
      this._audit({ event: "send-pending-approval", peer: peer.id, id: env.id, type: env.type, hop, text, to: toAgent });
      this._changed("pending-sends");
      return { ok: true, pending: true, id: env.id, thread: env.thread, peer: peer.name, reason: "awaiting-approval" };
    }
    this.outbox.push({ peerId: peer.id, env, status: "pending", tries: 0 });
    this._save();
    if (!internal) this._audit({ event: "direct-queued", dir: "out", peer: peer.id, id: env.id, to: toAgent, from: label, thread: env.thread, hop, text });
    this._changed("chats");
    this.flushOutbox().catch(() => {});
    return { ok: true, id: env.id, thread: env.thread, peer: peer.name };
  }

  // An agent answers a thread it was addressed in. The thread record says which agent was addressed and who spoke.
  // The token (given in the frame) is "<peer id>.<thread id>": threads are keyed by the peer AND the thread, so a second peer reusing a
  // thread id cannot capture the answer. The answer is always sent AS the agent the thread was addressed to (review fixes 5 and 8):
  // whoever calls this cannot choose a different speaking agent.
  replyToThread({ token, thread, text }) {
    let key = null;
    const t = String(token || thread || "");
    const dot = t.indexOf(".");
    if (dot > 0) key = `${t.slice(0, dot)}:${t.slice(dot + 1)}`;
    else {
      const hits = Object.keys(this.state.threads).filter((k) => k.slice(k.indexOf(":") + 1) === t);
      if (hits.length > 1) return { ok: false, reason: "ambiguous-thread - use the full thread token from the message" };
      key = hits[0] || null;
    }
    if (!key || !has(this.state.threads, key)) return { ok: false, reason: "unknown-thread" };
    const rec = this.state.threads[key];
    if (!rec.agent) return { ok: false, reason: "this conversation was not addressed to an agent" };
    const peerId = key.slice(0, key.indexOf(":"));
    if (!this._peer(peerId)) return { ok: false, reason: "unknown-peer" };
    return this.sendDirect({ peerId, toAgent: rec.replyTarget, text, fromAgent: rec.agent, thread: key.slice(key.indexOf(":") + 1), replyTo: rec.lastEnvId, directReply: true });
  }

  // "Not delivered" -> Retry: the same words go out again as a new message in the same thread.
  retryMessage(id) {
    const m = this.chats.get(id);
    if (!m) return { ok: false, reason: "unknown-id" };
    if (m.dir === "out") {
      if (m.status !== "failed" || m.retried) return { ok: false, reason: "nothing-to-retry" };
      this.chats.update(m.id, { retried: true });
      return this.sendDirect({ peerId: m.peerId, toAgent: m.remoteAgent || "@person", text: m.text, fromAgent: m.localAgent, thread: m.thread, byHuman: !!m.byHuman });
    }
    if (m.status !== "not-delivered") return { ok: false, reason: "nothing-to-retry" };
    const q = this.state.directQueue.find((x) => x.envId === id);
    if (!q) return { ok: false, reason: "no-longer-available" };
    // the person's own choice (also for a "state unknown" one: the person can look at the agent first). New hand-over, new request id.
    q.tries = 0; q.nextAt = 0; q.failedKeep = false; q.autoRequeued = true; q.expires = this.now() + 3600 * 1000; q.relay = null; q.waitNotified = false; delete q.waitSince; delete q.inflight;
    this.chats.setStatus(id, "received");
    this._save();
    this._pumpDirect();
    return { ok: true };
  }

  // Where should an inbound agent message really go? Returns { agent, how } when it should be re-addressed, else null (stay with the addressed agent).
  // (a) "routed-by-reply": replyTo is a message one of our agents sent (lead record or direct chat, dir out, same peer) -> that agent.
  // (b) "routed-by-text": the first line is "To|For|Re|From <Agent>" with a roster-exact name -> that agent (a heuristic: always audited).
  // Never to a sensitive/never-wake agent, never to a name that is not on this PC's reachable roster, never to an agent the peer's direct
  // settings do not allow, never out of a thread already bound to another agent. This only chooses among agents the peer may already reach.
  _routeInbound(peer, env, res) {
    try {
      const sens = this.opts.isSensitive, resolve = this.opts.resolveAgent;
      if (typeof resolve !== "function") return null;
      const bound = has(this.state.threads, `${peer.id}:${env.thread}`) ? this.state.threads[`${peer.id}:${env.thread}`] : null;
      const ok = (name, how) => {
        const real = name ? resolve(name) : null;
        if (!real || String(real).toLowerCase() === String(res.agent).toLowerCase()) return null;
        if (typeof sens === "function" && sens(real)) return null;
        if (!gw.directAllows(peer.direct, real, sens)) return null;
        if (bound && bound.agent && String(bound.agent).toLowerCase() !== String(real).toLowerCase()) return null;
        return { agent: real, how };
      };
      if (env.replyTo) {
        const m = this.chats.get(env.replyTo);
        if (m && m.peerId === peer.id && m.dir === "out" && !m.byHuman && m.localAgent) {
          const r = ok(m.localAgent, "routed-by-reply");
          if (r) return r;
        }
      }
      const first = gw.stripInvisible(String(env.text || "")).split(/\r?\n/).find((l) => l.trim()) || "";
      const m = /^\s*(?:to|for|re|from)\s*[:\-]?\s+(.+)$/i.exec(first);
      if (m && typeof this.opts.listAgents === "function") {
        const rest = m[1].toLowerCase();
        const names = (this.opts.listAgents() || []).slice().sort((x, y) => y.length - x.length);
        for (const n of names) {
          const nl = n.toLowerCase();
          if (!rest.startsWith(nl)) continue;
          const nx = rest.charAt(nl.length);
          if (nx && /[\p{L}\p{N}_]/u.test(nx)) continue; // "Research" must not match "Researcher"
          return ok(n, "routed-by-text");
        }
      }
    } catch (e) { /* routing is a convenience: any doubt = stay with the addressed agent */ }
    return null;
  }

  // A direct message passed every gateway check: file it in the conversation and hand it to the agent (or the person).
  _acceptDirect(peer, env, res) {
    const at = new Date(this.now()).toISOString();
    if (res.kind === "directory") {
      let names = [];
      try { const j = JSON.parse(env.text); names = Array.isArray(j.agents) ? j.agents.filter(gw.isAgentName).slice(0, 300) : []; } catch (e) { /* a list nobody can use */ }
      peer.remoteAgents = names;
      this._audit({ event: "directory-received", peer: peer.id, count: names.length });
      this._changed("status");
      return;
    }
    const fromAgent = env.fromAgent && env.fromAgent !== "@person" ? env.fromAgent : null;
    // v1.192.0: a message that reached the funnel agent (Security) but is meant for another agent goes to that agent
    const routed = res.kind === "agent" ? this._routeInbound(peer, env, res) : null;
    const origAgent = res.agent;
    if (routed) res = Object.assign({}, res, { agent: routed.agent });
    const msg = {
      id: env.id, peerId: peer.id, thread: env.thread, dir: "in", at, text: gw.stripInvisible(env.text),
      localAgent: res.kind === "agent" ? res.agent : null, remoteAgent: fromAgent,
      status: res.kind === "agent" ? "received" : "for-you", replyTo: env.replyTo || null, hop: res.hop,
    };
    this.chats.add(msg);
    // a thread stays bound to the agent it started with (the gateway refuses a message that names a third agent)
    const tkey = `${peer.id}:${env.thread}`;
    const ex = has(this.state.threads, tkey) ? this.state.threads[tkey] : null;
    // routedFrom = the funnel agent the thread was re-addressed from (set when routing created the binding): a later message to the funnel in
    // this thread is accepted by the gateway and goes on to the bound agent (v1.192.1)
    const routedFrom = (ex && ex.routedFrom) || (!ex && routed ? origAgent : null);
    this.state.threads[tkey] = Object.assign({ agent: (ex && ex.agent) || res.agent || null, replyTarget: fromAgent || "@person", lastEnvId: env.id, at: this.now() }, routedFrom ? { routedFrom } : {});
    const how = routed ? routed.how : res.reroutedFrom ? "thread-bound" : null;
    this._audit(Object.assign({ event: res.kind === "agent" ? "direct-received" : "chat-received", dir: "in", peer: peer.id, id: env.id, to: res.kind === "agent" ? res.agent : env.toAgent, from: env.fromAgent || null, thread: env.thread, hop: env.hop, text: env.text }, how ? { routed: how, addressedTo: routed ? origAgent : res.reroutedFrom } : {}));
    this._changed("chats");
    if (res.kind === "person") { try { if (typeof this.opts.notifyChat === "function") this.opts.notifyChat(peer, msg); } catch (e) { /* cosmetic */ } return; }
    // to an agent: queue the hand-over (retried while the agent is not running); the ack to the sender does not wait for it
    const framed = gw.frameForAgent(peer, env, { ownerName: typeof this.opts.ownerName === "function" ? this.opts.ownerName() : "", toolCommand: this.opts.toolCommand, agent: res.agent, threadToken: `${peer.id}.${env.thread}` });
    const who = (peer.direct && peer.direct.person) || peer.name;
    this.state.directQueue.push({ envId: env.id, peerId: peer.id, agent: res.agent, framed, who, tries: 0, nextAt: 0, expires: Date.parse(env.expires) });
    setImmediate(() => this._pumpDirect());
  }

  // Hand queued direct messages to their agents, one at a time. One that cannot be handed over yet (agent not running, window busy)
  // is retried with backoff (1, 2, 5, 10, 30 min) until its expiry, then it shows "Not delivered" + Retry.
  async _pumpDirect() {
    if (this._pumping) return;
    this._pumping = true;
    try {
      const now = this.now();
      for (const p of Object.values(this.peers)) {
        if (p.direct && p.direct.enabled && now - (p.directorySentAt || 0) > DIRECTORY_EVERY_MS) await this._sendDirectory(p);
      }
      for (const k of Object.keys(this.state.threads)) if (now - this.state.threads[k].at > THREAD_KEEP_MS) delete this.state.threads[k];
      if (typeof this.opts.deliverDirect !== "function") return;
      this._recoverInflight();
      this._reconcileLeads();
      // v1.192.0: one automatic second chance for a message that was given up on (earlier versions stopped after 6 tries) while its envelope is
      // still valid. v1.192.1: only when we KNOW why it failed (lastReason set) and that reason is not "it may have arrived"; an entry without
      // lastReason (written by an older version) is treated as unsure.
      for (const q of this.state.directQueue) {
        if (q.failedKeep && !q.done && !q.autoRequeued && q.expires > this.now() && q.lastReason && !route.isUnsure(q.lastReason)) {
          q.autoRequeued = true; q.failedKeep = false; q.tries = 0; q.nextAt = 0;
          this.chats.setStatus(q.envId, "received");
          this._audit({ event: "direct-requeued", id: q.envId, peer: q.peerId, agent: q.agent, reason: "auto-second-chance" });
        }
      }
      for (const q of this.state.directQueue.slice()) {
        if (q.done || q.failedKeep || q.nextAt > this.now()) continue;
        if (q.expires <= this.now()) { this._deliveryFailed(q, "expired"); this._save(); continue; }
        q.tries += 1;
        // written BEFORE the hand-over: if the app stops in the middle, the next start knows it may have been typed (_recoverInflight)
        q.inflight = this.now();
        this._save();
        let r;
        try { r = await this.opts.deliverDirect({ peerId: q.peerId, agent: q.agent, framed: q.framed, envId: q.envId, who: q.who || "", owner: typeof this.opts.ownerName === "function" ? this.opts.ownerName() : "", relay: q.relay || null, ownerPid: q.ownerPid || null }); }
        catch (e) { r = { ok: false, reason: "deliver-error: " + e.message }; }
        delete q.inflight;
        if (r && r.relay !== undefined) q.relay = r.relay || null;      // relay request id + sent time + count: survives a restart
        if (r && r.ownerPid) q.ownerPid = r.ownerPid;                    // the outside session this message waits for (route stays on it while it lives)
        if (r && r.ok) {
          q.done = true; delete q.waitReason;
          this.chats.setStatus(q.envId, "with-agent");
          this._audit({ event: "handed-to-agent", id: q.envId, peer: q.peerId, agent: q.agent, how: r.how || r.route || undefined });
        } else {
          const reason = String((r && r.reason) || "failed");
          if (route.isRetryable(reason) && !route.isUnsure(reason) && this.now() < q.expires) {
            const wait = Number(r && r.retryInMs) > 0 ? Number(r.retryInMs) : route.backoffMs(q.tries);
            q.nextAt = Math.min(this.now() + wait, q.expires);
            if (!q.waitSince) q.waitSince = this.now();
            q.waitReason = reason.slice(0, 60);
            this.chats.update(q.envId, { waitingFor: reason.slice(0, 60) });
            this._audit({ event: "direct-waiting", id: q.envId, peer: q.peerId, agent: q.agent, reason });
            if (/^waiting-owner/.test(reason) && !q.waitNotified) this._notifyWaitingOwner(q);
          } else this._deliveryFailed(q, reason); // includes every "state unknown" result: never repeated by itself
        }
        this._changed("chats");
        this._save(); // after EACH item, not only at the end (a restart in the middle must not repeat the earlier ones)
      }
      this.state.directQueue = this.state.directQueue.filter((q) => !q.done && now - q.expires < THREAD_KEEP_MS);
      this._save();
    } finally { this._pumping = false; }
  }

  // v1.192.1: a hand-over that was running when the app stopped may have been typed already: Not delivered + manual Retry, never automatic.
  _recoverInflight() {
    if (this._recovered) return;
    this._recovered = true;
    for (const q of this.state.directQueue) {
      if (q.inflight && !q.done && !q.failedKeep) { delete q.inflight; this._deliveryFailed(q, "interrupted-state-unknown (the app stopped during the hand-over)"); }
    }
  }

  // v1.192.1: an agent lead record stuck at "needs-approval" although no approval is pending any more (the pending item was dropped without a status
  // update) is closed as failed, so the Chats page does not show "Waiting for your OK" forever. A record that IS still pending is left alone.
  _reconcileLeads() {
    try {
      for (const m of this.chats.messages) {
        if (m.lead && m.dir === "out" && m.status === "needs-approval" && !this.pendingSends.some((p) => p.env && p.env.id === m.id)) this.chats.setStatus(m.id, "failed", "no-longer-pending");
      }
    } catch (e) { /* the chat page can be wrong, the transport must not */ }
  }

  // Once per message: say loudly that it waits for the agent's own session (audit + toast). Never typed into an Agent Desktop copy.
  _notifyWaitingOwner(q) {
    q.waitNotified = true;
    this._audit({ event: "direct-waiting-owner", id: q.envId, peer: q.peerId, agent: q.agent, reason: "waiting for the agent's own session" });
    try { if (typeof this.opts.notifyWaiting === "function") this.opts.notifyWaiting(this.peers[q.peerId] || { id: q.peerId, name: q.who || "" }, q); } catch (e) { /* cosmetic */ }
  }

  // Messages waiting for an agent's own outside session (shown by the Chats payload).
  waitingForOwner() {
    return this.state.directQueue.filter((q) => !q.done && !q.failedKeep && /^(waiting-owner|relay-pending)/.test(String(q.waitReason || "")))
      .map((q) => ({ id: q.envId, peerId: q.peerId, agent: q.agent, reason: q.waitReason, since: q.waitSince || null, expires: q.expires }));
  }

  // The agent never got it. Kept (failedKeep) so Retry can hand it over again.
  _deliveryFailed(q, reason) {
    q.failedKeep = true;
    q.lastReason = String(reason).slice(0, 60);
    this.chats.setStatus(q.envId, "not-delivered", reason);
    this._audit({ event: "direct-not-delivered", id: q.envId, peer: q.peerId, agent: q.agent, reason });
  }

  // v1.196.0 hourly auto-send cap: AUTO_SEND_PER_HOUR unless the owner raised it (THYRA card / Links tab). Only a person's click calls setAutoPerHour.
  // The raised cap carries an HMAC made with this install's key (like a peer's seal): editing state.json by hand fails the check and the default 20 applies.
  _capSeal(n) { return crypto.createHmac("sha256", this._sealKey()).update(`autoPerHour|${n}`).digest("base64"); }
  autoPerHour() {
    const n = this.state.autoPerHour, sl = this.state.autoPerHourSeal;
    if (!(Number.isInteger(n) && n >= 1 && n <= AUTO_SEND_PER_HOUR_MAX) || typeof sl !== "string") return AUTO_SEND_PER_HOUR;
    const want = Buffer.from(this._capSeal(n)), got = Buffer.from(sl);
    return want.length === got.length && crypto.timingSafeEqual(want, got) ? n : AUTO_SEND_PER_HOUR;
  }
  // how many auto-sent messages this peer used in the rolling hour (the number on the held-reply card: "17 of 20 this hour")
  autoUsage(peerId) {
    const cutoff = this.now() - 3600 * 1000;
    const used = ((this._autoTimes || {})[peerId] || []).filter((t) => t > cutoff).length;
    return { used, cap: this.autoPerHour() };
  }
  // Raise (never lower here) the hourly cap; capped at AUTO_SEND_PER_HOUR_MAX. Returns the cap now in force.
  raiseAutoPerHour(to) {
    const n = Math.min(AUTO_SEND_PER_HOUR_MAX, Math.floor(Number(to)));
    if (!Number.isFinite(n) || n <= this.autoPerHour()) return { ok: false, reason: "not-higher", cap: this.autoPerHour() };
    const was = this.autoPerHour();
    this.state.autoPerHour = n;
    this.state.autoPerHourSeal = this._capSeal(n);
    this._save();
    this._audit({ event: "auto-cap-raised", from: was, to: n, by: "person-at-this-pc" });
    this._changed("pending-sends");
    return { ok: true, cap: n };
  }

  // A human in the Links tab reviewed a pending reply and let it go.
  approveSend(id) {
    const idx = this.pendingSends.findIndex((p) => p.env.id === id);
    if (idx < 0) return { ok: false, reason: "unknown-id" };
    const [item] = this.pendingSends.splice(idx, 1);
    this.outbox.push({ peerId: item.peerId, env: item.env, status: "pending", tries: 0 });
    this.chats.setStatus(item.env.id, "queued");
    this._save();
    this._audit({ event: "send-approved", dir: "out", peer: item.peerId, id: item.env.id, type: item.env.type, hop: item.env.hop, text: item.env.text });
    this._changed("pending-sends");
    this.flushOutbox().catch(() => {});
    return { ok: true, id: item.env.id };
  }

  // A human in the Links tab discarded a pending reply - it never leaves.
  rejectSend(id) {
    const idx = this.pendingSends.findIndex((p) => p.env.id === id);
    if (idx < 0) return { ok: false, reason: "unknown-id" };
    const [item] = this.pendingSends.splice(idx, 1);
    this.chats.setStatus(item.env.id, "failed", "discarded");
    this._save();
    this._audit({ event: "send-rejected", peer: item.peerId, id: item.env.id });
    this._changed("pending-sends");
    return { ok: true };
  }

  // Callers always get a promise that settles after a pass which started
  // after their call - a flush already in flight is followed by one more.
  flushOutbox() {
    if (this._flushP) { this._again = true; return this._flushP; }
    this._flushP = (async () => {
      try {
        do { this._again = false; await this._flushOnce(); } while (this._again);
      } finally {
        this._flushP = null;
      }
    })();
    return this._flushP;
  }

  async _flushOnce() {
    if (!this.state.enabled) return;
    for (const item of this.outbox) {
      if (item.status !== "pending") continue;
      const peer = this._peer(item.peerId);
      if (!peer || peer.paused) continue;
      if (Date.parse(item.env.expires) <= this.now()) {
        item.status = "expired";
        this.chats.setStatus(item.env.id, "failed", "expired");
        this._audit({ event: "expired", dir: "out", peer: item.peerId, id: item.env.id });
        continue;
      }
      item.tries += 1;
      try {
        const frame = ic.seal({ kind: "msg", port: this.state.port, env: item.env }, this.me, peer);
        const reply = await exchange(peer.addr.host, peer.addr.port, frame);
        const opened = ic.open(reply, this.me, (id) => (id === peer.id ? peer : null));
        if (!opened.ok || !opened.payload || opened.payload.kind !== "ack" || opened.payload.id !== item.env.id) throw new Error(opened.reason || "bad-ack");
        item.status = opened.payload.ok ? "delivered" : "rejected";
        item.lastError = opened.payload.ok ? null : String(opened.payload.reason || "").slice(0, 80);
        peer.lastSeen = new Date(this.now()).toISOString();
        if (item.status === "delivered") this.chats.setStatus(item.env.id, "sent");
        else this.chats.setStatus(item.env.id, "failed", item.lastError || "rejected");
        this._audit({ event: item.status, dir: "out", peer: item.peerId, id: item.env.id, reason: item.lastError || undefined });
      } catch (e) {
        item.lastError = e.message;
        this.chats.update(item.env.id, { waitingFor: String(e.message).slice(0, 60) });
      }
    }
    // keep finished items for a day so the UI can show them, then drop
    const cutoff = this.now() - 24 * 60 * 60 * 1000;
    this.outbox = this.outbox.filter((o) => o.status === "pending" || Date.parse(o.env.sent) > cutoff);
    gw.pruneSeen(this.state, this.now());
    this._save();
    this._changed("outbox");
  }

  async _onFrame(frame, ip) {
    const opened = ic.open(frame, this.me, (id) => this._peer(id));
    if (!opened.ok) {
      this._auditLimited(`${ip}|${opened.reason}`, { event: "frame-dropped", ip, reason: opened.reason });
      return null; // tell a stranger nothing
    }
    const { peer, payload } = opened;
    if (!payload || typeof payload !== "object" || payload.kind !== "msg" || !payload.env) return null;
    const env = payload.env;
    const res = gw.checkInbound(this._gwState(), peer.id, env, this.now(), {
      resolveAgent: this.opts.resolveAgent,
      isSensitive: this.opts.isSensitive,
      isReplyToOurs: (e) => { const m = e.replyTo ? this.chats.get(e.replyTo) : null; return !!(m && m.peerId === peer.id && m.dir === "out" && m.thread === e.thread); },
      threadAgent: (pid, th) => { const r = has(this.state.threads, `${pid}:${th}`) ? this.state.threads[`${pid}:${th}`] : null; return r ? r.agent : null; },
      threadRoutedFrom: (pid, th) => { const r = has(this.state.threads, `${pid}:${th}`) ? this.state.threads[`${pid}:${th}`] : null; return r ? r.routedFrom || null : null; },
      // a reply to something WE sent comes one hop further along our own chain, whatever hop the sender wrote (agent senders only:
      // a sender that labels itself the person restarts the chain, as on our own side; the caps bound that case)
      hopFloor: (e) => {
        if (!e || !e.replyTo || e.fromAgent === "@person") return 0;
        const mine = this.chats.get(e.replyTo);
        return mine && mine.peerId === peer.id && mine.dir === "out" && Number.isInteger(mine.hop) ? mine.hop + 1 : 0;
      },
    });
    if (!res.ok) {
      // No state change on a reject (a replayed frame must not be able to move
      // the peer's address, and needn't cost three file writes either).
      this._auditLimited(`${peer.id}|${res.reason}`, { event: "rejected", dir: "in", peer: peer.id, id: env && typeof env.id === "string" ? env.id.slice(0, 64) : null, reason: res.reason });
      // the sender hears "not-available" for every reason that would tell them which agents exist here; our own audit keeps the real one
      return ic.seal({ kind: "ack", id: env && env.id, ok: false, reason: gw.publicReason(res.reason) }, this.me, peer);
    }
    // Only a message that passed every check may teach us the peer's address.
    if (Number.isInteger(payload.port) && payload.port > 0 && payload.port < 65536 && ip) peer.addr = { host: ip, port: payload.port };
    peer.lastSeen = new Date(this.now()).toISOString();
    this.state.receivedHops[`${peer.id}:${env.id}`] = { hop: Number.isInteger(res.hop) ? res.hop : env.hop, at: this.now() };
    if (res.kind !== "lead") {
      this._acceptDirect(peer, env, res);
      this._save();
      return ic.seal({ kind: "ack", id: env.id, ok: true }, this.me, peer);
    }
    const framed = gw.frameForCoo(peer, env);
    // File name from OUR clock and the (pattern-checked) id - never peer text.
    const stamp = new Date(this.now()).toISOString().replace(/[:.]/g, "-");
    const inboxFile = path.join(this.dir, "inbox", `${stamp}_${env.id}.md`);
    let written = false;
    try { fs.writeFileSync(inboxFile, framed, "utf8"); written = true; } catch (e) { this.log(`iris inbox write failed: ${e.message}`); }
    this._audit({ event: "received", dir: "in", peer: peer.id, id: env.id, type: env.type, hop: env.hop, text: env.text, inboxFile: written ? inboxFile : null });
    this._save();
    if (written) {
      try {
        if (typeof this.opts.deliver === "function") await this.opts.deliver(peer, env, framed, inboxFile);
      } catch (e) {
        this.log(`iris deliver failed: ${e.message}`);
      }
    }
    return ic.seal({ kind: "ack", id: env.id, ok: true }, this.me, peer);
  }

  readLog(limit = 200) {
    const dir = path.join(this.dir, "log");
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl")).sort(); } catch (e) {}
    const out = [];
    for (let i = files.length - 1; i >= 0 && out.length < limit; i--) {
      const lines = fs.readFileSync(path.join(dir, files[i]), "utf8").trim().split("\n").reverse();
      for (const l of lines) {
        if (out.length >= limit) break;
        try { out.push(JSON.parse(l)); } catch (e) {}
      }
    }
    return out;
  }
}

module.exports = { IrisService, DEFAULT_PORT, exchange, lanAddresses, cleanName, isPrivateHost };
