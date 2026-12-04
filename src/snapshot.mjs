// Warm start: a VM saved with Dyalog idle at its prompt (see make-snapshot.mjs), restored in place
// of a boot.
export const SNAPSHOT_FILE = "dyalog.snapshot.gz";

// The SDK records a disk read over HTTP as "base <url> <size> <validator>", and refuses a restore
// unless the disk it opens has the same identity.
const HTTP_DISK = /^(.*?)(https?:\/\/\S+) (\d+) (.*)$/;
const fileName = (url) => new URL(url).pathname.split("/").pop();

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// What the SDK will see when it opens `url`: its size and the validator it pins.
async function probe(url, fetchImpl) {
  const response = await fetchImpl(url, { headers: { range: "bytes=0-0" }, cache: "no-cache" });
  const size = /\/(\d+)\s*$/.exec(response.headers.get("content-range") ?? "");
  await response.body?.cancel().catch(() => {});
  if (response.status !== 206 || !size) throw new Error(`${url}: no Range support`);
  return { url, size: size[1], validator: response.headers.get("etag") ?? response.headers.get("last-modified") ?? "" };
}

// The snapshot names its disks by the URLs they were read from when it was taken (a local build
// server). Points a record at the same file as served now; a different size means the disks were
// rebuilt without a new snapshot.
export function rebase(text, current) {
  const match = HTTP_DISK.exec(text);
  if (!match) return text;
  const [, prefix, url, size] = match;
  const now = current.get(fileName(url));
  if (!now) throw new Error(`The snapshot uses an unknown disk ${url}`);
  if (now.size !== size) throw new Error(`${fileName(url)} has changed since the snapshot was taken`);
  return `${prefix}${now.url} ${now.size} ${now.validator}`;
}

// Resolves to the snapshot ready for createKernel({ restore }), or undefined if none is published.
export async function loadSnapshot(decodeSnapshot, { snapshot, distro, disk, dotnet }, fetchImpl = fetch) {
  const download = fetchImpl(snapshot, { cache: "no-cache" });
  // The disks' sizes are asked for while the snapshot downloads. A failure among them counts only
  // when a snapshot is published.
  const probes = Promise.all([distro, disk, dotnet].map((url) => probe(url, fetchImpl)));
  probes.catch(() => {});
  const response = await download;
  if (response.status === 404) {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  if (!response.ok) throw new Error(`${snapshot}: HTTP ${response.status}`);
  let bytes = new Uint8Array(await response.arrayBuffer());
  // A server that labels .gz files Content-Encoding: gzip has had the browser decompress them.
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzip(bytes);
  const saved = decodeSnapshot(bytes);
  const current = new Map((await probes).map((found) => [fileName(found.url), found]));
  for (const record of saved.disks) {
    for (const key of ["name", "identity", "stamp"]) {
      if (typeof record[key] === "string") record[key] = rebase(record[key], current);
    }
  }
  return saved;
}
