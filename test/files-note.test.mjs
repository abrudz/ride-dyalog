import { test } from "node:test";
import assert from "node:assert/strict";
import { filesNote } from "../src/files-note.mjs";

function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const element = { textContent: "", hidden: true };
  return { element, say: filesNote(element), tick: (ms) => t.mock.timers.tick(ms) };
}

test("shows a message until another replaces it", (t) => {
  const { element, say, tick } = setup(t);
  say("Another tab is keeping your files.");
  tick(60_000);
  assert.equal(element.textContent, "Another tab is keeping your files.");
  assert.equal(element.hidden, false);
});

test("hides a timed message after its time when no lasting message was shown", (t) => {
  const { element, say, tick } = setup(t);
  say("Imported 3 files.", 8);
  tick(7_999);
  assert.equal(element.textContent, "Imported 3 files.");
  assert.equal(element.hidden, false);
  tick(1);
  assert.equal(element.hidden, true);
});

test("returns to the lasting message after a timed one", (t) => {
  const { element, say, tick } = setup(t);
  say("Files written here are not kept.");
  say("Imported 3 files.", 8);
  assert.equal(element.textContent, "Imported 3 files.");
  tick(8_000);
  assert.equal(element.textContent, "Files written here are not kept.");
  assert.equal(element.hidden, false);
});

test("keeps a lasting message that replaces a timed one", (t) => {
  const { element, say, tick } = setup(t);
  say("Imported 3 files.", 8);
  say("Saving your files failed.");
  tick(8_000);
  assert.equal(element.textContent, "Saving your files failed.");
  assert.equal(element.hidden, false);
});
