import { test } from "node:test";
import assert from "node:assert/strict";
import { NET_OFF } from "../src/guest.mjs";
import { networkMode } from "../src/network-mode.mjs";

test("uses freewisp.org by default", () => {
  assert.deepEqual(networkMode(""), { servers: "wss://wisp.freewisp.org/", label: "Network via freewisp.org" });
  assert.deepEqual(networkMode("?cold"), networkMode(""));
});

test("uses the Wisp server given with ?wisp=", () => {
  assert.deepEqual(networkMode("?wisp=wss://wisp.example.org/proxy/"), { servers: "wss://wisp.example.org/proxy/", label: "Network via wisp.example.org" });
  assert.deepEqual(networkMode("?wisp=ws://127.0.0.1:8123/"), { servers: "ws://127.0.0.1:8123/", label: "Network via 127.0.0.1" });
});

test("turns networking off with ?wisp=off", () => {
  assert.deepEqual(networkMode("?wisp=off"), { servers: NET_OFF, label: "Network off" });
});

test("falls back to the default for anything that is not a WebSocket URL", () => {
  for (const value of ["https://example.org/", "nonsense", ""]) {
    assert.deepEqual(networkMode(`?wisp=${encodeURIComponent(value)}`), networkMode(""), value);
  }
});
