// Import from URL and ?import=<url>: bring the file at a link into the working folder. A zip
// (recognised by its first bytes) is extracted; anything else is saved under the link's file name.
// The server must allow cross-origin requests; links to files on github.com are fetched from
// raw.githubusercontent.com, which does.
import { extractZip, writeFiles } from "./folder-ops.mjs";

const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

// github.com allows no cross-origin requests: a file's page (/blob/) is HTML, and GitHub's raw link
// (/raw/) redirects to raw.githubusercontent.com with an empty Access-Control-Allow-Origin, which
// browsers reject. raw.githubusercontent.com serves the file and allows them, and resolves the ref as
// github.com does (a branch, also with slashes, a tag, refs/heads/<branch> or a commit).
const GITHUB_FILE = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+\/.+)$/;

function fetchable(link) {
  const url = new URL(link);
  const file = ["github.com", "www.github.com"].includes(url.host) && GITHUB_FILE.exec(url.pathname);
  return file ? `https://raw.githubusercontent.com/${file[1]}/${file[2]}/${file[3]}` : link;
}

function fileName(url) {
  const last = new URL(url).pathname.split("/").filter(Boolean).at(-1);
  return last ? decodeURIComponent(last) : "download";
}

export async function importFromUrl(link, fs, changed, fetchImpl = fetch) {
  const url = fetchable(link);
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (isZip(bytes)) {
    const paths = extractZip(fs, "/", bytes, changed);
    return { files: paths.filter((path) => fs.stat(path)?.type === "file").length, zip: true };
  }
  writeFiles(fs, [{ path: `/${fileName(url)}`, data: bytes }], changed);
  return { files: 1, zip: false };
}
