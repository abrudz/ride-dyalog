import { test } from "node:test";
import assert from "node:assert/strict";
import { filesMode, importsAtStart, withoutParameters, withoutReset } from "../src/files-mode.mjs";

test("keeps files by default", () => {
  assert.deepEqual(filesMode(""), { reset: false, transient: false, imports: [] });
  assert.deepEqual(filesMode("?cold"), { reset: false, transient: false, imports: [] });
});

test("recognises ?reset and ?transient, alone or with other parameters", () => {
  assert.deepEqual(filesMode("?reset"), { reset: true, transient: false, imports: [] });
  assert.deepEqual(filesMode("?cold&transient"), { reset: false, transient: true, imports: [] });
  assert.deepEqual(filesMode("?reset&cold"), { reset: true, transient: false, imports: [] });
});

test("removes only reset from the address", () => {
  assert.equal(withoutReset("https://h.test/site/?reset"), "https://h.test/site/");
  assert.equal(withoutReset("https://h.test/site/?cold&reset#x"), "https://h.test/site/?cold#x");
  assert.equal(withoutReset("https://h.test/site/?cold"), "https://h.test/site/?cold");
});

test("reads the link to import from ?import=", () => {
  assert.deepEqual(filesMode("?import=https%3A%2F%2Fh.test%2Fa.zip").imports, ["https://h.test/a.zip"]);
  assert.deepEqual(filesMode("?transient&import=https://h.test/a.zip").imports, ["https://h.test/a.zip"]);
});

test("reads every ?import= link, in the address's order, among other parameters", () => {
  assert.deepEqual(filesMode("?import=https://h.test/b.aplf&cold&import=https%3A%2F%2Fh.test%2Fa.zip&q=1").imports,
    ["https://h.test/b.aplf", "https://h.test/a.zip"]);
});

test("skips empty ?import= values", () => {
  assert.deepEqual(filesMode("?import=&import=https://h.test/a.zip&import=%20").imports, ["https://h.test/a.zip"]);
});

test("removes the given parameters from the address, keeping the others as written", () => {
  assert.equal(withoutParameters("https://h.test/site/?import=https%3A%2F%2Fx%2Fa.zip&cold&reset#y", ["import", "reset"]), "https://h.test/site/?cold#y");
  assert.equal(withoutParameters("https://h.test/site/?import=x", ["import"]), "https://h.test/site/");
});

const LINKS = ["https://example.org/a.zip", "https://example.org/f.aplf"];
const linked = (extra = "") => filesMode(`?${LINKS.map((link) => `import=${encodeURIComponent(link)}`).join("&")}${extra}`);
const imported = { keeping: true, reloaded: true, imported: LINKS };

test("imports the links when the page is opened, even in a tab that imported them before", () => {
  assert.equal(importsAtStart(linked(), { ...imported, reloaded: false }), true);
});

test("does not import again on a reload of a tab that keeps the files and imported the same links", () => {
  assert.equal(importsAtStart(linked(), imported), false);
});

test("imports on a reload when the tab imported other links, the same links in another order, or none", () => {
  assert.equal(importsAtStart(linked(), { ...imported, imported: ["https://example.org/b.zip"] }), true);
  assert.equal(importsAtStart(linked(), { ...imported, imported: LINKS.slice(0, 1) }), true);
  assert.equal(importsAtStart(linked(), { ...imported, imported: [...LINKS].reverse() }), true);
  assert.equal(importsAtStart(linked(), { ...imported, imported: null }), true);
});

test("imports on a reload when the tab does not keep the files or they were reset", () => {
  assert.equal(importsAtStart(linked(), { ...imported, keeping: false }), true);
  assert.equal(importsAtStart(linked("&reset"), imported), true);
});

test("imports nothing without ?import=", () => {
  assert.equal(importsAtStart(filesMode(""), { ...imported, reloaded: false }), false);
});
