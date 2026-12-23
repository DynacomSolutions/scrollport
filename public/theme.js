// Sets the saved theme before the first paint. A file of its own, so that a strict Content-Security-Policy allows it.
;(function () {
  try {
    var pref = localStorage.getItem('dynacom-theme')
    if (pref === 'light' || pref === 'dark') document.documentElement.dataset.theme = pref
  } catch {
    // Storage can be blocked. The system theme applies.
  }
})()
