// v1.178.0: where the Terminal tab's dark bottom mask should start - the PARSER (shared by the renderer and the tests; no DOM).
// Before: #terminal-bottom-mask was a FIXED 92 px (~5 rows) cover meant to hide Claude Code's own input box (the app's
// chat box replaces it). The CLI's bottom layout is not a fixed height: while a tool runs, the spinner / live tool box sits
// right above the input box, and when the footer under the box is short the fixed 5 rows reached up and covered it. Iddo,
// 2026-11-30 ("again"): the running PowerShell box looked cut off, so he could not tell whether the agent was stuck.
// Now: find the CLI input box in the visible rows and cover exactly from its top border down. No box found (scrolled up,
// a permission dialog, an unknown layout) -> cover nothing: showing the redundant CLI box is harmless, hiding live output is not.
(function (root) {
  "use strict";

  const RULE_CHARS = /^[─━═╌╍┄┅┈┉╭╮╰╯┌┐└┘╴╶╸╺-]+$/;
  const PROMPT_RE = /^[│|]?\s*[>❯›]/;   // "> ", "❯ ", "› ", optionally inside a "│" side border
  const SCAN_ROWS = 16;      // only the bottom of the screen can hold the input box
  const MAX_BOX_ROWS = 12;   // a long multi-line draft in the CLI box; anything taller is not the box
  const FOOTER_MAX = 4;      // non-blank footer/status rows allowed under the box (Optimization review 2026-11-30)

  // a horizontal border row: mostly box-drawing dashes, at least 20 of them
  function isRule(line) {
    const s = String(line || "").trim();
    return s.length >= 20 && RULE_CHARS.test(s);
  }
  function isPrompt(line) { return PROMPT_RE.test(String(line || "").trim()); }

  // lines: the visible rows, top to bottom. Returns the row index of the input box's top border, or -1.
  // The box = a rule row, directly followed by a prompt row, closed by another rule row within MAX_BOX_ROWS.
  // Picks the LOWEST such box, so a quoted "> ..." under a divider higher up in the output never wins.
  // The closing rule must sit at the screen bottom (at most FOOTER_MAX non-blank rows under it; trailing blank rows are free):
  // Claude Code draws markdown '---' as a full-width rule and '> ' blockquotes, so hr / quote / hr with live output after it
  // is NOT the input box (Optimization review: it would hide exactly the output this fix is about).
  function findInputBoxTop(lines) {
    const rows = Array.isArray(lines) ? lines : [];
    const from = Math.max(0, rows.length - SCAN_ROWS);
    let last = rows.length - 1;
    while (last >= 0 && !String(rows[last] || "").trim()) last--;
    for (let top = rows.length - 3; top >= from; top--) {
      if (!isRule(rows[top]) || !isPrompt(rows[top + 1])) continue;
      for (let b = top + 2; b < rows.length && b <= top + 1 + MAX_BOX_ROWS; b++) {
        if (isRule(rows[b])) { if (last - b <= FOOTER_MAX) return top; break; }
      }
    }
    return -1;
  }

  // Mask geometry in px. screenTop/rowHeight: the xterm screen's top edge and row height; maskBottom: the mask's bottom edge
  // (all in the same coordinate space). Returns { show, height }.
  function maskGeometry(top, screenTop, rowHeight, maskBottom) {
    if (!(top >= 0) || !(rowHeight > 0)) return { show: false, height: 0 };
    const h = Math.round(maskBottom - (screenTop + top * rowHeight));
    return h > 0 ? { show: true, height: h } : { show: false, height: 0 };
  }

  const api = { isRule, isPrompt, findInputBoxTop, maskGeometry, SCAN_ROWS, MAX_BOX_ROWS, FOOTER_MAX };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.TerminalMask = api;
})(typeof window !== "undefined" ? window : globalThis);
