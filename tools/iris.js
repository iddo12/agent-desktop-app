#!/usr/bin/env node
// IRIS command-line tool - how an agent (normally the COO) sends a message to a
// linked Agent Desktop. Talks to the running app over a local named pipe; the
// app does the checks, sealing and delivery.
//
//   node tools/iris.js peers
//   node tools/iris.js send --to "<peer name or id>" --text "..." [--type info|request|reply] [--reply-to <id>] [--from "<agent>"]
//   node tools/iris.js send --to "<peer>" --file message.txt
//   add --test to talk to the sandbox instance
//   v1.200.0 ledger: every send is logged (no content) in shared_state\iris_ledger\ledger.jsonl (env IRIS_LEDGER_PATH overrides);
//   --dry-run [--dry-status delivered|queued|fail] does not touch the app (tests); --ledger-id <id> = the checker's resend of that entry
const fs = require("fs");
const path = require("path");
const net = require("net");

const args = process.argv.slice(2);
const isTest = args.includes("--test");
const dryRun = args.includes("--dry-run");
const ledger = require("../src/iris/ledger");
let ledgerDone = false;
const cmd = args.find((a) => !a.startsWith("--") && !isValueOf(a));
function isValueOf(a) {
  const i = args.indexOf(a);
  return i > 0 && args[i - 1].startsWith("--") && !["--test", "--dry-run"].includes(args[i - 1]);
}
function opt(name) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

const appData = process.env.APPDATA || path.join(require("os").homedir(), "AppData", "Roaming");
const dir = path.join(appData, isTest ? "agent-desktop-test" : "agent-desktop", "iris");
let pipeName;

