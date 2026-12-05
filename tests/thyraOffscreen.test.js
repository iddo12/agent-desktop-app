// v1.190.1: the THYRA dock must never stay out of reach.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const aw = require("../src/approvalsWindow");
const screens = [{ x: 0, y: 0, width: 2560, height: 1400 }, { x: 0, y: 1440, width: 1920, height: 1040 }, { x: -2560, y: 0, width: 2560, height: 1400 }];
assert.strictEqual(aw.isLost({ x: -21333, y: -21333, width: 158, height: 37 }, screens), true, "parked at -32000 physical");
assert.strictEqual(aw.isLost({ x: -32000, y: -32000, width: 416, height: 825 }, screens), true);
assert.strictEqual(aw.isLost({ x: -5, y: 1437, width: 416, height: 825 }, screens), false, "lower screen");
assert.strictEqual(aw.isLost({ x: 2500, y: 100, width: 416, height: 825 }, screens), false, "60 px still grabbable");
assert.strictEqual(aw.isLost({ x: 2540, y: 100, width: 416, height: 825 }, screens), true, "20 px is not");
assert.strictEqual(aw.isLost({ x: 10, y: 10, width: 200, height: 34 }, screens), false, "collapsed tab");
assert.strictEqual(aw.isLost({ x: -32000, y: -32000, width: 100, height: 100 }, []), false, "no screen list: leave it");
const back = aw.clampBounds({ x: -21333, y: -21333, width: 416, height: 825 }, screens);
assert.strictEqual(aw.isLost(back, screens), false, "fallback lands on a screen");
const main = fs.readFileSync(path.join(__dirname, "..", "src", "main.js"), "utf8");
assert.ok(main.includes("recoverLostApprovalsWindow(w); } } catch"), "timer guard wired");
assert.ok(main.includes("recoverLostApprovalsWindow(approvalsWin)"), "tray / hotkey wired");
console.log("thyraOffscreen: 10 checks passed");
