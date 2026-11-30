// The guest side of the runtime: the Dyalog disk, the interpreter process and its RIDE server.
// Works with any unkernel VM handle (Node or browser, inline or in a worker).

export const RIDE_PORT = 4502;
export const MOUNT = "/mnt";
const OUTPUT_KEPT = 4096;
// How long, in guest time, a detached interpreter waits for a restored snapshot to reattach.
const DETACH_MS = 120_000;
export const guestOptions = { cpus: 1, memoryMiB: 256 };

export async function mountInterpreter(vm) {
  const result = await vm.exec("mount", ["-o", "ro", "/dev/wdb", MOUNT], {
    user: "root", signal: AbortSignal.timeout(30_000),
  });
  if (result.exitCode !== 0) throw new Error(`Mounting the Dyalog disk failed: ${result.stderr.trim()}`);
}

// Dyalog echoes input lines to RIDE (output type 14) only when its standard input and error are
// a terminal, so it runs on a pty with nothing redirected. With a terminal on stdin it also caps
// input lines (about 830 characters) and reports longer ones in an INPUT LIMIT dialog.
// The environment matches what desktop RIDE sets when it starts an interpreter.
// With `attach`, takes over the detached session a restored snapshot recorded instead.
export async function startInterpreter(vm, { attach, detachable = false } = {}) {
  const child = attach
    ? await vm.attach(attach, { replay: false, timeout: 30_000 })
    : await vm.spawn(`${MOUNT}/dyalog`, [], {
      term: "xterm", detachable, detachTimeout: DETACH_MS,
      env: {
        DYALOG: MOUNT, LD_LIBRARY_PATH: `${MOUNT}/lib`, ENABLE_CEF: "0",
        RIDE_INIT: `serve:127.0.0.1:${RIDE_PORT}`, RIDE_SPAWNED: "1",
        CLASSICMODE: "1", SINGLETRACE: "1", AUTOCOMPLETE_PREFIXSIZE: "0", APLK0: "default",
      },
    });
  // The pty output must be read, or the guest program stalls once the vsock window fills. The
  // end of it is kept to explain an interpreter that exits.
  let kept = new Uint8Array(0);
  child.output.pipeTo(new WritableStream({
    write(chunk) {
      const joined = new Uint8Array(kept.length + chunk.length);
      joined.set(kept);
      joined.set(chunk, kept.length);
      kept = joined.subarray(Math.max(0, joined.length - OUTPUT_KEPT));
    },
  })).catch(() => {});
  const recentOutput = () => new TextDecoder().decode(kept)
    .replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>M]/g, "").replace(/\r/g, "").trim();
  return { child, exited: child.ended, recentOutput };
}

// The RIDE server starts listening some time after the process starts; until then connections
// are refused. `exited` stops the wait early when the interpreter dies first.
export async function connectRide(vm, { exited, timeoutMs = 30_000, retryMs = 100 } = {}) {
  const deadline = performance.now() + timeoutMs;
  const ended = exited?.then((exit) => {
    throw new Error(`Dyalog ended before its RIDE server accepted a connection (${JSON.stringify(exit)})`);
  });
  ended?.catch(() => {});
  const orEnded = (promise) => (ended ? Promise.race([ended, promise]) : promise);
  for (;;) {
    const attempt = vm.connect(RIDE_PORT, { timeout: Math.max(1, deadline - performance.now()) });
    try {
      return await orEnded(attempt);
    } catch (error) {
      attempt.then((socket) => socket.close(), () => {});
      if (error.code !== "ECONNREFUSED" || performance.now() >= deadline) throw error;
      await orEnded(new Promise((resolve) => setTimeout(resolve, retryMs)));
    }
  }
}
