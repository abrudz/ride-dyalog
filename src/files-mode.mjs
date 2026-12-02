// How the page treats the saved files, from its address: ?reset clears them before the VM starts,
// ?transient neither loads nor keeps them.
export function filesMode(search) {
  const parameters = new URLSearchParams(search);
  return { reset: parameters.has("reset"), transient: parameters.has("transient") };
}

// The address without ?reset, so that reloading after a reset does not clear again.
// The other parameters keep their spelling (URLSearchParams would write ?cold as ?cold=).
export function withoutReset(href) {
  const url = new URL(href);
  const kept = url.search.slice(1).split("&").filter((part) => part && part.split("=")[0] !== "reset");
  url.search = kept.length ? `?${kept.join("&")}` : "";
  return url.href;
}

export function withoutParameters(href, names) {
  throw new Error("not implemented");
}
