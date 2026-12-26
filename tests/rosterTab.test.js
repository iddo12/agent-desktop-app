// Roster tab wiring (v1.216.0): every piece is connected, and the renderer files never use innerHTML.
"use strict";
const assert = require("assert"), fs = require("fs"), path = require("path");
const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");
const P = (...p) => fs.existsSync(path.join(__dirname, "..", "src", ...p));
let n = 0; const t = (name, fn) => { fn(); n++; };

t("wiring", () => {
  assert.ok(R("renderer", "viewmanager.js").includes("roster-open") && R("renderer", "viewmanager.js").includes(".roster-nav"));
  const pre = R("preload.js");
  for (const ch of ["roster-status", "roster-set", "roster-view", "roster-note"]) assert.ok(pre.includes(ch), "preload " + ch);
  assert.ok(R("main.js").includes('require("./rosterSwitch").register('));
  const idx = R("renderer", "index.html");
  assert.ok(idx.includes("roster-nav.js") && idx.includes("styles-roster-nav.css"));
  assert.ok(R("renderer", "roster-nav.js").includes("roster.js") && R("renderer", "roster-nav.js").includes("styles-roster.css"));
  assert.ok(R("renderer", "roster.js").includes("window.rosterView"));
  for (const f of ["roster.js", "roster-nav.js", "styles-roster.css", "styles-roster-nav.css"]) assert.ok(P("renderer", f), f);
});
t("textContent only, no polling", () => {
  for (const f of ["roster.js", "roster-nav.js"]) {
    const s = R("renderer", f);
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(s), f + ": textContent only");
    assert.ok(!/setInterval/.test(s), f + ": no polling");
  }
});
t("the note goes through main, not typed raw by the renderer", () => {
  const s = R("renderer", "roster.js");
  assert.ok(s.includes("api.note(") && !/queueSendToAgent|sendToAgent/.test(s));
  assert.ok(R("rosterSwitch.js").includes("buildNote(") && R("rosterSwitch.js").includes("SEAL_LINE"));
});
t("package.json runs both roster tests", () => {
  const pk = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));
  assert.ok(pk.scripts.test.includes("rosterSwitch.test.js") && pk.scripts.test.includes("rosterTab.test.js"));
});
console.log("rosterTab.test.js: " + n + " groups passed");
