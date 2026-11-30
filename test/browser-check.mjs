// Loads the built site in headless Chromium and checks that RIDE reaches the interpreter:
// the session evaluates 1+1, and )ED opens an editor window.
//   node test/browser-check.mjs [--pages] [--cold]
//     --pages  serve without isolation headers under a sub-path, as GitHub Pages does
//     --cold   force a cold boot (?cold)
// CHROME_PATH selects the browser binary; otherwise Playwright's installed Chromium is used.
import { chromium } from "playwright-core";
import { serve } from "../serve.mjs";

const pages = process.argv.includes("--pages");
const cold = process.argv.includes("--cold");
const TIMEOUT_MS = 300_000;
// Messages that do not indicate a fault in this site:
// - Chrome disallows unload handlers by default and reports the ones RIDE's bundled jQuery and
//   GoldenLayout register; nothing on the page depends on them.
// - A missing favicon request.
const KNOWN_NOISE = [/Permissions policy violation: unload is not allowed/, /favicon/];

const { server, url } = await serve({ port: 0, pages });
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
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

async function enter(page, line) {
  await page.evaluate(() => D.ide.wins[0].focus());
  await page.keyboard.type(line);
  await page.keyboard.press("Enter");
}

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (error) => problems.push(`page error: ${error.message}`));
  // The console reports failed loads without their URL; the response does not.
  page.context().on("response", (response) => {
    if (response.status() >= 400) problems.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console error: ${message.text()}`);
  });
  await page.goto(url + (cold ? "?cold" : ""));
  const state = await until(page, () => {
    const s = document.documentElement.dataset.rdState;
    return ["ready", "failed", "unsupported", "exited"].includes(s) && s;
  }, "the interpreter");
  if (state !== "ready") {
    throw new Error(`Interpreter ${state}: ${await page.evaluate(() => document.getElementById("rdboot")?.innerText)}`);
  }
  console.log(`browser-check: interpreter ready after ${elapsed()}`);

  await enter(page, "1+1");
  await until(page, () => /^2$/m.test(D.ide.wins[0].me.getValue()), "1+1 to print 2");
  console.log(`browser-check: 1+1 → 2 after ${elapsed()}`);

  await enter(page, ")ED rdcheck");
  await until(page, () => Object.keys(D.ide.wins).length > 1, "an editor window");
  console.log(`browser-check: editor opened after ${elapsed()}`);

  const unexpected = problems.filter((p) => !KNOWN_NOISE.some((noise) => noise.test(p)));
  if (unexpected.length) throw new Error(`Unexpected errors in the page:\n${unexpected.join("\n")}`);
  console.log(`browser-check: passed (${pages ? "Pages simulation" : "isolation headers"}, ${cold ? "cold" : "default"} start)`);
} catch (error) {
  console.error(`browser-check: ${error.message}`);
  if (problems.length) console.error(problems.join("\n"));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
