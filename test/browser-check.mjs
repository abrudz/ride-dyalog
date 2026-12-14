// Loads the built site in headless Chromium and checks that RIDE reaches the interpreter:
// the session evaluates 1+1, )ED opens an editor window, files on the interpreter disk read back
// with the digest prepare-guest.sh recorded, the VM opens its disk images at once, files saved in
// the working folder survive a reload, and a second tab does not save.
//   node test/browser-check.mjs [--pages] [--cold]
//     --pages  serve without isolation headers under a sub-path, as GitHub Pages does
//     --cold   force a cold boot (?cold)
//     --redeploy  once the interpreter is ready, give every file a new modification time (and so a
//                 new ETag), as a GitHub Pages deployment does, before reading the interpreter disk
// CHROME_PATH selects the browser binary; otherwise Playwright's installed Chromium is used.
import { readdir, readFile, utimes } from "node:fs/promises";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { unzipSync, zipSync } from "fflate";
import { chromium } from "playwright-core";
import { serve } from "../serve.mjs";
import { wispServer } from "./wisp-server.mjs";
import { scriptFromSearch } from "../src/script.mjs";
import { filesMode } from "../src/files-mode.mjs";

const pages = process.argv.includes("--pages");
const cold = process.argv.includes("--cold");
const redeploy = process.argv.includes("--redeploy");
const TIMEOUT_MS = 300_000;
// Messages that do not indicate a fault in this site:
// - Chrome disallows unload handlers by default and reports the ones RIDE's bundled jQuery and
//   GoldenLayout register; nothing on the page depends on them.
// - A missing favicon request.
// - The unkernel SDK reports opening its Wisp connection on the console's error level.
// - Typing an opening bracket in the session: Monaco asks the session language for the tokens of
//   the line with the bracket inserted, to decide whether to close it, and reports a token list
//   that does not cover the line. RIDE's session tokenizer (mon_apl.js) gives no tokens for the
//   line being typed. Monaco reports the mismatch and goes on; the line is typed and run as usual.
const KNOWN_NOISE = [
  /Permissions policy violation: unload is not allowed/, /favicon/, /\[net\] wisp connected: /,
  /^page error: Token length and text length do not match!\s/,
];

