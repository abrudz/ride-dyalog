// The guest side of the runtime: the Dyalog disk, the interpreter process and its RIDE server.
// Works with any unkernel VM handle (Node or browser, inline or in a worker).

export const RIDE_PORT = 4502;
export const MOUNT = "/mnt";
export const LOG = "/tmp/dyalog.log";
// How long, in guest time, a detached interpreter waits for a restored snapshot to reattach.
const DETACH_MS = 120_000;
export const guestOptions = { cpus: 1, memoryMiB: 256 };

export async function mountInterpreter(vm) {
  const result = await vm.exec("mount", ["-o", "ro", "/dev/wdb", MOUNT], {
    user: "root", signal: AbortSignal.timeout(30_000),
  });
  if (result.exitCode !== 0) throw new Error(`Mounting the Dyalog disk failed: ${result.stderr.trim()}`);
}

// Dyalog needs a terminal on stdin, but drawing RIDE input on it is quadratic in the line length
// and stalls on long lines, so its terminal output goes to a log that is read only on failure.
// With `attach`, takes over the detached session a restored snapshot recorded instead.
export async function startInterpreter(vm, { attach, detachable = false } = {}) {
  const child = attach
    ? await vm.attach(attach, { replay: false, timeout: 30_000 })
    : await vm.spawn("/bin/sh", ["-c", `exec ${MOUNT}/dyalog >${LOG} 2>&1`], {
      term: "xterm", detachable, detachTimeout: DETACH_MS,
      env: {
        DYALOG: MOUNT, LD_LIBRARY_PATH: `${MOUNT}/lib`, ENABLE_CEF: "0",
        RIDE_INIT: `serve:127.0.0.1:${RIDE_PORT}`, RIDE_SPAWNED: "1",
      },
    });
  // Unread pty output stalls the guest program once the vsock window fills.
  child.output.pipeTo(new WritableStream()).catch(() => {});
  return { child, exited: child.ended };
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

export async function startupLog(vm) {
  try {
    const result = await vm.exec("tail", ["-c", "2000", LOG], { signal: AbortSignal.timeout(10_000) });
    return result.stdout.replace(/\x1b\[[0-9;?]*[A-Za-z]|\x1b[=>M]/g, "").trim();
  } catch {
    return "";
  }
}
