// Installs sw.js, which relays other tabs' requests to servers in the guest, and makes the page
// cross-origin isolated before the interpreter starts: when the host does not send COOP/COEP
// (GitHub Pages), the page reloads once under sw.js, which adds them.
// window.rideDyalogIsolation resolves to "reloading" (the page module must not start) or "proceed".
window.rideDyalogIsolation = new Promise(function (resolve) {
  if (!window.isSecureContext || !("serviceWorker" in navigator)) {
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
  var key = "ride-dyalog:isolation-reload";
  var storage;
  try {
    storage = window.sessionStorage;
    if (storage.getItem(key)) {
      // Already reloaded once without becoming isolated; the page module reports why.
      storage.removeItem(key);
      resolve("proceed");
      return;
    }
  } catch (error) {
    resolve("proceed");
    return;
  }
  navigator.serviceWorker.register("sw.js").then(function (registration) {
    function reload() {
      storage.setItem(key, "1");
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
