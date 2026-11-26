// Pure usage hard-stop decision for keep-going nudges (extracted from main.js so it can be tested).
// c = confirmed rate limits {sevenDay,fiveHour:{usedPct}}, um = usage_now.json, lim = stop percentage, nowMs = clock.
// v1.160.1 (owner, 2026-11-15): while the owner's full-throttle override is live (um.fleetThrottle.override.until in the future),
// only the 5-hour wall stops nudges; the weekly (7d) term is ignored. Found live: Specs sat idle because the week read 100%.
function hardStop(c, um, lim, nowMs) {
  const ov = um && um.fleetThrottle && um.fleetThrottle.override;
  const skip7d = !!(ov && Date.parse(ov.until) > nowMs);
  const hi = (x) => !!(x && typeof x.usedPct === "number" && x.usedPct >= lim);
  if (c && ((!skip7d && hi(c.sevenDay)) || hi(c.fiveHour))) return true;
  if (!um) return false;
  // The confirmed reading is often old, so the usage model's estimate counts too; a reading older than 60 min stops 3 points early.
  const ageMin = um.lastReading && typeof um.lastReading.ageMin === "number" ? um.lastReading.ageMin : Infinity;
  const modelLim = ageMin > 60 ? lim - 3 : lim;
  return ["7d", "5h"].filter((k) => !(skip7d && k === "7d")).some((k) => {
    const w = um.windows && um.windows[k];
    if (!w || typeof w.usedPct !== "number" || w.usedPct < modelLim) return false;
    if (w.resetsAt && Date.parse(w.resetsAt) < nowMs) return false;
    return true;
  });
}
module.exports = { hardStop };
