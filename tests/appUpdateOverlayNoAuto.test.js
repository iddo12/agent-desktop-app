// v1.191.3: opening the update window must never arm the automatic restart by itself.
const fs = require("fs");
const path = require("path");
const src = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "app-update-overlay.js"), "utf8");
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.error("FAIL: " + m); } };
ok(/let autoArmed = false;/.test(src), "autoArmed starts false");
ok(/const clear = autoArmed && /.test(src), "countdown only when armed");
ok(/function openOverlay\(\)[\s\S]*?autoArmed = false;/.test(src), "openOverlay resets autoArmed");
ok(/"Restart when idle"/.test(src), "Restart when idle button exists");
ok((src.match(/autoArmed = true/g) || []).length === 1, "only one place sets autoArmed true (the button)");
if (fails) process.exit(1);
console.log("appUpdateOverlayNoAuto: all ok");
