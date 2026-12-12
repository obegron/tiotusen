/* Android app glue (loaded before app.js). */
(() => {
  const $ = (s) => document.querySelector(s);
  const shown = (id) => { const e = $(id); return e && !e.hidden; };

  // Hardware back button, called from MainActivity. Returns true when handled.
  window.TioBack = () => {
    if ($("#stats").open) { $("#stats").close(); return true; }
    if (shown("#rules")) { $("#rules").hidden = true; return true; }
    if (shown("#gameover")) { $("#gameover").hidden = true; return true; }
    if (shown("#table")) { $("#leave-btn").click(); return true; }
    return false; // lobby: Android puts the app in the background
  };
})();
