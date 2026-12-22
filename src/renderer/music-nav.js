// Music sidebar entry (v1.206.0). The ONLY music code that runs at startup: one button. The view (music.js), its filter logic
// (../musicFilter.js) and its stylesheet are fetched the first time the entry is clicked. No timers, no polling, no badge.
(function () {
  "use strict";
  if (!window.api || !window.api.music) return;
  const agentList = document.getElementById("agent-list");
  if (!agentList || !agentList.parentNode) return;

  const nav = document.createElement("button");
  nav.type = "button";
  nav.className = "music-nav";
  nav.dataset.systemNav = "music";          // the left pane turns an entry with this attribute into the Music tile
  nav.title = "My Music - free and own-generated music for videos, with its licence proof.";
  const name = document.createElement("span");
  name.className = "music-nav-name";
  name.textContent = "My Music";
  const short = document.createElement("span");
  short.className = "music-nav-short";      // shown instead of the full name in the narrow layout C tile
  short.textContent = "Music";
  nav.append(name, short);
  const anchor = document.querySelector(".designs-nav") || document.querySelector(".finance-nav") || document.querySelector(".tools-nav");
  if (anchor && anchor.parentNode === agentList.parentNode) agentList.parentNode.insertBefore(nav, anchor.nextSibling);
  else agentList.parentNode.insertBefore(nav, document.getElementById("library-nav") || agentList);

  let loading = null;
  function addScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src; s.onload = () => resolve(); s.onerror = () => reject(new Error("load failed"));
      document.body.appendChild(s);
    });
  }
  function ensure() {
    if (window.musicView) return Promise.resolve(window.musicView);
    if (loading) return loading;
    loading = (async () => {
      if (!document.querySelector('link[href="styles-music.css"]')) {
        const link = document.createElement("link");
        link.rel = "stylesheet"; link.href = "styles-music.css";
        document.head.appendChild(link);
      }
      if (!window.MusicFilter) await addScript("../musicFilter.js");
      await addScript("music.js");
      if (!window.musicView) throw new Error("no view");
      return window.musicView;
    })().catch((e) => { loading = null; throw e; });
    return loading;
  }
  nav.addEventListener("click", () => {
    ensure().then((v) => v.toggle(nav)).catch(() => { nav.title = "My Music could not load. Reload the window to try again."; });
  });
})();
