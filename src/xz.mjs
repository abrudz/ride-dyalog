// xz for the site. The build compresses the snapshot and the kernel with compressXz, and writes
// xzModule's output as rd/vendor/xz.mjs, whose decodeXz decodes them in the page as they download.
import { execFileSync } from "node:child_process";

// A decoder allocates the dictionary that the stream names, which the presets set whatever the
// input's size (64 MiB for -9); one as large as the input compresses it as well.
export function compressXz(bytes) {
  const dict = Math.max(bytes.length, 4096);
  return new Uint8Array(execFileSync("xz", ["-T1", `--lzma2=preset=9e,dict=${dict}`, "-c"], { input: bytes, maxBuffer: 2 ** 30 }));
}

// xz-decompress's bundle as an ES module exporting decodeXz(stream), the stream decoded as it is
// read. The bundle's streams share one WebAssembly instance and take turns on it, each from its
// first read to its end, so a second stream would not read its download until the first had ended.
// decodeXz evaluates the bundle for each stream, which gives each an instance of its own.
export function xzModule(bundle) {
  return `// Written by the site's build (src/xz.mjs) from xz-decompress's bundle.
export function decodeXz(compressed) {
  let exported;
  // The bundle is a UMD module, which registers through an AMD loader's define() when there is one.
  const define = (dependencies, factory) => { exported = factory(); };
  define.amd = true;
${bundle}
  return new exported.XzReadableStream(compressed);
}
`;
}
