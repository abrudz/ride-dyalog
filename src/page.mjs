// Page entry point: boots the in-browser interpreter, installs the RIDE socket as
// window.WebSocket, then lets RIDE start (see the gate in index-html.mjs). Status is shown in
// the #rdboot overlay and mirrored to <html data-rd-state> for tests.
import * as sdk from "./sdk/web.mjs";
import { createRuntime } from "./boot.mjs";
import { openFileStore } from "./file-store-idb.mjs";
import { loadFiles, mirrorFiles } from "./files.mjs";
import { createFilesPanel } from "./files-panel.mjs";
import { filesNote } from "./files-note.mjs";
import { createLocalFolders } from "./local-folders.mjs";
import { addFilesMenu } from "./ride-menu.mjs";
import { filesMode, importsAtStart, withoutReset } from "./files-mode.mjs";
import { importFromUrl } from "./import.mjs";
import { importLinks, scriptFromSearch, scriptLines, withImports, withScript } from "./script.mjs";
import { getLine, isSourceFile } from "./source-files.mjs";
import { firstLoad, recordStart } from "./first-load.mjs";
import { aplField } from "./apl-input.mjs";
import { serveRelay } from "./relay.mjs";
import { netSpec } from "./guest.mjs";
import { networkMode } from "./network-mode.mjs";
import { readinessTracker } from "./readiness.mjs";
import { imagesChanged, loadManifest } from "./manifest.mjs";
import { rideSocketClass } from "./ws-shim.mjs";
import { brotliDecoder } from "./brotli.mjs";
import initBrotli, * as brotli from "./vendor/brotli/brotli_dec_wasm.js";

const el = (id) => document.getElementById(id);
const overlay = el("rdboot");
const message = el("rdbootmsg");
const progress = el("rdbootprogress");
const detail = el("rdbootdetail");
const restart = el("rdbootrestart");
const spinner = el("rdbootspinner");
const firstNote = el("rdbootfirst");
// RIDE's beforeunload handler asks before a connected page is left, then disconnects. The
// interpreter runs in this page and ends with it, and the working folder is saved when the page is
// hidden, so there is nothing to confirm: RIDE's assignment of the handler has no effect.
Object.defineProperty(window, "onbeforeunload", { configurable: true, get: () => null, set: () => {} });
const reload = () => location.reload();
restart.addEventListener("click", reload);

const MESSAGES = {
  loading: "Loading.",
  resuming: "Resuming a ready interpreter.",
  downloading: "Downloading Linux.",
  booting: "Booting Linux.",
  starting: "Starting Dyalog APL. A cold start takes about half a minute.",
  unsupported: "This browser cannot run the interpreter. Use a current Chrome, Edge or Firefox.",
  exited: "The interpreter has ended.",
  failed: "The interpreter could not be started.",
  closed: "The connection to the interpreter has closed.",
};
let refreshClear = () => {};
const FINAL = new Set(["unsupported", "exited", "failed", "closed"]);
const mib = (bytes) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
let state;
// A first load (first-load.mjs) says what it downloads while the page loads.
const local = (() => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
})();
const first = firstLoad(local);

function show(status) {
  // The first final state explains what happened; later ones are consequences of it.
  if (FINAL.has(state)) return;
  state = status.state;
  document.documentElement.dataset.rdState = state;
  if (state === "starting") document.documentElement.dataset.rdStart = status.warm ? "warm" : "cold";
  overlay.hidden = state === "ready";
  message.textContent = (state === "starting" && status.warm ? "Connecting to Dyalog APL." : MESSAGES[state]) ?? "";
  progress.hidden = state !== "downloading" || !status.total;
  if (state === "downloading" && status.total) {
    progress.max = status.total;
    progress.value = status.loaded;
    message.textContent = `Downloading Linux (${mib(status.loaded)} of ${mib(status.total)}).`;
  }
  detail.hidden = !status.detail;
  detail.textContent = status.detail ?? "";
  // The spinner turns while loading goes on; a final state has stopped it.
  spinner.hidden = FINAL.has(state);
  firstNote.hidden = !first || FINAL.has(state);
  restart.hidden = !FINAL.has(state) || state === "unsupported";
  // The overlay is back after the interpreter ended: the saved files may have changed since.
  if (FINAL.has(state)) refreshClear();
}

