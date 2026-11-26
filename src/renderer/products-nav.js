// Products sidebar entry (v1.165.0). The ONLY products code that runs at startup: one button. The view (products.js), its filter logic
// (../productsFilter.js) and its stylesheet are fetched the first time the entry is clicked. No timers, no polling, no badge.
(function () {
  "use strict";
  if (!window.api || !window.api.products) return;
  const agentList = document.getElementById("agent-list");
  if (!agentList || !agentList.parentNode) return;

  const nav = document.createElement("button");
  nav.type = "button";
  nav.className = "products-nav";
  nav.dataset.systemNav = "products";          // the left pane turns an entry with this attribute into the Products tile
  nav.title = "My Products - the physical products we are developing, with pictures and CAD designs.";
  const name = document.createElement("span");
  name.className = "products-nav-name";
  name.textContent = "My Products";
  const short = document.createElement("span");
  short.className = "products-nav-short";      // shown instead of the full name in the narrow layout C tile
  short.textContent = "Products";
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
    if (window.productsView) return Promise.resolve(window.productsView);
    if (loading) return loading;
    loading = (async () => {
      if (!document.querySelector('link[href="styles-products.css"]')) {
        const link = document.createElement("link");
        link.rel = "stylesheet"; link.href = "styles-products.css";
        document.head.appendChild(link);
      }
      if (!window.ProductsFilter) await addScript("../productsFilter.js");
      await addScript("products.js");
      if (!window.productsView) throw new Error("no view");
      return window.productsView;
    })().catch((e) => { loading = null; throw e; });
    return loading;
  }
  nav.addEventListener("click", () => {
    ensure().then((v) => v.toggle(nav)).catch(() => { nav.title = "Products could not load. Reload the window to try again."; });
  });
})();
