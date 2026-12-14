import { test } from "node:test";
import assert from "node:assert/strict";
import { transformIndex } from "../src/index-html.mjs";

// The parts of the index.html in tauride's browser bundle that the transformation depends on, in
// their upstream form.
const RIDE_INDEX = `<!doctype html>
<html>
<head>
  <title></title>
  <meta charset=utf-8>
  <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'">
  <link rel=stylesheet href='style/bootstrap.css'>
  <script defer src="lib/fontawesome-all.min.js"></script>
</head>
<body>
<noscript>JavaScript is not enabled.</noscript>
<script>
  if(typeof require !== 'undefined') { var nodeRequire = require; delete require; }
</script>
<script src=node_modules/jquery/dist/jquery.min.js                    ></script>
<!-- <script src=node_modules/golden-layout/dist/goldenlayout.min.js       ></script> -->
<script src=lib/goldenlayout.min.js                                   ></script>
<link rel="stylesheet" href="_/monaco/monaco.css">
<script src="_/monaco/monaco.js"></script>
<script>
  self.module = undefined;
</script>

<!--Ride UI-->
<script src=_/version.js      ></script>
<script src=src/pre_init.js   ></script>
<script src=src/syntax_info.js></script>
<script src=src/init.js       ></script>

</body>

</html>
`;

const scripts = (html) => [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
const csp = (html) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)">/.exec(html)?.[1];
const directive = (policy, name) => policy.split(";").map((d) => d.trim()).find((d) => d.startsWith(`${name} `));

