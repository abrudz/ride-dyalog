// Publishes the disk images so that reads keep working across deployments.
//
// The VM reads the images lazily with Range requests and refuses a range whose ETag differs from
// the one it saw when it opened the image. An image therefore lives under a directory named by a
// digest of its content: an unchanged image keeps its URL in every deployment, a changed image
// gets a new URL, and a cached range of an old image is never used for a new one. GitHub Pages
// renews ETags on every deployment, so the service worker (sw.js) gives these paths the digest as
// ETag. The page finds the current URLs in the manifest.
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const MANIFEST = "disk/manifest.json";

async function digest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex").slice(0, 16);
}

// Returns the published path relative to `dist`.
export async function publishImage(source, dist, name) {
  const path = `disk/${await digest(source)}/${name}`;
  await mkdir(join(dist, path, ".."), { recursive: true });
  await copyFile(source, join(dist, path));
  return path;
}

export async function readManifest(dist) {
  return JSON.parse(await readFile(join(dist, MANIFEST), "utf8"));
}

// Merges `entries` into the manifest.
export async function writeManifest(dist, entries) {
  const current = await readManifest(dist).catch((error) => {
    if (error.code === "ENOENT") return {};
    throw error;
  });
  await mkdir(join(dist, "disk"), { recursive: true });
  await writeFile(join(dist, MANIFEST), `${JSON.stringify({ ...current, ...entries }, null, 1)}\n`);
}
