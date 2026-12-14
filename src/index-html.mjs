// Turns RIDE's index.html (tauride's browser bundle) into the page for this site. RIDE's scripts
// are left untouched; the page gains a policy that permits WebAssembly, the isolation service
// worker, the page module, a start-up gate and a boot overlay. Every edit must match exactly once,
// so a structural change upstream fails the build instead of producing a page that silently does
// not connect.

const TITLE = "Dyalog APL in the browser";

// RIDE's own script policy plus WebAssembly compilation (the VM), same-origin workers (Monaco) and
// blob workers (the VM's, which the unkernel SDK inlines).
const CSP = "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; worker-src 'self' blob:";

// pre_init.js creates D.mop (Monaco loaded) and init.js starts RIDE with D.mop.then(init). Chaining
// D.mop to the page module's signal guarantees RIDE's `new WebSocket` happens after the module has
// replaced window.WebSocket, whichever of Monaco and the module finishes loading first.
const GATE = "<script>D.mop = Promise.all([D.mop, new Promise((resolve) => { window.rideDyalogShimReady = resolve; })]).then(([monaco]) => monaco);</script>";

const FILES_WIDTH = "280px";

const OVERLAY_STYLE = `<style>
    #rdboot { position: fixed; inset: 0; z-index: 100000; display: flex; align-items: center; justify-content: center;
      background: rgba(20, 20, 20, 0.55); font: 14px/1.45 system-ui, sans-serif; }
    #rdboot[hidden] { display: none; }
    #rdboot .rdcard { background: #fff; color: #222; width: min(34em, 90vw); padding: 1.2em 1.5em; border-radius: 6px;
      box-shadow: 0 4px 24px rgba(0, 0, 0, 0.35); }
    #rdboot h1 { font-size: 1.15em; margin: 0 0 0.6em; font-weight: 600; }
    #rdboot p { margin: 0 0 0.6em; }
    /* The status line: a spinner while the page loads, then the message. */
    #rdboot .rdstatus { display: flex; align-items: center; gap: 0.6em; margin: 0 0 0.6em; }
    #rdboot .rdstatus p { margin: 0; }
    #rdbootspinner { flex: none; width: 1em; height: 1em; border: 0.18em solid #ccc; border-top-color: #555; border-radius: 50%;
      animation: rdspin 0.8s linear infinite; }
    @keyframes rdspin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { #rdbootspinner { animation-duration: 3s; } }
    #rdboot progress { width: 100%; }
    #rdboot #rdbootnet { margin: 0.6em 0 0; font-size: 12px; opacity: 0.7; }
    #rdboot pre { white-space: pre-wrap; max-height: 16em; overflow: auto; font-size: 12px; background: #f3f3f3; padding: 0.5em; }
    .rdnotice { position: fixed; bottom: 2.5em; z-index: 100000; max-width: 26em; padding: 0.8em 1em;
      background: #fff8d6; color: #222; border: 1px solid #c9b458; border-radius: 6px; font: 13px/1.4 system-ui, sans-serif;
      box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25); }
    .rdnotice[hidden] { display: none; }
    .rdnotice button { margin-top: 0.5em; }
    #rdupdate { right: 1em; }
    #rdnote { left: 1em; }
    /* The open Files panel spans the window's height at the left; RIDE (menu bar, language bar, IDE
       area, status bar) moves to its right. RIDE positions its menu drop-downs under their items. */
    #rdfiles { position: fixed; left: 0; top: 0; bottom: 0; width: ${FILES_WIDTH}; z-index: 150;
      display: flex; flex-direction: column; box-sizing: border-box; padding: 0.5em; gap: 0.5em; overflow-y: auto;
      background: #f7f7f7; color: #222; border-right: 1px solid #ccc; font: 13px/1.4 system-ui, sans-serif; }
    #rdfiles[hidden] { display: none; }
    .rd-files-open #ide, .rd-files-open #sb { left: ${FILES_WIDTH}; }
    .rd-files-open .menu, .rd-files-open #lb { margin-left: ${FILES_WIDTH}; }
    .rd-files-open #rdnote { left: calc(${FILES_WIDTH} + 1em); }
    /* RIDE floats its top-level submenus; "Files" is a top-level item without one (ride-menu.mjs). */
    .menu > a { float: left; padding: 0 5px; border: solid transparent 1px; }
    /* The page's own buttons do without RIDE's button style (bold, upper case, a gradient). */
    #rdfiles button, #rdfiles label, #rdboot button, #rdupdate button { text-transform: none; letter-spacing: normal; min-width: 0;
      height: auto; outline-offset: 0; }
    #rdfiles button, #rdfiles label { margin: 0; }
    #rdfiles.rd-dropping { outline: 2px dashed #4a7bd1; outline-offset: -4px; }
    #rdfiles header { display: flex; align-items: baseline; justify-content: space-between; }
    #rdfiles header strong { font-size: 1.2em; }
    #rdfiles header button { border: none; background: none; color: inherit; font-size: 1.2em; cursor: pointer; padding: 0 0.3em; }
    #rdfiles section { border-top: 1px solid #ccc; padding-top: 0.5em; display: flex; flex-direction: column; gap: 0.3em; }
    #rdfiles section[hidden] { display: none; }
    #rdfiles .rd-heading { margin: 0; }
    #rdfiles .rd-heading strong, #rdfiles .rd-heading label { font-weight: 600; color: inherit; }
    #rdfiles .rd-heading span, #rdfiles .rd-heading code { opacity: 0.7; }
    /* Paths, and names in the lists, that copy their full path in APL when clicked (files-panel.mjs). */
    #rdfiles [data-copy] { cursor: pointer; }
    #rdfiles .rd-actions { display: flex; flex-wrap: wrap; gap: 0.3em; }
    /* The page's buttons look alike: those in the panel's sections, file pickers (labels) and the
       lists' buttons included, and those of the boot overlay and the update notice. */
    #rdfiles section button, #rdfiles section .rd-actions label, #rdboot button, #rdupdate button {
      font: inherit; padding: 0.15em 0.5em; border: 1px solid #aaa; border-radius: 3px; background: #fff; color: inherit; cursor: pointer; }
    /* The file list's ↓ and × line up in a monospace font; the lists' other buttons are text buttons. */
    #rdfiles .rd-row .rd-download, #rdfiles .rd-row .rd-delete { padding: 0 0.4em; font-family: monospace; }
    #rdfiles .rd-import { display: flex; gap: 0.3em; }
    #rdfiles .rd-import input { flex: 1; min-width: 0; font: inherit; padding: 0.15em 0.3em; border: 1px solid #aaa;
      border-radius: 3px; background: #fff; color: inherit; }
    /* The Script row: Permalink, and Run at its end (#rdfiles button sets every button's margin). */
    #rdfiles .rd-script .rd-actions { flex-wrap: nowrap; }
    #rdfiles #rdscriptrun { margin-left: auto; }
    /* Uploaded files takes the panel's spare height, for its list. */
    #rdfiles .rd-uploaded { flex: 1; min-height: 14em; }
    #rdfiles .rd-tree { overflow: auto; border: 1px solid #ddd; background: #fff; }
    #rdfilestree { flex: 1; display: flex; flex-direction: column; }
    #rdlocallist { max-height: 10em; }
    #rdfiles .rd-row { display: flex; align-items: center; gap: 0.3em; padding: 0.1em 0.3em; white-space: nowrap; }
    #rdfiles .rd-row:hover { background: #eef3fb; }
    #rdfiles .rd-name { flex: 1; overflow: hidden; text-overflow: ellipsis; }
    #rdfiles .rd-dir > .rd-name { font-weight: 600; }
    #rdfiles .rd-size { opacity: 0.6; font-size: 0.9em; }
    #rdfiles .rd-empty { opacity: 0.6; padding: 0.3em; margin: 0; }
    /* The drop hint follows the rows, at the list's bottom edge however far the list is scrolled. */
    #rdfiles .rd-drop { margin: auto 0 0; padding: 0.3em; position: sticky; bottom: 0; background: inherit; color: #888; }
    /* The links to import, one per line, in the panel's font, and the script's APL lines, in RIDE's APL font. */
    #rdscript, #rdscriptimport { box-sizing: border-box; width: 100%; resize: vertical; padding: 0.3em; border: 1px solid #aaa;
      border-radius: 3px; background: #fff; color: inherit; white-space: pre; overflow: auto; }
    #rdscriptimport { font: inherit; min-height: 3.2em; }
    #rdscript { font-family: apl, monospace; font-size: 15px; line-height: 1.3; min-height: 5em; }
    @media (prefers-color-scheme: dark) {
      #rdfiles { background: #252526; color: #ddd; border-color: #444; }
      #rdfiles section { border-color: #444; }
      #rdfiles .rd-tree, #rdscript, #rdscriptimport { background: #1e1e1e; border-color: #444; }
      #rdfiles section button, #rdfiles section .rd-actions label, #rdfiles .rd-import input, #rdboot button, #rdupdate button {
        background: #333; border-color: #555; }
      #rdfiles .rd-row:hover { background: #2a2d2e; }
    }
    @media (prefers-color-scheme: dark) {
      #rdboot .rdcard { background: #2b2b2b; color: #ddd; }
      #rdboot pre { background: #1d1d1d; }
      #rdbootspinner { border-color: #555; border-top-color: #ddd; }
      .rdnotice { background: #3a3520; color: #eee; border-color: #776a2c; }
    }
  </style>`;

