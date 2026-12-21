// The approval banner offers Approve/Deny only when a prompt is on screen, else a Restart button (27 Nov 2026 stuck banner).
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const src = fs.readFileSync(path.join(__dirname, "..", "src", "renderer", "approval-banner.js"), "utf8");

function el(tag) {
  const e = { tag, children: [], textContent: "", className: "", listeners: {}, clicks: 0,
    append(...c) { this.children.push(...c); }, addEventListener(n, f) { this.listeners[n] = f; }, click() { this.clicks++; },
    querySelector: () => null, classList: { contains: () => false, add() {}, remove() {} } };
  return e;
}

async function render(promptOnScreen) {
  const restart = el("button");
  let box = null;
  const queue = { parentNode: { insertBefore: (b) => { box = b; } } };
  vm.runInNewContext(src, {
    window: { api: { approvalPending: async () => ({ needs: "approve Bash: x", since: Date.now(), promptOnScreen }), approvalAnswer: async () => ({ ok: true }) } },
    document: { createElement: el, hidden: false, addEventListener() {}, getElementById: (id) => (id === "chat-queue" ? queue : id === "restart-session-btn" ? restart : null) },
    activeAgentPath: "A", setInterval: (f) => { setImmediate(f); }, setTimeout,
  });
  await new Promise((r) => setTimeout(r, 30));
  const buttons = box.children.flatMap((c) => c.children).filter((c) => c.tag === "button");
  return { buttons, restart };
}

(async () => {
  const on = await render(true);
  assert.deepStrictEqual(on.buttons.map((b) => b.textContent), ["Approve", "Deny"]);
  const off = await render(false);
  assert.deepStrictEqual(off.buttons.map((b) => b.textContent), ["Restart session"]);
  off.buttons[0].listeners.click({ isTrusted: false });
  assert.strictEqual(off.restart.clicks, 0, "a scripted click does nothing");
  off.buttons[0].listeners.click({ isTrusted: true });
  assert.strictEqual(off.restart.clicks, 1);
  console.log("approvalBanner: OK");
})().catch((e) => { console.error(e); process.exit(1); });
