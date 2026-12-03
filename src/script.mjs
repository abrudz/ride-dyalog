// A script: lines of APL that ?q=<script> runs once the session is ready, and that the Files
// panel's Script box holds, runs and shares (page.mjs), with the links its permalink imports.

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

// The address with `parts` as the parameters `name`, in place of the first parameter of that name
// or after the others; other parameters of that name are removed. The address is taken as written,
// so the other parameters keep their spelling and readable values stay readable.
function withParameter(href, name, parts) {
  const hashAt = href.indexOf("#");
  const fragment = hashAt < 0 ? "" : href.slice(hashAt);
  const address = hashAt < 0 ? href : href.slice(0, hashAt);
  const queryAt = address.indexOf("?");
  const base = queryAt < 0 ? address : address.slice(0, queryAt);
  const all = queryAt < 0 ? [] : address.slice(queryAt + 1).split("&").filter(Boolean);
  const named = (part) => part.split("=")[0] === name;
  const at = all.findIndex(named);
  const others = all.filter((part) => !named(part));
  others.splice(at < 0 ? others.length : at, 0, ...parts);
  return `${base}${others.length ? `?${others.join("&")}` : ""}${fragment}`;
}

// The address with the script as q, or without q for a script without lines.
export const withScript = (href, text) => withParameter(href, "q", scriptLines(text).length ? [`q=${encode(text)}`] : []);

// The links to import, one per line; a link may hold spaces.
export const importLinks = (text) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

// A link as the value of import (files-mode.mjs reads it with URLSearchParams): characters that
// mean something else in a query (&, #, +, %, spaces) or are not safe in a URL are
// percent-encoded; the rest of the link stays as written.
const LINK = /[A-Za-z0-9\-._~!$'()*,;:@/?=]/;
const encodeLink = (link) => [...link].map((c) => (LINK.test(c) || (c > "\x7f" && VISIBLE.test(c)) ? c : encodeURIComponent(c))).join("");

// The address with each link of `text` as an import, in order, or without import for no links.
export const withImports = (href, text) => withParameter(href, "import", importLinks(text).map((link) => `import=${encodeLink(link)}`));
