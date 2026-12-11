"use strict";
// Reads stall-watch.jsonl (src/stallWatch.js) and prints, for the last N hours: how many freezes, how long, and what was running.
//   node tools/stall-summary.js [hours=24] [path-to-stall-watch.jsonl]
// Default file: %APPDATA%\agent-desktop\stall-watch.jsonl (and its .old copy).
const fs = require("fs"), path = require("path"), os = require("os");
const hours = Number(process.argv[2]) || 24;
const file = process.argv[3] || path.join(process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming"), "agent-desktop", "stall-watch.jsonl");
const since = Date.now() - hours * 3600 * 1000;
const rows = [];
for (const f of [file + ".old", file]) {
  let text = "";
  try { text = fs.readFileSync(f, "utf-8"); } catch (e) { continue; }
  for (const line of text.split("\n")) {
    if (!line) continue;
    try { const o = JSON.parse(line); if (new Date(o.t).getTime() >= since) rows.push(o); } catch (e) { /* half-written line */ }
  }
}
const stalls = rows.filter((r) => r.kind === "stall"), page = rows.filter((r) => r.kind === "renderer");
const sum = (a) => a.reduce((n, r) => n + (r.ms || 0), 0);
const bucket = (lo, hi) => stalls.filter((r) => r.ms >= lo && r.ms < hi).length;
console.log(`${file}\nlast ${hours} h: ${stalls.length} main-thread freezes, ${(sum(stalls) / 1000).toFixed(1)} s in total; ${page.length} page freezes, ${(sum(page) / 1000).toFixed(1)} s`);
console.log(`  0.5-1 s: ${bucket(0, 1000)}   1-2 s: ${bucket(1000, 2000)}   2-5 s: ${bucket(2000, 5000)}   5 s and more ("Not Responding"): ${bucket(5000, Infinity)}`);
console.log(`  whole process paused (worker late too, 500 ms+): ${stalls.filter((r) => r.workerLateMs >= 500).length}`);
const by = new Map();
for (const r of stalls) {
  const key = r.during || (r.mark ? "mark: " + r.mark : r.sync ? "sync: " + r.sync.split(" ")[0] : r.last && r.last.agoMs < r.ms + 1000 ? "(after) " + r.last.label : "(no label)");
  const b = by.get(key) || { n: 0, ms: 0, worst: 0 };
  b.n++; b.ms += r.ms; if (r.ms > b.worst) b.worst = r.ms;
  by.set(key, b);
}
console.log("\nwhat was running                                              count   total s   worst ms");
for (const [k, b] of [...by.entries()].sort((a, b2) => b2[1].ms - a[1].ms).slice(0, 25)) {
  console.log(`  ${k.slice(0, 58).padEnd(58)} ${String(b.n).padStart(6)} ${(b.ms / 1000).toFixed(1).padStart(9)} ${String(b.worst).padStart(10)}`);
}
const worst = [...stalls].sort((a, b) => b.ms - a.ms).slice(0, 10);
if (worst.length) console.log("\nlongest:");
for (const r of worst) console.log(`  ${r.t}  ${String(r.ms).padStart(6)} ms  ${r.during || (r.mark ? "mark: " + r.mark : "(no label)")}${r.sync ? "  sync: " + r.sync.slice(0, 80) : ""}  ptys=${r.ctx && r.ctx.ptys}`);
