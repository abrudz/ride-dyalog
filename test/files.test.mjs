import { test } from "node:test";
import assert from "node:assert/strict";
import { MemoryFs } from "unkernel/node";
import { loadFiles, mirrorFiles } from "../src/files.mjs";

const bytes = (text) => new TextEncoder().encode(text);
const text = (data) => new TextDecoder().decode(data);
const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

// The store interface the page's IndexedDB adapter implements, kept in memory.
function memoryStore(records = []) {
  const map = new Map(records.map((r) => [r.path, r]));
  const applied = [];
  return {
    map,
    applied,
    async getAll() { return [...map.values()]; },
    async apply({ puts, deletes }) {
      applied.push({ puts: puts.map((r) => r.path), deletes });
      for (const path of deletes) {
        for (const key of [...map.keys()]) if (key === path || key.startsWith(`${path}/`)) map.delete(key);
      }
      for (const record of puts) map.set(record.path, record);
    },
  };
}

// What the guest does over 9p: these methods report changes, MemoryFs's host helpers do not.
function writeAsGuest(fs, path, content) {
  const file = fs.exists(path) ? fs.open(path, 1) : fs.create(path, 0o644);
  file.write(0, bytes(content));
}

test("loads saved directories, files and links into the folder", async () => {
  const fs = new MemoryFs();
  await loadFiles(fs, memoryStore([
    { path: "/ws", kind: "dir", mode: 0o755 },
    { path: "/ws/a.dws", kind: "file", mode: 0o600, data: bytes("workspace") },
    { path: "/latest", kind: "symlink", target: "ws/a.dws" },
  ]));
  assert.equal(fs.readText("/ws/a.dws"), "workspace");
  assert.equal(fs.stat("/ws/a.dws").mode & 0o777, 0o600);
  assert.equal(fs.stat("/ws").type, "dir");
  assert.equal(fs.readlink("/latest"), "ws/a.dws");
});

test("does not save back the files it loads", async () => {
  const fs = new MemoryFs();
  const store = memoryStore([{ path: "/a.txt", kind: "file", mode: 0o644, data: bytes("x") }]);
  await loadFiles(fs, store);
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  await mirror.flush();
  assert.deepEqual(store.applied, []);
});

test("saves a file the guest creates and writes", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  writeAsGuest(fs, "/note.txt", "hello");
  await mirror.flush();
  const record = store.map.get("/note.txt");
  assert.equal(record.kind, "file");
  assert.equal(text(record.data), "hello");
  assert.equal(record.mode & 0o777, 0o644);
});

test("saves a directory the guest creates", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.mkdir("/project", 0o755);
  await mirror.flush();
  assert.equal(store.map.get("/project").kind, "dir");
});

test("saves a symbolic link the guest creates", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.symlink("/latest", "a.dws");
  await mirror.flush();
  assert.deepEqual({ ...store.map.get("/latest") }, { path: "/latest", kind: "symlink", target: "a.dws" });
});

test("removes a file the guest deletes", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  writeAsGuest(fs, "/note.txt", "hello");
  await mirror.flush();
  fs.remove("/note.txt", false);
  await mirror.flush();
  assert.equal(store.map.has("/note.txt"), false);
});

test("removes a deleted directory and everything saved under it", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.mkdir("/d", 0o755);
  writeAsGuest(fs, "/d/a.txt", "a");
  await mirror.flush();
  fs.remove("/d/a.txt", false);
  fs.remove("/d", true);
  await mirror.flush();
  assert.deepEqual([...store.map.keys()], []);
});

test("moves a renamed directory's contents to the new path", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.mkdir("/old", 0o755);
  writeAsGuest(fs, "/old/a.txt", "a");
  await mirror.flush();
  fs.rename("/old", "/new");
  await mirror.flush();
  assert.deepEqual([...store.map.keys()].sort(), ["/new", "/new/a.txt"]);
  assert.equal(text(store.map.get("/new/a.txt").data), "a");
});

test("saves each changed file once per save however many writes it got", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  for (let i = 0; i < 5; i++) writeAsGuest(fs, "/big.dws", `part ${i}`);
  await mirror.flush();
  assert.equal(store.applied.length, 1);
  assert.deepEqual(store.applied[0].puts, ["/big.dws"]);
});

test("saves once the guest has stopped changing files for a moment", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  mirrorFiles(fs, store, { quietMs: 40, maxMs: 10_000 });
  writeAsGuest(fs, "/a.txt", "a");
  await tick(15);
  writeAsGuest(fs, "/a.txt", "b");
  await tick(15);
  assert.equal(store.map.size, 0);
  await tick(80);
  assert.equal(text(store.map.get("/a.txt").data), "b");
});

test("saves within the maximum delay while the guest keeps changing files", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  mirrorFiles(fs, store, { quietMs: 40, maxMs: 100 });
  for (let i = 0; i < 12; i++) {
    writeAsGuest(fs, "/a.txt", String(i));
    await tick(15);
  }
  assert.ok(store.applied.length >= 1);
});

test("reports the first save once", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  let saved = 0;
  const mirror = mirrorFiles(fs, store, { quietMs: 1, onSaved: () => { saved++; } });
  writeAsGuest(fs, "/a.txt", "a");
  await mirror.flush();
  writeAsGuest(fs, "/b.txt", "b");
  await mirror.flush();
  assert.equal(saved, 1);
});

test("reports how many files it loaded", async () => {
  const fs = new MemoryFs();
  const loaded = await loadFiles(fs, memoryStore([
    { path: "/ws", kind: "dir", mode: 0o755 },
    { path: "/ws/a.dws", kind: "file", mode: 0o644, data: bytes("a") },
    { path: "/b.txt", kind: "file", mode: 0o644, data: bytes("b") },
  ]));
  assert.equal(loaded, 2);
});

test("saves nothing once stopped, including changes made before", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  writeAsGuest(fs, "/a.txt", "a");
  mirror.stop();
  await mirror.flush();
  writeAsGuest(fs, "/b.txt", "b");
  await tick(20);
  assert.deepEqual(store.applied, []);
});

test("saves a file the page reports as changed", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.writeFile("/uploaded.txt", "from the page");
  mirror.hostChanged(["/uploaded.txt"]);
  await mirror.flush();
  assert.equal(text(store.map.get("/uploaded.txt").data), "from the page");
});

test("saves a directory the page reports with everything under it", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.writeFile("/proj/a.aplf", "a");
  fs.writeFile("/proj/sub/b.apln", "b");
  mirror.hostChanged(["/proj"]);
  await mirror.flush();
  assert.deepEqual([...store.map.keys()].sort(), ["/proj", "/proj/a.aplf", "/proj/sub", "/proj/sub/b.apln"]);
});

test("removes what the page deletes", async () => {
  const fs = new MemoryFs();
  const store = memoryStore([{ path: "/old.txt", kind: "file", mode: 0o644, data: bytes("x") }]);
  await loadFiles(fs, store);
  const mirror = mirrorFiles(fs, store, { quietMs: 1 });
  fs.rm("/old.txt");
  mirror.hostChanged(["/old.txt"]);
  await mirror.flush();
  assert.equal(store.map.has("/old.txt"), false);
});

test("saves page changes on its own after the quiet period", async () => {
  const fs = new MemoryFs();
  const store = memoryStore();
  mirrorFiles(fs, store, { quietMs: 5 }).hostChanged(["/later.txt"]);
  fs.writeFile("/later.txt", "l");
  await tick(40);
  assert.equal(store.map.has("/later.txt"), true);
});
