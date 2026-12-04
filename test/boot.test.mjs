import { test } from "node:test";
import assert from "node:assert/strict";
import { createRuntime } from "../src/boot.mjs";

const assets = {
  distro: "https://example.test/disk/debian.erofs", disk: "https://example.test/disk/dyalog.ext4", dotnet: "https://example.test/disk/dotnet.erofs",
};

// The compiled kernel the fake SDK's loadKernelModule gives.
const kernelModule = { name: "kernel module" };

// The brotli kernel as the fake site serves it, and a stand-in for the brotli decoder that gives it
// back in capitals.
const compressedKernel = new TextEncoder().encode("kernel as brotli");
const decompress = (stream) => stream.pipeThrough(new TransformStream({
  transform: (chunk, controller) => controller.enqueue(new TextEncoder().encode(new TextDecoder().decode(chunk).toUpperCase())),
}));

function fakes({
  support = { ok: true, problems: [] }, mountFails = false, connect, restoreFails = false, attachFails = false, idle,
  kernelFails = false, kernelStatus = 200,
} = {}) {
  const log = [];
  const exit = Promise.withResolvers();
  const vm = { name: "vm", stopped: false, async stop() { this.stopped = true; log.push("stop"); } };
  const fetches = [];
  async function fetchImpl(url, init) {
    fetches.push(String(url));
    await Promise.resolve();
    if (kernelStatus !== 200) return new Response("missing", { status: kernelStatus });
    return new Response(compressedKernel, { headers: { "content-length": String(compressedKernel.length) } });
  }
  const sdk = {
    decodeSnapshot: (bytes) => bytes,
    bundledKernelUrl: new URL("https://example.test/rd/sdk/unkernel.wasm"),
    kernelLoads: [],
    async loadKernelModule(src, options = {}) {
      const load = { src, options };
      sdk.kernelLoads.push(load);
      if (src instanceof Response) {
        load.type = src.headers.get("content-type");
        load.text = await src.text();
      }
      if (kernelFails) throw new Error("kernel compile failed");
      return kernelModule;
    },
    async checkSupport() { log.push("checkSupport"); return support; },
    async createKernel(options) {
      if (options.restore) {
        log.push("restore");
        sdk.restoreOptions = options;
        if (restoreFails) throw new Error("snapshot does not match");
        return vm;
      }
      log.push("createKernel");
      sdk.options = options;
      options.onProgress?.({ stage: "download", what: "kernel", url: "k", loaded: 5, total: 10, done: false });
      options.onProgress?.({ stage: "start" });
      return vm;
    },
  };
  const guest = {
    guestOptions: { cpus: 1, memoryMiB: 256 },
    async mountInterpreter(v) { log.push("mount"); assert.equal(v, vm); if (mountFails) throw new Error("mount failed"); },
    async startInterpreter(v) {
      log.push("start");
      assert.equal(v, vm);
      return { pid: 42, exited: exit.promise };
    },
    async attachInterpreter(v) {
      log.push("attach");
      assert.equal(v, vm);
      if (attachFails) throw new Error("Dyalog is not running");
      return { pid: 42, exited: exit.promise };
    },
    async waitUntilIdle(v, pid, options) {
      log.push("idle");
      assert.equal(v, vm);
      guest.idleArgs = { pid, options };
      return idle?.();
    },
    async connectRide(v, options) { log.push("connect"); guest.connectOptions = options; return connect ? connect() : { socket: true }; },
  };
  return { sdk, guest, log, vm, exit, fetchImpl, fetches };
}

function runtime(f, extra = {}) {
  const statuses = [];
  const r = createRuntime({
    sdk: f.sdk, guest: f.guest, assets, isolated: true, fetchImpl: f.fetchImpl, decompress, onStatus: (s) => statuses.push(s), ...extra,
  });
  return { r, statuses };
}

test("reports an unsupported browser without creating a VM", async () => {
  const f = fakes({ support: { ok: false, problems: ["JSPI is not available"] } });
  const { r, statuses } = runtime(f);
  await assert.rejects(r.start());
  assert.ok(!f.log.includes("createKernel"));
  assert.equal(statuses.at(-1).state, "unsupported");
  assert.match(statuses.at(-1).detail, /JSPI/);
});

