// ALSO-TO NORMALISER (v1.194.2, Security, 2026-12-10). The ONE rule for a multi-agent ask card's also_to list (ask_iddo.py add --also-to "A,B").
// Used by main (src/dockAsks.js: dock rows + the shown check, src/sealedAnswers.js: the seal gate AND the v2 seal) AND the main window (answer-once.js:
// card text, shown binding, delivery), so what the owner SEES is exactly the list that is checked, sealed and delivered to.
// Rule: strings only; invisible / control / bidi / filler / variation-selector / tag characters removed, NFKC, removed again (NFKC can make a filler);
// whitespace collapsed and trimmed; max 60 UTF-16 units, never cutting a surrogate pair; case-insensitive dedupe; the asker's own name skipped; at most 5.
// Not an array -> []. Loaded as a plain <script> (window.AlsoTo) or with require().
// v1.194.3: the v2 seal signs JSON.stringify(normalize(...)). shared_tools\sealed_verify.py also_to_normalize() is the SAME rule in Python: change both.
/* global module */
(function (root) {
  "use strict";
  var MAX = 5, MAX_LEN = 60;
  // C0/C1 controls, soft hyphen, Arabic letter mark, Hangul fillers (U+115F, U+1160, U+3164), Mongolian vowel separator, zero-width and bidi marks,
  // line/paragraph separators, word joiner..invisible operators, variation selectors U+FE00-FE0F, BOM, tag characters U+E0000-E007F (surrogates DB40 DC00-DC7F)
  function hx(c) { return "\\u" + ("000" + c.toString(16)).slice(-4); }
  function cls(ranges) { return "[" + ranges.map(function (r) { return hx(r[0]) + "-" + hx(r[1]); }).join("") + "]"; }
  // SPACE: controls, line/paragraph separators and bidi embeddings become a space. GONE: invisible characters are removed outright ("S<soft hyphen>EO" = "SEO").
  var SPACE = new RegExp(cls([[0x0, 0x1f], [0x7f, 0x9f], [0x2028, 0x202e]]) + "+", "g");
  var GONE = new RegExp("(?:" + cls([[0xad, 0xad], [0x61c, 0x61c], [0x115f, 0x1160], [0x180e, 0x180e], [0x200b, 0x200f], [0x2060, 0x2069], [0x3164, 0x3164], [0xfe00, 0xfe0f], [0xfeff, 0xfeff]]) + "|" + hx(0xdb40) + "[" + hx(0xdc00) + "-" + hx(0xdc7f) + "])+", "g");
  // v1.194.4 (review3 LOW-2): unpaired surrogates are removed FIRST (before anything else can bring two halves together); Python _ALSO_LONE is the same.
  var LONE = new RegExp("[" + hx(0xd800) + "-" + hx(0xdbff) + "](?![" + hx(0xdc00) + "-" + hx(0xdfff) + "])|(?<![" + hx(0xd800) + "-" + hx(0xdbff) + "])[" + hx(0xdc00) + "-" + hx(0xdfff) + "]", "g");
  function strip(s) { return s.replace(LONE, "").replace(SPACE, " ").replace(GONE, ""); }
  function clean(s) {
    s = strip(String(s));
    if (typeof s.normalize === "function") s = strip(s.normalize("NFKC"));   // NFKC can turn U+3164 into U+1160, a space-like letter into a space: strip again
    s = s.replace(/\s+/g, " ").trim();
    if (s.length > MAX_LEN) { s = s.slice(0, MAX_LEN); var c = s.charCodeAt(s.length - 1); if (c >= 0xd800 && c <= 0xdbff) s = s.slice(0, -1); s = s.trim(); }
    return s;
  }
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
  var api = { normalize: normalize, same: same, clean: clean, key: key, MAX: MAX, MAX_LEN: MAX_LEN };
  if (typeof module === "object" && module && module.exports) module.exports = api;
  else root.AlsoTo = api;
})(typeof window !== "undefined" ? window : this);
