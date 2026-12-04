import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSite } from "../src/site-check.mjs";

const IMAGES = {
  distro: "disk/aaaa/debian.erofs", disk: "disk/bbbb/dyalog.ext4", dotnet: "disk/cccc/dotnet.erofs", snapshot: "disk/dyalog.snapshot.br",
};
const FILES = [
  "index.html", ".nojekyll", "sw.js", "sw-register.js", "THIRD-PARTY-NOTICES.txt", "licences/dyalog.txt",
  "licences/dotnet.txt", "licences/dotnet-third-party-notices.txt", "rd/page.mjs", "rd/sdk/web.mjs", "rd/sdk/unkernel.wasm",
  "rd/sdk/unkernel.wasm.br", "rd/vendor/brotli/brotli_dec_wasm.js", "rd/vendor/brotli/brotli_dec_wasm_bg.wasm", ...Object.values(IMAGES),
];

async function withSite(run, { omit = [], sizes = {}, manifest = IMAGES } = {}) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-site-"));
  for (const path of FILES.filter((p) => !omit.includes(p))) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), "x");
    if (sizes[path]) await truncate(join(root, path), sizes[path]);
  }
  if (manifest) await writeFile(join(root, "disk/manifest.json"), JSON.stringify(manifest));
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("accepts a complete site within GitHub Pages limits", () => withSite(async (root) => {
  assert.deepEqual(await checkSite(root), []);
}));

test("reports each missing required file", () => withSite(async (root) => {
  const problems = await checkSite(root);
  assert.equal(problems.length, 2);
  assert.match(problems.join("\n"), /sw\.js/);
  assert.match(problems.join("\n"), /THIRD-PARTY-NOTICES\.txt/);
}, { omit: ["sw.js", "THIRD-PARTY-NOTICES.txt"] }));

test("reports a missing brotli kernel or brotli decoder", () => withSite(async (root) => {
  const problems = (await checkSite(root)).join("\n");
  assert.match(problems, /rd\/sdk\/unkernel\.wasm\.br/);
  assert.match(problems, /rd\/vendor\/brotli\/brotli_dec_wasm\.js/);
  assert.match(problems, /rd\/vendor\/brotli\/brotli_dec_wasm_bg\.wasm/);
}, { omit: ["rd/sdk/unkernel.wasm.br", "rd/vendor/brotli/brotli_dec_wasm.js", "rd/vendor/brotli/brotli_dec_wasm_bg.wasm"] }));

test("reports missing licences of the .NET runtime", () => withSite(async (root) => {
  const problems = (await checkSite(root)).join("\n");
  assert.match(problems, /licences\/dotnet\.txt/);
  assert.match(problems, /licences\/dotnet-third-party-notices\.txt/);
}, { omit: ["licences/dotnet.txt", "licences/dotnet-third-party-notices.txt"] }));

test("reports a missing manifest", () => withSite(async (root) => {
  assert.match((await checkSite(root)).join("\n"), /disk\/manifest\.json/);
}, { manifest: null }));

test("reports images the manifest lists but the site lacks", () => withSite(async (root) => {
  const problems = await checkSite(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /disk\/bbbb\/dyalog\.ext4/);
}, { omit: ["disk/bbbb/dyalog.ext4"] }));

test("reports a manifest without the distro, interpreter disk and snapshot", () => withSite(async (root) => {
  assert.match((await checkSite(root)).join("\n"), /manifest.*snapshot/);
}, { manifest: { distro: IMAGES.distro, disk: IMAGES.disk, dotnet: IMAGES.dotnet } }));

test("reports a manifest without the .NET disk", () => withSite(async (root) => {
  assert.match((await checkSite(root)).join("\n"), /manifest.*dotnet/);
}, { manifest: { distro: IMAGES.distro, disk: IMAGES.disk, snapshot: IMAGES.snapshot } }));

test("reports a file over GitHub's 100 MB limit", () => withSite(async (root) => {
  const problems = await checkSite(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /debian\.erofs.*100 MB/);
}, { sizes: { "disk/aaaa/debian.erofs": 100 * 1000 * 1000 + 1 } }));

test("reports a site over GitHub Pages' 1 GB limit", () => withSite(async (root) => {
  const problems = await checkSite(root);
  assert.ok(problems.some((p) => /1 GB/.test(p)));
}, { sizes: Object.fromEntries(FILES.map((path) => [path, 95 * 1000 * 1000])) }));
