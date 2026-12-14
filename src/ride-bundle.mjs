// tauride's browser bundle: the zip attached to a tauride release, which unpacks to one folder
// holding the page as served. ride.ref pins it as "<owner>/<repo> <tag> <asset> <sha256>";
// releases publish no digest, so the pin is the hash of the asset as first downloaded.
import { createHash } from "node:crypto";
import { unzipSync } from "fflate";

const REF = /^([\w.-]+\/[\w.-]+) (\S+) (tauride-zf-(\S+)\.zip) ([0-9a-f]{64})$/;

export function parseRideRef(text) {
  const match = REF.exec(text.trim());
  if (!match) throw new Error(`ride.ref: expected "<owner>/<repo> <tag> tauride-zf-<version>.zip <sha256>", found ${JSON.stringify(text.trim())}`);
  const [, repository, tag, asset, version, sha256] = match;
  const url = `https://github.com/${repository}/releases/download/${tag}/${asset}`;
  return { repository, tag, asset, version, sha256, url };
}

// Returns the bundle's files by path relative to its top folder.
export function extractBundle(bytes, sha256) {
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) throw new Error(`tauride bundle: SHA-256 ${actual}, expected ${sha256}`);
  const entries = Object.entries(unzipSync(bytes)).filter(([path]) => !path.endsWith("/"));
  const top = entries[0]?.[0].split("/")[0];
  const files = new Map();
  for (const [path, data] of entries) {
    const parts = path.split("/");
    if (parts.some((part) => part === "" || part === "." || part === "..") || path.includes("\\")) {
      throw new Error(`tauride bundle: unsafe entry ${JSON.stringify(path)}`);
    }
    if (parts.length < 2 || parts[0] !== top) throw new Error(`tauride bundle: ${JSON.stringify(path)} is outside the top folder ${top}/`);
    files.set(parts.slice(1).join("/"), data);
  }
  return files;
}
