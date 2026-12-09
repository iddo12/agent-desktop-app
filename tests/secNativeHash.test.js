// node tests/secNativeHash.test.js - the hash pinned in src/foregroundProbe.js must equal the real SecNative.dll and its .sha256 record.
// A forgotten update after rebuilding the DLL would silently fall back to Add-Type (random temp DLLs, Defender noise).
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const FP = require("../src/foregroundProbe");
const dir = FP.secNativeDir();
const dll = path.join(dir, "SecNative.dll");
if (!fs.existsSync(dll)) { console.log("skip: SecNative.dll not found at " + dir); process.exit(0); }
const real = crypto.createHash("sha256").update(fs.readFileSync(dll)).digest("hex").toUpperCase();
const m = /SECNATIVE_SHA256 = "([0-9A-F]{64})"/.exec(fs.readFileSync(path.join(__dirname, "..", "src", "foregroundProbe.js"), "utf8"));
assert.ok(m, "constant not found");
assert.strictEqual(m[1], real, "pinned hash in foregroundProbe.js differs from SecNative.dll: update the constant");
assert.strictEqual(fs.readFileSync(path.join(dir, "SecNative.sha256"), "utf8").trim().toUpperCase(), real, "SecNative.sha256 differs from the DLL");
console.log("ok   SecNative.dll hash matches the pinned constant and SecNative.sha256");
