import { test } from "node:test";
import assert from "node:assert/strict";
import { imagesChanged, loadManifest } from "../src/manifest.mjs";

const site = "https://h.test/ride-dyalog/";
const published = {
  distro: "disk/aaaa/debian.erofs", disk: "disk/bbbb/dyalog.ext4", dotnet: "disk/dddd/dotnet.erofs", snapshot: "disk/dyalog.snapshot.br",
};

function server(manifest = published, { fail = false } = {}) {
  const requests = [];
  const fetchImpl = async (url, init = {}) => {
    requests.push({ url: String(url), cache: init.cache });
    if (fail) throw new TypeError("network error");
    return new Response(JSON.stringify(manifest), { headers: { "content-type": "application/json" } });
  };
  return { fetchImpl, requests };
}

test("loads the manifest bypassing the HTTP cache", async () => {
  const { fetchImpl, requests } = server();
  await loadManifest(site, fetchImpl);
  assert.deepEqual(requests, [{ url: `${site}disk/manifest.json`, cache: "no-cache" }]);
});

test("resolves image paths against the site", async () => {
  const { fetchImpl } = server();
  assert.deepEqual(await loadManifest(site, fetchImpl), {
    distro: `${site}disk/aaaa/debian.erofs`, disk: `${site}disk/bbbb/dyalog.ext4`, dotnet: `${site}disk/dddd/dotnet.erofs`,
    snapshot: `${site}disk/dyalog.snapshot.br`,
  });
});

test("reports an update when a deployment has replaced the images in use", async () => {
  const running = await loadManifest(site, server().fetchImpl);
  const { fetchImpl } = server({ ...published, disk: "disk/cccc/dyalog.ext4" });
  assert.equal(await imagesChanged(site, running, fetchImpl), true);
});

test("reports an update when a deployment has replaced the .NET disk", async () => {
  const running = await loadManifest(site, server().fetchImpl);
  const { fetchImpl } = server({ ...published, dotnet: "disk/eeee/dotnet.erofs" });
  assert.equal(await imagesChanged(site, running, fetchImpl), true);
});

test("does not report an update when the images are unchanged", async () => {
  const running = await loadManifest(site, server().fetchImpl);
  const { fetchImpl } = server({ ...published, snapshot: "disk/other.snapshot.br" });
  assert.equal(await imagesChanged(site, running, fetchImpl), false);
});

test("does not report an update when the manifest cannot be fetched", async () => {
  const running = await loadManifest(site, server().fetchImpl);
  assert.equal(await imagesChanged(site, running, server(published, { fail: true }).fetchImpl), false);
});
