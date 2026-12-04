import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../src/sw.js", import.meta.url), "utf8");

const site = "https://abrudz.github.io/ride-dyalog/";

// Runs sw.js against a fake service-worker global; returns a function that sends one request
// through its fetch handler, with `upstream` playing the host and `tabs` the site's window
// clients, most recently focused first. The request comes from the tab `client`, or opens a page
// when `navigate` is set. A request the worker leaves to the browser resolves to undefined.
function worker(upstream, tabs = []) {
  const listeners = {};
  const self = {
    addEventListener: (type, listener) => { listeners[type] = listener; },
    skipWaiting() {},
    registration: { scope: site },
    clients: {
      claim: async () => {},
      matchAll: async (options) => {
        assert.deepEqual({ ...options }, { type: "window", includeUncontrolled: true });
        return tabs;
      },
      get: async (id) => tabs.find((tab) => tab.id === id),
    },
  };
  const globals = { self, fetch: upstream, Headers, Request, Response, URL, MessageChannel, setTimeout, clearTimeout, TextDecoder, TextEncoder };
  vm.runInContext(source, vm.createContext(globals));
  return async (url, init, { client, navigate = false } = {}) => {
    let response;
    const request = new Request(url, init);
    // The Request constructor refuses mode "navigate"; the browser sets it on the requests that open pages.
    if (navigate) Object.defineProperty(request, "mode", { value: "navigate" });
    listeners.fetch({ request, clientId: client?.id ?? "", respondWith: (r) => { response = r; } });
    return response;
  };
}

// A tab of the site at `url`. `answer(message)` plays its page's relay (relay.mjs): it accepts
// the request at once and posts what `answer` returns. A tab without `answer` never replies, as
// a page from before the relay.
let tabs = 0;
function tab(url, answer) {
  const seen = [];
  return {
    id: `tab-${++tabs}`,
    url,
    type: "window",
    seen,
    postMessage(message, [port]) {
      seen.push(message);
      if (!answer) return;
      port.postMessage({ accepted: true });
      Promise.resolve(answer(message)).then((reply) => port.postMessage(reply));
    },
  };
}

const text = (body) => new TextEncoder().encode(body).buffer;
const served = (body, { status = 200, statusText = "OK", headers = [["content-type", "text/plain"]] } = {}) => () => ({ status, statusText, headers, body: text(body) });

const hostHeaders = { etag: "\"6b0d92d2-3700000\"", "last-modified": "Mon, 30 Nov 2026 15:14:26 GMT", "content-range": "bytes 0-9/57671680" };
const host = async () => new Response("0123456789", { status: 206, headers: hostHeaders });

test("adds the cross-origin isolation headers to every response", async () => {
  const response = await worker(host)(`${site}index.html`);
  assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
});

test("gives a disk image the content digest in its path as ETag, in place of the host's validators", async () => {
  const response = await worker(host)(`${site}disk/8e83c9335548ffeb/dyalog.ext4`, { headers: { range: "bytes=0-9" } });
  assert.equal(response.headers.get("etag"), "\"8e83c9335548ffeb\"");
  assert.equal(response.headers.get("last-modified"), null);
});

test("keeps the status, range and body of a disk image response", async () => {
  const response = await worker(host)(`${site}disk/8e83c9335548ffeb/dyalog.ext4`, { headers: { range: "bytes=0-9" } });
  assert.equal(response.status, 206);
  assert.equal(response.headers.get("content-range"), "bytes 0-9/57671680");
  assert.equal(await response.text(), "0123456789");
});

test("leaves the validators of other files as the host sent them", async () => {
  for (const path of ["disk/manifest.json", "disk/dyalog.snapshot.br", "rd/page.mjs"]) {
    const response = await worker(host)(site + path);
    assert.equal(response.headers.get("etag"), hostHeaders.etag, path);
    assert.equal(response.headers.get("last-modified"), hostHeaders["last-modified"], path);
  }
});

