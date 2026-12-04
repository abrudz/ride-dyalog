// Assembles THIRD-PARTY-NOTICES.txt for the site from the licence files of what it ships: RIDE,
// the libraries RIDE loads from node_modules, the site's own bundled libraries, and the unkernel
// SDK. RIDE's own lib/ files are
// covered by RIDE's licence notice as RIDE distributes them.
import { readFile } from "node:fs/promises";
import { join } from "node:path";

// A library offered under a choice of licences ships a file for each.
const LICENCE_FILES = ["LICENSE", "LICENSE.txt", "LICENSE.md", "LICENCE", "license", "LICENSE-MIT.txt", "LICENSE-Apache.txt"];
const NOTICE_FILES = ["ThirdPartyNotices.txt", "NOTICE", "NOTICE.txt"];

const readOptional = (path) => readFile(path, "utf8").catch(() => undefined);

function section(title, ...bodies) {
  return [`${title}\n${"=".repeat(Math.max(title.length, 40))}`, ...bodies.filter(Boolean).map((b) => b.trim())].join("\n\n");
}

async function library(ride, name, contents) {
  const dir = join(ride, "node_modules", name);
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

// `site`: libraries the site bundles itself, as { root, names, contents } with root holding
// node_modules; contents[name] says what a library contains that its licence files do not cover.
export async function buildNotices({ ride, sdk, libraries, site = { root: undefined, names: [] } }) {
  const parts = [
    "THIRD-PARTY SOFTWARE NOTICES\n\nThis site distributes the components listed below under their own licences. The Dyalog APL\ninterpreter on the interpreter disk image (dyalog.ext4) is covered by licences/dyalog.txt.",
    section("RIDE (https://github.com/Dyalog/ride)", await readFile(join(ride, "licence"), "utf8")),
  ];
  for (const name of libraries) parts.push(await library(ride, name));
  for (const name of site.names) parts.push(await library(site.root, name, site.contents?.[name]));
  parts.push(section(
    "unkernel (https://github.com/pithings/unkernel)",
    await readOptional(join(sdk, "LICENSE")),
    await readOptional(join(sdk, "LICENSE-MIT")),
    await readOptional(join(sdk, "THIRD-PARTY.md")),
  ));
  return `${parts.join("\n\n\n")}\n`;
}
