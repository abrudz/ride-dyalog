// Builds the static site into dist/: RIDE's browser mode, from the dyalog/ride tag in ride.ref,
// connected to a Dyalog interpreter that runs in the page. Paths are relative, so the site also
// works under user.github.io/repo/.
// Needs git, npm ci, and the disk images and licences prepare-guest.sh puts in local/.
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import less from "less";
import lessGlob from "less-plugin-glob";
import { transformIndex } from "./src/index-html.mjs";
import { publishImage, writeManifest } from "./src/disk-publish.mjs";
import { buildNotices } from "./src/notices.mjs";
import { sdkModules } from "./src/sdk-files.mjs";
import { compressBrotli } from "./src/brotli-compress.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = `${here}dist/`;
const ride = `${here}.ride/`;
const sdk = `${here}node_modules/unkernel/dist/`;
const RIDE_REPO = "https://github.com/Dyalog/ride.git";

const exists = (path) => stat(path).then(() => true, () => false);
const git = (...args) => execFileSync("git", ["-C", ride, ...args], { encoding: "utf8" }).trim();

async function need(path, hint) {
  if (!await exists(path)) throw new Error(`Missing ${path}. ${hint}`);
}

// A shallow checkout of the pinned tag with RIDE's runtime dependencies only; the Electron
// toolchain is not needed for browser mode.
async function checkoutRide(tag) {
  let current;
  try {
    current = git("describe", "--tags", "--exact-match");
  } catch {
    current = undefined;
  }
  if (current !== tag) {
    await rm(ride, { recursive: true, force: true });
    execFileSync("git", ["-c", "advice.detachedHead=false", "clone", "--quiet", "--depth", "1", "--branch", tag, RIDE_REPO, ride], { stdio: "inherit" });
  }
  if (!await exists(`${ride}node_modules/monaco-editor/min`)) {
    execFileSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: ride, stdio: "inherit" });
  }
}

// RIDE's own build (grunt less) with the same options, writing into dist/ instead of the checkout.
async function compileStyles() {
  const sheets = { "ride-base.css": "layout.less", "dark-theme.css": "dark-theme.less", "light-theme.css": "light-theme.less" };
  for (const [output, source] of Object.entries(sheets)) {
    const filename = `${ride}style/${source}`;
    const { css } = await less.render(await readFile(filename, "utf8"), {
      filename, paths: [`${ride}style/less`], plugins: [lessGlob], strictMath: true,
    });
    await writeFile(`${dist}style/${output}`, css);
  }
}

// RIDE's mk writes the same file; its version is the release tag.
async function writeVersion(tag) {
  const versionInfo = {
    version: tag.replace(/^v/, ""),
    date: git("show", "-s", "HEAD", "--pretty=format:%ci"),
    rev: git("rev-parse", "HEAD"),
  };
  await mkdir(`${dist}_`, { recursive: true });
  await writeFile(`${dist}_/version.js`, `D=${JSON.stringify({ versionInfo })}`);
  return versionInfo;
}

async function sizeOf(dir) {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = `${dir}/${entry.name}`;
    total += entry.isDirectory() ? await sizeOf(path) : (await stat(path)).size;
  }
  return total;
}

const tag = (await readFile(`${here}ride.ref`, "utf8")).trim();
await need(`${sdk}web.mjs`, "Run npm ci.");
await need(`${here}local/debian.erofs`, "Run ./prepare-guest.sh.");
await need(`${here}local/dyalog.ext4`, "Run ./prepare-guest.sh.");
await need(`${here}local/dotnet.erofs`, "Run ./prepare-guest.sh.");
await need(`${here}local/dyalog-LICENSE`, "Run ./prepare-guest.sh.");
await need(`${here}local/dotnet-LICENSE.txt`, "Run ./prepare-guest.sh.");
await checkoutRide(tag);

await rm(dist, { recursive: true, force: true });
await mkdir(`${dist}style`, { recursive: true });
await mkdir(`${dist}rd/sdk/_chunks`, { recursive: true });

await writeFile(`${dist}index.html`, transformIndex(await readFile(`${ride}index.html`, "utf8")));
for (const dir of ["src", "lib", "style/fonts", "style/img"]) await cp(ride + dir, dist + dir, { recursive: true });
for (const name of ["style/bootstrap.css", "style/goldenlayout-base.css", "favicon.ico", "favicon.png", "D.png", "D.svg"]) {
  await cp(ride + name, dist + name);
}
const LIBRARIES = { jquery: "dist", toastr: "build", "monaco-editor": "min" };
for (const [name, dir] of Object.entries(LIBRARIES)) {
  await cp(`${ride}node_modules/${name}/${dir}`, `${dist}node_modules/${name}/${dir}`, { recursive: true });
}
await compileStyles();
const { version } = await writeVersion(tag);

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
await writeFile(`${dist}THIRD-PARTY-NOTICES.txt`, await buildNotices({ ride, sdk: `${sdk}../`, libraries: Object.keys(LIBRARIES), site }));
await mkdir(`${dist}licences`, { recursive: true });
await cp(`${here}local/dyalog-LICENSE`, `${dist}licences/dyalog.txt`);
await cp(`${here}local/dotnet-LICENSE.txt`, `${dist}licences/dotnet.txt`);
await cp(`${here}local/dotnet-THIRD-PARTY-NOTICES.txt`, `${dist}licences/dotnet-third-party-notices.txt`);

// GitHub Pages runs Jekyll by default, which drops paths starting with "_" (_/ and _chunks/).
await writeFile(`${dist}.nojekyll`, "");

console.log(`Built ${dist} with RIDE ${version} (${((await sizeOf(dist.slice(0, -1))) / 2 ** 20).toFixed(1)} MiB)`);
