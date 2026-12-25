// Roster window (v1.213.0). Every text is set with textContent (task titles are agent-written). A sealed answer exists only on an open card whose full
// question, context and labels are on screen, only from a real click (isTrusted), and carries exactly what was drawn (`shown`), checked again in main.
(function (root) {
  "use strict";
  var SETTLE_MS = 1000;

  // exactly what is drawn, as the seal binds it (same fields as thyra-asks.js shownOfRow; attachment cards get no buttons here)
  function shownOf(row) {
    var o = { question: row.question, agent: row.agent, quick: row.quick || [], context: row.context || "", merav: !!row.merav, created: row.created || "" };
    if (Array.isArray(row.alsoTo) && row.alsoTo.length) o.also_to = row.alsoTo;
    return o;
  }
  // why this card has no answer buttons here ("" = it has them)
  function noButtons(row) {
    if (row.command || row.commandBad) return "This card has a command: answer it in THYRA.";
    if (row.attachments && row.attachments.length) return "This card has attachments: answer it in THYRA.";
    if (row.chat === false) return "This agent has no chat: clear it in THYRA.";
    if (!row.quick || !row.quick.length) return "No quick answers: answer it in THYRA.";
    return "";
  }

  function create(env) {
    var doc = env.document, api = env.api, seqText = env.seqText, clock = env.clock || Date.now, later = env.later || setTimeout;
    var data = null, asks = [], selected = "", drafts = {}, msgs = {}, busy = {}, done = {}, changedAt = 0, lastKey = "", seq = 0;
    var $ = function (id) { return doc.getElementById(id); };
    function el(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; }
    function button(cls, text, onClick, disabled) {
      var b = el("button", cls, text); b.type = "button"; b.disabled = !!disabled;
      b.addEventListener("click", function (ev) { if (ev && ev.isTrusted === true) onClick(ev); });
      return b;
    }
    function settling() { return clock() - changedAt < SETTLE_MS; }
    function cardFor(item) { return item.card ? asks.filter(function (r) { return r.seq && seqText(r.seq) === item.card; })[0] : null; }

    function load() {
      var mine = ++seq;
      return Promise.all([api.rosterData(), api.dockAsksList()]).then(function (res) {
        if (mine !== seq) return;
        var d = res[0], a = res[1];
        if (!d || d.error || !Array.isArray(d.agents)) { $("status").textContent = "Not updated: " + String((d && d.error) || "no data"); return; }
        data = d; asks = a && a.ok && Array.isArray(a.rows) ? a.rows : [];
        $("status").textContent = "";
        var key = JSON.stringify([asks.map(function (r) { return [r.id, r.question, r.context, r.quick, r.alsoTo, r.command]; }), d.agents.map(function (g) { return [g.a, g.allYou, g.allBl]; })]);
        if (key !== lastKey) { lastKey = key; changedAt = clock(); later(draw, SETTLE_MS + 50); }   // buttons wait 1 s after the page changes under the mouse
        draw();
      }, function () { $("status").textContent = "Not updated: Agent Desktop did not answer"; });
    }

    function answer(row, label) {
      if (busy[row.id] || settling()) return;
      busy[row.id] = true; delete msgs[row.id]; draw();
      api.dockAskAnswer({ id: row.id, label: label, shown: shownOf(row) }).then(function (r) { return r; }, function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
        delete busy[row.id];
        $("status").textContent = "";
        if (r && r.ok) asks = asks.filter(function (x) { return x.id !== row.id; });
        msgs[row.id] = r && r.ok ? "Answered: " + label + (r.saved ? ". " + r.message : "") : "Not answered: " + String((r && r.error) || "unknown error");
        if (r && r.ok) done[seqText(row.seq)] = msgs[row.id];   // the card leaves the list: its result stays on the task
        draw(); return load();
      });
    }
    function send(agent, task, kind, text) {
      var k = agent + "|" + task;
      if (busy[k] || settling()) return;
      busy[k] = true; delete msgs[k]; draw();
      api.rosterSend({ agent: agent, task: task, kind: kind, text: text || "" }).then(function (r) { return r; }, function (e) { return { error: String(e && e.message || e) }; }).then(function (r) {
        delete busy[k];
        msgs[k] = r && r.id ? "Note sent (not an approval)." : "Not sent: " + String((r && r.error) || "unknown error");
        if (r && r.id && kind === "answer") delete drafts[k];
        draw(); return load();
      });
    }

    function drawCard(box, row) {
      var card = el("div", "card");
      card.append(el("div", "mut", "Card " + seqText(row.seq) + " from " + row.agent + (row.merav ? " (Merav's side)" : "")));
      var q = el("div", "q", row.question); q.dir = "auto"; card.append(q);
      if (row.context) { var c = el("div", "ctx", row.context); c.dir = "auto"; card.append(c); }
      if (row.alsoTo && row.alsoTo.length) card.append(el("div", "mut", "Your answer goes to " + [row.agent].concat(row.alsoTo).join(", ") + "."));
      var why = noButtons(row);
      if (why) card.append(el("div", "warn", why));
      else {
        var bar = el("div", "row");
        row.quick.forEach(function (label) { bar.append(button(label === row.recommend ? "go" : "", label, function () { answer(row, label); }, busy[row.id] || settling())); });
        card.append(bar);
      }
      if (msgs[row.id]) card.append(el("div", "mut", msgs[row.id]));
      box.append(card);
    }
    function drawTask(box, agent, item) {
      var t = el("div", "task"), k = agent + "|" + item.id;
      t.append(el("div", "", item.t));
      var row = cardFor(item);
      if (row) drawCard(t, row);
      else if (item.card && done[item.card]) t.append(el("div", "mut", done[item.card]));
      else if (item.card) t.append(el("div", "warn", "Card " + item.card + " is open: answer it in THYRA."));
      var bar = el("div", "row"), off = busy[k] || settling();
      if (item.you && !item.card) {
        bar.append(button("", "Yes", function () { send(agent, item.id, "yes"); }, off), button("", "No", function () { send(agent, item.id, "no"); }, off));
      }
      var input = el("input"); input.type = "text"; input.maxLength = 1500; input.placeholder = "Note to the agent (not an approval)"; input.value = drafts[k] || ""; input.dir = "auto";
      input.setAttribute("aria-label", "Note about " + item.t);
      input.addEventListener("input", function () { drafts[k] = input.value; });
      input.setAttribute("data-k", k);
      bar.append(input, button("", "Send note", function () { send(agent, item.id, "answer", drafts[k]); }, off));
      if (!item.card) bar.append(button("", "Put on THYRA", function () { send(agent, item.id, "thyra"); }, off));
      if (item.to) bar.append(button("", "Nudge " + item.to, function () { send(agent, item.id, "nudge"); }, off));
      t.append(bar);
      if (msgs[k]) t.append(el("div", "mut", msgs[k]));
      box.append(t);
    }
    function list(box, title, items) {
      if (!items || !items.length) return;
      box.append(el("h3", "", title + " (" + items.length + ")"));
      var ul = el("ul"); items.slice(0, 45).forEach(function (x) { ul.append(el("li", "", x)); }); box.append(ul);
    }

    function draw() {
      if (!data) return;
      var active = doc.activeElement, k = active && active.getAttribute && active.getAttribute("data-k");
      $("at").textContent = "as of " + data.at;
      $("usage").textContent = data.used === null || data.used === undefined ? "" : "Week used " + data.used + "%" + (data.reset ? ", resets " + data.reset : "");
      var agents = data.agents.slice().sort(function (a, b) { return b.you - a.you || (b.run ? 1 : 0) - (a.run ? 1 : 0) || (a.name < b.name ? -1 : 1); });
      var cur = agents.filter(function (a) { return a.a === selected; })[0] || agents[0];
      var nav = $("agents"); nav.textContent = "";
      agents.forEach(function (a) {
        var b = button("", a.name + (a.run ? " (running)" : "") + " · " + a.open + " ready, " + a.you + " need you", function () { selected = a.a; draw(); });
        b.setAttribute("aria-current", String(cur === a)); nav.append(b);
      });
      var d = $("detail"); d.textContent = "";
      if (!cur) return;
      d.append(el("h2", "", cur.name));
      [["Waiting on you", cur.allYou.map(function (i) { return Object.assign({}, i, { you: true }); })], ["Blocked", cur.allBl]].forEach(function (g) {
        if (!g[1].length) return;
        d.append(el("h3", "", g[0] + " (" + g[1].length + ")"));
        g[1].forEach(function (i) { drawTask(d, cur.a, i); });
      });
      list(d, "Open, in order", cur.allOpen);
      list(d, "Finished, last 7 days", cur.fin);
      if (k) { var again = Array.prototype.filter.call(d.querySelectorAll("input"), function (n) { return n.getAttribute("data-k") === k; })[0]; if (again) again.focus(); }
    }
    return { load: load, draw: draw, answer: answer, send: send };
  }

  root.RosterWindow = { create: create, shownOf: shownOf, noButtons: noButtons, SETTLE_MS: SETTLE_MS };
  if (root.document && root.api && root.ThyraAsks) {
    var app = create({ document: root.document, api: root.api, seqText: root.ThyraAsks.seqText });
    root.document.getElementById("refresh").addEventListener("click", function () { app.load(); });
    app.load();
    setInterval(app.load, 60000);
  }
})(typeof window !== "undefined" ? window : globalThis);
