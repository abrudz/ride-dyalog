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

// A server holding a snapshot and two disks, answering the requests loadSnapshot makes.
function site({ snapshot, snapshotStatus = 200, sizes = { "debian.erofs": 100, "dyalog.ext4": 200 } } = {}) {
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
};
const saved = () => ({
  ttys: ["session-1"],
  disks: [
    { name: "wda", identity: "base http://127.0.0.1:9/disk/debian.erofs 100 \"old\"", stamp: "base http://127.0.0.1:9/disk/debian.erofs 100 \"old\"" },
    { name: "wdb", identity: "base http://127.0.0.1:9/disk/dyalog.ext4 200 \"old\"" },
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
  assert.deepEqual(snapshot.ttys, ["session-1"]);
  assert.equal(snapshot.disks[0].identity, "base https://h.test/site/disk/debian.erofs 100 \"debian.erofs\"");
  assert.equal(snapshot.disks[0].stamp, "base https://h.test/site/disk/debian.erofs 100 \"debian.erofs\"");
  assert.equal(snapshot.disks[1].identity, "base https://h.test/site/disk/dyalog.ext4 200 \"dyalog.ext4\"");
});

test("accepts a snapshot that the browser has already decompressed", async () => {
  const { fetchImpl } = site({ snapshot: encode(saved()) });
  assert.deepEqual((await loadSnapshot(decode, assets, fetchImpl)).ttys, ["session-1"]);
});

test("refuses a snapshot without exactly one interpreter session", async () => {
  const { fetchImpl } = site({ snapshot: gzipSync(encode({ ...saved(), ttys: [] })) });
  await assert.rejects(loadSnapshot(decode, assets, fetchImpl), /session/);
});

test("refuses a snapshot taken with disks of a different size", async () => {
  const { fetchImpl } = site({ snapshot: gzipSync(encode(saved())), sizes: { "debian.erofs": 100, "dyalog.ext4": 999 } });
  await assert.rejects(loadSnapshot(decode, assets, fetchImpl), /changed/);
});

test("reports a server error for the snapshot", async () => {
  const { fetchImpl } = site({ snapshot: "boom", snapshotStatus: 500 });
  await assert.rejects(loadSnapshot(decode, assets, fetchImpl), /500/);
});
