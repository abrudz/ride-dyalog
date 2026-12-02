// The Files panel: the working folder as a tree, uploads (files, a folder, a zip to extract,
// files or folders dropped on the panel) and downloads (a file, a directory or everything as a
// zip). It docks on the left; RIDE's IDE area moves to its right while it is open.
import { extractZip, listTree, removePath, writeFiles, zipPath } from "./folder-ops.mjs";

const WIDTH = 280;
// The folder is held in memory as well as in IndexedDB.
const LARGE = 200 * 1024 * 1024;

const join = (dir, name) => (dir === "/" ? `/${name}` : `${dir}/${name}`);

function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function download(data, name, type = "application/octet-stream") {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// Files (with paths relative to the drop) from a drop: folders through the entry API where the
// browser gives entries, plain files otherwise.
async function droppedFiles(transfer) {
  const files = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      files.push({ path: prefix + entry.name, file: await new Promise((resolve, reject) => entry.file(resolve, reject)) });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch.length) break;
        for (const child of batch) await walk(child, `${prefix}${entry.name}/`);
      }
    }
  };
  const items = [...transfer.items].filter((item) => item.kind === "file");
  const entries = items.map((item) => [item.webkitGetAsEntry?.(), item.getAsFile()]);
  for (const [entry, file] of entries) {
    if (entry) await walk(entry, "");
    else if (file) files.push({ path: file.name, file });
  }
  return files;
}

export function createFilesPanel({ fs, changed, onError = (error) => alert(error.message) }) {
  const el = (id) => document.getElementById(id);
  const panel = el("rdfiles");
  const tree = el("rdfilestree");
  let open = false;

  // The panel spans the IDE area's height; RIDE positions that area below its menu and language bar.
  function place() {
    const ide = el("ide");
    if (!ide) return;
    ide.style.left = open ? `${WIDTH}px` : "";
    if (!open) return;
    const box = ide.getBoundingClientRect();
    panel.style.top = `${box.top}px`;
    panel.style.height = `${box.height}px`;
    panel.style.width = `${WIDTH}px`;
  }
  addEventListener("resize", place);
  new ResizeObserver(place).observe(document.body);

  function render() {
    if (!open) return;
    const entries = listTree(fs);
    tree.replaceChildren();
    if (!entries.length) {
      tree.append(Object.assign(document.createElement("p"), { className: "rd-empty", textContent: "The folder is empty." }));
      return;
    }
    for (const entry of entries) {
      const row = document.createElement("div");
      row.className = `rd-row rd-${entry.type}`;
      row.dataset.path = entry.path;
      row.style.paddingLeft = `${0.3 + entry.depth}em`;
      const name = Object.assign(document.createElement("span"), { className: "rd-name", textContent: entry.name, title: entry.path });
      row.append(name);
      if (entry.type === "file") row.append(Object.assign(document.createElement("span"), { className: "rd-size", textContent: formatSize(entry.size) }));
      const save = Object.assign(document.createElement("button"), {
        type: "button", className: "rd-download", textContent: "↓",
        title: entry.type === "dir" ? `Download ${entry.name} as a zip` : `Download ${entry.name}`,
      });
      save.addEventListener("click", () => {
        if (entry.type === "dir") download(zipPath(fs, entry.path), `${entry.name}.zip`, "application/zip");
        else download(fs.readFile(entry.path), entry.name);
      });
      const remove = Object.assign(document.createElement("button"), { type: "button", className: "rd-delete", textContent: "×", title: `Delete ${entry.name}` });
      remove.addEventListener("click", () => {
        const what = entry.type === "dir" ? `${entry.name} and everything in it` : entry.name;
        if (!confirm(`Delete ${what}?`)) return;
        removePath(fs, entry.path, changed);
        render();
      });
      row.append(save, remove);
      tree.append(row);
    }
  }

  // The guest's changes arrive in bursts (a workspace save is many writes).
  let pending;
  fs.onChange(() => {
    clearTimeout(pending);
    pending = setTimeout(render, 200);
  });

  async function add(list) {
    const total = list.reduce((sum, { file }) => sum + file.size, 0);
    if (total > LARGE && !confirm(`Upload ${formatSize(total)}? The folder is kept in this browser's memory and storage.`)) return;
    const entries = await Promise.all(list.map(async ({ path, file }) => ({ path: join("/", path), data: new Uint8Array(await file.arrayBuffer()) })));
    writeFiles(fs, entries, changed);
    render();
  }

  const guarded = (work) => async (...args) => {
    try {
      await work(...args);
    } catch (error) {
      onError(error);
    }
  };

  el("rdfilesupload").addEventListener("change", guarded(async (event) => {
    await add([...event.target.files].map((file) => ({ path: file.name, file })));
    event.target.value = "";
  }));
  el("rdfilesfolder").addEventListener("change", guarded(async (event) => {
    await add([...event.target.files].map((file) => ({ path: file.webkitRelativePath || file.name, file })));
    event.target.value = "";
  }));
  el("rdfileszip").addEventListener("change", guarded(async (event) => {
    for (const file of event.target.files) extractZip(fs, "/", new Uint8Array(await file.arrayBuffer()), changed);
    event.target.value = "";
    render();
  }));
  el("rdfilesdownloadall").addEventListener("click", guarded(() => download(zipPath(fs, "/"), "files.zip", "application/zip")));
  el("rdfilesclose").addEventListener("click", () => toggle(false));

  panel.addEventListener("dragover", (event) => {
    event.preventDefault();
    panel.classList.add("rd-dropping");
  });
  panel.addEventListener("dragleave", () => panel.classList.remove("rd-dropping"));
  panel.addEventListener("drop", guarded(async (event) => {
    event.preventDefault();
    panel.classList.remove("rd-dropping");
    await add(await droppedFiles(event.dataTransfer));
  }));

  function toggle(show = !open) {
    open = show;
    panel.hidden = !open;
    place();
    render();
    // RIDE lays its windows out again on resize.
    dispatchEvent(new Event("resize"));
  }

  return { toggle, render };
}
