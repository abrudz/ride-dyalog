// A WebSocket-compatible class over a guest TCP connection to Dyalog's RIDE server.
//
// RIDE's browser mode exchanges one unframed RIDE payload per WebSocket message (the
// interpreter's own HTTP server frames them). Here the page talks to the RIDE server directly,
// so each send() becomes one RIDE frame and each inbound frame one message event.
//
// `connect` resolves to a stream pair { readable, writable, close() } such as unkernel's
// GuestSocket. It is called once per instance.
import { encodeFrame, FrameDecoder } from "./ride-frame.mjs";

const CONNECTING = 0;
const OPEN = 1;
const CLOSING = 2;
const CLOSED = 3;

const report = (error) => (globalThis.reportError ?? console.error)(error);

export function rideSocketClass(connect) {
  return class RideSocket extends EventTarget {
    static CONNECTING = CONNECTING;
    static OPEN = OPEN;
    static CLOSING = CLOSING;
    static CLOSED = CLOSED;
    CONNECTING = CONNECTING;
    OPEN = OPEN;
    CLOSING = CLOSING;
    CLOSED = CLOSED;

    onopen = null;
    onmessage = null;
    onerror = null;
    onclose = null;
    binaryType = "blob";
    bufferedAmount = 0;
    extensions = "";
    protocol = "";

    #state = CONNECTING;
    #socket;
    #writer;

    constructor(url = "") {
      super();
      this.url = String(url);
      Promise.resolve().then(connect).then((socket) => this.#open(socket), (error) => this.#fail(error));
    }

    get readyState() {
      return this.#state;
    }

    send(data) {
      if (this.#state === CONNECTING) throw new DOMException("WebSocket is still connecting", "InvalidStateError");
      if (this.#state !== OPEN) return;
      this.#writer.write(encodeFrame(String(data))).catch((error) => this.#fail(error));
    }

    close() {
      if (this.#state === CLOSING || this.#state === CLOSED) return;
      const socket = this.#socket;
      this.#state = CLOSING;
      socket?.close().catch(() => {});
      this.#closed(1000, "");
    }

    #open(socket) {
      if (this.#state !== CONNECTING) {
        socket.close().catch(() => {});
        return;
      }
      this.#socket = socket;
      this.#writer = socket.writable.getWriter();
      this.#state = OPEN;
      this.#emit(new Event("open"), "onopen");
      this.#pump();
    }

    async #pump() {
      const decoder = new FrameDecoder();
      try {
        for await (const chunk of this.#socket.readable) {
          for (const data of decoder.push(chunk)) {
            if (this.#state !== OPEN) return;
            this.#emit(new MessageEvent("message", { data }), "onmessage");
          }
        }
        if (this.#state === OPEN) this.#closed(1000, "");
      } catch (error) {
        this.#fail(error);
      }
    }

    #fail(error) {
      if (this.#state === CLOSED) return;
      const event = new Event("error");
      event.error = error;
      this.#emit(event, "onerror");
      this.#socket?.close().catch(() => {});
      this.#closed(1006, String(error?.message ?? error));
    }

    #closed(code, reason) {
      if (this.#state === CLOSED) return;
      this.#state = CLOSED;
      const event = new Event("close");
      Object.assign(event, { code, reason, wasClean: code === 1000 });
      this.#emit(event, "onclose");
    }

    // Handler exceptions are reported, as a browser does for event listeners, and never reach
    // the connection logic.
    #emit(event, handler) {
      this.dispatchEvent(event);
      try {
        this[handler]?.call(this, event);
      } catch (error) {
        report(error);
      }
    }
  };
}