test("keeps RIDE's script policy and adds WebAssembly compilation", () => {
  const scriptSrc = directive(csp(transformIndex(RIDE_INDEX)), "script-src");
  for (const source of ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'"]) assert.ok(scriptSrc.includes(source), source);
});

test("allows same-origin and blob workers", () => {
  const workerSrc = directive(csp(transformIndex(RIDE_INDEX)), "worker-src");
  assert.ok(workerSrc.includes("'self'") && workerSrc.includes("blob:"));
});

test("has exactly one Content-Security-Policy", () => {
  assert.equal(transformIndex(RIDE_INDEX).match(/Content-Security-Policy/g).length, 1);
});

test("registers the isolation service worker before any other script", () => {
  assert.match(scripts(transformIndex(RIDE_INDEX))[0], /src="sw-register\.js"/);
});

test("loads the page module", () => {
  assert.ok(scripts(transformIndex(RIDE_INDEX)).some((s) => /type="module"/.test(s) && /src="rd\/page\.mjs"/.test(s)));
});

test("holds RIDE's start-up until the page module signals that the RIDE socket is installed", () => {
  const html = transformIndex(RIDE_INDEX);
  const preInit = html.search(/<script src=src\/pre_init\.js/);
  const gate = html.indexOf("rideDyalogShimReady");
  assert.ok(preInit >= 0 && gate > preInit, "the gate follows pre_init.js, which creates D.mop");
  assert.ok(gate < html.search(/<script src=src\/syntax_info\.js/), "the gate precedes the rest of RIDE");
  assert.match(html.slice(gate - 200, gate + 200), /D\.mop\s*=/);
});

test("adds a notice for an open page whose disk images a deployment has replaced", () => {
  assert.match(transformIndex(RIDE_INDEX), /<div id="rdupdate"[^>]*hidden[^>]*>/);
});

test("adds a hidden notice about the saved files", () => {
  assert.match(transformIndex(RIDE_INDEX), /<div id="rdnote"[^>]*hidden[^>]*>/);
});

test("adds a hidden button to clear the saved files to the boot overlay", () => {
  const html = transformIndex(RIDE_INDEX);
  const overlay = html.slice(html.indexOf('<div id="rdboot"'), html.indexOf('<div id="rdnote"'));
  assert.match(overlay, /<button id="rdbootclear"[^>]*hidden[^>]*>/);
});

test("adds a line for the network proxy to the boot overlay", () => {
  const html = transformIndex(RIDE_INDEX);
  const overlay = html.slice(html.indexOf('<div id="rdboot"'), html.indexOf('<div id="rdnote"'));
  assert.match(overlay, /id="rdbootnet"/);
});

test("maps the zip library to the site's copy before the page module", () => {
  const html = transformIndex(RIDE_INDEX);
  const map = /<script type="importmap">([^<]*)<\/script>/.exec(html);
  assert.ok(map, "an import map");
  assert.equal(JSON.parse(map[1]).imports.fflate, "./rd/vendor/fflate.mjs");
  assert.ok(map.index < html.indexOf('src="rd/page.mjs"'));
});

test("adds a hidden Files panel", () => {
  assert.match(transformIndex(RIDE_INDEX), /<div id="rdfiles"[^>]*hidden[^>]*>/);
});

test("adds a hidden section for local folders to the Files panel", () => {
  const html = transformIndex(RIDE_INDEX);
  const panel = html.slice(html.indexOf('<div id="rdfiles"'), html.indexOf('<div id="rdnote"'));
  assert.match(panel, /<section id="rdlocal"[^>]*hidden[^>]*>/);
});

test("adds the boot status overlay", () => {
  assert.match(transformIndex(RIDE_INDEX), /<div id="rdboot"[^>]*>/);
});

const overlay = (html) => html.slice(html.indexOf('<div id="rdboot"'), html.indexOf('<div id="rdfiles"'));

test("heads the boot overlay with the page's title", () => {
  const html = transformIndex(RIDE_INDEX);
  const title = /<title>([^<]+)<\/title>/.exec(html)[1];
  assert.equal(title, "Dyalog APL in the browser");
  assert.match(overlay(html), new RegExp(`<h1>${title}</h1>`));
});

test("shows a spinning indicator in the boot overlay, slower for those who ask for reduced motion", () => {
  const html = transformIndex(RIDE_INDEX);
  assert.match(overlay(html), /<div id="rdbootspinner"[^>]*><\/div>/);
  assert.match(html, /#rdbootspinner\s*\{[^}]*animation:[^}]*infinite/);
  assert.match(html, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*#rdbootspinner\s*\{[^}]*animation-duration/);
});

test("adds a hidden first-load message to the boot overlay: what is downloaded, and that it can take a minute", () => {
  assert.match(overlay(transformIndex(RIDE_INDEX)), /<p id="rdbootfirst" hidden>[^<]*19 MiB[^<]*can take a minute[^<]*<\/p>/);
});

test("declares the site's favicon by a relative URL, so the browser does not ask the origin root", () => {
  assert.match(transformIndex(RIDE_INDEX), /<link rel="icon" href="favicon\.png">/);
});

test("gives the page a title", () => {
  assert.match(transformIndex(RIDE_INDEX), /<title>[^<]+<\/title>/);
});

test("leaves RIDE's own scripts in place and in order", () => {
  const sources = scripts(transformIndex(RIDE_INDEX)).join("\n");
  const order = ["jquery.min.js", "lib/goldenlayout.min.js", "_/monaco/monaco.js", "_/version.js", "src/pre_init.js", "src/syntax_info.js", "src/init.js"]
    .map((s) => sources.indexOf(s));
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])));
});

const preloads = (html) => [...html.matchAll(/<link rel="preload" as="script" href="([^"]*)">/g)];

test("asks for RIDE's scripts, in order, before the page runs any script", () => {
  const html = transformIndex(RIDE_INDEX);
  const links = preloads(html);
  assert.deepEqual(links.map((m) => m[1]),
    ["node_modules/jquery/dist/jquery.min.js", "lib/goldenlayout.min.js", "_/monaco/monaco.js", "_/version.js", "src/pre_init.js",
      "src/syntax_info.js", "src/init.js"]);
  assert.ok(links.at(-1).index < html.search(/<script\b/));
});

test("does not ask for a script that RIDE has commented out", () => {
  assert.ok(!preloads(transformIndex(RIDE_INDEX)).some((m) => m[1].includes("node_modules/golden-layout")));
});

