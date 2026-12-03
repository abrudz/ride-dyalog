import { test } from "node:test";
import assert from "node:assert/strict";
import { transformIndex } from "../src/index-html.mjs";

// The parts of RIDE's index.html that the transformation depends on, in their upstream form.
const RIDE_INDEX = `<!doctype html>
<html>
<head>
  <title></title>
  <meta charset=utf-8>
  <meta http-equiv="Content-Security-Policy" content="script-src 'self' 'unsafe-inline'">
  <link rel=stylesheet href='style/bootstrap.css'>
  <script src="lib/fontawesome-all.min.js" defer></script>
</head>
<body>
<div id=splash></div>
<script src=node_modules/jquery/dist/jquery.min.js                    ></script>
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
  const preInit = html.indexOf("src/pre_init.js");
  const gate = html.indexOf("rideDyalogShimReady");
  assert.ok(preInit >= 0 && gate > preInit, "the gate follows pre_init.js, which creates D.mop");
  assert.ok(gate < html.indexOf("src/syntax_info.js"), "the gate precedes the rest of RIDE");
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

test("declares the site's favicon by a relative URL, so the browser does not ask the origin root", () => {
  assert.match(transformIndex(RIDE_INDEX), /<link rel="icon" href="favicon\.png">/);
});

test("gives the page a title", () => {
  assert.match(transformIndex(RIDE_INDEX), /<title>[^<]+<\/title>/);
});

test("leaves RIDE's own scripts in place and in order", () => {
  const html = transformIndex(RIDE_INDEX);
  const order = ["jquery.min.js", "_/version.js", "src/pre_init.js", "src/syntax_info.js", "src/init.js"].map((s) => html.indexOf(s));
  assert.ok(order.every((index, i) => index >= 0 && (i === 0 || index > order[i - 1])));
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

test("adds Import from URL to the Files panel, with a hidden field for the link", () => {
  const panel = filesPanel(transformIndex(RIDE_INDEX));
  assert.match(panel, /<button id="rdfilesimport" type="button">Import from URL<\/button>/);
  assert.match(panel, /<form id="rdfilesimportform"[^>]*hidden[^>]*>/);
  assert.match(panel, /<input id="rdfilesurl" type="url"[^>]*required/);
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
