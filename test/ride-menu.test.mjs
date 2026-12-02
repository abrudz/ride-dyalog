import { test } from "node:test";
import assert from "node:assert/strict";
import { addFilesMenu } from "../src/ride-menu.mjs";

function fakeRide() {
  const rendered = [];
  return { rendered, installMenu(mx) { rendered.push(mx); } };
}
const menu = () => [{ "": "&Edit", items: [] }, { "": "&Help", items: [] }];

test("puts Files first in the menu RIDE renders, with the given action", () => {
  const D = fakeRide();
  const action = () => {};
  addFilesMenu(D, action);
  D.installMenu(menu());
  const [first, ...rest] = D.rendered[0];
  assert.equal(first[""], "&Files");
  assert.equal(first.action, action);
  assert.deepEqual(rest.map((m) => m[""]), ["&Edit", "&Help"]);
});

test("keeps Files first, once, each time RIDE renders the menu again", () => {
  const D = fakeRide();
  addFilesMenu(D, () => {});
  D.installMenu(menu());
  D.installMenu(menu());
  for (const mx of D.rendered) assert.deepEqual(mx.map((m) => m[""]), ["&Files", "&Edit", "&Help"]);
});

test("leaves RIDE's own menu description unchanged", () => {
  const D = fakeRide();
  addFilesMenu(D, () => {});
  const mx = menu();
  D.installMenu(mx);
  assert.deepEqual(mx.map((m) => m[""]), ["&Edit", "&Help"]);
});
