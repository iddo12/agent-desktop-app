// Run: node tests/handoffDeferSubagents.test.js
// 2026-11-30: the auto-handoff reset killed Specs' background sub-agents 8 times in 70 min (~670K tokens lost, Optimization).
// The sweep now defers while the newest session has live sub-agents, up to a ceiling; past it the prompt names the kill.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "adhsub-"));
const root = path.join(home, "root");
fs.mkdirSync(root);
process.env.USERPROFILE = home;
process.env.HOME = home;
process.env.AGENT_DESKTOP_ROOT = root;
const archive = require("../src/archive");
archive.setStatCacheTtl(0);
const L = require("../src/handoffLogic");

// 1. decision
assert.strictEqual(L.subagentDecision(160000, 0), "go");
assert.strictEqual(L.subagentDecision(160000, 2), "defer");
assert.strictEqual(L.subagentDecision(185000, 2), "go-kill");
assert.strictEqual(L.subagentDecision(170000, 1, 165000), "go-kill");
assert.ok(L.SUBAGENT_DEFER_CEILING > 155000 && L.SUBAGENT_DEFER_CEILING < 200000);

// 2. prompt: unchanged without kills, one line naming the count with kills
const file = "D:\\agents\\A\\handoff_latest.md";
assert.strictEqual(L.handoffPrompt(file, { killedSubagents: 0 }), L.handoffPrompt(file));
const pk = L.handoffPrompt(file, { killedSubagents: 3 });
assert.ok(!/\n/.test(pk) && /3 background sub-agent/.test(pk) && /STATE/.test(pk) && /Handoff saved$/.test(pk));

// 3. tail parsing
const asst = (stop) => JSON.stringify({ type: "assistant", timestamp: "2026-11-30T01:00:00Z", message: { role: "assistant", stop_reason: stop, content: [] } });
const usr = JSON.stringify({ type: "user", timestamp: "2026-11-30T01:00:01Z", message: { role: "user", content: [{ type: "tool_result" }] } });
assert.strictEqual(archive.subagentTailFinished(asst("end_turn") + "\n"), true);
assert.strictEqual(archive.subagentTailFinished(asst("tool_use") + "\n"), false);
assert.strictEqual(archive.subagentTailFinished('ut-off": 1}\n' + asst("end_turn") + "\r\n"), true);
assert.strictEqual(archive.subagentTailFinished(""), false);
// real endings seen in 400 fleet transcripts (review 30 Nov): ~90% hand back through SubagentHandback, not end_turn
const tool = (name) => JSON.stringify({ type: "assistant", message: { role: "assistant", stop_reason: "tool_use", content: [{ type: "thinking" }, { type: "tool_use", name }] } });
const noise = JSON.stringify({ type: "api-request" }) + "\n" + JSON.stringify({ type: "attachment" });
const said = (text) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
assert.strictEqual(archive.subagentTailState(noise + "\n" + tool("SubagentHandback") + "\n" + usr + "\n"), "finished", "handed back, answered");
assert.strictEqual(archive.subagentTailState(tool("SubagentHandback") + "\n"), "finished", "handed back");
assert.strictEqual(archive.subagentTailState(usr + "\n" + said("[Request interrupted by user]") + "\n"), "finished", "interrupted = dead");
assert.strictEqual(archive.subagentTailState(said("[Request interrupted by user for tool use]") + "\n" + noise + "\n"), "finished");
assert.strictEqual(archive.subagentTailState(tool("Bash") + "\n" + noise + "\n"), "tool", "waiting on a long tool call");
assert.strictEqual(archive.subagentTailState(tool("Bash") + "\n" + usr + "\n" + noise + "\n"), "running", "tool answered, thinking");
assert.strictEqual(archive.subagentTailState(said("continue please") + "\n"), "running");

