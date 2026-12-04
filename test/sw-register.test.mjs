import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const source = await readFile(new URL("../src/sw-register.js", import.meta.url), "utf8");

function storage(items = new Map()) {
  return {
    getItem: (key) => (items.has(key) ? items.get(key) : null),
    setItem: (key, value) => items.set(key, String(value)),
    removeItem: (key) => items.delete(key),
    copy: () => storage(new Map(items)),
  };
}

// A tab as Chrome keeps it across loads. Its history entry, with the entry's state, is the same for
// every load. Its session storage is not: the isolated page and the page without isolation each
// have a copy, the isolated one taken from the other when a load becomes isolated, so a change made
// under isolation is not seen by the next load without it.
function tab() {
  return { entry: { state: null }, plain: storage(), isolated: undefined, wasIsolated: false };
}

// Runs sw-register.js as one load of the page in `t`. A load under the service worker is isolated
// and controlled; a first visit and a hard reload are neither, with sw.js active after a first visit.
async function load(t, { isolated }) {
  if (isolated && !t.wasIsolated) t.isolated = t.plain.copy();
  t.wasIsolated = isolated;
  const reloads = [];
  const registered = [];
  const window = { isSecureContext: true, crossOriginIsolated: isolated, sessionStorage: isolated ? t.isolated : t.plain };
  const navigator = {
    serviceWorker: {
      controller: isolated ? {} : null,
      async register(url) {
        registered.push(url);
        return { active: { state: "activated" } };
      },
      addEventListener() {},
    },
  };
  const history = {
    get state() { return t.entry.state; },
    replaceState(state) { t.entry.state = structuredClone(state); },
  };
  const location = { reload: () => reloads.push("reload") };
  vm.runInNewContext(source, { window, navigator, history, location, console });
  return { result: await window.rideDyalogIsolation, reloads, registered };
}

test("reloads a page that loads without isolation, once, under the service worker", async () => {
  const { result, reloads, registered } = await load(tab(), { isolated: false });
  assert.equal(result, "reloading");
  assert.deepEqual(reloads, ["reload"]);
  assert.deepEqual(registered, ["sw.js"]);
});

test("lets a page still without isolation after its reload report why", async () => {
  const t = tab();
  await load(t, { isolated: false });
  const { result, reloads } = await load(t, { isolated: false });
  assert.equal(result, "proceed");
  assert.deepEqual(reloads, []);
});

test("reloads again on a load without isolation after one that reported why", async () => {
  const t = tab();
  await load(t, { isolated: false });
  await load(t, { isolated: false });
  assert.equal((await load(t, { isolated: false })).result, "reloading");
});

test("proceeds on an isolated page and registers the service worker", async () => {
  const { result, reloads, registered } = await load(tab(), { isolated: true });
  assert.equal(result, "proceed");
  assert.deepEqual(reloads, []);
  assert.deepEqual(registered, ["sw.js"]);
});

test("reloads on every hard reload of a tab whose earlier reload isolated it", async () => {
  const t = tab();
  assert.equal((await load(t, { isolated: false })).result, "reloading");
  assert.equal((await load(t, { isolated: true })).result, "proceed");
  for (let hard = 1; hard <= 3; hard++) {
    assert.equal((await load(t, { isolated: false })).result, "reloading", `hard reload ${hard}`);
    assert.equal((await load(t, { isolated: true })).result, "proceed", `the reload after hard reload ${hard}`);
  }
});