const { server, url } = await serve({ port: 0, pages });
// The SDK's first read of each disk image (its open) is answered FIRST_READ_DELAY_MS late, and the
// time each arrives is recorded. The page's own size probe asks for one byte and is not delayed.
const FIRST_READ_DELAY_MS = 1000;
const DISK_IMAGES = ["debian.erofs", "dyalog.ext4", "dotnet.erofs"];
const firstReads = new Map();
const [handler] = server.listeners("request");
server.removeAllListeners("request");
server.on("request", (request, response) => {
  const image = DISK_IMAGES.find((name) => request.url.split(/[?#]/)[0].endsWith(`/${name}`));
  if (!image || firstReads.has(image) || !request.headers.range || request.headers.range === "bytes=0-0") {
    handler(request, response);
    return;
  }
  firstReads.set(image, performance.now());
  setTimeout(() => handler(request, response), FIRST_READ_DELAY_MS);
});
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const started = performance.now();
const elapsed = () => `${((performance.now() - started) / 1000).toFixed(1)} s`;
const problems = [];

// Polls through reloads (the service worker reloads the page once on hosts without isolation headers).
async function until(page, predicate, what, arg) {
  const deadline = performance.now() + TIMEOUT_MS;
  for (;;) {
    try {
      const value = await page.evaluate(predicate, arg);
      if (value) return value;
    } catch (error) {
      if (!/context was destroyed|navigation/i.test(error.message)) throw error;
    }
    if (performance.now() > deadline) {
      const tail = await page.evaluate(() => globalThis.D?.ide?.wins?.[0]?.me.getValue().slice(-500) ?? "").catch(() => "");
      throw new Error(`Timed out waiting for ${what}${tail ? `; the session ends with:\n${tail}` : ""}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function ready(page) {
  const state = await until(page, () => {
    const s = document.documentElement.dataset.rdState;
    return ["ready", "failed", "unsupported", "exited"].includes(s) && s;
  }, "the interpreter").catch(async (error) => {
    const where = await page.evaluate(() => `state ${document.documentElement.dataset.rdState}, start ${document.documentElement.dataset.rdStart}: ${document.getElementById("rdboot")?.innerText}`).catch(() => "");
    throw new Error(`${error.message} (${where})`);
  });
  if (state !== "ready") {
    throw new Error(`Interpreter ${state}: ${await page.evaluate(() => document.getElementById("rdboot")?.innerText)}`);
  }
}

// insertText, not typing: RIDE's autocompletion and prefix keys act on typed characters.
// Resolves once the session text has not changed for `quietMs`: RIDE redraws the session for a
// moment after a prompt appears.
async function settled(page, quietMs = 300) {
  let last = await page.evaluate(() => D.ide.wins[0].me.getValue());
  for (const deadline = performance.now() + 10_000; performance.now() < deadline;) {
    await new Promise((resolve) => setTimeout(resolve, quietMs));
    const now = await page.evaluate(() => D.ide.wins[0].me.getValue());
    if (now === last) return;
    last = now;
  }
}

// Typed text is lost while RIDE is still applying the previous output, so typing waits until the
// session has settled, and the line is typed again until the session shows it, before Enter.
async function enter(page, line) {
  await settled(page);
  const typed = (text) => D.ide.wins[0].me.getValue().trimEnd().endsWith(text);
  for (let attempt = 0; ; attempt++) {
    await page.evaluate(() => D.ide.wins[0].focus());
    await page.keyboard.insertText(line);
    try {
      await page.waitForFunction(typed, line, { timeout: 1000 });
      break;
    } catch (error) {
      if (attempt === 2) throw new Error(`"${line}" did not appear in the session`);
    }
  }
  await page.keyboard.press("Enter");
}

// Enters a line and waits until the interpreter has finished it and shows a new prompt; a line
// typed while it is busy can be lost.
// RIDE shows a fresh prompt as soon as the input echo arrives, so a line has finished when the
// interpreter has sent another idle prompt (the page counts them in data-rd-prompts).
async function run(page, line) {
  await settled(page);
  const before = await page.evaluate(() => Number(document.documentElement.dataset.rdPrompts));
  await enter(page, line);
  await until(page, (count) => Number(document.documentElement.dataset.rdPrompts) > count, `"${line}" to finish`, before);
}

// Runs `line` until its output matches `pattern`: the guest sees the page's changes to the working
// folder within about a second (9p metadata timeout), so a first answer may be stale.
async function eventually(page, line, pattern, what, timeoutMs = 15_000) {
  const deadline = performance.now() + timeoutMs;
  for (;;) {
    const before = await page.evaluate(() => D.ide.wins[0].me.getValue().length);
    await run(page, line);
    const output = await page.evaluate((from) => D.ide.wins[0].me.getValue().slice(from), before);
    if (new RegExp(pattern.source, "m").test(output)) return;
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}; the last answer was:\n${output}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

// Waits until the page's IndexedDB store holds these paths of the working folder, and none of
// the absent ones.
async function saved(page, paths, { absent = [] } = {}) {
  await until(page, async ([wanted, unwanted]) => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("ride-dyalog-files");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const keys = await new Promise((resolve) => {
      const request = db.transaction("files").objectStore("files").getAllKeys();
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    return wanted.every((path) => keys.includes(path)) && !unwanted.some((path) => keys.includes(path));
  }, `${[...paths, ...absent.map((path) => `the removal of ${path}`)].join(", ")} to be saved`, [paths, absent]);
}

// While the Files panel is open it spans the window's height at the left, and RIDE's menu bar,
// language bar, IDE area and status bar are laid out to its right. Closed, RIDE has the full width
// again.
async function besidePanel(page, open) {
  const layout = await page.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      return element && !element.hidden ? element.getBoundingClientRect().toJSON() : null;
    };
    return {
      panel: box("#rdfiles"), menu: box(".menu"), ide: box("#ide"), lb: box("#lb"), sb: box("#sb"),
      width: innerWidth, height: innerHeight,
    };
  });
  const near = (a, b) => Math.abs(a - b) <= 1;
  const { panel } = layout;
  const faults = [];
  if (open && (!panel || !near(panel.left, 0) || !near(panel.top, 0) || !near(panel.bottom, layout.height))) {
    faults.push(`panel ${JSON.stringify(panel)}`);
  }
  if (!open && panel) faults.push(`panel ${JSON.stringify(panel)} still shown`);
  const left = open ? panel?.right : 0;
  for (const name of ["menu", "ide", "lb", "sb"]) {
    const box = layout[name];
    if (!box || !near(box.left, left) || !near(box.right, layout.width)) faults.push(`${name} ${JSON.stringify(box)}`);
  }
  if (faults.length) {
    throw new Error(`RIDE was not laid out ${open ? "beside the open" : "without the closed"} Files panel: ${faults.join("; ")}`);
  }
}

// What tells the page's own buttons from RIDE's, which are bold, upper case and filled with a gradient.
const BUTTON_LOOK = ["borderTopStyle", "borderTopWidth", "borderTopColor", "borderRadius", "backgroundColor", "backgroundImage",
  "fontWeight", "textTransform"];

// Every shown button in the Files panel but its close button (file pickers are labels) looks like
// Download zip, the lists' buttons included; the sections' headings have the panel's text colour
// (RIDE's themes colour labels); the local folders are listed like the files; and the drop hint
// sits inside the file list at its bottom edge.
async function panelLooks(page) {
  const faults = await page.evaluate((BUTTON) => {
    const style = (element, properties) => properties.map((name) => getComputedStyle(element)[name]).join(" ");
    const reference = style(document.getElementById("rdfilesdownloadall"), BUTTON);
    const found = [...document.querySelectorAll("#rdfiles button:not(#rdfilesclose), #rdfiles .rd-actions label")]
      .filter((element) => element.offsetParent && style(element, BUTTON) !== reference)
      .map((element) => `button ${JSON.stringify(element.textContent.trim())}: ${style(element, BUTTON)} rather than ${reference}`);
    const text = getComputedStyle(document.getElementById("rdfiles")).color;
    for (const heading of document.querySelectorAll("#rdfiles .rd-heading > strong, #rdfiles .rd-heading > label")) {
      if (heading.offsetParent && getComputedStyle(heading).color !== text) found.push(`heading ${heading.textContent}: ${getComputedStyle(heading).color} rather than ${text}`);
    }
    const LIST = ["borderTopStyle", "borderTopWidth", "borderTopColor", "backgroundColor"];
    const files = document.getElementById("rdfilestree");
    const local = document.getElementById("rdlocallist");
    if (local.offsetParent && style(local, LIST) !== style(files, LIST)) found.push(`local list ${style(local, LIST)} rather than ${style(files, LIST)}`);
    const box = files.getBoundingClientRect();
    const hint = files.querySelector(".rd-drop")?.getBoundingClientRect();
    if (!hint || hint.top < box.top || Math.abs(hint.bottom - (box.bottom - files.clientTop)) > 1) {
      found.push(`drop hint ${JSON.stringify(hint)} in the file list ${JSON.stringify(box)}`);
    }
    return found;
  }, BUTTON_LOOK);
  if (faults.length) throw new Error(`The Files panel's sections do not look as intended: ${faults.join("; ")}`);
}

// Clicking the element, or pressing `key` on it, copies `path` to the clipboard and says so; the
// element shows a pointer.
async function copiesPath(page, selector, path, key) {
  await page.evaluate(() => navigator.clipboard.writeText(""));
  const element = page.locator(selector);
  const cursor = await element.evaluate((node) => getComputedStyle(node).cursor);
  if (cursor !== "pointer") throw new Error(`${selector} shows the cursor ${cursor}`);
  if (key) await element.press(key);
  else await element.click();
  await until(page, (text) => document.getElementById("rdnote").textContent.includes(text), `the notice that ${path} was copied`,
    `Copied ${path} to the clipboard`);
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  if (copied !== path) throw new Error(`${selector} copied ${JSON.stringify(copied)}`);
}

// An HTTP server for the guest (its Perl has sockets): it echoes each request's head and body,
// redirects /go to /landed on its own address, and serves at /page a page whose link and form
// lead to absolute paths.
const ECHO_SERVER = String.raw`use IO::Socket::INET;
my $server = IO::Socket::INET->new(LocalAddr => "127.0.0.1", LocalPort => 8080, Listen => 5, ReuseAddr => 1) or die "listen: $!";
while (my $client = $server->accept) {
  my ($head, $length, $body) = ("", 0, "");
  while (defined(my $line = <$client>)) {
    last if $line eq "\r\n";
    $head .= $line;
    $length = $1 if $line =~ /^Content-Length:\s*(\d+)/i;
  }
  read($client, $body, $length) if $length;
  my ($path) = $head =~ /^\S+ (\S+)/;
  my $out = $head . $body;
  if ($path eq "/go") {
    print $client "HTTP/1.1 302 Found\r\nLocation: http://localhost:8080/landed\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
  } elsif ($path eq "/page") {
    my $page = '<!DOCTYPE html><html><head><title>page</title></head><body><a id="link" href="/linked">link</a>'
      . '<form method="post" action="/posted"><input name="v" value="1"><button id="send">send</button></form></body></html>';
    print $client "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: " . length($page) . "\r\nConnection: close\r\n\r\n" . $page;
  } else {
    print $client "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: " . length($out) . "\r\nConnection: close\r\n\r\n" . $out;
  }
  close $client;
}
`;

// Must match the digest prepare-guest.sh records in local/dyalog-check.sha256.
const DISK_CHECK = "⎕SH 'cd /mnt && cat ws/*.dws SALT/spice/*.dyalog | sha256sum'";
const expectedDigest = (await readFile(new URL("../local/dyalog-check.sha256", import.meta.url), "utf8")).trim();
// The RIDE the build serves: tauride's browser bundle named in ride.ref, tauride-zf-<version>.zip.
const pinnedRide = /\btauride-zf-(\S+)\.zip\b/.exec(await readFile(new URL("../ride.ref", import.meta.url), "utf8"))?.[1];

try {
  // The clipboard holds the Script box's permalink.
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  // Confirmations (the clear button's, Remove all's). Leaving the page must ask nothing; such a
  // question is recorded with its type, beforeunload, and fails the check where the page is left.
  const dialogs = [];
  page.on("dialog", (dialog) => {
    dialogs.push({ type: dialog.type(), message: dialog.message() });
    dialog.accept();
  });
  const leaving = () => dialogs.filter(({ type, message }) => type === "beforeunload" || /Disconnect from interpreter/.test(message));
  // With the top stack frame, so that known faults can be told apart by where they happen.
  page.on("pageerror", (error) => problems.push(`page error: ${error.message} ${(error.stack ?? "").split("\n")[1]?.trim() ?? ""}`));
  // The console reports failed loads without their URL; the response does not. The relay's answers
  // (port/<n>/) are checked by the step that asks for them, which expects some 502s.
  page.context().on("response", (response) => {
    if (response.status() >= 400 && !/\/port\/\d+\//.test(new URL(response.url()).pathname)) {
      problems.push(`HTTP ${response.status()}: ${response.url()}`);
    }
  });
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console error: ${message.text()}`);
  });
  // Records, at each change of the page's state, whether the loading popup shows its spinner and
  // its first-load message.
  await context.addInitScript(() => {
    // The start makes more requests than the default buffer of 250 entries holds.
    performance.setResourceTimingBufferSize(2000);
    window.rdPopupSeen = [];
    const shown = (id) => {
      const element = document.getElementById(id);
      return Boolean(element && !element.hidden && element.getClientRects().length);
    };
    new MutationObserver(() => {
      window.rdPopupSeen.push({ state: document.documentElement.dataset.rdState, spinner: shown("rdbootspinner"), first: shown("rdbootfirst") });
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-rd-state"] });
  });
  const popupSeen = (target) => target.evaluate(() => window.rdPopupSeen);
  await page.goto(url + (cold ? "?cold" : ""));
  await ready(page);
  console.log(`browser-check: interpreter ready after ${elapsed()}`);
  // The browser has not loaded the site before: the popup says so while it loads, with a spinner.
  const firstSeen = await popupSeen(page);
  if (!firstSeen.some(({ state, spinner }) => state !== "ready" && spinner) || !firstSeen.some(({ first }) => first)) {
    throw new Error(`A first load's popup showed ${JSON.stringify(firstSeen)}`);
  }
  const start = await page.evaluate(() => document.documentElement.dataset.rdStart);
  if (start !== (cold ? "cold" : "warm")) throw new Error(`The interpreter started ${start}, expected ${cold ? "cold" : "warm"}`);
  // Each of RIDE's scripts is fetched once, by the link that asks for it before the parser runs any
  // script: in a document with a policy in a meta tag, Chrome does not fetch ahead of the parser.
  const scriptFetches = await page.evaluate(() => [...document.body.querySelectorAll("script[src]")].map((script) => ({
    src: script.getAttribute("src"),
    by: performance.getEntriesByName(script.src, "resource").map((entry) => entry.initiatorType).join(),
  })));
  if (scriptFetches.length < 2 || scriptFetches.some(({ by }) => by !== "link")) {
    throw new Error(`RIDE's scripts were fetched by ${JSON.stringify(scriptFetches)}`);
  }
  // The kernel comes as brotli; the SDK's own copy is for when that fails.
  const fetches = await page.evaluate(() => performance.getEntriesByType("resource")
    .map((entry) => ({ path: new URL(entry.name).pathname, start: entry.startTime, end: entry.responseEnd })));
  const kernels = fetches.filter(({ path }) => /\/rd\/sdk\/unkernel\.wasm/.test(path)).map(({ path }) => path.replace(/.*\//, ""));
  if (kernels.join() !== "unkernel.wasm.br") throw new Error(`The page fetched the kernel as ${JSON.stringify(kernels)}`);
  // A warm start asks for the kernel and the disk images' sizes while the snapshot downloads.
  if (!cold) {
    const snapshot = fetches.find(({ path }) => path.endsWith("/disk/dyalog.snapshot.br"));
    const early = ["/rd/sdk/unkernel.wasm.br", "/debian.erofs", "/dyalog.ext4", "/dotnet.erofs"]
      .map((ending) => fetches.find(({ path }) => path.endsWith(ending)));
    if (!snapshot || early.some((fetched) => !fetched || fetched.start >= snapshot.end)) {
      throw new Error(`The start fetched ${JSON.stringify({ snapshot, early })}`);
    }
  }
  // The VM opens its disk images at once: every first read arrives before any is answered.
  const arrivals = DISK_IMAGES.map((name) => firstReads.get(name));
  if (arrivals.some((at) => at === undefined) || Math.max(...arrivals) - Math.min(...arrivals) >= FIRST_READ_DELAY_MS) {
    const offsets = Object.fromEntries(DISK_IMAGES.map((name, i) => [name, arrivals[i] === undefined ? null : Math.round(arrivals[i] - Math.min(...arrivals.filter(Boolean)))]));
    throw new Error(`The disk images' first reads arrived at ${JSON.stringify(offsets)} ms, answered ${FIRST_READ_DELAY_MS} ms late`);
  }
  console.log(`browser-check: the disk images' first reads arrived within ${Math.round(Math.max(...arrivals) - Math.min(...arrivals))} ms of each other`);
  const rideVersion = await page.evaluate(() => D.versionInfo?.version);
  if (!pinnedRide || rideVersion !== pinnedRide) {
    throw new Error(`The page runs RIDE ${rideVersion}; ride.ref pins ${pinnedRide ? `tauride's bundle ${pinnedRide}` : "no tauride browser bundle"}`);
  }
  const netLabel = await page.evaluate(() => document.getElementById("rdbootnet")?.textContent);
  if (netLabel !== "Network via freewisp.org") throw new Error(`The loading popup says ${JSON.stringify(netLabel)} about the network`);

  // A warm start's session is that of an interpreter started once the build had built the user
  // command cache, which stays valid.
  if (!cold) {
    const opening = await page.evaluate(() => D.ide.wins[0].me.getValue());
    const banners = opening.split("Dyalog APL - Version").length - 1;
    if (banners !== 1 || /Rebuilding user command cache/.test(opening)) {
      throw new Error(`A warm start's session begins:\n${opening}`);
    }
  }

  await enter(page, "1+1");
  await until(page, () => /^2$/m.test(D.ide.wins[0].me.getValue()), "1+1 to print 2");
  console.log(`browser-check: 1+1 → 2 after ${elapsed()}`);

  // The .NET runtime starts at the first use of .NET, not with the session, whose start includes
  // building the user command cache in a cold start.
  await eventually(page, "⎕SH 'grep -c libcoreclr /proc/$PPID/maps || true'", /^ *0 *$/, "a session without the .NET runtime", 0);
  console.log(`browser-check: the session runs without the .NET runtime after ${elapsed()}`);
  if (!cold) {
    await run(page, "]box off");
    await until(page, () => /^Was OFF$/m.test(D.ide.wins[0].me.getValue()), "a user command's answer");
    if (/Rebuilding user command cache/.test(await page.evaluate(() => D.ide.wins[0].me.getValue()))) {
      throw new Error("A user command rebuilt the user command cache after a warm start");
    }
    console.log(`browser-check: a warm start has a built user command cache after ${elapsed()}`);
  }

  await enter(page, ")ED rdcheck");
  await until(page, () => Object.keys(D.ide.wins).length > 1, "an editor window");
  console.log(`browser-check: editor opened after ${elapsed()}`);
  // Dyalog refuses )SAVE while an editor is open; Escape closes it.
  await page.keyboard.press("Escape");
  await until(page, () => Object.keys(D.ide.wins).length === 1, "the editor to close");

  // GitHub Pages gives every file a new modification time, and so a new ETag, on each deployment.
  if (redeploy) {
    const dist = fileURLToPath(new URL("../dist/", import.meta.url));
    const now = new Date();
    for (const entry of await readdir(dist, { recursive: true, withFileTypes: true })) {
      if (entry.isFile()) await utimes(`${entry.parentPath}/${entry.name}`, now, now);
    }
    console.log(`browser-check: redeployed after ${elapsed()}`);
  }

  // Files the snapshot has not cached are read from the host now; wrong bytes change the digest.
  await enter(page, DISK_CHECK);
  const result = await until(page, () => {
    const session = D.ide.wins[0].me.getValue();
    const after = session.slice(session.lastIndexOf("sha256sum'"));
    return /\b[0-9a-f]{64}\b|ERROR/.exec(after)?.[0];
  }, "the interpreter disk's digest");
  if (result !== expectedDigest) {
    const tail = await page.evaluate(() => D.ide.wins[0].me.getValue().slice(-400));
    throw new Error(`The interpreter disk read back wrong (${result}, expected ${expectedDigest}); the session ends with:\n${tail}`);
  }
  console.log(`browser-check: interpreter disk reads correctly after ${elapsed()}`);

  // Files in the working folder are kept in the browser across reloads.
  await run(page, "(⊂'kept') ⎕NPUT 'persist-check.txt' 1");
  await run(page, ")SAVE persist-check");
  // Closing the editor can leave a second idle prompt that arrives while )SAVE runs, so wait for
  // its reply rather than for the prompt.
  await until(page, () => /persist-check\.dws ⍝ saved/.test(D.ide.wins[0].me.getValue()), ")SAVE's reply");
  await saved(page, ["/persist-check.txt", "/persist-check.dws"]);
  await page.reload();
  await ready(page);
  if (leaving().length) throw new Error(`Reloading a connected page asked ${JSON.stringify(leaving())}`);
  // A later load shows the spinner without the first-load message.
  const laterSeen = await popupSeen(page);
  if (!laterSeen.some(({ state, spinner }) => state !== "ready" && spinner) || laterSeen.some(({ first }) => first)) {
    throw new Error(`A later load's popup showed ${JSON.stringify(laterSeen)}`);
  }
  console.log(`browser-check: the loading popup shows a spinner, and the first-load message only on a first load, after ${elapsed()}`);
  await enter(page, "⎕NEXISTS¨'persist-check.txt' 'persist-check.dws'");
  await until(page, () => /^ *1 1 *$/m.test(D.ide.wins[0].me.getValue()), "the saved files after a reload");
  console.log(`browser-check: files kept across a reload after ${elapsed()}`);

  // A hard reload bypasses the service worker, so on a host without isolation headers the page
  // loads without isolation and reloads itself once under sw.js, on every hard reload.
  if (pages) {
    const cdp = await page.context().newCDPSession(page);
    for (let hard = 1; hard <= 2; hard++) {
      await page.evaluate(() => { window.rdBeforeHardReload = true; });
      await cdp.send("Page.reload", { ignoreCache: true });
      await until(page, () => !window.rdBeforeHardReload, "the hard reload");
      await ready(page);
      if (!await page.evaluate(() => crossOriginIsolated)) throw new Error(`Hard reload ${hard} left the page without isolation`);
    }
    await cdp.detach();
    console.log(`browser-check: the page is isolated after each hard reload, after ${elapsed()}`);
  }

  // Only one tab saves; another says it does not.
  const second = await context.newPage();
  await second.goto(url + (cold ? "?cold" : ""));
  await ready(second);
  const note = await second.evaluate(() => {
    const element = document.getElementById("rdnote");
    return element && !element.hidden ? element.innerText : "";
  });
  if (!/another tab/i.test(note)) throw new Error(`A second tab did not say that it does not save files (${JSON.stringify(note)})`);
  await second.close();
  console.log(`browser-check: a second tab does not save files after ${elapsed()}`);

  // Network: the guest's connections go through the Wisp server given with ?wisp=. A local one
  // routes every host name to this test's own server.
  const wisp = await wispServer({ route: () => ({ host: "127.0.0.1", port: server.address().port }) });
  try {
    const target = `http://wisp-check.test/${pages ? "ride-dyalog/" : ""}licences/dyalog.txt`;
    await page.goto(`${url}?wisp=${encodeURIComponent(wisp.url)}${cold ? "&cold" : ""}`);
    await ready(page);
    const label = await page.evaluate(() => document.getElementById("rdbootnet").textContent);
    if (label !== "Network via 127.0.0.1") throw new Error(`With ?wisp= the loading popup says ${JSON.stringify(label)}`);
    await run(page, `⎕SH 'curl -sS -m 20 -H "Host: 127.0.0.1:${server.address().port}" -o /dev/null -w "%{http_code}" ${target}'`);
    await until(page, () => /^200$/m.test(D.ide.wins[0].me.getValue()), "curl through the Wisp server to answer 200");
    if (!wisp.connections.some((c) => c === "wisp-check.test:80")) throw new Error(`The Wisp server saw ${JSON.stringify(wisp.connections)}`);
    console.log(`browser-check: network through a Wisp server after ${elapsed()}`);
  } finally {
    wisp.close();
  }

  // Ways to start over. Each reload of a cold start boots for half a minute, so only warm starts.
  if (!cold) {
    const exists = (names) => `⎕NEXISTS¨${names.map((n) => `(⊂'${n}')`).join(",")}`;
    const expectLine = async (target, line, pattern, what) => {
      await run(target, line);
      await until(target, (source) => new RegExp(source, "m").test(D.ide.wins[0].me.getValue()), what, pattern.source);
    };

    // ?transient: saved files are not loaded, and nothing written is kept.
    await page.goto(`${url}?transient`);
    await ready(page);
    const transientNote = await page.evaluate(() => (document.getElementById("rdnote").hidden ? "" : document.getElementById("rdnote").innerText));
    if (!/not kept/i.test(transientNote)) throw new Error(`?transient did not say that files are not kept (${JSON.stringify(transientNote)})`);
    await expectLine(page, exists(["persist-check.txt"]), /^ *0 *$/, "no saved files with ?transient");
    await run(page, "(⊂'gone') ⎕NPUT 'transient-check.txt' 1");
    await page.waitForTimeout(2000);
    await page.goto(url);
    await ready(page);
    await expectLine(page, exists(["persist-check.txt", "transient-check.txt"]), /^ *1 0 *$/, "saved files back, the transient one not kept");
    console.log(`browser-check: ?transient neither loads nor keeps files after ${elapsed()}`);

    // The boot overlay's button clears the saved files after confirmation, then reloads. It looks
    // like the Files panel's buttons rather than RIDE's.
    await page.goto(url);
    await page.locator("#rdbootclear").waitFor({ state: "visible" });
    const [clearLook, panelButtonLook] = await page.evaluate((properties) => ["rdbootclear", "rdfilesdownloadall"]
      .map((id) => properties.map((name) => getComputedStyle(document.getElementById(id))[name]).join(" ")), BUTTON_LOOK);
    if (clearLook !== panelButtonLook) throw new Error(`The overlay's button looks like ${clearLook}, the panel's like ${panelButtonLook}`);
    await Promise.all([page.waitForEvent("load"), page.click("#rdbootclear")]);
    await ready(page);
    await expectLine(page, exists(["persist-check.txt", "persist-check.dws"]), /^ *0 0 *$/, "no saved files after clearing");
    console.log(`browser-check: the overlay button clears saved files after ${elapsed()}`);

    // ?reset clears the saved files before starting, and leaves the address without it.
    await run(page, "(⊂'old') ⎕NPUT 'reset-check.txt' 1");
    await saved(page, ["/reset-check.txt"]);
    await page.goto(`${url}?reset`);
    await ready(page);
    await expectLine(page, exists(["reset-check.txt"]), /^ *0 *$/, "no saved files after ?reset");
    if (/reset/.test(await page.evaluate(() => location.search))) throw new Error("?reset stayed in the address");
    console.log(`browser-check: ?reset clears saved files after ${elapsed()}`);

    // The Files panel, opened from RIDE's menu bar.
    await page.locator(".menu > a", { hasText: "Files" }).click();
    await page.locator("#rdfiles").waitFor({ state: "visible" });
    await besidePanel(page, true);

    await page.setInputFiles("#rdfilesupload", { name: "uploaded.txt", mimeType: "text/plain", buffer: Buffer.from("from the page") });
    await eventually(page, "⊃⎕NGET 'uploaded.txt'", /^from the page$/, "the uploaded file in APL");
    // The rows' download and delete buttons are in a monospace font.
    const rowFont = await page.evaluate(() => getComputedStyle(document.querySelector('[data-path="/uploaded.txt"] button')).fontFamily);
    if (!/monospace/.test(rowFont)) throw new Error(`The file list's row buttons are in ${rowFont}`);
    // An uploaded APL source file is loaded into the workspace with ]Get.
    await page.setInputFiles("#rdfilesupload", { name: "up fn.aplf", mimeType: "text/plain", buffer: Buffer.from("r←upfn x\nr←x×1000") });
    await eventually(page, "upfn 2", /^ *2000 *$/, "the uploaded source file loaded");

    await run(page, "(⊂'from apl') ⎕NPUT 'out.txt' 1");
    const row = page.locator('[data-path="/out.txt"]');
    await row.waitFor();
    await panelLooks(page);
    const [single] = await Promise.all([page.waitForEvent("download"), row.locator(".rd-download").click()]);
    const downloaded = await readFile(await single.path(), "utf8");
    if (downloaded.trim() !== "from apl") throw new Error(`out.txt downloaded as ${JSON.stringify(downloaded)}`);

    const [all] = await Promise.all([page.waitForEvent("download"), page.click("#rdfilesdownloadall")]);
    const archive = await readFile(await all.path());
    const names = Object.keys(unzipSync(archive));
    if (!names.includes("uploaded.txt") || !names.includes("out.txt")) throw new Error(`The folder downloaded as a zip of ${JSON.stringify(names)}`);

    await row.locator(".rd-delete").click();
    await row.waitFor({ state: "detached" });
    await eventually(page, exists(["out.txt"]), /^ *0 *$/, "out.txt deleted from the panel");

    await run(page, ")ERASE upfn");
    await page.setInputFiles("#rdfileszip", { name: "folder.zip", mimeType: "application/zip", buffer: archive });
    await eventually(page, exists(["out.txt", "uploaded.txt", "up fn.aplf"]), /^ *1 1 1 *$/, "the folder restored from its zip");
    await expectLine(page, "⎕NC'upfn'", /^ *0 *$/, "a zip's source file left unloaded");

    // A zip dropped on its own is extracted; other dropped files are written as they are.
    const droppedZip = [...zipSync({ "unzipped/inner.txt": new TextEncoder().encode("unzipped") })];
    const dropped = await page.evaluateHandle((zip) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["dropped"], "dropped.txt"));
      transfer.items.add(new File([new Uint8Array(zip)], "dropped.zip"));
      transfer.items.add(new File([":Namespace dropns\nv←7\n:EndNamespace"], "dropns.apln"));
      return transfer;
    }, droppedZip);
    await page.dispatchEvent("#rdfiles", "drop", { dataTransfer: dropped });
    await eventually(page, "⊃⎕NGET 'dropped.txt'", /^dropped$/, "the dropped file in APL");
    await eventually(page, "⊃⎕NGET 'unzipped/inner.txt'", /^unzipped$/, "the dropped zip's file in APL");
    await expectLine(page, exists(["dropped.zip"]), /^ *0 *$/, "no dropped zip, only its contents");
    await eventually(page, "dropns.v", /^ *7 *$/, "the dropped source file loaded");
    console.log(`browser-check: the Files panel moves files in and out after ${elapsed()}`);

    // The working folder's path and the listed names copy their full paths in APL.
    await copiesPath(page, "#rdfileswhere", "/home/user/files");
    await copiesPath(page, '[data-path="/unzipped/inner.txt"] .rd-name', "/home/user/files/unzipped/inner.txt");
    await copiesPath(page, '[data-path="/unzipped"] .rd-name', "/home/user/files/unzipped", "Enter");
    console.log(`browser-check: the Files panel copies paths after ${elapsed()}`);

    // Folders on disk, where the browser has the File System Access API. A folder of the browser's
    // private file system has the same handle API and stands in for one the user picks.
    if (await page.evaluate(() => "showDirectoryPicker" in window)) {
      await page.locator("#rdlocal").waitFor({ state: "visible" });
      await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const dir = await root.getDirectoryHandle("local-check", { create: true });
        const writable = await (await dir.getFileHandle("from-disk.txt", { create: true })).createWritable();
        await writable.write("on disk");
        await writable.close();
        await window.rideDyalogMountLocal(dir);
      });
      const localRow = page.locator('[data-local="/home/user/local/local-check"]');
      await localRow.waitFor();
      const localText = await localRow.innerText();
      if (/\/home\/user\/local/.test(localText)) throw new Error(`The local folder is listed with its path: ${JSON.stringify(localText)}`);
      await panelLooks(page);
      // The local folders' buttons are text buttons like Download zip, in its font and padding.
      const textButton = await page.evaluate(() => {
        const look = (element) => ["fontFamily", "paddingTop", "paddingLeft"].map((name) => getComputedStyle(element)[name]).join(" ");
        return { disconnect: look(document.querySelector('[data-local="/home/user/local/local-check"] button')), reference: look(document.getElementById("rdfilesdownloadall")) };
      });
      if (textButton.disconnect !== textButton.reference) throw new Error(`Disconnect is in ${textButton.disconnect} rather than ${textButton.reference}`);
      await copiesPath(page, "#rdlocalwhere", "/home/user/local", "Enter");
      await copiesPath(page, '[data-local="/home/user/local/local-check"] .rd-name', "/home/user/local/local-check");
      await eventually(page, "⊃⎕NGET '/home/user/local/local-check/from-disk.txt'", /^on disk$/, "a local folder's file in APL");
      await run(page, "(⊂'from apl') ⎕NPUT '/home/user/local/local-check/to-disk.txt' 1");
      const written = await page.evaluate(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("local-check");
        return (await (await dir.getFileHandle("to-disk.txt")).getFile()).text();
      });
      if (written.trim() !== "from apl") throw new Error(`APL wrote ${JSON.stringify(written)} to the local folder`);
      await run(page, "lcvar←⍳5");
      await expectLine(page, ")SAVE /home/user/local/local-check/lc", /lc\.dws ⍝? *saved/, "a workspace saved to the local folder");
      const saved = await page.evaluate(async () => {
        const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle("local-check");
        return (await (await dir.getFileHandle("lc.dws")).getFile()).size;
      });
      if (!(saved > 1000)) throw new Error(`The workspace in the local folder has ${saved} bytes`);
      await run(page, ")CLEAR");
      await run(page, ")LOAD /home/user/local/local-check/lc");
      await expectLine(page, "+/lcvar", /^15$/, "the workspace loaded back from the local folder");
      console.log(`browser-check: a local folder is read and written from APL after ${elapsed()}`);
    }

    // Links lead to other sites, so linked files come from a second origin that allows
    // cross-origin requests.
    const linked = {
      "/import-check.zip": ["application/zip", zipSync({ "imported/hello.txt": new TextEncoder().encode("imported") })],
      "/bundle.zip": ["application/zip", zipSync({ "bundle/inside.txt": new TextEncoder().encode("bundled") })],
      "/linked.txt": ["text/plain", "linked"],
      "/importfn.aplf": ["text/plain", "r←importfn x\nr←x×100"],
      "/startfn.aplf": ["text/plain", "r←startfn x\nr←x×10"],
      "/runns.dyalog": ["text/plain", ":Namespace runns\n∇ r←f x\nr←x+1000\n∇\n:EndNamespace"],
    };
    const linkServer = createServer((request, response) => {
      const [type, body] = linked[request.url] ?? ["text/plain", "not found"];
      response.writeHead(linked[request.url] ? 200 : 404, { "Content-Type": type, "Access-Control-Allow-Origin": "*" });
      response.end(body);
    });
    await new Promise((resolve) => linkServer.listen(0, "127.0.0.1", resolve));
    const linkOrigin = `http://127.0.0.1:${linkServer.address().port}`;
    try {
      // Import from URL in the Files panel brings in a single file under its name and extracts a
      // zip, while the session keeps running.
      await run(page, "importcheck←42");
      for (const [path, line, pattern] of [
        ["/linked.txt", "⊃⎕NGET 'linked.txt'", /^linked$/],
        ["/bundle.zip", "⊃⎕NGET 'bundle/inside.txt'", /^bundled$/],
        ["/importfn.aplf", "importfn 3", /^ *300 *$/],
      ]) {
        await page.fill("#rdfilesurl", `${linkOrigin}${path}`);
        await page.press("#rdfilesurl", "Enter");
        // A successful import empties the field.
        await until(page, () => document.getElementById("rdfilesurl").value === "", `the field emptied after importing ${path}`);
        await page.locator(`[data-path="${path.endsWith(".zip") ? "/bundle/inside.txt" : path}"]`).waitFor();
        await eventually(page, line, pattern, `${path} imported from the Files panel`);
      }
      await expectLine(page, "importcheck", /^42$/, "the session kept through Import from URL");
      console.log(`browser-check: Import from URL brings a file and a zip's files in, and loads a source file, after ${elapsed()}`);

      // Remove all empties the working folder after confirmation.
      const asked = dialogs.length;
      await page.click("#rdfilesremoveall");
      await page.locator("#rdfilesrows .rd-empty").waitFor();
      if (!dialogs.slice(asked).some(({ message }) => /Remove everything in \/home\/user\/files\?/.test(message))) {
        throw new Error(`Remove all asked ${JSON.stringify(dialogs.slice(asked))}`);
      }
      await eventually(page, "≢⊃⎕NINFO⍠1⊢'/home/user/files/*'", /^ *0 *$/, "an empty working folder after Remove all");
      console.log(`browser-check: Remove all empties the working folder after ${elapsed()}`);

      await page.click("#rdfilesclose");
      await page.locator("#rdfiles").waitFor({ state: "hidden" });
      await besidePanel(page, false);

      // ?import=, given twice, puts a linked zip's files in the folder and loads a linked source
      // file before ?q= runs. The links stay in the address and, one per line, in the Script
      // section's box of links to import, for Permalink.
      const importing = [`${linkOrigin}/import-check.zip`, `${linkOrigin}/startfn.aplf`];
      const importLink = `${url}?${importing.map((link) => `import=${encodeURIComponent(link)}`).join("&")}&q=${encodeURIComponent("startfn 4")}`;
      const keepsLinks = async (when) => {
        const [field, search] = await page.evaluate(() => [document.getElementById("rdscriptimport").value, location.search]);
        if (field !== importing.join("\n") || JSON.stringify(filesMode(search).imports) !== JSON.stringify(importing)) {
          throw new Error(`${when}, the box of links to import holds ${JSON.stringify(field)} and the address ${search}`);
        }
      };
      await page.goto(importLink);
      await ready(page);
      await until(page, () => /^ *40 *$/m.test(D.ide.wins[0].me.getValue()), "?q= run with the imported source file loaded");
      await eventually(page, "⊃⎕NGET 'imported/hello.txt'", /^imported$/, "the imported file in APL");
      await keepsLinks("After ?import=");
      // A reload keeps the links but does not import them again over the kept files; it loads the
      // kept source file into its new workspace.
      await run(page, "⎕NDELETE 'imported/hello.txt'");
      await saved(page, [], { absent: ["/imported/hello.txt"] });
      await page.reload();
      await ready(page);
      await keepsLinks("After a reload");
      await eventually(page, "⎕NEXISTS 'imported/hello.txt'", /^ *0 *$/, "the deleted file not imported again by a reload");
      await expectLine(page, "startfn 5", /^ *50 *$/, "the kept source file loaded after a reload");
      // Opening the link again imports it again.
      await page.goto(importLink);
      await ready(page);
      await eventually(page, "⊃⎕NGET 'imported/hello.txt'", /^imported$/, "the file imported again when a link is opened");
      console.log(`browser-check: ?import= brings linked files in and loads source files after ${elapsed()}`);

      // ?q= runs its lines in the session once it is ready, as if typed; + is a plus sign.
      await page.goto(`${url}?q=${encodeURIComponent("qcheck←2+3\nqcheck×10").replaceAll("%2B", "+")}`);
      await ready(page);
      await until(page, (source) => new RegExp(source, "m").test(D.ide.wins[0].me.getValue()), "the ?q= lines and their result",
        /qcheck←2\+3\s+qcheck×10\s+^ *50 *$/.source);
      console.log(`browser-check: ?q= runs its lines in the session after ${elapsed()}`);

      // The Files panel's Script box holds the script; Run executes its lines, and Permalink puts it
      // in the address and copies that to the clipboard.
      await page.locator(".menu > a", { hasText: "Files" }).click();
      const boxed = await page.inputValue("#rdscript");
      if (boxed !== "qcheck←2+3\nqcheck×10") throw new Error(`The Script box holds ${JSON.stringify(boxed)}`);
      const edited = "runcheck←⍳4\n\n+/runcheck×111";
      await page.fill("#rdscript", edited);
      await page.click("#rdscriptrun");
      await until(page, () => /^ *1110 *$/m.test(D.ide.wins[0].me.getValue()), "the Script box's lines to run");
      // The box of links to import sits above the Script box, in the panel's font; Permalink and Run
      // follow on one line, at its start and its end.
      const panelFont = await page.evaluate(() => getComputedStyle(document.getElementById("rdfiles")).fontFamily);
      const [links, box, permalink, runButton] = await page.evaluate(() => ["rdscriptimport", "rdscript", "rdscriptpermalink", "rdscriptrun"]
        .map((id) => document.getElementById(id).getBoundingClientRect().toJSON()));
      const linksFont = await page.evaluate(() => getComputedStyle(document.getElementById("rdscriptimport")).fontFamily);
      if (!(links.bottom <= box.top && links.width > 100 && Math.abs(links.width - box.width) < 2
        && permalink.top >= box.bottom && Math.abs(permalink.left - box.left) < 2 && Math.abs(runButton.right - box.right) < 2
        && runButton.top < permalink.bottom) || linksFont !== panelFont) {
        throw new Error(`The Script section is laid out as ${JSON.stringify({ links, box, permalink, runButton, linksFont, panelFont })}`);
      }
      // Run imports the box's links, loading a source file, and then runs the script's lines.
      await page.fill("#rdscriptimport", `${linkOrigin}/runns.dyalog\n\n${linkOrigin}/linked.txt`);
      await page.fill("#rdscript", "runns.f ≢⊃⊃⎕NGET 'linked.txt' 1");
      await page.click("#rdscriptrun");
      await until(page, () => /^ *1006 *$/m.test(D.ide.wins[0].me.getValue()), "Run to import its links, then run its lines");
      // The file list shows what Run imported.
      await page.locator('[data-path="/runns.dyalog"]').waitFor({ timeout: 5000 }).catch(() => {
        throw new Error("The file list does not show the files Run imported");
      });
      // Permalink puts the script as q and each of the box's links as an import in the address and the clipboard.
      await page.fill("#rdscript", edited);
      const permalinked = ["https://example.org/a b+c%20d.zip?x=1&y=2#top", "https://example.org/f.aplf"];
      await page.fill("#rdscriptimport", permalinked.join("\n"));
      await page.click("#rdscriptpermalink");
      await until(page, () => /copied/i.test(document.getElementById("rdnote").textContent), "the notice that the link was copied");
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      const address = await page.evaluate(() => location.href);
      if (new URL(copied).href !== address || scriptFromSearch(new URL(address).search) !== edited || !copied.includes("⍳")
        || JSON.stringify(filesMode(new URL(address).search).imports) !== JSON.stringify(permalinked)
        || copied.split("import=https://example.org/").length !== 3) {
        throw new Error(`Permalink copied ${JSON.stringify(copied)} with the address ${address}`);
      }
      console.log(`browser-check: the Script box imports, runs and shares its script after ${elapsed()}`);
    } finally {
      linkServer.close();
    }

    // The Script box takes APL input as the session does: RIDE's prefix key and a key give the
    // key's glyph, the prefix and a space give the prefix, and the language bar types into the
    // Script box while it has focus, leaving the session as it is.
    const prefix = await page.evaluate(() => D.prf.prefixKey());
    await page.fill("#rdscript", "");
    await page.focus("#rdscript");
    await page.keyboard.type(`${prefix}i${prefix} x`);
    const session = await page.evaluate(() => D.ide.wins[0].me.getValue());
    await page.locator("#lb b", { hasText: "⍴" }).click();
    const [typed, focused, sessionAfter] = await page.evaluate(() => [document.getElementById("rdscript").value, document.activeElement?.id,
      D.ide.wins[0].me.getValue()]);
    if (typed !== `⍳${prefix}x⍴` || focused !== "rdscript" || sessionAfter !== session) {
      throw new Error(`The Script box holds ${JSON.stringify(typed)}, the focus is on ${focused}, the session ${sessionAfter === session ? "kept" : "changed"}`);
    }
    console.log(`browser-check: the Script box takes APL input after ${elapsed()}`);

    // Another tab of the site reaches an HTTP server in the guest through the service worker,
    // under port/<n>/.
    await until(page, () => navigator.serviceWorker.getRegistration().then((registration) => Boolean(registration?.active)), "an active service worker");
    await page.setInputFiles("#rdfilesupload", { name: "echo.pl", mimeType: "text/plain", buffer: Buffer.from(ECHO_SERVER) });
    await eventually(page, "⎕NEXISTS 'echo.pl'", /^ *1 *$/, "the echo server's script in APL");
    await run(page, "⎕SH 'perl echo.pl >/dev/null 2>&1 &'");
    const other = await context.newPage();
    try {
      let echoed;
      for (const deadline = performance.now() + 15_000; ;) {
        echoed = await other.goto(`${url}port/8080/hello?x=1`);
        if (echoed.status() === 200 || performance.now() > deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      const echo = await echoed.text();
      if (echoed.status() !== 200 || !/^GET \/hello\?x=1 HTTP\/1\.1\r?$/m.test(echo) || !/^Host: localhost:8080\r?$/mi.test(echo)) {
        throw new Error(`port/8080/hello?x=1 answered ${echoed.status()}: ${JSON.stringify(echo)}`);
      }
      const [postStatus, posted] = await other.evaluate(async () => {
        const response = await fetch("echo", { method: "POST", body: "payload", headers: { "X-Check": "yes" } });
        return [response.status, await response.text()];
      });
      if (postStatus !== 200 || !/^POST \/echo HTTP\/1\.1\r?$/m.test(posted) || !/^x-check: yes\r?$/mi.test(posted) || !/payload$/.test(posted)) {
        throw new Error(`A POST from the relayed page answered ${postStatus}: ${JSON.stringify(posted)}`);
      }
      await other.goto(`${url}port/8080/go`);
      const landed = await other.evaluate(() => document.body.innerText);
      if (other.url() !== `${url}port/8080/landed` || !/^GET \/landed /.test(landed)) {
        throw new Error(`The server's redirect led to ${other.url()}: ${JSON.stringify(landed)}`);
      }
      await other.goto(`${url}port/8080`);
      if (other.url() !== `${url}port/8080/`) throw new Error(`port/8080 led to ${other.url()}`);
      const none = await other.goto(`${url}port/8081/`);
      const noneText = await none.text();
      if (none.status() !== 502 || !/8081/.test(noneText)) throw new Error(`port/8081/ answered ${none.status()}: ${JSON.stringify(noneText)}`);
      console.log(`browser-check: another tab reaches a server in the guest after ${elapsed()}`);

      // A relayed page's requests, links and forms that go to absolute paths reach its server.
      await other.goto(`${url}port/8080/page`);
      const [requestStatus, requested] = await other.evaluate(() => new Promise((resolve) => {
        const request = new XMLHttpRequest();
        request.open("POST", "/Exec");
        request.onloadend = () => resolve([request.status, request.responseText]);
        request.send("hello");
      }));
      if (requestStatus !== 200 || !/^POST \/Exec HTTP\/1\.1\r?$/m.test(requested) || !/hello$/.test(requested)) {
        throw new Error(`The relayed page's request to /Exec answered ${requestStatus}: ${JSON.stringify(requested)}`);
      }
      await Promise.all([other.waitForURL(`${url}port/8080/linked`, { timeout: 10_000 }), other.click("#link")]);
      const linked = await other.evaluate(() => document.body.innerText);
      if (!/^GET \/linked /.test(linked)) throw new Error(`The relayed page's link to /linked showed ${JSON.stringify(linked)}`);
      await other.goto(`${url}port/8080/page`);
      await Promise.all([other.waitForURL(`${url}port/8080/posted`, { timeout: 10_000 }), other.click("#send")]);
      const submitted = await other.evaluate(() => document.body.innerText);
      if (!/^POST \/posted /.test(submitted) || !/v=1\s*$/.test(submitted)) {
        throw new Error(`The relayed page's form to /posted showed ${JSON.stringify(submitted)}`);
      }
      console.log(`browser-check: a relayed page's requests, links and forms to absolute paths reach its server after ${elapsed()}`);

      // A Conga server in an APL thread of the session, as Jarvis runs, answers while the session
      // is idle.
      for (const line of [
        "'DRC'⎕CY'/mnt/ws/conga'",
        "DRC.Init''",
        "DRC.Srv'CONGACHECK' '' 8082 'Text'",
        "CRLF←⎕UCS 13 10",
        "congaReply←'HTTP/1.1 200 OK',CRLF,'Content-Length: 5',CRLF,'Connection: close',CRLF,CRLF,'conga'",
        "CongaServe←{(rc obj evt data)←4↑DRC.Wait'CONGACHECK' 1000 ⋄ _←DRC.Send⍣('Block'≡evt)⊢obj congaReply 1 ⋄ ∇⍵}",
        "CongaServe&0",
      ]) await run(page, line);
      await settled(page);
      const conga = await other.evaluate(async (address) => {
        try {
          const response = await fetch(address, { signal: AbortSignal.timeout(10_000) });
          return `${response.status} ${await response.text()}`;
        } catch (error) {
          return error.message;
        }
      }, `${url}port/8082/`);
      if (conga !== "200 conga") throw new Error(`The Conga server in the idle session answered: ${conga}`);
      console.log(`browser-check: a Conga server in the idle session answers another tab after ${elapsed()}`);
    } finally {
      await other.close();
    }

    // .NET: the bridge starts the runtime from the .NET disk at the first use of .NET, and .NET
    // code works on the guest's files.
    await run(page, "⎕USING←'System' 'System.IO'");
    await eventually(page, "2↑2250⌶0", /^ *1 1 *$/, "the .NET bridge to load");
    await eventually(page, "Environment.Version.Major,(⎕NEW Random 42).Next 100", /^ *10 66 *$/, ".NET 10 to answer");
    await run(page, "File.WriteAllText 'dotnet-check.txt' 'written by .NET'");
    await eventually(page, "⊃⎕NGET 'dotnet-check.txt'", /^written by \.NET$/, "the file .NET wrote");
    console.log(`browser-check: .NET runs in the interpreter after ${elapsed()}`);
  }

  if (leaving().length) throw new Error(`Leaving a connected page asked ${JSON.stringify(leaving())}`);
  const unexpected = problems.filter((p) => !KNOWN_NOISE.some((noise) => noise.test(p)));
  if (unexpected.length) throw new Error(`Unexpected errors in the page:\n${unexpected.join("\n")}`);
  console.log(`browser-check: passed (${pages ? "Pages simulation" : "isolation headers"}, ${cold ? "cold" : "default"} start${redeploy ? ", redeployed" : ""})`);
} catch (error) {
  console.error(`browser-check: ${error.message}`);
  if (problems.length) console.error(problems.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
