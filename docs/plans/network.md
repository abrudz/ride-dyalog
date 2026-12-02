# Plan: network access from the interpreter

## Context

The VM has no network, so `curl`, Conga, `HttpCommand` and `]get` fail. Browsers cannot open raw TCP connections, so the guest's connections must be carried by a proxy. The unkernel SDK's Wisp backend carries the guest's TCP connections over one WebSocket to a Wisp server, which opens the real connections; TLS stays end to end inside the guest.

## Decisions

- Default proxy: `wss://wisp.freewisp.org/`, a free public Wisp server run by an individual (limits: TCP to ports 22, 80, 443, 8080 and 8443, by hostname; 15 sessions and 50 GiB a day per IP address; 2 hours and 2 GiB per session; DNS through Cloudflare's family filter). On by default.
- `?wisp=wss://...` uses another server; `?wisp=off` turns networking off.
- The loading popup says "Network via freewisp.org" (or the chosen server's host, or "Network off").
- The interpreter starts through `mapl`, the package's launcher, so that `HttpCommand` (in the package's `Library/Conga`) is found by `]load` and `]get`, and the standard user configuration applies.

## Verified

- From inside the guest through `wss://wisp.freewisp.org/`: `curl https://api.github.com/zen` (200), HTTP from Perl (200), `HttpCommand.Get` over HTTPS and HTTP (`0 200`), port 4502 refused. The server accepts the site's origin.
- A snapshot taken with a network device whose Wisp server cannot be reached restores with the real server when the MAC address is the same, and its connections work. A restore without a network device is refused. The SDK opens the WebSocket only when the guest first connects, so visitors who never use the network never contact the proxy.

## Components

### Network device (`src/guest.mjs`, `src/boot.mjs`, `make-snapshot.mjs`)
- `netSpec(servers)`: `{ kind: "net", mac: NET_MAC, backend: { kind: "wisp", servers } }` with a fixed MAC address.
- `NET_OFF = "wss://wisp.invalid/"`: a server name that never resolves, for the snapshot build and `?wisp=off` (a loopback address would trigger the browser's local-network permission prompt).
- `make-snapshot.mjs` builds with `netSpec(NET_OFF)`; `createRuntime` takes `net` and passes it to both restore and cold boot.

### Choice of server (`src/network-mode.mjs`, `src/page.mjs`, `src/index-html.mjs`)
- `networkMode(search)` returns `{ servers, label }`: default freewisp.org, `?wisp=off`, or a `ws:`/`wss:` URL; anything else falls back to the default.
- The overlay shows `label` in a small line.

### Standard launcher (`prepare-guest.sh`, `src/guest.mjs`)
- The package includes `HttpCommand` 5.11.1 in `[DYALOG]/Library/Conga`, but SALT searches only `[DYALOG]/SALT` unless `mapl` has created `~/.dyalog/SALT.21.0.settings` (source folders `.:[DYALOG]/Library/Core:[DYALOG]/Library/Conga:[DYALOG]/SALT`). `mapl` also creates the user configuration files (`TRACE_ON_ERROR`, `WSPATH`, session log) and sets the language bar file and `AUTO_PW`.
- The disk image gains `mapl`, `dyalog.dcfg.template`, `dyalog.ver.dcfg.template` and `languagebar.json`; the launch runs `mapl` instead of the interpreter binary.

## Verification
- Unit tests: `networkMode`, `netSpec`, the runtime passing `net` on both paths, the overlay line.
- Browser check: a local Wisp server (test only) routes the guest's connections to the local test server; `?wisp=ws://127.0.0.1:<port>/` makes `curl` inside the guest fetch a page through it, and the overlay names the server.
- Unit test: the launch runs `mapl`. Smoke test: `]load HttpCommand` defines `HttpCommand` without a network.
- Existing checks pass.

## Documentation
README: networking on by default through freewisp.org, who runs it, what it sees, its limits, and `?wisp=`.
