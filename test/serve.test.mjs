import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { serve } from "../serve.mjs";

async function withServer(pages, run) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-serve-")) + sep;
  await writeFile(join(root, "index.html"), "<p>hi</p>");
  await writeFile(join(root, "disk.bin"), "0123456789");
  await writeFile(join(root, ".secret"), "no");
  await mkdir(join(root, "sub"));
  const { server, url } = await serve({ port: 0, pages, root });
  try {
    await run(url);
  } finally {
    server.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("serves files with cross-origin isolation headers", () => withServer(false, async (url) => {
  const response = await fetch(url);
  assert.equal(await response.text(), "<p>hi</p>");
  assert.equal(response.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
}));

test("serves byte ranges with a stable validator", () => withServer(false, async (url) => {
  const part = await fetch(url + "disk.bin", { headers: { Range: "bytes=2-4" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), "bytes 2-4/10");
  assert.equal(await part.text(), "234");
  const again = await fetch(url + "disk.bin", { headers: { Range: "bytes=0-0" } });
  assert.equal(again.headers.get("etag"), part.headers.get("etag"));
  await again.arrayBuffer();
  const suffix = await fetch(url + "disk.bin", { headers: { Range: "bytes=-3" } });
  assert.equal(await suffix.text(), "789");
}));

test("refuses an unsatisfiable range", () => withServer(false, async (url) => {
  const response = await fetch(url + "disk.bin", { headers: { Range: "bytes=20-30" } });
  assert.equal(response.status, 416);
  await response.arrayBuffer();
}));

test("pages mode sends no isolation headers and serves under the project path", () => withServer(true, async (url) => {
  assert.match(url, /\/ride-dyalog\/$/);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cross-origin-embedder-policy"), null);
  await page.arrayBuffer();
  const root = await fetch(new URL("/", url), { redirect: "manual" });
  assert.equal(root.status, 302);
  assert.equal(root.headers.get("location"), "/ride-dyalog/");
}));

test("refuses path traversal and dotfiles", () => withServer(false, async (url) => {
  for (const path of ["..%2fx", "%2e%2e/x", ".secret", "sub/..%2f..%2fx"]) {
    const response = await fetch(url + path);
    assert.equal(response.status, 404, path);
    await response.arrayBuffer();
  }
}));

test("refuses methods other than GET and HEAD", () => withServer(false, async (url) => {
  const response = await fetch(url, { method: "POST" });
  assert.equal(response.status, 405);
  await response.arrayBuffer();
}));

test("refuses requests addressed to another host", () => withServer(false, async (url) => {
  const status = await new Promise((resolve, reject) => {
    request(url, { headers: { Host: "evil.example" } }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on("error", reject).end();
  });
  assert.equal(status, 403);
}));
