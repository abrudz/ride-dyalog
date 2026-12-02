// A minimal Wisp v1 server for the browser check: TCP streams only, each connected to `route(host,
// port)`, so the guest's connections reach a local server whatever host name they use.
// Packets: type u8, stream id u32 LE, payload. CONNECT 1 (stream type u8, port u16 LE, host),
// DATA 2, CONTINUE 3 (buffer u32 LE), CLOSE 4 (reason u8).
import net from "node:net";
import { WebSocketServer } from "ws";

const BUFFER = 128;

export async function wispServer({ route }) {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  const connections = [];
  wss.on("connection", (ws) => {
    const streams = new Map();
    const send = (type, id, payload = Buffer.alloc(0)) => {
      const packet = Buffer.alloc(5 + payload.length);
      packet[0] = type;
      packet.writeUInt32LE(id, 1);
      payload.copy(packet, 5);
      ws.send(packet);
    };
    const grant = (id) => {
      const payload = Buffer.alloc(4);
      payload.writeUInt32LE(BUFFER);
      send(3, id, payload);
    };
    grant(0);
    ws.on("message", (data) => {
      const type = data[0];
      const id = data.readUInt32LE(1);
      const payload = data.subarray(5);
      if (type === 1) {
        const host = payload.subarray(3).toString();
        const port = payload.readUInt16LE(1);
        connections.push(`${host}:${port}`);
        const socket = net.connect(route(host, port));
        streams.set(id, socket);
        socket.on("data", (chunk) => send(2, id, chunk));
        socket.on("close", () => {
          if (streams.delete(id)) send(4, id, Buffer.from([0x02]));
        });
        socket.on("error", () => {});
      } else if (type === 2) {
        streams.get(id)?.write(payload);
        grant(id);
      } else if (type === 4) {
        streams.get(id)?.destroy();
        streams.delete(id);
      }
    });
    ws.on("close", () => {
      for (const socket of streams.values()) socket.destroy();
    });
  });
  await new Promise((resolve) => wss.once("listening", resolve));
  return { url: `ws://127.0.0.1:${wss.address().port}/`, connections, close: () => wss.close() };
}
