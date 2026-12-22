// Cache-clock banner decision (SOLARIS action 9; spec Security\docs\context_meter_cache_clock_spec_2026-12-03.pdf).
// Pure and unit-tested (tests/cacheClock.test.js): renderer window.CacheClock, tests require().
(function (root) {
  const WINDOW_MS = 60 * 60 * 1000;     // same assumption as the cache badge
  const WARN_MS = 10 * 60 * 1000;
  const BIG_TOKENS = 150000;
  const SWITCH_CONFIRM_TOKENS = 50000;
  // The agent writes the handoff file and THEN replies "Handoff saved", so a good file is slightly
  // older than the last response.
  const HANDOFF_SLACK_MS = 2 * 60 * 1000;

  // s: { tokens, lastResponseMs, now, busy, liveSubagents, handoff: { exists, ready, mtimeMs } }
  // -> null (no cache banner) | { kind: "before"|"after", text, action: "save"|"saved"|null }
  function decide(s) {
    if (!s || !(s.tokens >= BIG_TOKENS) || !(s.lastResponseMs > 0) || s.busy) return null;
    const left = WINDOW_MS - (s.now - s.lastResponseMs);
    if (left > WARN_MS) return null;
    // A reset kills background sub-agents: unknown (not a number) counts as "may be running".
    const mayReset = s.liveSubagents === 0 && !(s.bgRunning > 0);
    const wait = " Background work may still be running, so no reset is offered.";
    if (left > 0) {
      const min = Math.max(1, Math.ceil(left / 60000));
      return { kind: "before", action: mayReset ? "save" : null,
        text: "The cheap re-read window ends in " + min + (min === 1 ? " minute" : " minutes") +
          ". Save a handoff now, or send your next message before then." + (mayReset ? "" : wait) };
    }
    const k = Math.round(s.tokens / 1000) + "K";
    const h = s.handoff;
    const saved = !!(h && h.exists && h.ready && h.mtimeMs >= s.lastResponseMs - HANDOFF_SLACK_MS);
    let text = "The cheap re-read window has passed: the next message re-reads about " + k + " tokens at full price. Starting fresh is recommended.";
    if (!mayReset) text += wait;
    else text += saved ? " A handoff saved after the last reply is ready, so resetting from it needs no full re-read."
      : " Saving a handoff first costs one full re-read.";
    return { kind: "after", action: mayReset ? (saved ? "saved" : "save") : null, text };
  }

  // Transcript tail: was anything asked or done after sinceMs? truncated = the tail does not start at the file's start.
  function workAfter(jsonlText, sinceMs, truncated) {
    const limit = sinceMs + 2000;
    let first = null;
    for (const line of String(jsonlText || "").split("\n")) {
      let e;
      try { e = JSON.parse(line); } catch (err) { continue; }
      const t = e && Date.parse(e.timestamp);
      if (!(t > 0)) continue;
      if (first === null) first = t;
      if (t <= limit || e.isMeta || e.isSidechain) continue;
      const content = e.message && e.message.content;
      const blocks = Array.isArray(content) ? content : [];
      const has = (type) => blocks.some((b) => b && b.type === type);
      if (e.type === "user" && !has("tool_result") && (typeof content === "string" || has("text") || has("image"))) return true;
      if (e.type === "assistant" && has("tool_use")) return true;
    }
    return !!truncated && !(first !== null && first <= limit);   // cannot see back far enough: assume yes
  }

  function needsSwitchConfirm(tokens) { return tokens >= SWITCH_CONFIRM_TOKENS; }

  const api = { decide, workAfter, needsSwitchConfirm, BIG_TOKENS, SWITCH_CONFIRM_TOKENS, WINDOW_MS, WARN_MS };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.CacheClock = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
