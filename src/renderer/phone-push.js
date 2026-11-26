// v1.164.0 PHONE ALERTS - sidebar switch + setup dialog (logic: src/phonePush.js, wiring: src/phonePushMain.js). Default OFF.
// The dialog IS the in-product setup instructions: install the free ntfy app, subscribe to the topic shown here, press Send test.
(function () {
  "use strict";
  const cb = document.getElementById("phone-push-cb"), setupBtn = document.getElementById("phone-push-setup");
  if (!cb || !window.api || !window.api.phonePushGet) return;
  let prefs = null, dlg = null, msg = "";

  const el = (tag, props, kids) => { const e = document.createElement(tag); Object.assign(e, props || {}); (kids || []).forEach((k) => e.appendChild(typeof k === "string" ? document.createTextNode(k) : k)); return e; };

  function paint() {
    if (!prefs) return;
    cb.checked = !!prefs.enabled;
    if (dlg) fill();
  }
  async function refresh() { try { prefs = await window.api.phonePushGet(); } catch (e) { prefs = null; } paint(); }

  function onEsc(ev) { if (ev.key === "Escape") close(); }
  function close() { if (dlg) { dlg.remove(); dlg = null; } msg = ""; document.removeEventListener("keydown", onEsc); }
  function fill() {
    const box = dlg.querySelector(".pp-body"); box.textContent = "";
    const status = el("div", { className: "pp-status", textContent: msg });
    const say = (m) => { msg = m; status.textContent = m; };
    const topicRow = el("div", { className: "pp-topic" }, [el("code", { id: "pp-topic", textContent: prefs.topic || "(turn Phone alerts on to create your private topic)" })]);
    const copy = el("button", { type: "button", textContent: "Copy topic", disabled: !prefs.topic });
    copy.onclick = async () => { try { await navigator.clipboard.writeText(prefs.topic); say("Topic copied."); } catch (e) { say("Select the topic text and copy it."); } };
    topicRow.appendChild(copy);
    const server = el("input", { type: "text", id: "pp-server", value: prefs.server, size: 28 });
    server.onchange = async () => { const r = await window.api.phonePushSet({ server: server.value }); msg = r.ok ? "Server saved." : r.error; await refresh(); };
    const mk = (id, key, label) => { const c = el("input", { type: "checkbox", id, checked: !!prefs[key] }); c.onchange = async () => { await window.api.phonePushSet({ [key]: c.checked }); refresh(); }; return el("label", {}, [c, " " + label]); };
    const test = el("button", { type: "button", id: "pp-test", textContent: "Send test notification" });
    test.onclick = async () => { say("Sending..."); const r = await window.api.phonePushTest(); say(r.ok ? "Sent. Check your phone." + (prefs.sandbox ? " (sandbox: recorded, not sent)" : "") : "Not sent: " + (r.error || r.why || "unknown")); };
    const rot = el("button", { type: "button", id: "pp-rotate", textContent: "New topic (stops the old phone)" });
    rot.onclick = async () => { if (!window.confirm("Make a new private topic? Your phone stops receiving until you subscribe to the new one.")) return; const r = await window.api.phonePushRotate(); msg = r.ok ? "New topic made. Subscribe your phone to it." : r.error; refresh(); };
    [
      el("p", {}, ["Get a short buzz on your phone when an agent ", el("b", { textContent: "needs you" }), " or has ", el("b", { textContent: "finished" }), ". The message holds only the agent's name and one of those two phrases - never a question, command, file name or answer."]),
      el("ol", {}, [
        el("li", { textContent: "Install the free ntfy app on your phone (Android: Google Play or F-Droid, iPhone: App Store). No account is needed." }),
        el("li", { textContent: "In the app press + (Subscribe to topic) and type exactly this topic. Keep it private: anyone who knows it can read these alerts." }),
        el("li", { textContent: "Press Send test notification below. When it arrives, you are done." }),
      ]),
      topicRow,
      el("div", { className: "pp-opts" }, [mk("pp-needs", "onNeeds", "Tell me when an agent needs me (question or approval)"), mk("pp-fin", "onFinished", "Tell me when an agent finishes a long job")]),
      el("div", {}, [el("label", {}, ["Server ", server]), el("small", { textContent: " Default is the public ntfy.sh. You can use your own ntfy server (https)." })]),
      el("div", { className: "pp-btns" }, [test, rot]),
      status,
      el("small", { textContent: "Off by default, and only for this user on this computer. Alerts are limited to 20 an hour. The topic is stored encrypted by Windows and is never written to a log." + (prefs.secureStore ? "" : " WARNING: the secure store is not available here, so alerts cannot be turned on.") }),
    ].forEach((n) => box.appendChild(n));
  }
  function open() {
    if (dlg) return;
    dlg = el("div", { id: "pp-dialog", role: "dialog", className: "pp-dialog" }, [
      el("div", { className: "pp-head" }, [el("b", { textContent: "Phone alerts" }), (() => { const x = el("button", { type: "button", textContent: "Close", id: "pp-close" }); x.onclick = close; return x; })()]),
      el("div", { className: "pp-body" }),
    ]);
    document.body.appendChild(dlg);
    document.addEventListener("keydown", onEsc);
    fill();
  }

  cb.addEventListener("change", async () => {
    const want = cb.checked;
    const r = await window.api.phonePushSet({ enabled: want });
    if (!r.ok) { cb.checked = !want; window.alert(r.error || "Could not change Phone alerts."); return; }
    await refresh();
    if (want) open();   // first time on: show the setup steps straight away
  });
  if (setupBtn) setupBtn.addEventListener("click", async () => { await refresh(); open(); });
  window.phonePushUi = { refresh, open, close, _state: () => ({ prefs, open: !!dlg }) };
  refresh();
})();
