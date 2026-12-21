// Slash commands in the chat box (v1.203.0). Pure logic, no DOM: the command list, the filter for the pick-list and the
// classification used on send. Words (en + he) live here too so tests can check both languages.
//   interactive = opens a menu that only draws in the terminal tab;  text = answers as normal text;  dangerous = needs a confirm.
/* global module */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SlashCommands = factory();
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  const COMMANDS = [
    { name: "/mcp", kind: "interactive", en: "Show and manage connected tools (MCP servers)", he: "הצגה וניהול של כלים מחוברים (שרתי MCP)" },
    { name: "/config", kind: "interactive", en: "Open the settings menu", he: "פתיחת תפריט ההגדרות" },
    { name: "/permissions", kind: "interactive", en: "See and change what this agent may do without asking", he: "צפייה ושינוי של מה שהסוכן רשאי לעשות בלי לשאול" },
    { name: "/model", kind: "interactive", en: "Choose the AI model", he: "בחירת מודל הבינה המלאכותית" },
    { name: "/resume", kind: "interactive", en: "Pick an earlier conversation to continue", he: "בחירת שיחה קודמת להמשך" },
    { name: "/help", kind: "interactive", en: "Show help and the list of commands", he: "הצגת עזרה ורשימת הפקודות" },
    { name: "/context", kind: "text", en: "Show how full the conversation memory is", he: "הצגת מידת המילוי של זיכרון השיחה" },
    { name: "/cost", kind: "text", en: "Show how much this session has used", he: "הצגת הצריכה של השיחה הזו" },
    { name: "/status", kind: "text", en: "Show version, model and connection status", he: "הצגת גרסה, מודל ומצב החיבור" },
    { name: "/compact", kind: "text", en: "Shrink the conversation to free up memory", he: "קיצור השיחה כדי לפנות זיכרון" },
    { name: "/clear", kind: "dangerous", en: "Wipe the conversation and start fresh", he: "מחיקת השיחה והתחלה מחדש" },
  ];
  const ALIASES = { "/reset": "/clear", "/new": "/clear" };
  const STR = {
    en: {
      dir: "ltr",
      terminalNote: "This opens a menu in the terminal tab.", openTerminal: "Open terminal", dismiss: "Dismiss",
      confirmTitle: "Clear the conversation?", confirmText: "This kills running helper agents and loses their reports. Continue?",
      cancel: "Cancel", continue: "Continue", pickLabel: "Commands",
    },
    he: {
      dir: "rtl",
      terminalNote: "הפקודה הזו פותחת תפריט בלשונית הטרמינל.", openTerminal: "פתיחת הטרמינל", dismiss: "סגירה",
      confirmTitle: "לנקות את השיחה?", confirmText: "זה עוצר סוכני עזר שרצים ומאבד את הדוחות שלהם. להמשיך?",
      cancel: "ביטול", continue: "המשך", pickLabel: "פקודות",
    },
  };
  const strings = (lang) => STR[lang] || STR.en;

  // The word typed after the slash, only while the text is a single "/word" with no space yet (the pick-list stage).
  function pickQuery(text) {
    const m = /^\/([A-Za-z]*)$/.exec(String(text || ""));
    return m ? m[1].toLowerCase() : null;
  }
  function filter(text) {
    const q = pickQuery(text);
    if (q === null) return [];
    const starts = COMMANDS.filter((c) => c.name.slice(1).startsWith(q));
    const rest = COMMANDS.filter((c) => !starts.includes(c) && c.name.slice(1).includes(q));
    return starts.concat(rest);
  }
  // Whole message -> { kind, name } or null for a normal message. Only the first line counts, arguments are allowed
  // ("/model opus"); a path such as "/etc/hosts" or "/ x" is not a command, nor is a command inside a longer text.
  function classify(text) {
    const t = String(text || "").trim();
    if (!t.startsWith("/")) return null;
    const m = /^(\/[A-Za-z]+)(?:[ \t]+[^\n]*)?$/.exec(t);
    if (!m) return null;
    let name = m[1].toLowerCase();
    name = ALIASES[name] || name;
    const c = COMMANDS.find((x) => x.name === name);
    if (!c) return null;
    // "/model opus" sets it directly (no menu); "/resume x" and "/help x" likewise stay as typed. Only the bare form opens a menu.
    const bare = t.length === m[1].length;
    if (c.kind === "interactive" && !bare) return { kind: "text", name: c.name };
    return { kind: c.kind, name: c.name };
  }
  // Raw "/clear"-like alias that would also wipe the session: anything dangerous, bare or with arguments.
  const needsConfirm = (text) => { const c = classify(String(text || "").trim().split("\n")[0].trim()); return !!c && c.kind === "dangerous"; };
  const opensTerminalMenu = (text) => { const c = classify(text); return !!c && c.kind === "interactive"; };
  // Keyboard model of the pick-list: index after a key, -1 = nothing to do.
  function moveSelection(index, count, key) {
    if (!count) return 0;
    if (key === "ArrowDown") return (index + 1) % count;
    if (key === "ArrowUp") return (index - 1 + count) % count;
    return index;
  }
  return { COMMANDS, ALIASES, STR, strings, pickQuery, filter, classify, needsConfirm, opensTerminalMenu, moveSelection };
});
