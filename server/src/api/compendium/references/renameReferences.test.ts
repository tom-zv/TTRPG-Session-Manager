import { expect, test } from "vitest";
import { mentions, renameReference, renameTags, type RenamedRecord } from "./renameReferences.js";

const rename: RenamedRecord = {
  tag: "spell", from: { name: "Ember Lance", source: "HB" }, to: { name: "Cinder Spear", source: "HB" },
  followUnsourced: true, qualifyUnsourced: false,
};

test("a tag follows the rename by name and source, and other tags, names and sources stay", () => {
  expect(renameTags("Cast {@spell ember lance|hb} or {@spell Ember Lance}.", rename)).toBe("Cast {@spell Cinder Spear|HB} or {@spell Cinder Spear}.");
  const others = "{@item Ember Lance} {@item Ember Lance|HB} {@spell Ember Lance|XPHB} {@spell Ember Lance Storm|HB} Ember Lance";
  expect(renameTags(others, rename)).toBe(others);
});

test("a tag keeps its own display text, but not a copy of the old name", () => {
  expect(renameTags("{@spell Ember Lance|HB|the lance} {@spell Ember Lance||a lance} {@spell Ember Lance|HB|ember lance}", rename))
    .toBe("{@spell Cinder Spear|HB|the lance} {@spell Cinder Spear||a lance} {@spell Cinder Spear|HB}");
});

test("a tag without a source stays when another spell still has the old name, and gains one when another has the new name", () => {
  const text = "{@spell Ember Lance} {@spell Ember Lance|HB}";
  expect(renameTags(text, { ...rename, followUnsourced: false })).toBe("{@spell Ember Lance} {@spell Cinder Spear|HB}");
  expect(renameTags(text, { ...rename, qualifyUnsourced: true })).toBe("{@spell Cinder Spear|HB} {@spell Cinder Spear|HB}");
});

test("a source change moves qualified tags, and a name that no tag can hold leaves the text alone", () => {
  const moved = { ...rename, to: { name: "Ember Lance", source: "ASHES" } };
  expect(renameTags("{@spell Ember Lance|HB} {@spell Ember Lance}", moved)).toBe("{@spell Ember Lance|ASHES} {@spell Ember Lance}");
  expect(renameTags("{@spell Ember Lance|HB}", { ...rename, to: { name: "Lance | Spear", source: "HB" } })).toBe("{@spell Ember Lance|HB}");
});

test("a reference that holds the id follows whatever its source says, and keeps an alias", () => {
  const record = { ...rename, followUnsourced: false };
  expect(renameReference({ name: "Ember Lance", note: "self only" }, record)).toEqual({ name: "Ember Lance", note: "self only" });
  expect(renameReference({ name: "Ember Lance", note: "self only" }, record, true)).toEqual({ name: "Cinder Spear", note: "self only" });
  expect(renameReference({ name: "Fire Lance", source: "HB" }, record, true)).toEqual({ name: "Fire Lance", source: "HB" });
});

test("an option tag follows by name, source and kind, and gains both when the new name is shared", () => {
  const option: RenamedRecord = {
    tag: "option", from: { name: "Runeguard", source: "HB", kind: "class" }, to: { name: "Glyphguard", source: "HB", kind: "class" },
    others: [{ name: "Glyphguard", source: "PHB", kind: "feat" }],
  };
  expect(renameTags("{@option Runeguard} {@option Runeguard||class} {@option Runeguard|HB||a guard} {@option Runeguard|HB|feat}", option))
    .toBe("{@option Glyphguard|HB|class} {@option Glyphguard||class} {@option Glyphguard|HB||a guard} {@option Runeguard|HB|feat}");
});

test("a tag that fits two items of one name and source means neither", () => {
  const item: RenamedRecord = { ...rename, tag: "item", others: [{ name: "ember lance", source: "hb" }] };
  expect(renameTags("{@item Ember Lance|HB} {@item Ember Lance}", item)).toBe("{@item Ember Lance|HB} {@item Ember Lance}");
  expect(mentions("{@item Ember Lance|HB}", item)).toBe(false);
  expect(mentions("{@item ember lance|hb|a lance}", { ...item, others: [] })).toBe(true);
});

test("a rename onto a name another record already uses leaves the tags alone, so renaming back restores the link", () => {
  const lantern = { name: "Lantern", source: "homebrew" };
  const lamp = { name: "Lamp", source: "homebrew" };
  const onto: RenamedRecord = { tag: "item", from: lantern, to: lamp, others: [lamp] };
  expect(renameTags("{@item Lantern|homebrew} {@item Lantern}", onto)).toBe("{@item Lantern|homebrew} {@item Lantern}");
  // A reference to the other record's old name, or a different source, does not collide.
  const back: RenamedRecord = { tag: "item", from: lamp, to: lantern, others: [] };
  expect(renameTags("{@item Lantern|homebrew}", back)).toBe("{@item Lantern|homebrew}");
  const elsewhere: RenamedRecord = { ...onto, others: [{ name: "Lamp", source: "PHB" }] };
  expect(renameTags("{@item Lantern|homebrew}", elsewhere)).toBe("{@item Lamp|homebrew}");
});

test("a rename leaves the rule and condition tags of the same text alone", () => {
  const shield: RenamedRecord = { tag: "item", from: { name: "Shield", source: "XPHB" }, to: { name: "Buckler", source: "XPHB" }, others: [] };
  expect(renameTags("{@item Shield|XPHB} {@rule Shield|XPHB|term} {@rule Don or Doff a Shield|XPHB|action} {@condition shield|XPHB}", shield))
    .toBe("{@item Buckler|XPHB} {@rule Shield|XPHB|term} {@rule Don or Doff a Shield|XPHB|action} {@condition shield|XPHB}");
});