show({ state: "loading" });
const site = new URL("../", import.meta.url).href;
const assets = await loadManifest(site).catch((error) => {
  show({ state: "failed", detail: error.message });
  return undefined;
});

// The working folder (Dyalog's current directory) is kept in IndexedDB. One tab saves it: the
// one holding the lock. A reload's new page waits briefly for the old page to release it.
const files = new sdk.MemoryFs();
const say = filesNote(el("rdnote"));
function holdFilesLock() {
  if (!navigator.locks) return Promise.resolve(true);
  return new Promise((resolve) => {
    navigator.locks.request("ride-dyalog-files", { signal: AbortSignal.timeout(2000) }, () => {
      resolve(true);
      return new Promise(() => {});
    }).catch(() => resolve(false));
  });
}
// ?transient neither loads nor keeps files; ?reset clears them first. The boot overlay offers to
// clear them, with their number.
const mode = filesMode(location.search);
const clearButton = el("rdbootclear");
let clearFiles;
let countFiles;
// Changes the Files panel makes are saved like the guest's, when this tab keeps the files.
let hostChanged = () => {};
function offerClear(count) {
  clearButton.dataset.count = String(count);
  clearButton.textContent = `Clear saved files (${count})`;
  clearButton.hidden = !count;
}
clearButton.addEventListener("click", async () => {
  const count = Number(clearButton.dataset.count);
  if (!confirm(`Delete the ${count} file${count === 1 ? "" : "s"} this site keeps in your browser? This cannot be undone.`)) return;
  await clearFiles();
  reload();
});
refreshClear = async () => {
  if (countFiles) offerClear(await countFiles());
};

// Whether this tab keeps the files.
async function keepFiles() {
  if (mode.transient) {
    say("This page does not keep files (?transient): saved files are not loaded, and files written here are not kept.");
    return false;
  }
  let store;
  let mirror;
  try {
    store = await openFileStore();
    if (mode.reset) {
      await store.clear();
      history.replaceState(history.state, "", withoutReset(location.href));
    }
    offerClear(await loadFiles(files, store));
  } catch (error) {
    say(`This browser does not let the page keep files (${error.message}). Files written in this session are lost on reload.`);
    return false;
  }
  // Stopping first keeps a pending save from writing files back after the clear.
  clearFiles = async () => {
    mirror?.stop();
    await store.clear();
  };
  countFiles = async () => {
    await mirror?.flush();
    return (await store.getAll()).filter((record) => record.kind === "file").length;
  };
  if (!await holdFilesLock()) {
    say("Another tab of this site is keeping your files. Files written in this tab are lost on reload.");
    return false;
  }
  mirror = mirrorFiles(files, store, {
    onSaved: () => navigator.storage?.persist?.().catch(() => {}),
    onError: (error) => say(`Saving your files failed (${error.message}).`),
  });
  hostChanged = (paths) => mirror.hostChanged(paths);
  addEventListener("pagehide", () => mirror.flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") mirror.flush();
  });
  return true;
}
const keeping = await keepFiles();

// Brings the files at links into the folder, in order, and says how it went. Resolves to whether
// every link was imported, and the source files among the files imported on their own
// (source-files.mjs). fetch rejects with a TypeError when the request gets no response, which
// includes a server that does not allow cross-origin requests.
async function importAll(links, { failureSeconds } = {}) {
  let count = 0;
  const sources = new Set();
  const failures = [];
  for (const link of links) {
    try {
      const { files: written, paths = [] } = await importFromUrl(link, files, (paths) => hostChanged(paths));
      count += written;
      for (const path of paths.filter(isSourceFile)) sources.add(path);
    } catch (error) {
      const reason = error instanceof TypeError ? "the site cannot be reached or does not allow cross-origin requests" : error.message;
      failures.push(`Importing ${link} failed (${reason}).`);
    }
  }
  const imported = links.length - failures.length;
  const from = () => (links.length === 1 ? new URL(links[0]).host : `${imported} link${imported === 1 ? "" : "s"}`);
  const done = imported ? [`Imported ${count} file${count === 1 ? "" : "s"} from ${from()}.`] : [];
  say([...done, ...failures].join(" "), failures.length ? failureSeconds : 8);
  return { ok: !failures.length, sources: [...sources] };
}

