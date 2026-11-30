import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixImageTimes, IMAGE_TIME, publishImage, readManifest, writeManifest } from "../src/disk-publish.mjs";

async function withDirs(run) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-publish-"));
  const dist = join(root, "dist");
  try {
    await run(root, dist);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("publishes an image under a directory named by a digest of its content", () => withDirs(async (root, dist) => {
  await writeFile(join(root, "dyalog.ext4"), "image A");
  const path = await publishImage(join(root, "dyalog.ext4"), dist, "dyalog.ext4");
  assert.match(path, /^disk\/[0-9a-f]{16}\/dyalog\.ext4$/);
  assert.equal(await readFile(join(dist, path), "utf8"), "image A");
}));

test("publishes identical content at the same path, and changed content at a new path", () => withDirs(async (root) => {
  await writeFile(join(root, "a"), "image A");
  await writeFile(join(root, "b"), "image B");
  const first = await publishImage(join(root, "a"), join(root, "dist1"), "dyalog.ext4");
  const again = await publishImage(join(root, "a"), join(root, "dist2"), "dyalog.ext4");
  const changed = await publishImage(join(root, "b"), join(root, "dist3"), "dyalog.ext4");
  assert.equal(again, first);
  assert.notEqual(changed, first);
}));

test("gives published images a fixed modification time, so the host's validator follows the content", () => withDirs(async (root, dist) => {
  await writeFile(join(root, "dyalog.ext4"), "image A");
  const path = await publishImage(join(root, "dyalog.ext4"), dist, "dyalog.ext4");
  assert.equal((await stat(join(dist, path))).mtimeMs, IMAGE_TIME.getTime());
}));

test("records the published paths in the site's manifest", () => withDirs(async (root, dist) => {
  await writeManifest(dist, { distro: "disk/aaaa/debian.erofs", disk: "disk/bbbb/dyalog.ext4" });
  await writeManifest(dist, { snapshot: "disk/dyalog.snapshot.gz" });
  assert.deepEqual(await readManifest(dist), {
    distro: "disk/aaaa/debian.erofs", disk: "disk/bbbb/dyalog.ext4", snapshot: "disk/dyalog.snapshot.gz",
  });
}));

test("restores the fixed modification time of the images the manifest lists", () => withDirs(async (root, dist) => {
  await writeFile(join(root, "dyalog.ext4"), "image A");
  const disk = await publishImage(join(root, "dyalog.ext4"), dist, "dyalog.ext4");
  await writeManifest(dist, { disk });
  await utimes(join(dist, disk), new Date(), new Date());
  await fixImageTimes(dist);
  assert.equal((await stat(join(dist, disk))).mtimeMs, IMAGE_TIME.getTime());
}));
