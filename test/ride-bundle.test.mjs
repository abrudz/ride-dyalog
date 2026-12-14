import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { strToU8, strFromU8, zipSync } from "fflate";
import { extractBundle, parseRideRef } from "../src/ride-bundle.mjs";

const SHA = "492dbbbd5e8c9b41bb9bf0cc5456f9cf90285b7a8a7915fc48a575fac7f0323e";
const REF = `xpqz/tauride v4.8.5 tauride-zf-4.8.5.5204.zip ${SHA}\n`;

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const zip = (files) => zipSync(Object.fromEntries(Object.entries(files).map(([path, text]) => [path, strToU8(text)])));

test("reads the repository, tag, asset and SHA-256 from ride.ref and gives the asset's download URL", () => {
  const ref = parseRideRef(REF);
  assert.equal(ref.repository, "xpqz/tauride");
  assert.equal(ref.tag, "v4.8.5");
  assert.equal(ref.asset, "tauride-zf-4.8.5.5204.zip");
  assert.equal(ref.sha256, SHA);
  assert.equal(ref.url, "https://github.com/xpqz/tauride/releases/download/v4.8.5/tauride-zf-4.8.5.5204.zip");
});

test("gives the bundle's version from the asset name", () => {
  assert.equal(parseRideRef(REF).version, "4.8.5.5204");
});

test("refuses a ride.ref that does not name a repository, tag, zip asset and SHA-256", () => {
  for (const text of ["v4.7.4291\n", `xpqz/tauride v4.8.5 tauride-zf-4.8.5.5204.zip\n`, `xpqz/tauride v4.8.5 tauride-zf-4.8.5.5204.tar ${SHA}\n`,
    `xpqz/tauride v4.8.5 tauride-zf-4.8.5.5204.zip ${SHA.slice(1)}\n`]) {
    assert.throws(() => parseRideRef(text), /ride\.ref/, text);
  }
});

test("extracts the files under the bundle's top folder, without that folder", () => {
  const bytes = zip({ "RIDEapp/index.html": "<!doctype html>", "RIDEapp/src/init.js": "init", "RIDEapp/_/version.js": "D={}" });
  const files = extractBundle(bytes, sha256(bytes));
  assert.deepEqual([...files.keys()].sort(), ["_/version.js", "index.html", "src/init.js"]);
  assert.equal(strFromU8(files.get("src/init.js")), "init");
});

test("refuses a bundle whose SHA-256 differs from the pin", () => {
  const bytes = zip({ "RIDEapp/index.html": "<!doctype html>" });
  assert.throws(() => extractBundle(bytes, SHA), /SHA-256/);
});

test("refuses a bundle with files outside its top folder", () => {
  const bytes = zip({ "RIDEapp/index.html": "<!doctype html>", "other/index.html": "<!doctype html>" });
  assert.throws(() => extractBundle(bytes, sha256(bytes)), /top folder/);
});

test("refuses a bundle entry that leaves the folder it is extracted into", () => {
  for (const path of ["RIDEapp/../index.html", "RIDEapp/src/../../x.js", "/RIDEapp/index.html"]) {
    const bytes = zip({ "RIDEapp/index.html": "<!doctype html>", [path]: "x" });
    assert.throws(() => extractBundle(bytes, sha256(bytes)), Error, path);
  }
});
