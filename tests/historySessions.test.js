"use strict";
require("./helpers/tmpCleanup");
// Run: node tests/historySessions.test.js
// v1.185.0 History: days -> sessions ("14:05-15:32") -> the live chat's own blocks; replay drawn with the live chat's classes.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "adhist-"));
process.env.USERPROFILE = home;
process.env.HOME = home;
const archive = require("../src/archive");
archive.setStatCacheTtl(0);
const hs = require("../src/historySessions");

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const local = (d, h, mi) => new Date(2026, 11, d, h, mi, 0).getTime(); // December, local time: the test holds in any timezone
const iso = (ms) => new Date(ms).toISOString();

// ---- splitSessions ----
{
  const rows = [
    { ts: local(2, 14, 5), role: "user" }, { ts: local(2, 14, 6), role: "agent" }, { ts: local(2, 14, 7), role: "status" },
    { ts: local(2, 15, 32), role: "user" }, { ts: local(2, 15, 33), role: "agent" },     // 1 h 25 gap: new session
    { ts: local(2, 15, 50), role: "agent" },                                              // 17 min: same session
  ];
  const s = hs.splitSessions(rows);
  eq(s.map((x) => x.label), ["14:05-14:07", "15:32-15:50"], "gap splits sessions, label = start-end");
  eq([s[0].users, s[0].agents, s[0].tools], [1, 1, 1], "counts");
  eq([s[1].users, s[1].agents], [1, 2]);
  eq(hs.splitSessions([{ ts: local(2, 10, 0), role: "user" }, { ts: local(2, 10, 29), role: "agent" }]).length, 1, "29 min gap stays one session");
  eq(hs.splitSessions([{ ts: local(2, 10, 0), role: "user" }, { ts: local(2, 10, 31), role: "agent" }]).length, 2, "31 min gap splits");
  // never merges across local midnight, even with no idle gap
  const mid = hs.splitSessions([{ ts: local(2, 23, 50), role: "user" }, { ts: local(3, 0, 5), role: "agent" }]);
  eq(mid.map((x) => x.day), ["2026-12-02", "2026-12-03"], "midnight splits");
  // a handoff reset marker opens a new session even without a gap; queue receipts never count
  const rs = hs.splitSessions([{ ts: local(2, 9, 0), role: "user" }, { ts: local(2, 9, 1), role: "reset" }, { ts: local(2, 9, 2), role: "queued" }, { ts: local(2, 9, 3), role: "agent" }]);
  eq(rs.length, 2); eq(rs[1].agents, 1); eq(rs[1].users, 0);
  eq(hs.splitSessions([]), []); eq(hs.splitSessions([{ ts: NaN, role: "user" }]), [], "bad timestamps ignored");
  eq(hs.splitSessions(rows, { gapMs: 3 * 60 * 60 * 1000 }).length, 1, "gap is configurable");
}

// ---- groupDays ----
{
  const g = hs.groupDays([
    { day: "2026-12-01", startMs: 1 }, { day: "2026-12-02", startMs: 5 }, { day: "2026-12-02", startMs: 9 }, { day: "2026-11-30", startMs: 0 },
  ]);
  eq(g.map((d) => d.day), ["2026-12-02", "2026-12-01", "2026-11-30"], "days newest first");
  eq(g[0].sessions.map((s) => s.startMs), [9, 5], "sessions newest first inside a day");
}