test("relays a request under port/<n>/ to the server on port n in a RIDE tab's guest, with its method, path, query, headers and body", async () => {
  const ride = tab(site, served("made", { status: 201, statusText: "Created", headers: [["content-type", "text/plain"], ["x-server", "jarvis"]] }));
  const response = await worker(host, [ride])(`${site}port/8080/Exec?x=1`, {
    method: "POST", body: "[1,2]", headers: { "content-type": "application/json" },
  });
  assert.equal(response.status, 201);
  assert.equal(response.statusText, "Created");
  assert.equal(response.headers.get("x-server"), "jarvis");
  assert.equal(await response.text(), "made");
  const [message] = ride.seen;
  assert.deepEqual([message.type, message.port, message.path, message.method], ["rd-relay", 8080, "/Exec?x=1", "POST"]);
  assert.equal(new TextDecoder().decode(message.body), "[1,2]");
  assert.ok(message.headers.some(([name, value]) => name === "content-type" && value === "application/json"));
});

test("relays the root of port/<n>/ as the server's root", async () => {
  const ride = tab(site, served("home"));
  await worker(host, [ride])(`${site}port/8080/`);
  assert.equal(ride.seen[0].path, "/");
});

test("does not pass on Accept-Encoding, so that the server answers uncompressed", async () => {
  const ride = tab(site, served("plain"));
  await worker(host, [ride])(`${site}port/8080/`, { headers: { "accept-encoding": "gzip" } });
  assert.ok(!ride.seen[0].headers.some(([name]) => name === "accept-encoding"));
});

test("asks the next tab when the first tab's guest has no server on the port", async () => {
  const first = tab(site, () => ({ refused: true }));
  const second = tab(`${site}?q=x`, served("second"));
  const response = await worker(host, [first, second])(`${site}port/8080/`);
  assert.equal(await response.text(), "second");
  assert.equal(first.seen.length, 1);
});

test("asks only the first tab whose guest has a server on the port", async () => {
  const first = tab(site, served("first"));
  const second = tab(site, served("second"));
  const response = await worker(host, [first, second])(`${site}port/8080/`);
  assert.equal(await response.text(), "first");
  assert.equal(second.seen.length, 0);
});

test("skips a tab of the site that does not take relayed requests", async () => {
  const silent = tab(site);
  const ride = tab(site, served("answered"));
  const response = await worker(host, [silent, ride])(`${site}port/8080/`);
  assert.equal(await response.text(), "answered");
});

test("does not ask tabs that show pages served through the relay", async () => {
  const relayed = tab(`${site}port/8080/`, served("relayed"));
  const response = await worker(host, [relayed])(`${site}port/8080/Exec`);
  assert.equal(response.status, 502);
  assert.equal(relayed.seen.length, 0);
});

test("answers 502, naming the port, when no tab's guest has a server on it", async () => {
  const response = await worker(host, [tab(site, () => ({ refused: true }))])(`${site}port/8080/`);
  assert.equal(response.status, 502);
  assert.match(await response.text(), /\b8080\b/);
});

test("answers 502 with the reason when the guest server's answer fails", async () => {
  const response = await worker(host, [tab(site, () => ({ error: "the connection closed before the end of the response body" }))])(`${site}port/8080/`);
  assert.equal(response.status, 502);
  assert.match(await response.text(), /connection closed/);
});

test("redirects port/<n> to port/<n>/, keeping the query, so that relative links stay under it", async () => {
  const ride = tab(site, served("unused"));
  const response = await worker(host, [ride])(`${site}port/8080?a=b`);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get("location"), `${site}port/8080/?a=b`);
  assert.equal(ride.seen.length, 0);
});

test("maps a redirect to the server's own address, or to an absolute path, under port/<n>/", async () => {
  for (const [location, mapped] of [
    ["http://localhost:8080/landed?x=1", `${site}port/8080/landed?x=1`],
    ["http://127.0.0.1:8080/", `${site}port/8080/`],
    ["/landed", `${site}port/8080/landed`],
    ["https://example.com/elsewhere", "https://example.com/elsewhere"],
    ["relative", "relative"],
  ]) {
    const ride = tab(site, () => ({ status: 302, statusText: "Found", headers: [["location", location]], body: new ArrayBuffer(0) }));
    const response = await worker(host, [ride])(`${site}port/8080/go`);
    assert.equal(response.status, 302, location);
    assert.equal(response.headers.get("location"), mapped, location);
  }
});

