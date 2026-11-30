import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sdkModules } from "../src/sdk-files.mjs";

async function withSdk(files, run) {
  const root = await mkdtemp(join(tmpdir(), "ride-dyalog-sdk-"));
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), text);
  }
  try {
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("lists every module the browser entry imports, statically or dynamically, transitively", () => withSdk({
  "web.mjs": 'import { a } from "./_chunks/core.mjs";\nconst v = () => import("./_chunks/vk-host.mjs");',
  "_chunks/core.mjs": 'export const a = 1;\nconst t = () => import("./client.mjs");',
  "_chunks/client.mjs": 'import { a } from "./core.mjs";',
  "_chunks/vk-host.mjs": 'export * from "./core.mjs";',
  "_chunks/node.mjs": 'import "node:fs";',
  "node.mjs": 'import "./_chunks/node.mjs";',
}, async (root) => {
  assert.deepEqual(await sdkModules(root), ["_chunks/client.mjs", "_chunks/core.mjs", "_chunks/vk-host.mjs", "web.mjs"]);
}));

test("ignores bare and non-relative specifiers", () => withSdk({
  "web.mjs": 'import x from "some-package";\nimport y from "node:path";\nimport z from "./z.mjs";',
  "z.mjs": "export default 1;",
}, async (root) => {
  assert.deepEqual(await sdkModules(root), ["web.mjs", "z.mjs"]);
}));
