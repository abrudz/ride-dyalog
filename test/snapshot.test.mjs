import { test } from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";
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
    requests.push(url);
    const name = new URL(url).pathname.split("/").pop();
    if (name === "dyalog.snapshot.gz") {
      return snapshot === undefined ? new Response("missing", { status: 404 }) : new Response(snapshot, { status: snapshotStatus });
    }
    const size = sizes[name];
    assert.equal(init.headers?.range, "bytes=0-0");
    return new Response("x", { status: 206, headers: { "content-range": `bytes 0-0/${size}`, etag: `"${name}"` } });
  };
  return { fetchImpl, requests };
}

const assets = {
  snapshot: "https://h.test/site/disk/dyalog.snapshot.gz",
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
const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes));

test("returns nothing when no snapshot is published", async () => {
  const { fetchImpl } = site();
  assert.equal(await loadSnapshot(decode, assets, fetchImpl), undefined);
});

test("decompresses a gzip snapshot and points its disks at the served files", async () => {
  const { fetchImpl } = site({ snapshot: gzipSync(encode(saved())) });
  const snapshot = await loadSnapshot(decode, assets, fetchImpl);
  assert.equal(snapshot.disks[0].identity, "base https://h.test/site/disk/debian.erofs 100 \"debian.erofs\"");
  assert.equal(snapshot.disks[0].stamp, "base https://h.test/site/disk/debian.erofs 100 \"debian.erofs\"");
  assert.equal(snapshot.disks[1].identity, "base https://h.test/site/disk/dyalog.ext4 200 \"dyalog.ext4\"");
  assert.equal(snapshot.disks[2].identity, "base https://h.test/site/disk/dotnet.erofs 300 \"dotnet.erofs\"");
});

test("accepts a snapshot that the browser has already decompressed", async () => {
  const { fetchImpl } = site({ snapshot: encode(saved()) });
  assert.equal((await loadSnapshot(decode, assets, fetchImpl)).disks.length, 3);
});

test("refuses a snapshot taken with disks of a different size", async () => {
  const { fetchImpl } = site({ snapshot: gzipSync(encode(saved())), sizes: { "debian.erofs": 100, "dyalog.ext4": 999, "dotnet.erofs": 300 } });
  await assert.rejects(loadSnapshot(decode, assets, fetchImpl), /changed/);
});

test("reports a server error for the snapshot", async () => {
  const { fetchImpl } = site({ snapshot: "boom", snapshotStatus: 500 });
  await assert.rejects(loadSnapshot(decode, assets, fetchImpl), /500/);
});

test("asks for the disks' sizes while the snapshot downloads", async () => {
  const { fetchImpl: serve, requests } = site({ snapshot: gzipSync(encode(saved())) });
  const sizesAsked = () => requests.filter((url) => !url.endsWith(".snapshot.gz")).length;
  let askedBeforeSnapshot;
  // The snapshot arrives once the three sizes have been asked for, or after a while.
  const fetchImpl = async (url, init) => {
    const response = serve(url, init);
    if (!url.endsWith(".snapshot.gz")) return response;
    for (let waited = 0; sizesAsked() < 3 && waited < 200; waited += 5) await new Promise((resolve) => setTimeout(resolve, 5));
    askedBeforeSnapshot = sizesAsked();
    return response;
  };
  await loadSnapshot(decode, assets, fetchImpl);
  assert.equal(askedBeforeSnapshot, 3);
});

test("returns nothing when no snapshot is published, whatever the disks answer", async () => {
  const fetchImpl = async (url) => (url.endsWith(".snapshot.gz")
    ? new Response("missing", { status: 404 })
    : new Response("no ranges here", { status: 200 }));
  assert.equal(await loadSnapshot(decode, assets, fetchImpl), undefined);
});
