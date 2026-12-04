import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../src/sw-register.js", import.meta.url), "utf8");

// A tab's session storage, which lasts across its loads.
function sessionStorage() {
  const items = new Map();
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
  };
}

// Runs sw-register.js as one load of the page in a tab. A load under the service worker is
// isolated and controlled; a first visit and a hard reload are neither, with sw.js already active
// after a first visit.
async function load(storage, { isolated, controlled = isolated } = {}) {
  const reloads = [];
  const registered = [];
  const window = { isSecureContext: true, crossOriginIsolated: isolated, sessionStorage: storage };
  const navigator = {
    serviceWorker: {
      controller: controlled ? {} : null,
      async register(url) {
        registered.push(url);
        return { active: { state: "activated" } };
      },
      addEventListener() {},
    },
  };
  vm.runInNewContext(source, { window, navigator, location: { reload: () => reloads.push("reload") }, console });
  return { result: await window.rideDyalogIsolation, reloads, registered };
}

test("reloads a page that loads without isolation, once, under the service worker", async () => {
  const { result, reloads, registered } = await load(sessionStorage(), { isolated: false });
  assert.equal(result, "reloading");
  assert.deepEqual(reloads, ["reload"]);
  assert.deepEqual(registered, ["sw.js"]);
});

test("lets a page still without isolation after its reload report why", async () => {
  const storage = sessionStorage();
  await load(storage, { isolated: false });
  const { result, reloads } = await load(storage, { isolated: false });
  assert.equal(result, "proceed");
  assert.deepEqual(reloads, []);
});

test("proceeds on an isolated page and registers the service worker", async () => {
  const { result, reloads, registered } = await load(sessionStorage(), { isolated: true });
  assert.equal(result, "proceed");
  assert.deepEqual(reloads, []);
  assert.deepEqual(registered, ["sw.js"]);
});

test("reloads on every hard reload of a tab whose earlier reload isolated it", async () => {
  const storage = sessionStorage();
  assert.equal((await load(storage, { isolated: false })).result, "reloading");
  assert.equal((await load(storage, { isolated: true })).result, "proceed");
  for (let hard = 1; hard <= 2; hard++) {
    assert.equal((await load(storage, { isolated: false })).result, "reloading", `hard reload ${hard}`);
    assert.equal((await load(storage, { isolated: true })).result, "proceed", `the reload after hard reload ${hard}`);
  }
});
