// Boots the VM, starts Dyalog in it and hands out RIDE connections. Status changes go to
// onStatus as { state, ...details }: unsupported, downloading, booting, starting, exited, failed.
// The page decides when the interpreter counts as ready (RIDE's first prompt).
import * as defaultGuest from "./guest.mjs";

export function createRuntime({
  sdk, assets, guest = defaultGuest, isolated = globalThis.crossOriginIsolated, onStatus = () => {},
}) {
  let started;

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

    onStatus({ state: "booting" });
    let vm;
    try {
      vm = await sdk.createKernel({
        ...guest.guestOptions,
        worker: true,
        distro: assets.distro,
        disks: [{ kind: "http", url: assets.disk, readOnly: true, prefetch: false }],
        onProgress: (p) => onStatus(p.stage === "download"
          ? { state: "downloading", loaded: p.loaded, total: p.total }
          : { state: "booting" }),
      });
      await guest.mountInterpreter(vm);
      const { exited, recentOutput } = await guest.startInterpreter(vm);
      const withOutput = (text) => [text, recentOutput() && `Dyalog's terminal output:\n${recentOutput()}`].filter(Boolean).join("\n\n");
      exited.then(
        (exit) => onStatus({ state: "exited", detail: withOutput(describeExit(exit)) }),
        (error) => onStatus({ state: "failed", detail: withOutput(error.message) }),
      );
      onStatus({ state: "starting" });
      return { vm, exited };
    } catch (error) {
      onStatus({ state: "failed", detail: error.message });
      throw error;
    }
  }

  const start = () => (started ??= run());

  // Dyalog loads its session (SALT, user commands) before its RIDE server answers, which takes
  // tens of seconds on a cold boot under emulation.
  async function connect() {
    const { vm, exited } = await start();
    return guest.connectRide(vm, { exited, timeoutMs: 120_000 });
  }

  return { start, connect };
}

function describeExit(exit) {
  if (exit?.exitCode !== undefined && exit.exitCode !== null) return `Dyalog exited with code ${exit.exitCode}.`;
  if (exit?.signal) return `Dyalog ended by ${exit.signal}.`;
  return "Dyalog ended.";
}
