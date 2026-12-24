import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { PC_NAMED_SPELL_LABEL, pcSiblingNamedSpells, pcSpellPairs } from "shared/domain/encounters/dnd5e/pcAcquire/casting.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { withoutGrantedSpells } from "./playerOptionRecord.js";

// A player's record of every pinned option with all its granted spells left out, and with each left out alone: the packages
// that give "a different spell if you know it" are told without the name, and no other option is taken for them. It needs the
// importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL("../../../../.cache/5etools", import.meta.url)),
  "01b77a4f43acd1de2822250d1046f1a4d83334ec", "data");

function pinnedOptions(): Map<string, PcCatalogOptionDetail> {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(data, file), "utf8"));
  const { rows } = buildPcCatalogImportPlan({
    classFiles: readdirSync(join(data, "class")).filter(file => /^class-.*\.json$/.test(file)).map(file => ({ file: `class/${file}`, data: read(`class/${file}`) })),
    races: read("races.json"), backgrounds: read("backgrounds.json"), feats: read("feats.json"), optionalFeatures: read("optionalfeatures.json"),
    items: read("items.json"), itemsBase: read("items-base.json"),
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true }));
  return new Map(rows.map(({ key, kind, name, content }) => [key, { kind, name, metadata: content.metadata, choices: content.choices } as PcCatalogOptionDetail]));
}

const PAIRS = {
  "subclass:illusion|wizard|phb|phb": "minor illusion", "subclass:illusion|wizard|xphb|phb": "minor illusion", "subclass:illusionist|wizard|xphb|xphb": "minor illusion",
  "feat:cold caster|frhof": "ray of frost", "feat:light bringer|abh": "light",
};

describe.skipIf(!existsSync(data))("a player's record of the pinned options", () => {
  const options = existsSync(data) ? pinnedOptions() : new Map<string, PcCatalogOptionDetail>();
  const granting = [...options].filter(([, option]) => option.metadata.spellSuggestions?.length);
  const pairsOf = (option: PcCatalogOptionDetail) => pcSpellPairs(option).map(({ groupId, named, other }) => ({ groupId, named, other }));

  test("the options with such packages are these", () => {
    expect(Object.fromEntries([...options].flatMap(([key, option]) => pcSpellPairs(option).map(pair => [key, [...pair.names].join()])))).toEqual(PAIRS);
  });

  test("the packages are the same whichever spells are left out", () => {
    expect(granting.length).toBeGreaterThan(300);
    const wrong = granting.filter(([, option]) => {
      const count = option.metadata.spellSuggestions!.length;
      const records = [() => false, ...Array.from({ length: count }, (_, left) => (index: number) => index !== left)].map(usable => withoutGrantedSpells(option, usable));
      return records.some(record => JSON.stringify(pairsOf(record)) !== JSON.stringify(pairsOf(option)));
    });
    expect(wrong.map(([key]) => key)).toEqual([]);
  });

  test.each(Object.entries(PAIRS))("%s says %s in no label, filter or list", (key, name) => {
    const option = options.get(key)!;
    const record = withoutGrantedSpells(option, () => false);
    const said: string[] = [];
    const walk = (value: unknown, at: string) => {
      if (typeof value === "string") { if (!["id", "groupId", "alternativeId", "key", "named", "other"].includes(at) && new RegExp(`\\b${name}\\b`, "i").test(value)) said.push(`${at}: ${value}`); }
      else if (Array.isArray(value)) value.forEach(entry => walk(entry, at));
      else if (value && typeof value === "object") Object.entries(value).forEach(([field, entry]) => walk(entry, field));
    };
    walk([record.metadata, record.choices, record.spellPairs], "");
    expect(said).toEqual([]);
    const [pair] = pcSpellPairs(record);
    const label = record.metadata.groups!.find(group => group.id === pair.groupId)!.alternatives.find(entry => entry.id === pair.named)!.label;
    expect(label).toBe(key.startsWith("feat:cold") ? "Spell package 1" : PC_NAMED_SPELL_LABEL);
    expect(record.metadata.groups!.map(group => group.alternatives.map(entry => entry.id))).toEqual(option.metadata.groups!.map(group => group.alternatives.map(entry => entry.id)));
    const asked = record.choices.find(choice => choice.branch?.alternativeId === pair.other)!;
    expect(pcSiblingNamedSpells(record, asked).size).toBe(0);
    expect([...pcSiblingNamedSpells(option, asked)]).toEqual([name]);
  });
});

test("a hidden spell with a common word as its name leaves training of that name as printed", () => {
  const training = [{ kind: "armor", value: "light", label: "Light" }, { kind: "weapon", value: "light crossbow", label: "Light Crossbow" }];
  const option = {
    kind: "feat", name: "Lamplighter", choices: [{ kind: "spell", key: "other", label: "Choose another cantrip than Light", count: 1, filter: { levels: [0] }, branch: { groupId: "g", alternativeId: "2" } }],
    metadata: {
      proficiencies: training, startingProficiencies: training,
      groups: [{ id: "g", label: "Cantrip", alternatives: [{ id: "1", label: "Light" }, { id: "2", label: "A different cantrip" }] }],
      spellGroups: [{ id: "s", label: "Light", branch: { groupId: "g", alternativeId: "1" } }],
      spellSuggestions: [{ name: "Light", source: "PHB", mode: "known", spellGrant: { groupId: "s" } }],
    },
  } as unknown as PcCatalogOptionDetail;
  const { metadata, choices } = withoutGrantedSpells(option, () => false);
  expect([metadata.proficiencies, metadata.startingProficiencies]).toEqual([training, training]);
  expect(metadata.groups![0].alternatives.map(({ label }) => label)).toEqual([PC_NAMED_SPELL_LABEL, "A different cantrip"]);
  expect([metadata.spellGroups![0].label, choices[0].label, metadata.spellSuggestions]).toEqual([PC_NAMED_SPELL_LABEL, "Choose another cantrip than the spell this option names", []]);
});
