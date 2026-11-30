// Page entry point: boots the in-browser interpreter, installs the RIDE socket as
// window.WebSocket, then lets RIDE start (see the gate in index-html.mjs). Status is shown in
// the #rdboot overlay and mirrored to <html data-rd-state> for tests.
import * as sdk from "./sdk/web.mjs";
import { createRuntime } from "./boot.mjs";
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
  message.textContent = MESSAGES[state] ?? "";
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
const runtime = createRuntime({
  sdk,
  assets: { distro: asset("debian.erofs"), disk: asset("dyalog.ext4") },
  onStatus: show,
});

// RIDE is usable once the interpreter shows its first idle prompt.
const isIdlePrompt = (data) => {
  if (!data.startsWith('["SetPromptType"')) return false;
  const [, args] = JSON.parse(data);
  return args.type === 1;
};

const RideSocket = rideSocketClass(() => runtime.connect());
window.WebSocket = class extends RideSocket {
  constructor(url) {
    super(url);
    const onMessage = (event) => {
      if (!isIdlePrompt(event.data)) return;
      this.removeEventListener("message", onMessage);
      show({ state: "ready" });
    };
    this.addEventListener("message", onMessage);
    this.addEventListener("close", (event) => show({ state: "closed", detail: event.reason || undefined }));
  }
};

if (await window.rideDyalogIsolation !== "reloading") {
  runtime.start().catch(() => {});
  window.rideDyalogShimReady();
}
