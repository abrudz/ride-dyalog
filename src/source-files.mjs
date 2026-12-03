// APL source files, which the page loads into the workspace when they arrive on their own: uploaded,
// dropped at the top of the working folder, or imported from a link (page.mjs). Files inside a
// folder or a zip are part of something larger, such as a project for Link, and stay files.
const SOURCE = /^\/[^/]+\.(?:apl[foncia]|dyalog)$/;

export const isSourceFile = (path) => SOURCE.test(path);

// The session line that loads a source file: ]Get with its path relative to the working folder,
// Dyalog's current directory. User commands separate arguments at spaces and take ' and " as
// quotes, so a path with any of them is quoted, with " unless it holds one.
export function getLine(path) {
  const relative = `.${path}`;
  if (!/[\s'"]/.test(relative)) return `]Get ${relative}`;
  return relative.includes('"') ? `]Get '${relative}'` : `]Get "${relative}"`;
}
