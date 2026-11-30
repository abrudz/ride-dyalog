import { test } from "node:test";
import assert from "node:assert/strict";
import { encodeFrame, FrameDecoder } from "../src/ride-frame.mjs";
import { RideSession } from "../src/ride-session.mjs";

// An in-memory interpreter end: frames the test sends, and decodes what the session writes.
function connection() {
  const toSession = new TransformStream();
  const toServer = new TransformStream();
  const writer = toSession.writable.getWriter();
  const reader = toServer.readable.getReader();
  const decoder = new FrameDecoder();
  const received = [];
  const socket = {
    readable: toSession.readable,
    writable: toServer.writable,
    closed: false,
    async close() { this.closed = true; },
  };
  return {
    socket,
    send: (...payloads) => Promise.all(payloads.map((p) => writer.write(encodeFrame(typeof p === "string" ? p : JSON.stringify(p))))),
    end: () => writer.close(),
    async next() {
      while (!received.length) {
        const { value, done } = await reader.read();
        if (done) return undefined;
        received.push(...decoder.push(value));
      }
      return received.shift();
    },
  };
}

const identify = ["ReplyIdentify", { Vendor: "Dyalog Limited", Language: "APL", version: "21.0.55109" }];
const prompt = (type) => ["SetPromptType", { type }];

async function readySession() {
  const c = connection();
  const session = new RideSession(c.socket);
  for (let i = 0; i < 4; i++) await c.next();
  await c.send("SupportedProtocols=2", "UsingProtocol=2", identify, prompt(1));
  await session.ready;
  return { c, session };
}

test("opens with the protocol handshake, Identify and Connect", async () => {
  const c = connection();
  new RideSession(c.socket);
  assert.equal(await c.next(), "SupportedProtocols=2");
  assert.equal(await c.next(), "UsingProtocol=2");
  assert.deepEqual(JSON.parse(await c.next()), ["Identify", { apiVersion: 1, identity: 1 }]);
  assert.deepEqual(JSON.parse(await c.next()), ["Connect", { remoteId: 2 }]);
});

test("is ready with the interpreter version once Dyalog identifies itself and prompts", async () => {
  const c = connection();
  const session = new RideSession(c.socket);
  let ready = false;
  session.ready.then(() => { ready = true; });
  await c.send("SupportedProtocols=2", "UsingProtocol=2", identify);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(ready, false);
  await c.send(prompt(1));
  assert.equal(await session.ready, "21.0.55109");
});

test("rejects a peer that is not a Dyalog APL interpreter", async () => {
  const c = connection();
  const session = new RideSession(c.socket);
  // Not awaited: the session stops reading once it rejects the peer, so later writes fail.
  c.send("SupportedProtocols=2", "UsingProtocol=2", ["ReplyIdentify", { Vendor: "Other", Language: "APL", version: "1" }], prompt(1))
    .catch(() => {});
  await assert.rejects(session.ready, /not a Dyalog APL interpreter/);
  assert.equal(c.socket.closed, true);
});

test("executes a line and returns its output without the input echo", async () => {
  const { c, session } = await readySession();
  const result = session.execute("1+1");
  assert.deepEqual(JSON.parse(await c.next()), ["Execute", { text: "1+1\n", trace: 0 }]);
  await c.send(
    ["AppendSessionOutput", { result: "      1+1\n", type: 14 }],
    prompt(0),
    ["AppendSessionOutput", { result: "2\n", type: 2 }],
    prompt(1),
  );
  assert.equal(await result, "2\n");
});

test("fails pending work when the connection ends", async () => {
  const { c, session } = await readySession();
  const result = session.execute("⎕DL 9");
  await c.next();
  await c.end();
  await assert.rejects(result, /closed/);
});

test("closes its connection", async () => {
  const { c, session } = await readySession();
  await session.close();
  assert.equal(c.socket.closed, true);
});
