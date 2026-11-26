// All words of the "Known problems" banner (v1.165.0), by language, keyed by the catalog id in src/knownProblems.js.
// Same shape as bug-report-strings.js. Hebrew copy is a first translation, to be glanced at by a Hebrew reader.
/* global module */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.KnownProblemsStrings = factory();
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";
  const lang = {
    en: {
      dir: "ltr", dismiss: "Dismiss",
      fixFailed: "That did not open. Follow the steps above by hand.",
      stubbed: "Test mode: the fix was recorded, nothing was opened.",
      problems: {
        "cfa-blocked": {
          title: "Windows is blocking Agent Desktop from saving files",
          text: "Windows Security (Controlled Folder Access) stopped the app from writing to a protected folder such as Desktop or Documents. To allow it: Virus & threat protection > Manage ransomware protection > Allow an app through Controlled folder access > Add an allowed app > choose Agent Desktop.",
          button: "Open Windows Security",
        },
        "node-missing": {
          title: "Node.js is not installed",
          text: "Agent Desktop needs Node.js to install and update its parts. Install the Node.js LTS version, then restart Agent Desktop.",
          button: "Open the Node.js download page",
        },
      },
    },
    he: {
      dir: "rtl", dismiss: "סגירה",
      fixFailed: "זה לא נפתח. אפשר לבצע את השלבים שלמעלה ידנית.",
      stubbed: "מצב בדיקה: התיקון נרשם, שום דבר לא נפתח.",
      problems: {
        "cfa-blocked": {
          title: "Windows חוסם את Agent Desktop משמירת קבצים",
          text: "אבטחת Windows (גישה מבוקרת לתיקיות) מנעה מהאפליקציה לכתוב לתיקייה מוגנת כמו שולחן העבודה או המסמכים. כדי לאפשר: הגנה מפני וירוסים ואיומים > ניהול הגנה מפני תוכנות כופר > התרת אפליקציה דרך גישה מבוקרת לתיקיות > הוספת אפליקציה מותרת > בחירת Agent Desktop.",
          button: "פתיחת אבטחת Windows",
        },
        "node-missing": {
          title: "Node.js לא מותקן",
          text: "Agent Desktop צריך את Node.js כדי להתקין ולעדכן את החלקים שלו. יש להתקין את גרסת ה-LTS של Node.js ואז להפעיל מחדש את Agent Desktop.",
          button: "פתיחת דף ההורדה של Node.js",
        },
      },
    },
  };
  const pick = (code) => lang[code] || lang.en;
  return { lang, pick };
});
