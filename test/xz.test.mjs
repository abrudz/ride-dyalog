import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { compressXz, xzModule } from "../src/xz.mjs";

// The decoder module as the build writes it from xz-decompress's bundle, imported from a file as
// the page imports it.
const dir = await mkdtemp(join(tmpdir(), "ride-dyalog-xz-"));
after(() => rm(dir, { recursive: true, force: true }));
const bundle = await readFile(new URL("../node_modules/xz-decompress/dist/package/xz-decompress.js", import.meta.url), "utf8");
await writeFile(join(dir, "xz.mjs"), xzModule(bundle));
const { decodeXz } = await import(pathToFileURL(join(dir, "xz.mjs")));

// About 600 kB that the decoder gives back in several pieces.
const sample = new TextEncoder().encode(Array.from({ length: 40_000 }, (_, i) => `line ${i} ${(i * 7919) % 1000}\n`).join(""));
const streamOf = (bytes) => new Blob([bytes]).stream();
const read = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer());

test("decodes what the build compresses", async () => {
  assert.deepEqual(await read(decodeXz(streamOf(compressXz(sample)))), sample);
});

test("compresses with a dictionary no larger than the input needs", async () => {
  const file = join(dir, "sample.xz");
  await writeFile(file, compressXz(sample));
  const memory = Number(/^summary\t(\d+)/m.exec(execFileSync("xz", ["--robot", "--list", "-vv", file], { encoding: "utf8" }))[1]);
  assert.ok(memory < 4 * 2 ** 20, `decoding needs ${memory} bytes`);
});

test("decodes two streams at the same time", async () => {
  const compressed = compressXz(sample);
  const rest = Promise.withResolvers();
  let pulls = 0;
  // The first stream's input stops halfway until the second stream has been decoded.
  const held = new ReadableStream({
    async pull(controller) {
      if (pulls++ === 0) return controller.enqueue(compressed.slice(0, compressed.length >> 1));
      await rest.promise;
      controller.enqueue(compressed.slice(compressed.length >> 1));
      controller.close();
    },
  });
  const first = decodeXz(held).getReader();
  const start = await first.read();
  let timer;
  const second = await Promise.race([
    read(decodeXz(streamOf(compressed))),
    new Promise((resolve) => { timer = setTimeout(resolve, 2000, "still waiting"); }),
  ]);
  clearTimeout(timer);
  rest.resolve();
  const pieces = [start.value];
  for (let next = await first.read(); !next.done; next = await first.read()) pieces.push(next.value);
  assert.deepEqual(second, sample);
  assert.deepEqual(await read(new Blob(pieces).stream()), sample);
});

test("reports corrupt input as an error", async () => {
  const corrupt = compressXz(sample);
  corrupt[corrupt.length >> 1] ^= 0xff;
  await assert.rejects(read(decodeXz(streamOf(corrupt))));
});

test("reports input that ends early as an error", async () => {
  const compressed = compressXz(sample);
  await assert.rejects(read(decodeXz(streamOf(compressed.subarray(0, compressed.length - 10)))));
});
