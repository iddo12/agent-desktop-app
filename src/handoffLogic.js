// v1.67.1: small pure helpers for the handoff flow (renderer: window.HandoffLogic, main/tests: require).
// Everything here is deterministic and unit-tested (tests/handoffLogic.test.js).
(function (root) {
  const REQUIRED_SECTIONS = ["## LESSONS", "## OPEN NOW", "## STATE", "## KEY FACTS"];

  // ONE line, nothing else. The hid marker is added by HandoffDelivery.deliver (body = marker + " " + text).
  function handoffPrompt(file, opts) {
    const killed = opts && opts.killedSubagents > 0 ? opts.killedSubagents : 0;
    return "First save durable lessons to memory, then write " + file + " LAST (sections LESSONS, OPEN NOW, STATE, KEY FACTS)" +
      (opts && opts.interrupted ? "; in STATE say what was in flight" : "") +
      (killed ? "; " + killed + " background sub-agent(s) still run and this reset kills them: in STATE list them and what to re-run" : "") +
      ", then reply only: Handoff saved";
  }

  // 2026-11-30: an automatic handoff resets the session, which kills its background sub-agents. Defer while any are live,
  // but never past the ceiling (the handoff-writing turn still needs room in the 200K window).
  // -> "go" (none live) | "defer" | "go-kill" (live ones, but at/over the ceiling: hand off anyway, the prompt says so)
  const SUBAGENT_DEFER_CEILING = 185000;
  function subagentDecision(tokens, liveCount, ceiling) {
    if (!(liveCount > 0)) return "go";
    return tokens >= (ceiling || SUBAGENT_DEFER_CEILING) ? "go-kill" : "defer";
  }
  function nudgePrompt(file) {
    return "Handoff file " + file + " is still not written: write it with a tool now, then reply only: Handoff saved";
  }

  // The handoff file is usable as soon as it holds every required section heading with some content.
  function fileReady(text) {
    const t = String(text || "");
    if (t.length < 80) return false;
    return REQUIRED_SECTIONS.every((h) => new RegExp("^" + h.replace(/[#]/g, "\\#") + "\\b", "mi").test(t));
  }

  // Estimated total seconds of a handoff from the last few real durations (median), default 90 s.
  function estimateSecs(history) {
    const h = (Array.isArray(history) ? history : []).filter((x) => typeof x === "number" && x > 5 && x < 3600).slice(-5);
    if (!h.length) return 90;
    const s = h.slice().sort((a, b) => a - b);
    return Math.round(s[Math.floor(s.length / 2)]);
  }

  // Stage text for the banner: stage is one of delivering | writing | ready | resetting | resuming.
  function progressText(stage, elapsedSecs, estSecs, heldCount) {
    const left = Math.max(0, estSecs - elapsedSecs);
    const eta = left > 0 ? "~" + left + " s left" : "taking longer than usual (" + elapsedSecs + " s so far)";
    const stages = {
      delivering: "asking the agent to write the handoff",
      writing: "prompt delivered, the agent is writing handoff_latest.md",
      ready: "handoff file written, finishing up",
      resetting: "starting a fresh session",
      resuming: "fresh session started, sending it the handoff",
    };
    const held = heldCount ? " Your " + heldCount + " message" + (heldCount > 1 ? "s are" : " is") + " kept and sent afterwards." : " Messages you type are kept and sent afterwards.";
    return "Handoff in progress (" + eta + "): " + (stages[stage] || stage) + "." + held;
  }

  // The "held until the handoff finishes" user messages (guards.js parkedQueues: agentPath -> { items, at }) are
  // written to disk after every change so an app restart in the middle of a handoff does not lose them.
  function serializeHeld(map) {
    const out = {};
    for (const [ap, v] of map.entries()) if (v && Array.isArray(v.items) && v.items.length) out[ap] = { items: v.items.filter((x) => typeof x === "string"), at: v.at || 0 };
    return JSON.stringify(out);
  }
  // Returns Map(agentPath -> { items, at }). `at` is forced to 0 so the restore tick treats loaded items as old
  // (a restart ended the flow that parked them).
  function parseHeld(json) {
    const m = new Map();
    try {
      const o = JSON.parse(json);
      for (const ap of Object.keys(o || {})) {
        const v = o[ap];
        if (v && Array.isArray(v.items)) {
          const items = v.items.filter((x) => typeof x === "string" && x);
          if (items.length) m.set(ap, { items, at: 0 });
        }
      }
    } catch (e) { /* corrupt file: start empty */ }
    return m;
  }

  // v1.68.2 (B1): while a handoff flow is running (saving / resetting / resuming) or a fresh session still waits for
  // its resume message, a message the user types must be HELD even if the agent is idle at that moment - an idle
  // agent used to take the "send now" branch and the text went into the dying pty or the old conversation.
  function flowHoldsMessages(flow, hasPendingResume) {
    if (hasPendingResume) return true;
    return !!flow && (flow.phase === "saving" || flow.phase === "resetting" || flow.phase === "resuming");
  }
  // v1.68.2 (B2): a second handoff request (the "write it now" nudge) may only be typed once the FIRST request is
  // confirmed in the transcript. While the first is unconfirmed (it may sit unsent in the input box) a second
  // prompt would reach the fresh session next to it as a duplicate request.
  // v1.69.1 (M2): if the first request was never confirmed (gave up after its attempts, or errored), ONE nudge is
  // allowed after a bounded wait (waitMs after the delivery settled) and only when nothing of the first request can
  // still be pending: its text is not in the CLI input box and not in the app queue. Otherwise the flow would just
  // idle until the 12-minute timeout.
  function mayNudge(flow, nowMs, state) {
    if (!flow || flow.deliveryPending) return false;
    if (flow.delivery && flow.delivery.delivered === true) return true;
    if (flow.delivery && flow.delivery.aborted) return false;
    const st = state || {};
    const waitMs = st.waitMs == null ? 60000 : st.waitMs;
    if (!flow.deliverySettledAt || (nowMs || Date.now()) - flow.deliverySettledAt < waitMs) return false;
    if (st.inputHolds !== false || st.queued) return false;     // unknown or present: may still land
    return !flow.unconfirmedNudged;
  }
  // v1.69.1 (H1): how restored (held) messages are handed to a session. A working agent gets them mid-turn, exactly
  // like a normal send; an idle one drains through its queue; a dialog on screen or mid-turn delivery switched off
  // keeps the old queue behaviour.
  function restoreRoute(s) {
    if (!s || !s.started) return "queue";   // v1.69.3 (M1): no live pty yet: never write, keep them for the queue path
    if (!s.working) {
      // v1.69.2 (B-L1): an idle agent with an empty app queue and a live link: send now (first one normal, the rest
      // mid-turn) instead of leaving items in the queue, where a message typed in the next second waited for the whole turn
      return s.midTurnOk && !s.dialogOpen && s.queueLen === 0 && !s.linkHeld ? "direct" : "queue";
    }
    return s.midTurnOk && !s.dialogOpen ? "midturn" : "queue";
  }
  // v1.69.2 (B-N1): does the CLI input box (the last prompt line of the screen tail, escape codes already removed)
  // hold text a person typed? A keep-going nudge is never typed on top of a draft. Best effort: fails towards "draft".
  function draftInInputBox(tail) {
    const lines = String(tail || "").split(/[\r\n]+/).filter((l) => l.trim());
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 40); i--) {
      const m = /^[\s\u2502|]*[>\u276f]\s?(.*?)\s*[\u2502|]?\s*$/.exec(lines[i]);
      if (!m) continue;
      const c = m[1].trim();
      if (!c) return false;
      if (/^Try "/.test(c) || /^\? for shortcuts/.test(c)) return false;   // the CLI's own placeholder
      return true;
    }
    return false;
  }

  // v1.69.3 (M2): does the screen tail show THIS nudge (its whole text, which starts with a unique hid marker) sitting at
  // the live bottom? A stale echo of an earlier nudge has another hid, so it never matches. Box borders and whitespace
  // (wrapped lines) are ignored; at most 300 characters may follow it.
  function boxHoldsNudge(tail, body) {
    const hid = /\[hid:[^\]]+\]/.exec(String(body || ""));
    if (!hid) return false;
    const norm = (x) => String(x || "").replace(/[\s\u2502|]/g, "");
    const t = norm(tail), b = norm(body);
    if (b.length < 20) return false;
    const i = t.lastIndexOf(b);
    if (i < 0) return false;
    return t.length - (i + b.length) <= 300;
  }

  // v1.111.2: only a real usage/rate limit may pause the 12-minute handoff clock. getHaltInfo() is non-null for ANY halted
  // turn (API 500, expired login...), and those never recover by waiting: a Video Editing agent stopped by a server_error sat
  // in "saving" for 7+ hours and, because one flow at a time runs fleet-wide, blocked every other agent's auto-handoff.
  function haltPausesFlow(halt) {
    if (!halt) return false;
    if (halt.kind) return halt.kind === "rate_limit";
    return !!(halt.rateLimitType || halt.resetsAt);   // older shape without kind
  }
  const FLOW_LIMIT_MS = 12 * 60 * 1000;      // active time the agent gets to write the handoff
  const FLOW_HARD_CAP_MS = 45 * 60 * 1000;   // absolute wall-clock cap, pauses or not
  // -> null (keep waiting) | "limit" (12 active minutes used) | "cap" (45 minutes wall clock)
  function flowTimeoutKind(flow, nowMs, opts) {
    if (!flow) return null;
    const o = opts || {};
    const age = (nowMs == null ? Date.now() : nowMs) - flow.startedAt;
    if (age > (o.capMs || FLOW_HARD_CAP_MS)) return "cap";
    if (age - (flow.pausedMs || 0) > (o.limitMs || FLOW_LIMIT_MS)) return "limit";
    return null;
  }

  // v1.111.2: Restart Session may drop a flow only while it is saving/failed/done (or absent). "resetting"/"resuming" belong to
  // tickResume's own recovery; clearing pendingResume there could leave the restarted agent without its resume message.
  function mayClearOnRestart(flow) {
    return !flow || flow.phase === "saving" || flow.phase === "failed" || flow.phase === "done";
  }

  // v1.181.4: an agent NOT on screen never refreshes session.transcriptWorking (rebuildChatView runs for the shown agent only),
  // so a message queued for it while busy (the auto-handoff prompt, 8 times since 29 Nov: Specs, Video Editing) waited forever
  // behind a stale "working". The renderer's background sweep reads the transcript activity and asks this whether to send the
  // head of the queue. idleReads = consecutive sweeps (>= 6 s apart) that saw the turn ended: 2 are needed, so a prompt is never
  // typed in the ~4 s Stop-hook window right after end_turn; a pty that keeps drawing (spinner of a background task) gets 4.
  function bgQueueDrain(s) {
    if (!s || s.isActive || !s.started || !s.queueLen || s.holding || s.dialogOpen) return "skip";
    if (s.flowActive && !s.headIsFlowOwn) return "skip"; // during a handoff only the flow's own prompt may go to the old session
    if (s.working) return "wait";
    if ((s.idleReads || 0) < 2) return "wait";
    if (s.busy && (s.idleReads || 0) < 4) return "wait";
    return "drain";
  }

  const api = { subagentDecision, bgQueueDrain, SUBAGENT_DEFER_CEILING, mayClearOnRestart, haltPausesFlow, flowTimeoutKind, FLOW_LIMIT_MS, FLOW_HARD_CAP_MS, REQUIRED_SECTIONS, flowHoldsMessages, mayNudge, restoreRoute, draftInInputBox, boxHoldsNudge, handoffPrompt, nudgePrompt, fileReady, estimateSecs, progressText, serializeHeld, parseHeld };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (typeof window !== "undefined") window.HandoffLogic = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
