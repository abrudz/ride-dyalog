import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import * as brotli from "brotli-dec-wasm/web";
import { compressBrotli } from "../src/brotli-compress.mjs";
import { brotliDecoder } from "../src/brotli.mjs";

// brotli-dec-wasm as the page has it, its WebAssembly loaded.
brotli.initSync({ module: await readFile(new URL(import.meta.resolve("brotli-dec-wasm/web/bg.wasm"))) });
const decompress = brotliDecoder(Promise.resolve(brotli));

// About 600 kB that the decoder gives back in several pieces.
const sample = new TextEncoder().encode(Array.from({ length: 40_000 }, (_, i) => `line ${i} ${(i * 7919) % 1000}\n`).join(""));
const compressed = await compressBrotli(sample);
const streamOf = (...pieces) => new Blob(pieces).stream();
const read = async (stream) => new Uint8Array(await new Response(stream).arrayBuffer());

test("decodes what the build compresses", async () => {
  assert.deepEqual(await read(decompress(streamOf(compressed))), sample);
});

test("decodes input that arrives in small pieces", async () => {
  const pieces = [];
  for (let at = 0; at < compressed.length; at += 1000) pieces.push(compressed.slice(at, at + 1000));
  const stream = new ReadableStream({ pull: (controller) => (pieces.length ? controller.enqueue(pieces.shift()) : controller.close()) });
  assert.deepEqual(await read(decompress(stream)), sample);
});

test("decodes once the decoder has loaded", async () => {
  const later = brotliDecoder(new Promise((resolve) => { setTimeout(resolve, 20, brotli); }));
  assert.deepEqual(await read(later(streamOf(compressed))), sample);
});

test("decodes two streams at the same time", async () => {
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
  const first = decompress(held).getReader();
  const start = await first.read();
  let timer;
  const second = await Promise.race([
    read(decompress(streamOf(compressed))),
    new Promise((resolve) => { timer = setTimeout(resolve, 2000, "still waiting"); }),
  ]);
  clearTimeout(timer);
  rest.resolve();
  const pieces = [start.value];
  for (let next = await first.read(); !next.done; next = await first.read()) pieces.push(next.value);
  assert.deepEqual(second, sample);
  assert.deepEqual(await read(streamOf(...pieces)), sample);
});

test("reports input that is not brotli as an error", async () => {
  await assert.rejects(read(decompress(streamOf("this is plain text, not brotli"))));
});

test("reports input that ends early as an error", async () => {
  await assert.rejects(read(decompress(streamOf(compressed.subarray(0, compressed.length - 10)))), /ends early/);
});
