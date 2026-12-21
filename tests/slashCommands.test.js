// v1.203.0: slash commands in the chat box - list, filter, classify, words, wiring.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const S = require("../src/slashCommands");
const root = path.join(__dirname, "..");

// the eleven commands asked for, each with a plain description in both languages
const names = S.COMMANDS.map((c) => c.name).sort();
assert.deepStrictEqual(names, ["/clear", "/compact", "/config", "/context", "/cost", "/help", "/mcp", "/model", "/permissions", "/resume", "/status"]);
for (const c of S.COMMANDS) { assert(c.en.length > 5 && c.he.length > 5, c.name); assert(["interactive", "text", "dangerous"].includes(c.kind), c.name); }

// filter
assert.strictEqual(S.filter("hello").length, 0);
assert.strictEqual(S.filter("").length, 0);
assert.strictEqual(S.filter("/").length, S.COMMANDS.length);
assert.deepStrictEqual(S.filter("/m").slice(0, 2).map((c) => c.name), ["/mcp", "/model"]);
assert.strictEqual(S.filter("/mc")[0].name, "/mcp");
assert.strictEqual(S.filter("/CLE")[0].name, "/clear");
assert.strictEqual(S.filter("/zzz").length, 0);
assert.strictEqual(S.filter("/mcp ").length, 0, "after a space the list closes");
assert.strictEqual(S.filter("/etc/hosts").length, 0);
assert.strictEqual(S.filter("a /mcp").length, 0);
// prefix matches come before contains-matches
assert(S.filter("/o").every((c) => c.name.includes("o")));

// classify
assert.strictEqual(S.classify("hello"), null);
assert.strictEqual(S.classify("/etc/hosts"), null);
assert.strictEqual(S.classify("/unknown"), null);
assert.strictEqual(S.classify("please run /clear"), null);
assert.deepStrictEqual(S.classify("/mcp"), { kind: "interactive", name: "/mcp" });
assert.deepStrictEqual(S.classify("  /MCP  "), { kind: "interactive", name: "/mcp" });
for (const n of ["/config", "/permissions", "/model", "/resume", "/help"]) assert.strictEqual(S.classify(n).kind, "interactive", n);
for (const n of ["/context", "/cost", "/status", "/compact"]) assert.strictEqual(S.classify(n).kind, "text", n);
assert.strictEqual(S.classify("/model opus").kind, "text", "with an argument no menu opens");
assert.strictEqual(S.classify("/compact keep the code").kind, "text");
assert.deepStrictEqual(S.classify("/clear"), { kind: "dangerous", name: "/clear" });
assert.deepStrictEqual(S.classify("/reset"), { kind: "dangerous", name: "/clear" });
assert.strictEqual(S.classify("/clear now").kind, "dangerous");
assert.strictEqual(S.classify("/clear\nsecond line"), null, "multi-line text is a normal message");
assert(S.needsConfirm("/clear") && S.needsConfirm("/reset") && !S.needsConfirm("/mcp") && !S.needsConfirm("clear"));
assert(S.needsConfirm("/clear\nsecond line") && S.needsConfirm("/new\r\nx") && !S.needsConfirm("hello\n/clear"), "multi-line /clear still asks for confirm");
assert(S.opensTerminalMenu("/mcp") && !S.opensTerminalMenu("/cost") && !S.opensTerminalMenu("/model opus"));

// keyboard
assert.strictEqual(S.moveSelection(0, 3, "ArrowDown"), 1);
assert.strictEqual(S.moveSelection(2, 3, "ArrowDown"), 0);
assert.strictEqual(S.moveSelection(0, 3, "ArrowUp"), 2);
assert.strictEqual(S.moveSelection(0, 0, "ArrowDown"), 0);

// words: both languages carry every key, and the confirm text is the one Iddo asked for
for (const k of Object.keys(S.STR.en)) assert(S.STR.he[k], "he missing " + k);
assert.strictEqual(S.strings("en").confirmText, "This kills running helper agents and loses their reports. Continue?");
assert.strictEqual(S.strings("en").terminalNote, "This opens a menu in the terminal tab.");
assert.strictEqual(S.strings("xx").cancel, "Cancel");

// wiring: script order in index.html, hooks in the renderer, normal send untouched, Cancel is the default button
const html = fs.readFileSync(path.join(root, "src/renderer/index.html"), "utf8");
const a = html.indexOf('src="../slashCommands.js"'), b = html.indexOf('src="slash-ui.js"');
assert(a > 0 && b > a, "slashCommands.js loads before slash-ui.js");
const rend = fs.readFileSync(path.join(root, "src/renderer/renderer.js"), "utf8");
assert(rend.includes("window.slashUi") && rend.includes("needsConfirm"), "renderer calls the slash hooks");
const ui = fs.readFileSync(path.join(root, "src/renderer/slash-ui.js"), "utf8");
assert(/cancelBtn\.focus\(\)/.test(ui), "Cancel has focus in the confirm dialog");
assert(/Escape/.test(ui));
console.log("slashCommands.test.js OK");
