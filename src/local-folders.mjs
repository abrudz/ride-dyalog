// The Local folders section of the Files panel: folders on the user's disk, where the browser has
// the File System Access API (showDirectoryPicker). Each chosen folder is mounted at
// /home/user/local/<name> (local-fs.mjs). Their handles are kept in IndexedDB so a later visit can
// mount them again; browsers ask the user to confirm access each visit, which needs a click.
import { copyable } from "./files-panel.mjs";
import { LocalFs } from "./local-fs.mjs";

export const LOCAL_ROOT = "/home/user/local";
const DATABASE = "ride-dyalog-local";
const STORE = "folders";

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function database() {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, { autoIncrement: true });
  return done(opening);
}

async function remembered() {
  const db = await database();
  const store = db.transaction(STORE).objectStore(STORE);
  const [keys, handles] = await Promise.all([done(store.getAllKeys()), done(store.getAll())]);
  return keys.map((key, i) => ({ key, handle: handles[i] }));
}

async function remember(handle) {
  for (const entry of await remembered()) {
    if (await entry.handle.isSameEntry?.(handle)) return entry.key;
  }
  const db = await database();
  return done(db.transaction(STORE, "readwrite").objectStore(STORE).add(handle));
}

async function forget(key) {
  const db = await database();
  await done(db.transaction(STORE, "readwrite").objectStore(STORE).delete(key));
}

// A name usable as a directory name in the guest.
const safeName = (name) => name.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "") || "folder";

export function createLocalFolders({ mount, onError = (error) => alert(error.message) }) {
  const section = document.getElementById("rdlocal");
  const list = document.getElementById("rdlocallist");
  const supported = "showDirectoryPicker" in window;
  // Guest path to { handle, mount }.
  const mounted = new Map();

  const button = (label, title, action) => {
    const element = Object.assign(document.createElement("button"), { type: "button", textContent: label, title });
    element.addEventListener("click", async () => {
      try {
        await action();
      } catch (error) {
        if (error?.name !== "AbortError") onError(error);
      }
      render();
    });
    return element;
  };

  async function render() {
    if (!supported) return;
    const rows = [];
    for (const [path, { handle, mount: active }] of mounted) {
      const row = document.createElement("div");
      row.className = "rd-row";
      row.dataset.local = path;
      // The name APL uses under /home/user/local, which the section's heading shows.
      const name = path.slice(LOCAL_ROOT.length + 1);
      row.append(
        copyable(Object.assign(document.createElement("span"), { className: "rd-name", textContent: name, title: `${path} (${handle.name})` }), path),
        button("Disconnect", `Unmount ${path}`, async () => {
          await active.unmount();
          mounted.delete(path);
        }),
      );
      rows.push(row);
    }
    for (const { key, handle } of await remembered().catch(() => [])) {
      let open = false;
      for (const { handle: other } of mounted.values()) open ||= await handle.isSameEntry?.(other);
      if (open) continue;
      const row = document.createElement("div");
      row.className = "rd-row rd-remembered";
      row.append(
        Object.assign(document.createElement("span"), { className: "rd-name", textContent: handle.name }),
        button("Reconnect", `Mount ${handle.name} again`, async () => {
          if (await handle.requestPermission({ mode: "readwrite" }) === "granted") await mountHandle(handle);
        }),
        button("Forget", `Forget ${handle.name}`, () => forget(key)),
      );
      rows.push(row);
    }
    if (!rows.length) rows.push(Object.assign(document.createElement("p"), { className: "rd-empty", textContent: "No local folders added." }));
    list.replaceChildren(...rows);
  }

  async function mountHandle(handle) {
    let path = `${LOCAL_ROOT}/${safeName(handle.name)}`;
    for (let n = 2; mounted.has(path); n++) path = `${LOCAL_ROOT}/${safeName(handle.name)}-${n}`;
    const active = await mount(path, new LocalFs(handle));
    mounted.set(path, { handle, mount: active });
    await remember(handle).catch(() => {});
    render();
    return path;
  }

  if (supported) {
    section.hidden = false;
    document.getElementById("rdlocalopen").addEventListener("click", async () => {
      try {
        await mountHandle(await window.showDirectoryPicker({ mode: "readwrite" }));
      } catch (error) {
        if (error?.name !== "AbortError") onError(error);
      }
    });
    render();
  }

  return { mountHandle, render };
}
