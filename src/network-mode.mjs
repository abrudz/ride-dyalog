// Which Wisp server carries the guest's network connections, from the page's address:
// freewisp.org by default, ?wisp=<ws: or wss: URL> for another, ?wisp=off for none.
import { NET_OFF } from "./guest.mjs";

export const DEFAULT_WISP = "wss://wisp.freewisp.org/";

function label(servers) {
  const host = new URL(servers).hostname;
  return `Network via ${host === "wisp.freewisp.org" ? "freewisp.org" : host}`;
}

export function networkMode(search) {
  const wisp = new URLSearchParams(search).get("wisp");
  if (wisp === "off") return { servers: NET_OFF, label: "Network off" };
  let url;
  try {
    url = new URL(wisp ?? "");
  } catch {
    url = undefined;
  }
  const servers = url && ["ws:", "wss:"].includes(url.protocol) ? url.href : DEFAULT_WISP;
  return { servers, label: label(servers) };
}
