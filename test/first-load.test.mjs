import { test } from "node:test";
import assert from "node:assert/strict";
import { firstLoad, recordStart } from "../src/first-load.mjs";

const storage = () => {
  const items = new Map();
  return { getItem: (key) => items.get(key) ?? null, setItem: (key, value) => items.set(key, String(value)) };
};

test("takes a load in a browser without a record of a start for a first load", () => {
  assert.equal(firstLoad(storage()), true);
});

test("takes a load after a recorded start for a later load", () => {
  const local = storage();
  recordStart(local);
  assert.equal(firstLoad(local), false);
});

test("does not call a load first without storage, or with storage that refuses reads", () => {
  assert.equal(firstLoad(undefined), false);
  assert.equal(firstLoad({ getItem() { throw new Error("denied"); } }), false);
});

test("records a start without failing where there is no storage or it refuses writes", () => {
  assert.doesNotThrow(() => recordStart(undefined));
  assert.doesNotThrow(() => recordStart({ setItem() { throw new Error("quota"); } }));
});
