export const MAX_FRAME = 16 * 1024 * 1024;

export function encodeFrame(payload) {
  throw new Error("not implemented");
}

export class FrameDecoder {
  push(chunk) {
    throw new Error("not implemented");
  }

  get pending() {
    throw new Error("not implemented");
  }
}
