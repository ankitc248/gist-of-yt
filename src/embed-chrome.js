(function () {
  if (window === window.top) return;

  var HIDDEN = "gist-player-chrome-hidden";

  function matches(node) {
    if (!node || node.nodeType !== 1) return false;
    var cls = typeof node.className === "string" ? node.className : "";
    if (
      /(?:^|\s)ytp-(?:large-play-button|play-button|pause-overlay|pause-overlay-container|pause-overlay-backdrop|cued-thumbnail-overlay|bezel|bezel-text)(?:\s|$)/.test(
        cls
      )
    ) {
      return true;
    }
    var label = ((node.getAttribute && (node.getAttribute("aria-label") || node.getAttribute("title"))) || "").trim();
    return label === "Pause" || label === "Play";
  }

  function conceal(node) {
    if (!matches(node)) return;
    if (node.style.display === "none" && node.style.visibility === "hidden") return;
    node.setAttribute(HIDDEN, "1");
    node.style.setProperty("display", "none", "important");
    node.style.setProperty("opacity", "0", "important");
    node.style.setProperty("visibility", "hidden", "important");
    node.style.setProperty("pointer-events", "none", "important");
  }

  function sweep(root) {
    if (!root || !root.querySelectorAll) return;
    var nodes = root.querySelectorAll(
      ".ytp-large-play-button,.ytp-play-button,.ytp-pause-overlay,.ytp-pause-overlay-container," +
        ".ytp-pause-overlay-backdrop,.ytp-cued-thumbnail-overlay,.ytp-bezel,.ytp-bezel-text," +
        "button[aria-label='Pause'],button[aria-label='Play'],[title='Pause'],[title='Play']"
    );
    for (var i = 0; i < nodes.length; i += 1) conceal(nodes[i]);
    var all = root.querySelectorAll("*");
    for (var j = 0; j < all.length; j += 1) {
      if (all[j].shadowRoot) sweep(all[j].shadowRoot);
    }
  }

  function tick() {
    sweep(document);
  }

  var originalAttach = Element.prototype.attachShadow;
  Element.prototype.attachShadow = function (init) {
    var shadow = originalAttach.call(this, init);
    sweep(shadow);
    return shadow;
  };

  tick();
  document.addEventListener("DOMContentLoaded", tick);
  var observer = new MutationObserver(tick);
  function watch() {
    if (!document.documentElement) return;
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "style", "aria-label", "title"],
    });
    tick();
  }
  if (document.documentElement) watch();
  else document.addEventListener("DOMContentLoaded", watch);
  setInterval(tick, 200);
})();