test("reports a page without cross-origin isolation as unsupported", async () => {
  const f = fakes();
  const { r, statuses } = runtime(f, { isolated: false });
  await assert.rejects(r.start());
  assert.ok(!f.log.includes("createKernel"));
  assert.equal(statuses.at(-1).state, "unsupported");
  assert.match(statuses.at(-1).detail, /isolat/);
});

test("boots the VM in a worker with the Debian image and the read-only interpreter and .NET disks", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await r.start();
  assert.equal(f.sdk.options.distro, assets.distro);
  assert.equal(f.sdk.options.worker, true);
  assert.deepEqual(f.sdk.options.disks.map(({ kind, url, readOnly }) => ({ kind, url, readOnly })),
    [{ kind: "http", url: assets.disk, readOnly: true }, { kind: "http", url: assets.dotnet, readOnly: true }]);
});

test("mounts the interpreter disk and then starts Dyalog", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await r.start();
  assert.deepEqual(f.log, ["checkSupport", "createKernel", "mount", "start"]);
});

test("reports download progress, booting and starting", async () => {
  const f = fakes();
  const { r, statuses } = runtime(f);
  await r.start();
  const states = statuses.map((s) => s.state);
  assert.ok(statuses.some((s) => s.state === "downloading" && s.loaded === 5 && s.total === 10), JSON.stringify(statuses));
  assert.ok(states.indexOf("booting") >= 0);
  assert.equal(states.at(-1), "starting");
});

test("starts only once however often it is asked", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await Promise.all([r.start(), r.start(), r.connect()]);
  assert.equal(f.log.filter((e) => e === "createKernel").length, 1);
});

test("connects RIDE to the running interpreter, stopping if the interpreter ends", async () => {
  const f = fakes();
  const { r } = runtime(f);
  assert.deepEqual(await r.connect(), { socket: true });
  assert.ok(f.guest.connectOptions.exited instanceof Promise);
});

test("connects to a cold-booted interpreter only once it is idle", async () => {
  const idle = Promise.withResolvers();
  const f = fakes({ idle: () => idle.promise });
  const { r } = runtime(f);
  const connecting = r.connect();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(!f.log.includes("connect"));
  idle.resolve();
  await connecting;
  assert.deepEqual(f.log.slice(f.log.indexOf("start")), ["start", "idle", "connect"]);
  assert.equal(f.guest.idleArgs.pid, 42);
});

test("fails the connection with the reason when a cold-booted interpreter does not become idle", async () => {
  const f = fakes({ idle: async () => { throw new Error("Dyalog did not become idle within 300000 ms"); } });
  const { r } = runtime(f, { exitNoticeMs: 10 });
  await assert.rejects(r.connect(), /did not become idle/);
  assert.ok(!f.log.includes("connect"));
});

test("reports Dyalog's exit, not the failed idle wait, when Dyalog ends while it starts", async () => {
  const f = fakes({ idle: async () => { throw new Error("Reading the interpreter's state failed"); } });
  const { r, statuses } = runtime(f);
  const connecting = r.connect().catch(() => statuses.push({ state: "connection failed" }));
  await new Promise((resolve) => setTimeout(resolve, 10));
  f.exit.resolve({ exitCode: 1, output: "Dyalog could not start" });
  await connecting;
  assert.deepEqual(statuses.slice(-2).map((s) => s.state), ["exited", "connection failed"]);
});

test("reports a failed start with its cause", async () => {
  const f = fakes({ mountFails: true });
  const { r, statuses } = runtime(f);
  await assert.rejects(r.start(), /mount failed/);
  assert.equal(statuses.at(-1).state, "failed");
  assert.match(statuses.at(-1).detail, /mount failed/);
});

