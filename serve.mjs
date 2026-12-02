// Loopback static server for dist/.
//   node serve.mjs           sends COOP/COEP itself, like a configured web server
//   node serve.mjs --pages   sends no isolation headers and serves under /ride-dyalog/, like
//                            GitHub Pages, so the service worker in sw.js must provide isolation
// Disk images are read with HTTP Range requests, which need a stable ETag per file.
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, normalize } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".json": "application/json", ".wasm": "application/wasm",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".gif": "image/gif",
  ".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
  ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
};
const ISOLATION = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};
export const PAGES_BASE = "/ride-dyalog/";

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return undefined;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return start <= end ? { start, end } : undefined;
}

export async function serve({ port = 8080, pages = false, root = fileURLToPath(new URL("dist/", import.meta.url)) } = {}) {
  const base = pages ? PAGES_BASE : "/";
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      // The browser abandoned the transfer, for instance by reloading the page.
      if (["ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_UNABLE_TO_PIPE"].includes(error.code) && response.destroyed) return;
      console.error(error);
      if (response.headersSent) response.destroy(error);
      else response.writeHead(500).end("Local file read failed");
    });
  });

  async function handle(request, response) {
    response.setHeader("X-Content-Type-Options", "nosniff");
    if (!pages) for (const [name, value] of Object.entries(ISOLATION)) response.setHeader(name, value);
    if (request.headers.host !== `127.0.0.1:${server.address().port}`) {
      response.writeHead(403).end("Use the printed loopback address");
      return;
    }
    if (!["GET", "HEAD"].includes(request.method)) {
      response.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }
    let path;
    try {
      path = decodeURIComponent(request.url.split(/[?#]/)[0]);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (pages && path === "/") {
      response.writeHead(302, { Location: base }).end();
      return;
    }
    if (!path.startsWith(base)) {
      response.writeHead(404).end("Not found");
      return;
    }
    let relative = path.slice(base.length);
    if (relative === "" || relative.endsWith("/")) relative += "index.html";
    const file = normalize(root + relative);
    if (!file.startsWith(normalize(root)) ||
        relative.split("/").some((part) => part === ".." || (part.startsWith(".") && part !== ".nojekyll"))) {
      response.writeHead(404).end("Not found");
      return;
    }
    let info;
    try {
      info = await stat(file);
      if (!info.isFile()) throw Object.assign(new Error("not a file"), { code: "ENOENT" });
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }).end(`Not found: ${relative}. Run npm run build first.`);
      return;
    }
    const { size, mtimeMs } = info;
    const etag = `"${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`;
    response.setHeader("Accept-Ranges", "bytes");
    response.setHeader("Content-Type", TYPES[extname(file).toLowerCase()] ?? "application/octet-stream");
    response.setHeader("ETag", etag);
    response.setHeader("Cache-Control", "no-cache");
    if (request.headers["if-none-match"] === etag) {
      response.writeHead(304).end();
      return;
    }
    const range = request.headers.range;
    const ifRange = request.headers["if-range"];
    const partial = Boolean(range) && (!ifRange || ifRange === etag);
    const bounds = partial ? byteRange(range, size) : { start: 0, end: size - 1 };
    if (!bounds) {
      response.writeHead(416, { "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const length = size === 0 ? 0 : bounds.end - bounds.start + 1;
    response.setHeader("Content-Length", length);
    if (partial) response.setHeader("Content-Range", `bytes ${bounds.start}-${bounds.end}/${size}`);
    response.writeHead(partial ? 206 : 200);
    if (request.method === "HEAD" || length === 0) {
      response.end();
      return;
    }
    await pipeline(createReadStream(file, bounds), response);
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return { server, url: `http://127.0.0.1:${server.address().port}${base}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const pages = process.argv.includes("--pages");
  const { url } = await serve({ port: Number(process.env.PORT ?? 8080), pages });
  console.log(`RIDE with in-browser Dyalog${pages ? " (GitHub Pages simulation: no isolation headers)" : ""}: ${url}`);
  console.log("Loopback only. Press Ctrl+C to stop.");
}