// v1.200.0: every send is logged. state: delivered | queued | pending | refused | undelivered (never reached the app).
// Safe to call before the request is built (app closed, missing token): it then logs what is known from the command line.
let req;
// The message text when the request was not built yet (app closed): --text, else the --file, read the same way the send would.
function fallbackText() {
  if (opt("text")) return opt("text");
  const f = opt("file");
  if (!f) return "";
  try {
    if (opt("to-agent") || args.includes("--to-person")) {
      const root = process.cwd().split(path.sep).join("/").replace(/\/\.claude-session$/, "");
      const r = require("../src/iris/ownfile").readOwnFile(f, root);
      return r.ok ? r.text : "";
    }
    return fs.readFileSync(f, "utf8").slice(0, 4000); // same cap as --file for agents (review 2026-12-14)
  } catch (e) { return ""; }
}
function ledgerNote(id, state) {
  if (ledgerDone || cmd !== "send" || args.includes("--no-ledger")) return;
  const peer = req ? req.to : opt("to"), text = req ? req.text : fallbackText();
  if (!peer) return;
  // review 2026-12-14: a message that never reached the app was never screened by its secret filter: if it looks like a secret,
  // log it as refused so the text is not kept on disk (the ledger drops the text of refused sends).
  try { if (state === "undelivered" && text && require("../src/iris/ledger").looksSecret(String(text), true)) state = "refused"; } catch (e) { /* ledger never blocks */ }
  ledgerDone = true;
  try {
    ledger.recordSend({ id: opt("ledger-id") ? (id || null) : (id || "L" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
      peer, text, state, fromAgent: opt("from"), resendOf: opt("ledger-id") || null });
  } catch (e) { /* the ledger never blocks a send */ }
}
function fail(msg, refused) {
  ledgerNote(null, refused ? "refused" : "undelivered");
  console.error(`iris: ${msg}`);
  process.exit(1);
}

// v1.126.0 review fix: a reply to a linked person may leave without a click, so --file may only name the agent's OWN plain note
// (inside its own folder, text/markdown, 4000 characters at most, no dot-files, nothing named like a secret or a config).
function readOwn(file) {
  const root = process.cwd().split(path.sep).join("/").replace(/\/\.claude-session$/, "");
  const r = require("../src/iris/ownfile").readOwnFile(file, root);
  if (!r.ok) fail(`--file refused: ${r.reason}. Use --text, or a short .txt/.md note inside your own folder.`);
  return r.text;
}

let token = "dry";
if (!dryRun) try { token = fs.readFileSync(path.join(dir, "local-token"), "utf8").trim(); } catch (e) {
  fail(`can't read the local token in ${dir} - is Agent Desktop running with IRIS installed?`);
}

// The app picks a random pipe name at each start and writes it here.
if (!dryRun) try { pipeName = fs.readFileSync(path.join(dir, "pipe-name"), "utf8").trim(); } catch (e) {
  fail("can't find the IRIS pipe name - is Agent Desktop running?");
}

if (cmd === "peers" || cmd === "status") {
  req = { cmd };
} else if (cmd === "agents") {
  req = { cmd };
} else if (cmd === "reply") {
  // v1.126.0: answer a direct message. The thread id is in the message you were given.
  let text = opt("text");
  if (opt("file")) text = readOwn(opt("file"));
  if (!opt("thread")) fail("--thread is required (it is in the message you received)");
  if (!text) fail("--text or --file is required");
  req = { cmd: "reply", thread: opt("thread"), text, fromAgent: opt("from") || path.basename(process.cwd().replace(/[\\/]\.claude-session$/, "")) };
} else if (cmd === "send" && (opt("to-agent") || args.includes("--to-person"))) {
  // v1.126.0: message a named agent of a linked Agent Desktop (or the person there with --to-person)
  let text = opt("text");
  if (opt("file")) text = readOwn(opt("file"));
  if (!opt("to")) fail("--to is required (the linked person or Agent Desktop)");
  if (!text) fail("--text or --file is required");
  req = { cmd: "send", to: opt("to"), toAgent: opt("to-agent"), toPerson: args.includes("--to-person"), text, thread: opt("thread"), fromAgent: opt("from") || path.basename(process.cwd().replace(/[\\/]\.claude-session$/, "")) };
} else if (cmd === "send") {
  let text = opt("text");
  if (opt("file")) text = fs.readFileSync(opt("file"), "utf8");
  if (!opt("to")) fail("--to is required");
  if (!text) fail("--text or --file is required");
  req = { cmd: "send", to: opt("to"), text, type: opt("type") || "info", replyTo: opt("reply-to"), fromAgent: opt("from") || path.basename(process.cwd().replace(/[\\/]\.claude-session$/, "")) };
} else {
  console.log("usage: iris.js peers | send --to <peer> --text <text> [--type info|request|reply] [--reply-to <id>] [--test]");
  process.exit(cmd ? 1 : 0);
}
req.token = token;

// 2026-10-06: pipe-name can be stale (a second instance that could not start used to overwrite it). If the named pipe is
// not there, try every live agent-desktop-iris pipe: each checks the token itself, so a wrong one just refuses.
function otherPipes() {
  const pre = "\\\\.\\pipe\\";
  try { return fs.readdirSync(pre).filter((n) => /^agent-desktop-iris-[0-9a-f]+$/.test(n)).map((n) => pre + n).filter((n) => n !== pipeName); } catch (e) { return []; }
}
function handle(buf) {
  let res;
  try { res = JSON.parse(buf.trim()); } catch (e) { fail("bad reply from Agent Desktop"); }
  if (!res.ok) fail(res.reason || "failed", true); // app refused (e.g. blocked-secret): the text is never kept
  if (cmd === "send") {
    ledgerNote(res.id, res.pending ? "pending" : res.status === "delivered" ? "delivered" : res.status === "rejected" ? "refused" : "queued");
    if (res.pending) {
      console.log(`queued to ${res.peer} - id ${res.id} - a reply only leaves this machine after a human approves it in the Links tab`);
    } else {
      console.log(`sent to ${res.peer} - id ${res.id} - ${res.status === "delivered" ? "delivered" : "queued (will retry until it expires)"}`);
    }
  } else {
    console.log(JSON.stringify(res, null, 2));
  }
}
function connect(name, fallbacks) {
  const sock = net.createConnection(name);
  let buf = "";
  sock.setTimeout(30000, () => fail("timed out talking to Agent Desktop"));
  sock.on("error", (e) => {
    if (fallbacks === null && (e.code === "ENOENT" || e.code === "ECONNREFUSED")) {
      const more = otherPipes();
      if (more.length) return connect(more[0], more.slice(1));
    } else if (fallbacks && fallbacks.length) {
      return connect(fallbacks[0], fallbacks.slice(1));
    }
    fail(`Agent Desktop isn't reachable (${e.code || e.message})`);
  });
  sock.on("connect", () => sock.write(JSON.stringify(req) + "\n"));
  sock.on("data", (d) => { buf += d.toString("utf8"); });
  sock.on("end", () => handle(buf));
}
if (dryRun) {
  const st = opt("dry-status") || "delivered";
  if (st === "fail") fail("dry-run: Agent Desktop isn't reachable");
  if (st === "refused") handle(JSON.stringify({ ok: false, reason: "blocked-secret" }));
  else handle(JSON.stringify({ ok: true, pending: st === "pending", peer: req.to, id: "dry" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), status: st }));
} else connect(pipeName, null);
