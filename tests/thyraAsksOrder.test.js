"use strict";
// v1.200.2: a list reply that was asked for before a newer one (or before a click settled) must not repaint the old card
require("./helpers/tmpCleanup");
const assert = require("assert");
require("../src/renderer/thyra-asks.js");
const card = { id: "a1", agent: "X", question: "Q?", quick: ["Yes"], seq: 1 };
(async () => {
  const queue = [];
  let clock = 0;
  const panel = globalThis.ThyraAsks.create({
    api: { dockAsksList: () => new Promise((res) => queue.push(res)), dockAskDismiss: async () => ({ ok: true }) },
    el: () => ({}), fmt: {}, now: () => clock, later: () => {},
  });
  const list = (rows) => ({ ok: true, rows, cleared: [] });
  const first = panel.refresh(); queue.shift()(list([card])); await first;
  assert.strictEqual(panel.recentCount(), 1);
  // two polls, answered out of order: the newer wins
  const older = panel.refresh(), newer = panel.refresh();
  queue[1](list([])); await newer; queue[0](list([card])); await older; queue.length = 0;
  assert.strictEqual(panel.recentCount(), 0, "older reply repainted the card");
  const again = panel.refresh(); queue.shift()(list([card])); await again;
  // a poll started before "No longer needed" lands before the click's own refresh
  clock = 100000;
  const poll = panel.refresh();
  const click = panel.dismiss({ isTrusted: true }, card);
  await new Promise((res) => setImmediate(res));
  queue[0](list([card])); await poll;
  assert.strictEqual(panel.recentCount(), 0, "poll from before the click repainted the card");
  queue[1](list([])); await click;
  assert.strictEqual(panel.recentCount(), 0);
  console.log("thyraAsksOrder: ok");
})().catch((e) => { console.error(e); process.exit(1); });
