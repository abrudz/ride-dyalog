// Takes the warm-start snapshot after build.mjs. Boots dist/ over local HTTP as the page does
// (the snapshot records each disk by the URL it was read from; the page points those records at
// its own URLs), waits until Dyalog is idle at its prompt and saves the VM to
// dist/disk/dyalog.snapshot.br. No RIDE client connects first, so the page's RIDE is the
// interpreter's first client.
//
// Dyalog's first start creates its configuration in ~/.dyalog and builds the user command cache,
// which its session reports ("Rebuilding user command cache... done"). The snapshot is of a second
// start, which finds both, so a warm start's session does not report a rebuild it never does.
import { createKernel, encodeSnapshot, MemoryFs } from "unkernel/node";
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { serve } from "./serve.mjs";
import { FILES_MOUNT, guestOptions, mountInterpreter, NET_OFF, netSpec, startInterpreter, stopInterpreter, waitUntilIdle } from "./src/guest.mjs";
import { readManifest, writeManifest } from "./src/disk-publish.mjs";
import { SNAPSHOT_FILE } from "./src/snapshot.mjs";
import { compressBrotli } from "./src/brotli-compress.mjs";

const dist = fileURLToPath(new URL("dist/", import.meta.url));
const started = performance.now();
const seconds = () => ((performance.now() - started) / 1000).toFixed(1);
const { server, url } = await serve({ port: 0 });
let vm;
try {
  const images = await readManifest(dist);
  vm = await createKernel({
    ...guestOptions, worker: false,
    distro: url + images.distro,
    // The same disks, in the same order, as the page (boot.mjs).
    disks: [images.disk, images.dotnet].map((path) => ({ kind: "http", url: url + path, readOnly: true, prefetch: false })),
    // The page mounts the user's saved files here; the snapshot records an empty folder.
    mounts: { [FILES_MOUNT]: new MemoryFs() },
    // The page restores onto the same network device with the Wisp server it chooses.
    net: netSpec(NET_OFF),
  });
  await mountInterpreter(vm);
  // The first start's end, which comes after its wait, is not a failure.
  const idle = (interpreter) => {
    const ended = interpreter.exited.then((exit) => { throw new Error(`Dyalog ended while starting (${JSON.stringify(exit)})`); });
    ended.catch(() => {});
    return Promise.race([waitUntilIdle(vm, interpreter.pid), ended]);
  };
  const first = await startInterpreter(vm);
  await idle(first);
  const firstAfter = seconds();
  await stopInterpreter(vm, first);
  await idle(await startInterpreter(vm));
  const readyAfter = seconds();
  const snapshot = await vm.snapshot({ stop: true });
  vm = undefined;
  const bytes = await compressBrotli(encodeSnapshot(snapshot));
  await writeFile(`${dist}disk/${SNAPSHOT_FILE}`, bytes);
  await writeManifest(dist, { snapshot: `disk/${SNAPSHOT_FILE}` });
  console.log(`Snapshot of Dyalog's second start (first idle after ${firstAfter} s), idle after ${readyAfter} s: dist/disk/${SNAPSHOT_FILE} ` +
    `(${(bytes.length / 2 ** 20).toFixed(1)} MiB)`);
} catch (error) {
  console.error(`make-snapshot: ${error.stack}`);
  process.exitCode = 1;
} finally {
  await vm?.stop().catch(() => {});
  server.close();
}
