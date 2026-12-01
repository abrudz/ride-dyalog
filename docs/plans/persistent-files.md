# Plan: files that persist across reloads

## Context

Everything the interpreter writes lives in the VM's memory and is lost on reload: `)SAVE`d workspaces, `⎕NPUT` files, Link folders. Users want their files kept between visits, while a reload should still give a fresh interpreter, and they need ways to start over completely.

## Approach

A folder in the guest, `/home/user/files`, is a host mount (9p) served by a `MemoryFs` in the page and mirrored to IndexedDB. Dyalog starts with that folder as its current directory, so `)SAVE`, `⎕NPUT` and relative paths land there by default. Everything else is as today: every load restores the same pristine snapshot, so the workspace and session reset on reload.

Why this mechanism:

- localStorage is capped at about 5 MB per origin, stores strings only, and blocks the page; one workspace (`dfns.dws`) is 6 MB.
- The SDK's persistent data disk would break the warm start: a restore refuses a disk written since the snapshot.
- Host mounts survive a snapshot restore (inline and in worker mode) when the same path is given a file system. Verified: Dyalog started with its working directory on an empty `MemoryFs` mount, snapshot, restored with a different pre-filled `MemoryFs`; Dyalog saw the new files, and `⎕NPUT` and `)SAVE` reached the host with `onChange` events.

## Components

### Guest (`src/guest.mjs`, `make-snapshot.mjs`, `src/boot.mjs`)
- `FILES_MOUNT = "/home/user/files"`; `startInterpreter` launches Dyalog with that working directory.
- `make-snapshot.mjs` mounts an empty `MemoryFs` there before starting Dyalog.
- `createRuntime` takes the page's file system and mounts it at `FILES_MOUNT` for both warm restore and cold boot.

### File store (`src/files.mjs`)
- A sync layer between a `MemoryFs` and a key-value store of records `{ path, kind: "file" | "dir", data, mode }`:
  - `load(fs, store)`: recreates directories and files in the `MemoryFs`.
  - `mirror(fs, store)`: listens to `onChange`, marks paths dirty, flushes after changes stop for 500 ms (at most 5 s after the first): writes current files and directories, deletes removed paths and their subtrees, handles renames as delete plus write. `flush()` for page hide.
  - `clear(store)`.
- `src/file-store-idb.mjs`: the IndexedDB adapter (`ride-dyalog-files` database). The sync layer is tested against an in-memory store; the adapter in the browser check.
- One tab writes: the page holds a Web Lock (`ride-dyalog-files`). A tab that cannot get it loads the saved files but does not save, and says so in a notice.
- After the first saved change, `navigator.storage.persist()` asks the browser not to evict the store.

### Reset and transient modes (`src/page.mjs`, `src/index-html.mjs`)
- `?reset`: clears the store before the VM starts, then removes `reset` from the address so a later reload does not clear again.
- `?transient`: neither loads nor saves; a notice says files are not kept.
- The boot overlay has a "Clear saved files" button (with the number of saved files), shown while the overlay is visible unless the page is transient; it asks for confirmation, clears the store and reloads.
- From APL, deleting files in the folder deletes them from the store.

## Limits to document
- Browser storage belongs to the origin, shared with every other GitHub Pages site of the same account; any of them can read the saved files.
- Only files are kept, not the workspace in memory.
- Other tabs do not see one tab's changes until they reload.

## Delivery (red/green per issue)
1. Persistent folder: mount, working directory, snapshot, file store and sync, IndexedDB adapter, single-writer lock, `storage.persist()`.
2. Reset and transient modes and the overlay button.

## Verification
- Unit tests: sync layer (create, write, truncate, mkdir, remove with subtrees, rename, debounce and flush, load), URL handling, overlay markup, runtime mounts in warm and cold starts, launch working directory.
- Browser check: a file written with `⎕NPUT` and a `)SAVE`d workspace are present after a reload; `?reset` removes them; `?transient` neither shows nor keeps them; the overlay button clears them after confirmation; a second tab does not save.
- Existing checks (warm, cold, Pages redeploy, disk digest) still pass.
