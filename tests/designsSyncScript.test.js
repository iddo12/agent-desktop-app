// node tests/designsSyncScript.test.js - the shared pull script (sync_designs_with_partner.py) against temp folders only.
// Needs DESIGNS_SYNC_SCRIPT (full path of the script) and Python on PATH (or PYTHON_EXE); without them the checks are skipped, not failed.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert"), cp = require("child_process");
const F = require("../src/designsFilter");
const script = process.env.DESIGNS_SYNC_SCRIPT, py = process.env.PYTHON_EXE || "python";
if (!script || !fs.existsSync(script)) { console.log("skipped: set DESIGNS_SYNC_SCRIPT"); process.exit(0); }
let n = 0, fails = 0;
const t = (name, fn) => { n++; try { fn(); console.log("ok   " + name); } catch (e) { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dsync-"));
const run = (ex, lib) => cp.spawnSync(py, ["-I", script, "pull", "--exchange", ex], { encoding: "utf8", env: Object.assign({}, process.env, { STYLE_LIBRARY_DIR: lib }), windowsHide: true });
const mkEx = (name) => { const ex = path.join(tmp, name, "ex"), lib = path.join(tmp, name, "lib"); fs.mkdirSync(path.join(ex, "from_Merav"), { recursive: true }); fs.mkdirSync(lib, { recursive: true }); return { ex, lib, src: path.join(ex, "from_Merav") }; };
const slide = (e, n, b) => fs.writeFileSync(path.join(e.src, n), Buffer.from(b));
const card = (e, f, slides) => fs.writeFileSync(path.join(e.src, f), JSON.stringify({ name: f, type: "carousel", slides }));
const prevs = (e) => path.join(e.lib, "partner", "previews");

t("script and AD accept and refuse the same slide names (Hebrew, underscore, comma, ampersand ok; separators and colon refused)", () => {
  const e2 = mkEx("parity2"); const good = ["שקף 1.png", "_cover.png", "a, b & c.webp", "x(1).jpg", "é1.png"];
  good.forEach((nm, i) => { slide(e2, nm, "xx"); card(e2, "g" + i + ".json", [nm]); assert.ok(F.isSafeSlideName(nm)); });
  const r2 = run(e2.ex, e2.lib); assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr); assert.ok(/pull: 5 design/.test(r2.stdout), r2.stdout);
  const bad = ["a/b.png", "a\\b.png", "C:a.png", "a:b.png", "a..b.png", ".h.png", ",a.png", "a.gif", "a‮b.png"];
  const e3 = mkEx("parity3"); bad.forEach((nm, i) => { card(e3, "b" + i + ".json", [nm]); assert.ok(!F.isSafeSlideName(nm), nm); });
  const r3 = run(e3.ex, e3.lib); assert.strictEqual(r3.status, 1); assert.ok(/pull: 0 design/.test(r3.stdout), r3.stdout);
});
t("one bad entry: the others still sync and the script prints the pull line with the problems (exit 1 stays for the command line)", () => {
  const e = mkEx("partial"); slide(e, "ok.png", "AAAA"); card(e, "good.json", ["ok.png"]); card(e, "evil.json", ["../x.png"]);
  const r = run(e.ex, e.lib); assert.strictEqual(r.status, 1);
  assert.ok(/pull: 1 design\(s\) from Merav \(1 new\); problems: evil\.json/.test(r.stdout), r.stdout);
});
t("two slides of equal size swapped are recopied by content (no duplicated slide)", () => {
  const e = mkEx("swap"); slide(e, "a.png", "AAAA"); slide(e, "b.png", "BBBB"); card(e, "c.json", ["a.png", "b.png"]);
  assert.strictEqual(run(e.ex, e.lib).status, 0);
  assert.strictEqual(fs.readFileSync(path.join(prevs(e), "M-1_s1.png"), "utf8"), "AAAA"); assert.strictEqual(fs.readFileSync(path.join(prevs(e), "M-1_s2.png"), "utf8"), "BBBB");
  card(e, "c.json", ["b.png", "a.png"]);
  const old = new Date(Date.now() - 3600e3); fs.utimesSync(path.join(e.src, "a.png"), old, old); fs.utimesSync(path.join(e.src, "b.png"), old, old);   // older mtime would fool a size+mtime check
  assert.strictEqual(run(e.ex, e.lib).status, 0);
  assert.strictEqual(fs.readFileSync(path.join(prevs(e), "M-1_s1.png"), "utf8"), "BBBB"); assert.strictEqual(fs.readFileSync(path.join(prevs(e), "M-1_s2.png"), "utf8"), "AAAA");
  slide(e, "a.png", "CCCC"); fs.utimesSync(path.join(e.src, "a.png"), old, old);
  assert.strictEqual(run(e.ex, e.lib).status, 0);
  assert.strictEqual(fs.readFileSync(path.join(prevs(e), "M-1_s2.png"), "utf8"), "CCCC", "same size, older mtime, new content is still copied");
});

fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${n - fails}/${n} passed`);
process.exit(fails ? 1 : 0);
