import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNotices } from "../src/notices.mjs";

const EXAMPLE_HEADER = "@license Example 1.0.0 | MIT";
const DOMPURIFY_HEADER = "@license DOMPurify 3.4.15 | (c) Cure53 and other contributors | Released under the Apache license 2.0 and Mozilla Public License 2.0 | github.com/cure53/DOMPurify/blob/3.4.15/LICENSE";

// tauride's browser bundle as extracted, and an SDK package, with the licence files the site ships.
async function withTree(run) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-notices-"));
  const ride = join(root, "ride");
  const sdk = join(root, "sdk");
  const files = {
    [join(ride, "licence")]: "RIDE MIT licence text",
    [join(ride, "ThirdPartyNotices.txt")]: "jquery@3.7.0 (MIT)\n\njQuery licence text\n\nmonaco-editor@0.57.0 (MIT)\n\nMonaco licence text",
    // esbuild gathers the bundled files' licence comments at the end, each as "(*! ... *)".
    [join(ride, "_/monaco/monaco.js")]: `var a=1;/*! ${EXAMPLE_HEADER} */var b=2;\n/*! Bundled license information:\n\nmonaco-editor/esm/vs/base/browser/dompurify/dompurify.js:\n  (*! ${DOMPURIFY_HEADER} *)\n*/\n`,
    [join(ride, "_/monaco/editor.worker.js")]: "var worker=1;",
    [join(sdk, "LICENSE")]: "unkernel combined licence text",
    [join(root, "site/node_modules/fflate/package.json")]: JSON.stringify({ name: "fflate", version: "0.8.2", license: "MIT" }),
    [join(root, "site/node_modules/fflate/LICENSE")]: "fflate licence text",
    [join(root, "site/node_modules/brotli-dec-wasm/package.json")]: JSON.stringify({ name: "brotli-dec-wasm", version: "2.3.2", license: "MIT OR Apache-2.0" }),
    [join(root, "site/node_modules/brotli-dec-wasm/LICENSE-MIT.txt")]: "brotli-dec-wasm MIT text",
    [join(root, "site/node_modules/brotli-dec-wasm/LICENSE-Apache.txt")]: "brotli-dec-wasm Apache text",
    [join(root, "site/node_modules/unlicensed/package.json")]: JSON.stringify({ name: "unlicensed", version: "1.0.0", license: "MIT", homepage: "https://example.org/unlicensed" }),
    [join(sdk, "THIRD-PARTY.md")]: "unkernel third-party text",
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(path, ".."), { recursive: true });
    await writeFile(path, text);
  }
  try {
    await run({ ride, sdk, site: {
      root: join(root, "site"),
      names: ["fflate", "brotli-dec-wasm", "unlicensed"],
      contents: { "brotli-dec-wasm": "Its WebAssembly contains brotli-decompressor." },
    } });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("names tauride as the source of RIDE and includes its licence", () => withTree(async (sources) => {
  assert.match(await buildNotices(sources), /https:\/\/github\.com\/xpqz\/tauride[^\n]*\n=+\n\nRIDE MIT licence text/);
}));

test("includes the third-party notices of tauride's browser bundle as published", () => withTree(async (sources) => {
  assert.ok((await buildNotices(sources)).includes("jquery@3.7.0 (MIT)\n\njQuery licence text\n\nmonaco-editor@0.57.0 (MIT)\n\nMonaco licence text"));
}));

test("includes the licence headers of components compiled into the bundle's Monaco scripts", () => withTree(async (sources) => {
  const notices = await buildNotices(sources);
  const ride = notices.slice(0, notices.indexOf("fflate 0.8.2"));
  const lines = ride.split("\n");
  assert.ok(lines.includes(DOMPURIFY_HEADER) && lines.includes(EXAMPLE_HEADER), "each header on a line of its own, without comment marks");
}));

test("names a library that ships no licence file with its declared licence", () => withTree(async (sources) => {
  assert.match(await buildNotices(sources), /unlicensed 1\.0\.0[\s\S]*MIT[\s\S]*https:\/\/example\.org\/unlicensed/);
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
  const section = notices.slice(notices.indexOf("brotli-dec-wasm 2.3.2"), notices.indexOf("unlicensed 1.0.0"));
  assert.match(section, /Its WebAssembly contains brotli-decompressor\./);
}));
