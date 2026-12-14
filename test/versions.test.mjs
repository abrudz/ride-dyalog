import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const root = new URL("../", import.meta.url);

// The kernel in the SDK and the Debian image come from the same unkernel release; a snapshot and
// the guest's kernel modules depend on the pair matching.
test("downloads the Debian image from the unkernel release that matches the SDK version", async () => {
  const pkg = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
  const lock = JSON.parse(await readFile(new URL("package-lock.json", root), "utf8"));
  const script = await readFile(new URL("prepare-guest.sh", root), "utf8");
  const release = /^unkernel=(\S+)$/m.exec(script)?.[1];
  assert.equal(pkg.dependencies.unkernel, release);
  assert.equal(lock.packages["node_modules/unkernel"].version, release);
});

// The site serves tauride's browser bundle as a release publishes it, pinned by its digest.
test("pins a browser bundle published with an xpqz/tauride release, with its SHA-256", async () => {
  const { parseRideRef } = await import("../src/ride-bundle.mjs");
  const ref = parseRideRef(await readFile(new URL("ride.ref", root), "utf8"));
  assert.equal(ref.repository, "xpqz/tauride");
  assert.match(ref.sha256, /^[0-9a-f]{64}$/);
});
