// Builds the static site into dist/: RIDE in browser mode, from the tauride browser bundle pinned
// in ride.ref, connected to a Dyalog interpreter that runs in the page. Paths are relative, so the
// site also works under user.github.io/repo/.
// Needs npm ci, the disk images and licences prepare-guest.sh puts in local/, and the network the
// first time a bundle is pinned (it is kept in .ride/).
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { transformIndex } from "./src/index-html.mjs";
import { extractBundle, parseRideRef } from "./src/ride-bundle.mjs";
import { publishImage, writeManifest } from "./src/disk-publish.mjs";
import { buildNotices } from "./src/notices.mjs";
import { sdkModules } from "./src/sdk-files.mjs";
import { compressBrotli } from "./src/brotli-compress.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = `${here}dist/`;
const rideCache = `${here}.ride/`;
const sdk = `${here}node_modules/unkernel/dist/`;

const exists = (path) => stat(path).then(() => true, () => false);

async function need(path, hint) {
  if (!await exists(path)) throw new Error(`Missing ${path}. ${hint}`);
}

// The bundle's files, from the zip kept in .ride/ or downloaded. The zip is checked against the
// pinned digest on every build, and a download is kept only once it has passed.
async function rideBundle(ref) {
  const zip = `${rideCache}${ref.asset}`;
  let bytes = await readFile(zip).catch(() => undefined);
  const downloaded = !bytes;
  if (downloaded) {
    const response = await fetch(ref.url);
    if (!response.ok) throw new Error(`${ref.url}: HTTP ${response.status}`);
    bytes = new Uint8Array(await response.arrayBuffer());
  }
  const files = extractBundle(bytes, ref.sha256);
  if (downloaded) {
    await mkdir(rideCache, { recursive: true });
    await writeFile(zip, bytes);
  }
  return files;
}

async function writeTree(root, files) {
  await rm(root, { recursive: true, force: true });
  for (const [path, data] of files) {
    await mkdir(dirname(`${root}${path}`), { recursive: true });
    await writeFile(`${root}${path}`, data);
  }
}

async function sizeOf(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    total += entry.isDirectory() ? await sizeOf(path) : (await stat(path)).size;
  }
  return total;
}

const rideRef = parseRideRef(await readFile(`${here}ride.ref`, "utf8"));
await need(`${sdk}web.mjs`, "Run npm ci.");
await need(`${here}local/debian.erofs`, "Run ./prepare-guest.sh.");
await need(`${here}local/dyalog.ext4`, "Run ./prepare-guest.sh.");
await need(`${here}local/dotnet.erofs`, "Run ./prepare-guest.sh.");
await need(`${here}local/dyalog-LICENSE`, "Run ./prepare-guest.sh.");
await need(`${here}local/dotnet-LICENSE.txt`, "Run ./prepare-guest.sh.");
// The bundle as published, extracted beside its zip, is the page; only its index.html changes.
const ride = `${rideCache}${rideRef.asset.replace(/\.zip$/, "")}/`;
await writeTree(ride, await rideBundle(rideRef));

await rm(dist, { recursive: true, force: true });
await cp(ride, dist, { recursive: true });
await mkdir(`${dist}rd/sdk/_chunks`, { recursive: true });
await writeFile(`${dist}index.html`, transformIndex(await readFile(`${ride}index.html`, "utf8")));
const { version } = JSON.parse((await readFile(`${ride}_/version.js`, "utf8")).replace(/^D=/, "")).versionInfo;

for (const name of ["sw.js", "sw-register.js"]) await cp(`${here}src/${name}`, dist + name);
for (const name of ["page.mjs", "boot.mjs", "files.mjs", "files-mode.mjs", "files-note.mjs", "files-panel.mjs", "file-store-idb.mjs", "folder-ops.mjs", "import.mjs", "local-folders.mjs", "local-fs.mjs", "ride-menu.mjs", "script.mjs", "source-files.mjs", "first-load.mjs", "apl-input.mjs", "relay.mjs", "guest.mjs", "brotli.mjs", "manifest.mjs", "network-mode.mjs", "readiness.mjs", "ride-frame.mjs", "snapshot.mjs", "ws-shim.mjs"]) {
  await cp(`${here}src/${name}`, `${dist}rd/${name}`);
}
for (const name of [...await sdkModules(sdk), "unkernel.wasm"]) await cp(sdk + name, `${dist}rd/sdk/${name}`);
// The page loads the kernel as brotli; the SDK's copy is for when that fails.
await writeFile(`${dist}rd/sdk/unkernel.wasm.br`, await compressBrotli(await readFile(`${sdk}unkernel.wasm`)));
// Zip archives for the Files panel; index.html's import map points "fflate" here.
await mkdir(`${dist}rd/vendor`, { recursive: true });
await cp(`${here}node_modules/fflate/esm/browser.js`, `${dist}rd/vendor/fflate.mjs`);
// The brotli decoder for the kernel and the snapshot; page.mjs imports it, and it loads its
// WebAssembly from beside itself.
await mkdir(`${dist}rd/vendor/brotli`, { recursive: true });
for (const name of ["brotli_dec_wasm.js", "brotli_dec_wasm_bg.wasm"]) {
  await cp(`${here}node_modules/brotli-dec-wasm/pkg/${name}`, `${dist}rd/vendor/brotli/${name}`);
}
// Content-derived paths keep disk reads valid across deployments (see src/disk-publish.mjs);
// make-snapshot.mjs adds the snapshot to the manifest.
await writeManifest(dist, {
  distro: await publishImage(`${here}local/debian.erofs`, dist, "debian.erofs"),
  disk: await publishImage(`${here}local/dyalog.ext4`, dist, "dyalog.ext4"),
  dotnet: await publishImage(`${here}local/dotnet.erofs`, dist, "dotnet.erofs"),
});

const site = {
  root: here,
  names: ["fflate", "brotli-dec-wasm"],
  contents: {
    "brotli-dec-wasm": "Its WebAssembly contains brotli-decompressor (https://github.com/dropbox/rust-brotli-decompressor), licensed under the BSD 3-Clause licence or the MIT licence.",
  },
};
await writeFile(`${dist}THIRD-PARTY-NOTICES.txt`, await buildNotices({ ride, sdk: `${sdk}../`, site }));
await mkdir(`${dist}licences`, { recursive: true });
await cp(`${here}local/dyalog-LICENSE`, `${dist}licences/dyalog.txt`);
await cp(`${here}local/dotnet-LICENSE.txt`, `${dist}licences/dotnet.txt`);
await cp(`${here}local/dotnet-THIRD-PARTY-NOTICES.txt`, `${dist}licences/dotnet-third-party-notices.txt`);

// GitHub Pages runs Jekyll by default, which drops paths starting with "_" (_/ and _chunks/).
await writeFile(`${dist}.nojekyll`, "");

console.log(`Built ${dist} with RIDE ${version} from ${rideRef.repository} ${rideRef.tag} (${((await sizeOf(dist.slice(0, -1))) / 2 ** 20).toFixed(1)} MiB)`);
