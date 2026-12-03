// The page's view of disk/manifest.json (see disk-publish.mjs): where the current deployment's
// disk images and snapshot are. Always fetched past the HTTP cache, because GitHub Pages lets
// browsers reuse responses for ten minutes and a stale manifest would name images that a
// deployment has removed.
const MANIFEST = "disk/manifest.json";
const IMAGE_KEYS = ["distro", "disk", "dotnet"];

async function fetchManifest(site, fetchImpl) {
  const response = await fetchImpl(new URL(MANIFEST, site).href, { cache: "no-cache" });
  if (!response.ok) throw new Error(`${MANIFEST}: HTTP ${response.status}`);
  return response.json();
}

export async function loadManifest(site, fetchImpl = fetch) {
  const manifest = await fetchManifest(site, fetchImpl);
  return Object.fromEntries(Object.entries(manifest).map(([key, path]) => [key, new URL(path, site).href]));
}

// True when the deployment now published uses other disk images than `running`. A new snapshot
// alone does not affect a running page.
export async function imagesChanged(site, running, fetchImpl = fetch) {
  try {
    const now = await loadManifest(site, fetchImpl);
    return IMAGE_KEYS.some((key) => now[key] !== running[key]);
  } catch {
    return false;
  }
}
