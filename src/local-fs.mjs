// A file system (the unkernel SDK's Fs interface) over a folder on the user's disk, through the
// File System Access API's directory handle, for mounting in the guest with vm.mount().
//
// Browsers write a file through a writable stream whose bytes reach the file only when the stream
// closes, and each close rewrites the whole file. An open file therefore keeps one stream for its
// writes, committed when the guest closes or syncs the file, or before the guest reads it.

const failure = (code, message) => Object.assign(new Error(`${code}: ${message}`), { code });

// The browsers' DOMException names, as errno names for the guest.
function errno(error, path) {
  const code = {
    NotFoundError: "ENOENT",
    TypeMismatchError: "ENOTDIR",
    InvalidModificationError: "ENOTEMPTY",
    NotAllowedError: "EACCES",
    SecurityError: "EACCES",
    QuotaExceededError: "ENOSPC",
    NoModificationAllowedError: "EBUSY",
  }[error?.name];
  return code ? failure(code, path) : error;
}

const parts = (path) => path.split("/").filter(Boolean);

async function isEmpty(directory) {
  for await (const entry of directory.entries()) return !entry;
  return true;
}

class LocalFile {
  #handle;
  #path;
  #truncate;
  #writable;
  #size;

  constructor(handle, path, { truncate = false } = {}) {
    this.#handle = handle;
    this.#path = path;
    this.#truncate = truncate;
  }

  async #stream() {
    if (!this.#writable) {
      const keep = !this.#truncate;
      this.#size = keep ? (await this.#handle.getFile()).size : 0;
      this.#writable = await this.#handle.createWritable({ keepExistingData: keep });
      this.#truncate = false;
    }
    return this.#writable;
  }

  async #commit() {
    if (!this.#writable) return;
    const writable = this.#writable;
    this.#writable = undefined;
    await writable.close();
  }

  async read(offset, length) {
    try {
      if (this.#truncate) await this.#stream();
      await this.#commit();
      const file = await this.#handle.getFile();
      return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
    } catch (error) {
      throw errno(error, this.#path);
    }
  }

  async write(offset, data) {
    try {
      const writable = await this.#stream();
      await writable.write({ type: "write", position: offset, data });
      this.#size = Math.max(this.#size, offset + data.length);
      return data.length;
    } catch (error) {
      throw errno(error, this.#path);
    }
  }

  async getattr() {
    if (this.#writable) return { type: "file", mode: 0o644, size: this.#size };
    const file = await this.#handle.getFile().catch((error) => { throw errno(error, this.#path); });
    return { type: "file", mode: 0o644, size: file.size, mtimeMs: file.lastModified };
  }

  async setattr({ size }) {
    if (size === undefined) return;
    try {
      const writable = await this.#stream();
      await writable.truncate(size);
      this.#size = size;
    } catch (error) {
      throw errno(error, this.#path);
    }
  }

  async fsync() {
    await this.#commit().catch((error) => { throw errno(error, this.#path); });
  }

  async close() {
    if (this.#truncate) await this.#stream();
    await this.#commit().catch((error) => { throw errno(error, this.#path); });
  }
}

export class LocalFs {
  #root;

  constructor(root) {
    this.#root = root;
  }

  async #directory(names, path) {
    let dir = this.#root;
    try {
      for (const name of names) dir = await dir.getDirectoryHandle(name);
    } catch (error) {
      throw errno(error, path);
    }
    return dir;
  }

  // The handle at `path` and its parent directory.
  async #lookup(path) {
    const names = parts(path);
    if (!names.length) return { handle: this.#root };
    const parent = await this.#directory(names.slice(0, -1), path);
    const name = names.at(-1);
    try {
      return { parent, name, handle: await parent.getFileHandle(name) };
    } catch (error) {
      if (error?.name !== "TypeMismatchError") throw errno(error, path);
    }
    try {
      return { parent, name, handle: await parent.getDirectoryHandle(name) };
    } catch (error) {
      throw errno(error, path);
    }
  }

  async #exists(path) {
    try {
      await this.#lookup(path);
      return true;
    } catch (error) {
      if (error.code === "ENOENT") return false;
      throw error;
    }
  }

  async #parent(path) {
    const names = parts(path);
    return { parent: await this.#directory(names.slice(0, -1), path), name: names.at(-1) };
  }

  async getattr(path) {
    const { handle } = await this.#lookup(path);
    if (handle.kind === "directory") return { type: "dir", mode: 0o755 };
    const file = await handle.getFile().catch((error) => { throw errno(error, path); });
    return { type: "file", mode: 0o644, size: file.size, mtimeMs: file.lastModified };
  }

  async readdir(path) {
    const { handle } = await this.#lookup(path);
    if (handle.kind !== "directory") throw failure("ENOTDIR", path);
    const entries = [];
    for await (const [name, child] of handle.entries()) entries.push({ name, type: child.kind === "directory" ? "dir" : "file" });
    return entries;
  }

  async open(path, flags) {
    const { handle } = await this.#lookup(path);
    if (handle.kind === "directory") throw failure("EISDIR", path);
    return new LocalFile(handle, path, { truncate: flags.truncate });
  }

  async create(path) {
    if (await this.#exists(path)) throw failure("EEXIST", path);
    const { parent, name } = await this.#parent(path);
    const handle = await parent.getFileHandle(name, { create: true }).catch((error) => { throw errno(error, path); });
    return new LocalFile(handle, path);
  }

  async mkdir(path) {
    if (await this.#exists(path)) throw failure("EEXIST", path);
    const { parent, name } = await this.#parent(path);
    await parent.getDirectoryHandle(name, { create: true }).catch((error) => { throw errno(error, path); });
  }

  async remove(path, dir) {
    const { parent, name, handle } = await this.#lookup(path);
    if (!parent) throw failure("EBUSY", path);
    if (dir && handle.kind !== "directory") throw failure("ENOTDIR", path);
    if (!dir && handle.kind === "directory") throw failure("EISDIR", path);
    await parent.removeEntry(name).catch((error) => { throw errno(error, path); });
  }

  async #copy(handle, parent, name) {
    if (handle.kind === "directory") {
      const copy = await parent.getDirectoryHandle(name, { create: true });
      for await (const [child, entry] of handle.entries()) await this.#copy(entry, copy, child);
      return;
    }
    const source = await handle.getFile();
    const writable = await (await parent.getFileHandle(name, { create: true })).createWritable();
    await writable.write({ type: "write", position: 0, data: new Uint8Array(await source.arrayBuffer()) });
    await writable.close();
  }

  async rename(from, to) {
    if (from === to) return;
    const source = await this.#lookup(from);
    if (!source.parent) throw failure("EBUSY", from);
    const target = await this.#parent(to);
    if (await this.#exists(to)) {
      const existing = await this.#lookup(to);
      if (existing.handle.kind === "directory" && !await isEmpty(existing.handle)) throw failure("ENOTEMPTY", to);
      await target.parent.removeEntry(target.name).catch((error) => { throw errno(error, to); });
    }
    try {
      if (typeof source.handle.move === "function") await source.handle.move(target.parent, target.name);
      else {
        await this.#copy(source.handle, target.parent, target.name);
        await source.parent.removeEntry(source.name, { recursive: true });
      }
    } catch (error) {
      throw errno(error, to);
    }
  }

  async setattr(path, { size }) {
    if (size === undefined) return;
    const { handle } = await this.#lookup(path);
    if (handle.kind === "directory") throw failure("EISDIR", path);
    const writable = await handle.createWritable({ keepExistingData: true }).catch((error) => { throw errno(error, path); });
    await writable.truncate(size);
    await writable.close();
  }
}
