"use strict";
// v1.169.0 "Send to LensVid": uploads ONE report the person has already written and looked at, after a consent screen that lists
// every file and shows the screenshot. Main process only (the renderer never gets the address, the files or a network call).
// Off unless Setup's reportIntakeUrl is set to an https address ending in /v1/report. One click = one POST: no retry, no queue,
// no auto-send; a report that was sent (or refused) cannot be sent again. This file makes no network call itself: main.js hands in
// httpPost (Node's fetch: no cookie jar, redirects refused). The receiving end is LensVid Tools/ReportIntake.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const br = require("./bugReport");

const MAX_BODY = 3 * 1024 * 1024;          // the Worker refuses more than this
const UUID4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SEMVER = /^\d{1,4}\.\d{1,4}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,20})?$/;
const REPORT_ID = /^\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// A usable intake address, or null. https only, no user/password, no query or fragment, path exactly /v1/report.
function endpointOf(raw) {
  if (typeof raw !== "string" || !raw.trim() || raw.length > 300) return null;
  let u;
  try { u = new URL(raw.trim()); } catch (e) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash || u.pathname !== "/v1/report") return null;
  return u.href;
}

// A random id for this install (uuid v4), made once and kept in the app's data folder. It says nothing about the person or PC;
// the Worker stores only a salted hash of it and uses it for the 3-a-day limit.
function installId(dir, F) {
  F = F || fs;
  const p = path.join(dir, "report-install-id");
  try { const v = String(F.readFileSync(p, "utf8")).trim().toLowerCase(); if (UUID4.test(v)) return v; } catch (e) { /* none yet */ }
  const v = crypto.randomUUID();
  try { F.writeFileSync(p, v); } catch (e) { /* still usable for this one send */ }
  return v;
}

// The upload: the same files that were written, in a flat zip (the Worker wants report.md, not <folder>/report.md).
function packFlat(files) {
  if (!Array.isArray(files) || !files.length) return { ok: false, error: "nothing-to-send" };
  for (const f of files) if (!f || !br.ALLOWED_NAMES.test(f.name) || !Buffer.isBuffer(f.data)) return { ok: false, error: "not-allowed-file" };
  if (!files.some((f) => f.name === "report.md")) return { ok: false, error: "nothing-to-send" };
  const body = br.makeZip(files.map((f) => ({ name: f.name, data: f.data })), new Date());
  if (body.length > MAX_BODY) return { ok: false, error: "too-large" };
  return { ok: true, body };
}

// What the consent screen shows: every file with its size, and the screenshot itself (pixels can't be scrubbed).
function consentOf(files) {
  return files.map((f) => {
    const out = { name: f.name, bytes: f.data.length };
    if (/^screenshot\./.test(f.name)) {
      const ext = f.name.split(".").pop().toLowerCase();
      const mime = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" }[ext];
      if (mime) out.image = "data:" + mime + ";base64," + f.data.toString("base64");
    }
    return out;
  });
}

async function send(opts) {
  const url = endpointOf(opts.endpoint);
  if (!url) return { ok: false, error: "not-configured" };
  const version = String(opts.appVersion || "");
  if (!SEMVER.test(version) || !UUID4.test(String(opts.installId || ""))) return { ok: false, error: "internal" };
  const p = packFlat(opts.files);
  if (!p.ok) return p;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), opts.timeoutMs || 30000);
  try {
    if (typeof opts.post !== "function") return { ok: false, error: "not-configured" };
    const r = await opts.post(url, {
      method: "POST", body: p.body, redirect: "error", signal: ac.signal, credentials: "omit",
      headers: { "content-type": "application/zip", "x-install-id": opts.installId, "x-app-version": version },
    });
    let j = null;
    try { j = await r.json(); } catch (e) { /* not json */ }
    if (r.status === 200 && j && j.ok === true && typeof j.id === "string" && REPORT_ID.test(j.id)) return { ok: true, id: j.id };
    const error = r.status === 429 ? "rate-limited" : r.status === 503 ? "busy" : r.status === 413 ? "too-large" : "refused";
    return { ok: false, error, status: r.status };
  } catch (e) {
    return { ok: false, error: "network" };
  } finally { clearTimeout(t); }
}

module.exports = { endpointOf, installId, packFlat, consentOf, send, MAX_BODY };
