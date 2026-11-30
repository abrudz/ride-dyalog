export const RIDE_PORT = 4502;
export const MOUNT = "/mnt";
export const LOG = "/tmp/dyalog.log";
export const guestOptions = { cpus: 1, memoryMiB: 256 };

export async function mountInterpreter(vm) {
  throw new Error("not implemented");
}

export async function startInterpreter(vm, options = {}) {
  throw new Error("not implemented");
}

export async function connectRide(vm, options = {}) {
  throw new Error("not implemented");
}

export async function startupLog(vm) {
  throw new Error("not implemented");
}
