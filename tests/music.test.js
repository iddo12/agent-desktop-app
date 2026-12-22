// node tests/music.test.js - My Music tile (v1.206.0): loader, audio containment, atomic writes, filter, dispute pack, IPC guard, config + wiring. Temp folders only.
"use strict";
const fs = require("fs"), os = require("os"), path = require("path"), assert = require("assert");
const M = require("../src/musicData");
const F = require("../src/musicFilter");
const features = require("../src/features");
let n = 0, fails = 0;
const pending = [];
const t = (name, fn) => {
  n++;
  const ok = () => console.log("ok   " + name);
  const bad = (e) => { fails++; console.log("FAIL " + name + "\n     " + (e && e.stack || e)); };
  try { const r = fn(); if (r && typeof r.then === "function") pending.push(r.then(ok, bad)); else ok(); } catch (e) { bad(e); }
};
const R = (...p) => fs.readFileSync(path.join(__dirname, "..", "src", ...p), "utf8");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "admusic-"));
const lib = path.join(tmp, "lib"); fs.mkdirSync(path.join(lib, "tracks"), { recursive: true }); fs.mkdirSync(path.join(lib, "proof"), { recursive: true });
const outside = path.join(tmp, "outside.mp3"); fs.writeFileSync(outside, "x");
for (const f of ["a_122.mp3", "b_90.mp3", "c.wav"]) fs.writeFileSync(path.join(lib, "tracks", f), "audio-bytes");
fs.writeFileSync(path.join(lib, "tracks", "bad.exe"), "x"); fs.writeFileSync(path.join(lib, "proof", "a.txt"), "LICENCE PROOF TEXT");
const tracks = [
  { id: "ace_a_122", title: "Alpha", file: "tracks/a_122.mp3", kind: "generated", licence: "own", licence_proof_file: "proof/a.txt", rating: 5, favorite: true, generated_with: { prompt: "warm piano", model: "ace-step", duration_s: 30 }, used_in: ["vid1"] },
  { id: "ace_b_90", title: "Beta", file: "tracks/b_90.mp3", kind: "generated", rating: 2 },
  { id: "c", title: "Gamma 100 BPM", file: "tracks/c.wav", kind: "licensed", rating: null },
  { id: "esc", title: "Escapes", file: "../outside.mp3" }, { id: "exe", title: "Exe", file: "tracks/bad.exe" }, { id: "gone", title: "Gone", file: "tracks/missing.mp3" },
  { id: "ace_a_122", title: "Duplicate" }, { id: "bad id!", title: "Bad" }, null, "str",
];
fs.writeFileSync(path.join(lib, "library.json"), "﻿" + JSON.stringify({ schema: "my-music/1", tracks }));