// Lines to run in the session as if typed (runLines, below), such as the ]Get lines that load
// source files, wait here until the session is ready.
let waiting = [];

// ?import=<url>, once or more, imports links at start (importsAtStart). The links stay in the
// address, where the Script section and reloads find them. The tab's session storage, which lasts
// across its reloads, holds the links it imported into the kept files and the source files it
// loaded from them. A reload that does not import them again loads those source files, as kept,
// into its new workspace.
const IMPORTED = "ride-dyalog:imported";
const session = (() => {
  try {
    return window.sessionStorage;
  } catch {
    return undefined;
  }
})();
const record = (() => {
  try {
    return JSON.parse(session?.getItem(IMPORTED) ?? "null");
  } catch {
    return null;
  }
})();
const reloaded = ["reload", "back_forward"].includes(performance.getEntriesByType("navigation")[0]?.type);
if (importsAtStart(mode, { keeping, reloaded, imported: record?.links ?? null })) {
  const { ok, sources } = await importAll(mode.imports);
  if (ok && keeping) session?.setItem(IMPORTED, JSON.stringify({ links: mode.imports, sources }));
  waiting.push(...sources.map(getLine));
} else if (mode.imports.length) {
  const kept = (record?.sources ?? []).filter((path) => isSourceFile(path) && files.stat(path)?.type === "file");
  waiting.push(...kept.map(getLine));
}

// ?wisp= chooses the proxy for the guest's network connections (network-mode.mjs).
const network = networkMode(location.search);
el("rdbootnet").textContent = network.label;

// ?cold skips the snapshot and boots Linux and Dyalog from scratch.
const runtime = createRuntime({
  sdk,
  assets: assets ?? {},
  files,
  net: netSpec(network.servers),
  cold: new URLSearchParams(location.search).has("cold"),
  // The decoder's WebAssembly loads while the page starts; the first stream to decode waits for it.
  decompress: brotliDecoder(initBrotli().then(() => brotli)),
  onStatus: show,
});

// A deployment that replaces the disk images removes the ones this page reads from; ask for a
// reload instead of letting later reads fail.
const notice = el("rdupdate");
el("rdupdatereload").addEventListener("click", reload);
async function checkForUpdate() {
  if (assets && notice.hidden && await imagesChanged(site, assets)) notice.hidden = false;
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") checkForUpdate();
});
setInterval(checkForUpdate, 5 * 60_000);

// ?q= and the Files panel's Script section (script.mjs). Lines run as if typed: RIDE's session
// sends a typed line with the six-space prompt before it and adds it to the input history; RIDE
// sends the first line and queues the rest, sending each at the next prompt, and empties its queue
// after an error. Lines given while the interpreter is busy join that queue. The Script box takes
// APL input as the session does (apl-input.mjs). The box above it holds the links Run and a
// permalink import before the script, starting with the page's own ?import= links.
const scriptBox = el("rdscript");
const scriptImport = el("rdscriptimport");
const runButton = el("rdscriptrun");
aplField(scriptBox);
scriptBox.value = scriptFromSearch(location.search);
scriptImport.value = mode.imports.join("\n");
let startScript = scriptBox.value;
function runLines(lines) {
  if (waiting) {
    waiting.push(...lines);
    return;
  }
  const typed = lines.map((line) => `      ${line}`);
  if (!typed.length || !globalThis.D?.ide) return;
  D.ide.wins[0].histAdd(typed);
  if (D.ide.promptType === 0) D.ide.pending.push(...typed);
  else D.ide.exec(typed, 0);
}
const loadSources = (paths) => runLines(paths.filter(isSourceFile).map(getLine));
runButton.addEventListener("click", async () => {
  const links = importLinks(scriptImport.value);
  let sources = [];
  if (links.length) {
    const label = runButton.textContent;
    runButton.disabled = true;
    runButton.textContent = "Importing";
    try {
      ({ sources } = await importAll(links, { failureSeconds: 15 }));
    } finally {
      runButton.disabled = false;
      runButton.textContent = label;
      // The folder's change events report only the guest's changes, not these writes.
      filesPanel.render();
    }
  }
  runLines([...sources.map(getLine), ...scriptLines(scriptBox.value)]);
});
el("rdscriptpermalink").addEventListener("click", async () => {
  const link = withImports(withScript(location.href, scriptBox.value), scriptImport.value);
  history.replaceState(history.state, "", link);
  try {
    await navigator.clipboard.writeText(link);
    say("Copied the link to the clipboard.", 5);
  } catch (error) {
    say(`Copying the link failed (${error.message}); it is in the address bar.`, 10);
  }
});

