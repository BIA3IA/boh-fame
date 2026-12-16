// Applies the saved theme before first paint. External file because the CSP forbids inline scripts.
(function () {
  try {
    var t = localStorage.getItem("bohfame.theme");
    if (t === "dark" || t === "light") document.documentElement.dataset.theme = t;
  } catch (e) {}
})();
