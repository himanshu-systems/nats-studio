/* Light/dark switch. The initial theme is set inline in <head> so the page
 * never flashes; this wires the button and follows the OS until you choose. */
(function () {
  var root = document.documentElement;
  var meta = document.querySelector('meta[name="theme-color"]');

  function apply(theme) {
    root.dataset.theme = theme;
    if (meta) meta.content = theme === "dark" ? "#0d121c" : "#f6f7fa";
    var btn = document.getElementById("theme");
    if (btn) btn.setAttribute("aria-label", "Switch to " + (theme === "dark" ? "light" : "dark") + " theme");
  }
  apply(root.dataset.theme || "light");

  var btn = document.getElementById("theme");
  if (btn) btn.addEventListener("click", function () {
    var next = root.dataset.theme === "dark" ? "light" : "dark";
    apply(next);
    try { localStorage.setItem("theme", next); } catch (e) { /* private mode */ }
  });

  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function (e) {
    var chosen = null;
    try { chosen = localStorage.getItem("theme"); } catch (err) { /* private mode */ }
    if (!chosen) apply(e.matches ? "dark" : "light");
  });
})();