const RideSocket = rideSocketClass(() => runtime.connect());
window.WebSocket = class extends RideSocket {
  constructor(url) {
    super(url);
    // RIDE handles received messages from a queue it runs at most 20 ms later; the delay lets it
    // apply the session log before the overlay hands over the session.
    const observe = readinessTracker(() => {
      this.removeEventListener("message", onMessage);
      setTimeout(() => {
        show({ state: "ready" });
        recordStart(local);
        const lines = [...(waiting ?? []), ...scriptLines(startScript)];
        waiting = undefined;
        startScript = "";
        runLines(lines);
      }, 100);
    });
    const onMessage = (event) => observe(event.data);
    this.addEventListener("message", onMessage);
    // The number of idle prompts so far: each executed line ends with one. RIDE shows a fresh
    // prompt as soon as the input echo arrives, before the interpreter reports it is busy, so tests
    // tell that a line has finished by this count.
    const root = document.documentElement;
    root.dataset.rdPrompts ??= "0";
    this.addEventListener("message", (event) => {
      if (event.data === '["SetPromptType",{"type":1}]') root.dataset.rdPrompts = String(Number(root.dataset.rdPrompts) + 1);
    });
    this.addEventListener("close", (event) => show({ state: "closed", detail: event.reason || undefined }));
  }
};

// "Files", first in RIDE's menu bar, opens the Files panel.
// A failed import from the panel is reported for a while only: the link stays in the panel.
// Source files imported, uploaded or dropped on their own are loaded into the workspace.
const filesPanel = createFilesPanel({
  fs: files,
  changed: (paths) => hostChanged(paths),
  importUrl: async (link) => {
    const { ok, sources } = await importAll([link], { failureSeconds: 15 });
    loadSources(sources);
    return ok;
  },
  uploaded: loadSources,
  copyPath: async (path) => {
    try {
      await navigator.clipboard.writeText(path);
      say(`Copied ${path} to the clipboard.`, 5);
    } catch (error) {
      say(`Copying ${path} failed (${error.message}).`, 10);
    }
  },
});
addFilesMenu(D, () => filesPanel.toggle());
// Folders on the user's disk, where the browser supports it. rideDyalogMountLocal mounts a
// directory handle obtained otherwise (the browser check uses a private-file-system folder).
const localFolders = createLocalFolders({ mount: (path, fs) => runtime.mount(path, fs) });
window.rideDyalogMountLocal = (handle) => localFolders.mountHandle(handle);

// Other tabs of the site reach HTTP servers in this tab's guest at <site>/port/<n>/ (sw.js). The
// nudge is RIDE's request for the SI stack, which RIDE itself sends; its reply only refreshes the
// status bar's ⎕SI count.
if ("serviceWorker" in navigator) {
  serveRelay(navigator.serviceWorker, (port, path, init) => runtime.request(port, path, init), {
    nudge: () => globalThis.D?.send?.("GetSIStack", {}),
  });
}

if (assets && await window.rideDyalogIsolation !== "reloading") {
  runtime.start().catch(() => {});
  window.rideDyalogShimReady();
}
