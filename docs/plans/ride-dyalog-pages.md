# Plan: RIDE + in-browser Dyalog on GitHub Pages (abrudz/ride-dyalog)

## Context

`lstefano71/TryAPL@feature/browser-runtime` (demo/) proves that Dyalog 21.0 (aarch64 .deb) runs
in the browser inside unkernel (Linux-in-wasm), with the page talking RIDE protocol v2 to the
interpreter over unkernel's vsock loopback (`vm.connect(4502)`), and a VM snapshot giving a
~2-6 s warm start on GitHub Pages. Its frontend is the TryAPL session UI with a hand-written
RIDE client that auto-closes editor/tracer windows.

Goal: the same runtime, but with the real RIDE (dyalog/ride, MIT) as the frontend, giving the
full IDE (session, editor, tracer, workspace explorer, language bar) as a static site at
`https://abrudz.github.io/ride-dyalog/`. The target repo is currently empty.

Frontend source: tauride's browser bundle, pinned in `ride.ref` (`docs/plans/tauride.md`). It
supersedes the dyalog/ride checkout and build steps below; the connection design is unchanged.

## Key findings that shape the design

- RIDE already has a browser ("zero-footprint") mode. When `nodeRequire` is undefined,
  `src/init.js:192-207` opens `new WebSocket(location.host)` and exchanges one unframed RIDE
  payload per WebSocket message; `D.send`/`D.recv` are the only transport interface. No
  connection dialog is shown; `new D.IDE()` goes straight to the session.
- unkernel's `vm.connect(port)` gives a `{readable, writable, close}` byte stream to a guest
  TCP listener. Dyalog started with `RIDE_INIT=serve:127.0.0.1:4502` speaks framed RIDE
  (4-byte BE length + `RIDE` + payload).
- So RIDE can run unmodified if the page defines a `WebSocket` replacement before RIDE's
  scripts load: it boots the VM, connects to 4502, and translates frames <-> messages.
  No fork or patch of RIDE source; only build-time edits to `index.html` (CSP, extra script
  tags, asset paths).

## Repository layout (abrudz/ride-dyalog)

```
package.json            unkernel (pinned, same release as the Debian image), playwright-core (dev)
ride.ref                pinned dyalog/ride tag or commit
prepare-guest.sh        adapted from TryAPL demo/prepare-guest.sh
build.mjs               assemble dist/ (RIDE static files + shim + SDK + disks)
make-snapshot.mjs       adapted from TryAPL demo/make-snapshot.mjs
serve.mjs               local server with COOP/COEP/Range; --pages mode without headers
sw.js, sw-register.js   cross-origin-isolation service worker (from TryAPL)
src/
  boot.mjs              boot UI overlay, support checks, snapshot/cold-boot orchestration
  guest.mjs             start Dyalog + connect RIDE (from TryAPL demo/src/guest.mjs)
  snapshot.mjs          fetch/decode/rebase snapshot (from TryAPL demo/src/snapshot.mjs)
  ws-shim.mjs           WebSocket-compatible class over vm.connect() with RIDE framing
test/                   node:test unit tests + Playwright browser check
.github/workflows/pages.yml
README.md, THIRD-PARTY notices
```

TryAPL's demo files are copied and adapted where they fit.

## Components

### 1. Guest image (`prepare-guest.sh`)
Reuse TryAPL's script: download the unkernel release `debian.erofs` and the Dyalog
`linux_64_21.0.*_unicode.aarch64.deb`, verify SHA-256, extract the interpreter subset into a
reproducible ext4 (`mke2fs -d`, fixed UUID/time, debugfs normalise). Keep `conga` libs (RIDE
needs them), `SALT`, `StartupSession`, `Library`, `ws/*.dws`. Consider adding `help` and the
`ws` samples only if size allows (Pages limit 100 MB/file, 1 GB/site).

### 2. Guest launch (`src/guest.mjs`)
Mount `/dev/wdb` read-only at `/mnt`. Dyalog echoes input to RIDE only when its standard input
and error are a terminal, so it runs unredirected on a pty owned by `script` inside the guest,
detached from the SDK's terminal sessions with `setsid` (a snapshot restore then needs no terminal
reattach, which would leave Dyalog's prompt in its input line). Environment: `DYALOG`,
`LD_LIBRARY_PATH`, `ENABLE_CEF=0`, `RIDE_INIT=serve:127.0.0.1:4502` and the variables desktop RIDE
sets (`RIDE_SPAWNED`, `CLASSICMODE`, `SINGLETRACE`, `AUTOCOMPLETE_PREFIXSIZE`, `APLK0`). The host
finds the process with `pidof`, watches for its exit, and connects with a retry loop on
`ECONNREFUSED`. A terminal on standard input caps input lines at about 830 characters; Dyalog
reports longer lines in an INPUT LIMIT dialog.

### 3. WebSocket shim (`src/ws-shim.mjs`)
A class `RideSocket` installed as `window.WebSocket` before RIDE's scripts:
- constructor ignores the URL, sets `readyState = 0`, subscribes to the boot promise.
- on VM + `vm.connect` ready: `readyState = 1`, call `onopen`; then pump `readable`, decode
  frames (port of TryAPL `readRide`, 16 MiB cap) and dispatch `onmessage({data: string})`.
- `send(str)`: frame (len + `RIDE` + UTF-8) and write to `writable`.
- stream end / VM exit: `readyState = 3`, `onclose`, and show the "Interpreter exited.
  Restart" overlay (RIDE's browser branch ignores close).
