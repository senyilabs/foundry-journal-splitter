import { test } from "node:test";
import assert from "node:assert/strict";
import { DENSITY, planSort, childLevel, absolutize, rewriteLinks, mergeOwnership, joinPages } from "../scripts/split.js";

test("new pages go straight after the split page", () => {
  const pages = [{ id: "c", sort: 300 }, { id: "a", sort: 100 }, { id: "b", sort: 200 }];
  const { updates, sorts } = planSort(pages, "a", 2);
  assert.deepEqual(sorts, [2 * DENSITY, 3 * DENSITY]);
  const after = Object.fromEntries(updates.map((u) => [u._id, u.sort]));
  assert.equal(after.a, DENSITY);
  assert.equal(after.b, 4 * DENSITY);
  assert.equal(after.c, 5 * DENSITY);
});

test("pages already in place are left alone", () => {
  const pages = [{ id: "a", sort: DENSITY }, { id: "b", sort: 2 * DENSITY }];
  const { updates, sorts } = planSort(pages, "b", 1);
  assert.deepEqual(updates, []);
  assert.deepEqual(sorts, [3 * DENSITY]);
});

test("nested pages sit one level deeper, at most 6", () => {
  assert.equal(childLevel(1), 2);
  assert.equal(childLevel(6), 6);
  assert.equal(childLevel(undefined), 2);
});

test("links to sibling pages are written out in full", () => {
  const html = "See @UUID[.abc]{Hall} and @UUID[.abc#door] but not @UUID[..x] or @UUID[Actor.y]";
  assert.equal(absolutize(html, "JournalEntry.J"),
    "See @UUID[JournalEntry.J.JournalEntryPage.abc]{Hall} and @UUID[JournalEntry.J.JournalEntryPage.abc#door] but not @UUID[..x] or @UUID[Actor.y]");
});

const moves = new Map([
  ["room-1", { uuid: "JournalEntry.J.JournalEntryPage.N1", id: "N1", journal: "J", slug: null }],
  ["treasure", { uuid: "JournalEntry.J.JournalEntryPage.N1", id: "N1", journal: "J", slug: "treasure" }],
  ["treasure$1", { uuid: "JournalEntry.K.JournalEntryPage.N2", id: "N2", journal: "K", slug: "treasure" }],
]);
const ctx = { from: "JournalEntry.J.JournalEntryPage.P", fromId: "P", origin: "J", moves };

test("links to moved headings follow them", () => {
  const html = "@UUID[JournalEntry.J.JournalEntryPage.P#room-1]{Room 1} @UUID[JournalEntry.J.JournalEntryPage.P#treasure$1]{loot}";
  const out = rewriteLinks(html, { ...ctx, here: "X" });
  assert.equal(out.count, 2);
  assert.equal(out.html, "@UUID[JournalEntry.J.JournalEntryPage.N1]{Room 1} @UUID[JournalEntry.K.JournalEntryPage.N2#treasure]{loot}");
});

test("relative links stay relative only inside the same journal", () => {
  const out = rewriteLinks("@UUID[.P#treasure] @UUID[.P#treasure$1]", { ...ctx, here: "J" });
  assert.equal(out.html, "@UUID[.N1#treasure] @UUID[JournalEntry.K.JournalEntryPage.N2#treasure]");
});

test("other links are left alone", () => {
  const html = "@UUID[JournalEntry.J.JournalEntryPage.P#intro] @UUID[JournalEntry.J.JournalEntryPage.P] @UUID[.P#room-1] @UUID[JournalEntry.Z.JournalEntryPage.Q#room-1]";
  const out = rewriteLinks(html, { ...ctx, here: "OTHER" });
  assert.equal(out.count, 0);
  assert.equal(out.html, html);
});

test("joined journal gets each user's highest permission", () => {
  assert.deepEqual(mergeOwnership([{ default: 0, u1: 3 }, { default: 2 }, { u2: 1 }]), { default: 2, u1: 3, u2: 1 });
});

test("joining keeps page order and names single pages after their journal", () => {
  const pages = joinPages([
    { name: "Room 2", uuid: "JournalEntry.B", ownership: { default: 2 }, pages: [
      { _id: "x", name: "Text", sort: 5, category: "c1", ownership: { default: -1 }, text: { content: "go @UUID[.y]" } },
    ] },
    { name: "Notes", uuid: "JournalEntry.C", ownership: { default: 0 }, pages: [
      { _id: "z2", name: "Second", sort: 20, ownership: { default: 0, u1: 3 } },
      { _id: "z1", name: "First", sort: 10, ownership: { default: -1 } },
    ] },
  ], { inherit: -1 });
  assert.deepEqual(pages.map((p) => p.name), ["Room 2", "First", "Second"]);
  assert.deepEqual(pages.map((p) => p.sort), [DENSITY, 2 * DENSITY, 3 * DENSITY]);
  assert.deepEqual(pages[0].ownership, { default: 2 });
  assert.deepEqual(pages[2].ownership, { default: 0, u1: 3 });
  assert.equal(pages[0].text.content, "go @UUID[JournalEntry.B.JournalEntryPage.y]");
  assert.ok(pages.every((p) => !("_id" in p) && !("category" in p)));
});
