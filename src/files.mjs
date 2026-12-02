// Keeps the guest's working folder, a MemoryFs mounted at FILES_MOUNT, in a key-value store so the
// user's files outlive the page.
//
// Records: { path, kind: "file", mode, data } | { path, kind: "dir", mode } |
//          { path, kind: "symlink", target }, with paths as the MemoryFs names them ("/a/b").
// The store: getAll() resolves to every record; apply({ puts, deletes }) removes each deleted path
// with everything under it, then writes the puts, as one transaction.
//
// MemoryFs reports only the guest's changes, so loading files from the store is not saved back,
// and the page reports its own changes with hostChanged.

const depth = (path) => path.split("/").length;
const child = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);

// Returns the number of files loaded.
export async function loadFiles(fs, store) {
  const records = (await store.getAll()).sort((a, b) => depth(a.path) - depth(b.path) || (a.path < b.path ? -1 : 1));
  for (const record of records) {
    if (record.kind === "dir") fs.mkdirp(record.path, { mode: record.mode });
    else if (record.kind === "file") fs.writeFile(record.path, record.data, { mode: record.mode });
    else if (record.kind === "symlink") fs.writeLink(record.path, record.target);
  }
  return records.filter((record) => record.kind === "file").length;
}

// Saves the guest's changes once they stop for `quietMs`, and at most `maxMs` after the first
// unsaved one: a workspace save arrives as many writes to one file. `onSaved` is called after the
// first successful save, `onError` when a save fails (its paths stay unsaved and are retried with
// the next change).
export function mirrorFiles(fs, store, { quietMs = 500, maxMs = 5000, onSaved = () => {}, onError = console.error } = {}) {
  // Path to whether its whole subtree must be saved (a directory renamed into place).
  const dirty = new Map();
  let quiet;
  let deadline;
  let saving = Promise.resolve();
  let saved = false;
  let stopped = false;

  function schedule() {
    clearTimeout(quiet);
    quiet = setTimeout(flush, quietMs);
    deadline ??= setTimeout(flush, maxMs);
  }

  const unsubscribe = fs.onChange((change) => {
    dirty.set(change.path, dirty.get(change.path) ?? false);
    if (change.type === "rename") dirty.set(change.to, true);
    schedule();
  });

  function collect(path, tree, puts) {
    const attr = fs.stat(path);
    if (attr.type === "dir") {
      puts.push({ path, kind: "dir", mode: attr.mode });
      if (tree) for (const name of fs.list(path)) collect(child(path, name), true, puts);
    } else if (attr.type === "symlink") {
      puts.push({ path, kind: "symlink", target: fs.readlink(path) });
    } else {
      puts.push({ path, kind: "file", mode: attr.mode, data: fs.readFile(path) });
    }
  }

  async function save(changes) {
    if (!changes.size) return;
    const puts = [];
    const deletes = [];
    for (const [path, tree] of changes) {
      if (fs.exists(path)) collect(path, tree, puts);
      else deletes.push(path);
    }
    try {
      await store.apply({ puts, deletes });
    } catch (error) {
      for (const [path, tree] of changes) dirty.set(path, dirty.get(path) || tree);
      onError(error);
      return;
    }
    if (!saved) {
      saved = true;
      onSaved();
    }
  }

  function flush() {
    clearTimeout(quiet);
    clearTimeout(deadline);
    quiet = deadline = undefined;
    const changes = new Map(dirty);
    dirty.clear();
    saving = saving.then(() => (stopped ? undefined : save(changes)));
    return saving;
  }

  // Unsaved changes are dropped: stopping comes before clearing the store.
  return {
    flush,
    // Changes the page made through MemoryFs's host methods, which onChange does not report;
    // a directory is saved with everything under it.
    hostChanged(paths) {
      if (stopped) return;
      for (const path of paths) dirty.set(path, true);
      schedule();
    },
    stop() {
      stopped = true;
      unsubscribe();
      clearTimeout(quiet);
      clearTimeout(deadline);
      dirty.clear();
    },
  };
}
