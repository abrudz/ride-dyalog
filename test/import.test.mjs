import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { MemoryFs } from "unkernel/node";
import { importFromUrl, importedPath } from "../src/import.mjs";

const bytes = (text) => new TextEncoder().encode(text);
const serving = (body, status = 200) => async () => new Response(body, { status });

test("extracts a zip from the link into the folder and reports the paths", async () => {
  const fs = new MemoryFs();
  const changed = [];
  const archive = zipSync({ "proj/a.aplf": bytes("a"), "readme.txt": bytes("r") });
  const result = await importFromUrl("https://h.test/x/course.zip", fs, (paths) => changed.push(...paths), serving(archive));
  assert.equal(fs.readText("/proj/a.aplf"), "a");
  assert.equal(fs.readText("/readme.txt"), "r");
  assert.ok(changed.includes("/proj/a.aplf"));
  assert.deepEqual(result, { files: 2, zip: true });
});

test("recognises a zip by its contents, whatever the link's name", async () => {
  const fs = new MemoryFs();
  await importFromUrl("https://h.test/get?id=7", fs, () => {}, serving(zipSync({ "in.txt": bytes("z") })));
  assert.equal(fs.readText("/in.txt"), "z");
});

test("saves anything else under the link's file name", async () => {
  const fs = new MemoryFs();
  const result = await importFromUrl("https://h.test/data/prices%202026.csv?v=1", fs, () => {}, serving("a,b"));
  assert.equal(fs.readText("/prices 2026.csv"), "a,b");
  assert.deepEqual(result, { files: 1, zip: false, path: "/prices 2026.csv" });
});

test("names the path a link's file is saved at, without fetching it", () => {
  assert.equal(importedPath("https://h.test/data/prices%202026.csv?v=1"), "/prices 2026.csv");
  assert.equal(importedPath("https://github.com/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog#L10"), "/Jarvis.dyalog");
  assert.equal(importedPath("https://h.test/"), "/download");
});

test("names a file from a link without a file name 'download'", async () => {
  const fs = new MemoryFs();
  await importFromUrl("https://h.test/", fs, () => {}, serving("x"));
  assert.equal(fs.readText("/download"), "x");
});

test("reports a failed request with its status and writes nothing", async () => {
  const fs = new MemoryFs();
  await assert.rejects(importFromUrl("https://h.test/missing.zip", fs, () => {}, serving("no", 404)), /404/);
  assert.deepEqual(fs.list("/"), []);
});

// Serves `body` and records the links it is asked for.
function recording(body = "x") {
  const asked = [];
  return { asked, fetchImpl: async (url) => (asked.push(String(url)), new Response(body)) };
}

const RAW = "https://raw.githubusercontent.com/Dyalog/Jarvis";

test("fetches a GitHub file page for a branch from raw.githubusercontent.com, saved under the file's name", async () => {
  const fs = new MemoryFs();
  const { asked, fetchImpl } = recording(":Namespace Jarvis");
  await importFromUrl("https://github.com/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog", fs, () => {}, fetchImpl);
  assert.deepEqual(asked, [`${RAW}/master/Source/Jarvis.dyalog`]);
  assert.equal(fs.readText("/Jarvis.dyalog"), ":Namespace Jarvis");
});

test("fetches a GitHub file page for a commit from raw.githubusercontent.com", async () => {
  const { asked, fetchImpl } = recording();
  const commit = "5e3b3c5ef287185da7185a73025cc51afff2abb2";
  await importFromUrl(`https://github.com/Dyalog/Jarvis/blob/${commit}/Source/Jarvis.dyalog`, new MemoryFs(), () => {}, fetchImpl);
  assert.deepEqual(asked, [`${RAW}/${commit}/Source/Jarvis.dyalog`]);
});

test("keeps a GitHub link's ref as written, with slashes or refs/heads/", async () => {
  const { asked, fetchImpl } = recording();
  await importFromUrl("https://github.com/Dyalog/Jarvis/blob/release/1.80/README.md", new MemoryFs(), () => {}, fetchImpl);
  await importFromUrl("https://github.com/Dyalog/Jarvis/blob/refs/heads/master/README.md", new MemoryFs(), () => {}, fetchImpl);
  assert.deepEqual(asked, [`${RAW}/release/1.80/README.md`, `${RAW}/refs/heads/master/README.md`]);
});

test("fetches GitHub's own raw links from raw.githubusercontent.com, whose redirect browsers reject", async () => {
  const { asked, fetchImpl } = recording();
  await importFromUrl("https://github.com/Dyalog/Jarvis/raw/refs/heads/master/Source/Jarvis.dyalog", new MemoryFs(), () => {}, fetchImpl);
  await importFromUrl("https://www.github.com/Dyalog/Jarvis/raw/master/Source/Jarvis.dyalog", new MemoryFs(), () => {}, fetchImpl);
  assert.deepEqual(asked, [`${RAW}/refs/heads/master/Source/Jarvis.dyalog`, `${RAW}/master/Source/Jarvis.dyalog`]);
});

test("drops a GitHub file link's query and line anchor", async () => {
  const fs = new MemoryFs();
  const { asked, fetchImpl } = recording("z");
  await importFromUrl("https://github.com/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog?plain=1#L10-L20", fs, () => {}, fetchImpl);
  assert.deepEqual(asked, [`${RAW}/master/Source/Jarvis.dyalog`]);
  assert.equal(fs.readText("/Jarvis.dyalog"), "z");
});

test("fetches other links as given, including other GitHub pages", async () => {
  const links = [
    "https://github.com/Dyalog/Jarvis",
    "https://github.com/Dyalog/Jarvis/tree/master/Source",
    "https://github.com/Dyalog/Jarvis/blob/master",
    `${RAW}/master/Source/Jarvis.dyalog`,
    "https://h.test/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog",
  ];
  const { asked, fetchImpl } = recording();
  for (const link of links) await importFromUrl(link, new MemoryFs(), () => {}, fetchImpl);
  assert.deepEqual(asked, links);
});
