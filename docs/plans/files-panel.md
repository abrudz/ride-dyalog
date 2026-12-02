# Plan: moving files into and out of the browser

## Context

Users want to take their code and results out of the browser (to continue offline, or to keep generated files) and to bring code and data in (from offline work or earlier downloads). The working folder `/home/user/files` is a `MemoryFs` in the page, mirrored to IndexedDB (`docs/plans/persistent-files.md`), so page code can read and write it directly; the guest sees host changes within a second.

## Decisions

- A "Files" item is the first entry of RIDE's menu bar and toggles a panel docked on the left.
- The panel works in every browser for the working folder; reading and writing a folder on the user's disk (File System Access API) appears only where the browser supports it (Chrome, Edge).
- `?import=<url>` seeds the working folder from a link.
- Zip archives are written and read with fflate (MIT), included in the site.

## Components

### Files menu and panel (`src/files-panel.mjs`, `src/page.mjs`, `src/index-html.mjs`)
- `D.installMenu` is wrapped so that the menu description RIDE renders starts with `{ "": "&Files", action: togglePanel }`. RIDE rebuilds the menu when its menu preference changes; the wrapper applies each time.
- The panel is fixed at the left below the menu bar; while it is open, RIDE's `#ide` starts to its right and a `resize` event lets RIDE lay out again.
- Working folder section: a tree of the folder with sizes; per entry download (a directory as a zip) and delete; "Upload files", "Upload folder", "Upload zip and extract", "Download all as zip"; dropping files or folders on the panel copies them in. It refreshes on the guest's changes and the page's own.
- Uploads above 200 MB in total ask for confirmation, since the folder is held in memory as well as in IndexedDB.

### Saving changes the page makes (`src/files.mjs`)
- `MemoryFs` reports only the guest's changes. The mirror gains `hostChanged(paths)`, which records page changes (a directory with its subtree) for the next save.
- `src/folder-ops.mjs`: page operations on the folder (write files, remove, extract a zip, build a zip of a path) that call `hostChanged`.

### Local folders (Chrome and Edge) (`src/local-fs.mjs`)
- An `Fs` over a `FileSystemDirectoryHandle`: getattr, readdir, open, create, mkdir, remove, rename (copy and remove; the API has no rename for directories), setattr (truncate). Writes to an open file go to one writable stream opened at the first write and committed when the file is closed.
- "Open local folder" asks for a folder (`showDirectoryPicker({ mode: "readwrite" })`) and mounts it with `vm.mount` at `/home/user/local/<name>`. Handles are kept in IndexedDB; on a later visit the panel lists them with "Reconnect", which asks for permission again (browsers require a click) and mounts. "Disconnect" unmounts.
- Local folders are not part of the snapshot: they are mounted after the interpreter is running.

### Import from a link (`src/page.mjs`)
- `?import=<url>`: after the saved files are loaded, the page fetches the URL (the server must allow cross-origin requests); a zip is extracted into the working folder, anything else is saved there under the URL's file name; `import` is then removed from the address. Failures are reported in the notice. Works with `?transient` and after `?reset`.

## Limits to document
- Local folders need Chrome or Edge; the browser asks to confirm access on each visit.
- Imports need a server that allows cross-origin requests (GitHub releases do not; raw.githubusercontent.com and GitHub Pages do).
- Very large files are held in memory.

## Delivery (red/green per issue)
1. Files menu and panel for the working folder, with zip.
2. Local folders.
3. Import from a link.

## Verification
- Unit tests: menu wrapping; `hostChanged`; folder operations including zip round trips; the local-folder `Fs` against an in-memory implementation of the directory-handle API; import handling (zip, single file, errors, address).
- Browser check: the Files item opens the panel; uploading a file makes it visible to APL; a file written by APL is listed and downloads with the same bytes; "Download all" gives a zip with the folder; uploading that zip into a cleared folder restores it; `?import=` with a local zip URL puts its files in the folder. Local folders are exercised with the File System Access API in headless Chromium where available.
