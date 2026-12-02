import { test } from "node:test";
import assert from "node:assert/strict";
import { unzipSync, zipSync } from "fflate";
import { MemoryFs } from "unkernel/node";
import { extractZip, listTree, removePath, writeFiles, zipPath } from "../src/folder-ops.mjs";

const bytes = (text) => new TextEncoder().encode(text);
const text = (data) => new TextDecoder().decode(data);

function recorder() {
  const calls = [];
  return { calls, changed: (paths) => calls.push(...paths) };
}

test("writes uploaded files, creating their folders, and reports the paths", () => {
  const fs = new MemoryFs();
  const r = recorder();
  writeFiles(fs, [{ path: "/data/a.csv", data: bytes("1,2") }, { path: "/b.txt", data: bytes("b") }], r.changed);
  assert.equal(fs.readText("/data/a.csv"), "1,2");
  assert.equal(fs.readText("/b.txt"), "b");
  assert.deepEqual(r.calls.sort(), ["/b.txt", "/data", "/data/a.csv"]);
});

test("lists the folder as a tree, directories first, with file sizes", () => {
  const fs = new MemoryFs({ "z.txt": "zz", proj: { "a.aplf": "abc", sub: { "b.apln": "b" } } });
  assert.deepEqual(listTree(fs), [
    { path: "/proj", name: "proj", depth: 0, type: "dir" },
    { path: "/proj/sub", name: "sub", depth: 1, type: "dir" },
    { path: "/proj/sub/b.apln", name: "b.apln", depth: 2, type: "file", size: 1 },
    { path: "/proj/a.aplf", name: "a.aplf", depth: 1, type: "file", size: 3 },
    { path: "/z.txt", name: "z.txt", depth: 0, type: "file", size: 2 },
  ]);
});

test("zips a folder with paths relative to it", () => {
  const fs = new MemoryFs({ proj: { "a.aplf": "abc", sub: { "b.apln": "b" } } });
  const entries = unzipSync(zipPath(fs, "/proj"));
  assert.deepEqual(Object.keys(entries).filter((k) => !k.endsWith("/")).sort(), ["a.aplf", "sub/b.apln"]);
  assert.equal(text(entries["sub/b.apln"]), "b");
});

test("zips the whole folder from its root", () => {
  const fs = new MemoryFs({ "x.txt": "x", d: { "y.txt": "y" } });
  assert.deepEqual(Object.keys(unzipSync(zipPath(fs, "/"))).filter((k) => !k.endsWith("/")).sort(), ["d/y.txt", "x.txt"]);
});

test("zips a single file under its own name", () => {
  const fs = new MemoryFs({ d: { "y.txt": "y" } });
  assert.deepEqual(Object.keys(unzipSync(zipPath(fs, "/d/y.txt"))), ["y.txt"]);
});

test("extracts a zip into a folder, keeping its directories, and reports the paths", () => {
  const fs = new MemoryFs();
  const r = recorder();
  const archive = zipSync({ "proj/": new Uint8Array(0), "proj/a.aplf": bytes("abc"), "top.txt": bytes("t") });
  extractZip(fs, "/restored", archive, r.changed);
  assert.equal(fs.readText("/restored/proj/a.aplf"), "abc");
  assert.equal(fs.readText("/restored/top.txt"), "t");
  assert.ok(r.calls.includes("/restored/proj/a.aplf"));
});

test("refuses zip entries that would land outside the folder", () => {
  const fs = new MemoryFs();
  assert.throws(() => extractZip(fs, "/in", zipSync({ "../evil.txt": bytes("x") }), () => {}), /outside/);
  assert.equal(fs.exists("/evil.txt"), false);
});

test("round-trips the whole folder through a zip", () => {
  const original = new MemoryFs({ "x.txt": "x", d: { "y.txt": "y", e: { "z.bin": "zzz" } } });
  const copy = new MemoryFs();
  extractZip(copy, "/", zipPath(original, "/"), () => {});
  assert.deepEqual(listTree(copy), listTree(original));
});

test("removes a file, or a folder with everything in it, and reports the path", () => {
  const fs = new MemoryFs({ "x.txt": "x", d: { "y.txt": "y" } });
  const r = recorder();
  removePath(fs, "/d", r.changed);
  removePath(fs, "/x.txt", r.changed);
  assert.deepEqual(fs.list("/"), []);
  assert.deepEqual(r.calls, ["/d", "/x.txt"]);
});
