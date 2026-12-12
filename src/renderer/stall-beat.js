"use strict";
// Stall watch, page side (see src/stallWatch.js). A 1 s timer measures how late it fires. While the window is visible, lateness of
// 500 ms or more means the page's own thread was busy (a heavy redraw, a flood of terminal output) and is reported to the main
// process, which adds it to stall-watch.jsonl as kind "renderer". Nothing is sent while all is well.
(function () {
  if (!window.api || typeof window.api.stallReport !== "function") return;
  const TICK = 1000, MIN = 500;
  let last = Date.now(), wasVisible = document.visibilityState === "visible";
  document.addEventListener("visibilitychange", () => { last = Date.now(); wasVisible = false; }); // hidden pages have slowed timers: skip that tick
  setInterval(() => {
    const now = Date.now(), late = now - last - TICK, visible = document.visibilityState === "visible";
    last = now;
    if (visible && wasVisible && late >= MIN) { try { window.api.stallReport({ ms: late }); } catch (e) { /* diagnostics only */ } }
    wasVisible = visible;
  }, TICK);
})();
