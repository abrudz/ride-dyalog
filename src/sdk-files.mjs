// The modules of the unkernel SDK's browser build, found by following relative imports (static
// and dynamic) from web.mjs, so the site ships every chunk the page can load and nothing for Node.
import { readFile } from "node:fs/promises";
import { posix } from "node:path";

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+)["']/g;

export async function sdkModules(dir, entry = "web.mjs") {
  const seen = new Set();
  const pending = [entry];
  while (pending.length) {
    const path = pending.pop();
    if (seen.has(path)) continue;
    seen.add(path);
    const text = await readFile(posix.join(dir, path), "utf8");
    for (const [, specifier] of text.matchAll(SPECIFIER)) {
      pending.push(posix.normalize(posix.join(posix.dirname(path), specifier)));
    }
  }
  return [...seen].sort();
}
