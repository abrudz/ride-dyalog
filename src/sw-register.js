// Installs sw.js, which relays other tabs' requests to servers in the guest, and makes the page
// cross-origin isolated before the interpreter starts: when the host does not send COOP/COEP
// (GitHub Pages), the page reloads once under sw.js, which adds them.
// window.rideDyalogIsolation resolves to "reloading" (the page module must not start) or "proceed".
window.rideDyalogIsolation = new Promise(function (resolve) {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
    resolve("proceed");
    return;
  }
  // A reload made for isolation is marked in the page's history entry, which a reload keeps, and
  // the load after it removes the mark, so that every load without isolation (a first visit, or a
  // hard reload, which bypasses sw.js) reloads once. Session storage cannot hold the mark: Chrome
  // gives the isolated page and the page without isolation separate copies of it.
  var MARK = "rideDyalogIsolationReload";
  var reloaded = Boolean(history.state && history.state[MARK]);
  try {
    if (reloaded) history.replaceState(null, "");
  } catch (error) {
    resolve("proceed");
    return;
  }
  if (window.crossOriginIsolated) {
    navigator.serviceWorker.register("sw.js").catch(function (error) {
      console.error("Service worker registration failed", error);
    });
    resolve("proceed");
    return;
  }
  if (reloaded) {
    // Reloaded once without becoming isolated; the page module reports why.
    resolve("proceed");
    return;
  }
  navigator.serviceWorker.register("sw.js").then(function (registration) {
    function reload() {
      var state = {};
      state[MARK] = true;
      try {
        history.replaceState(state, "");
      } catch (error) {
        resolve("proceed");
        return;
      }
      resolve("reloading");
      location.reload();
    }
    if (navigator.serviceWorker.controller) return reload();
    var worker = registration.installing || registration.waiting || registration.active;
    if (worker && worker.state === "activated") return reload();
    navigator.serviceWorker.addEventListener("controllerchange", reload);
  }, function (error) {
    console.error("Service worker registration failed", error);
    resolve("proceed");
  });
});
