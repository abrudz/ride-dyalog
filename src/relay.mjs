// Answers the service worker's relayed requests (sw.js) for HTTP servers in this tab's guest. A
// request is accepted at once, so the service worker knows this tab takes them, then answered with
// the server's status, headers and body, or with { refused: true } when nothing in the guest
// listens on the port, so the service worker asks another tab.
//
// request(port, path, init) sends a request to the guest and resolves to the server's Response
// (boot.mjs); it rejects with code ECONNREFUSED when nothing listens on the port.
//
// nudge() is called at once and then every nudgeMs while any relayed request is pending. A Conga
// server in an APL thread of the session's interpreter (Jarvis) handles its network events only
// when the interpreter receives a RIDE message, so the page sends one (page.mjs).
export function serveRelay(container, request, { nudge = () => {}, nudgeMs = 100 } = {}) {
  let pending = 0;
  let timer;
  const begin = () => {
    if (pending++ > 0) return;
    nudge();
    timer = setInterval(nudge, nudgeMs);
  };
  const end = () => {
    if (--pending === 0) clearInterval(timer);
  };

  container.addEventListener("message", async (event) => {
    const { data } = event;
    const [reply] = event.ports;
    if (data?.type !== "rd-relay" || !reply) return;
    reply.postMessage({ accepted: true });
    begin();
    try {
      const response = await request(data.port, data.path, { method: data.method, headers: data.headers, body: data.body });
      const body = await response.arrayBuffer();
      reply.postMessage({ status: response.status, statusText: response.statusText, headers: [...response.headers], body }, [body]);
    } catch (error) {
      reply.postMessage(error?.code === "ECONNREFUSED" ? { refused: true } : { error: error?.message ?? String(error) });
    } finally {
      end();
    }
  });
  // Messages wait in a queue until the page starts taking them.
  container.startMessages();
}
