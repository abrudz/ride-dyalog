import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSite } from "../src/site-check.mjs";

const REQUIRED = [
  "index.html", ".nojekyll", "sw.js", "sw-register.js", "THIRD-PARTY-NOTICES.txt", "licences/dyalog.txt",
  "rd/page.mjs", "rd/sdk/web.mjs", "rd/sdk/unkernel.wasm",
  "disk/debian.erofs", "disk/dyalog.ext4", "disk/dyalog.snapshot.gz",
];

async function withSite(run, { omit = [], sizes = {} } = {}) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-site-"));
  for (const path of REQUIRED.filter((p) => !omit.includes(p))) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), "x");
    if (sizes[path]) await truncate(join(root, path), sizes[path]);
  }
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
  assert.match(problems.join("\n"), /dyalog\.snapshot\.gz/);
  assert.match(problems.join("\n"), /THIRD-PARTY-NOTICES\.txt/);
}, { omit: ["disk/dyalog.snapshot.gz", "THIRD-PARTY-NOTICES.txt"] }));

test("reports a file over GitHub's 100 MB limit", () => withSite(async (root) => {
  const problems = await checkSite(root);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /debian\.erofs.*100 MB/);
}, { sizes: { "disk/debian.erofs": 100 * 1000 * 1000 + 1 } }));

test("reports a site over GitHub Pages' 1 GB limit", () => withSite(async (root) => {
  const problems = await checkSite(root);
  assert.ok(problems.some((p) => /1 GB/.test(p)));
}, { sizes: Object.fromEntries(REQUIRED.map((path) => [path, 95 * 1000 * 1000])) }));
