import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNotices } from "../src/notices.mjs";

// A RIDE checkout and an SDK package with the licence files the site ships.
async function withTree(run) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-notices-"));
  const ride = join(root, "ride");
  const sdk = join(root, "sdk");
  const files = {
    [join(ride, "licence")]: "RIDE MIT licence text",
    [join(ride, "node_modules/jquery/package.json")]: JSON.stringify({ name: "jquery", version: "3.7.1", license: "MIT" }),
    [join(ride, "node_modules/jquery/LICENSE.txt")]: "jQuery licence text",
    [join(ride, "node_modules/toastr/package.json")]: JSON.stringify({ name: "toastr", version: "2.1.4", license: "MIT", homepage: "https://github.com/CodeSeven/toastr" }),
    [join(ride, "node_modules/monaco-editor/package.json")]: JSON.stringify({ name: "monaco-editor", version: "0.31.1", license: "MIT" }),
    [join(ride, "node_modules/monaco-editor/LICENSE")]: "Monaco licence text",
    [join(ride, "node_modules/monaco-editor/ThirdPartyNotices.txt")]: "Monaco third-party notices",
    [join(sdk, "LICENSE")]: "unkernel combined licence text",
    [join(root, "site/node_modules/fflate/package.json")]: JSON.stringify({ name: "fflate", version: "0.8.2", license: "MIT" }),
    [join(root, "site/node_modules/fflate/LICENSE")]: "fflate licence text",
    [join(root, "site/node_modules/brotli-dec-wasm/package.json")]: JSON.stringify({ name: "brotli-dec-wasm", version: "2.3.2", license: "MIT OR Apache-2.0" }),
    [join(root, "site/node_modules/brotli-dec-wasm/LICENSE-MIT.txt")]: "brotli-dec-wasm MIT text",
    [join(root, "site/node_modules/brotli-dec-wasm/LICENSE-Apache.txt")]: "brotli-dec-wasm Apache text",
    [join(sdk, "THIRD-PARTY.md")]: "unkernel third-party text",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
  try {
    await run({ ride, sdk, libraries: ["jquery", "toastr", "monaco-editor"], site: {
      root: join(root, "site"),
      names: ["fflate", "brotli-dec-wasm"],
      contents: { "brotli-dec-wasm": "Its WebAssembly contains brotli-decompressor." },
    } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("includes RIDE's licence", () => withTree(async (sources) => {
  assert.match(await buildNotices(sources), /RIDE MIT licence text/);
}));

test("includes each bundled library's licence and notice files under its name and version", () => withTree(async (sources) => {
  const notices = await buildNotices(sources);
  assert.match(notices, /jquery 3\.7\.1[\s\S]*jQuery licence text/);
  assert.match(notices, /monaco-editor 0\.31\.1[\s\S]*Monaco licence text[\s\S]*Monaco third-party notices/);
}));

test("names a library that ships no licence file with its declared licence", () => withTree(async (sources) => {
  assert.match(await buildNotices(sources), /toastr 2\.1\.4[\s\S]*MIT[\s\S]*https:\/\/github\.com\/CodeSeven\/toastr/);
}));

test("includes the unkernel SDK's licence and third-party notices", () => withTree(async (sources) => {
  const notices = await buildNotices(sources);
  assert.match(notices, /unkernel combined licence text/);
  assert.match(notices, /unkernel third-party text/);
}));

test("includes the site's own bundled libraries", () => withTree(async (sources) => {
  assert.match(await buildNotices(sources), /fflate 0\.8\.2[\s\S]*fflate licence text/);
}));

test("includes each licence file of a library offered under a choice of licences", () => withTree(async (sources) => {
  assert.match(await buildNotices(sources), /brotli-dec-wasm 2\.3\.2[\s\S]*brotli-dec-wasm MIT text[\s\S]*brotli-dec-wasm Apache text/);
}));

test("says what a site library contains in its section", () => withTree(async (sources) => {
  const notices = await buildNotices(sources);
  const section = notices.slice(notices.indexOf("brotli-dec-wasm 2.3.2"), notices.indexOf("unkernel ("));
  assert.match(section, /Its WebAssembly contains brotli-decompressor\./);
}));
