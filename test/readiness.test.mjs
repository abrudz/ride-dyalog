import { test } from "node:test";
import assert from "node:assert/strict";
import { readinessTracker } from "../src/readiness.mjs";

const prompt = (type) => JSON.stringify(["SetPromptType", { type }]);
const log = JSON.stringify(["ReplyGetLog", { result: [{ type: 3, group: 0, text: "Dyalog APL" }] }]);

function track() {
  let ready = 0;
  const observe = readinessTracker(() => { ready++; });
  return { observe, ready: () => ready };
}

test("is not ready at the first idle prompt until RIDE has the session log", () => {
  const t = track();
  t.observe("UsingProtocol=2");
  t.observe(prompt(1));
  assert.equal(t.ready(), 0);
  t.observe(log);
  assert.equal(t.ready(), 1);
});

test("is ready when the session log arrives before the idle prompt", () => {
  const t = track();
  t.observe(log);
  assert.equal(t.ready(), 0);
  t.observe(prompt(1));
  assert.equal(t.ready(), 1);
});

test("does not treat a busy prompt as idle", () => {
  const t = track();
  t.observe(log);
  t.observe(prompt(0));
  assert.equal(t.ready(), 0);
});

test("reports readiness once", () => {
  const t = track();
  for (const message of [log, prompt(1), prompt(0), prompt(1), log]) t.observe(message);
  assert.equal(t.ready(), 1);
});
