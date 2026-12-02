// How the page treats the saved files, from its address: ?reset clears them before the VM starts,
// ?transient neither loads nor keeps them, ?import=<url> brings in the file at a link.
export function filesMode(search) {
  const parameters = new URLSearchParams(search);
  return { reset: parameters.has("reset"), transient: parameters.has("transient"), import: parameters.get("import") ?? undefined };
}

// The address without the given parameters, so that a reload does not reset or import again.
// The other parameters keep their spelling (URLSearchParams would write ?cold as ?cold=).
export function withoutParameters(href, names) {
  const url = new URL(href);
  const kept = url.search.slice(1).split("&").filter((part) => part && !names.includes(decodeURIComponent(part.split("=")[0])));
  url.search = kept.length ? `?${kept.join("&")}` : "";
  return url.href;
}

export const withoutReset = (href) => withoutParameters(href, ["reset"]);
