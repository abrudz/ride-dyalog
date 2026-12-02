// Boots the VM, starts Dyalog in it and hands out RIDE connections. Status changes go to
// onStatus as { state, ...details }: unsupported, resuming, downloading, booting, starting,
// exited, failed. The page decides when the interpreter counts as ready (RIDE's first prompt).
//
// With assets.snapshot, the VM is restored from a snapshot taken with Dyalog idle at its prompt
// (warm start); anything wrong with the snapshot falls back to a boot (cold start).
import * as defaultGuest from "./guest.mjs";
import { FILES_MOUNT } from "./guest.mjs";
import { loadSnapshot as defaultLoadSnapshot } from "./snapshot.mjs";

export function createRuntime({
  sdk, assets, files, net, guest = defaultGuest, isolated = globalThis.crossOriginIsolated, cold = false,
  loadSnapshot = defaultLoadSnapshot, onStatus = () => {},
}) {
  let started;

  // Restore requires the same disks as when the snapshot was taken, a file system for each mount
  // path it had (the working folder is the page's `files`), and the same network device (`net`).
  const createVm = (extra) => sdk.createKernel({
    ...guest.guestOptions,
    worker: true,
    distro: assets.distro,
    disks: [{ kind: "http", url: assets.disk, readOnly: true, prefetch: false }],
    mounts: { [FILES_MOUNT]: files },
    net,
    ...extra,
  });

  function running(vm, { exited }, warm) {
    exited.then(
      (exit) => onStatus({ state: "exited", detail: describeExit(exit) }),
      (error) => onStatus({ state: "failed", detail: error.message }),
    );
    onStatus({ state: "starting", warm });
    return { vm, exited };
  }

  async function resume() {
    let vm;
    try {
      onStatus({ state: "resuming" });
      const snapshot = await loadSnapshot(sdk.decodeSnapshot, assets);
      if (!snapshot) return undefined;
      vm = await createVm({ restore: snapshot, transferRestore: true });
      return running(vm, await guest.attachInterpreter(vm), true);
    } catch (error) {
      console.warn(`Warm start failed; booting instead: ${error.message}`);
      await vm?.stop().catch(() => {});
      return undefined;
    }
  }

  async function boot() {
    onStatus({ state: "booting" });
    try {
      const vm = await createVm({
        onProgress: (p) => onStatus(p.stage === "download"
          ? { state: "downloading", loaded: p.loaded, total: p.total }
          : { state: "booting" }),
      });
      await guest.mountInterpreter(vm);
      return running(vm, await guest.startInterpreter(vm), false);
    } catch (error) {
      onStatus({ state: "failed", detail: error.message });
      throw error;
    }
  }

  async function run() {
    const support = await sdk.checkSupport();
    const problems = support.ok ? [] : [...support.problems];
    // The VM's worker shares memory with the page, which browsers allow only when isolated.
    if (!isolated) problems.push("The page is not cross-origin isolated, so it cannot share memory with the VM.");
    if (problems.length) {
      const detail = problems.join("\n");
      onStatus({ state: "unsupported", detail });
      throw new Error(detail);
    }
    return (assets.snapshot && !cold && await resume()) || boot();
  }

  const start = () => (started ??= run());

  // On a cold start, Dyalog loads its session (SALT, user commands) before its RIDE server
  // answers, which takes tens of seconds under emulation.
  async function connect() {
    const { vm, exited } = await start();
    return guest.connectRide(vm, { exited, timeoutMs: 120_000 });
  }

  // A host file system mounted in the running VM (a folder on the user's disk).
  async function mount(path, fs) {
    const { vm } = await start();
    return vm.mount(path, fs);
  }

  return { start, connect, mount };
}

function describeExit({ exitCode, output }) {
  const status = exitCode === null ? "Dyalog ended." : `Dyalog exited with code ${exitCode}.`;
  return output ? `${status}\n\nDyalog's terminal output:\n${output}` : status;
}
