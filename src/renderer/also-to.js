// ALSO-TO NORMALISER (v1.194.2, Security, 2026-12-10). The ONE rule for a multi-agent ask card's also_to list (ask_iddo.py add --also-to "A,B").
// Used by main (src/dockAsks.js: dock rows + the shown check, src/sealedAnswers.js: the seal gate) AND the main window (answer-once.js: card text,
// shown binding, delivery), so what the owner SEES is exactly the list that is checked, sealed and delivered to.
// Rule: strings only; control and bidi characters removed; whitespace collapsed and trimmed; max 60 chars; case-insensitive dedupe; the asker's own
// name skipped; at most 5. Not an array -> []. Loaded as a plain <script> (window.AlsoTo) or with require().
(function (root) {
  "use strict";
  var MAX = 5, MAX_LEN = 60;
  var BAD = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/g;
  function clean(s) { s = String(s).replace(BAD, " ").replace(/\s+/g, " ").trim(); return s.length > MAX_LEN ? s.slice(0, MAX_LEN).trim() : s; }
  function key(s) { return clean(s == null ? "" : s).toLowerCase(); }
  function normalize(list, asker) {
    var out = [], seen = {}; var own = key(asker); if (own) seen[own] = 1;
    if (!Array.isArray(list)) return out;
    for (var i = 0; i < list.length && out.length < MAX; i++) {
      if (typeof list[i] !== "string") continue;
      var n = clean(list[i]), k = n.toLowerCase();
      if (!n || seen[k]) continue;
      seen[k] = 1; out.push(n);
    }
    return out;
  }
  // true when two lists normalise to the same names in the same order (asker given for both)
  function same(a, aAsker, b, bAsker) { return JSON.stringify(normalize(a, aAsker)) === JSON.stringify(normalize(b, bAsker)); }
  var api = { normalize: normalize, same: same, MAX: MAX, MAX_LEN: MAX_LEN };
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.AlsoTo = api;
})(typeof window !== "undefined" ? window : this);
