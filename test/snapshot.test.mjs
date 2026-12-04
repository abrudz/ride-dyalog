import { test } from "node:test";
import assert from "node:assert/strict";
import { loadSnapshot, rebase } from "../src/snapshot.mjs";

const current = new Map([
  ["dyalog.ext4", { url: "https://me.github.io/ride-dyalog/disk/dyalog.ext4", size: "57671680", validator: "W/\"abc\"" }],
]);

test("points a snapshot's HTTP disk records at the files served now", () => {
  assert.equal(rebase("base http://127.0.0.1:1/disk/dyalog.ext4 57671680 \"29-1a\"", current),
    "base https://me.github.io/ride-dyalog/disk/dyalog.ext4 57671680 W/\"abc\"");
});

test("leaves records that are not HTTP disks unchanged", () => {
  assert.equal(rebase("distro erofs size=1 uuid=u label=kwroot head=h", current), "distro erofs size=1 uuid=u label=kwroot head=h");
});

test("refuses a snapshot whose disks were rebuilt", () => {
  assert.throws(() => rebase("base http://h/disk/dyalog.ext4 4096 \"x\"", current), /changed/);
});

test("refuses a snapshot that names an unknown disk", () => {
  assert.throws(() => rebase("base http://h/disk/other.img 4096 \"x\"", current), /unknown disk/);
});

// A server holding a snapshot and three disks, answering the requests loadSnapshot makes.
function site({ snapshot, snapshotStatus = 200, sizes = { "debian.erofs": 100, "dyalog.ext4": 200, "dotnet.erofs": 300 } } = {}) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url, init });
    const name = new URL(url).pathname.split("/").pop();
    if (name === "dyalog.snapshot.br") {
      return snapshot === undefined ? new Response("missing", { status: 404 }) : new Response(snapshot, { status: snapshotStatus });
    }
    const size = sizes[name];
    assert.equal(init.headers?.range, "bytes=0-0");
    return new Response("x", { status: 206, headers: { "content-range": `bytes 0-0/${size}`, etag: `"${name}"` } });
  };
  return { fetchImpl, requests };
}

const assets = {
  snapshot: "https://h.test/site/disk/dyalog.snapshot.br",
  distro: "https://h.test/site/disk/debian.erofs",
  disk: "https://h.test/site/disk/dyalog.ext4",
  dotnet: "https://h.test/site/disk/dotnet.erofs",
};
const saved = () => ({
  disks: [
    { name: "wda", identity: "base http://127.0.0.1:9/disk/debian.erofs 100 \"old\"", stamp: "base http://127.0.0.1:9/disk/debian.erofs 100 \"old\"" },
    { name: "wdb", identity: "base http://127.0.0.1:9/disk/dyalog.ext4 200 \"old\"" },
    { name: "wdc", identity: "base http://127.0.0.1:9/disk/dotnet.erofs 300 \"old\"" },
  ],
});
const encode = (value) => new TextEncoder().encode(JSON.stringify(value));
const decodeSnapshot = (bytes) => JSON.parse(new TextDecoder().decode(bytes));
// A stand-in for the brotli decoder: its "compression" inverts every byte.
const invert = (bytes) => bytes.map((byte) => byte ^ 0xff);
const compress = (value) => invert(encode(value));
const decompress = (stream) => stream.pipeThrough(new TransformStream({ transform: (chunk, controller) => controller.enqueue(invert(chunk)) }));
const load = (fetchImpl, options = {}) => loadSnapshot(assets, { decodeSnapshot, decompress, fetchImpl, ...options });

test("returns nothing when no snapshot is published", async () => {
  const { fetchImpl } = site();
  assert.equal(await load(fetchImpl), undefined);
});

