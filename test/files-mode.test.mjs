import { test } from "node:test";
import assert from "node:assert/strict";
import { filesMode, withoutParameters, withoutReset } from "../src/files-mode.mjs";

test("keeps files by default", () => {
  assert.deepEqual(filesMode(""), { reset: false, transient: false, import: undefined });
  assert.deepEqual(filesMode("?cold"), { reset: false, transient: false, import: undefined });
});

test("recognises ?reset and ?transient, alone or with other parameters", () => {
  assert.deepEqual(filesMode("?reset"), { reset: true, transient: false, import: undefined });
  assert.deepEqual(filesMode("?cold&transient"), { reset: false, transient: true, import: undefined });
  assert.deepEqual(filesMode("?reset&cold"), { reset: true, transient: false, import: undefined });
});

test("removes only reset from the address", () => {
  assert.equal(withoutReset("https://h.test/site/?reset"), "https://h.test/site/");
  assert.equal(withoutReset("https://h.test/site/?cold&reset#x"), "https://h.test/site/?cold#x");
  assert.equal(withoutReset("https://h.test/site/?cold"), "https://h.test/site/?cold");
});

test("reads the link to import from ?import=", () => {
  assert.equal(filesMode("?import=https%3A%2F%2Fh.test%2Fa.zip").import, "https://h.test/a.zip");
  assert.equal(filesMode("?transient&import=https://h.test/a.zip").import, "https://h.test/a.zip");
});

test("removes the given parameters from the address, keeping the others as written", () => {
  assert.equal(withoutParameters("https://h.test/site/?import=https%3A%2F%2Fx%2Fa.zip&cold&reset#y", ["import", "reset"]), "https://h.test/site/?cold#y");
  assert.equal(withoutParameters("https://h.test/site/?import=x", ["import"]), "https://h.test/site/");
});
