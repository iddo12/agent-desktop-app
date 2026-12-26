// Roster v2 (v1.216.1): per-agent tasks (BLOCKED badge, async cached loader), waiting-on-you cards, and the sealed answer path being REUSED, not re-invented.
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const RT = require("../src/rosterTasks"), rs = require("../src/rosterSwitch");
const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");
let n = 0; const t = async (name, fn) => { await fn(); n++; };

const fleet = JSON.stringify([
  { agent: "Security", items: [
    { id: "a", title: "Normal", status: "open", priority: 2, order: 2 },
    { id: "b", title: "Stuck", status: "blocked", priority: 3, needsIddo: true },
    { id: "c", title: "Done one", status: "done", closedAt: "x" },
    { id: "d", title: "Top", status: "open", priority: 1, order: 1 } ] },
  { agent: "Empty Agent", items: [] },
  { bad: 1 },
]);

(async () => {
  await t("parseFleet: closed dropped, blocked first, counts", () => {
    const m = RT.parseFleet(JSON.parse(fleet)), s = m.get("security");
    assert.strictEqual(s.open, 3); assert.strictEqual(s.blocked, 1);
    assert.deepStrictEqual(s.items.map((x) => x.id), ["b", "d", "a"]);
    assert.strictEqual(s.items[0].status, "blocked"); assert.strictEqual(s.items[1].status, "open"); assert.strictEqual(s.items[0].needsIddo, true);
    assert.strictEqual(m.get("empty agent").open, 0);
    assert.strictEqual(RT.parseFleet("nonsense").size, 0); assert.strictEqual(RT.parseFleet(null).size, 0);
  });
  await t("parseFleet caps and trims", () => {
    const items = Array.from({ length: 30 }, (_, i) => ({ id: "t" + i, title: "x".repeat(500), status: "open", priority: 2, order: i }));
    const s = RT.parseFleet([{ agent: "Big", items }]).get("big");
    assert.strictEqual(s.open, 30); assert.strictEqual(s.items.length, 8); assert.strictEqual(s.items[0].title.length, 160);
  });
  await t("loader: async, cached, one call in flight, keeps last good copy on failure", async () => {
    let calls = 0, fail = false, now = 1000; const gate = [];
    const run = (args) => { calls++; assert.deepStrictEqual(args, ["--list", "--json", "--fleet", "--all"]); return fail ? Promise.reject(new Error("x")) : new Promise((r) => gate.push(() => r(fleet))); };
    const L = RT.createLoader(run, { ttl: 1000, now: () => now });
    const p1 = L.load(), p2 = L.load(); assert.strictEqual(calls, 1, "shared in-flight call");
    gate.shift()(); const [a, b] = await Promise.all([p1, p2]); assert.strictEqual(a, b); assert.ok(a.get("security"));
    await L.load(); assert.strictEqual(calls, 1, "cached");
    now += 2000; fail = true; const c = await L.load(); assert.strictEqual(calls, 2); assert.strictEqual(c, a, "stale copy kept on failure");
    const L2 = RT.createLoader(() => Promise.resolve("not json")); assert.strictEqual(await L2.load(), null);
    const L3 = RT.createLoader(() => { throw new Error("sync throw"); }); assert.strictEqual(await L3.load(), null);
  });
  await t("cardsByAgent: folder, display and unique first-words match; strangers skipped", () => {
    const ags = [{ folder: "Security", display: "Security Agent" }, { folder: "System Optimization", display: "System Optimization & Maintenance Agent" }, { folder: "System Two", display: "System Two" }];
    const rows = [{ id: "1", agent: "Security" }, { id: "2", agent: "Security Agent" }, { id: "3", agent: "System Optimization & Maintenance Agent" }, { id: "4", agent: "Watchdog" }, { id: "5", agent: "System" }, { id: "6", agent: "System Optimization" }];
    const m = RT.cardsByAgent(rows, ags);
    assert.deepStrictEqual(m.get("Security").map((r) => r.id), ["1", "2"]);
    assert.deepStrictEqual(m.get("System Optimization").map((r) => r.id), ["3", "6"]);
    assert.ok(![...m.values()].flat().some((r) => r.id === "4" || r.id === "5"), "unknown and ambiguous askers are not placed");
  });
  await t("roster-view: tasks + cards per agent; failures leave the view alive", async () => {
    const h = {}; const ipcMain = { handle: (c, f) => { h[c] = f; } };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rosterTasks-"));
    const card = { id: "q1", agent: "Security", seq: 542, question: "Go?", context: "", quick: ["Yes", "No"], merav: false, created: "c", attachments: [], alsoTo: [], recommend: "Yes", ageMs: 5, older: false, chat: true, secret: "never sent" };
    rs.register({ ipcMain, root: dir, decisionsLog: path.join(dir, "d.jsonl"), agents: () => [{ folder: "Security", display: "Security Agent" }, { folder: "Other", display: "Other" }],
      tasksRun: () => Promise.resolve(fleet), askRows: () => Promise.resolve([card]) });
    const v = await h["roster-view"]({});
    assert.ok(v.ok && v.tasksKnown && v.cardsKnown);
    const s = v.agents.find((a) => a.folder === "Security"), o = v.agents.find((a) => a.folder === "Other");
    assert.strictEqual(s.tasks.blocked, 1); assert.strictEqual(s.tasks.items[0].status, "blocked");
    assert.strictEqual(s.cards.length, 1); assert.strictEqual(s.cards[0].id, "q1"); assert.deepStrictEqual(s.cards[0].quick, ["Yes", "No"]); assert.ok(!("secret" in s.cards[0]));
    assert.strictEqual(o.cards.length, 0); assert.strictEqual(o.tasks.open, 0);
    const h2 = {}; rs.register({ ipcMain: { handle: (c, f) => { h2[c] = f; } }, root: dir, decisionsLog: path.join(dir, "d.jsonl"), agents: () => [{ folder: "Security", display: "Security" }],
      tasksRun: () => Promise.reject(new Error("no")), askRows: () => { throw new Error("no"); } });
    const v2 = await h2["roster-view"]({});
    assert.ok(v2.ok && !v2.tasksKnown && !v2.cardsKnown); assert.strictEqual(v2.agents[0].tasks.unknown, true);
    const h3 = {}; rs.register({ ipcMain: { handle: (c, f) => { h3[c] = f; } }, root: dir, isMain: () => false, agents: () => [] });
    assert.strictEqual((await h3["roster-view"]({})).ok, false, "only the main window");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await t("answers reuse the sealed path: no Roster answer/seal channel, no fake seal", () => {
    const sw = R("rosterSwitch.js"), rt = R("rosterTasks.js"), ro = R("renderer", "roster.js"), pre = R("preload.js");
    assert.ok(!/roster-answer|roster-seal|roster-ask/.test(sw + rt + ro + pre), "no new answer channel");
    const code = (sw + rt + ro).split("\n").filter((l) => !/^\s*\/\//.test(l)).join("\n"); assert.ok(!/sealedAnswers|sealIntoFile|seal-answer/.test(code), "Roster never seals by itself");
    assert.ok(ro.includes("window.api.dockAskAnswer") && ro.includes("ThyraAsks.shownOfRow"), "renders through dockAskAnswer with the shown text");
    assert.ok(/ev\.isTrusted !== true/.test(ro), "real clicks only");
    assert.ok(R("renderer", "thyra-asks.js").includes("shownOfRow: shownOfRow"));
    const m = R("main.js");
    assert.ok(m.includes('ipcMain.handle("dock-ask-answer"') && m.includes("askRows: () => dockAskRows()"));
  });
  await t("no sync fs/spawn and no innerHTML or polling in the new code", () => {
    const rt = R("rosterTasks.js"), ro = R("renderer", "roster.js");
    assert.ok(!/Sync\(|spawnSync|execSync/.test(rt), "rosterTasks.js is async only");
    assert.ok(/execFile\(py/.test(R("main.js")) && !/execFileSync\(py/.test(R("main.js")));
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML|setInterval/.test(ro));
    assert.ok(ro.includes('"Blocked"') && ro.includes(' blocked"'));   // v1.217.0 (B2): a red Blocked section and count chip
  });
  await t("v1.217.0: parseFleet counts ready / need you / blocked / done this week and the week before", () => {
    const now = Date.parse("2026-12-26T12:00:00Z"), mk = (id, o) => Object.assign({ id, title: "T" + id, status: "open", priority: 2 }, o);
    const m = RT.parseFleet([{ agent: "Sec", items: [mk("a"), mk("b", { status: "blocked" }), mk("c", { status: "done", closedAt: "2026-12-25T10:00:00" }), mk("d", { status: "done", closedAt: "2026-12-16T10:00:00" })] }], now);
    const v = [...m.values()][0];
    assert.strictEqual(v.ready, 1); assert.strictEqual(v.blocked, 1); assert.strictEqual(v.done, 1); assert.strictEqual(v.donePrev, 1); assert.strictEqual(v.readyItems[0].title, "Ta");
  });
  console.log("rosterTasks.test.js: " + n + " groups passed");
})().catch((e) => { console.error(e); process.exit(1); });
