// A script: lines of APL that ?q=<script> runs once the session is ready, and that the Files
// panel's Script box holds, runs and shares (page.mjs).

const isScriptParameter = (part) => part.split("=")[0] === "q";

// q is read with + as a plus sign, which APL needs more often than a space (%20). Text that is not
// valid percent-encoding stays as written.
export function scriptFromSearch(search) {
  const part = search.replace(/^\?/, "").split("&").find(isScriptParameter);
  const value = part?.includes("=") ? part.slice(part.indexOf("=") + 1) : "";
  return value.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return run;
    }
  });
}

// Blank lines do nothing in the session, so they are not sent.
export const scriptLines = (text) => text.split(/\r?\n/).filter((line) => line.trim());

// Characters outside ASCII that show as themselves (APL glyphs among them) stay readable in a link;
// everything else that is not safe in a URL is percent-encoded.
const VISIBLE = /[\p{L}\p{M}\p{N}\p{P}\p{S}]/u;
const encode = (text) => [...text].map((c) => (c > "\x7f" && VISIBLE.test(c) ? c : encodeURIComponent(c))).join("");

// The address with the script as q, in place of any q it has, or without q for a script without
// lines. The other parameters keep their spelling.
export function withScript(href, text) {
  const url = new URL(href);
  const fragment = url.hash;
  const parts = url.search.slice(1).split("&").filter(Boolean);
  const script = scriptLines(text).length ? `q=${encode(text)}` : undefined;
  const at = parts.findIndex(isScriptParameter);
  if (at < 0) {
    if (script) parts.push(script);
  } else if (script) {
    parts[at] = script;
  } else {
    parts.splice(at, 1);
  }
  url.search = "";
  url.hash = "";
  return `${url.href}${parts.length ? `?${parts.join("&")}` : ""}${fragment}`;
}
