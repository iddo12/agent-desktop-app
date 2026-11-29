// node tests/financeBlur.test.js - v1.175.0 My Finance privacy mode: amounts and names blurred until clicked (static guards;
// the live behaviour is checked in the sandbox smoke). The JS list of blurred items and the CSS rule must stay the same list.
"use strict";
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const R = path.join(__dirname, "..", "src", "renderer");
const js = fs.readFileSync(path.join(R, "finance.js"), "utf8");
const css = fs.readFileSync(path.join(R, "styles-finance.css"), "utf8");
const pages = fs.readFileSync(path.join(R, "finance-pages.js"), "utf8");
let n = 0, fails = 0;
function t(name, fn) { n++; try { fn(); } catch (e) { fails++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } }
const list = (s) => s.split(",").map((x) => x.trim()).filter(Boolean).sort();
const sens = () => list(/const SENS = "([^"]+)"/.exec(js)[1]);
const fnBody = (head) => { const i = js.indexOf(head); assert.ok(i >= 0, "missing " + head); return js.slice(i, js.indexOf("\n  }", i) + 4); };

t("SENS in finance.js == the blurred list in the CSS (both rules)", () => {
  const rules = [...css.matchAll(/#finance-view\.mf-private \.mf-body :is\(([^)]+)\)/g)].map((m) => list(m[1])).filter((r) => r.length > 3);   // the 3-item rule is the stronger blur on big numbers
  assert.ok(rules.length >= 1);
  for (const r of rules) assert.deepStrictEqual(r, sens());
});
t("covers every value and name class the renderers write", () => {
  for (const c of ["td", ".mf-tile-n", ".mf-tile-s", ".mf-trend", ".mf-tile-val", ".mf-st", ".mf-big", ".mf-bar-v", ".mf-col-net", ".mf-cbar-v", ".mf-cbar-prev", ".mf-acc-nm", ".mf-acc-n", ".mf-pill", ".mf-rc-b", ".mf-rc-n", ".mf-per-amt", ".mf-hchart"]) assert.ok(sens().includes(c), c);
  assert.ok(/"mf-per-amt", label \+ " \(" \+ periodWord\(r\.period\) \+ "\): received "/.test(pages), "income received line tagged");
  for (const cls of ["mf-tile-n", "mf-bar-v", "mf-col-net", "mf-cbar-v", "mf-acc-n", "mf-rc-n", "mf-pill"]) assert.ok(js.includes('"' + cls) || js.includes(" " + cls + '"'), cls + " still written");
});
t("blur rule: filter blur, no text selection; shown items unblurred", () => {
  assert.ok(/:is\([^)]+\) \{ filter: blur\(6px\); user-select: none;/.test(css));
  assert.ok(/#finance-view\.mf-private \.mf-body \.mf-shown \{ filter: none;/.test(css));
});
t("private by default and turned back on at open, close, tab change, go, show-lines", () => {
  assert.ok(/\n  view\.classList\.add\("mf-private"\);/.test(js), "on at load");
  assert.ok(/privacyOn\(\);/.test(fnBody("function openView()")), "openView");
  assert.ok(/privacyOn\(\);/.test(fnBody("function close()")), "close");
  assert.ok(/S\.onTab = \(id\) => \{\s+if \(S\.tab === id\) return;\s+privacyOn\(\);/.test(js), "onTab");
  assert.ok(/if \(!FTABS\[tab\]\) \{ S\.onTab\(tab\); return; \}\s+privacyOn\(\);/.test(js), "go");
  assert.ok(/S\.onShowTx = \(q\) => \{ privacyOn\(\);/.test(js), "onShowTx");
});
t("click and Enter/Space reveal in the capture phase and swallow the first activation", () => {
  assert.ok(js.includes('bodyHost.addEventListener("click", onPrivacyHit, true)'));
  assert.ok(js.includes('bodyHost.addEventListener("keydown", onPrivacyHit, true)'));
  const b = fnBody("function onPrivacyHit(e)");
  assert.ok(/e\.preventDefault\(\); e\.stopPropagation\(\);/.test(b));
  assert.ok(/e\.key !== "Enter" && e\.key !== " "/.test(b));
});
t("timers: one item 30 s, reveal all 60 s, all cleared by privacyOn", () => {
  assert.ok(/const ONE_MS = 30000, ALL_MS = 60000;/.test(js));
  const p = fnBody("function privacyOn()");
  assert.ok(p.includes("clearTimeout(revealAllTimer)") && p.includes("for (const x of oneTimers) clearTimeout(x)") && p.includes('querySelectorAll(".mf-shown")'));
  assert.ok(/function revealAll\(\) \{ view\.classList\.remove\("mf-private"\); clearTimeout\(revealAllTimer\); revealAllTimer = setTimeout/.test(js));
});
t("header has the Reveal all button and its label follows the state", () => {
  assert.ok(js.includes('"mf-btn mf-reveal", () => S.onReveal()'));
  assert.ok(js.includes("headHost.appendChild(renderHeader(S)); syncRevealBtn();"));
  assert.ok(/S\.onReveal = \(\) => \(isPrivate\(\) \? revealAll\(\) : privacyOn\(\)\);/.test(js));
});
t("chain stays inside the body (never blurs or swallows clicks outside it)", () => {
  assert.ok(/n && bodyHost\.contains\(n\)/.test(fnBody("function blurredChain(target)")));
});
t("review fix: no money in an untagged note or heading, no amount in a bar tooltip while private", () => {
  for (const [f, src] of [["finance.js", js], ["finance-pages.js", pages]]) {
    src.split(/\r?\n/).forEach((line, i) => {
      if (/el\("(p|h3|div)", "mf-note"[,)]/.test(line) && !line.includes("mf-per-amt") && /\b(grp|nis|nis2|sgn)\(/.test(line)) throw new Error(f + ":" + (i + 1) + " money in an untagged mf-note");
      if (/card\("[^"]*" \+ grp\(/.test(line) || /homeCard\("[^"]*" \+ grp\(/.test(line)) throw new Error(f + ":" + (i + 1) + " money in a card heading");
    });
  }
  assert.ok(js.includes('bar.title = isPrivate() ? "Click the number above the bar to see it"'));
  for (const c of [".mf-name", ".mf-cbar-p"]) assert.ok(sens().includes(c), c);
  assert.ok(/:is\(\.mf-tile-n, \.mf-acc-n, \.mf-big\):not\(\.mf-shown\) \{ filter: blur\(\.35em\); \}/.test(css), "bigger blur on big numbers");
});
console.log((n - fails) + "/" + n + " financeBlur tests passed");
if (fails) process.exit(1);
