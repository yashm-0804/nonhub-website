/* Hero entrance: the first screen rises in once on load (CSS in style.css, "Hero entrance").
   Loaded in <head> so the class is on before first paint; without script the hero simply stands. */
(function () {
  var html = document.documentElement;
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  html.classList.add("m-enter");
  setTimeout(function () { html.classList.add("m-enter-done"); }, 1800);
})();
