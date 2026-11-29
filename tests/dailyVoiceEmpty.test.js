// node tests/dailyVoiceEmpty.test.js - v1.176.0: My Daily voice button names the microphone and says "the recording was empty"
// instead of Chromium's raw "Unable to decode audio data" when the recorder file is empty or unreadable (Merav's webcam mic, 29 Nov).
"use strict";
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "daily-voice.js"), "utf8");
let n = 0, fails = 0;
async function t(name, fn) { n++; try { await fn(); console.log("ok  " + name); } catch (e) { fails++; console.log("FAIL " + name + ": " + (e && e.stack || e)); } }

// chunkBytes: size of the one chunk the fake recorder delivers (0 = none); decodeOk: whether decodeAudioData succeeds.
function load({ chunkBytes, decodeOk, label = "Logitech C930e", zeroSamples = false, micId = "", micGone = false }) {
  const logs = [];
  class FakeRecorder {
    constructor() { this.mimeType = "audio/webm"; }
    start() {}
    stop() { if (chunkBytes) this.ondataavailable({ data: new Blob([new Uint8Array(chunkBytes)]) }); setTimeout(() => this.onstop && this.onstop(), 0); }
  }
  class FakeCtx {
    async decodeAudioData() { if (!decodeOk) throw new Error("Unable to decode audio data"); return { duration: 1 }; }
    close() {}
  }
  class FakeOffline {
    createBufferSource() { return { connect() {}, start() {} }; }
    async startRendering() { const a = new Float32Array(zeroSamples ? 0 : 16000); a[5] = 0.5; return { getChannelData: () => a }; }
  }
  const track = { label, stop() {} };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const asked = [];
  const win = {
    localStorage: { getItem: (k) => (k === "voiceMicId" ? micId : null) },
    AudioContext: FakeCtx,
    api: { transcribeAudio: async () => ({ ok: true, text: "hello" }), voiceEngine: async () => ({}) },
  };
  const ctx = {
    window: win, Blob, MediaRecorder: FakeRecorder, OfflineAudioContext: FakeOffline, DataView, ArrayBuffer, Uint8Array, Float32Array, Math, String, btoa: (s) => Buffer.from(s, "binary").toString("base64"),
    navigator: { mediaDevices: { getUserMedia: async (c) => { asked.push(c); if (micGone && c.audio && c.audio.deviceId) throw Object.assign(new Error("gone"), { name: "OverconstrainedError" }); return stream; } } }, setTimeout, clearTimeout,
    console: { log: (...a) => logs.push(a.join(" ")), warn: (...a) => logs.push(a.join(" ")) },
  };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  return { dv: win.dailyVoice, logs, asked };
}

(async () => {
  await t("no audio chunks: clear empty message names the mic, no raw decode error", async () => {
    const { dv, logs } = load({ chunkBytes: 0, decodeOk: false });
    const h = await dv.begin(); assert.ok(h.ok);
    const r = await h.stop();
    assert.strictEqual(r.ok, false);
    assert.ok(/recording was empty \(0 bytes\)/.test(r.error), r.error);
    assert.ok(r.error.includes('"Logitech C930e"'), r.error);
    assert.ok(!/Unable to decode/.test(r.error));
    assert.ok(logs.some((l) => /\[daily-voice\] recording: 0 bytes/.test(l)), logs.join("|"));
  });
  await t("big but undecodable file: same clear message, decode error only in the log", async () => {
    const { dv, logs } = load({ chunkBytes: 5000, decodeOk: false });
    const r = await (await dv.begin()).stop();
    assert.strictEqual(r.ok, false);
    assert.ok(/recording was empty \(5000 bytes\)/.test(r.error), r.error);
    assert.ok(!/Unable to decode/.test(r.error));
    assert.ok(logs.some((l) => /could not be decoded/.test(l)));
  });
  await t("good recording still transcribes", async () => {
    const { dv } = load({ chunkBytes: 5000, decodeOk: true });
    const r = await (await dv.begin()).stop();
    assert.deepStrictEqual({ ok: r.ok, text: r.text }, { ok: true, text: "hello" });
  });
  await t("mic without a label falls back to 'default'", async () => {
    const { dv } = load({ chunkBytes: 0, decodeOk: false, label: "" });
    const r = await (await dv.begin()).stop();
    assert.ok(r.error.includes('"default"'), r.error);
  });
  await t("small non-empty file (800 bytes) is not decoded and gets the clear message", async () => {
    const { dv, logs } = load({ chunkBytes: 800, decodeOk: true });
    const r = await (await dv.begin()).stop();
    assert.ok(/recording was empty \(800 bytes\)/.test(r.error), r.error);
    assert.ok(!logs.some((l) => /could not be decoded/.test(l)));
  });
  await t("decodes to zero samples: clear message", async () => {
    const { dv } = load({ chunkBytes: 5000, decodeOk: true, zeroSamples: true });
    const r = await (await dv.begin()).stop();
    assert.ok(/recording was empty \(5000 bytes\)/.test(r.error), r.error);
  });
  await t("uses the remembered microphone (voiceMicId)", async () => {
    const { dv, asked } = load({ chunkBytes: 5000, decodeOk: true, micId: "mic-123" });
    const h = await dv.begin(); assert.ok(h.ok); h.cancel();   // cancel: the auto-stop timer would keep node alive
    assert.deepStrictEqual(JSON.parse(JSON.stringify(asked[0])), { audio: { deviceId: { exact: "mic-123" } } });
  });
  await t("remembered microphone gone: falls back to the default", async () => {
    const { dv, asked } = load({ chunkBytes: 5000, decodeOk: true, micId: "mic-gone", micGone: true });
    const h = await dv.begin(); assert.ok(h.ok);
    assert.strictEqual(asked.length, 2); assert.strictEqual(asked[1].audio, true);
    assert.strictEqual((await h.stop()).ok, true);
  });
  await t("message points to the real mic chooser, not Setup > Voice", async () => {
    const { dv } = load({ chunkBytes: 0, decodeOk: false });
    const r = await (await dv.begin()).stop();
    assert.ok(/Choose microphone/.test(r.error) && !/Setup > Voice/.test(r.error), r.error);
  });
  console.log(`dailyVoiceEmpty: ${n - fails}/${n} passed`);
  if (fails) process.exit(1);
})();