- The shim only installs when the page is served by this build, so RIDE stays generic.

### 4. Boot orchestration (`src/boot.mjs`)
Port of TryAPL `runtime.mjs` start path only (RIDE handles everything after connect):
`checkSupport()` + `crossOriginIsolated` + JSPI check, progress overlay over RIDE's splash
(downloading / booting / starting Dyalog), warm start from `disk/dyalog.snapshot.gz` with
`createKernel({restore, transferRestore: true})` + locate the interpreter, fallback to cold boot, `?cold`
query to force it. VM options: `{worker: true, cpus: 1, memoryMiB: 256}` (raise if RIDE
workloads need it; snapshot excludes free pages).

### 5. Build (`build.mjs`)
1. Shallow-clone dyalog/ride at `ride.ref`, `npm ci`, `npm run css`, `node mk` (writes
   `_/version.js`).
2. Copy the static subset into `dist/`: `index.html`, `src/`, `lib/`, `style/`, `_/`,
   favicons, `D.png`, and from `node_modules`: `jquery/dist`, `toastr/build`,
   `monaco-editor/min` (skip `dev`, `esm`, `min-maps`).
3. Transform `dist/index.html`: replace CSP with one allowing `'wasm-unsafe-eval'`,
   `worker-src 'self' blob:`; insert `sw-register.js` and the module shim before RIDE's
   scripts; add the boot overlay markup; set a title.
4. Copy the unkernel SDK's browser modules and `unkernel.wasm` to `dist/rd/sdk/`. Publish the
   guest disks under `dist/disk/<content digest>/`, listed in `dist/disk/manifest.json`, so an
   unchanged image keeps its URL across deployments; the service worker gives those paths the
   digest as ETag, because GitHub Pages renews ETags on every deployment.
   Write `.nojekyll` (Pages otherwise drops `_chunks/` and `_/`).
5. Generate third-party notices (RIDE `generate-licenses.js` output + unkernel licences +
   Dyalog `LICENSE`).

Then `make-snapshot.mjs` boots `dist/` in Node, waits until Dyalog is idle (RIDE port listening,
process sleeping, CPU time no longer advancing) without connecting a RIDE client,
`vm.snapshot({stop: true})`, writes `dist/disk/dyalog.snapshot.gz`.

### 6. Deployment (`.github/workflows/pages.yml`)
On push to `main` and `workflow_dispatch`: Node 24, `npm ci`, `prepare-guest.sh`, `npm test`,
`npm run build`, `actions/upload-pages-artifact`, `actions/deploy-pages`. Repo settings: Pages
source "GitHub Actions". No binaries committed; everything is fetched on the runner.

## unkernel constraints carried over from TryAPL
- The SDK version in `package.json` and the unkernel release the Debian image comes from are the
  same release (`test/versions.test.mjs`); upgrades move both together.
- Snapshots carry each HTTP disk's URL + size + ETag. Build the snapshot by booting `dist/` over
  local HTTP, and rebase disk records to the live origin at restore (TryAPL `snapshot.mjs`
  `rebase()`); fall back to cold boot on any mismatch.
- Live vsock/TCP connections do not survive a restore: no RIDE client is connected when the
  snapshot is taken, and the page connects after the restore.
- Disks need Range support with stable ETags; github.io works in TryAPL's deployment.
- One CPU does not strictly need cross-origin isolation, but keep TryAPL's service worker so
  SharedArrayBuffer transport is available and behaviour matches the proven deployment.

## Known RIDE-in-browser gaps to handle or document
- No floating windows, no "New Session"/"Connect" (Electron-only); preferences in localStorage.
- Two unguarded `D.el.getCurrentWindow()` calls in `src/ed.js:467,491` (floating-editor
  paths): verify they cannot run in browser mode; if they can, guard via a tiny runtime stub
  in the shim rather than patching RIDE.
- Browser `D.send` lacks Electron's `promptType` gating; zero-footprint mode already lives
  with this.
- Input lines over about 830 characters raise Dyalog's INPUT LIMIT dialog (terminal input limit).
- `)SAVE` is lost on reload (in-memory overlay). Follow-up: OPFS persistent disk.
- Browser support: Chromium-based and current Firefox (JSPI + cross-origin isolation).

## Delivery order (per CLAUDE.md red/green workflow, one issue each)
1. Repo skeleton + guest image + Node smoke test (boot, connect 4502, `1+1`).
2. `ws-shim.mjs` with unit tests for framing and state transitions.
3. `build.mjs` producing a RIDE `dist/` with the shim; local browser check.
4. Snapshot warm start.
5. Pages workflow + README (limits, browser support, licence notes).

## Verification
- `npm test`: unit tests for frame encode/decode (split and coalesced chunks), shim state
  transitions, snapshot rebase.
- `node test/smoke.mjs`: Node boot, connect, handshake, `Execute 1+1`, expect `2`.
- `npm start` then open `http://localhost:8080/`: session prompt appears, `⎕VER`, `)ED foo`
  opens the RIDE editor, `⎕STOP`/trace opens the tracer, workspace explorer lists names.
- `npm run serve:pages`: confirm the service worker isolation reload works without headers.
- Playwright check (adapted from TryAPL `test/browser-check.mjs`) runs the above headlessly
  in CI.
- After deploy: open the github.io URL cold and warm; record start times in README.