test("reports the interpreter's exit with its last terminal output", async () => {
  const f = fakes();
  const { r, statuses } = runtime(f);
  await r.start();
  f.exit.resolve({ exitCode: 0, output: "Dyalog terminal text" });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(statuses.at(-1).state, "exited");
  assert.match(statuses.at(-1).detail, /code 0/);
  assert.match(statuses.at(-1).detail, /Dyalog terminal text/);
});

const warmAssets = { ...assets, snapshot: "https://example.test/disk/dyalog.snapshot.br" };
const snapshot = { disks: [] };

function warmRuntime(f, { load = async () => snapshot, ...extra } = {}) {
  const loads = [];
  const loadSnapshot = async (...args) => { loads.push(args); return load(); };
  return { ...runtime(f, { assets: warmAssets, loadSnapshot, ...extra }), loads };
}

test("restores the published snapshot and finds its interpreter instead of booting", async () => {
  const f = fakes();
  const { r, loads } = warmRuntime(f);
  await r.start();
  assert.deepEqual(f.log, ["checkSupport", "restore", "attach"]);
  assert.equal(f.sdk.restoreOptions.restore, snapshot);
  assert.equal(f.sdk.restoreOptions.worker, true);
  assert.equal(loads[0][0], warmAssets);
  assert.equal(loads[0][1].decodeSnapshot, f.sdk.decodeSnapshot);
  assert.equal(loads[0][1].decompress, decompress);
  assert.equal(loads[0][1].fetchImpl, f.fetchImpl);
});

test("connects to a restored interpreter without waiting for it to become idle", async () => {
  const f = fakes({ idle: () => new Promise(() => {}) });
  const { r } = warmRuntime(f);
  assert.deepEqual(await r.connect(), { socket: true });
  assert.ok(!f.log.includes("idle"));
});

test("reports resuming while it restores", async () => {
  const f = fakes();
  const { r, statuses } = warmRuntime(f);
  await r.start();
  assert.ok(statuses.some((s) => s.state === "resuming"));
  assert.equal(statuses.at(-1).state, "starting");
});

test("boots when no snapshot is published", async () => {
  const f = fakes();
  const { r } = warmRuntime(f, { load: async () => undefined });
  await r.start();
  assert.deepEqual(f.log, ["checkSupport", "createKernel", "mount", "start"]);
});

test("boots when the snapshot cannot be loaded", async () => {
  const f = fakes();
  const { r } = warmRuntime(f, { load: async () => { throw new Error("disk changed"); } });
  await r.start();
  assert.deepEqual(f.log, ["checkSupport", "createKernel", "mount", "start"]);
});

test("boots when the snapshot cannot be restored", async () => {
  const f = fakes({ restoreFails: true });
  const { r } = warmRuntime(f);
  await r.start();
  assert.deepEqual(f.log, ["checkSupport", "restore", "createKernel", "mount", "start"]);
});

test("stops a restored VM without a running interpreter, then boots", async () => {
  const f = fakes({ attachFails: true });
  const { r } = warmRuntime(f);
  await r.start();
  assert.deepEqual(f.log, ["checkSupport", "restore", "attach", "stop", "createKernel", "mount", "start"]);
});

test("fetches the kernel as brotli while the snapshot downloads", async () => {
  const f = fakes();
  let kernelAskedBeforeSnapshot;
  const { r } = warmRuntime(f, { load: async () => { kernelAskedBeforeSnapshot = [...f.fetches]; return snapshot; } });
  await r.start();
  assert.deepEqual(kernelAskedBeforeSnapshot, ["https://example.test/rd/sdk/unkernel.wasm.br"]);
});

test("compiles the kernel as it is decoded", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await r.start();
  assert.equal(f.sdk.kernelLoads.length, 1);
  assert.equal(f.sdk.kernelLoads[0].text, "KERNEL AS BROTLI");
  assert.equal(f.sdk.kernelLoads[0].type, "application/wasm");
  assert.equal(f.sdk.kernelLoads[0].options.smp, false);
});

test("gives a restored VM the compiled kernel", async () => {
  const f = fakes();
  const { r } = warmRuntime(f);
  await r.start();
  assert.equal(f.sdk.restoreOptions.kernel, kernelModule);
});

