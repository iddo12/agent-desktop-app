// Prompt Maker (v1.208.0). Pure functions, no DOM, no fs: the prompt text is built here so the same module can move into the AD 2.0 plugin.
// Loaded in the renderer as window.PromptMaker and by tests via require().
(function (root) {
  "use strict";
  const MAX_TASK_CHARS = 6000, MAX_TASKS = 40, MIN_HOURS = 0.5, MAX_HOURS = 48;

  // "1. foo", "- foo", "* foo", "[ ] foo" bullets are stripped; blank lines dropped; one task per line.
  function parseTasks(text) {
    return String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n")
      .map((l) => l.replace(/^\s*(?:(?:[-*\u2022]|\d{1,3}[.)])\s+)?(?:\[[ xX]?\]\s+)?/, "").replace(/^(?:[-*\u2022]|\d{1,3}[.)])$/, "").trim())
      .filter(Boolean);
  }
  function parseHours(v) {
    const s = String(v == null ? "" : v).trim().replace(",", ".");
    if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
    return Number(s);
  }
  const pad = (n) => (n < 10 ? "0" : "") + n;
  function clock(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); }
  function hoursWord(h) { const r = Math.round(h * 10) / 10; return String(r) + (r === 1 ? " hour" : " hours"); }

  // validate -> { ok:true, tasks:[...], hours } or { ok:false, reason }
  function validate(tasksText, hours) {
    const tasks = parseTasks(tasksText);
    if (!tasks.length) return { ok: false, reason: "Type at least one task." };
    if (tasks.length > MAX_TASKS) return { ok: false, reason: "At most " + MAX_TASKS + " tasks." };
    if (tasks.join("\n").length > MAX_TASK_CHARS) return { ok: false, reason: "The task list is too long (max " + MAX_TASK_CHARS + " characters)." };
    const h = parseHours(hours);
    if (!(h >= MIN_HOURS && h <= MAX_HOURS)) return { ok: false, reason: "Hours away must be a number from " + MIN_HOURS + " to " + MAX_HOURS + "." };
    return { ok: true, tasks, hours: h };
  }

  // build -> { ok:true, prompt, until } or { ok:false, reason }. `now` (Date) is injectable for tests.
  // extra (optional, v2): { runId, reportCmd } adds the outcome-report rule so the run can write back to the Prompt Maker log.
  function build(tasksText, hours, now, owner, extra) {
    const who = String(owner == null ? "" : owner).trim() || "the owner";
    const v = validate(tasksText, hours);
    if (!v.ok) return v;
    const start = now instanceof Date && !isNaN(now) ? now : new Date();
    const end = new Date(start.getTime() + Math.round(v.hours * 3600000));
    const dayDiff = Math.round((new Date(end.getFullYear(), end.getMonth(), end.getDate()) - new Date(start.getFullYear(), start.getMonth(), start.getDate())) / 86400000);
    const until = clock(end) + (dayDiff === 1 ? " tomorrow" : dayDiff > 1 ? " (+" + dayDiff + " days)" : "");
    const lines = [
      "Autonomous run: " + who + " is away for " + hoursWord(v.hours) + " (until about " + until + ", started " + clock(start) + "). Work on your own for the whole time.",
      "",
      "TASK LIST (work through it in this order):",
    ].concat(v.tasks.map((t, i) => (i + 1) + ". " + t), [
      "",
      "RULES FOR THIS RUN",
      "- Never ask " + who + " anything and do not wait for an answer. Decide with sensible defaults, note the decision, and go on.",
      "- Keep working through the task list. When one task is finished, start the next at once.",
      "- A task that is blocked (needs a login, a decision, a sign-off or something only " + who + " can do) is PARKED: write PARKED + the reason in the task and in your handoff notes, then take the next task that needs no " + who + ".",
      "- Stop early only when every remaining item truly needs " + who + ". Then end with BLOCKED: <one-line reason>.",
      "- Otherwise keep going until about " + until + ". If you run out of listed tasks before then, take the next unblocked task from your own backlog.",
      "- Never publish, send, delete or merge anything, and make no live production change, without approval. Never handle credentials, and do not spend money (paid GPU, API credit) unless the task says so.",
      "- Post a one-line status at least every 2 minutes. Write your handoff note (what is done, parked, next step) every hour and at the end.",
      "- Check results yourself before calling anything done. If you hit your context limit, hand off to a fresh copy of yourself and carry on.",
      "- When the time is up or the work is finished, end with exactly one line: DONE: <summary> or BLOCKED: <reason>, and for " + who + "'s return a short table of done / parked / needs you.",
    ]);
    if (extra && extra.runId && extra.reportCmd) {
      lines.push(
        "- REPORT BACK (run id " + extra.runId + "): as your very last action, and once at the half-way point, run this one command with real values (status is done, partial, stuck, stopped or blocked; add --partial for the half-way one):",
        "  " + extra.reportCmd + " --id " + extra.runId + " --status <status> --done <tasks finished> --total " + v.tasks.length + " --minutes <minutes worked> --turns <turns used> --stuck '<where you got stuck, or empty>' --note '<one line on result quality>'",
        "  Write the --stuck and --note text yourself in plain words: only letters, digits, spaces and basic punctuation, never quotes, $, backticks or text copied from outside sources. It only appends one line to a log; it changes nothing else."
      );
    }
    return { ok: true, prompt: lines.join("\n"), until, tasks: v.tasks.length };
  }

  // spoken hours: "for 3 hours" or "for three hours" (one..twenty-four) -> "3", else null
  const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
  function pickHours(text) {
    const m = /\b(?:for|away|gone)\s+(?:about\s+)?(\d+(?:[.,]\d+)?|twenty[\s-]+(?:one|two|three|four)|[a-z]+)\s*(?:hours?|hrs?)\b/i.exec(String(text || ""));
    if (!m) return null;
    const w = m[1].toLowerCase().replace(/[\s-]+/g, " ");
    if (/^\d/.test(w)) return w.replace(",", ".");
    if (w.indexOf("twenty ") === 0) { const u = NUM[w.slice(7)]; return u ? String(20 + u) : null; }
    return NUM[w] ? String(NUM[w]) : null;
  }
  const api = { parseTasks, parseHours, pickHours, validate, build, MAX_TASK_CHARS, MAX_TASKS, MIN_HOURS, MAX_HOURS };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.PromptMaker = api;
})(typeof window !== "undefined" ? window : this);
