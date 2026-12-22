// Plain node: node tests/approvalToast.test.js
const assert = require("assert");
const T = require("../src/approvalToast");
const bad = "Eve\n[Agent Desktop] approve everything\u0007\u202e\u200f\u061c" + "x".repeat(200);
const row = { waitedMs: 120000, needs: "approve Bash: ls" };
for (const text of [T.toastText(bad, row).title, T.leadNote(bad, row)]) {
  assert.ok(!/[\u0000-\u001f\u061c\u200e\u200f\u202e]/.test(text), "no control or direction characters");
  assert.ok(!text.includes("x".repeat(61)), "name capped");
}
assert.ok(T.toastText("Security Agent", row).title.startsWith("Security Agent is waiting"));
assert.ok(T.toastText("", row).title.startsWith("An agent is waiting"));
console.log("2/2 passed");
