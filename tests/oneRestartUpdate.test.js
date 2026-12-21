// node tests/oneRestartUpdate.test.js - v1.204.0 one-click update: the pure CLI-update decision and the
// "a CLI failure never blocks the app update" rule. All deps injected: no npm, no Electron, no network.
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { decideCliUpdate, updateCliAlongsideApp, updateCliAtStart } = require("../src/oneRestartUpdate");

const newer = (a, b) => {
  const x = a.split(".").map(Number), y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) { if (x[i] !== y[i]) return x[i] > y[i]; }
  return false;
};
const base = { testMode: false, platform: "win32", installed: "2.1.0", latest: "2.2.0", isVersionNewer: newer };
const mk = (over) => {
  const calls = { install: 0, logs: [] };
  const deps = {
    testMode: false, platform: "win32", isVersionNewer: newer,
    getInstalled: () => "2.1.0", getLatest: async () => "2.2.0",
    installCli: async () => { calls.install++; return "2.2.0"; },
    log: (l) => calls.logs.push(l), progress: () => {}, ...over,
  };
  return { deps, calls };
};
let n = 0;
async function t(name, fn) { await fn(); n++; }

(async () => {
  await t("newer CLI -> update", () => assert.deepStrictEqual(decideCliUpdate(base).update, true));
  await t("same version -> no", () => assert.strictEqual(decideCliUpdate({ ...base, latest: "2.1.0" }).update, false));
  await t("older latest -> no", () => assert.strictEqual(decideCliUpdate({ ...base, latest: "2.0.9" }).update, false));
  await t("test mode -> never", () => assert.strictEqual(decideCliUpdate({ ...base, testMode: true }).reason, "test-mode"));
  await t("non-windows -> no", () => assert.strictEqual(decideCliUpdate({ ...base, platform: "linux" }).update, false));
  await t("registry unreachable -> no", () => assert.strictEqual(decideCliUpdate({ ...base, latest: null }).update, false));
  await t("installed unknown -> no", () => assert.strictEqual(decideCliUpdate({ ...base, installed: null }).update, false));

  await t("newer: installs once, returns version", async () => {
    const { deps, calls } = mk();
    const r = await updateCliAlongsideApp(deps);
    assert.deepStrictEqual(r, { attempted: true, version: "2.2.0" });
    assert.strictEqual(calls.install, 1);
  });
  await t("up to date: no install", async () => {
    const { deps, calls } = mk({ getLatest: async () => "2.1.0" });
    const r = await updateCliAlongsideApp(deps);
    assert.strictEqual(r.attempted, false);
    assert.strictEqual(calls.install, 0);
  });
  await t("test mode: no install even if newer", async () => {
    const { deps, calls } = mk({ testMode: true });
    assert.strictEqual((await updateCliAlongsideApp(deps)).attempted, false);
    assert.strictEqual(calls.install, 0);
  });
  await t("install failure does not throw, returns cliError and logs", async () => {
    const { deps, calls } = mk({ installCli: async () => { throw new Error("EPERM boom"); } });
    const r = await updateCliAlongsideApp(deps);
    assert.strictEqual(r.attempted, true);
    assert.strictEqual(r.cliError, "EPERM boom");
    assert.ok(calls.logs.length === 1 && /EPERM boom/.test(calls.logs[0]) && /anyway/.test(calls.logs[0]));
  });
  await t("version check throwing does not throw", async () => {
    const { deps, calls } = mk({ getLatest: async () => { throw new Error("net"); } });
    const r = await updateCliAlongsideApp(deps);
    assert.strictEqual(r.attempted, false);
    assert.strictEqual(calls.install, 0);
  });
  await t("no deps at all does not throw", async () => assert.strictEqual((await updateCliAlongsideApp()).attempted, false));

  // static wiring guards
  const main = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
  await t("main.js: shared helper used by both handlers", () => {
    assert.ok(/async function installPrivateCli\(/.test(main));
    assert.ok(/const version = await installPrivateCli\(\);/.test(main), "manual button uses the helper");
    assert.ok(/installCli: installPrivateCli/.test(main), "app update uses the helper");
  });
  await t("main.js: CLI step runs after apply, before the single relaunch, and not in test mode", () => {
    const i = main.indexOf('ipcMain.handle("app-update-apply"');
    const blk = main.slice(i, main.indexOf('ipcMain.handle("app-update-open-release"'));
    assert.ok(blk.indexOf("appUpdate.apply()") < blk.indexOf("updateCliAlongsideApp"));
    assert.ok(blk.indexOf("updateCliAlongsideApp") < blk.indexOf("relaunchApp"));
    assert.ok(/testMode\.TEST_MODE/.test(blk));
    assert.ok(/cliError/.test(blk));
    assert.strictEqual((blk.match(/relaunchApp/g) || []).length, 1, "exactly one relaunch");
  });
  await t("QA 1b: npm install and --version have timeouts", () => {
    const i = main.indexOf("async function installPrivateCli(");
    const blk = main.slice(i, main.indexOf("ipcMain.handle", i));
    assert.ok(/cwd: dir, timeoutMs: 6 \* 60 \* 1000/.test(blk), "install timeout");
    assert.ok(/\["--version"\], \{ env, timeoutMs/.test(blk), "version timeout");
  });
  await t("QA 2: archive flushed before ptys are killed/cleared", () => {
    const i = main.indexOf("async function installPrivateCli(");
    const blk = main.slice(i, main.indexOf("ptySessions.clear()", i));
    assert.ok(blk.indexOf("syncArchive(agentPath") > -1 && blk.indexOf("syncArchive(agentPath") < blk.indexOf("session.proc.kill()"));
  });
  const ov = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "app-update-overlay.js"), "utf8");
  await t("overlay: shows the combined note and handles cliError", () => {
    assert.ok(/Updating Agent Desktop and Claude Code/.test(ov));
    assert.ok(/r\.cliError/.test(ov));
  });
  // v1.204.2: update at every start
  const mkS = (over) => {
    const calls = { install: 0, live: 0, logs: [] };
    const deps = {
      testMode: false, platform: "win32", isVersionNewer: newer, privateReady: () => true,
      getInstalled: () => "2.1.0", getLatest: async () => "2.2.0", anyLiveAgents: async () => { calls.live++; return false; },
      installCli: async () => { calls.install++; return "2.2.0"; }, log: (l) => calls.logs.push(l), ...over,
    };
    return { deps, calls };
  };
  await t("start: stale private CLI, no live agents -> installs once", async () => {
    const { deps, calls } = mkS();
    assert.deepStrictEqual(await updateCliAtStart(deps), { attempted: true, version: "2.2.0" });
    assert.strictEqual(calls.install, 1);
  });
  await t("start: test mode never installs or even checks", async () => {
    const { deps, calls } = mkS({ testMode: true, getLatest: async () => { throw new Error("must not be called"); } });
    assert.strictEqual((await updateCliAtStart(deps)).reason, "test-mode");
    assert.strictEqual(calls.install, 0);
  });
  await t("start: no private CLI -> skip", async () => {
    const { deps, calls } = mkS({ privateReady: () => false });
    assert.strictEqual((await updateCliAtStart(deps)).reason, "no-private-cli");
    assert.strictEqual(calls.install, 0);
  });
  await t("start: up to date / offline -> no install, live check not made", async () => {
    let r = mkS({ getLatest: async () => "2.1.0" });
    assert.strictEqual((await updateCliAtStart(r.deps)).attempted, false);
    assert.strictEqual(r.calls.install + r.calls.live, 0);
    r = mkS({ getLatest: async () => null });
    assert.strictEqual((await updateCliAtStart(r.deps)).reason, "latest-unknown");
    r = mkS({ getLatest: async () => { throw new Error("offline"); } });
    assert.strictEqual((await updateCliAtStart(r.deps)).reason, "check-failed");
    assert.strictEqual(r.calls.install, 0);
  });
  await t("start: live agents (or the live check failing) -> skipped, retried next start", async () => {
    let r = mkS({ anyLiveAgents: async () => true });
    assert.strictEqual((await updateCliAtStart(r.deps)).reason, "agents-running");
    assert.strictEqual(r.calls.install, 0);
    r = mkS({ anyLiveAgents: async () => { throw new Error("x"); } });
    assert.strictEqual((await updateCliAtStart(r.deps)).reason, "agents-running");
    assert.strictEqual(r.calls.install, 0);
  });
  await t("start: install failure never throws, one attempt, logged, old CLI stays", async () => {
    const c0 = { n: 0 };
    const { deps, calls } = mkS({ installCli: async () => { c0.n++; throw new Error("EPERM"); } });
    const r = await updateCliAtStart(deps);
    assert.strictEqual(r.cliError, "EPERM");
    assert.strictEqual(c0.n, 1);
    assert.ok(calls.logs.some((l) => /old CLI stays/.test(l)));
  });
  await t("start: no deps does not throw", async () => assert.strictEqual((await updateCliAtStart()).attempted, false));
  await t("main.js: start-up hook runs before the first sweep, sweep waits while installing", () => {
    const i = main.indexOf("startupCliUpdate() //");
    assert.ok(i > 0 && i < main.indexOf(".then(() => ensureAllAgentsBackgrounded(startupProgress))"));
    assert.ok(/if \(startupCliUpdating\)/.test(main.slice(main.indexOf("async function ensureAllAgentsBackgrounded("))));
    assert.ok(/testMode: testMode\.TEST_MODE[\s\S]{0,200}privateReady: privateCliReady/.test(main));
  });
  await t("start: interrupted install (needsRepair) reinstalls even when no marker / version looks current", async () => {
    const { deps, calls } = mkS({ privateReady: () => false, needsRepair: () => true });
    const r = await updateCliAtStart(deps);
    assert.strictEqual(r.attempted, true);
    assert.strictEqual(calls.install, 1);
  });
  await t("start: no marker and no repair flag still means no-private-cli", async () => {
    const { deps, calls } = mkS({ privateReady: () => false, needsRepair: () => false });
    assert.strictEqual((await updateCliAtStart(deps)).reason, "no-private-cli");
    assert.strictEqual(calls.install, 0);
  });
  await t("main.js: marker removed before npm, restored only if old CLI still runs; ready needs the launcher; other start paths await the update", () => {
    const inst = main.slice(main.indexOf("async function installPrivateCli"));
    assert.ok(inst.indexOf("privateCliInstallingFlag()") > 0 && inst.indexOf("fs.rmSync(privateCliMarker()") < inst.indexOf("resolveNpmExecutable()"));
    assert.ok(/oldMarker/.test(inst) && /--version/.test(inst));
    assert.ok(/statSync\(privateCliCmd\(\)\)\.size > 0/.test(main));
    assert.ok(/if \(startupCliPromise\) \{[\s\S]{0,300}dispatchBackgroundAgent/.test(main));
    assert.ok(/await startupCliPromise/.test(main));
  });
  await t("main.js: anyLiveAgents returns false when no CLI resolves (broken install must still repair)", () => {
    const i = main.indexOf("anyLiveAgents: async () => {");
    assert.ok(i > 0 && /try \{ shell = resolveClaudeExecutable\(\); \} catch \(e\) \{ return false; \}/.test(main.slice(i, i + 400)));
  });
  console.log(`oneRestartUpdate: ${n} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
