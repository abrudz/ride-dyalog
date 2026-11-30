import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFrame, FrameDecoder, MAX_FRAME } from "../src/ride-frame.mjs";

const bytes = (...parts) => {
  const chunks = parts.map((p) => (typeof p === "string" ? new TextEncoder().encode(p) : Uint8Array.from(p)));
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.length; }
  return out;
};
const header = (size) => [size >>> 24, (size >>> 16) & 255, (size >>> 8) & 255, size & 255];

test("encodes a payload as total length, RIDE magic and UTF-8 bytes", () => {
  assert.deepEqual(encodeFrame("[\"x\",{}]"), bytes(header(16), "RIDE", "[\"x\",{}]"));
  assert.deepEqual(encodeFrame("⍳"), bytes(header(11), "RIDE", "⍳"));
});

test("decodes a frame delivered in one chunk", () => {
  const decoder = new FrameDecoder();
  assert.deepEqual(decoder.push(encodeFrame("UsingProtocol=2")), ["UsingProtocol=2"]);
  assert.equal(decoder.pending, false);
});

test("decodes a frame split across chunks at every byte boundary", () => {
  const frame = encodeFrame("[\"AppendSessionOutput\",{\"result\":\"2\"}]");
  for (let cut = 1; cut < frame.length; cut++) {
    const decoder = new FrameDecoder();
    assert.deepEqual(decoder.push(frame.subarray(0, cut)), []);
    assert.equal(decoder.pending, true);
    assert.deepEqual(decoder.push(frame.subarray(cut)), ["[\"AppendSessionOutput\",{\"result\":\"2\"}]"]);
  }
});

test("decodes several frames coalesced in one chunk", () => {
  const decoder = new FrameDecoder();
  const chunk = bytes(encodeFrame("a"), encodeFrame("bc"), encodeFrame("def"));
  assert.deepEqual(decoder.push(chunk), ["a", "bc", "def"]);
});

test("decodes a multibyte character split across chunks", () => {
  const decoder = new FrameDecoder();
  const frame = encodeFrame("⍝⍵");
  const middle = 8 + 1;
  assert.deepEqual([...decoder.push(frame.subarray(0, middle)), ...decoder.push(frame.subarray(middle))], ["⍝⍵"]);
});

test("decodes an empty payload", () => {
  assert.deepEqual(new FrameDecoder().push(encodeFrame("")), [""]);
});

test("rejects a frame header without the RIDE magic", () => {
  assert.throws(() => new FrameDecoder().push(bytes(header(9), "RODE", "x")), /RIDE frame/);
});

test("rejects a frame longer than 16 MiB", () => {
  assert.throws(() => new FrameDecoder().push(bytes(header(MAX_FRAME + 1), "RIDE")), /RIDE frame/);
});

test("rejects a frame shorter than its header", () => {
  assert.throws(() => new FrameDecoder().push(bytes(header(7), "RIDE")), /RIDE frame/);
});

test("refuses to encode a payload that exceeds the frame limit", () => {
  assert.throws(() => encodeFrame("x".repeat(MAX_FRAME)), /RIDE frame/);
});
