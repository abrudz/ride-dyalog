// Boots the guest in Node from local/ (see prepare-guest.sh), starts Dyalog, and evaluates 1+1
// over RIDE. Exits non-zero on any failure.
import { createKernel } from "unkernel/node";
import { fileURLToPath } from "node:url";
import { connectRide, guestOptions, mountInterpreter, startInterpreter } from "../src/guest.mjs";
import { RideSession } from "../src/ride-session.mjs";

const local = (name) => fileURLToPath(new URL(`../local/${name}`, import.meta.url));
const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
const deadline = setTimeout(() => { console.error(`smoke: timed out after ${elapsed()}`); process.exit(1); }, 300_000);

const vm = await createKernel({
  ...guestOptions, worker: false,
  distro: local("debian.erofs"),
  disks: [{ kind: "file", path: local("dyalog.ext4"), readOnly: true }],
});
let session;
let interpreter;
try {
  await mountInterpreter(vm);
  interpreter = await startInterpreter(vm);
  const { exited } = interpreter;
  session = new RideSession(await connectRide(vm, { exited }));
  const version = await session.ready;
  console.log(`smoke: Dyalog ${version} ready after ${elapsed()}`);
  const output = await session.execute("1+1");
  if (output.trim() !== "2") throw new Error(`1+1 gave ${JSON.stringify(output)}`);
  console.log(`smoke: 1+1 → 2 after ${elapsed()}`);
} catch (error) {
  console.error(`smoke: ${error.stack}\n${interpreter?.recentOutput() ?? ""}`);
  process.exitCode = 1;
} finally {
  await session?.close().catch(() => {});
  await vm.stop().catch(() => {});
  clearTimeout(deadline);
}
