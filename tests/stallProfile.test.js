// A real freeze in a real process must end up in the log with the guilty function's name.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const stallProfile = require("../src/stallProfile");

const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stallprof-")), "p.jsonl");
const stop = stallProfile.start({ logPath: log, version: "test" });
assert.ok(stop, "profiler starts");

function guiltyBusyLoop() { const end = Date.now() + 1200; let n = 0; while (Date.now() < end) n += Math.sqrt(n + 1); return n; }

setTimeout(guiltyBusyLoop, 500);
setTimeout(() => {
  stop();
  const rows = fs.readFileSync(log, "utf-8").trim().split("\n").map(JSON.parse);
  const hit = rows.find((r) => r.ms >= 800);
  assert.ok(hit, "the freeze is recorded");
  assert.ok(hit.top.some((f) => f.fn.startsWith("guiltyBusyLoop ")), "the function is named: " + JSON.stringify(hit.top));
  assert.deepStrictEqual(stallProfile.summarize({ nodes: [], samples: [], timeDeltas: [] }, 1000), []);
  fs.rmSync(path.dirname(log), { recursive: true, force: true });
  console.log("stallProfile ok");
}, 2500);