// ---- real transcripts: two files (a /clear) with several sessions ----
const cwd = path.join(home, "AgentX", ".claude-session");
const proj = path.join(home, ".claude", "projects", archive.encodeProjectPath(cwd));
fs.mkdirSync(proj, { recursive: true });
let seq = 0;
const human = (ms, text) => JSON.stringify({ type: "user", uuid: "u" + seq++, timestamp: iso(ms), origin: { kind: "human" }, message: { role: "user", content: [{ type: "text", text }] } });
const reply = (ms, text) => JSON.stringify({ type: "assistant", uuid: "a" + seq++, timestamp: iso(ms), message: { role: "assistant", model: "claude-x", content: [{ type: "text", text }] } });
const tool = (ms, name) => JSON.stringify({ type: "assistant", uuid: "a" + seq++, timestamp: iso(ms), message: { role: "assistant", model: "claude-x", content: [{ type: "tool_use", name, input: {} }] } });
const toolResult = (ms) => JSON.stringify({ type: "user", uuid: "u" + seq++, timestamp: iso(ms), message: { role: "user", content: [{ type: "tool_result", content: "big output" }] } });
const enqueue = (ms, c) => JSON.stringify({ type: "queue-operation", operation: "enqueue", timestamp: iso(ms), content: c });
fs.writeFileSync(path.join(proj, "aaaa-1111.jsonl"), [
  human(local(1, 9, 0), "good morning"), reply(local(1, 9, 1), "hello Iddo"),
  human(local(2, 14, 5), "first of the day"), tool(local(2, 14, 6), "Read"), toolResult(local(2, 14, 6)), tool(local(2, 14, 7), "Read"), tool(local(2, 14, 7), "Bash"),
  reply(local(2, 14, 8), "done, see [[KEY]]\nthe result"), enqueue(local(2, 14, 9), "queued text"),
  human(local(2, 15, 32), "second session"), reply(local(2, 15, 40), "ok"),
  "{ this is not json", "",
].join("\n") + "\n");
fs.writeFileSync(path.join(proj, "bbbb-2222.jsonl"), [human(local(2, 20, 0), "after a clear"), reply(local(2, 20, 5), "fresh")].join("\n") + "\n");
// last line has NO trailing newline (in-flight write) + an automated handoff line that is not "from you"
fs.writeFileSync(path.join(proj, "cccc-3333.jsonl"), [human(local(2, 22, 0), "typed by owner"), human(local(2, 22, 1), "[Agent Desktop - planned context reset] write handoff")].join("\n") + "\n" + reply(local(2, 22, 2), "no newline at end"));
fs.writeFileSync(path.join(proj, "bad name.jsonl"), human(local(2, 21, 0), "skipped: unsafe file id") + "\n");