test("keeps a response that has no body, such as 204, without one", async () => {
  const ride = tab(site, () => ({ status: 204, statusText: "No Content", headers: [], body: new ArrayBuffer(0) }));
  const response = await worker(host, [ride])(`${site}port/8080/`);
  assert.equal(response.status, 204);
  assert.equal(response.body, null);
});

test("leaves relayed responses without the isolation headers, so that served pages can load other sites' resources", async () => {
  const response = await worker(host, [tab(site, served("page"))])(`${site}port/8080/`);
  assert.equal(response.headers.get("cross-origin-embedder-policy"), null);
  assert.equal(response.headers.get("cross-origin-opener-policy"), null);
});

test("leaves other paths, and port numbers outside 1 to 65535, to the host", async () => {
  const ride = tab(site, served("relayed"));
  for (const path of ["portable.html", "port/", "port/abc/", "port/0/", "port/65536/", "rd/port/8080/"]) {
    const response = await worker(host, [ride])(site + path);
    assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp", path);
  }
  assert.equal(ride.seen.length, 0);
});

test("relays a request from a page served through the relay to an absolute path of the site to that page's server", async () => {
  const page = tab(`${site}port/8080/`);
  const ride = tab(site, served("olleh"));
  const response = await worker(host, [page, ride])("https://abrudz.github.io/Exec?x=1", { method: "POST", body: "\"hello\"" }, { client: page });
  assert.equal(await response.text(), "olleh");
  const [message] = ride.seen;
  assert.deepEqual([message.port, message.path, message.method], [8080, "/Exec?x=1", "POST"]);
  assert.equal(new TextDecoder().decode(message.body), "\"hello\"");
  assert.equal(page.seen.length, 0);
});

test("leaves the site's own pages' requests, and a relayed page's requests to other sites, to the host", async () => {
  const page = tab(`${site}port/8080/`);
  const ride = tab(site, served("relayed"));
  const send = worker(host, [page, ride]);
  for (const [url, client] of [[`${site}rd/page.mjs`, ride], [`${site}rd/page.mjs`, undefined], ["https://example.com/Exec", page]]) {
    const response = await send(url, undefined, { client });
    assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp", url);
  }
  assert.equal(ride.seen.length, 0);
});

const html = (body) => served(body, { headers: [["content-type", "text/html; charset=utf-8"]] });
const SCRIPT = /<script>[\s\S]*?<\/script>/;

test("adds a script to a page served through the relay after its head tag, and leaves the page otherwise as it was", async () => {
  const page = "<!DOCTYPE html><html><head><title>⍝ page</title></head><body><a href=\"/x\">x</a></body></html>";
  const response = await worker(host, [tab(site, html(page))])(`${site}port/8080/`, undefined, { navigate: true });
  const body = await response.text();
  assert.match(body, /^<!DOCTYPE html><html><head><script>/);
  assert.equal(body.replace(SCRIPT, ""), page);
});

test("puts the script after the html tag, after the doctype, or first, when the page has no head tag", async () => {
  for (const [page, before] of [
    ["<html lang=\"en\"><body>x</body></html>", "<html lang=\"en\">"],
    ["<!doctype html><header>h</header>", "<!doctype html>"],
    ["<p>x</p>", ""],
  ]) {
    const response = await worker(host, [tab(site, html(page))])(`${site}port/8080/`, undefined, { navigate: true });
    const body = await response.text();
    assert.ok(body.startsWith(`${before}<script>`), page);
    assert.equal(body.replace(SCRIPT, ""), page);
  }
});

test("adds the script only to pages being opened: not to other types, to HTML a page fetches, or to compressed bodies", async () => {
  const page = "<!DOCTYPE html><html><head></head></html>";
  for (const [answer, navigate] of [
    [served(page), true],
    [html(page), false],
    [served(page, { headers: [["content-type", "text/html"], ["content-encoding", "gzip"]] }), true],
  ]) {
    const response = await worker(host, [tab(site, answer)])(`${site}port/8080/`, undefined, { navigate });
    assert.equal(await response.text(), page);
  }
});
