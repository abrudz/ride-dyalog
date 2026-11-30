import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFrame, FrameDecoder } from "../src/ride-frame.mjs";
import { rideSocketClass } from "../src/ws-shim.mjs";

// An in-memory guest connection: the test plays the interpreter's RIDE server.
function guestConnection() {
  const toPage = new TransformStream();
  const toGuest = new TransformStream();
  const writer = toPage.writable.getWriter();
  const reader = toGuest.readable.getReader();
  const decoder = new FrameDecoder();
  const socket = {
    readable: toPage.readable,
    writable: toGuest.writable,
    closeCount: 0,
    async close() { this.closeCount++; },
  };
  return {
    socket,
    write: (bytes) => writer.write(bytes),
    end: () => writer.close(),
    async frames() {
      const { value } = await reader.read();
      return decoder.push(value);
    },
  };
}

// A connector that resolves only when the test says so.
function deferredConnector() {
  const pending = Promise.withResolvers();
  let calls = 0;
  return {
    connect: () => { calls++; return pending.promise; },
    resolve: pending.resolve,
    reject: pending.reject,
    get calls() { return calls; },
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function recorder(ws) {
  const events = [];
  ws.onopen = () => events.push("open");
  ws.onmessage = (e) => events.push(`message:${e.data}`);
  ws.onerror = () => events.push("error");
  ws.onclose = (e) => events.push(`close:${e.code}`);
  return events;
}

async function openSocket() {
  const guest = guestConnection();
  const RideSocket = rideSocketClass(async () => guest.socket);
  const ws = new RideSocket("ws://localhost");
  const events = recorder(ws);
  await tick();
  return { guest, ws, events };
}

test("exposes the WebSocket ready-state constants", () => {
  const RideSocket = rideSocketClass(deferredConnector().connect);
  assert.deepEqual([RideSocket.CONNECTING, RideSocket.OPEN, RideSocket.CLOSING, RideSocket.CLOSED], [0, 1, 2, 3]);
});

test("is CONNECTING until the interpreter connection is established", async () => {
  const connector = deferredConnector();
  const RideSocket = rideSocketClass(connector.connect);
  const ws = new RideSocket("ws://localhost");
  const events = recorder(ws);
  await tick();
  assert.equal(ws.readyState, RideSocket.CONNECTING);
  assert.deepEqual(events, []);
  assert.equal(connector.calls, 1);
});

test("opens once the connection is established and fires onopen once", async () => {
  const { ws, events } = await openSocket();
  assert.equal(ws.readyState, 1);
  assert.deepEqual(events, ["open"]);
});

test("delivers each inbound frame as one message carrying the payload string", async () => {
  const { guest, events } = await openSocket();
  const two = encodeFrame("[\"B\",{}]");
  const both = new Uint8Array([...encodeFrame("UsingProtocol=2"), ...encodeFrame("[\"A\",{\"x\":\"⍳\"}]"), ...two.subarray(0, 5)]);
  await guest.write(both);
  await guest.write(two.subarray(5));
  await tick();
  assert.deepEqual(events, ["open", "message:UsingProtocol=2", "message:[\"A\",{\"x\":\"⍳\"}]", "message:[\"B\",{}]"]);
});

test("writes one RIDE frame per send, in order", async () => {
  const { guest, ws } = await openSocket();
  ws.send("SupportedProtocols=2");
  ws.send("[\"Execute\",{\"text\":\"⍳3\\n\",\"trace\":0}]");
  const frames = [];
  while (frames.length < 2) frames.push(...await guest.frames());
  assert.deepEqual(frames, ["SupportedProtocols=2", "[\"Execute\",{\"text\":\"⍳3\\n\",\"trace\":0}]"]);
});

test("throws InvalidStateError on send before it is open", () => {
  const RideSocket = rideSocketClass(deferredConnector().connect);
  const ws = new RideSocket("ws://localhost");
  assert.throws(() => ws.send("x"), { name: "InvalidStateError" });
});

test("closes and fires onclose once when the interpreter ends the stream", async () => {
  const { guest, ws, events } = await openSocket();
  await guest.end();
  await tick();
  assert.equal(ws.readyState, 3);
  assert.deepEqual(events, ["open", "close:1000"]);
});

test("close() closes the guest connection and fires onclose once", async () => {
  const { guest, ws, events } = await openSocket();
  ws.close();
  ws.close();
  await tick();
  assert.equal(ws.readyState, 3);
  assert.equal(guest.socket.closeCount, 1);
  assert.deepEqual(events, ["open", "close:1000"]);
});

test("discards sends after it has closed", async () => {
  const { ws } = await openSocket();
  ws.close();
  assert.doesNotThrow(() => ws.send("x"));
});

test("close() while connecting closes the connection when it arrives and never opens", async () => {
  const connector = deferredConnector();
  const RideSocket = rideSocketClass(connector.connect);
  const ws = new RideSocket("ws://localhost");
  const events = recorder(ws);
  ws.close();
  const guest = guestConnection();
  connector.resolve(guest.socket);
  await tick();
  assert.equal(ws.readyState, 3);
  assert.equal(guest.socket.closeCount, 1);
  assert.deepEqual(events, ["close:1000"]);
});

test("fires onerror then onclose when the connection cannot be established", async () => {
  const connector = deferredConnector();
  const RideSocket = rideSocketClass(connector.connect);
  const ws = new RideSocket("ws://localhost");
  const events = recorder(ws);
  connector.reject(new Error("Dyalog ended"));
  await tick();
  assert.equal(ws.readyState, 3);
  assert.deepEqual(events, ["error", "close:1006"]);
});

test("fires onerror then onclose when the interpreter sends an invalid frame", async () => {
  const { guest, ws, events } = await openSocket();
  guest.write(new Uint8Array([0, 0, 0, 9, 0x58, 0x58, 0x58, 0x58, 0x21])).catch(() => {});
  await tick();
  assert.equal(ws.readyState, 3);
  assert.equal(guest.socket.closeCount, 1);
  assert.deepEqual(events, ["open", "error", "close:1006"]);
});

test("delivers events to addEventListener listeners as well as handler properties", async () => {
  const guest = guestConnection();
  const RideSocket = rideSocketClass(async () => guest.socket);
  const ws = new RideSocket("ws://localhost");
  const seen = [];
  ws.addEventListener("open", () => seen.push("open"));
  ws.addEventListener("message", (e) => seen.push(e.data));
  await tick();
  await guest.write(encodeFrame("hello"));
  await tick();
  assert.deepEqual(seen, ["open", "hello"]);
});

test("keeps delivering messages after a handler throws", async () => {
  const { guest, ws } = await openSocket();
  const seen = [];
  const reported = [];
  const report = globalThis.reportError;
  globalThis.reportError = (e) => reported.push(e.message);
  try {
    ws.onmessage = (e) => { seen.push(e.data); if (e.data === "a") throw new Error("handler failed"); };
    await guest.write(new Uint8Array([...encodeFrame("a"), ...encodeFrame("b")]));
    await tick();
  } finally {
    globalThis.reportError = report;
  }
  assert.deepEqual(seen, ["a", "b"]);
  assert.deepEqual(reported, ["handler failed"]);
  assert.equal(ws.readyState, 1);
});
