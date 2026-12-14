# RIDE with Dyalog APL in the browser

**https://abrudz.github.io/ride-dyalog/**

[RIDE](https://github.com/Dyalog/ride), Dyalog's IDE, in the browser build of [tauride](https://github.com/xpqz/tauride), as a static web page whose Dyalog APL interpreter runs inside the visitor's browser tab. There is no server: the page boots a small Debian Linux (aarch64) compiled to WebAssembly by [unkernel](https://github.com/pithings/unkernel), starts Dyalog 21.0 in it, and connects RIDE to it. After the files have downloaded, nothing typed into the session leaves the browser.

The session, editor, tracer, language bar and user commands work as in desktop RIDE.

## Using it

Open the page and wait for the overlay to disappear. A first visit downloads about 20 MiB before the session is ready (RIDE, the VM, and a snapshot of the VM taken with Dyalog idle at its prompt), and the session is usable in a few seconds. On a browser that has not started the site before (the page records a start in local storage), the overlay says what is being downloaded and that it can take a minute. More of the Linux and Dyalog disks is fetched on demand as APL uses them.

`?q=<script>` runs APL once the session is ready: each line (lines are separated by `%0A`) is executed in the session as if typed, at the next prompt, and an error stops the remaining lines. `+` is a plus sign; write a space as `%20`. For example, `https://abrudz.github.io/ride-dyalog/?q=a←2+3%0Aa×⍳10`. The Script section at the top of the Files panel holds the script, and above it the links to import before it, one per line (starting with the page's own `?import=` links). Run imports the links and then executes the script's lines, and Permalink puts both in the address (`q`, and an `import` for each link) and copies the link to the clipboard, so a permalink can bring in files and run a script that uses them. The Script box takes APL input as the session does: RIDE's prefix key followed by a key types the key's glyph, and the language bar types into the box while it has focus.

`?cold` in the address skips the snapshot and boots Linux and Dyalog from scratch, which takes about 25 seconds on a fast desktop. The page also falls back to a cold boot when the snapshot cannot be used.

Browsers: the VM needs WebAssembly JSPI (Chrome and Edge 137 or later, Firefox 153 or later, Safari 27 or later) and a cross-origin isolated page. The automated checks run in Chrome. On GitHub Pages a service worker provides the isolation, at the cost of one automatic reload on the first visit.

## Your files

Dyalog starts in `/home/user/files`, a folder the page keeps in the browser (IndexedDB). Workspaces saved with `)SAVE`, files written with `⎕NPUT`, and anything else written there are back after a reload, while the interpreter itself starts fresh as before. The folder is saved when the page is hidden, so the page can be closed or reloaded without a question. Deleting files there, from APL or with `⎕SH`, deletes them from the browser too.

**Files** (first in the menu bar) opens a panel on the left with three sections (Script, Uploaded files, Local folders); RIDE, menu bar included, moves to its right. Uploaded files lists the folder's contents. Upload files, a whole folder, or a zip to extract into it ("Upload zip"), or drop files and folders on the panel (a zip dropped on its own is extracted); download a file, a directory as a zip, or everything ("Download zip"); delete entries, or everything ("Remove all"). Clicking `/home/user/files`, `/home/user/local` or a listed name copies its full path in APL to the clipboard. Code kept as text with Link (`]link.create # myproject`) travels well: download the folder as a zip to continue with desktop Dyalog, and upload it again to continue here. Saved workspaces (`.dws`) work in both directions too.

In Chrome and Edge the Local folders section can also add a folder on your computer ("Add local folder"): it appears at `/home/user/local/<name>` and APL reads and writes it directly, so the same files can be used with desktop Dyalog. The browser remembers the folder; on a later visit "Reconnect" asks you to allow access again. Folders on your computer are not affected by the reset options below.

Links can bring files in: "Import from URL" in the panel fetches a link, extracts it into the folder if it is a zip, and otherwise saves it under its file name. `?import=<url>` does the same when the page starts, once the saved files are loaded; given more than once, it imports the links in order, and a later file replaces an earlier one of the same name. The links stay in the address and in the Script section; reloading the tab does not import them again over the kept files, while opening the link does. A link to a file on GitHub (its page, `github.com/<owner>/<repo>/blob/<ref>/<path>`, or its raw link) is fetched from raw.githubusercontent.com. A Gist link (`gist.github.com/<owner>/<id>`, also with a revision) imports every file of the Gist under its name, from gist.githubusercontent.com; the page finds the files through GitHub's API, which allows 60 look-ups an hour from an address without signing in. Other servers must allow cross-origin requests (GitHub Pages does; GitHub release downloads and repository zips do not). For example, `https://abrudz.github.io/ride-dyalog/?import=https://github.com/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog`. With `?transient` the imported files are not kept, and a reload imports them again.

APL source files (`.aplf`, `.aplo`, `.apln`, `.aplc`, `.apli`, `.apla`, `.dyalog`) that arrive on their own, uploaded, dropped at the top of the panel or imported from a link, are also loaded into the workspace: the page runs `]Get ./<name>` in the session, as if typed, and at start before the `?q=` lines. A reload that does not import the links again loads the source files they brought, as kept. Source files in a zip or a folder are saved only; load such a project with Link.

To start over:

- Reload for a fresh interpreter; your saved files stay.
- "Clear saved files" in the boot overlay (shown while the page starts, and after the interpreter has ended) deletes them after confirmation and reloads.
- `?reset` in the address deletes them before the interpreter starts, then removes itself from the address.
- `?transient` neither loads nor keeps files, for a session that leaves nothing behind.

## Network

The interpreter can reach the internet: `curl`, Conga, `HttpCommand` and anything else using TCP. Browsers cannot open TCP connections, so the VM's connections are carried by a [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) proxy over a WebSocket, opened at the first connection. By default this is [freewisp.org](https://freewisp.org/), a free public proxy run by an individual; the loading popup names the proxy in use.

- The proxy sees which hosts and ports you connect to, and the contents of unencrypted connections. HTTPS stays encrypted between the interpreter and the server.
- freewisp.org allows TCP to ports 22, 80, 443, 8080 and 8443 only, by host name; resolves names through Cloudflare's family filter (adult and malware sites blocked); and limits each IP address to 15 sessions and 50 GiB a day, and each session to 2 hours and 2 GiB. Its policy forbids abuse.
- `?wisp=wss://...` uses another Wisp server; `?wisp=off` turns networking off.
- `HttpCommand` is available with `]load HttpCommand` or `]get HttpCommand`, for example `(HttpCommand.Get 'https://api.github.com/zen').Data`.

## Servers in the interpreter's machine

An HTTP server running in the VM, such as [Jarvis](https://github.com/Dyalog/Jarvis), can be reached from another tab of the same browser at `port/<n>/` under the site: for a server on port 8080, `https://abrudz.github.io/ride-dyalog/port/8080/`. The site's service worker hands each request to an open RIDE tab, which passes it to `http://localhost:8080/` inside its VM without going through the network. For example, after `https://abrudz.github.io/ride-dyalog/?q=⎕FIX'Jarvis.dyalog'%0AExec←%7B⌽⎕←⍵%7D%0Aj←⎕new%20Jarvis%0Aj.Start&import=https://github.com/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog`, another tab can open `https://abrudz.github.io/ride-dyalog/port/8080/` and send `"hello"` to `Exec` with Jarvis's form, or run `fetch("https://abrudz.github.io/ride-dyalog/port/8080/Exec", { method: "POST", headers: { "Content-Type": "application/json" }, body: '"hello"' })`. The address the server prints for itself (such as `http://10.0.2.15:8080`) is not reachable from the browser.

- Plain HTTP only, from tabs of the same browser and site; other sites and programs outside the browser cannot reach it.
- The RIDE tab must stay open. With several open, the most recently focused one whose VM has a server on the port answers.
- A Conga server in an APL thread of the session, such as Jarvis, handles network events only when the interpreter receives a RIDE message. While a request from another tab is pending, the RIDE tab therefore asks the interpreter for its SI stack every 100 ms. Requests from inside the VM (for example `curl` started with `⎕SH`) get no such help, and are answered when the session next does something.
- Answers arrive whole, not streamed, so server-sent events and long polling do not work.
- Paths in served pages that start with `/` are the server's: requests to them (`fetch`, `XMLHttpRequest`, images, scripts), links and forms stay under `port/<n>/`, as do redirects to `/...` or to the server's own `http://localhost:<n>` address. For links and forms the service worker adds a script to each served page, so they leave `port/<n>/` in a page that forbids inline scripts (Content-Security-Policy), and so does a page's script that opens such a path itself (`location.href = "/..."`, `form.submit()`).

## .NET

Dyalog's .NET interface works as on desktop Linux, with the .NET 10 runtime: `⎕USING`, `⎕NEW` and the classes of .NET's base library. For example:

```apl
      ⎕USING←'System' 'System.IO'
      Environment.Version.Major,(⎕NEW Random 42).Next 100
10 66
      File.WriteAllText 'hello.txt' 'written by .NET'
      ⊃⎕NGET 'hello.txt'
written by .NET
```

- The first use of .NET in a session starts the runtime, which takes several seconds; later calls take under a millisecond each. `]DBuild` and `]DTest` start it too. The runtime is on a disk of its own (`/mnt/dotnet`), of which the page downloads only what .NET reads, about 15 MB at the first use.
- Link does not watch linked directories for changes made outside APL: its file watcher needs .NET, and loading .NET for it would start the runtime in every session.
- Globalization is invariant, because the Linux image has no ICU: cultures and culture-specific formatting, parsing and sorting behave as the invariant culture.
- .NET code runs on the VM's emulated CPU, as the interpreter does, well below native speed. With the runtime started, Dyalog uses about 50 MB of the VM's 256 MiB.

## Limits

- Only files in the working folder are kept; the workspace in memory is not. Save with `)SAVE` before reloading. Files written outside the folder are lost on reload. RIDE's preferences are kept in the browser's local storage.
- The saved files live in the browser's storage for the site's origin, which on GitHub Pages is shared by every site of the same account; any of those sites can read them. Clearing the browser's site data deletes them.
- One tab keeps the files; another open tab of the site loads them but does not save, and says so.
- Input lines are limited to about 830 characters; longer lines get Dyalog's INPUT LIMIT dialog. Dyalog applies this limit when its input is a terminal, which it must be for RIDE to show input lines correctly.
- RIDE features that need the desktop app are absent: floating windows, new sessions, connecting to other interpreters, native menus and dialogs.
- The VM has one CPU and 256 MiB of memory. Arithmetic-heavy code runs well below native speed.
- No GUI (`⎕WC`) and no HTML rendering.
- `)OFF` ends the interpreter; the page then offers a restart.
- A deployment that changes the Linux or Dyalog disk image removes the old one; a page that is already open then shows a notice asking for a reload, because files it has not read yet are gone. Deployments that leave the images unchanged do not affect open pages.

## How it works

```
 RIDE (tauride's browser bundle)          the page                    Linux VM (unkernel, Web Worker)
 ──────────────────────────────           ─────────────────           ────────────────────────────────
 new WebSocket(...) ───────────────────▶  RideSocket shim   ──vsock──▶ 127.0.0.1:4502  Dyalog RIDE server
 one RIDE message per WebSocket message   adds/removes the             dyalog on a pty owned by `script`
                                          RIDE length framing          /mnt = dyalog.ext4 (read-only)
                                                                       /mnt/dotnet = dotnet.erofs (read-only)
```

- RIDE's browser mode talks to the interpreter through `new WebSocket(...)`, one unframed RIDE message per WebSocket message. The page replaces `window.WebSocket` with a shim (`src/ws-shim.mjs`) whose connection is a TCP connection into the VM (`vm.connect(4502)`), where Dyalog runs with `RIDE_INIT=serve:127.0.0.1:4502`. The shim adds and strips RIDE's length-prefixed framing.
- Dyalog's code is not modified, except for two lines that keep the .NET runtime from starting with the session (`prepare-guest.sh`): Link's file watcher finds no .NET, and DyalogBuild's entry in the user command cache does not ask .NET for its version. Dyalog keeps the outcome of a session's first attempt to load .NET, so the runtime cannot instead be held back until the session has started.
- RIDE is tauride's browser bundle as a tauride release publishes it (`tauride-zf-<version>.zip`), pinned with its SHA-256 in `ride.ref` and checked on every build (`src/ride-bundle.mjs`). The build edits only its `index.html` (`src/index-html.mjs`): a Content-Security-Policy that permits WebAssembly, the service worker, the page module, a start-up gate that holds RIDE until the shim is installed, and the boot overlay.
- Dyalog runs on a terminal owned by `script` inside the guest, detached from the SDK's terminal sessions (`src/guest.mjs`). Dyalog echoes input lines to RIDE only when its standard input and error are a terminal, and a snapshot restore must not reattach a terminal, which would make Dyalog redraw its screen and indent the first echoed line twice.
- The VM has a network device whose TCP connections the SDK carries over a WebSocket to a Wisp server (`src/network-mode.mjs`). A snapshot restores only onto the same network device and MAC address, so the snapshot is built with that device and a server name that never resolves, and the page supplies the chosen server.
- The VM reads the disk images lazily with Range requests and refuses a range whose ETag differs from the one it saw first. GitHub Pages gives every file a new ETag on each deployment, so the build publishes each image under `disk/<digest of its content>/` (`src/disk-publish.mjs`), and the service worker gives responses for those paths the digest as ETag (`src/sw.js`): an unchanged image keeps its URL and validator in every deployment. The page finds the images through `disk/manifest.json`, fetched past the HTTP cache (`src/manifest.mjs`).
- Dyalog's working folder is a host mount (9p) served by a `MemoryFs` in the page and mirrored to IndexedDB (`src/files.mjs`). Host mounts survive a snapshot restore, so the snapshot is taken with an empty folder there and the page supplies the user's files.
- The build boots the finished site once in Node, waits until Dyalog is idle (RIDE port listening, process sleeping, no CPU time used), and saves the VM (`make-snapshot.mjs`). Dyalog is started twice: the first start creates its configuration in `~/.dyalog` and builds the user command cache, and the snapshot is of the second, whose session does not report a rebuild. The page restores it, points its disk records at the URLs it is served from (`src/snapshot.mjs`), and lets RIDE connect. A cold boot waits for the same idle state before RIDE connects: Dyalog can accept a RIDE connection made while it loads its session and never answer it.

## Building and running locally

Prerequisites: Node.js 24 or later, git, curl, `dpkg-deb`, e2fsprogs (`mke2fs`, `debugfs`) and erofs-utils (`mkfs.erofs`; CI uses Ubuntu 24.04's 1.7.1). Linux or WSL.

```sh
npm ci
./prepare-guest.sh      # downloads Debian (unkernel release), Dyalog 21.0 aarch64 and .NET 10, checks hashes, builds local/dyalog.ext4 and local/dotnet.erofs
npm run build           # fetches RIDE (ride.ref) into .ride/, assembles dist/, takes the snapshot
npm run serve           # http://127.0.0.1:8080/ with isolation headers
```

| Script | Does |
|---|---|
| `npm test` | Unit tests (`node:test`) |
| `npm run smoke` | Boots the guest in Node and evaluates `1+1` over RIDE |
| `npm run build` | `build.mjs`, then `make-snapshot.mjs` |
| `npm run serve` | Serves `dist/` on the loopback with COOP/COEP and Range support |
| `npm run serve:pages` | Serves `dist/` under `/ride-dyalog/` without isolation headers, as GitHub Pages does |
| `npm run check:site` | Checks `dist/` for required files and GitHub's size limits |
| `npm run test:browser` | Drives `dist/` in headless Chromium: ready, `1+1`, `)ED`, and a digest of interpreter-disk files the snapshot has not cached. Add `-- --cold`, `-- --pages` or `-- --redeploy`. `CHROME_PATH` selects the browser |

Versions are pinned in one place each: RIDE in `ride.ref` (a tauride release's browser bundle, with its SHA-256), Dyalog and the Debian image in `prepare-guest.sh` (with SHA-256 hashes), and the unkernel SDK in `package.json`. The Debian image comes from the unkernel release that matches the SDK version.

## Layout

| Path | Contents |
|---|---|
| `src/page.mjs`, `src/first-load.mjs` | Page entry: boot overlay, runtime, shim installation; whether the browser has started the site before |
| `src/boot.mjs` | VM start: support checks, warm restore or cold boot, RIDE connections |
| `src/guest.mjs` | Guest side: interpreter and .NET disks, launch, process tracking, idle detection, RIDE port |
| `src/ws-shim.mjs`, `src/ride-frame.mjs` | WebSocket-compatible RIDE socket and RIDE wire framing |
| `src/snapshot.mjs`, `src/readiness.mjs` | Snapshot loading and rebasing; when the session is usable |
| `src/disk-publish.mjs`, `src/manifest.mjs` | Disk images at content-derived paths, the manifest, and detecting a newer deployment |
| `src/network-mode.mjs` | The Wisp server for the VM's network connections, from the address |
| `src/local-fs.mjs`, `src/local-folders.mjs` | Folders on the user's disk: the file system over a directory handle, and opening, remembering and reconnecting them |
| `src/files-panel.mjs`, `src/folder-ops.mjs`, `src/ride-menu.mjs` | The Files panel, its folder operations (zip with fflate), and its item in RIDE's menu bar |
| `src/files.mjs`, `src/file-store-idb.mjs` | The working folder: loading it, mirroring the guest's changes, and the IndexedDB store |
| `src/files-mode.mjs`, `src/import.mjs` | The working folder's address options (`?reset`, `?transient`, `?import=`) and importing from a link, a GitHub file or a Gist |
| `src/script.mjs`, `src/apl-input.mjs` | `?q=` scripts: reading them from the address, their lines, and permalinks; APL input in the Script box |
| `src/source-files.mjs` | Which uploaded or imported files are APL source, and the `]Get` line that loads each |
| `src/ride-bundle.mjs`, `src/index-html.mjs`, `src/notices.mjs`, `src/site-check.mjs` | Build-time: the pinned RIDE bundle, RIDE page edits, third-party notices, site check |
| `src/ride-session.mjs` | Minimal RIDE client for the smoke test |
| `src/sw.js`, `src/sw-register.js`, `src/relay.mjs` | Cross-origin isolation on hosts without header control; relaying other tabs' requests to servers in the VM |
| `build.mjs`, `make-snapshot.mjs`, `serve.mjs`, `check-site.mjs`, `prepare-guest.sh` | Build, snapshot, local server, site check, guest image |
| `.github/workflows/pages.yml` | Build, test and deploy to GitHub Pages |

## Deployment

`.github/workflows/pages.yml` builds the guest image, runs the unit tests, builds the site with its snapshot, and runs the site check and the browser checks (warm, cold, Pages simulation) in Chrome. It does this for every pull request; for pushes to `main` it then deploys to GitHub Pages. The repository's Pages source must be set to GitHub Actions.

## Licences

This repository is licensed under the MIT licence (`LICENSE`). `dist/THIRD-PARTY-NOTICES.txt` carries the licences of RIDE (MIT, from tauride), the libraries its browser bundle includes, and the unkernel SDK (MIT and GPL-2.0 for the kernel). `dist/licences/dyalog.txt` is the licence of the Dyalog interpreter on the guest disk, and `dist/licences/dotnet.txt` with `dist/licences/dotnet-third-party-notices.txt` those of the .NET runtime (MIT) on the .NET disk.
