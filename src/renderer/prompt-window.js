// Prompt Maker window UI (v1.210.0). Record -> transcribe -> tasks box -> live prompt -> Copy (also saves the run to the log).
// All text is inserted with textContent; the prompt is built by window.PromptMaker (src/promptMaker.js).
(function () {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const api = window.api, PM = window.PromptMaker;
  const els = { rec: $("pw-rec"), status: $("pw-status"), tasks: $("pw-tasks"), hours: $("pw-hours"), agent: $("pw-agent"), lang: $("pw-lang"), prev: $("pw-preview"), copy: $("pw-copy"), clear: $("pw-clear"), msg: $("pw-msg"), runs: $("pw-runs"), top: $("pw-top"), close: $("pw-close") };
  let info = { owner: "", reportCmd: "", runId: "" }, voiceUsed = false, rec = null, stream = null, chunks = [];

  function say(el, t) { el.textContent = t || ""; }
  function currentBuild() {
    if (!PM) return { ok: false, reason: "Prompt builder did not load." };
    return PM.build(els.tasks.value, els.hours.value, new Date(), info.owner, info.runId ? { runId: info.runId, reportCmd: info.reportCmd } : null);
  }
  function refresh() {
    const r = currentBuild();
    els.prev.textContent = r.ok ? r.prompt : r.reason;
    els.copy.disabled = !r.ok;
    return r;
  }
  async function newId() { try { const i = await api.info(); if (i && i.ok) info = i; } catch (e) { /* keep old */ } refresh(); }

  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).catch(() => legacy(t));
    return legacy(t);
  }
  function legacy(t) {
    return new Promise((res, rej) => { const ta = document.createElement("textarea"); ta.value = t; document.body.appendChild(ta); ta.select(); let ok = false; try { ok = document.execCommand("copy"); } catch (e) { /* no */ } ta.remove(); ok ? res() : rej(new Error("copy failed")); });
  }
  async function onCopy() {
    const r = refresh(); if (!r.ok) return;
    try { await copyText(r.prompt); } catch (e) { say(els.msg, "Copy failed. Select the prompt text and copy it by hand."); return; }
    say(els.msg, "Copied (ends about " + r.until + ")");
    const saved = await api.saveRun({ id: info.runId, created: new Date().toISOString(), target_agent: els.agent.value.trim(), hours: PM.parseHours(els.hours.value), lang: els.lang.value, tasks_text: els.tasks.value, prompt_text: r.prompt, prompt_version: "2", until: r.until, source: voiceUsed ? "voice" : "typed" }).catch(() => null);
    if (!saved || !saved.ok) say(els.msg, "Copied, but the run could not be saved to the log.");
    voiceUsed = false;
    await newId(); loadRuns();
  }

  // ---- voice ----
  const pickHours = (text) => PM.pickHours(text);
  async function startRec() {
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch (e) { say(els.status, "Microphone not available."); return; }
    chunks = []; rec = new MediaRecorder(stream);
    rec.ondataavailable = (ev) => { if (ev.data && ev.data.size) chunks.push(ev.data); };
    rec.onstop = onStopped;
    rec.start(); els.rec.classList.add("rec"); els.rec.textContent = "■ Stop"; say(els.status, "Listening... click Stop when done.");
  }
  function stopRec() { try { if (rec && rec.state !== "inactive") rec.stop(); } catch (e) { /* done */ } }
  async function onStopped() {
    try { stream && stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* done */ }
    els.rec.classList.remove("rec"); els.rec.textContent = "● Record"; els.rec.disabled = true; say(els.status, "Transcribing...");
    try {
      const blob = new Blob(chunks, { type: rec.mimeType || "audio/webm" }), buf = new Uint8Array(await blob.arrayBuffer());
      const r = await api.transcribe(buf, els.lang.value);
      if (r && r.ok && r.text) {
        const h = pickHours(r.text);
        els.tasks.value = (els.tasks.value.trim() ? els.tasks.value.replace(/\s+$/, "") + "\n" : "") + r.text;
        if (h) els.hours.value = h;
        voiceUsed = true; say(els.status, "Done. Check the text, then Copy.");
      } else say(els.status, "Could not transcribe: " + ((r && r.error) || "no answer") + ". You can type instead.");
    } catch (e) { say(els.status, "Could not transcribe. You can type instead."); }
    els.rec.disabled = false; refresh();
  }

  // ---- runs list ----
  function fmtDate(iso) { const d = new Date(iso); return isNaN(d) ? "" : d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); }
  async function loadRuns() {
    let res; try { res = await api.runs(); } catch (e) { return; }
    els.runs.textContent = "";
    const list = (res && res.runs) || [];
    if (!list.length) { const p = document.createElement("div"); p.className = "pw-run"; p.textContent = "No runs yet."; els.runs.appendChild(p); return; }
    for (const r of list.slice(0, 12)) {
      const d = document.createElement("div"); d.className = "pw-run";
      const st = document.createElement("span"); st.className = "pw-st " + String(r.state).replace(/\s+/g, "-"); st.textContent = r.state;
      const o = r.outcome, first = String(r.tasks_text || "").split("\n")[0].slice(0, 70);
      const meta = fmtDate(r.created) + " · " + (r.target_agent || "any agent") + " · " + r.hours + " h" + (o && o.items_total != null ? " · " + o.items_done + "/" + o.items_total + " tasks" : "") + (o && o.minutes != null ? " · " + o.minutes + " min" : "");
      d.append(st, document.createTextNode(" " + meta + " — " + first));
      if (o && o.stuck_reason) { const s = document.createElement("div"); s.textContent = "Stuck: " + o.stuck_reason; d.appendChild(s); }
      els.runs.appendChild(d);
    }
  }

  els.rec.addEventListener("click", () => { if (rec && rec.state === "recording") stopRec(); else startRec(); });
  els.copy.addEventListener("click", onCopy);
  els.clear.addEventListener("click", () => { els.tasks.value = ""; voiceUsed = false; say(els.msg, ""); say(els.status, ""); refresh(); els.tasks.focus(); });
  for (const el of [els.tasks, els.hours]) el.addEventListener("input", () => { say(els.msg, ""); refresh(); });
  els.top.addEventListener("click", async () => { const r = await api.windowAction("ontop-toggle").catch(() => null); if (r && r.ok) els.top.classList.toggle("on", !!r.onTop); });
  els.close.addEventListener("click", () => api.windowAction("close"));
  api.windowAction("state").then((r) => { if (r && r.ok) els.top.classList.toggle("on", !!r.onTop); }).catch(() => {});
  newId().then(loadRuns);
  setInterval(loadRuns, 60000);
})();
