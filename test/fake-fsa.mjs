// An in-memory stand-in for the File System Access API's handles, for tests: directory and file
// handles, and writable streams whose writes become visible when they close, as in browsers.
const fail = (name, message) => Object.assign(new Error(message), { name });

export class FakeFile {
  kind = "file";
  constructor(name, data = new Uint8Array(0)) {
    this.name = name;
    this.data = data;
    this.lastModified = 1_700_000_000_000;
  }

  async getFile() {
    const data = this.data;
    const blob = (bytes) => ({
      size: bytes.length,
      lastModified: this.lastModified,
      arrayBuffer: async () => bytes.slice().buffer,
      slice: (start, end) => blob(bytes.slice(start, end)),
    });
    return blob(data);
  }

  async createWritable({ keepExistingData = false } = {}) {
    let swap = keepExistingData ? this.data.slice() : new Uint8Array(0);
    let position = 0;
    const file = this;
    return {
      async write(chunk) {
        const { position: at = position, data } = chunk instanceof Uint8Array ? { data: chunk } : chunk;
        const end = at + data.length;
        if (end > swap.length) {
          const grown = new Uint8Array(end);
          grown.set(swap);
          swap = grown;
        }
        swap.set(data, at);
        position = end;
      },
      async truncate(size) {
        const next = new Uint8Array(size);
        next.set(swap.subarray(0, size));
        swap = next;
      },
      async close() {
        file.data = swap;
        file.lastModified += 1;
      },
    };
  }
}

export class FakeDir {
  kind = "directory";
  constructor(name, children = {}) {
    this.name = name;
    this.children = new Map();
    for (const [child, value] of Object.entries(children)) {
      this.children.set(child, typeof value === "string" ? new FakeFile(child, new TextEncoder().encode(value)) : new FakeDir(child, value));
    }
  }

  #get(name, kind, create) {
    const found = this.children.get(name);
    if (found && found.kind !== kind) throw fail("TypeMismatchError", `${name} is not a ${kind}`);
    if (found) return found;
    if (!create) throw fail("NotFoundError", `${name} not found`);
    const made = kind === "file" ? new FakeFile(name) : new FakeDir(name);
    this.children.set(name, made);
    return made;
  }

  async getFileHandle(name, { create = false } = {}) { return this.#get(name, "file", create); }
  async getDirectoryHandle(name, { create = false } = {}) { return this.#get(name, "directory", create); }

  async removeEntry(name, { recursive = false } = {}) {
    const found = this.children.get(name);
    if (!found) throw fail("NotFoundError", `${name} not found`);
    if (found.kind === "directory" && found.children.size && !recursive) throw fail("InvalidModificationError", `${name} is not empty`);
    this.children.delete(name);
  }

  async *entries() {
    for (const entry of [...this.children]) yield entry;
  }

  // Test access: the text of a file by path.
  text(path) {
    let node = this;
    for (const part of path.split("/").filter(Boolean)) node = node.children.get(part);
    return node && new TextDecoder().decode(node.data);
  }
}
