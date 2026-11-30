// Checks a built site before it is published: the files the page needs are present, and it fits
// GitHub's limits (100 MB per file, 1 GB per Pages site). Returns a list of problems.
import { readdir, stat } from "node:fs/promises";
import { join, relative } from "node:path";

const MB = 1000 * 1000;
const FILE_LIMIT = 100 * MB;
const SITE_LIMIT = 1000 * MB;
const REQUIRED = [
  "index.html", ".nojekyll", "sw.js", "sw-register.js", "THIRD-PARTY-NOTICES.txt", "licences/dyalog.txt",
  "rd/page.mjs", "rd/sdk/web.mjs", "rd/sdk/unkernel.wasm",
  "disk/debian.erofs", "disk/dyalog.ext4", "disk/dyalog.snapshot.gz",
];

async function* files(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else yield path;
  }
}

export async function checkSite(dir) {
  const problems = [];
  for (const path of REQUIRED) {
    if (!await stat(join(dir, path)).then((s) => s.isFile(), () => false)) problems.push(`Missing ${path}`);
  }
  let total = 0;
  for await (const path of files(dir)) {
    const { size } = await stat(path);
    total += size;
    if (size > FILE_LIMIT) problems.push(`${relative(dir, path)} is ${(size / MB).toFixed(1)} MB; GitHub's limit is 100 MB per file`);
  }
  if (total > SITE_LIMIT) problems.push(`The site is ${(total / MB).toFixed(1)} MB; GitHub Pages' limit is 1 GB`);
  return problems;
}
