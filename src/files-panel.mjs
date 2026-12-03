// The Files panel, and its Uploaded files section: the working folder as a tree, uploads (files, a
// folder, a zip to extract, files or folders dropped on the panel), imports from a link, and
// downloads (a file, a directory or everything as a zip), and Remove all. Its Script section is
// wired in page.mjs and its Local folders section in local-folders.mjs. Elements marked with
// copyable, in any section, copy their path when clicked. The panel spans the window's height at the
// left; while it is open the page has the class rd-files-open, which lays out RIDE to its right
// (index-html.mjs).
import { extractZip, listTree, removeAll, removePath, writeDropped, writeFiles, zipPath } from "./folder-ops.mjs";
import { FILES_MOUNT } from "./guest.mjs";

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

// Makes `element` copy `path` (its full path in APL) when clicked, or on Enter or Space.
export function copyable(element, path) {
  element.dataset.copy = path;
  element.tabIndex = 0;
  element.setAttribute("role", "button");
  return element;
}

// importUrl(link) brings a link's files into the folder and reports how it went; it resolves to
// whether the import succeeded. uploaded(paths) is told the paths of files uploaded or dropped.
// copyPath(path) puts a path on the clipboard and says so.
export function createFilesPanel({ fs, changed, importUrl, uploaded, copyPath, onError = (error) => alert(error.message) }) {
  const el = (id) => document.getElementById(id);
  const panel = el("rdfiles");
  // The list's rows; the drop hint after them stays.
  const tree = el("rdfilesrows");
  let open = false;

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
      const path = FILES_MOUNT + entry.path;
      row.append(copyable(Object.assign(document.createElement("span"), { className: "rd-name", textContent: entry.name, title: path }), path));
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

  // `write` puts the files in the folder: writeFiles, or writeDropped for a drop.
  async function add(list, write = writeFiles) {
    const total = list.reduce((sum, { file }) => sum + file.size, 0);
    if (total > LARGE && !confirm(`Upload ${formatSize(total)}? The folder is kept in this browser's memory and storage.`)) return;
    const entries = await Promise.all(list.map(async ({ path, file }) => ({ path: join("/", path), data: new Uint8Array(await file.arrayBuffer()) })));
    write(fs, entries, changed);
    render();
    uploaded(entries.map(({ path }) => path));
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
  el("rdfilesremoveall").addEventListener("click", guarded(() => {
    if (!fs.list("/").length || !confirm(`Remove everything in ${FILES_MOUNT}?`)) return;
    removeAll(fs, changed);
    render();
  }));

  const copyTarget = (event) => event.target.closest?.("[data-copy]");
  panel.addEventListener("click", (event) => {
    const target = copyTarget(event);
    if (target) copyPath(target.dataset.copy);
  });
  panel.addEventListener("keydown", (event) => {
    const target = copyTarget(event);
    if (!target || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    copyPath(target.dataset.copy);
  });

  // A successful import empties the field; a failed one leaves the link to correct or retry.
  const importForm = el("rdfilesimportform");
  const link = el("rdfilesurl");
  const importButton = importForm.querySelector("button");
  importForm.addEventListener("submit", guarded(async (event) => {
    event.preventDefault();
    const label = importButton.textContent;
    importButton.disabled = true;
    importButton.textContent = "Importing";
    try {
      if (await importUrl(link.value)) link.value = "";
    } finally {
      importButton.disabled = false;
      importButton.textContent = label;
      render();
    }
  }));
  el("rdfilesclose").addEventListener("click", () => toggle(false));

  panel.addEventListener("dragover", (event) => {
    event.preventDefault();
    panel.classList.add("rd-dropping");
  });
  panel.addEventListener("dragleave", () => panel.classList.remove("rd-dropping"));
  panel.addEventListener("drop", guarded(async (event) => {
    event.preventDefault();
    panel.classList.remove("rd-dropping");
    await add(await droppedFiles(event.dataTransfer), writeDropped);
  }));

  function toggle(show = !open) {
    open = show;
    panel.hidden = !open;
    document.documentElement.classList.toggle("rd-files-open", open);
    render();
    // RIDE lays its windows out again on resize.
    dispatchEvent(new Event("resize"));
  }

  return { toggle, render };
}
