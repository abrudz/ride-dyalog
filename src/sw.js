// Registered by sw-register.js on every host. It handles every request of the site's pages and of
// the VM's worker.
//
// It adds the cross-origin isolation headers, for hosts that cannot set response headers (GitHub
// Pages): the VM's worker shares memory with the page, which needs COOP and COEP.
//
// It also gives each disk image a validator that lasts across deployments. The VM refuses a
// range whose ETag differs from the one it saw when it opened the image, and GitHub Pages renews
// every file's ETag and Last-Modified on each deployment. Disk images live at paths derived from
// their content (disk/<digest>/<name>), so the digest is a true validator for them.
const IMAGE = /\/disk\/([0-9a-f]{16})\/[^/]+$/;

// Requests to <scope>port/<n>/<path> go to the HTTP server on port n in the guest of a RIDE tab
// of this site, as http://localhost:<n>/<path>. The worker posts each to the site's tabs in the
// order the browser gives (most recently focused first), with a port for the answer. A RIDE tab
// (relay.mjs) accepts at once, then posts the server's answer, or says that nothing in its guest
// listens on the port, and the next tab is asked.
//   to a tab:  { type: "rd-relay", port, path, method, headers: [[name, value]], body }
//   from it:   { accepted: true }, then { status, statusText, headers, body }, { refused: true }
//              or { error }
const RELAY = /^port\/(\d+)(\/.*)?$/;
// A tab that does not accept in time does not take relayed requests (a page from before the relay).
const ACCEPT_MS = 2000;
const ANSWER_MS = 120000;
// Headers of one connection, headers fetch sets itself, and Accept-Encoding: bodies pass through
// as they are, so the server is left to answer uncompressed.
const NOT_RELAYED = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "te", "trailer",
  "upgrade", "host", "content-length", "accept-encoding"]);
const NO_BODY = new Set([204, 205, 304]);

// The guest port and path (with the query) a URL of the site is relayed to, or undefined. The
// path is undefined for <scope>port/<n> itself.
function relayTarget(url) {
  const scope = new URL(self.registration.scope);
  const address = new URL(url);
  if (address.origin !== scope.origin || !address.pathname.startsWith(scope.pathname)) return undefined;
  const match = RELAY.exec(address.pathname.slice(scope.pathname.length));
  const port = Number(match && match[1]);
  if (!match || !(port >= 1 && port <= 65535)) return undefined;
  return {
    port,
    path: match[2] === undefined ? undefined : match[2] + address.search,
    prefix: `${scope.origin}${scope.pathname}port/${port}`,
    search: address.search,
  };
}

// A redirect to the server's own address, or to an absolute path, stays under the prefix.
function relayLocation(location, target) {
  const own = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::(\d+))?(\/.*)?$/i.exec(location);
  if (own && Number(own[1] || 80) === target.port) return target.prefix + (own[2] || "/");
  if (/^\/(?!\/)/.test(location)) return target.prefix + location;
  return location;
}

// What a tab answers: undefined when it does not accept in time.
function ask(tab, message) {
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    let timer;
    const finish = (answer) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(answer);
    };
    timer = setTimeout(() => finish(undefined), ACCEPT_MS);
    channel.port1.onmessage = (event) => {
      if (!(event.data && event.data.accepted)) return finish(event.data);
      clearTimeout(timer);
      timer = setTimeout(() => finish({ error: "no answer in time" }), ANSWER_MS);
    };
    tab.postMessage(message, [channel.port2]);
  });
}

const failure = (text) => new Response(`${text}\n`, { status: 502, headers: { "Content-Type": "text/plain; charset=utf-8" } });

async function relay(request, target) {
  if (target.path === undefined) return Response.redirect(`${target.prefix}/${target.search}`, 308);
  const body = request.method === "GET" || request.method === "HEAD" ? undefined : await request.arrayBuffer();
  const headers = [...request.headers].filter(([name]) => !NOT_RELAYED.has(name));
  const message = { type: "rd-relay", port: target.port, path: target.path, method: request.method, headers, body };
  // Tabs showing pages served through the relay have no guest of their own.
  const tabs = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).filter((tab) => !relayTarget(tab.url));
  for (const tab of tabs) {
    const answer = await ask(tab, message);
    if (!answer || answer.refused) continue;
    if (answer.error) return failure(`The server on port ${target.port} in the guest did not answer: ${answer.error}`);
    const kept = new Headers();
    for (const [name, value] of answer.headers) {
      if (!NOT_RELAYED.has(name)) kept.append(name, name === "location" ? relayLocation(value, target) : value);
    }
    return new Response(NO_BODY.has(answer.status) ? null : answer.body, { status: answer.status, statusText: answer.statusText, headers: kept });
  }
  return failure(`No open RIDE tab of this site has a server listening on port ${target.port} in its guest.`);
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const target = relayTarget(request.url);
  if (target) {
    event.respondWith(relay(request, target));
    return;
  }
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
