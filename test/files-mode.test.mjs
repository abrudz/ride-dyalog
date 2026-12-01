import { test } from "node:test";
import assert from "node:assert/strict";
import { filesMode, withoutReset } from "../src/files-mode.mjs";

test("keeps files by default", () => {
  assert.deepEqual(filesMode(""), { reset: false, transient: false });
  assert.deepEqual(filesMode("?cold"), { reset: false, transient: false });
});

test("recognises ?reset and ?transient, alone or with other parameters", () => {
  assert.deepEqual(filesMode("?reset"), { reset: true, transient: false });
  assert.deepEqual(filesMode("?cold&transient"), { reset: false, transient: true });
  assert.deepEqual(filesMode("?reset&cold"), { reset: true, transient: false });
});

test("removes only reset from the address", () => {
  assert.equal(withoutReset("https://h.test/site/?reset"), "https://h.test/site/");
  assert.equal(withoutReset("https://h.test/site/?cold&reset#x"), "https://h.test/site/?cold#x");
  assert.equal(withoutReset("https://h.test/site/?cold"), "https://h.test/site/?cold");
});
