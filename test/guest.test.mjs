import { test } from "node:test";
import assert from "node:assert/strict";
import { connectRide, mountInterpreter, RIDE_PORT, startInterpreter } from "../src/guest.mjs";

function refused() {
  return Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
}

function fakeChild() {
  const ended = Promise.withResolvers();
  let output;
  return {
    pid: 42,
    output: new ReadableStream({ start(c) { output = c; ended.promise.then(() => c.close()); } }),
    emit: (text) => output.enqueue(new TextEncoder().encode(text)),
    ended: ended.promise,
    end: ended.resolve,
    closed: false,
    async close() { this.closed = true; ended.resolve({ signal: "SIGHUP" }); },
  };
}

function fakeVm({ exec, connect } = {}) {
  const calls = { exec: [], spawn: [], attach: [], connect: [] };
  const child = fakeChild();
  const vm = {
    calls,
    child,
    async exec(file, args, options) {
      calls.exec.push({ file, args, options });
      return exec ? exec(file, args, options) : { exitCode: 0, stdout: "", stderr: "" };
    },
    async spawn(file, args, options) {
      calls.spawn.push({ file, args, options });
      return child;
    },
    async attach(id, options) {
      calls.attach.push({ id, options });
      return child;
    },
    async connect(port, options) {
      calls.connect.push({ port, options });
      return connect(calls.connect.length);
    },
  };
  return vm;
}

test("mounts the interpreter disk read-only as root", async () => {
  const vm = fakeVm();
  await mountInterpreter(vm);
  const [{ file, args, options }] = vm.calls.exec;
  assert.equal(file, "mount");
  assert.deepEqual(args, ["-o", "ro", "/dev/wdb", "/mnt"]);
  assert.equal(options.user, "root");
});

test("reports a failed mount with the guest's error text", async () => {
  const vm = fakeVm({ exec: () => ({ exitCode: 32, stdout: "", stderr: "mount: wrong fs type" }) });
  await assert.rejects(mountInterpreter(vm), /wrong fs type/);
});

test("starts Dyalog serving RIDE on the guest loopback", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const [{ file, options }] = vm.calls.spawn;
  assert.equal(file, "/mnt/dyalog");
  assert.equal(options.env.RIDE_INIT, `serve:127.0.0.1:${RIDE_PORT}`);
  assert.equal(options.env.DYALOG, "/mnt");
  assert.equal(options.env.LD_LIBRARY_PATH, "/mnt/lib");
});

test("runs Dyalog on a terminal, without redirection, so that it echoes input to RIDE", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const [{ file, args, options }] = vm.calls.spawn;
  assert.ok(options.term);
  assert.notEqual(options.pty, false);
  assert.ok(![file, ...args].some((a) => /[<>]/.test(a)));
});

test("sets the session options desktop RIDE uses when it starts an interpreter", async () => {
  const vm = fakeVm();
  await startInterpreter(vm);
  const { env } = vm.calls.spawn[0].options;
  assert.deepEqual(
    { RIDE_SPAWNED: env.RIDE_SPAWNED, CLASSICMODE: env.CLASSICMODE, SINGLETRACE: env.SINGLETRACE, AUTOCOMPLETE_PREFIXSIZE: env.AUTOCOMPLETE_PREFIXSIZE, APLK0: env.APLK0 },
    { RIDE_SPAWNED: "1", CLASSICMODE: "1", SINGLETRACE: "1", AUTOCOMPLETE_PREFIXSIZE: "0", APLK0: "default" },
  );
});

test("starts a detachable session when asked to", async () => {
  const vm = fakeVm();
  await startInterpreter(vm, { detachable: true });
  assert.equal(vm.calls.spawn[0].options.detachable, true);
});

test("attaches to a detached session instead of starting a new interpreter", async () => {
  const vm = fakeVm();
  await startInterpreter(vm, { attach: "session-7" });
  assert.equal(vm.calls.spawn.length, 0);
  assert.equal(vm.calls.attach[0].id, "session-7");
});

test("reports when the interpreter process ends", async () => {
  const vm = fakeVm();
  const { exited } = await startInterpreter(vm);
  vm.child.end({ exitCode: 0 });
  assert.deepEqual(await exited, { exitCode: 0 });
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

test("keeps the end of the interpreter's terminal output, without escape sequences", async () => {
  const vm = fakeVm();
  const interpreter = await startInterpreter(vm);
  vm.child.emit("x".repeat(10_000));
  vm.child.emit("\x1b[?1049h\x1b[1;1HDyalog failed\x1b[0m\n");
  await new Promise((resolve) => setTimeout(resolve, 0));
  const text = interpreter.recentOutput();
  assert.ok(text.endsWith("Dyalog failed"));
  assert.ok(text.length <= 4096);
});
