// A script: lines of APL that ?q=<script> runs once the session is ready, and that the Files
// panel's Script box holds, runs and shares (page.mjs), with the link its permalink imports.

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

// The address with `part` as the parameter `name`, in place of the first parameter of that name or
// after the others, or without that parameter for no part. The address is taken as written, so the
// other parameters keep their spelling and readable values stay readable.
function withParameter(href, name, part) {
  const hashAt = href.indexOf("#");
  const fragment = hashAt < 0 ? "" : href.slice(hashAt);
  const address = hashAt < 0 ? href : href.slice(0, hashAt);
  const queryAt = address.indexOf("?");
  const base = queryAt < 0 ? address : address.slice(0, queryAt);
  const parts = queryAt < 0 ? [] : address.slice(queryAt + 1).split("&").filter(Boolean);
  const at = parts.findIndex((p) => p.split("=")[0] === name);
  if (at < 0) {
    if (part) parts.push(part);
  } else if (part) {
    parts[at] = part;
  } else {
    parts.splice(at, 1);
  }
  return `${base}${parts.length ? `?${parts.join("&")}` : ""}${fragment}`;
}

// The address with the script as q, or without q for a script without lines.
export const withScript = (href, text) => withParameter(href, "q", scriptLines(text).length ? `q=${encode(text)}` : undefined);

// A link as the value of import (files-mode.mjs reads it with URLSearchParams): characters that
// mean something else in a query (&, #, +, %, spaces) or are not safe in a URL are
// percent-encoded; the rest of the link stays as written.
const LINK = /[A-Za-z0-9\-._~!$'()*,;:@/?=]/;
const encodeLink = (link) => [...link].map((c) => (LINK.test(c) || (c > "\x7f" && VISIBLE.test(c)) ? c : encodeURIComponent(c))).join("");

// The address with the link to import as import, or without import for an empty link.
export function withImport(href, link) {
  const trimmed = link.trim();
  return withParameter(href, "import", trimmed ? `import=${encodeLink(trimmed)}` : undefined);
}
