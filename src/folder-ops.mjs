// What the Files panel does to the working folder (a MemoryFs), through MemoryFs's host methods.
// Each change calls `changed(paths)` so the mirror saves it (files.mjs hostChanged).
import { unzipSync, zipSync } from "fflate";

const parentOf = (path) => path.slice(0, path.lastIndexOf("/")) || "/";
const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);
const join = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);

// Creates the missing ancestors of `path`, returning those it created.
function ensureParents(fs, path) {
  const created = [];
  for (let dir = parentOf(path); dir !== "/" && !fs.exists(dir); dir = parentOf(dir)) created.unshift(dir);
  for (const dir of created) fs.mkdirp(dir);
  return created;
}

export function writeFiles(fs, entries, changed) {
  const paths = [];
  for (const { path, data } of entries) {
    paths.push(...ensureParents(fs, path));
    fs.writeFile(path, data);
    paths.push(path);
  }
  changed(paths);
}

// A zip begins with a local file header.
export const isZip = (bytes) => bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;

// Files dropped on the Files panel, with paths in the folder's root. A zip dropped on its own
// (directly in the root, not inside a dropped folder), named .zip and holding a zip, is extracted
// there, as Upload zip does; zip-format files with other names (.xlsx, .docx) are files to keep.
export function writeDropped(fs, entries, changed) {
  const files = [];
  for (const entry of entries) {
    if (parentOf(entry.path) === "/" && /\.zip$/i.test(entry.path) && isZip(entry.data)) extractZip(fs, "/", entry.data, changed);
    else files.push(entry);
  }
  writeFiles(fs, files, changed);
}

export function removePath(fs, path, changed) {
  fs.rm(path, { recursive: true });
  changed([path]);
}

// Removes everything in the folder, reporting the paths at its top.
export function removeAll(fs, changed) {
  const paths = fs.list("/").map((name) => join("/", name));
  for (const path of paths) fs.rm(path, { recursive: true });
  changed(paths);
}

// Entries of the tree under `path`: directories first, each followed by its contents, then files.
export function listTree(fs, path = "/", depth = 0) {
  const names = fs.list(path).sort();
  const dirs = names.filter((name) => fs.stat(join(path, name))?.type === "dir");
  const files = names.filter((name) => !dirs.includes(name));
  const tree = [];
  for (const name of dirs) {
    const child = join(path, name);
    tree.push({ path: child, name, depth, type: "dir" }, ...listTree(fs, child, depth + 1));
  }
  for (const name of files) {
    const child = join(path, name);
    const type = fs.stat(child).type;
    tree.push(type === "file" ? { path: child, name, depth, type, size: fs.readFile(child).length } : { path: child, name, depth, type });
  }
  return tree;
}

function collect(fs, path, prefix, entries) {
  for (const name of fs.list(path)) {
    const child = join(path, name);
    const type = fs.stat(child)?.type;
    if (type === "dir") {
      entries[`${prefix}${name}/`] = new Uint8Array(0);
      collect(fs, child, `${prefix}${name}/`, entries);
    } else if (type === "file") {
      entries[`${prefix}${name}`] = fs.readFile(child);
    }
  }
  return entries;
}

// A zip of a directory's contents (paths relative to it), or of one file under its own name.
export function zipPath(fs, path) {
  const entries = fs.stat(path).type === "dir" ? collect(fs, path, "", {}) : { [baseName(path)]: fs.readFile(path) };
  return zipSync(entries, { level: 6 });
}

// Extracts a zip into `dir`. Every entry is checked before anything is written.
export function extractZip(fs, dir, bytes, changed) {
  const entries = Object.entries(unzipSync(bytes));
  for (const [name] of entries) {
    if (name.startsWith("/") || name.split("/").some((part) => part === "..")) {
      throw new Error(`The zip has an entry outside its folder: ${name}`);
    }
  }
  const paths = [];
  for (const [name, data] of entries) {
    const path = join(dir, name.replace(/\/$/, ""));
    if (name.endsWith("/")) {
      if (!fs.exists(path)) {
        paths.push(...ensureParents(fs, path), path);
        fs.mkdirp(path);
      }
    } else {
      paths.push(...ensureParents(fs, path), path);
      fs.writeFile(path, data);
    }
  }
  changed(paths);
  return paths;
}