// 4. countLiveSubagents on a real folder layout
const cwd = path.join(root, "AgentS", ".claude-session");
const proj = path.join(home, ".claude", "projects", archive.encodeProjectPath(cwd));
fs.mkdirSync(proj, { recursive: true });
assert.deepStrictEqual(archive.countLiveSubagents(cwd), { count: 0, newestMs: null, recent: 0, files: [] }, "no transcript");
const now = Date.now(), T = now / 1000;
const oldSid = "11111111-aaaa", sid = "22222222-bbbb";
fs.writeFileSync(path.join(proj, oldSid + ".jsonl"), asst("end_turn") + "\n");
fs.utimesSync(path.join(proj, oldSid + ".jsonl"), T - 7200, T - 7200);
fs.writeFileSync(path.join(proj, sid + ".jsonl"), asst("end_turn") + "\n");
assert.strictEqual(archive.countLiveSubagents(cwd).count, 0, "no subagents dir");
const sub = path.join(proj, sid, "subagents");
fs.mkdirSync(sub, { recursive: true });
fs.writeFileSync(path.join(sub, "agent-live1.jsonl"), usr + "\n");                    // running a tool
fs.writeFileSync(path.join(sub, "agent-live2.jsonl"), asst("tool_use") + "\n");       // about to run a tool
fs.writeFileSync(path.join(sub, "agent-done.jsonl"), asst("end_turn") + "\n");        // finished
fs.writeFileSync(path.join(sub, "agent-stale.jsonl"), usr + "\n");                    // silent 30 min: dead
fs.utimesSync(path.join(sub, "agent-stale.jsonl"), T - 1800, T - 1800);
fs.writeFileSync(path.join(sub, "agent-live1.meta.json"), "{}");                      // not a transcript
// a sub-agent of the OLD session is not killed by resetting the new one
const oldSub = path.join(proj, oldSid, "subagents");
fs.mkdirSync(oldSub, { recursive: true });
fs.writeFileSync(path.join(oldSub, "agent-x.jsonl"), usr + "\n");
const r = archive.countLiveSubagents(cwd, now);
assert.strictEqual(r.count, 2, "two live, got " + r.count);
assert.ok(r.newestMs > 0);
assert.strictEqual(archive.countLiveSubagents(cwd, now + 20 * 60 * 1000).count, 0, "all go stale after the window");
// finished by hand-back = not live; one silent 40 min inside a long Bash call = still live (3 h tool window)
fs.writeFileSync(path.join(sub, "agent-handback.jsonl"), tool("SubagentHandback") + "\n" + usr + "\n");
fs.writeFileSync(path.join(sub, "agent-longbash.jsonl"), tool("Bash") + "\n");
fs.utimesSync(path.join(sub, "agent-longbash.jsonl"), T - 2400, T - 2400);
const r2 = archive.countLiveSubagents(cwd, now);
assert.strictEqual(r2.count, 3, "live1 + live2 + longbash, got " + r2.count);
assert.strictEqual(archive.countLiveSubagents(cwd, now + 4 * 3600 * 1000).count, 0, "even a tool wait goes stale after 3 h");
// v1.181.3: one that finished < 5 min ago is "recent" (its parent may launch the next one at once: Specs 30 Nov 06:59Z)
assert.strictEqual(r2.recent, 2, "done + handback just finished, got " + r2.recent);
assert.ok(r2.files.some((f) => /^done:done \d+s$/.test(f)) && r2.files.some((f) => /^live1:running/.test(f)), "files list: " + r2.files.join(", "));
assert.ok(r2.files.some((f) => /^longbash:tool/.test(f)) && r2.files.some((f) => /^stale:stale/.test(f)));
const r3 = archive.countLiveSubagents(cwd, now + 6 * 60 * 1000);
assert.strictEqual(r3.recent, 0, "past the 5 min grace a finished one no longer counts");
assert.strictEqual(archive.countLiveSubagents(cwd, now + 60 * 1000, null, null, 30 * 1000).recent, 0, "grace is a parameter");

// 5. wiring: the sweep asks before startFlow, the prompt passes the kill count, main + preload expose it
const g = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "guards.js"), "utf-8");
const inner = g.slice(g.indexOf("async function checkAutoHandoffInner"));
assert.ok(inner.indexOf("getLiveSubagents") > 0 && inner.indexOf("getLiveSubagents") < inner.indexOf("startFlow(a.path"), "deferral check precedes startFlow");
assert.ok(/subDec === "defer"[^\n]*continue;/.test(inner), "defer skips the agent");
assert.ok(/subagentDecision\(t, liveSubs \+ recentSubs\)/.test(inner), "recent ones defer too");
assert.ok(/killNow = subDec === "go-kill" \? liveSubs : 0/.test(inner), "only live ones are named as killed");
assert.ok(/flow START for " \+ nm[^\n]*subInfo\)/.test(inner), "START line logs the live check");
assert.ok(/const killed = killedSubagents\.get\(agentPath\)[^\n]*\n\s*killedSubagents\.delete\(agentPath\)/.test(g), "kill note is one-shot");
assert.ok(/killedSubagents: killed \}/.test(g));
assert.ok(/killedSubagents\.set\(a\.path, killNow\)[^\n]*\n\s*startFlow\(a\.path/.test(g), "kill count set right before startFlow");
assert.ok(/get-live-subagents/.test(fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf-8")));
assert.ok(/getLiveSubagents/.test(fs.readFileSync(path.join(__dirname, "..", "src", "preload.js"), "utf-8")));

fs.rmSync(home, { recursive: true, force: true });
console.log("handoffDeferSubagents: all passed");
