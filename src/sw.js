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

// A page served through the relay is controlled by this worker, and its requests to this origin
// outside the relay's paths are to paths of its own server (Jarvis's form posts to /Exec). The
// target for such a request, or undefined.
async function fromRelayedPage(clientId, url) {
  if (!clientId || new URL(url).origin !== new URL(self.registration.scope).origin) return undefined;
  const client = await self.clients.get(clientId);
  const page = client && relayTarget(client.url);
  if (!page) return undefined;
  const address = new URL(url);
  return { port: page.port, path: address.pathname + address.search, prefix: page.prefix, search: address.search };
}

// Runs in a page served through the relay, as the source of an added script. Links and forms
// that lead to this origin outside the relay's paths lead to paths of the page's server; opening
// them is not always seen by this worker (on GitHub Pages /... is outside its scope), so they are
// kept under the page's prefix.
function keepUnderPrefix(prefix, scope) {
  const inside = (href) => {
    const url = new URL(href, location.href);
    const path = url.pathname;
    if (url.origin !== location.origin || (path.startsWith(scope) && /^port\/\d+(\/|$)/.test(path.slice(scope.length)))) return href;
    url.pathname = prefix + path;
    return url.href;
  };
  const keep = (element, property) => {
    const href = inside(element[property]);
    if (href !== element[property]) element[property] = href;
  };
  const follow = (event) => {
    const link = event.target.closest && event.target.closest("a[href], area[href]");
    // SVG links have no string href.
    if (link && typeof link.href === "string") keep(link, "href");
  };
  addEventListener("click", follow, true);
  addEventListener("auxclick", follow, true);
  addEventListener("submit", (event) => {
    if (event.submitter && event.submitter.hasAttribute("formaction")) keep(event.submitter, "formAction");
    keep(event.target, "action");
  }, true);
}

// The script goes in before the page's own: after its head tag, or failing that after its html
// tag or doctype, or first. Latin-1 decodes each byte to one character, so offsets in the text
// are offsets in the body; the tags are ASCII, as in UTF-8 and the other encodings HTML is
// served in.
const OPENING = [/<head\b[^>]*>/i, /<html\b[^>]*>/i, /<!doctype\b[^>]*>/i];
function withScript(body, script) {
  const bytes = new Uint8Array(body);
  const text = new TextDecoder("latin1").decode(bytes);
  const match = OPENING.map((pattern) => pattern.exec(text)).find(Boolean);
  const at = match ? match.index + match[0].length : 0;
  const added = new TextEncoder().encode(script);
  const result = new Uint8Array(bytes.length + added.length);
  result.set(bytes.subarray(0, at));
  result.set(added, at);
  result.set(bytes.subarray(at), at + added.length);
  return result.buffer;
}

// Only HTML that opens a page gets the script; HTML a page fetches is data, and a compressed
// body cannot be changed.
function opensPage(request, headers) {
  return request.mode === "navigate" && /^\s*text\/html\s*(;|$)/i.test(headers.get("content-type") || "")
    && (headers.get("content-encoding") || "identity").trim().toLowerCase() === "identity";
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
    let body = NO_BODY.has(answer.status) ? null : answer.body;
    if (body && opensPage(request, kept)) {
      const scope = new URL(self.registration.scope).pathname;
      const prefix = new URL(target.prefix).pathname;
      body = withScript(body, `<script>(${keepUnderPrefix})(${JSON.stringify(prefix)}, ${JSON.stringify(scope)});</script>`);
    }
    return new Response(body, { status: answer.status, statusText: answer.statusText, headers: kept });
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
    const own = await fromRelayedPage(event.clientId, request.url);
    if (own) return relay(request, own);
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