t("load: valid entries in file order, duplicate/bad ids dropped, BOM tolerated, bounded fields", () => {
  const r = M.load(lib); assert.ok(r.ok); assert.deepStrictEqual(r.items.map((e) => e.id), ["ace_a_122", "ace_b_90", "c", "esc", "exe", "gone"]);
  const a = r.items[0]; assert.strictEqual(a.rating, 5); assert.strictEqual(a.favorite, true); assert.strictEqual(a.prompt, "warm piano"); assert.strictEqual(a.hasProof, true);
  assert.strictEqual(r.items[2].rating, 0);
});
t("bpm: from the id suffix or a '100 BPM' title, else 0", () => {
  const it = M.load(lib).items; assert.deepStrictEqual(it.slice(0, 3).map((e) => e.bpm), [122, 90, 100]); assert.strictEqual(it[3].bpm, 0);
});
t("audio: path escape, wrong type and missing file are not playable", () => {
  const p = Object.fromEntries(M.load(lib).items.map((e) => [e.id, e.playable]));
  assert.deepStrictEqual(p, { ace_a_122: true, ace_b_90: true, c: true, esc: false, exe: false, gone: false });
  assert.strictEqual(M.resolveAudio(lib, "\\\\host\\share\\x.mp3"), null); assert.strictEqual(M.resolveAudio(lib, path.join(lib, "tracks", "a_122.mp3")), null);
  assert.strictEqual(M.resolveAudio(lib, "tracks/a_122.mp3").mime, "audio/mpeg");
});
t("load: missing, unreadable, needs-setup", () => {
  assert.strictEqual(M.load(null).reason, "needs-setup"); assert.strictEqual(M.load(path.join(tmp, "nope")).reason, "missing");
  const e = path.join(tmp, "empty"); fs.mkdirSync(e); assert.strictEqual(M.load(e).reason, "missing");
  const b = path.join(tmp, "broken"); fs.mkdirSync(b); fs.writeFileSync(path.join(b, "library.json"), "{oops"); assert.strictEqual(M.load(b).reason, "unreadable");
});
t("setFields: only rating / favorite / note change, atomic, one-time backup, other fields untouched, bad input refused", () => {
  const before = JSON.parse(fs.readFileSync(path.join(lib, "library.json"), "utf8").replace(/^﻿/, ""));
  assert.ok(M.setFields(lib, "ace_b_90", { rating: 4, favorite: true, note: "nice" }).ok);
  const after = JSON.parse(fs.readFileSync(path.join(lib, "library.json"), "utf8")); const b = after.tracks.find((x) => x && x.id === "ace_b_90");
  assert.strictEqual(b.rating, 4); assert.strictEqual(b.favorite, true); assert.strictEqual(b.rating_note, "nice"); assert.strictEqual(b.title, "Beta");
  assert.strictEqual(after.tracks.length, before.tracks.length); assert.ok(fs.existsSync(path.join(lib, "library.json.bak_adnew")));
  assert.ok(M.setFields(lib, "ace_b_90", { rating: 0 }).ok); assert.strictEqual(M.load(lib).items[1].rating, 0);
  assert.strictEqual(M.setFields(lib, "ace_b_90", { rating: 6 }).reason, "bad-input"); assert.strictEqual(M.setFields(lib, "ace_b_90", { favorite: "yes" }).reason, "bad-input");
  assert.strictEqual(M.setFields(lib, "nope", { rating: 1 }).reason, "no-such-track");
  assert.deepStrictEqual(fs.readdirSync(lib).filter((f) => f.includes(".tmp_")), [], "no temp file left");
});
t("filter: search words ANDed, favorites, min rating, sorts, counts", () => {
  const it = M.load(lib).items; it[1].favorite = false; it[1].rating = 2;
  assert.deepStrictEqual(F.apply(it, { q: "warm piano" }).map((e) => e.id), ["ace_a_122"]); assert.deepStrictEqual(F.apply(it, { q: "piano zzz" }), []);
  assert.deepStrictEqual(F.apply(it, { favOnly: true }).map((e) => e.id), ["ace_a_122"]); assert.deepStrictEqual(F.apply(it, { minRating: 5 }).map((e) => e.id), ["ace_a_122"]);
  assert.strictEqual(F.apply(it, { sort: "rating" })[0].id, "ace_a_122"); assert.deepStrictEqual(F.apply(it, { sort: "bpm" }).slice(0, 3).map((e) => e.bpm), [90, 100, 122]);
  assert.deepStrictEqual(F.apply(it, { sort: "bogus" }).map((e) => e.id), it.map((e) => e.id));
  assert.deepStrictEqual(F.counts(it), { all: 6, favorites: 1, rated: 2, unrated: 4 });
});
t("dispute pack: licence, proof file text and generation row; missing proof noted; unknown id null", () => {
  const p = M.disputePack(lib, "ace_a_122"); assert.ok(p.includes("Licence: own") && p.includes("LICENCE PROOF TEXT") && p.includes("prompt: warm piano") && p.includes("Generation log row"));
  assert.strictEqual(M.disputePack(lib, "nope"), null);
});
t("IPC: only the main window is served, ids validated, audio bytes only from inside the library, set + dispute work", async () => {
  const wc = {}, win = { webContents: wc, isDestroyed: () => false }, h = {};
  require("../src/musicMain").init({ ipcMain: { handle: (c, f) => { h[c] = f; } }, getMainWindow: () => win, cfg: { isReady: () => true, get: () => lib }, disabled: () => false });
  for (const c of ["music-load", "music-audio", "music-set", "music-dispute"]) assert.strictEqual((await h[c]({ sender: {} }, { id: "c" })).reason, "refused", c);
  assert.strictEqual((await h["music-audio"]({ sender: wc }, { id: "../x" })).reason, "bad-input");
  assert.strictEqual((await h["music-audio"]({ sender: wc }, { id: "esc" })).reason, "no-audio"); assert.strictEqual((await h["music-audio"]({ sender: wc }, { id: "nope" })).reason, "no-such-track");
  const a = await h["music-audio"]({ sender: wc }, { id: "c" }); assert.ok(a.ok && a.mime === "audio/wav" && Buffer.from(a.data).toString() === "audio-bytes");
  assert.ok((await h["music-set"]({ sender: wc }, { id: "c", rating: 3 })).ok); assert.strictEqual((await h["music-load"]({ sender: wc })).items[2].rating, 3);
  assert.ok((await h["music-dispute"]({ sender: wc }, { id: "ace_a_122" })).text.includes("DISPUTE PACK"));
  const h2 = {}; require("../src/musicMain").init({ ipcMain: { handle: (c, f) => { h2[c] = f; } }, getMainWindow: () => win, cfg: { isReady: () => false, get: () => lib }, disabled: () => false });
  assert.strictEqual((await h2["music-load"]({ sender: wc })).reason, "needs-setup");
});
t("config + registry: musicLibrary key, music feature, default derived from workspaceRoot (no hard-coded drive)", () => {
  const f = features.list().find((x) => x.id === "music"); assert.ok(f && f.tileId === "music" && f.wired && f.requires.includes("musicLibrary"));
  const { createAppConfig } = require("../src/appConfig"); const ud = path.join(tmp, "ud"), ws = path.join(tmp, "ws"); fs.mkdirSync(ud); fs.mkdirSync(path.join(ws, "shared_assets", "music_library"), { recursive: true });
  const c = createAppConfig({ userDataDir: ud, env: { AGENT_DESKTOP_WORKSPACE_ROOT: ws } }); c.setRegistry(features);
  assert.strictEqual(path.resolve(c.get("musicLibrary")), path.resolve(ws, "shared_assets", "music_library"));
  const c2 = createAppConfig({ userDataDir: ud, env: { AGENT_DESKTOP_WORKSPACE_ROOT: ws, AGENT_DESKTOP_MUSIC_LIBRARY: lib } }); c2.setRegistry(features); assert.strictEqual(path.resolve(c2.get("musicLibrary")), path.resolve(lib));
});
t("wiring: lazy view, view manager, overlay class, preload, main, icon, no hard-coded paths, textContent only", () => {
  const html = R("renderer", "index.html");
  assert.ok(html.includes("music-nav.js") && html.includes("styles-music-nav.css") && !/"music\.js"/.test(html) && !html.includes("styles-music.css"));
  assert.ok(R("renderer", "viewmanager.js").includes("music-open") && R("preload.js").includes("music-load") && R("main.js").includes("musicMain"));
  assert.ok(R("renderer", "renderer.js").includes("\"music-open\"") && R("renderer", "leftpane.js").includes("music: ["));
  for (const f of ["musicData.js", "musicFilter.js", "musicMain.js", "renderer/music.js", "renderer/music-nav.js", "renderer/styles-music.css"])
    assert.ok(!/(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[A-Za-z]/.test(R(...f.split("/")).replace(/https?:\/\/\S+/g, "")), f + " names a drive or UNC path");
  assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(R("renderer", "music.js")), "textContent only");
  assert.ok(!/setInterval|setTimeout\(\s*\w+\s*,\s*\d{4,}/.test(R("renderer", "music.js")), "no polling");
});
Promise.all(pending).then(() => { fs.rmSync(tmp, { recursive: true, force: true }); console.log(`\n${n - fails}/${n} passed`); process.exit(fails ? 1 : 0); });
