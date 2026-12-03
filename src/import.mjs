// Import from URL, ?import=<url> and Run: bring the files at a link into the working folder. A zip
// (recognised by its first bytes) is extracted; a Gist's files are saved under their names; anything
// else is saved under the link's file name. The server must allow cross-origin requests; links to
// files on github.com and gist.github.com are fetched from raw.githubusercontent.com and
// gist.githubusercontent.com, which do.
import { extractZip, isZip, writeFiles } from "./folder-ops.mjs";

// github.com allows no cross-origin requests: a file's page (/blob/) is HTML, and GitHub's raw link
// (/raw/) redirects to raw.githubusercontent.com with an empty Access-Control-Allow-Origin, which
// browsers reject. raw.githubusercontent.com serves the file and allows them, and resolves the ref as
// github.com does (a branch, also with slashes, a tag, refs/heads/<branch> or a commit).
const GITHUB_FILE = /^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/([^/]+\/.+)$/;

// A Gist's raw link on gist.github.com redirects to gist.githubusercontent.com without a
// cross-origin header, as GitHub's raw links do.
const GIST_RAW = /^\/([^/]+\/[^/]+\/raw\/.+)$/;

function fetchable(link) {
  const url = new URL(link);
  const file = ["github.com", "www.github.com"].includes(url.host) && GITHUB_FILE.exec(url.pathname);
  if (file) return `https://raw.githubusercontent.com/${file[1]}/${file[2]}/${file[3]}`;
  const gistRaw = url.host === "gist.github.com" && GIST_RAW.exec(url.pathname);
  return gistRaw ? `https://gist.githubusercontent.com/${gistRaw[1]}` : link;
}

async function fetchBytes(url, fetchImpl) {
  const response = await fetchImpl(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

// A Gist's page, /<owner>/<id>, /<id> or /<owner>/<id>/<revision>, names neither its files nor
// their raw links, which hold a file name. GitHub's API lists them; without signing in it allows
// 60 requests an hour from an address, and answers 403 once they are used up.
const GIST_PAGE = /^\/(?:[^/]+\/)?([0-9a-f]+)(?:\/([0-9a-f]{40}))?\/?$/i;

async function gistFiles(link, fetchImpl) {
  const url = new URL(link);
  const gist = url.host === "gist.github.com" && GIST_PAGE.exec(url.pathname);
  if (!gist) return undefined;
  const response = await fetchImpl(`https://api.github.com/gists/${gist[1]}${gist[2] ? `/${gist[2]}` : ""}`);
  if (response.status === 403 && response.headers.get("X-RateLimit-Remaining") === "0") {
    throw new Error("GitHub allows 60 gist look-ups an hour from an address without signing in");
  }
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const entries = [];
  for (const { filename, raw_url: raw } of Object.values((await response.json()).files)) {
    entries.push({ path: `/${filename}`, data: await fetchBytes(raw, fetchImpl) });
  }
  return entries;
}

function fileName(url) {
  const last = new URL(url).pathname.split("/").filter(Boolean).at(-1);
  return last ? decodeURIComponent(last) : "download";
}

// Resolves to the number of files written, whether they came from a zip, and otherwise the paths
// of the files, each written on its own. Nothing is written unless every request succeeds.
export async function importFromUrl(link, fs, changed, fetchImpl = fetch) {
  const gist = await gistFiles(link, fetchImpl);
  if (gist) {
    writeFiles(fs, gist, changed);
    return { files: gist.length, zip: false, paths: gist.map(({ path }) => path) };
  }
  const url = fetchable(link);
  const bytes = await fetchBytes(url, fetchImpl);
  if (isZip(bytes)) {
    const paths = extractZip(fs, "/", bytes, changed);
    return { files: paths.filter((path) => fs.stat(path)?.type === "file").length, zip: true };
  }
  const path = `/${fileName(url)}`;
  writeFiles(fs, [{ path, data: bytes }], changed);
  return { files: 1, zip: false, paths: [path] };
}
