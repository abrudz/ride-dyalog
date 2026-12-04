import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { attachInterpreter, connectRide, FILES_MOUNT, mountInterpreter, NET_OFF, netSpec, RIDE_PORT, startInterpreter, stopInterpreter, waitUntilIdle } from "../src/guest.mjs";

function refused() {
  return Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
}

// Runs a guest's shell command on the host, against a /proc of `processes` (process id to name).
function hostShell(script, processes) {
  const proc = mkdtempSync(join(tmpdir(), "ride-dyalog-proc-"));
  try {
    for (const [pid, name] of Object.entries(processes)) {
      mkdirSync(join(proc, pid));
      writeFileSync(join(proc, pid, "comm"), `${name}\n`);
    }
    const result = spawnSync("sh", ["-c", script.replaceAll("/proc", proc)], { encoding: "utf8" });
    return { exitCode: result.status, stdout: result.stdout, stderr: result.stderr };
  } finally {
    rmSync(proc, { recursive: true, force: true });
  }
}

// A guest that answers exec() per program. A shell command other than the exit watcher runs on the
// host against a /proc holding an init, a shell and, from `processes` in turn, Dyalog's process id
// ("" for none); the exit watcher resolves when the test calls vm.endInterpreter(output).
function fakeVm({ exec, connect, processes = ["42"] } = {}) {
  const calls = { exec: [], connect: [] };
  const watcher = Promise.withResolvers();
  let lookups = 0;
  const vm = {
    calls,
    endInterpreter: (stdout) => watcher.resolve({ exitCode: 0, stdout, stderr: "" }),
    async exec(file, args, options) {
      calls.exec.push({ file, args, options });
      if (exec) return exec(file, args, options);
      if (file === "sh" && /kill -0/.test(args.join(" "))) return watcher.promise;
      if (file === "sh") {
        const pid = processes[Math.min(lookups++, processes.length - 1)];
        return hostShell(args.at(-1), { 1: "init", 7: "sh", ...(pid && { [pid]: "dyalog" }) });
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    async connect(port, options) {
      calls.connect.push({ port, options });
      return connect(calls.connect.length);
    },
  };
  return vm;
}

const launch = (vm) => vm.calls.exec.find((c) => c.file === "setsid");

test("mounts the interpreter disk read-only as root", async () => {
  const vm = fakeVm();
  await mountInterpreter(vm);
  const [{ file, args, options }] = vm.calls.exec;
  assert.equal(file, "mount");
  assert.deepEqual(args, ["-o", "ro", "/dev/wdb", "/mnt"]);
  assert.equal(options.user, "root");
});

test("mounts the .NET disk, an erofs image, read-only as root at /mnt/dotnet, after the interpreter disk", async () => {
  const vm = fakeVm();
  await mountInterpreter(vm);
  const mounts = vm.calls.exec.filter(({ file }) => file === "mount");
  assert.deepEqual(mounts.map(({ args }) => args), [["-o", "ro", "/dev/wdb", "/mnt"], ["-t", "erofs", "-o", "ro", "/dev/wdc", "/mnt/dotnet"]]);
  assert.equal(mounts[1].options.user, "root");
});

test("reports a failed mount with the guest's error text", async () => {
  const vm = fakeVm({ exec: () => ({ exitCode: 32, stdout: "", stderr: "mount: wrong fs type" }) });
  await assert.rejects(mountInterpreter(vm), /wrong fs type/);
});

test("starts Dyalog serving RIDE on the guest loopback", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const { args, options } = launch(vm);
  assert.match(args.join(" "), /\/mnt\/mapl/);
  assert.equal(options.env.RIDE_INIT, `serve:127.0.0.1:${RIDE_PORT}`);
  assert.equal(options.env.DYALOG, "/mnt");
  assert.equal(options.env.LD_LIBRARY_PATH, "/mnt/lib");
});

test("starts Dyalog with the .NET runtime of the .NET disk, without ICU", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const { env } = launch(vm).options;
  assert.equal(env.DOTNET_ROOT, "/mnt/dotnet");
  assert.equal(env.DOTNET_SYSTEM_GLOBALIZATION_INVARIANT, "1");
});

