export const IMAGE_TIME = new Date(1_700_000_000_000);
export const MANIFEST = "disk/manifest.json";

export async function publishImage(source, dist, name) {
  throw new Error("not implemented");
}

export async function writeManifest(dist, entries) {
  throw new Error("not implemented");
}

export async function readManifest(dist) {
  throw new Error("not implemented");
}

export async function fixImageTimes(dist) {
  throw new Error("not implemented");
}