const OVERLAY = `<div id="rdboot" role="status" aria-live="polite">
  <div class="rdcard">
    <h1>${TITLE}</h1>
    <div class="rdstatus"><div id="rdbootspinner" aria-hidden="true"></div><p id="rdbootmsg">Loading</p></div>
    <p id="rdbootfirst" hidden>This browser has not run the site before, so it first downloads about 20 MiB: RIDE, and a Linux system with Dyalog APL ready to run in this tab. This can take a minute; later visits reuse the download.</p>
    <progress id="rdbootprogress" hidden></progress>
    <pre id="rdbootdetail" hidden></pre>
    <button id="rdbootrestart" type="button" hidden>Restart</button>
    <button id="rdbootclear" type="button" hidden>Clear saved files</button>
    <p id="rdbootnet"></p>
  </div>
</div>
<div id="rdfiles" role="region" aria-label="Files" hidden>
  <header><strong>Files</strong><button id="rdfilesclose" type="button" title="Close">×</button></header>
  <section class="rd-script">
    <p class="rd-heading"><label for="rdscript">Script</label> <span>runs when its permalink is opened</span></p>
    <textarea id="rdscriptimport" rows="2" spellcheck="false" autocomplete="off" placeholder="URLs to import" aria-label="Links to files, zips or Gists to import before the script, one per line"></textarea>
    <textarea id="rdscript" rows="4" spellcheck="false" autocomplete="off" placeholder="APL lines to run"></textarea>
    <div class="rd-actions">
      <button id="rdscriptpermalink" type="button">Permalink</button>
      <button id="rdscriptrun" type="button">Run</button>
    </div>
  </section>
  <section class="rd-uploaded">
    <p class="rd-heading"><strong>Uploaded files</strong> <code id="rdfileswhere" data-copy="/home/user/files" tabindex="0" role="button">/home/user/files</code></p>
    <div class="rd-actions">
      <label>Upload files<input id="rdfilesupload" type="file" multiple hidden></label>
      <label>Upload folder<input id="rdfilesfolder" type="file" webkitdirectory hidden></label>
      <label>Upload zip<input id="rdfileszip" type="file" accept=".zip,application/zip" hidden></label>
    </div>
    <form id="rdfilesimportform" class="rd-import">
      <input id="rdfilesurl" type="url" required placeholder="https://" aria-label="Link to a file or a zip">
      <button type="submit">Import from URL</button>
    </form>
    <div id="rdfilestree" class="rd-tree"><div id="rdfilesrows"></div><p class="rd-drop">Drop files or folders here to upload them.</p></div>
    <div class="rd-actions"><button id="rdfilesdownloadall" type="button">Download zip</button><button id="rdfilesremoveall" type="button">Remove all</button></div>
  </section>
  <section id="rdlocal" hidden>
    <p class="rd-heading"><strong>Local folders</strong> <code id="rdlocalwhere" data-copy="/home/user/local" tabindex="0" role="button">/home/user/local</code></p>
    <div class="rd-actions"><button id="rdlocalopen" type="button">Add local folder</button></div>
    <div id="rdlocallist" class="rd-tree"></div>
  </section>
</div>
<div id="rdnote" class="rdnotice" role="status" hidden></div>
<div id="rdupdate" class="rdnotice" role="status" hidden>
  This site has been updated. Files this page has not read yet are no longer available; reload to
  continue with the new version.<br>
  <button id="rdupdatereload" type="button">Reload</button>
</div>`;

