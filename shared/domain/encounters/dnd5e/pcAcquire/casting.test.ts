import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogMetadata, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { pcSiblingNamedSpells } from "./casting.js";
import { option } from "./fixtures.testSupport.js";

describe("pcSiblingNamedSpells: a package's \"a different spell\" pick (Q72)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const ask = (id: string): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-_-1`, label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] }, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
  });
  const named = (id: string, name: string) => ({ name, source: "xphb", group: id, mode: "known" as const, spellGrant: { groupId: id } });
  const packages = (ids: string[]): PcCatalogMetadata => ({
    groups: [{ id: "spell-package", label: "Spell package", alternatives: ids.map(id => ({ id, label: id })) }],
    spellGroups: ids.map(id => ({ id, label: id, branch: pkg(id) })),
  });
  const coldCaster = option(950, "feat", "Cold Caster", {
    metadata: { ...packages(["spells-1", "spells-2"]), spellSuggestions: [named("spells-1", "ray of frost")] }, choices: [ask("spells-2")],
  });

  test("Cold Caster's second package leaves out the first package's Ray of Frost", () => {
    expect([...pcSiblingNamedSpells(coldCaster, ask("spells-2"))]).toEqual(["ray of frost"]);
  });

  test.each<[string, Partial<PcCatalogOptionDetail>]>([
    ["the other package also asks for a spell", { choices: [ask("spells-1"), ask("spells-2")] }],
    ["the choice's own package names a spell", { metadata: { ...coldCaster.metadata, spellSuggestions: [named("spells-1", "ray of frost"), named("spells-2", "light")] } }],
    ["the group has three packages", { metadata: { ...packages(["spells-1", "spells-2", "spells-3"]), spellSuggestions: [named("spells-1", "ray of frost")] } }],
    ["the other package only expands a list", { metadata: { ...coldCaster.metadata, spellSuggestions: [{ ...named("spells-1", "ray of frost"), mode: "expanded" }] } }],
  ])("nothing is left out when %s", (_, patch) => {
    expect(pcSiblingNamedSpells({ ...coldCaster, ...patch }, ask("spells-2")).size).toBe(0);
  });

  test("a choice outside any package excludes nothing", () => {
    expect(pcSiblingNamedSpells(coldCaster, { ...ask("spells-2"), branch: undefined }).size).toBe(0);
  });
});
