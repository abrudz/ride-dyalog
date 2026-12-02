import { test } from "node:test";
import assert from "node:assert/strict";
import { LocalFs } from "../src/local-fs.mjs";
import { FakeDir } from "./fake-fsa.mjs";

const bytes = (text) => new TextEncoder().encode(text);
const text = (data) => new TextDecoder().decode(data);
const rw = { read: true, write: true, truncate: false, append: false };
const fixture = () => new FakeDir("project", { "a.txt": "hello world", src: { "f.aplf": "r←f x" }, empty: {} });

test("describes the root, directories and files with their sizes", async () => {
  const fs = new LocalFs(fixture());
  assert.equal((await fs.getattr("/")).type, "dir");
  assert.equal((await fs.getattr("/src")).type, "dir");
  const file = await fs.getattr("/a.txt");
  assert.equal(file.type, "file");
  assert.equal(file.size, 11);
});

test("reports a missing path as ENOENT", async () => {
  const fs = new LocalFs(fixture());
  await assert.rejects(fs.getattr("/nope.txt"), { code: "ENOENT" });
  await assert.rejects(fs.getattr("/src/nope/deeper"), { code: "ENOENT" });
});

test("lists a directory with the types of its entries", async () => {
  const fs = new LocalFs(fixture());
  const entries = (await fs.readdir("/")).map(({ name, type }) => `${name}:${type}`).sort();
  assert.deepEqual(entries, ["a.txt:file", "empty:dir", "src:dir"]);
});

test("reads a file at an offset", async () => {
  const fs = new LocalFs(fixture());
  const file = await fs.open("/a.txt", { ...rw, write: false });
  assert.equal(text(await file.read(6, 5)), "world");
  assert.equal(text(await file.read(6, 100)), "world");
});

test("creates a file whose writes are on disk once it is closed", async () => {
  const root = fixture();
  const fs = new LocalFs(root);
  const file = await fs.create("/new.txt", 0o644);
  assert.equal(await file.write(0, bytes("abc")), 3);
  await file.write(3, bytes("def"));
  assert.equal((await file.getattr()).size, 6);
  await file.close();
  assert.equal(root.text("/new.txt"), "abcdef");
});

test("refuses to create a file or directory that exists", async () => {
  const fs = new LocalFs(fixture());
  await assert.rejects(fs.create("/a.txt", 0o644), { code: "EEXIST" });
  await assert.rejects(fs.mkdir("/src", 0o755), { code: "EEXIST" });
});

test("writes at an offset inside a file, keeping the rest", async () => {
  const root = fixture();
  const fs = new LocalFs(root);
  const file = await fs.open("/a.txt", rw);
  await file.write(6, bytes("WORLD"));
  await file.close();
  assert.equal(root.text("/a.txt"), "hello WORLD");
});

test("reads back what it wrote before the file is closed", async () => {
  const fs = new LocalFs(fixture());
  const file = await fs.open("/a.txt", rw);
  await file.write(0, bytes("HELLO"));
  assert.equal(text(await file.read(0, 11)), "HELLO world");
  await file.write(11, bytes("!"));
  await file.close();
  assert.equal(text(await (await fs.open("/a.txt", rw)).read(0, 20)), "HELLO world!");
});

test("truncates on open when asked to", async () => {
  const root = fixture();
  const fs = new LocalFs(root);
  const file = await fs.open("/a.txt", { ...rw, truncate: true });
  await file.write(0, bytes("new"));
  await file.close();
  assert.equal(root.text("/a.txt"), "new");
});

test("truncates a file to a size by path and through an open file", async () => {
  const root = fixture();
  const fs = new LocalFs(root);
  await fs.setattr("/a.txt", { size: 5 });
  assert.equal(root.text("/a.txt"), "hello");
  const file = await fs.open("/a.txt", rw);
  await file.setattr({ size: 2 });
  await file.close();
  assert.equal(root.text("/a.txt"), "he");
});

test("creates directories", async () => {
  const root = fixture();
  const fs = new LocalFs(root);
  await fs.mkdir("/src/sub", 0o755);
  assert.equal((await fs.getattr("/src/sub")).type, "dir");
});

test("removes files and empty directories, and refuses non-empty ones", async () => {
  const fs = new LocalFs(fixture());
  await fs.remove("/a.txt", false);
  await fs.remove("/empty", true);
  await assert.rejects(fs.remove("/src", true), { code: "ENOTEMPTY" });
  assert.deepEqual((await fs.readdir("/")).map((e) => e.name), ["src"]);
});

test("renames a file, replacing a file at the target", async () => {
  const root = new FakeDir("p", { "a.txt": "A", "b.txt": "B" });
  const fs = new LocalFs(root);
  await fs.rename("/a.txt", "/b.txt");
  assert.equal(root.text("/b.txt"), "A");
  await assert.rejects(fs.getattr("/a.txt"), { code: "ENOENT" });
});

test("renames a directory with its contents into another directory", async () => {
  const root = fixture();
  const fs = new LocalFs(root);
  await fs.rename("/src", "/empty/moved");
  assert.equal(root.text("/empty/moved/f.aplf"), "r←f x");
  await assert.rejects(fs.getattr("/src"), { code: "ENOENT" });
});
