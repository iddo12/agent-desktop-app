// v1.185.0 History replay: draws a session's blocks with the live chat's own classes and helpers (renderRichText,
// splitAnnotatedSections, handoffLabelFor, irisIncomingFor, formatBlockTime ... from renderer.js, all shared globals), so a
// replay looks like the live chat: the owner's messages in the yellow bubble on the right, the agent's without a box, merged
// "ran 4 tools" lines, the red handoff marker. Same block shape as renderChatBlocks() takes (archive.js blocksFromEntries).
// The live path adds windowing, reconcile and pending bubbles; a replay is static, so none of that is needed here.
(function () {
  "use strict";
  const TOOL_LINE_RE = /^\[used tool: (.+)\]$/;
  const WINDOW = 400; // newest blocks drawn first; "Show earlier" widens, same as the live chat (CHAT_RENDER_WINDOW)

  function toolSummary(names) {
    const order = [], counts = new Map();
    for (const n of names) { if (!counts.has(n)) order.push(n); counts.set(n, (counts.get(n) || 0) + 1); }
    const summary = order.map((n) => (counts.get(n) > 1 ? n + " ×" + counts.get(n) : n)).join(" · ");
    return names.length === 1 ? "ran " + summary : "ran " + names.length + " tools: " + summary;
  }

  function timeEl(ts) {
    const t = document.createElement("span");
    t.className = "chat-block-time";
    t.textContent = formatBlockTime(ts);
    return t;
  }

  function drawBlock(container, block) {
    const text = block.lines.join("\n").trim();
    if (!text) return;
    if (block.role === "reset") {
      const wrap = document.createElement("div");
      wrap.className = "chat-reset-marker";
      const head = document.createElement("div");
      head.className = "chat-reset-head";
      head.textContent = "AUTOMATIC HANDOFF" + (block.timestamp ? " - " + formatBlockTime(block.timestamp) : "") + " - lessons carried over from the conversation above - show lessons";
      head.style.cursor = "pointer";
      const body = document.createElement("div");
      body.className = "chat-reset-body";
      body.hidden = true;
      renderRichText(body, text, { markdown: true });
      head.addEventListener("click", () => {
        body.hidden = !body.hidden;
        head.textContent = head.textContent.replace(/(hide|show) lessons$/, body.hidden ? "show lessons" : "hide lessons");
      });
      wrap.append(head, body);
      container.appendChild(wrap);
      return;
    }
    if (block.role === "agent" && HAS_ANSWER_SECTION_MARKER_RE.test(text)) {
      const wrapper = document.createElement("div");
      wrapper.className = "chat-bubble chat-bubble-agent chat-bubble-annotated";
      for (const section of splitAnnotatedSections(text)) {
        const sectionEl = document.createElement("div");
        sectionEl.className = "chat-answer-section chat-answer-" + section.kind;
        renderRichText(sectionEl, section.text, { markdown: true });
        wrapper.appendChild(sectionEl);
      }
      if (block.timestamp) wrapper.appendChild(timeEl(block.timestamp));
      addCopyButton(wrapper, () => text, "bubble-copy-btn");
      markRtlBubble(wrapper, text);
      container.appendChild(wrapper);
      return;
    }
    const el = document.createElement("div");
    const handoffLabel = block.role === "user" ? handoffLabelFor(text) : null;
    const irisIn = block.role === "user" && !handoffLabel ? irisIncomingFor(text) : null;
    el.className = block.role === "status" ? "chat-status-line" : "chat-bubble chat-bubble-" + block.role + (handoffLabel ? " chat-bubble-handoff" : "") + (irisIn ? " chat-bubble-iris" : "");
    if (handoffLabel) {
      el.textContent = handoffLabel;
    } else if (irisIn) {
      const head = document.createElement("div");
      head.className = "chat-iris-head";
      head.textContent = "FROM " + irisIn.who.toUpperCase() + " · IRIS";
      const sub = document.createElement("div");
      sub.className = "chat-iris-sub";
      sub.textContent = irisIn.kind + " from the other side - this agent is reading it. Not written by " + (window.AppCfg ? window.AppCfg.owner() : "the user") + ".";
      el.append(head, sub);
    } else if (block.role === "user" && renderLongMessageInto(el, text)) {
      // a long owner message the CLI stored as a file reference: show his words (from the cache), as the live chat does
    } else {
      renderRichText(el, text, { markdown: block.role !== "status" });
      if (block.role === "user") ensureLongMessageCached(text);
    }
    if (block.timestamp && block.role !== "status") el.appendChild(timeEl(block.timestamp));
    if (block.role !== "status") addCopyButton(el, () => text, "bubble-copy-btn");
    if (block.role === "agent") markRtlBubble(el, text);
    container.appendChild(el);
  }

  // Merges runs of "[used tool: X]" lines exactly like the live chat. Returns the drawn items' count.
  function drawBlocks(container, blocks, shown) {
    container.innerHTML = "";
    const total = blocks.length;
    const start = Math.max(0, total - (shown || WINDOW));
    if (start > 0) {
      const more = document.createElement("div");
      more.className = "chat-earlier";
      const btn = document.createElement("button");
      btn.className = "chat-earlier-btn";
      btn.textContent = "Show earlier (" + start.toLocaleString("en-US") + " lines above)";
      btn.addEventListener("click", () => drawBlocks(container, blocks, (shown || WINDOW) + WINDOW * 2));
      more.appendChild(btn);
      container.appendChild(more);
    }
    for (let i = start; i < total; i++) {
      const b = blocks[i];
      const t = b.lines.join("\n").trim();
      if (b.role === "status" && TOOL_LINE_RE.test(t)) {
        const names = [];
        let j = i;
        while (j < total) {
          const m = TOOL_LINE_RE.exec(blocks[j].lines.join("\n").trim());
          if (blocks[j].role !== "status" || !m) break;
          names.push(m[1]);
          j++;
        }
        i = j - 1;
        const line = document.createElement("div");
        line.className = "chat-status-line chat-tools-line";
        line.textContent = toolSummary(names);
        container.appendChild(line);
        continue;
      }
      drawBlock(container, b);
    }
  }

  window.HistoryChat = { drawBlocks, toolSummary };
})();
