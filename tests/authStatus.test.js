const assert = require("assert");
const { createAuthStatus, parseLoggedIn } = require("../src/authStatus");

(async () => {
  assert.strictEqual(parseLoggedIn('{"loggedIn": false}'), false);
  assert.strictEqual(parseLoggedIn('{"loggedIn": true}'), true);
  assert.strictEqual(parseLoggedIn("error: unknown command"), null);
  assert.strictEqual(parseLoggedIn(""), null);

  let t = 0, calls = 0, out = '{"loggedIn":true}', seen;
  const a = createAuthStatus({
    resolveExe: () => "C:\\x y\\claude.cmd",
    now: () => t,
    execFile: (exe, args, opts, cb) => { calls++; seen = { exe, args, opts }; cb(out === '{"loggedIn":false}' ? new Error("exit 1") : null, out); },
  });
  assert.strictEqual(await a.refresh(), false);
  assert.deepStrictEqual(seen.args, ["auth", "status"]);
  assert.strictEqual(seen.exe, '"C:\\x y\\claude.cmd"');
  assert.strictEqual(seen.opts.shell, true);
  t = 30000; await a.refresh(); assert.strictEqual(calls, 1, "signed in: asked at most every 5 min");
  out = '{"loggedIn":false}'; t = 300000;
  assert.strictEqual(await a.refresh(), true, "exit 1 with JSON still counts");
  assert.strictEqual(a.isBroken(), true);
  out = "garbage"; t = 330000;
  assert.strictEqual(await a.refresh(), true, "unknown keeps the last answer");
  out = '{"loggedIn":true}'; t = 360000;
  assert.strictEqual(await a.refresh(), false, "recovery seen after 30 s");

  const none = createAuthStatus({ resolveExe: () => { throw new Error("not installed"); } });
  assert.strictEqual(await none.refresh(), false);
  console.log("authStatus: all checks pass");
})().catch((e) => { console.error(e); process.exit(1); });