test("runs Dyalog on a terminal of its own, outside the SDK's terminal sessions", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const { args } = launch(vm);
  assert.equal(args[0], "-f");
  assert.match(args.join(" "), /script\b.*\/mnt\/mapl/);
});

test("starts Dyalog in the user's files folder", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  assert.equal(FILES_MOUNT, "/home/user/files");
  assert.equal(launch(vm).options.cwd, FILES_MOUNT);
});

test("starts Dyalog through the package's launcher, which sets up SALT's folders and the user configuration", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const command = launch(vm).args.join(" ");
  assert.match(command, /exec \/mnt\/mapl\b/);
  assert.doesNotMatch(command, /exec \/mnt\/dyalog\b/);
});

test("sets the session options desktop RIDE uses when it starts an interpreter", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const { env } = launch(vm).options;
  assert.deepEqual(
    { RIDE_SPAWNED: env.RIDE_SPAWNED, CLASSICMODE: env.CLASSICMODE, SINGLETRACE: env.SINGLETRACE, AUTOCOMPLETE_PREFIXSIZE: env.AUTOCOMPLETE_PREFIXSIZE, APLK0: env.APLK0 },
    { RIDE_SPAWNED: "1", CLASSICMODE: "1", SINGLETRACE: "1", AUTOCOMPLETE_PREFIXSIZE: "0", APLK0: "default" },
  );
});

test("reports a failed launch with the guest's error text", async () => {
  const vm = fakeVm({ exec: (file) => (file === "setsid" ? { exitCode: 1, stdout: "", stderr: "setsid: failed" } : { exitCode: 0, stdout: "", stderr: "" }) });
  await assert.rejects(startInterpreter(vm), /setsid: failed/);
});

test("waits for the interpreter process to appear and reports its process id", async () => {
  const vm = fakeVm({ processes: ["", "", "77"] });
  const { pid } = await startInterpreter(vm, { retryMs: 1 });
  assert.equal(pid, 77);
});

test("finds the running interpreter after a restore without starting another", async () => {
  const vm = fakeVm();
  const { pid } = await attachInterpreter(vm);
  assert.equal(pid, 42);
  assert.equal(launch(vm), undefined);
});

test("finds the interpreter by its name alone, with the shell's builtins", async () => {
  const exec = (file, args) => {
    if (file !== "sh") return { exitCode: 127, stdout: "", stderr: `${file}: not found` };
    if (/kill -0/.test(args.at(-1))) return new Promise(() => {});
    return hostShell(args.at(-1), { 1: "init", 30: "dyalogrt", 31: "xdyalog", 42: "dyalog" });
  };
  const vm = fakeVm({ exec });
  const { pid } = await attachInterpreter(vm, { retryMs: 1, timeoutMs: 200 });
  assert.equal(pid, 42);
});

test("reports that no interpreter is running after the deadline", async () => {
  const vm = fakeVm({ processes: [""] });
  await assert.rejects(attachInterpreter(vm, { retryMs: 1, timeoutMs: 20 }), /not running/);
});

test("reports the interpreter's exit status and the end of its terminal output", async () => {
  const vm = fakeVm();
  const { exited } = await startInterpreter(vm);
  vm.endInterpreter("\x1b[?1049h\x1b[1;1HDyalog failed\x1b[0m\r\n[exit 3]\n");
  assert.deepEqual(await exited, { exitCode: 3, output: "Dyalog failed" });
});

