import { test } from "node:test";
import assert from "node:assert/strict";
import { serveRelay } from "../src/relay.mjs";

// The page's service-worker container, as far as the relay uses it.
function container() {
  const target = new EventTarget();
  target.started = false;
  target.startMessages = () => { target.started = true; };
  return target;
}

// Sends `data` to the relay as the service worker does and collects what it posts back, until a
// message other than the acceptance arrives.
async function relayed(target, data) {
  const channel = new MessageChannel();
  const replies = [];
  const done = new Promise((resolve) => {
    channel.port1.onmessage = (event) => {
      replies.push(event.data);
      if (!event.data.accepted) resolve();
    };
  });
  target.dispatchEvent(new MessageEvent("message", { data, ports: [channel.port2] }));
  await done;
  channel.port1.close();
  return replies;
}

const request = { type: "rd-relay", port: 8080, path: "/Exec?x=1", method: "POST", headers: [["content-type", "application/json"]], body: new TextEncoder().encode("[1]").buffer };

test("starts taking the service worker's messages", () => {
  const target = container();
  serveRelay(target, async () => new Response(""));
  assert.equal(target.started, true);
});

test("accepts a relayed request, then answers with the guest server's status, headers and body", async () => {
  const target = container();
  serveRelay(target, async () => new Response("made", { status: 201, statusText: "Created", headers: { "x-server": "jarvis" } }));
  const [accepted, answer] = await relayed(target, request);
  assert.deepEqual(accepted, { accepted: true });
  assert.equal(answer.status, 201);
  assert.equal(answer.statusText, "Created");
  assert.ok(answer.headers.some(([name, value]) => name === "x-server" && value === "jarvis"));
  assert.equal(new TextDecoder().decode(answer.body), "made");
});

test("asks the guest server on the requested port, with the method, path, headers and body", async () => {
  const target = container();
  let asked;
  serveRelay(target, async (port, path, init) => {
    asked = { port, path, method: init.method, type: new Headers(init.headers).get("content-type"), body: new TextDecoder().decode(init.body) };
    return new Response("");
  });
  await relayed(target, request);
  assert.deepEqual(asked, { port: 8080, path: "/Exec?x=1", method: "POST", type: "application/json", body: "[1]" });
});

test("says when nothing in the guest listens on the port", async () => {
  const target = container();
  serveRelay(target, async () => { throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" }); });
  const [, answer] = await relayed(target, request);
  assert.deepEqual(answer, { refused: true });
});

test("reports other failures with their message", async () => {
  const target = container();
  serveRelay(target, async () => { throw new TypeError("fetchOver: the connection closed before the end of the response body"); });
  const [, answer] = await relayed(target, request);
  assert.match(answer.error, /connection closed/);
});

test("ignores the service worker's other messages", async () => {
  const target = container();
  let asked = false;
  serveRelay(target, async () => { asked = true; return new Response(""); });
  const channel = new MessageChannel();
  let replied = false;
  channel.port1.onmessage = () => { replied = true; };
  target.dispatchEvent(new MessageEvent("message", { data: { type: "other" }, ports: [channel.port2] }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  channel.port1.close();
  assert.equal(asked, false);
  assert.equal(replied, false);
});

// Counts the relay's nudges of the interpreter.
function nudges() {
  const counter = { count: 0, nudge: () => { counter.count += 1; } };
  return counter;
}
const later = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));

test("nudges the interpreter while a relayed request is pending, and stops once it is answered", async () => {
  const target = container();
  const counter = nudges();
  serveRelay(target, () => later(60, new Response("slow")), { nudge: counter.nudge, nudgeMs: 5 });
  await relayed(target, request);
  const during = counter.count;
  await later(40);
  assert.ok(during >= 3, `${during} nudges`);
  assert.equal(counter.count, during);
});

test("does not nudge the interpreter while no relayed request is pending", async () => {
  const counter = nudges();
  serveRelay(container(), async () => new Response(""), { nudge: counter.nudge, nudgeMs: 5 });
  await later(40);
  assert.equal(counter.count, 0);
});

test("keeps nudging until the last of several pending requests is answered", async () => {
  const target = container();
  const counter = nudges();
  let calls = 0;
  serveRelay(target, () => later(++calls === 1 ? 20 : 100, new Response("")), { nudge: counter.nudge, nudgeMs: 5 });
  const first = relayed(target, request);
  const second = relayed(target, request);
  await first;
  const afterFirst = counter.count;
  await later(40);
  assert.ok(counter.count > afterFirst, `${afterFirst} then ${counter.count} nudges`);
  await second;
  const afterLast = counter.count;
  await later(30);
  assert.equal(counter.count, afterLast);
});
