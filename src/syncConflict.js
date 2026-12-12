// The sync client writes "Name (HOST's conflicted copy DATE).json" after a sync clash. Those files are stale
// duplicates (one once hid a real agent score in ARGUS): no reader of shared_reports may treat them as data.
"use strict";
const isSyncConflictCopy = (n) => /conflicted copy/i.test(String(n == null ? "" : n));
module.exports = { isSyncConflictCopy };