test("decodes the snapshot and points its disks at the served files", async () => {
  const { fetchImpl } = site({ snapshot: compress(saved()) });
  const snapshot = await load(fetchImpl);
  assert.equal(snapshot.disks[0].identity, "base https://h.test/site/disk/debian.erofs 100 \"debian.erofs\"");
  assert.equal(snapshot.disks[0].stamp, "base https://h.test/site/disk/debian.erofs 100 \"debian.erofs\"");
  assert.equal(snapshot.disks[1].identity, "base https://h.test/site/disk/dyalog.ext4 200 \"dyalog.ext4\"");
  assert.equal(snapshot.disks[2].identity, "base https://h.test/site/disk/dotnet.erofs 300 \"dotnet.erofs\"");
});

test("decodes the snapshot as it downloads", async () => {
  const bytes = compress(saved());
  const events = [];
  const decoded = Promise.withResolvers();
  // The snapshot's second half is sent once the decoder has had the first, or after a while.
  const body = new ReadableStream({
    async start(controller) {
      controller.enqueue(bytes.slice(0, 10));
      await Promise.race([decoded.promise, new Promise((resolve) => setTimeout(resolve, 200))]);
      events.push("second half sent");
      controller.enqueue(bytes.slice(10));
      controller.close();
    },
  });
  const { fetchImpl: serve } = site();
  const fetchImpl = async (url, init) => (url === assets.snapshot ? new Response(body) : serve(url, init));
  const watched = (stream) => decompress(stream).pipeThrough(new TransformStream({
    transform(chunk, controller) {
      events.push("decoded");
      decoded.resolve();
      controller.enqueue(chunk);
    },
  }));
  assert.equal((await load(fetchImpl, { decompress: watched })).disks.length, 3);
  assert.deepEqual(events.slice(0, 2), ["decoded", "second half sent"]);
});

test("reports a snapshot that does not decode", async () => {
  const { fetchImpl } = site({ snapshot: compress(saved()) });
  const failing = (stream) => stream.pipeThrough(new TransformStream({ transform: (chunk, controller) => controller.error(new Error("corrupt brotli")) }));
  await assert.rejects(load(fetchImpl, { decompress: failing }), /corrupt brotli/);
});

test("refuses a snapshot taken with disks of a different size", async () => {
  const { fetchImpl } = site({ snapshot: compress(saved()), sizes: { "debian.erofs": 100, "dyalog.ext4": 999, "dotnet.erofs": 300 } });
  await assert.rejects(load(fetchImpl), /changed/);
});

test("reports a server error for the snapshot", async () => {
  const { fetchImpl } = site({ snapshot: "boom", snapshotStatus: 500 });
  await assert.rejects(load(fetchImpl), /500/);
});

test("asks for the disks' sizes while the snapshot downloads", async () => {
  const { fetchImpl: serve, requests } = site({ snapshot: compress(saved()) });
  const sizesAsked = () => requests.filter(({ url }) => url !== assets.snapshot).length;
  let askedBeforeSnapshot;
  // The snapshot arrives once the three sizes have been asked for, or after a while.
  const fetchImpl = async (url, init) => {
    const response = serve(url, init);
    if (url !== assets.snapshot) return response;
    for (let waited = 0; sizesAsked() < 3 && waited < 200; waited += 5) await new Promise((resolve) => setTimeout(resolve, 5));
    askedBeforeSnapshot = sizesAsked();
    return response;
  };
  await load(fetchImpl);
  assert.equal(askedBeforeSnapshot, 3);
});

// A response kept in the HTTP cache for a one-byte range makes the SDK's later read of the disk's
// first chunk two requests.
test("keeps the disks' sizes out of the browser's cache", async () => {
  const { fetchImpl, requests } = site({ snapshot: compress(saved()) });
  await load(fetchImpl);
  const probes = requests.filter(({ url }) => url !== assets.snapshot);
  assert.equal(probes.length, 3);
  assert.ok(probes.every(({ init }) => init.cache === "no-store"), JSON.stringify(probes));
});

test("returns nothing when no snapshot is published, whatever the disks answer", async () => {
  const fetchImpl = async (url) => (url === assets.snapshot
    ? new Response("missing", { status: 404 })
    : new Response("no ranges here", { status: 200 }));
  assert.equal(await load(fetchImpl), undefined);
});
