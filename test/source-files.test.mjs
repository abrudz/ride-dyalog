import { test } from "node:test";
import assert from "node:assert/strict";
import { getLine, isSourceFile } from "../src/source-files.mjs";

test("takes files named .aplf, .aplo, .apln, .aplc, .apli, .apla and .dyalog for APL source", () => {
  for (const name of ["f.aplf", "op.aplo", "ns.apln", "Class.aplc", "Iface.apli", "arr.apla", "Jarvis.dyalog"]) {
    assert.equal(isSourceFile(`/${name}`), true, name);
  }
});

test("does not take files with other extensions for APL source", () => {
  for (const name of ["notes.apl", "f.aplx", "build.dyalogbuild", "f.aplf.txt", "course.zip", "aplf", "dyalog"]) {
    assert.equal(isSourceFile(`/${name}`), false, name);
  }
});

test("takes only files at the top of the folder, not inside a folder", () => {
  assert.equal(isSourceFile("/proj/f.aplf"), false);
  assert.equal(isSourceFile("/proj/sub/Jarvis.dyalog"), false);
});

test("loads a source file with ]Get and its path relative to the working folder", () => {
  assert.equal(getLine("/Jarvis.dyalog"), "]Get ./Jarvis.dyalog");
  assert.equal(getLine("/⍳fn.aplf"), "]Get ./⍳fn.aplf");
});

test("quotes a path with spaces or quotes, which user commands take as separating or quoting arguments", () => {
  assert.equal(getLine("/my fn.aplf"), ']Get "./my fn.aplf"');
  assert.equal(getLine("/it's.aplf"), ']Get "./it\'s.aplf"');
  assert.equal(getLine('/say "hi".aplf'), "]Get './say \"hi\".aplf'");
});