(async () => {
  const idx = await hs.historyIndex(cwd);
  eq(idx.days.map((d) => d.day), ["2026-12-02", "2026-12-01"]);
  const d2 = idx.days[0];
  eq(d2.sessions.map((s) => s.label), ["22:00-22:02", "20:00-20:05", "15:32-15:40", "14:05-14:08"], "four sessions on the 2nd, newest first, file ids as written; the unterminated last line counts");
  eq([d2.sessions[0].users, d2.sessions[0].agents], [1, 1], "handoff nudge not counted as 'from you'; last line without newline kept");
  eq(d2.sessions.map((s) => s.file), ["cccc-3333", "bbbb-2222", "aaaa-1111", "aaaa-1111"]);
  const s1i = 3;
  eq([d2.sessions[s1i].users, d2.sessions[s1i].agents, d2.sessions[s1i].tools], [1, 1, 3], "tool_result entries are not messages; 3 tool lines");
  ok(!JSON.stringify(idx).includes(proj), "no file path in the index (only ids cross IPC)");

  const s1 = d2.sessions[s1i];
  const r = await hs.historySession(cwd, { file: s1.file, startMs: s1.startMs, endMs: s1.endMs });
  eq(r.blocks.map((b) => b.role), ["user", "status", "status", "status", "agent"], "same blocks as the live chat, queue receipts left out");
  eq(r.blocks[0].lines[0], "first of the day");
  ok(r.blocks.every((b) => b.timestamp), "timestamps kept");
  // identical to the live chat's own conversion of the same file (the live view shows only the newest file; History every file)
  const liveBlocks = archive.blocksFromEntries(fs.readFileSync(path.join(proj, "aaaa-1111.jsonl"), "utf-8").split("\n")
    .map((l) => { try { return archive.slimEntry(archive.parseJsonLine(l)); } catch (e) { return null; } }).filter(Boolean))
    .filter((b) => b.role !== "queued" && b.role !== "queued-removed" && b.timestamp >= iso(s1.startMs) && b.timestamp <= iso(s1.endMs));
  eq(r.blocks, liveBlocks, "session blocks === blocksFromEntries of the same transcript slice");

  eq(await hs.historySession(cwd, { file: "../../etc/passwd", startMs: 0, endMs: 9e15 }), null, "path traversal id refused");
  eq(await hs.historySession(cwd, { file: "bad name", startMs: 0, endMs: 9e15 }), null, "unsafe id refused");
  eq(await hs.historySession(cwd, { file: "nonexistent-1", startMs: 0, endMs: 9e15 }), null, "unknown file");
  eq(await hs.historySession(cwd, { file: "aaaa-1111", startMs: "x", endMs: 1 }), null, "bad range");
  eq(await hs.historySession(cwd, null), null);

  // appended lines show up (size/mtime signature changes)
  fs.appendFileSync(path.join(proj, "bbbb-2222.jsonl"), human(local(2, 22, 0), "late one") + "\n");
  const idx2 = await hs.historyIndex(cwd);
  eq(idx2.days[0].sessions.length, 5, "new session picked up after the file grew");

  // an empty project folder -> no days
  eq((await hs.historyIndex(path.join(home, "Nobody", ".claude-session"))).days, []);

  // ---- renderer side: history-chat.js drawn into a small fake DOM, helpers stubbed like renderer.js provides them ----
  class El {
    constructor(tag) { this.tag = tag; this.className = ""; this.children = []; this.textContent = ""; this.hidden = false; this.style = {}; this.listeners = {}; }
    appendChild(c) { this.children.push(c); return c; }
    append(...cs) { cs.forEach((c) => this.children.push(c)); }
    addEventListener(e, f) { this.listeners[e] = f; }
    set innerHTML(v) { this.children = []; this.textContent = ""; }
    get innerHTML() { return ""; }
  }
  const calls = [];
  const ctx = {
    window: { AppCfg: { owner: () => "Iddo" } }, document: { createElement: (t) => new El(t) }, console,
    formatBlockTime: () => "14:05",
    renderRichText: (el, text) => { el.textContent = text; calls.push(["rich", text]); },
    splitAnnotatedSections: (t) => [{ kind: "details", text: t }, { kind: "key", text: "K" }],
    HAS_ANSWER_SECTION_MARKER_RE: /^\[\[(DETAILS|WARNING|KEY)\]\]$/m,
    handoffLabelFor: (t) => (t.startsWith("[Agent Desktop - planned") ? "Handoff" : null),
    irisIncomingFor: () => null,
    renderLongMessageInto: (el, t) => { if (!t.startsWith("[Long message")) return false; el.textContent = "FULL TEXT"; return true; },
    ensureLongMessageCached: (t) => { calls.push(["cache", t]); }, markRtlBubble: () => {}, addCopyButton: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "history-chat.js"), "utf-8"), ctx);
  const HC = ctx.window.HistoryChat;
  const B = (role, text) => ({ role, lines: [text], timestamp: "2026-12-02T12:00:00.000Z" });
  const box = new El("div");
  HC.drawBlocks(box, [B("user", "hello"), B("status", "[used tool: Read]"), B("status", "[used tool: Read]"), B("status", "[used tool: Bash]"),
    B("status", '[asked: "which?"]'), B("agent", "plain reply"), B("agent", "x\n[[KEY]]\ny"), B("user", "[Agent Desktop - planned context reset] write handoff"), B("reset", "lessons here")]);
  const cls = box.children.map((c) => c.className);
  eq(cls[0], "chat-bubble chat-bubble-user", "owner's message = the live chat's yellow .chat-bubble-user");
  eq(cls[1], "chat-status-line chat-tools-line");
  eq(box.children[1].textContent, "ran 3 tools: Read ×2 · Bash", "tool lines merged exactly like the live chat");
  eq(cls[2], "chat-status-line", "[asked: ...] stays its own status line");
  eq(cls[3], "chat-bubble chat-bubble-agent", "agent reply has no user class");
  eq(cls[4], "chat-bubble chat-bubble-agent chat-bubble-annotated", "[[KEY]] reply is split into sections");
  eq(cls[5], "chat-bubble chat-bubble-user chat-bubble-handoff", "handoff instruction is the short purple label");
  eq(box.children[5].textContent, "Handoff");
  eq(cls[6], "chat-reset-marker");
  ok(box.children[6].children[1].hidden, "lessons collapsed by default");
  ok(!cls.some((c, i) => i > 0 && c.includes("chat-bubble-user") && box.children[i].tag === "div" && c.includes("agent")), "no agent bubble carries the user class");
  const lm = new El("div");
  HC.drawBlocks(lm, [B("user", "[Long message file: x.txt]")]);
  eq(lm.children[0].textContent, "FULL TEXT", "long owner message is shown as his words, like the live chat");
  // windowing: 1000 blocks -> newest 400 + a "Show earlier" button that widens
  const many = Array.from({ length: 1000 }, (_, i) => B(i % 2 ? "agent" : "user", "m" + i));
  const big = new El("div");
  HC.drawBlocks(big, many);
  eq(big.children.length, 401); eq(big.children[0].className, "chat-earlier");
  eq(big.children[0].children[0].textContent, "Show earlier (600 lines above)");
  big.children[0].children[0].listeners.click();
  eq(big.children.length, 1000, "show earlier widens the window to all 1000 blocks, button gone");

  console.log("historySessions.test.js: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
