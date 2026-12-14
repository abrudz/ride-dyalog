# Plan: serving tauride's browser bundle

## Context

The site's frontend is RIDE's browser ("zero-footprint") mode. xpqz/tauride is Ride ported from Electron to Tauri; it forked from Dyalog/ride `master` after v4.7.4291, which is an ancestor of it. It carries Monaco 0.57, new View items (Boxing, Rows) and many fixes. Its browser mode connects as Ride's does: `new WebSocket(...)`, the same handshake, one unframed RIDE payload per message. The site's socket shim (`src/ws-shim.mjs`), start-up gate and page code therefore apply unchanged.

## Decisions

- The site serves the browser bundle tauride attaches to each release (`tauride-zf-<version>.zip`), pinned in `ride.ref` by repository, tag, asset name and SHA-256. Releases publish no digest; the pin is the hash of the asset as downloaded.
- The bundle is used as published: it holds compiled styles, the Monaco bundle (`_/monaco/`, workers included), jQuery, toastr, `_/version.js`, the licence and third-party notices. The build no longer clones a repository, installs packages or compiles less.
- Builds from tauride's `main` are out of scope: `main` waits for every font and image to load before it connects, and its build needs tauride's full development toolchain.
- First pin: `v4.8.5`, `tauride-zf-4.8.5.5204.zip`, SHA-256 `492dbbbd5e8c9b41bb9bf0cc5456f9cf90285b7a8a7915fc48a575fac7f0323e`.

## Components

### Bundle (`src/ride-bundle.mjs`, `ride.ref`)
- `parseRideRef(text)` gives repository, tag, asset, SHA-256 and the download URL.
- `extractBundle(bytes, sha256)` refuses a hash mismatch, and returns the files under the zip's single top folder (`RIDEapp/`) with that folder removed. It refuses entries outside the folder, with `..`, or with an absolute path.

### Build (`build.mjs`)
- The asset is downloaded into `.ride/` (ignored by git) and its hash checked on download and on reuse.
- The extracted tree is copied into `dist/`; `index.html` goes through `transformIndex` (`src/index-html.mjs`), whose edits (policy, gate after `pre_init.js`, overlay, title) each match tauride's `index.html` once.
- The bundle's `_/version.js` is the version the page and the build log report.

### Notices (`src/notices.mjs`)
- The frontend section names `https://github.com/xpqz/tauride` and carries the bundle's `licence` and `ThirdPartyNotices.txt`. If those do not cover Monaco's own third-party components, they are added from monaco-editor's package.

## Behaviour to verify
- Closing the socket calls tauride's `ide.die()` (session read-only), next to the site's own exit overlay.
- A new profile's colour scheme follows the operating system.
- "Files" stays the first menu item next to tauride's new View items.
- After a warm start, the first echoed line keeps its indent.
- `?q=`, the Script section and the APL input in the Script box still work through `D.ide.exec`, `D.prf.prefixKey` and `D.bq`.

## Limits to document
- Features that need the desktop app (floating windows, new sessions, other interpreters, native dialogs) are absent, as with Ride's browser mode.

## Delivery
One issue, red/green: tests for the bundle module, notices, the `index.html` fixture and the version pin; the browser check asserts the page's `D.versionInfo.version` matches the pinned asset.
