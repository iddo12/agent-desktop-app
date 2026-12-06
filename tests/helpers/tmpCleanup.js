// require("./helpers/tmpCleanup") BEFORE any temp folder is made: every folder that fs.mkdtempSync creates under the
// OS temp folder in this test process is removed when the process ends (pass or fail through process.exit).
// track(p) adds any other temp file the test creates by name. Nothing outside the OS temp folder is ever removed.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path");
const mkdtempSync = fs.mkdtempSync, rmSync = fs.rmSync;
const norm = (p) => { const r = path.resolve(String(p)); return process.platform === "win32" ? r.toLowerCase() : r; };
const roots = [os.tmpdir()];
try { roots.push(fs.realpathSync.native(os.tmpdir())); } catch (e) { /* the plain path is enough */ }
if (process.env.LOCALAPPDATA) roots.push(path.join(process.env.LOCALAPPDATA, "Temp"));
const inTemp = (p) => roots.some((r) => norm(p).startsWith(norm(r) + path.sep));
const made = new Set();
const track = (p) => { if (inTemp(p)) made.add(path.resolve(String(p))); return p; };

fs.mkdtempSync = function (...a) { return track(mkdtempSync.apply(this, a)); };

process.on("exit", () => {
  for (const p of made) {
    try { rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }); }
    catch (e) { console.log("temp not removed: " + p + " " + e.message); }
  }
});

module.exports = { track };
