import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../src/sw.js", import.meta.url), "utf8");

// Runs sw.js against a fake service-worker global; returns a function that sends one request
// through its fetch handler, with `upstream` playing the host.
function worker(upstream) {
  const listeners = {};
  const self = { addEventListener: (type, listener) => { listeners[type] = listener; }, skipWaiting() {}, clients: { claim: async () => {} } };
  vm.runInContext(source, vm.createContext({ self, fetch: upstream, Headers, Request, Response, URL }));
  return async (url, init) => {
    let response;
    listeners.fetch({ request: new Request(url, init), respondWith: (r) => { response = r; } });
    return response;
  };
}

const hostHeaders = { etag: "\"6b0d92d2-3700000\"", "last-modified": "Mon, 30 Nov 2026 15:14:26 GMT", "content-range": "bytes 0-9/57671680" };
const host = async () => new Response("0123456789", { status: 206, headers: hostHeaders });
const site = "https://abrudz.github.io/ride-dyalog/";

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
  for (const path of ["disk/manifest.json", "disk/dyalog.snapshot.gz", "rd/page.mjs"]) {
    const response = await worker(host)(site + path);
    assert.equal(response.headers.get("etag"), hostHeaders.etag, path);
    assert.equal(response.headers.get("last-modified"), hostHeaders["last-modified"], path);
  }
});