test("fails when RIDE's index.html no longer has the expected structure", () => {
  assert.throws(() => transformIndex(RIDE_INDEX.replace("<script src=src/pre_init.js   ></script>", "")), /pre_init/);
  assert.throws(() => transformIndex(RIDE_INDEX.replace(/<meta http-equiv[^>]*>/, "")), /Content-Security-Policy/);
});

const filesPanel = (html) => html.slice(html.indexOf('<div id="rdfiles"'), html.indexOf('<div id="rdnote"'));

test("labels the Files panel's zip actions Upload zip and Download zip", () => {
  const panel = filesPanel(transformIndex(RIDE_INDEX));
  assert.match(panel, /<label>Upload zip<input id="rdfileszip"/);
  assert.match(panel, /<button id="rdfilesdownloadall" type="button">Download zip<\/button>/);
});

// The Files panel's caption, and its sections in order.
function panelParts() {
  const [caption, ...sections] = filesPanel(transformIndex(RIDE_INDEX)).split("<section");
  return { caption, sections };
}

test("captions the Files panel Files, with only the close button beside it", () => {
  assert.match(panelParts().caption, /<header><strong>Files<\/strong><button id="rdfilesclose"[^>]*>×<\/button><\/header>/);
});

test("gives the Files panel the sections Script, Uploaded files and Local folders, in that order, each with a heading", () => {
  const headings = panelParts().sections.map((section) => /<p class="rd-heading">(?:<strong>|<label[^>]*>)([^<]*)/.exec(section)?.[1]);
  assert.deepEqual(headings, ["Script", "Uploaded files", "Local folders"]);
});

test("follows the Script heading with when the script runs", () => {
  const [script] = panelParts().sections;
  assert.match(script, /<p class="rd-heading"><label for="rdscript">Script<\/label> <span>runs when its permalink is opened<\/span><\/p>/);
});

test("follows the Uploaded files heading with the working folder's path", () => {
  const [, uploaded] = panelParts().sections;
  assert.match(uploaded, /<p class="rd-heading"><strong>Uploaded files<\/strong> <code id="rdfileswhere"[^>]*>\/home\/user\/files<\/code><\/p>/);
});

test("shows the field for a link with an Import from URL button, and no button to show the field", () => {
  const [, uploaded] = panelParts().sections;
  assert.match(uploaded, /<form id="rdfilesimportform" class="rd-import">/);
  assert.match(uploaded, /<input id="rdfilesurl" type="url"[^>]*required/);
  assert.match(uploaded, /<button type="submit">Import from URL<\/button>/);
  assert.doesNotMatch(filesPanel(transformIndex(RIDE_INDEX)), /id="rdfilesimport"/);
});

test("orders Uploaded files as uploads, the link field, the file list with the drop hint inside it, then Download zip and Remove all", () => {
  const [, uploaded] = panelParts().sections;
  const order = ['id="rdfilesupload"', 'id="rdfilesimportform"', 'id="rdfilestree"', 'id="rdfilesdownloadall"', 'id="rdfilesremoveall"']
    .map((s) => uploaded.indexOf(s));
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])), JSON.stringify(order));
  assert.match(uploaded, /<div id="rdfilestree" class="rd-tree"><div id="rdfilesrows"><\/div><p class="rd-drop">Drop files or folders here to upload them\.<\/p><\/div>/);
});

test("puts Remove all to the right of Download zip", () => {
  const [, uploaded] = panelParts().sections;
  assert.match(uploaded,
    /<div class="rd-actions"><button id="rdfilesdownloadall" type="button">Download zip<\/button><button id="rdfilesremoveall" type="button">Remove all<\/button><\/div>/);
});

