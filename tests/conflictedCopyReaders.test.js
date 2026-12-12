// node tests/conflictedCopyReaders.test.js - every shared_reports reader skips Dropbox "conflicted copy" files (2026-11-30).
"use strict";
const assert = require("assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { isSyncConflictCopy } = require("../src/syncConflict");
const recs = require("../src/recommendations/service");
const research = require("../src/research/service");
const thyra = require("../src/thyraTabs");

const CONFLICT = "Security (DESKTOP-X's conflicted copy 2026-11-11).json";
let n = 0;
const ok = (name) => { n++; console.log("ok   " + name); };

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "conflict-readers-"));
  try {
    assert.strictEqual(isSyncConflictCopy(CONFLICT), true);
    assert.strictEqual(isSyncConflictCopy("Optimization (Conflicted Copy 2026-11-12).json"), true);
    assert.strictEqual(isSyncConflictCopy("Security.json"), false);
    assert.strictEqual(isSyncConflictCopy(null), false);
    ok("helper: matches Dropbox conflicted-copy names in any case, not real names or null");

    assert.strictEqual(thyra.isConflict(CONFLICT), true);
    assert.strictEqual(thyra.isConflict("x.json.tmp"), true);
    assert.strictEqual(thyra.isConflict("Security.json"), false);
    ok("thyraTabs.isConflict uses the helper and still skips lock/tmp/bak");

    const rec = path.join(root, "rec"), coo = path.join(root, "coo"), wk = path.join(rec, "2026-W47");
    fs.mkdirSync(wk, { recursive: true }); fs.mkdirSync(coo, { recursive: true });
    const item = (id) => ({ id, title: "T " + id, why: "w" });
    fs.writeFileSync(path.join(wk, "Security.json"), JSON.stringify({ headline: "real", items: [item("a")] }));
    fs.writeFileSync(path.join(wk, CONFLICT), JSON.stringify({ headline: "stale", items: [item("b")] }));
    const r = await recs.createService({ recDir: rec, cooDir: coo }).load();
    const agents = (r.weeks[0].agents || []).map((a) => a.agent);
    assert.deepStrictEqual(agents, ["Security"], "recommendations: " + agents);
    ok("recommendations: the conflicted copy is not listed as an agent");

    const rd = path.join(root, "research"), rw = path.join(rd, "2026-W47");
    fs.mkdirSync(rw, { recursive: true });
    fs.writeFileSync(path.join(rw, "Security.json"), JSON.stringify({ agent: "Security", summary: "real", findings: [] }));
    fs.writeFileSync(path.join(rw, CONFLICT), JSON.stringify({ agent: "Security", summary: "stale", findings: [] }));
    const rr = research.createService({ researchDir: rd }).load();
    const summaries = (rr.digests || []).map((d) => d.summary);
    assert.deepStrictEqual(summaries, ["real"], "research: " + summaries);
    ok("research: the conflicted copy digest is not read");
    const tr = path.join(root, "shared_reports"), td = path.join(tr, "tasks");
    fs.mkdirSync(td, { recursive: true });
    fs.writeFileSync(path.join(td, "Security.json"), JSON.stringify({ agent: "Security", tasks: [] }));
    fs.writeFileSync(path.join(td, CONFLICT), JSON.stringify({ agent: "Security", tasks: [] }));
    const h = {}, wc = { mainFrame: {}, send() {} };
    require("../src/tasklist/main-tasklist").init({ ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => ({ webContents: wc, isDestroyed: () => false }),
      cfg: (k) => (k === "sharedReports" ? tr : null), run: async () => ({ ok: false }), now: () => new Date().toISOString(), watch: () => ({ close() {}, on() {} }) });
    const tl = await h["tasklist-load"]({ sender: wc, senderFrame: wc.mainFrame }, {});
    const tlAgents = (tl.agents || []).map((a) => a.agent);
    assert.deepStrictEqual(tlAgents, ["Security"], "tasklist: " + JSON.stringify(tl));
    ok("tasklist: the conflicted copy is not listed as an agent");

    const Module = require("module"), realLoad = Module._load;
    Module._load = function (req) { if (req === "electron") return { shell: {}, clipboard: {}, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) } }; return realLoad.apply(this, arguments); };
    const registry = require("../src/registry");
    Module._load = realLoad;
    const reg = path.join(root, "shared_registry"); fs.mkdirSync(reg);
    fs.writeFileSync(path.join(reg, "doc.json"), JSON.stringify({ id: "doc", type: "document", title: "real", updatedAt: "2026-10-01" }));
    fs.writeFileSync(path.join(reg, "doc (DESKTOP-X's conflicted copy 2026-11-11).json"), JSON.stringify({ id: "doc2", type: "document", title: "stale", updatedAt: "2026-10-01" }));
    const ids = registry.listRegistryRaw(root).map((e) => e.id);
    assert.deepStrictEqual(ids, ["doc"], "registry: " + ids);
    ok("registry: the conflicted copy entry is not listed");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
  console.log("conflictedCopyReaders: " + n + "/6 passed");
})().catch((e) => { console.error("FAIL", e.message); process.exit(1); });
