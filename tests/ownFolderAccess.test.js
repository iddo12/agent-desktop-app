// v1.205.2 (card 07-03): the agent may read its own folder (Read allow rule), Edit of its rules files asks, and nothing else is opened.
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { ensureOwnFolderAccess } = require("../src/ownFolderAccess");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-own-folder-"));
const agent = path.join(root, "Some Agent");
const cwd = path.join(agent, ".claude-session");
const file = path.join(cwd, ".claude", "settings.local.json");
const read = () => JSON.parse(fs.readFileSync(file, "utf-8").replace(/^﻿/, ""));
fs.mkdirSync(cwd, { recursive: true });

// the rule form the CLI honours: //d/dir/** on Windows, //dir/** elsewhere
const slashed = agent.split(path.sep).join("/");
const base = process.platform === "win32" ? "//" + slashed[0].toLowerCase() + slashed.slice(2) : "/" + slashed;
const rule = `Read(${base}/**)`;
const ask = [`Edit(${base}/CLAUDE.md)`, `Edit(${base}/agent_config.json)`];

// no settings yet: created with only these rules; never additionalDirectories or deny
assert.strictEqual(ensureOwnFolderAccess(cwd, root).changed, true);
assert.deepStrictEqual(read(), { permissions: { allow: [rule], ask } });

// second start: no rewrite, no duplicate
const before = fs.readFileSync(file, "utf-8");
assert.strictEqual(ensureOwnFolderAccess(cwd, root).reason, "already listed");
assert.strictEqual(fs.readFileSync(file, "utf-8"), before);

// everything the user already had survives, BOM included
const mine = { hooks: { a: 1 }, permissions: { allow: ["Bash(ls)"], ask: ["Bash(rm *)"], deny: ["Read(x)"], additionalDirectories: [".."] } };
fs.writeFileSync(file, "\ufeff" + JSON.stringify(mine));
assert.strictEqual(ensureOwnFolderAccess(cwd, root).changed, true);
assert.ok(fs.readFileSync(file, "utf-8").startsWith("\ufeff"));
mine.permissions.allow.push(rule);
mine.permissions.ask.push(...ask);
assert.deepStrictEqual(read(), mine);

// one half already there: only the other is added
for (const have of [{ allow: [rule] }, { ask: [...ask] }]) {
  fs.writeFileSync(file, JSON.stringify({ permissions: have }));
  assert.strictEqual(ensureOwnFolderAccess(cwd, root).changed, true);
  assert.deepStrictEqual(read().permissions, { allow: [rule], ask });
}

// gitignore wildcards in a folder name are escaped in the rule
const odd = path.join(root, "Odd [v2] Agent", ".claude-session");
assert.strictEqual(ensureOwnFolderAccess(odd, root).changed, true);
const oddRule = JSON.parse(fs.readFileSync(path.join(odd, ".claude", "settings.local.json"), "utf-8")).permissions.allow[0];
assert.ok(oddRule.endsWith("/Odd \\[v2\\] Agent/**)"), oddRule);

// a share path has no checked rule form: nothing is written
if (process.platform === "win32") {
  assert.strictEqual(ensureOwnFolderAccess("\\\\nas\\share\\Agent\\.claude-session", "\\\\nas\\share").reason, "no rule form for this path");
}

// broken or odd files are left exactly as they were
for (const bad of ["{ not json", "[1]", '{"permissions":5}', '{"permissions":{"allow":"a"}}', '{"permissions":{"ask":"a"}}']) {
  fs.writeFileSync(file, bad);
  assert.strictEqual(ensureOwnFolderAccess(cwd, root).changed, false, bad);
  assert.strictEqual(fs.readFileSync(file, "utf-8"), bad);
}
assert.deepStrictEqual(fs.readdirSync(path.dirname(file)), ["settings.local.json"], "no temp file left");

// never the agents root or above, and only .claude-session folders
for (const [c, r] of [[path.join(root, ".claude-session"), root], [path.join(root, ".claude-session"), path.join(root, "sub")], [agent, root]]) {
  assert.strictEqual(ensureOwnFolderAccess(c, r).changed, false, c);
}
assert.ok(!fs.existsSync(path.join(root, ".claude-session")));
assert.strictEqual(ensureOwnFolderAccess(cwd, null).changed, false);

fs.rmSync(root, { recursive: true, force: true });
console.log("ownFolderAccess ok");
