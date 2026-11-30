// Page entry point: boots the in-browser interpreter, installs the RIDE socket as
// window.WebSocket, then lets RIDE start (see the gate in index-html.mjs). Status is shown in
// the #rdboot overlay and mirrored to <html data-rd-state> for tests.
import * as sdk from "./sdk/web.mjs";
import { createRuntime } from "./boot.mjs";
import { readinessTracker } from "./readiness.mjs";
import { SNAPSHOT_FILE } from "./snapshot.mjs";
import { rideSocketClass } from "./ws-shim.mjs";

const el = (id) => document.getElementById(id);
const overlay = el("rdboot");
const message = el("rdbootmsg");
const progress = el("rdbootprogress");
const detail = el("rdbootdetail");
const restart = el("rdbootrestart");
restart.addEventListener("click", () => location.reload());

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
const FINAL = new Set(["unsupported", "exited", "failed", "closed"]);
const mib = (bytes) => `${(bytes / 2 ** 20).toFixed(1)} MiB`;
let state;

function show(status) {
  // The first final state explains what happened; later ones are consequences of it.
  if (FINAL.has(state)) return;
  state = status.state;
  document.documentElement.dataset.rdState = state;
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
  restart.hidden = !FINAL.has(state) || state === "unsupported";
}

show({ state: "loading" });
const asset = (name) => new URL(`../disk/${name}`, import.meta.url).href;
// ?cold skips the snapshot and boots Linux and Dyalog from scratch.
const runtime = createRuntime({
  sdk,
  assets: { distro: asset("debian.erofs"), disk: asset("dyalog.ext4"), snapshot: asset(SNAPSHOT_FILE) },
  cold: new URLSearchParams(location.search).has("cold"),
  onStatus: show,
});

const RideSocket = rideSocketClass(() => runtime.connect());
window.WebSocket = class extends RideSocket {
  constructor(url) {
    super(url);
    // RIDE handles received messages from a queue it runs at most 20 ms later; the delay lets it
    // apply the session log before the overlay hands over the session.
    const observe = readinessTracker(() => {
      this.removeEventListener("message", onMessage);
      setTimeout(() => show({ state: "ready" }), 100);
    });
    const onMessage = (event) => observe(event.data);
    this.addEventListener("message", onMessage);
    this.addEventListener("close", (event) => show({ state: "closed", detail: event.reason || undefined }));
  }
};

if (await window.rideDyalogIsolation !== "reloading") {
  runtime.start().catch(() => {});
  window.rideDyalogShimReady();
}