test("lets the working folder's path and the local folders' path be copied, by pointer or keyboard", () => {
  const panel = filesPanel(transformIndex(RIDE_INDEX));
  for (const [id, path] of [["rdfileswhere", "/home/user/files"], ["rdlocalwhere", "/home/user/local"]]) {
    const tag = new RegExp(`<code id="${id}"[^>]*>`).exec(panel)?.[0] ?? "";
    assert.match(tag, new RegExp(`data-copy="${path}"`), id);
    assert.match(tag, /tabindex="0"/, id);
    assert.match(tag, /role="button"/, id);
  }
  assert.match(transformIndex(RIDE_INDEX), /#rdfiles \[data-copy\]\s*\{[^}]*cursor:\s*pointer/);
});

test("follows the Local folders heading with their path, offers Add local folder and lists them like the files, without a description", () => {
  const [, , local] = panelParts().sections;
  assert.match(local, /<p class="rd-heading"><strong>Local folders<\/strong> <code id="rdlocalwhere"[^>]*>\/home\/user\/local<\/code><\/p>/);
  assert.match(local, /<button id="rdlocalopen" type="button">Add local folder<\/button>/);
  assert.match(local, /<div id="rdlocallist" class="rd-tree"><\/div>/);
  assert.doesNotMatch(local, /rd-hint/);
});

test("puts a box for the links to import above the Script box, in the panel's font, neither APL nor monospace", () => {
  const [script] = panelParts().sections;
  assert.match(script,
    /<textarea id="rdscriptimport"[^>]*placeholder="URLs to import"[^>]*><\/textarea>\s*<textarea id="rdscript"/);
  assert.match(script, /<textarea id="rdscriptimport"[^>]*spellcheck="false"/);
  assert.doesNotMatch(transformIndex(RIDE_INDEX), /#rdscriptimport\b[^{]*\{[^}]*font-family:\s*(?:apl\b|monospace)/);
  assert.match(transformIndex(RIDE_INDEX), /#rdscriptimport\s*\{[^}]*font:\s*inherit/);
});

// The CSS rules of the page's style element whose declarations include `property`, by selector,
// comments aside.
const rulesSetting = (property) => [...transformIndex(RIDE_INDEX).replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^}]*)\}/g)]
  .filter(([, , body]) => new RegExp(`(^|;)\\s*${property}\\s*:`).test(body))
  .flatMap(([, selectors, body]) => selectors.split(",").map((selector) => ({ selector: selector.trim(), body })));

test("puts the file list's download and delete buttons in a monospace font", () => {
  const monospace = rulesSetting("font-family").filter(({ body }) => /font-family:\s*monospace/.test(body)).map(({ selector }) => selector);
  assert.ok(monospace.includes("#rdfiles .rd-row .rd-download"), monospace.join(" | "));
  assert.ok(monospace.includes("#rdfiles .rd-row .rd-delete"), monospace.join(" | "));
});

test("leaves the other buttons of the lists' rows, Local folders' included, in the panel's font", () => {
  const rowButtons = rulesSetting("font-family").filter(({ selector }) => /\.rd-row\b/.test(selector) && !/\.rd-(download|delete)\b/.test(selector));
  assert.deepEqual(rowButtons, []);
});

test("follows the Script box with Permalink and Run, Run at the row's end", () => {
  const [script] = panelParts().sections;
  assert.match(script, /<button id="rdscriptpermalink" type="button">Permalink<\/button>\s*<button id="rdscriptrun" type="button">Run<\/button>/);
  assert.match(transformIndex(RIDE_INDEX), /#rdscriptrun\s*\{[^}]*margin-left:\s*auto/);
});

test("adds a Script box in RIDE's APL font, with Permalink and Run, to the Files panel", () => {
  const html = transformIndex(RIDE_INDEX);
  const panel = filesPanel(html);
  assert.match(panel, /<label for="rdscript">Script<\/label>/);
  assert.match(panel, /<textarea id="rdscript"[^>]*spellcheck="false"/);
  assert.match(panel, /<button id="rdscriptpermalink" type="button">Permalink<\/button>/);
  assert.match(panel, /<button id="rdscriptrun" type="button">Run<\/button>/);
  assert.match(html, /#rdscript\s*\{[^}]*font-family:\s*apl\b/);
});
