// Registered by sw-register.js on hosts that cannot set response headers (GitHub Pages), where it
// handles every request of the page and of the VM's worker.
//
// It adds the cross-origin isolation headers: the VM's worker shares memory with the page, which
// needs COOP and COEP.
//
// It also gives each disk image a validator that lasts across deployments. The VM refuses a
// range whose ETag differs from the one it saw when it opened the image, and GitHub Pages renews
// every file's ETag and Last-Modified on each deployment. Disk images live at paths derived from
// their content (disk/<digest>/<name>), so the digest is a true validator for them.
const IMAGE = /\/disk\/([0-9a-f]{16})\/[^/]+$/;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.cache === "only-if-cached" && request.mode !== "same-origin") return;
  event.respondWith((async () => {
    const response = await fetch(request);
    if (response.type === "opaque" || response.type === "opaqueredirect" || response.status === 0) return response;
    const headers = new Headers(response.headers);
    headers.set("Cross-Origin-Embedder-Policy", "require-corp");
    headers.set("Cross-Origin-Opener-Policy", "same-origin");
    headers.set("Cross-Origin-Resource-Policy", "same-origin");
    const image = IMAGE.exec(new URL(request.url).pathname);
    if (image) {
      headers.set("ETag", `"${image[1]}"`);
      headers.delete("Last-Modified");
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  })());
});
