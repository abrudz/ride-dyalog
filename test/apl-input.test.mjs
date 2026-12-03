import { test } from "node:test";
import assert from "node:assert/strict";
import { prefixInput } from "../src/apl-input.mjs";

const glyphs = { i: "⍳", r: "⍴", x: "⊃", "`": "⋄", "<": "≤" };
const keys = { prefix: "`", glyphs };

// Types `text` a character at a time at the end of the field, as the browser reports typing, and
// applies the edits asked for; the field's text afterwards.
function type(text, { value = "", input = prefixInput(), using = keys } = {}) {
  for (const data of text) {
    value += data;
    const edit = input({ inputType: "insertText", data, value, caret: value.length }, using);
    if (edit) value = value.slice(0, edit.from) + edit.text + value.slice(edit.to);
  }
  return value;
}

test("types a key's glyph for the prefix followed by the key", () => {
  assert.equal(type("`i"), "⍳");
});

test("replaces only the prefix and the key, at the caret", () => {
  const input = prefixInput();
  assert.equal(input({ inputType: "insertText", data: "`", value: "ab`cd", caret: 3 }, keys), null);
  assert.deepEqual(input({ inputType: "insertText", data: "i", value: "ab`icd", caret: 4 }, keys), { from: 2, to: 4, text: "⍳" });
});

test("types the prefix for the prefix followed by a space", () => {
  assert.equal(type("` "), "`");
});

test("types the prefix key's own glyph for the prefix typed twice", () => {
  assert.equal(type("``"), "⋄");
});

test("leaves the prefix and a key without a glyph as typed", () => {
  assert.equal(type("`q"), "`q");
});

test("combines each prefix with the key after it", () => {
  assert.equal(type("a`ib`r"), "a⍳b⍴");
});

test("does not combine the prefix typed as prefix and space with the next key", () => {
  assert.equal(type("` x"), "`x");
});

test("does not combine a key with the glyph typed before it", () => {
  assert.equal(type("``i"), "⋄i");
});

test("uses the prefix key it is given", () => {
  const less = { prefix: "<", glyphs };
  assert.equal(type("<i", { using: less }), "⍳");
  assert.equal(type("`i", { using: less }), "`i");
});

test("combines a prefix composed through a dead key with the key typed after it", () => {
  const input = prefixInput();
  assert.equal(input({ inputType: "insertCompositionText", data: "`", value: "`", caret: 1 }, keys), null);
  assert.deepEqual(input({ inputType: "insertText", data: "i", value: "`i", caret: 2 }, keys), { from: 0, to: 2, text: "⍳" });
});

test("does not combine a pasted prefix with the key typed after it", () => {
  const input = prefixInput();
  assert.equal(input({ inputType: "insertFromPaste", data: "`", value: "`", caret: 1 }, keys), null);
  assert.equal(input({ inputType: "insertText", data: "i", value: "`i", caret: 2 }, keys), null);
});

test("does not combine a prefix the caret has moved away from", () => {
  const input = prefixInput();
  assert.equal(input({ inputType: "insertText", data: "`", value: "a`", caret: 2 }, keys), null);
  assert.equal(input({ inputType: "insertText", data: "i", value: "ia`", caret: 1 }, keys), null);
});

test("does not combine a prefix deleted before the key", () => {
  const input = prefixInput();
  assert.equal(input({ inputType: "insertText", data: "`", value: "`", caret: 1 }, keys), null);
  assert.equal(input({ inputType: "deleteContentBackward", data: null, value: "", caret: 0 }, keys), null);
  assert.equal(input({ inputType: "insertText", data: "i", value: "i", caret: 1 }, keys), null);
});

test("leaves text inserted several characters at once as it is", () => {
  const input = prefixInput();
  assert.equal(input({ inputType: "insertText", data: "`", value: "`", caret: 1 }, keys), null);
  assert.equal(input({ inputType: "insertText", data: "ix", value: "`ix", caret: 3 }, keys), null);
});
