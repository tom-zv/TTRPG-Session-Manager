import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { enumerateInventory, scanInventory } from "./inventory.js";
import { sourceIdentity } from "./sourceIdentity.js";

const inventory = (data: Record<string, unknown>) => enumerateInventory([{ path: "fixture.json", data }]);

test("only the revised printing is inventoried and a missing copy cannot fall back to a namesake", () => {
  const classic = { name: "Mist", source: "PHB" };
  const revised = { name: "Mist", source: "XPHB" };
  const result = inventory({ spell: [classic, revised, { name: "Cloud", source: "XPHB",
    _copy: { name: "Mist", source: "DMG" } }] });
  expect(result.candidates).toMatchObject([{ name: "Mist", edition: "2024", path: "fixture.json#/spell/1" }]);
  expect(result.candidates[0].id).not.toBe(sourceIdentity("spell", classic));
  expect(result.losses).toEqual([expect.stringContaining("Mist")]);
});

test("copy pointers match the book even when edition is explicit or the source is inherited", () => {
  const result = inventory({
    spell: [{ name: "Mist", source: "XPHB", edition: "classic", entries: ["Fog"] },
      { name: "Cloud", source: "XPHB", _copy: { name: "Mist", source: "XPHB" } }],
    magicvariant: [{ name: "Glow", requires: [{ type: "M|XPHB" }], inherits: { source: "XDMG" } },
      { name: "Radiance", source: "XDMG", _copy: { name: "Glow", source: "XDMG" } }],
  });
  expect(result.losses).toEqual([]);
  expect(result.candidates.find(row => row.name === "Cloud")?.record.entries).toEqual(["Fog"]);
  expect(result.candidates.find(row => row.name === "Radiance")?.record.requires).toEqual([{ type: "M|XPHB" }]);
});

test("only unresolved legendary group references are reported across input files", () => {
  const group = { name: "Den", source: "XMM" };
  const result = enumerateInventory([
    { path: "monsters.json", data: { monster: [
      { name: "Wolf", source: "XMM", legendaryGroup: group },
      { name: "Bear", source: "XMM", legendaryGroup: { ...group, name: "Cave" } },
    ] } },
    { path: "groups.json", data: { legendaryGroup: [group] } },
  ]);
  expect(result.missingSources).toEqual(["legendaryGroup:cave|xmm"]);
});

test("copied abilities and named choices keep their owner and section across reordering", () => {
  const action = [{ name: "Gaze", entries: [{ type: "list", items: [{ name: "Sleep" }] }] }, { name: "Bite" }];
  const base = { name: "Serpent", source: "XMM", action, reaction: [{ name: "Bite" }] };
  const copy = { name: "Viper", source: "XMM", _copy: { name: "Serpent", source: "XMM" } };
  const first = inventory({ monster: [base, copy] });
  const second = inventory({ monster: [copy, { ...base, action: [...action].reverse() }] });
  expect(first.losses).toEqual([]);
  expect(second.idDigest).toBe(first.idDigest);
  expect(first.candidates.filter(row => row.name === "Sleep")).toHaveLength(2);
  expect(new Set(first.candidates.filter(row => row.name === "Bite").map(row => row.id)).size).toBe(4);
  expect(inventory({ monster: [{ ...base, action: [action[0], action[0]] }] }).losses.length).toBeGreaterThan(0);
});

test("a summon version keeps the renamed action and drops the other form", () => {
  const result = inventory({ monster: [{ name: "Spirit", source: "XPHB", action: [{ name: "Fire" }, { name: "Ice" }],
    _versions: [{ name: "Ember", _mod: { _: { mode: "addSenses", senses: { type: "darkvision", range: 120 } },
      action: [{ mode: "removeArr", names: ["Ice"] },
      { mode: "renameArr", renames: { rename: "Fire", with: "Burn" } }] } }] }] });
  const version = result.candidates.find(row => row.name === "Ember");
  expect(version?.record.senses).toEqual(["darkvision 120 ft."]);
  expect(result.candidates.filter(row => row.parentId === version?.id).map(row => row.name)).toEqual(["Burn"]);
});

test("template choices expand under their own class and level without merging namesakes", () => {
  const feature = { name: "Focus", source: "XPHB", classSource: "XPHB", className: "Mage", level: 1,
    _versions: [{ _abstract: { name: "{{element}} Focus" }, _implementations: [{ _variables: { element: "Air" } }] }] };
  const result = inventory({ classFeature: [feature, { ...feature, level: 2 }, { ...feature, className: "Sage" }] });
  expect(result.losses).toEqual([]);
  expect(result.candidates.filter(row => row.name === "Air Focus")).toHaveLength(3);
});

test("a consumable retains spell links and a magic family generates its inherited specific", () => {
  const result = inventory({
    item: [{ name: "Potion", source: "XDMG", type: "P|XDMG", attachedSpells: ["fly|xphb"] }],
    baseitem: [{ name: "Sword", source: "XPHB", type: "M|XPHB" }],
    magicvariant: [{ name: "Glow", requires: [{ type: "M|XPHB" }],
      inherits: { namePrefix: "Glowing ", source: "XDMG", entries: [{ name: "Flare" }] } }],
  });
  expect(result.candidates.find(row => row.name === "Potion")?.record.attachedSpells).toEqual(["fly|xphb"]);
  const sword = result.candidates.find(row => row.name === "Glowing Sword");
  expect(sword?.origin).toBe("specific");
  expect(sword?.path).toContain("/specific/fixture.json#/baseitem/0");
  expect(result.candidates.some(row => row.parentId === sword?.id && row.name === "Flare")).toBe(true);
});

test("an absent or unreadable pinned file fails the scan without fetching a replacement", async () => {
  const root = await mkdtemp(join(tmpdir(), "inventory-"));
  const ref = "a".repeat(40);
  try {
    await expect(scanInventory(root, ref)).rejects.toThrow("ENOENT");
    const dir = join(root, ref, "data", "spells");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "spells-xphb.json"), "{");
    await expect(scanInventory(root, ref)).rejects.toThrow(SyntaxError);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
