// The build's brotli for what the page decodes with src/brotli.mjs: the snapshot and the kernel.
import { promisify } from "node:util";
import { brotliCompress, constants } from "node:zlib";

const compress = promisify(brotliCompress);

// Quality 11 with the largest window of standard brotli (16 MiB), which a decoder holds while it
// decodes.
export async function compressBrotli(bytes) {
  return new Uint8Array(await compress(bytes, {
    params: {
      [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
      [constants.BROTLI_PARAM_LGWIN]: constants.BROTLI_MAX_WINDOW_BITS,
      [constants.BROTLI_PARAM_SIZE_HINT]: bytes.length,
    },
  }));
}