test("stops the interpreter without letting it save anything, and waits for its end", async () => {
  const vm = fakeVm();
  const interpreter = await startInterpreter(vm);
  let ended = false;
  const stopping = stopInterpreter(vm, interpreter).then((exit) => { ended = true; return exit; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const kill = vm.calls.exec.find((c) => c.file === "kill");
  assert.deepEqual(kill?.args, ["-KILL", "42"]);
  assert.equal(ended, false);
  vm.endInterpreter("[exit 137]\n");
  assert.deepEqual(await stopping, { exitCode: 137, output: "" });
});

test("connects to the RIDE port once the server accepts", async () => {
  const socket = {};
  const vm = fakeVm({ connect: (n) => { if (n < 3) throw refused(); return socket; } });
  assert.equal(await connectRide(vm, { retryMs: 1 }), socket);
  assert.equal(vm.calls.connect.length, 3);
  assert.ok(vm.calls.connect.every((c) => c.port === RIDE_PORT));
});

test("gives up connecting after the deadline", async () => {
  const vm = fakeVm({ connect: () => { throw refused(); } });
  await assert.rejects(connectRide(vm, { retryMs: 1, timeoutMs: 30 }), { code: "ECONNREFUSED" });
});

test("stops connecting when the interpreter has ended", async () => {
  const vm = fakeVm({ connect: () => { throw refused(); } });
  const exited = Promise.resolve({ exitCode: 1 });
  await assert.rejects(connectRide(vm, { retryMs: 1, timeoutMs: 10_000, exited }), /ended/);
});

test("does not retry connection errors other than a refusal", async () => {
  const vm = fakeVm({ connect: () => { throw Object.assign(new Error("reset"), { code: "ECONNRESET" }); } });
  await assert.rejects(connectRide(vm, { retryMs: 1 }), { code: "ECONNRESET" });
  assert.equal(vm.calls.connect.length, 1);
});

// /proc/<pid>/stat and /proc/net/tcp as the guest reports them, for a process in `state` that has
// used `ticks` of CPU time, with or without a listener on the RIDE port.
function procSample(state, ticks, listening) {
  const stat = `42 (dyalog) ${state} 1 42 42 34816 42 4194560 100 0 0 0 ${ticks} 0 0 0 20 0 1 0 5 0 0`;
  const listener = listening ? "   1: 0100007F:1196 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 1 1 0 100 0 0 10 0" : "";
  return `${stat}\n  sl  local_address rem_address   st\n${listener}\n`;
}

function sampledVm(samples) {
  let i = 0;
  return fakeVm({ exec: () => ({ exitCode: 0, stdout: samples[Math.min(i++, samples.length - 1)], stderr: "" }) });
}

test("waits until the interpreter listens for RIDE and its CPU time stops advancing", async () => {
  const vm = sampledVm([
    procSample("R", 100, false), procSample("R", 200, true), procSample("S", 300, true),
    procSample("S", 300, true), procSample("S", 301, true), procSample("S", 301, true),
  ]);
  await waitUntilIdle(vm, 42, { intervalMs: 1, quietSamples: 3 });
  assert.equal(vm.calls.exec.length, 6);
  assert.match(vm.calls.exec[0].args.join(" "), /\/proc\/42\/stat/);
});

test("does not count an interpreter waiting for its disk as idle", async () => {
  const vm = sampledVm([
    procSample("D", 300, true), procSample("D", 300, true), procSample("D", 300, true),
    procSample("S", 300, true), procSample("S", 300, true), procSample("S", 300, true),
  ]);
  await waitUntilIdle(vm, 42, { intervalMs: 1, quietSamples: 3 });
  assert.equal(vm.calls.exec.length, 6);
});

test("does not count an interpreter without a RIDE listener as idle", async () => {
  const vm = sampledVm([
    procSample("S", 300, false), procSample("S", 300, false), procSample("S", 300, false),
    procSample("S", 300, true), procSample("S", 300, true), procSample("S", 300, true),
  ]);
  await waitUntilIdle(vm, 42, { intervalMs: 1, quietSamples: 3 });
  assert.equal(vm.calls.exec.length, 6);
});

test("gives up waiting for an idle interpreter after the deadline", async () => {
  let ticks = 0;
  const vm = fakeVm({ exec: () => ({ exitCode: 0, stdout: procSample("R", ticks += 100, true), stderr: "" }) });
  await assert.rejects(waitUntilIdle(vm, 42, { intervalMs: 1, quietSamples: 3, timeoutMs: 30 }), /idle/);
});

test("describes a network device with a fixed MAC address and the given Wisp server", () => {
  const spec = netSpec("wss://wisp.example.org/");
  assert.deepEqual(spec.backend, { kind: "wisp", servers: "wss://wisp.example.org/" });
  assert.equal(spec.kind, "net");
  assert.match(spec.mac, /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/);
  assert.equal(netSpec("wss://other.example/").mac, spec.mac);
});

test("turns networking off with a Wisp server name that never resolves", () => {
  assert.match(new URL(NET_OFF).hostname, /\.invalid$/);
});
