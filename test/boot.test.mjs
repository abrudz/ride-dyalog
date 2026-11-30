import { test } from "node:test";
import assert from "node:assert/strict";
import { createRuntime } from "../src/boot.mjs";

const assets = { distro: "https://example.test/disk/debian.erofs", disk: "https://example.test/disk/dyalog.ext4" };

function fakes({ support = { ok: true, problems: [] }, mountFails = false, connect } = {}) {
  const log = [];
  const exit = Promise.withResolvers();
  const vm = { name: "vm" };
  const sdk = {
    async checkSupport() { log.push("checkSupport"); return support; },
    async createKernel(options) {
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
      return { exited: exit.promise, recentOutput: () => "Dyalog terminal text" };
    },
    async connectRide(v, options) { log.push("connect"); guest.connectOptions = options; return connect ? connect() : { socket: true }; },
  };
  return { sdk, guest, log, vm, exit };
}

function runtime(f, extra = {}) {
  const statuses = [];
  const r = createRuntime({ sdk: f.sdk, guest: f.guest, assets, isolated: true, onStatus: (s) => statuses.push(s), ...extra });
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

test("boots the VM in a worker with the Debian image and the read-only interpreter disk", async () => {
  const f = fakes();
  const { r } = runtime(f);
  await r.start();
  assert.equal(f.sdk.options.distro, assets.distro);
  assert.equal(f.sdk.options.worker, true);
  assert.deepEqual(f.sdk.options.disks.map(({ kind, url, readOnly }) => ({ kind, url, readOnly })),
    [{ kind: "http", url: assets.disk, readOnly: true }]);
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
  assert.deepEqual(statuses.find((s) => s.state === "downloading"), { state: "downloading", loaded: 5, total: 10 });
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
  f.exit.resolve({ exitCode: 0 });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(statuses.at(-1).state, "exited");
  assert.match(statuses.at(-1).detail, /Dyalog terminal text/);
});
