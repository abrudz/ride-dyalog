import { test } from "node:test";
import assert from "node:assert/strict";
import { filesMode } from "../src/files-mode.mjs";
import { importLinks, scriptFromSearch, scriptLines, withImports, withScript } from "../src/script.mjs";

const SITE = "https://abrudz.github.io/ride-dyalog/";

test("reads the script from q, with %0A as line breaks", () => {
  assert.equal(scriptFromSearch("?q=x%E2%86%902%0Ax%C3%9710"), "x←2\nx×10");
});

test("reads + in q as a plus sign", () => {
  assert.equal(scriptFromSearch("?q=1+2"), "1+2");
  assert.equal(scriptFromSearch("?q=1%2B2%201"), "1+2 1");
});

test("reads q among other parameters", () => {
  assert.equal(scriptFromSearch("?transient&q=%E2%8D%B310&wisp=off"), "⍳10");
});

test("reads no script without a value for q", () => {
  assert.equal(scriptFromSearch(""), "");
  assert.equal(scriptFromSearch("?transient&quiet=1"), "");
  assert.equal(scriptFromSearch("?q"), "");
  assert.equal(scriptFromSearch("?q="), "");
});

test("keeps what is not valid percent-encoding in q as written", () => {
  assert.equal(scriptFromSearch("?q=%E2%8D%B3100%"), "⍳100%");
  assert.equal(scriptFromSearch("?q=50%25%20of%zz"), "50% of%zz");
});

test("splits a script into lines at line feeds, also after carriage returns", () => {
  assert.deepEqual(scriptLines("a←1\nb←2\r\nc←3"), ["a←1", "b←2", "c←3"]);
});

test("skips blank lines", () => {
  assert.deepEqual(scriptLines("\na←1\n   \n\nb←2\n"), ["a←1", "b←2"]);
});

test("keeps a line's spaces", () => {
  assert.deepEqual(scriptLines("  ⎕←'a  b'  "), ["  ⎕←'a  b'  "]);
});

test("puts the script in the address as q, percent-encoding line breaks, spaces and characters not safe in a URL", () => {
  assert.equal(withScript(SITE, "a←1+2 3\n{⍵}¨⍳3"), `${SITE}?q=a←1%2B2%203%0A%7B⍵%7D¨⍳3`);
});

test("percent-encodes non-ASCII spaces and invisible characters", () => {
  assert.equal(withScript(SITE, "a b​c"), `${SITE}?q=a%C2%A0b%E2%80%8Bc`);
});

test("replaces q in place, keeping the other parameters as written and the fragment", () => {
  assert.equal(withScript(`${SITE}?cold&q=old&wisp=off#x`, "⍳3"), `${SITE}?cold&q=⍳3&wisp=off#x`);
});

test("adds q after the other parameters", () => {
  assert.equal(withScript(`${SITE}?transient`, "1"), `${SITE}?transient&q=1`);
});

test("removes q when the script has no lines", () => {
  assert.equal(withScript(`${SITE}?q=1&cold`, " \n "), `${SITE}?cold`);
  assert.equal(withScript(`${SITE}?q=1`, ""), SITE);
});

test("gives back the script from the address it puts it in", () => {
  const script = "a←1+2 3\n{⍺+⍵}/⍳10\n'100%' 'a&b#c=d'";
  assert.equal(scriptFromSearch(new URL(withScript(SITE, script)).search), script);
});

const JARVIS = "https://github.com/Dyalog/Jarvis/blob/master/Source/Jarvis.dyalog";
const ZIP = "https://x.org/course.zip";

test("reads one link per line from the links to import, trimmed, skipping blank lines", () => {
  assert.deepEqual(importLinks(` ${JARVIS} \n\n${ZIP}\r\n  \n`), [JARVIS, ZIP]);
  assert.deepEqual(importLinks(""), []);
});

test("keeps a link with spaces inside it whole", () => {
  assert.deepEqual(importLinks("https://x.org/a b.zip"), ["https://x.org/a b.zip"]);
});

test("puts the import link in the address as import, as written", () => {
  assert.equal(withImports(SITE, JARVIS), `${SITE}?import=${JARVIS}`);
});

test("puts each link in the address as an import of its own, in order", () => {
  assert.equal(withImports(SITE, `${ZIP}\n${JARVIS}`), `${SITE}?import=${ZIP}&import=${JARVIS}`);
});

test("percent-encodes &, #, +, % and spaces in the import link, which the address would read otherwise", () => {
  assert.equal(withImports(SITE, "https://x.org/a b+c%20d.zip?x=1&y=2#top"), `${SITE}?import=https://x.org/a%20b%2Bc%2520d.zip?x=1%26y=2%23top`);
});

test("keeps non-ASCII letters in the import link readable", () => {
  assert.equal(withImports(SITE, "https://x.org/ä/⍳.txt"), `${SITE}?import=https://x.org/ä/⍳.txt`);
});

test("replaces import in place, keeping the other parameters as written and the fragment", () => {
  assert.equal(withImports(`${SITE}?cold&import=old&q=⍳3#x`, JARVIS), `${SITE}?cold&import=${JARVIS}&q=⍳3#x`);
});

test("puts the links in place of the first import, removing the others", () => {
  assert.equal(withImports(`${SITE}?import=a&cold&import=b&q=1`, `${ZIP}\n${JARVIS}`), `${SITE}?import=${ZIP}&import=${JARVIS}&cold&q=1`);
});

test("adds import after the other parameters, keeping a readable script", () => {
  assert.equal(withImports(withScript(SITE, "⍳3"), JARVIS), `${SITE}?q=⍳3&import=${JARVIS}`);
});

test("removes every import when there are no links", () => {
  assert.equal(withImports(`${SITE}?import=x&cold&import=y`, ""), `${SITE}?cold`);
  assert.equal(withImports(`${SITE}?import=x`, "  \n "), SITE);
});

test("gives back the import links the page reads from the address it puts them in, beside the script", () => {
  const script = "⎕FIX'Jarvis.dyalog'\nj←⎕NEW Jarvis";
  for (const links of [[JARVIS], ["https://x.org/a b+c%20d.zip?x=1&y=2#top", "https://x.org/ä/⍳ 100%.txt"], ["https://x.org/?q=1&import=2", JARVIS, ZIP]]) {
    const search = new URL(withImports(withScript(SITE, script), links.join("\n"))).search;
    assert.deepEqual(filesMode(search).imports, links);
    assert.equal(scriptFromSearch(search), script);
  }
});
