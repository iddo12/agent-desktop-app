// v1.194.9: listCleared() keeps its scan of open_questions\answered while that folder's mtime is unchanged (rescan at least every
// CLEARED_RESCAN_MS); the 7-day window is applied on every call; undoCleared resets the cache. Offline, temp folder only.
"use strict";
const assert = require("assert"), fs = require("fs"), os = require("os"), path = require("path");
const da = require("../src/dockAsks");
let n = 0; const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepStrictEqual(a, b, m); n++; };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);   // folder mtime granularity on some file systems

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dock-cleared-")), ans = path.join(dir, "answered");
(async () => {
try {
  eq((await da.listCleared(dir, Date.now())), [], "no answered folder: empty list");
  fs.mkdirSync(ans);
  const put = (id, extra) => fs.writeFileSync(path.join(ans, id + ".json"), JSON.stringify(Object.assign({ id, agent: "Security", question: "q " + id, resolved_by: "auto-sweep", auto_reason: "r", auto_at: "x" }, extra || {})));
  da.resetClearedCache();

  // add / sealed / remove are seen at once (they change the folder's mtime)
  put("20261211-080000-aaaa");
  eq((await da.listCleared(dir, Date.now())).map((r) => r.id), ["20261211-080000-aaaa"], "one cleared ask");
  sleep(1100);
  put("20261211-080001-bbbb");
  eq((await da.listCleared(dir, Date.now())).length, 2, "added file seen at once");
  sleep(1100);
  put("20261211-080002-cccc", { seal: { x: 1 } });
  put("20261211-080003-dddd", { resolved_by: "owner" });
  eq((await da.listCleared(dir, Date.now())).map((r) => r.id).sort(), ["20261211-080000-aaaa", "20261211-080001-bbbb"], "sealed and non-sweep asks never listed");
  sleep(1100);
  fs.unlinkSync(path.join(ans, "20261211-080000-aaaa.json"));
  eq((await da.listCleared(dir, Date.now())).map((r) => r.id), ["20261211-080001-bbbb"], "removed file gone at once");

  // warm call: same output, row shape has no internal fields
  const t0 = Date.now(), cold = (await da.listCleared(dir, t0)), warm = (await da.listCleared(dir, t0 + 1000));
  eq(warm, cold, "warm call returns the same output");
  eq(Object.keys(warm[0]).sort(), ["agent", "at", "id", "question", "reason"], "no _m leaks out of the cache");

  // the cache really is used: an in-place edit with the folder mtime held still is not seen until the rescan interval
  const fixed = Math.floor(Date.now() / 1000) - 60;     // whole seconds: set exactly, so the folder mtime matches before and after
  fs.utimesSync(ans, fixed, fixed); da.resetClearedCache();
  eq((await da.listCleared(dir, t0)).length, 1, "cache primed");
  put("20261211-080001-bbbb", { seal: { y: 2 } });
  fs.utimesSync(ans, fixed, fixed);
  eq((await da.listCleared(dir, t0 + 2000)).length, 1, "in-place edit not seen while the cache holds");
  eq((await da.listCleared(dir, t0 + da.CLEARED_RESCAN_MS + 1)).length, 0, "rescan after CLEARED_RESCAN_MS picks up the edit");

  // 7-day window applied from the cache (no rescan needed)
  put("20261211-080001-bbbb");
  da.resetClearedCache();
  const t1 = Date.now();
  eq((await da.listCleared(dir, t1)).length, 1);
  eq((await da.listCleared(dir, t1 + da.CLEARED_MS + 60000)).length, 0, "7-day window applied on a cached call");

  // undo restores the ask and resets the cache, so the list drops it at once
  eq((await da.listCleared(dir, t1)).length, 1, "listed again before undo");
  const r = da.undoCleared(dir, "20261211-080001-bbbb", t1);
  ok(r.ok, "undo ok");
  ok(fs.existsSync(path.join(dir, "20261211-080001-bbbb.json")), "restored to the open folder");
  eq((await da.listCleared(dir, t1 + 10)).length, 0, "list drops the restored ask after undo");
  ok(!da.undoCleared(dir, "20261211-080002-cccc", t1).ok, "a sealed ask cannot be restored");

  // QA LOW-1: a REFUSED undo also drops the cache. Sealed in place after the scan (folder mtime unchanged): still shown from cache, then refused, then gone at once.
  put("20261211-080003-eeee");
  da.resetClearedCache();
  const t2 = Date.now();
  ok((await da.listCleared(dir, t2)).some((x) => x.id === "20261211-080003-eeee"), "eeee listed");
  put("20261211-080003-eeee", { seal: { v: 1 } });   // in-place write: the folder mtime does not change
  ok((await da.listCleared(dir, t2 + 10)).some((x) => x.id === "20261211-080003-eeee"), "in-place seal hidden by the cache before undo");
  ok(!da.undoCleared(dir, "20261211-080003-eeee", t2 + 20).ok, "undo of an ask sealed since the scan is refused");
  ok(!(await da.listCleared(dir, t2 + 30)).some((x) => x.id === "20261211-080003-eeee"), "refused undo drops the row at once (LOW-1)");
  const same = async () => { eq(await da.readAllAsync(dir), da.readAll(dir), "readAllAsync gives what readAll gives"); };
  fs.writeFileSync(path.join(dir, "20261211-090000-ffff.json"), "{half written");
  await same();
  eq(await da.readAllAsync(path.join(dir, "nope")), [], "missing folder: empty");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
  da.resetClearedCache();
}
console.log("dockAsksClearedCache: " + n + " checks passed");
})().catch((e) => { console.error(e); process.exit(1); });