function once(text, pattern, replace, what) {
  const count = typeof pattern === "string"
    ? text.split(pattern).length - 1
    : [...text.matchAll(new RegExp(pattern.source, `${pattern.flags.replace("g", "")}g`))].length;
  if (count !== 1) throw new Error(`RIDE's index.html: expected one ${what}, found ${count}`);
  return text.replace(pattern, (match) => replace(match));
}

// The sources of the classic scripts in the body, in order, leaving out those in comments.
function bodyScripts(html) {
  const body = html.slice(Math.max(0, html.search(/<body\b/))).replace(/<!--[\s\S]*?-->/g, "");
  return [...body.matchAll(/<script\b([^>]*)>/g)]
    .filter(([, attributes]) => !/\btype=["']?module\b/i.test(attributes))
    .map(([, attributes]) => /\bsrc=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attributes))
    .filter(Boolean)
    .map((match) => match[1] ?? match[2] ?? match[3]);
}

// Chrome does not fetch ahead of the parser in a document whose policy is in a meta tag, so
// RIDE's scripts, each of which holds the parser until it has run, would be fetched one after
// another. A preload link for each, ahead of the first script, asks for them all at once.
function preloadLinks(html) {
  const attribute = (value) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return bodyScripts(html).map((src) => `  <link rel="preload" as="script" href="${attribute(src)}">`).join("\n");
}

export function transformIndex(html) {
  const preloads = preloadLinks(html);
  // Without an icon link the browser asks the origin root for /favicon.ico, which on a project
  // site (user.github.io/repo/) is outside the site.
  html = once(html, /<title>[^<]*<\/title>/, () => `<title>${TITLE}</title>\n  <link rel="icon" href="favicon.png">`, "<title>");
  html = once(html, /<meta http-equiv="Content-Security-Policy" content="[^"]*">/,
    () => `<meta http-equiv="Content-Security-Policy" content="${CSP}">
${preloads}
  <script src="sw-register.js"></script>
  <script type="importmap">{"imports":{"fflate":"./rd/vendor/fflate.mjs"}}</script>
  <script type="module" src="rd/page.mjs"></script>
  ${OVERLAY_STYLE}`, "Content-Security-Policy");
  html = once(html, /<script src=src\/pre_init\.js\s*><\/script>/, (match) => `${match}\n${GATE}`, "pre_init.js script");
  html = once(html, /<body>/, (match) => `${match}\n${OVERLAY}`, "<body>");
  if (!/<script\b[^>]*>/.exec(html)[0].includes("sw-register.js")) {
    throw new Error("RIDE's index.html: a script precedes the Content-Security-Policy");
  }
  return html;
}
