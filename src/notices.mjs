// Assembles THIRD-PARTY-NOTICES.txt for the site from the licence files of what it ships: RIDE
// (tauride's browser bundle), the site's own bundled libraries, and the unkernel SDK. The bundle's
// lib/ files and the libraries it ships are covered by its licence and third-party notices as
// tauride distributes them.
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

// A library offered under a choice of licences ships a file for each.
const LICENCE_FILES = ["LICENSE", "LICENSE.txt", "LICENSE.md", "LICENCE", "license", "LICENSE-MIT.txt", "LICENSE-Apache.txt"];
const NOTICE_FILES = ["ThirdPartyNotices.txt", "NOTICE", "NOTICE.txt"];

const readOptional = (path) => readFile(path, "utf8").catch(() => undefined);

function section(title, ...bodies) {
  return [`${title}\n${"=".repeat(Math.max(title.length, 40))}`, ...bodies.filter(Boolean).map((b) => b.trim())].join("\n\n");
}

async function library(root, name, contents) {
  const dir = join(root, "node_modules", name);
  const pkg = JSON.parse(await readFile(join(dir, "package.json"), "utf8"));
  const texts = [];
  for (const file of [...LICENCE_FILES, ...NOTICE_FILES]) {
    const text = await readOptional(join(dir, file));
    if (text) texts.push(text);
  }
  if (!texts.length) {
    texts.push(`Licensed under ${pkg.license ?? "an unstated licence"}. Source and licence: ${pkg.homepage ?? pkg.repository?.url ?? pkg.repository ?? "see the package"}.`);
  }
  return section(`${pkg.name} ${pkg.version}`, ...texts, contents);
}

// The bundle's Monaco scripts have components compiled in that its third-party notices do not
// list (DOMPurify); their licence headers say what they are and where their licences are.
async function monacoHeaders(ride) {
  const dir = join(ride, "_", "monaco");
  const names = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(".js")).sort();
  const headers = new Set();
  for (const name of names) {
    for (const [, header] of (await readFile(join(dir, name), "utf8")).matchAll(/(@license\b[^\n]*?)\s*\*[/)]/g)) headers.add(header.trim());
  }
  return headers.size ? `Compiled into the Monaco bundle (_/monaco/):\n\n${[...headers].join("\n")}` : undefined;
}

// `ride`: the extracted browser bundle. `site`: libraries the site bundles itself, as
// { root, names, contents } with root holding node_modules; contents[name] says what a library
// contains that its licence files do not cover.
export async function buildNotices({ ride, sdk, site = { root: undefined, names: [] } }) {
  const parts = [
    "THIRD-PARTY SOFTWARE NOTICES\n\nThis site distributes the components listed below under their own licences. The Dyalog APL\ninterpreter on the interpreter disk image (dyalog.ext4) is covered by licences/dyalog.txt.",
    section(
      "RIDE, browser bundle of tauride (https://github.com/xpqz/tauride)",
      await readFile(join(ride, "licence"), "utf8"),
      await readOptional(join(ride, "ThirdPartyNotices.txt")),
      await monacoHeaders(ride),
    ),
  ];
  for (const name of site.names) parts.push(await library(site.root, name, site.contents?.[name]));
  parts.push(section(
    "unkernel (https://github.com/pithings/unkernel)",
    await readOptional(join(sdk, "LICENSE")),
    await readOptional(join(sdk, "LICENSE-MIT")),
    await readOptional(join(sdk, "THIRD-PARTY.md")),
  ));
  return `${parts.join("\n\n\n")}\n`;
}
