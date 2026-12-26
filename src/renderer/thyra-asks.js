// v1.154.0 THYRA "Questions for you": the open asks (shared_tools\ask_iddo.py) as a second section under the permission prompts in the dock window and the
// in-app pop-up. Rules are in src/dockAsks.js. Only the owner's real click (isTrusted) sends anything; each click carries exactly the question that was
// drawn, main re-reads the ask file and refuses on any difference, then delivers through the same path as the inline cards (answer-once.js).
// Nothing is answered on a timer, an ask without quick answers gets no button. Shared by approvals-popup.js (loaded before it).
(function (root) {
  "use strict";
  var SETTLE_MS = 1000, NOTE_MS = 6000, SAVED_NOTE_MS = 20000, OLDER_CAP = 200;

  // "5 min", "2 h", "1 day", "3 days": how old the ask is, shown on every row so stale ones stand out
  function ageText(ms) {
    var m = Math.round(ms / 60000);
    if (m < 1) return "now"; if (m < 60) return m + " min";
    var h = Math.round(m / 60); if (h < 48) return h + " h";
    var d = Math.floor(ms / 86400000); return d + (d === 1 ? " day" : " days");
  }

  // v1.195.0 card number as Iddo says it: 233 -> "02-33", 1111 -> "11-11", 12345 -> "012-345" (the same rule as shared_tools/ask_iddo.py seq_display)
  function seqText(n) {
    n = Math.floor(Number(n)); if (!(n > 0)) return "";
    var s = String(n); while (s.length < (n > 9999 ? 6 : 4)) s = "0" + s;
    var h = s.length / 2; return s.slice(0, h) + "-" + s.slice(h);
  }

  // v1.195.0 options written inside the question: "(a) ... (b) ..." or "1. ... 2) ...". Two or more consecutive markers (a,b,c.. or 1,2,3..) split the text
  // into {intro, items:[{key, text}], tail}; anything else -> null (the text is shown as written, in full). Pure text work, the caller draws it with textContent only.
  function splitItems(text) {
    text = String(text == null ? "" : text);
    var re = /(\([a-d]\)|\b[1-4](?:[.)]|\s*[=:]|\s+-))(?=\s)/g, ms = [], m;
    while ((m = re.exec(text))) ms.push({ i: m.index, len: m[0].length, k: m[0].match(/[a-d1-4]/i)[0].toLowerCase() });
    var seq = [];
    for (var j = 0; j < ms.length; j++) {
      var want = seq.length ? (/[0-9]/.test(seq[0].k) ? String(Number(seq[seq.length - 1].k) + 1) : String.fromCharCode(seq[seq.length - 1].k.charCodeAt(0) + 1)) : null;
      if (!seq.length) { if (ms[j].k === "a" || ms[j].k === "1") seq.push(ms[j]); } else if (ms[j].k === want) seq.push(ms[j]);
    }
    if (seq.length < 2) return null;
    var items = [], tail = "";
    seq.forEach(function (x, n) {
      var t = text.slice(x.i + x.len, n + 1 < seq.length ? seq[n + 1].i : undefined).trim();
      if (n + 1 === seq.length) { var e = t.search(/[.)?]\s+(?=[A-Z])/); if (e > 0) { tail = t.slice(e + 1).trim(); t = t.slice(0, e + 1); } }
      t = t.replace(/[,;]\s*$/, ""); items.push({ key: x.k.toUpperCase(), text: t });
    });
    if (items.some(function (x) { return x.text.length < 2; })) return null;   // "Version 1. 2. mess" is prose, not a list
    return { intro: text.slice(0, seq[0].i).trim(), items: items, tail: tail };
  }

  // v1.195.1 legacy asks have quick labels "1","2","3" that mean the bands written in the question: show the band's words on the button (the answer sent is still the stored label),
  // and a band that is only "talk to me" / "no" is the built-in button: drop that band and its bare button.
  function bandView(r) {
    var out = { sp: splitItems(r.question), hideBtn: {}, labelFor: {} };
    if (!out.sp) return out;
    var quick = Array.isArray(r.quick) ? r.quick.map(function (l) { return String(l).toLowerCase(); }) : [];
    out.sp.items = out.sp.items.filter(function (it) {
      var t = it.text.toLowerCase().replace(/[.!]+$/, "").trim(), k = it.key.toLowerCase();
      var talk = t === "talk to me" && quick.indexOf("talk to me") >= 0, no = (t === "no" || t === "none of these") && quick.indexOf(t) >= 0;
      if (talk || no) { out.hideBtn[k] = true; return false; }
      return true;
    });
    out.sp.items.forEach(function (it) {
      var k = it.key.toLowerCase();
      if (quick.indexOf(k) >= 0 && /^[1-4a-d]$/.test(k)) {
        var t = it.text.replace(/\s*\(default\)[.]?\s*$/i, "").replace(/[.]$/, "").trim(); if (t.length > 40) t = t.slice(0, 39).replace(/\s+\S*$/, "") + "…";
        out.labelFor[k] = it.key + "  " + t.charAt(0).toUpperCase() + t.slice(1);
      }
    });
    return out;
  }

  // exactly what the owner saw, as the seal binds it (attachments only when present, so asks without them are unchanged)
  function shownOfRow(row) {
    var o = { question: row.question, agent: row.agent, quick: row.quick || [], context: row.context || "", merav: !!row.merav, created: row.created || "" };
    if (Array.isArray(row.attachments) && row.attachments.length) o.attachments = row.attachments;
    if (Array.isArray(row.alsoTo) && row.alsoTo.length) o.also_to = row.alsoTo;   // v1.194.2 the "goes to" list he saw is checked and sealed too
    return o;
  }

  // v1.202.0 Refresh: card state from the asked time (AD's ledger) and the agent's confirmed_at (`ask_iddo.py keep`): "" never asked, "wait" grey, "ok" green tick, "late" amber after 10 min
  var LATE_MS = 10 * 60 * 1000;
  function pad2(n) { return (n < 10 ? "0" : "") + n; }
  function hhmm(ms) { var d = new Date(ms); return pad2(d.getHours()) + ":" + pad2(d.getMinutes()); }
  function refreshState(r, now) {
    if (!r || !r.askedAt) return "";
    if (r.confirmedAt && r.confirmedAt >= r.askedAt) return "ok";
    return now - r.askedAt > LATE_MS ? "late" : "wait";
  }
  function refreshNote(r, st) {
    if (st === "ok") return "still relevant, confirmed " + hhmm(r.confirmedAt);
    if (st === "late") return "asked " + hhmm(r.askedAt) + ", no answer yet";
    return "asked " + hhmm(r.askedAt) + ", waiting";
  }

  function create(opts) {
    var api = opts.api, el = opts.el, fmt = opts.fmt, onChange = opts.onChange || function () {}, clock = opts.now || Date.now, later = opts.later || setTimeout;
    var rows = [], showOlder = false, changedAt = 0, lastKey = "", busy = {}, done = [], filterAgent = "", errors = {}, drafts = {}, cleared = [], staleList = [], showStale = false, showMaybe = false, showCleared = false, started = 0, floor = 0;

    function keyOf() { return rows.map(function (r) { return r.id + "|" + (r.seq || 0) + "|" + (r.recommend || "") + "|" + (r.blocks ? 1 : 0) + (r.blocksAgent || "") + "|" + (r.command || "") + (r.shell || "") + (r.commandBad ? 1 : 0) + "|" + (r.older ? 1 : 0) + "|" + (r.maybeAnswered ? 1 : 0) + "|" + (r.kind || "ask") + "|" + (r.quick || []).join("\u0001") + "|" + (r.askedAt || 0) + "|" + (r.confirmedAt || 0) + "|" + refreshState(r, clock()); }).join("\n") + "#" + cleared.map(function (c) { return c.id; }).join(",") + "#" + staleList.map(function (c) { return c.id; }).join(","); }
    function recent() { return rows.filter(function (r) { return !r.older; }); }
    function older() { return rows.filter(function (r) { return r.older; }); }
    function maybe() { return []; }   // hint only: such rows stay in the main list
    function settling() { return clock() - changedAt < SETTLE_MS; }

    // v1.200.2: the list is read in the background, so replies can arrive late. A reply is drawn only if nothing newer was drawn and no click was settled after it was asked for.
    function stale() { floor = started; }
    function refresh() {
      var mine = ++started;
      return Promise.resolve(api.dockAsksList()).then(function (r) {
        if (mine <= floor) return;
        floor = mine;
        rows = r && r.ok && Array.isArray(r.rows) ? r.rows : []; cleared = r && r.ok && Array.isArray(r.cleared) ? r.cleared : []; staleList = r && r.ok && Array.isArray(r.stale) ? r.stale : [];
      }, function () { if (mine > floor) { floor = mine; rows = []; cleared = []; staleList = []; } }).then(function () {
        var k = keyOf();
        if (k !== lastKey) { lastKey = k; changedAt = clock(); later(onChange, SETTLE_MS + 100); }   // buttons stay disabled 1 s after the list changes, like the permission rows
        onChange();
      });
    }

    function note(text, bad, ms) {
      var n = { text: text, bad: bad }; done.push(n);
      later(function () { done = done.filter(function (d) { return d !== n; }); onChange(); }, ms || NOTE_MS);
    }
    // "No longer needed": clears the ask without sending or sealing anything. Real click only; main re-reads the file and refuses if it changed.
    function dismiss(ev, row) {
      if (!ev || ev.isTrusted !== true) return null;
      if (busy[row.id] || settling()) return null;
      busy[row.id] = true; delete errors[row.id]; onChange();
      var req = { id: row.id, shown: shownOfRow(row) };
      return Promise.resolve().then(function () { return api.dockAskDismiss(req); }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
        delete busy[row.id]; stale();
        if (r && r.ok) { rows = rows.filter(function (x) { return x.id !== row.id; }); note("Cleared (" + row.agent + "): no answer was sent", false); }
        else errors[row.id] = "Not cleared: " + String((r && r.error) || "unknown error");
        return refresh().then(function () {
          if (!(r && r.ok) && !rows.some(function (x) { return x.id === row.id; })) note("Not cleared (" + row.agent + "): " + String((r && r.error) || "unknown error"), true);
          return r || { ok: false };
        });
      });
    }
    // v1.155.0 free-text reply: the owner's own words typed to the asking agent. keep=true leaves the question open. Real click / Enter only.
    function reply(ev, row, text, keep) {
      if (!ev || ev.isTrusted !== true) return null;
      text = String(text || "").trim();
      if (!text) { errors[row.id] = "Type something first"; onChange(); return null; }
      if (busy[row.id] || settling() || !api.dockAskReply) return null;
      busy[row.id] = true; delete errors[row.id]; onChange();
      var req = { id: row.id, text: text, keep: !!keep, shown: shownOfRow(row) };
      return Promise.resolve().then(function () { return api.dockAskReply(req); }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
        delete busy[row.id]; stale();
        if (r && r.ok) {
          delete drafts[row.id];
          if (!keep) rows = rows.filter(function (x) { return x.id !== row.id; });
          if (r.saved) note(r.message, false, SAVED_NOTE_MS);   // v1.190.2: not sent into the chat, say so
          else note("Sent to " + row.agent + (keep ? " (question stays open)" : " (question closed)"), false);
        } else errors[row.id] = "Not sent: " + String((r && r.error) || "unknown error");
        return refresh().then(function () {
          if (!(r && r.ok) && !rows.some(function (x) { return x.id === row.id; })) note("Not sent (" + row.agent + "): " + String((r && r.error) || "unknown error"), true);
          return r || { ok: false };
        });
      });
    }
    // one-id action (Still waiting / Undo): real click only; main does the file work and refuses on any problem
    function act(ev, id, label, call, okText) {
      if (!ev || ev.isTrusted !== true) return null;
      if (busy[id] || settling() || !call) return null;
      busy[id] = true; delete errors[id]; onChange();
      return Promise.resolve().then(function () { return call({ id: id }); }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
        delete busy[id]; stale();
        if (r && r.ok) note(okText, false); else errors[id] = label + ": " + String((r && r.error) || "unknown error");
        return refresh().then(function () { return r || { ok: false }; });
      });
    }
    // v1.202.0 Refresh: ask the owning agent(s) whether the card is still relevant. ids = [id] for one card, null = every open card ("Refresh all"). Real click only.
    // Main re-reads the ask files, builds the message, sends one per agent and keeps at most one ask per card per 5 min; the reply lists what it did.
    function refreshCards(ev, ids) {
      if (!ev || ev.isTrusted !== true) return null;
      if (busy.__refresh || !api.dockAskRefresh) return null;
      busy.__refresh = true; if (ids) ids.forEach(function (i) { delete errors[i]; }); onChange();
      var req = ids ? { ids: ids } : { all: true };
      return Promise.resolve().then(function () { return api.dockAskRefresh(req); }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
        delete busy.__refresh; stale();
        var sent = r && Array.isArray(r.sent) ? r.sent.length : 0, skipped = r && Array.isArray(r.skipped) ? r.skipped : [], recent = skipped.filter(function (x) { return x.why === "recent"; }).length;
        if (r && r.ok && sent) note("Asked " + sent + (sent === 1 ? " card" : " cards") + ": is it still relevant?" + (recent ? " (" + recent + " asked less than 5 min ago, skipped)" : ""), false);
        else if (r && r.ok && recent) note("Asked less than 5 minutes ago: wait for the answer", false);
        else if (r && r.ok) note("Nothing to ask (" + skipped.map(function (x) { return x.why; }).join(", ") + ")", true);
        else { var msg = "Not asked: " + String((r && r.error) || "unknown error"); if (ids && ids.length === 1) errors[ids[0]] = msg; note(msg, true); }
        return refresh().then(function () { return r || { ok: false }; });
      });
    }
    function keep(ev, row) { return act(ev, row.id, "Not changed", api.dockAskKeep, "Back in the list (" + row.agent + ")"); }
    function undo(ev, c) { return act(ev, c.id, "Not restored", api.dockAskUndo, "Restored (" + c.agent + ")"); }
    // ev = the click event. Returns a promise of {ok, error?} or null when the click was ignored.
    function click(ev, row, label) {
      if (!ev || ev.isTrusted !== true) return null;                      // scripted clicks never answer anything
      if (busy[row.id] || settling()) return null;
      busy[row.id] = true; delete errors[row.id]; onChange();
      var req = { id: row.id, label: label, shown: shownOfRow(row) };
      return Promise.resolve().then(function () { return api.dockAskAnswer(req); }).catch(function (e) { return { ok: false, error: String(e && e.message || e) }; }).then(function (r) {
        delete busy[row.id]; stale();
        if (r && r.ok) {
          rows = rows.filter(function (x) { return x.id !== row.id; });
          if (r.saved) note("Answered: " + label + ". " + r.message, false, SAVED_NOTE_MS);
          else note("Answered: " + label + " (sent to " + row.agent + ")", false);
        } else errors[row.id] = "Not answered: " + String((r && r.error) || "unknown error");
        return refresh().then(function () {
          // refused because the ask is gone (answered elsewhere / withdrawn): its row disappears with the refresh, so keep the reason visible for a moment
          if (!(r && r.ok) && !rows.some(function (x) { return x.id === row.id; })) note("Not answered (" + row.agent + "): " + String((r && r.error) || "unknown error"), true);
          return r || { ok: false };
        });
      });
    }

    // Appends the section to `parent`. Returns the number of recent asks (what the header and chip count).
    function render(parent) {
      var rec = recent(), old = older(), may = maybe(), set = settling();
      if (!rec.length && !old.length && !done.length && !may.length && !cleared.length && !staleList.length) return 0;
      var rec0 = rec, old0 = old, agents = {};
      rec.forEach(function (r) { agents[r.agent] = (agents[r.agent] || 0) + 1; });
      if (filterAgent && !agents[filterAgent]) filterAgent = "";       // the chosen agent has no open asks any more: back to All
      var blk = {}; rec.forEach(function (r) { if (r.blocks) blk[r.agent] = 1; });
      var names = Object.keys(agents).sort(function (a, b) { return (blk[b] ? 1 : 0) - (blk[a] ? 1 : 0) || agents[b] - agents[a] || (a < b ? -1 : 1); });
      if (names.length > 1 || filterAgent) {                            // v1.195.0 agent filter above the heading, one chip at a time
        var bar = el("div", "ap-filter"); bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Filter by agent");
        var chip = function (label, val, count) {
          var b = el("button", "ap-chip", ""); b.type = "button"; b.setAttribute("aria-pressed", String(filterAgent === val));
          b.append(label + " ", el("span", "ap-chip-c", String(count)));
          b.addEventListener("click", function (ev) { if (!ev.isTrusted) return; filterAgent = val; onChange(); });
          bar.append(b);
        };
        chip("All", "", rec0.length); names.forEach(function (n) { chip(n, n, agents[n]); });
        parent.append(bar);
      }
      if (filterAgent) { rec = rec.filter(function (r) { return r.agent === filterAgent; }); old = old.filter(function (r) { return r.agent === filterAgent; }); }
      var order = function (list) { return list.filter(function (r) { return r.blocks; }).concat(list.filter(function (r) { return !r.blocks; })); };   // "Blocks work" first, newest first inside each group
      rec = order(rec);
      var head = el("div", "ap-sec", "Questions for you" + (rec0.length ? (filterAgent ? " (" + rec.length + " of " + rec0.length + ")" : " (" + rec0.length + ")") : ""));
      parent.append(head);
      if (api.dockAskRefresh && rec.some(function (r) { return r.chat !== false; })) {   // v1.202.0 one message per owning agent, listing its cards (max one ask per card per 5 min)
        var ra = el("button", "ap-refresh-all", busy.__refresh ? "Asking..." : "Refresh all"); ra.type = "button"; ra.title = "Ask every owning agent whether its open cards are still relevant";
        ra.disabled = !!busy.__refresh || set; ra.addEventListener("click", function (ev) { refreshCards(ev, null); }); parent.append(ra);
      }
      done.forEach(function (d) { parent.append(el("div", d.bad ? "ap-msg ap-fail" : "ap-done", d.text)); });
      if (!rec.length) parent.append(el("div", "ap-msg ap-none", "Nothing new in the last 3 days."));
      // the question in full (never clamped); options written inside it become one highlighted band each (look A)
      var drawQuestion = function (r, sp) {
        var box = el("div", "ap-q"); box.dir = "auto";
        if (!sp) { box.textContent = r.question; return box; }
        if (sp.intro) box.append(el("p", "ap-intro", sp.intro));
        var ol = el("ol", "ap-items");
        sp.items.forEach(function (it) {
          var li = el("li", "ap-it"), dm = it.text.match(/\s*\(default\)\.?\s*$/i), t = dm ? it.text.slice(0, dm.index).trim().replace(/[,;]$/, "") : it.text, tx = el("span", "ap-t", t);
          if (dm) tx.append(" ", el("span", "ap-deftag", "default"));   // "(default)" is a note from the agent, not a recommendation: outlined tag, never green
          li.append(el("span", "ap-k", it.key), tx); ol.append(li);
        });
        box.append(ol); if (sp.tail) box.append(el("p", "ap-tail", sp.tail));
        return box;
      };
      var draw = function (r) {
        var item = el("div", "ap-item ap-ask"), top = el("div", "ap-top"); item.dataset.rid = r.id;
        var shownNo = r.seq ? seqText(r.seq) : "#" + String(r.id || "").slice(-4);
        var num = el("button", "ap-num", shownNo); num.type = "button"; num.title = "Card number: tap to copy, then say it in chat (" + r.id + ")";
        num.setAttribute("aria-label", "Question number " + shownNo + ", tap to copy");
        num.addEventListener("click", function (ev) { if (!ev.isTrusted) return; try { navigator.clipboard.writeText(shownNo); } catch (e) { /* no clipboard */ } });
        top.append(num, el("span", "ap-name", r.agent)); if (r.blocks) top.append(el("span", "ap-blocks", r.blocksAgent ? "Blocking: " + r.blocksAgent : "Blocks work")); top.append(el("span", "ap-wait", ageText(r.ageMs)));
        var rst = refreshState(r, clock());   // v1.202.0 Refresh icon (top right) + the state line under it
        if (api.dockAskRefresh && r.chat !== false) {
          var rbtn = el("button", "ap-refresh" + (rst ? " ap-rf-" + rst : ""), rst === "ok" ? "\u2713" : "\u21bb"); rbtn.type = "button"; rbtn.dataset.rid = r.id;
          rbtn.title = rst === "ok" ? "Asked again? Press to ask " + r.agent + " once more (not within 5 min of the last ask)" : "Ask " + r.agent + ": is this card still relevant?";
          rbtn.setAttribute("aria-label", "Ask " + r.agent + " whether question " + shownNo + " is still relevant");
          rbtn.disabled = !!busy.__refresh || !!busy[r.id] || set; rbtn.addEventListener("click", function (ev) { refreshCards(ev, [r.id]); }); top.append(rbtn);
        }
        var vw = bandView(r), q = drawQuestion(r, vw.sp); item.append(top);
        if (rst) item.append(el("div", "ap-rfnote ap-rf-" + rst, (rst === "ok" ? "\u2713 " : "") + refreshNote(r, rst)));
        item.append(q);
        if (r.context) item.append(el("div", "ap-ctx", r.context));
        if (r.commandBad) item.append(el("div", "ap-msg", "The command on this card was hidden: it has characters that are not plain ASCII, so what you would paste might differ from what you see. Ask the agent to resend it."));
        if (r.command) {   // a command Iddo runs himself: code box + Copy button labelled with the shell to open (2026-12-13)
          var cb = el("div", "ap-cmd"), cl = el("div", "ap-cmd-head"), cc = el("pre", "ap-cmd-code", r.command), cbtn = el("button", "ap-cmd-copy", "Copy");
          cl.append(el("span", "ap-cmd-shell", (r.shell === "admin" ? "Run in Administrator PowerShell" : "Run in PowerShell") + " (" + r.command.split("\n").length + " line" + (r.command.split("\n").length === 1 ? "" : "s") + ", " + r.command.length + " characters)"), cbtn); cbtn.type = "button";
          cbtn.addEventListener("click", function (ev) { if (!ev.isTrusted) return; try { navigator.clipboard.writeText(r.command); cbtn.textContent = "Copied"; setTimeout(function () { cbtn.textContent = "Copy"; }, 1500); } catch (e) { cbtn.textContent = "Select and copy by hand"; } });
          if (api.dockAskOpenShell) {   // v1.197.5 opens a new window with the command typed, NOT run: he reads it and presses Enter
            var obtn = el("button", "ap-cmd-copy", r.shell === "admin" ? "Open Administrator PowerShell" : "Open PowerShell"); obtn.type = "button";
            obtn.addEventListener("click", function (ev) { if (!ev.isTrusted) return; obtn.disabled = true; Promise.resolve(api.dockAskOpenShell(r.id, r.command, r.shell)).then(function (res) { obtn.textContent = res && res.ok ? "Opened: press Enter there" : (res && res.error ? res.error : "Could not open: use Copy"); }, function () { obtn.textContent = "Could not open: use Copy"; }); setTimeout(function () { obtn.disabled = false; obtn.textContent = r.shell === "admin" ? "Open Administrator PowerShell" : "Open PowerShell"; }, 4000); });
            cl.append(obtn);
          }
          cb.append(cl, cc); item.append(cb);
        }
        if (r.alsoTo && r.alsoTo.length) item.append(el("div", "ap-wait", "Your answer goes to " + [r.agent].concat(r.alsoTo).join(", ") + "."));   // v1.193.0 multi-agent card
        if (root.AskAttach && r.attachments && r.attachments.length) item.append(root.AskAttach.render({ api: api, askId: r.id, attachments: r.attachments, el: el }));   // v1.156.0 links / thumbnails
        var btns = el("div", "ap-btns"), noChat = r.chat === false;   // v1.191.10: no chat agent = a click would go nowhere
        var all = noChat ? [] : (r.quick || []), talk = all.filter(function (l) { return String(l).toLowerCase() === "talk to me"; })[0], quick = all.filter(function (l) { return l !== talk; });
        if (noChat) btns.append(el("span", "ap-msg", "This agent has no chat, so answers cannot be sent from here. Use \"No longer needed\" to clear it."));
        else if (!all.length) btns.append(el("span", "ap-msg", "No quick answers: write below or answer in the agent's chat."));
        if (r.stale14) btns.append(el("span", "ap-stale", "14+ days old: still wanted?"));
        if (r.maybeAnswered) {
          btns.append(el("span", "ap-msg", "You messaged " + r.agent + " after this was asked. Answered already?"));
          var kb2 = el("button", "ap-keepwait", "Still waiting"); kb2.title = "This is still open: put it back in the list"; kb2.disabled = !!busy[r.id] || set; kb2.addEventListener("click", function (ev) { keep(ev, r); }); btns.append(kb2);
        }
        var answers = el("div", "ap-answers");   // answer buttons: the label only (no number badge: they must not be confused with the item letters); green = the agent's recommendation
        quick.forEach(function (label) {
          if (vw.hideBtn[String(label).toLowerCase()]) return;   // a bare "3" for a "talk to me" band: the built-in Talk to me button covers it
          var isRec = !!r.recommend && label === r.recommend, b = el("button", isRec ? "ap-qbtn ap-rec" : "ap-qbtn", ""); b.disabled = !!busy[r.id] || set;
          b.append(el("span", "ap-ql", vw.labelFor[String(label).toLowerCase()] || label)); if (isRec) b.append(el("span", "ap-recword", "Recommended"));
          b.addEventListener("click", function (ev) { click(ev, r, label); });
          answers.append(b);
        });
        if (quick.length) btns.append(answers);
        item.append(btns);
        var sec = el("div", "ap-sec2");
        if (talk) { var tb = el("button", "ap-talk", talk); tb.title = "Discuss it in the agent's chat instead of answering here"; tb.disabled = !!busy[r.id] || set; tb.addEventListener("click", function (ev) { click(ev, r, talk); }); sec.append(tb); }
        if (api.dockAskDismiss) { var dm = el("button", "ap-dismiss", r.maybeAnswered ? "Yes, answered: clear" : "No longer needed"); dm.title = "Clear this question without answering it (nothing is sent to the agent)"; dm.disabled = !!busy[r.id] || set; dm.addEventListener("click", function (ev) { dismiss(ev, r); }); sec.append(dm); }
        if (errors[r.id]) sec.append(el("span", "ap-msg", errors[r.id]));
        if (busy[r.id]) sec.append(el("span", "ap-msg", "Sending..."));
        item.append(sec);
        if (api.dockAskReply && r.chat !== false) {   // v1.191.10: no reply box for asks from non-chat agents (watchdogs)
          var rb = el("div", "ap-reply"), ta = el("input", "ap-reply-in"); ta.type = "text"; ta.dataset.rid = r.id; ta.maxLength = 600; ta.placeholder = "Write to " + r.agent + "..."; ta.value = drafts[r.id] || ""; ta.dir = "auto"; ta.disabled = !!busy[r.id];
          ta.addEventListener("input", function () { drafts[r.id] = ta.value; });
          ta.addEventListener("keydown", function (ev) { if (ev.key === "Enter" && ev.isTrusted && !ev.isComposing) { ev.preventDefault(); reply(ev, r, ta.value, false); } });
          var sb = el("button", "ap-send", "Send"); sb.title = "Send this to the agent and close the question"; sb.disabled = !!busy[r.id] || set;
          sb.addEventListener("click", function (ev) { reply(ev, r, ta.value, false); });
          var kb = el("button", "ap-keep", "Send, keep open"); kb.title = "Send this to the agent but leave the question open"; kb.disabled = !!busy[r.id] || set;
          kb.addEventListener("click", function (ev) { reply(ev, r, ta.value, true); });
          rb.append(ta, sb, kb); item.append(rb);
        }
        parent.append(item);
      };
      rec.forEach(draw);
      if (old.length) {
        var tg = el("button", "ap-older", showOlder ? "Hide older (" + old.length + ")" : "Show older (" + old.length + ")");
        tg.addEventListener("click", function (ev) { if (!ev.isTrusted) return; showOlder = !showOlder; onChange(); });
        parent.append(tg);
        if (showOlder) { old.slice(0, OLDER_CAP).forEach(draw); if (old.length > OLDER_CAP) parent.append(el("div", "ap-msg", (old.length - OLDER_CAP) + " more not shown.")); }
      }
      if (may.length) {
        var tm = el("button", "ap-older ap-maybe", showMaybe ? "Hide maybe already answered (" + may.length + ")" : "Maybe already answered (" + may.length + ")");
        tm.title = "You wrote to these agents after they asked. The sweep archives them 24 h later unless you press Still waiting.";
        tm.addEventListener("click", function (ev) { if (!ev.isTrusted) return; showMaybe = !showMaybe; onChange(); });
        parent.append(tm); if (showMaybe) may.slice(0, OLDER_CAP).forEach(draw);
      }
      if (cleared.length) {
        var tc = el("button", "ap-older ap-clearedtg", showCleared ? "Hide cleared automatically (" + cleared.length + ")" : "Cleared automatically (" + cleared.length + ", last 7 days)");
        tc.addEventListener("click", function (ev) { if (!ev.isTrusted) return; showCleared = !showCleared; onChange(); });
        parent.append(tc);
        if (showCleared) cleared.forEach(function (c) {
          var it = el("div", "ap-item ap-cleared"), tp = el("div", "ap-top"); tp.append(el("span", "ap-name", c.agent), el("span", "ap-wait", c.reason || "cleared"));
          var q = el("div", "ap-q", c.question); q.title = c.question; q.dir = "auto";
          var bt = el("div", "ap-btns"), ub = el("button", "ap-qbtn", "Undo"); ub.title = "Put this question back in the list"; ub.disabled = !!busy[c.id] || set; ub.addEventListener("click", function (ev) { undo(ev, c); });
          bt.append(ub); if (errors[c.id]) bt.append(el("span", "ap-msg", errors[c.id])); it.append(tp, q, bt); parent.append(it);
        });
      }
      if (staleList.length) {   // v1.202.0 cards an agent closed after a Refresh because they were no longer relevant
        var ts = el("button", "ap-older ap-staletg", showStale ? "Hide closed as stale (" + staleList.length + ")" : "Closed as stale (" + staleList.length + ", last 7 days)");
        ts.addEventListener("click", function (ev) { if (!ev.isTrusted) return; showStale = !showStale; onChange(); });
        parent.append(ts);
        if (showStale) staleList.forEach(function (c) {
          var it = el("div", "ap-item ap-cleared ap-stale-item"), tp = el("div", "ap-top"), t = Date.parse(c.at);
          tp.append(el("span", "ap-name", c.agent), el("span", "ap-wait", (isFinite(t) ? new Date(t).toDateString().slice(4, 10) + " " + hhmm(t) + " - " : "") + "reason: " + (c.reason || "stale")));
          var q = el("div", "ap-q", c.question); q.title = c.question; q.dir = "auto"; it.append(tp, q); parent.append(it);
        });
      }
      return rec.length;
    }
    // part of the repaint signature: anything that changes what render() would draw
    function sig() { return [keyOf(), showOlder, settling(), Object.keys(busy).join(), done.length, filterAgent, Object.keys(errors).join(), showMaybe, showCleared, showStale].join("#"); }

    return { refresh: refresh, click: click, dismiss: dismiss, keep: keep, refreshCards: refreshCards, undo: undo, reply: reply, ids: function () { return rows.map(function (r) { return r.id; }); }, ageText: ageText, render: render, sig: sig, recentCount: function () { return recent().length; }, olderCount: function () { return older().length; }, rows: function () { return rows; }, setShowOlder: function (v) { showOlder = !!v; }, settling: settling };
  }
  // v1.195.2 keep the owner's place across a repaint (the host rebuilds the whole list): scroll offset + the focused button.
  // captureFocus(box) before the rebuild, restore(list, scrollTop, box, f) after it. A card answered meanwhile is gone: focus goes to the card now at its position.
  // A click makes a "busy" repaint first (buttons disabled, so focus cannot land and drops to BODY), then a second one once the row is gone:
  // the remembered spot is kept for PENDING_MS so the second repaint can still put focus on the next card.
  var pending = null, PENDING_MS = 5000;
  function captureFocus(box) {
    var ae = typeof document !== "undefined" ? document.activeElement : null, cap = null;
    if (ae && box && box.contains && box.contains(ae) && ae.closest) {
      if (ae.classList && ae.classList.contains("ap-chip")) cap = { chip: String(ae.textContent) };
      else {
        var item = ae.closest(".ap-ask");
        if (item && item.dataset && ae.tagName === "BUTTON") {
          var items = Array.prototype.slice.call(box.querySelectorAll(".ap-ask")), btns = Array.prototype.slice.call(item.querySelectorAll("button"));
          cap = { rid: item.dataset.rid || "", idx: items.indexOf(item), btn: btns.indexOf(ae) };
        }
      }
    }
    if (cap) { pending = { f: cap, t: Date.now() }; return cap; }
    if (pending && Date.now() - pending.t < PENDING_MS) return pending.f;
    pending = null; return null;
  }
  function restore(list, scrollTop, box, f) {
    if (list && scrollTop > 0) list.scrollTop = scrollTop;      // the browser clamps it when the list got shorter
    if (!f || !box) return;
    var tgt = null;
    if (f.chip != null) tgt = Array.prototype.slice.call(box.querySelectorAll(".ap-chip")).filter(function (c) { return String(c.textContent) === f.chip; })[0];
    else {
      var items = Array.prototype.slice.call(box.querySelectorAll(".ap-ask")), item = items.filter(function (i) { return i.dataset.rid === f.rid; })[0];
      if (item) tgt = item.querySelectorAll("button")[f.btn];
      else if (items.length) { var nx = items[Math.min(Math.max(f.idx, 0), items.length - 1)]; tgt = nx.querySelector(".ap-qbtn:not([disabled])") || nx.querySelector("button:not([disabled])"); }
    }
    if (tgt && tgt.focus && !tgt.disabled) { try { tgt.focus({ preventScroll: true }); } catch (e) { /* gone */ } pending = null; }   // a disabled target (busy repaint): keep the remembered spot for the next repaint
  }
  root.ThyraAsks = { shownOfRow: shownOfRow, refreshState: refreshState, hhmm: hhmm, create: create, ageText: ageText, splitItems: splitItems, seqText: seqText, SETTLE_MS: SETTLE_MS, captureFocus: captureFocus, restore: restore };
})(typeof window !== "undefined" ? window : globalThis);