test("gives a cold-booted VM the compiled kernel", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await r.start();
  assert.equal(f.sdk.options.kernel, kernelModule);
  assert.equal(f.sdk.kernelLoads.length, 1);
});

test("leaves the kernel to the SDK when the brotli kernel is not served", async () => {
  const f = fakes({ kernelStatus: 404 });
  const { r } = runtime(f);
  await r.start();
  assert.equal(f.sdk.kernelLoads.length, 0);
  assert.ok(!("kernel" in f.sdk.options));
  assert.deepEqual(f.log, ["checkSupport", "createKernel", "mount", "start"]);
});

test("leaves the kernel to the SDK when compiling it early fails", async () => {
  const f = fakes({ kernelFails: true });
  const { r } = runtime(f);
  await r.start();
  assert.ok(!("kernel" in f.sdk.options));
  assert.deepEqual(f.log, ["checkSupport", "createKernel", "mount", "start"]);
});

test("reports the compressed kernel's download as the download of a cold boot", async () => {
  const f = fakes();
  const { r, statuses } = runtime(f);
  await r.start();
  const size = compressedKernel.length;
  assert.ok(statuses.some((s) => s.state === "downloading" && s.loaded === size && s.total === size), JSON.stringify(statuses));
});

test("does not report the kernel download while it resumes", async () => {
  const f = fakes();
  const { r, statuses } = warmRuntime(f);
  await r.start();
  assert.ok(!statuses.some((s) => s.state === "downloading"));
});

test("boots without fetching the snapshot when asked for a cold start", async () => {
  const f = fakes();
  const { r, loads } = warmRuntime(f, { cold: true });
  await r.start();
  assert.equal(loads.length, 0);
  assert.deepEqual(f.log, ["checkSupport", "createKernel", "mount", "start"]);
});

test("mounts the page's files folder in the VM on a cold boot", async () => {
  const f = fakes();
  const files = { name: "files" };
  const { r } = runtime(f, { files });
  await r.start();
  assert.equal(f.sdk.options.mounts["/home/user/files"], files);
});

test("mounts the page's files folder in the VM on a restore", async () => {
  const f = fakes();
  const files = { name: "files" };
  const { r } = warmRuntime(f, { files });
  await r.start();
  assert.equal(f.sdk.restoreOptions.mounts["/home/user/files"], files);
});

test("gives the VM the page's network device on a cold boot and on a restore", async () => {
  const net = { kind: "net", mac: "52:54:00:00:00:01", backend: { kind: "wisp", servers: "wss://w.example/" } };
  const cold = fakes();
  await runtime(cold, { net }).r.start();
  assert.equal(cold.sdk.options.net, net);
  const warm = fakes();
  await warmRuntime(warm, { net }).r.start();
  assert.equal(warm.sdk.restoreOptions.net, net);
});

test("mounts a file system in the running VM", async () => {
  const f = fakes();
  const mounted = [];
  f.vm.mount = async (path, fs) => { mounted.push([path, fs]); return { path }; };
  const { r } = runtime(f);
  const fs = { name: "local" };
  assert.deepEqual(await r.mount("/home/user/local/project", fs), { path: "/home/user/local/project" });
  assert.deepEqual(mounted, [["/home/user/local/project", fs]]);
});

test("sends an HTTP request to a server on the guest's loopback", async () => {
  const f = fakes();
  f.vm.fetch = async (url, init) => {
    f.log.push(`fetch ${url} ${init.method}`);
    return new Response("ok");
  };
  const { r } = runtime(f);
  await r.start();
  const response = await r.request(8080, "/Exec?x=1", { method: "POST" });
  assert.equal(await response.text(), "ok");
  assert.ok(f.log.includes("fetch http://localhost:8080/Exec?x=1 POST"), f.log.join(", "));
});

test("refuses an HTTP request for the guest before the VM has started, without starting it", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await assert.rejects(r.request(8080, "/", { method: "GET" }), (error) => error.code === "ECONNREFUSED");
  assert.ok(!f.log.includes("createKernel"));
});
