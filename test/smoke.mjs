// Boots the guest in Node from local/ (see prepare-guest.sh), starts Dyalog, evaluates 1+1 over
// RIDE and loads HttpCommand. Exits non-zero on any failure.
import { createKernel, MemoryFs } from "unkernel/node";
import { fileURLToPath } from "node:url";
import { connectRide, FILES_MOUNT, guestOptions, mountInterpreter, startInterpreter } from "../src/guest.mjs";
import { RideSession } from "../src/ride-session.mjs";

const local = (name) => fileURLToPath(new URL(`../local/${name}`, import.meta.url));
const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
const deadline = setTimeout(() => { console.error(`smoke: timed out after ${elapsed()}`); process.exit(1); }, 300_000);

const vm = await createKernel({
  ...guestOptions, worker: false,
  distro: local("debian.erofs"),
  disks: ["dyalog.ext4", "dotnet.erofs"].map((name) => ({ kind: "file", path: local(name), readOnly: true })),
  mounts: { [FILES_MOUNT]: new MemoryFs() },
});
let session;
try {
  await mountInterpreter(vm);
  const { exited } = await startInterpreter(vm);
  session = new RideSession(await connectRide(vm, { exited }));
  const version = await session.ready;
  console.log(`smoke: Dyalog ${version} ready after ${elapsed()}`);
  const output = await session.execute("1+1");
  if (output.trim() !== "2") throw new Error(`1+1 gave ${JSON.stringify(output)}`);
  console.log(`smoke: 1+1 → 2 after ${elapsed()}`);
  // HttpCommand ships in the package's Library/Conga, which SALT searches when started by mapl.
  await session.execute("]load HttpCommand");
  const http = (await session.execute("2⊃HttpCommand.Version")).trim();
  if (!/^5\./.test(http)) throw new Error(`]load HttpCommand gave version ${JSON.stringify(http)}`);
  console.log(`smoke: HttpCommand ${http} loaded after ${elapsed()}`);
} catch (error) {
  console.error(`smoke: ${error.stack}`);
  process.exitCode = 1;
} finally {
  await session?.close().catch(() => {});
  await vm.stop().catch(() => {});
  clearTimeout(deadline);
}
