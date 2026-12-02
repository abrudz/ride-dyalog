import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync } from "fflate";
import { MemoryFs } from "unkernel/node";
import { importFromUrl } from "../src/import.mjs";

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
  assert.deepEqual(result, { files: 1, zip: false });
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
