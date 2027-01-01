import { describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogSpellcastingRules } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClass, PcClassId, PcFeature, PcFeatureId, PcSpell, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import { pcOpenSpellAwards, pcSpellMark } from "shared/domain/encounters/dnd5e/pcSpellGrants.js";
import { classSpellAsk } from "./classSpells.js";

const prepared: PcCatalogSpellcastingRules = {
  ability: "wis", progression: "full", preparation: "prepared", cantripsByLevel: [2, 2, 2, 3], countByLevel: [4, 5, 6, 7],
};
// The 2014 Bard's table around its first Magical Secrets.
const bard: PcCatalogSpellcastingRules = {
  ability: "cha", progression: "full", preparation: "known",
  cantripsByLevel: [2, 2, 2, 3, 3, 3, 3, 3, 3, 4, 4], countByLevel: [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15],
};
const secrets = [1, 2].map((n): PcCatalogChoice => ({
  kind: "spell", key: `magical-secrets-10-${n}`, label: "Magical Secrets", count: 1, level: 10, mode: "known", filter: {},
}));
const modifiers = { str: 0, dex: 0, con: 0, int: 0, wis: 3, cha: 3 };

const spell = (id: string, level: number, availability: PcSpell["availability"] = "learned"): PcSpell =>
  ({ id: id as PcSpellId, name: id, source: "TST", level, availability });
const spells = (prefix: string, count: number, level: number, availability?: PcSpell["availability"]) =>
  Array.from({ length: count }, (_, index) => spell(`${prefix}-${index}`, level, availability));
const marks = (ids: PcSpell[], choice?: string, at = 1) => ids.map((row, index) => pcSpellMark(row.id, `line-${index}`, at, "classLevel", choice));

function setup(rules: PcCatalogSpellcastingRules, level: number, held: PcSpell[], parts: {
  origin?: Partial<PcClass["origin"]>; subclass?: PcSpell[]; feature?: PcSpell[];
} = {}) {
  const id = "caster" as PcClassId;
  const entry: PcClass = {
    id, level, hitDie: 8, rules: { spellcasting: rules },
    origin: { name: "Caster", catalogId: 1, choices: [], ...parts.origin },
    ...(parts.subclass ? { subclass: { name: "Path", catalogId: 2, choices: [], applied: marks(parts.subclass) } } : {}),
  };
  const features: PcFeature[] = parts.feature ? [{
    id: "gift" as PcFeatureId, name: "Gift", category: "class", classId: id, choices: [], paragraphs: [],
    source: { name: "Gift", catalogId: 3, applied: marks(parts.feature) },
  }] : [];
  const build = {
    classes: [entry], features,
    spellSources: [{ id: "source" as PcSpellSourceId, classId: id, origin: { name: "Caster", catalogId: 1 }, spells: held }],
  } as unknown as PcBuild;
  return { entry, build };
}

describe("a level asks for the class picks the table allows", () => {
  test("a cantrip a subclass or a feature granted takes none of the class's cantrips", () => {
    const picked = spells("own", 2, 0);
    const domain = spells("domain", 1, 0);
    const gift = spells("gift", 1, 0);
    const { entry, build } = setup(prepared, 4, [...picked, ...domain, ...gift], { subclass: domain, feature: gift });
    expect(classSpellAsk(entry, build, build, modifiers, [])?.cantrips).toBe(1);
  });

  test("a cantrip the class itself grants without a choice is extra", () => {
    const mending = spells("mending", 1, 0, "alwaysPrepared");
    const { entry, build } = setup(prepared, 4, [...spells("own", 2, 0), ...mending], { origin: { applied: marks(mending) } });
    expect(classSpellAsk(entry, build, build, modifiers, [])?.cantrips).toBe(1);
  });

  test("a subclass's spells take none of a known caster's spells known", () => {
    const granted = spells("domain", 2, 1);
    const { entry, build } = setup(bard, 5, [...spells("own", 7, 1), ...granted], { subclass: granted });
    expect(classSpellAsk(entry, build, build, modifiers, [])?.spells).toBe(1);
  });

  test("Magical Secrets left open at this level are not offered as ordinary picks", () => {
    const { entry, build } = setup(bard, 10, spells("own", 12, 1));
    expect(classSpellAsk(entry, build, build, modifiers, [], { choices: secrets })?.spells ?? 0).toBe(0);
    // Still open a level later: the table's one new spell is offered, the two places stay the award's.
    const later = setup(bard, 11, spells("own", 12, 1));
    expect(classSpellAsk(later.entry, later.build, later.build, modifiers, [], { choices: secrets })?.spells).toBe(1);
  });

  test("a 2014 Bard reaches 18 with 22 spells known, the last two of them the any-class choices", () => {
    const table = { ...bard, countByLevel: [4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 15, 16, 18, 19, 19, 20, 22] };
    const open = [1, 2].map((n): PcCatalogChoice => ({
      kind: "spell", key: `magical-secrets-18-${n}`, label: "Magical Secrets", count: 1, level: 18, mode: "known",
      filter: { levels: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] },
    }));
    // Twenty held at 17, four of them the level 10 and 14 secrets: the two new places are the award's alone.
    const before = setup(table, 18, spells("own", 20, 1));
    expect(pcOpenSpellAwards(before.entry, { choices: open })).toBe(2);
    expect(classSpellAsk(before.entry, before.build, before.build, modifiers, [], { choices: open })?.spells ?? 0).toBe(0);
    // A character who added the two by hand already holds 22: nothing more is asked.
    const byHand = setup(table, 18, spells("own", 22, 1));
    expect(classSpellAsk(byHand.entry, byHand.build, byHand.build, modifiers, [], { choices: open })?.spells ?? 0).toBe(0);
  });

  test("Magical Secrets answered at this level take their places, a cantrip among them a spell known", () => {
    const before = setup(bard, 9, [...spells("own", 12, 1), ...spells("trick", 4, 0)]);
    const picks = [spell("secret-spell", 3), spell("secret-cantrip", 0)];
    const after = setup(bard, 10, [...before.build.spellSources[0].spells, ...picks], { origin: {
      applied: picks.flatMap((row, index) => marks([row], secrets[index].key, 10)),
      choices: picks.map((row, index) => ({ key: secrets[index].key, selections: [{ key: row.id, label: row.name }] })),
    } });
    const ask = classSpellAsk(after.entry, after.build, before.build, modifiers, [], { choices: secrets });
    expect(ask?.spells ?? 0).toBe(0);
    expect(ask?.cantrips ?? 0).toBe(0);
  });

  test("a spell granted in another printing frees the place its preparation held", () => {
    const official = { school: "abjuration" as const, castingUnit: "action" as const, damage: [] };
    const own = ["Cure Wounds", "Bane", "Sleep", "Bless"].map((name, at): PcSpell =>
      ({ id: `own-${at}` as PcSpellId, name, spellId: 100 + at, level: 1, availability: "preparable", magic: official }));
    const granted = ["Cure Wounds", "Bane"].map((name, at): PcSpell =>
      ({ id: `granted-${at}` as PcSpellId, name, spellId: 200 + at, level: 1, availability: "alwaysPrepared" }));
    const before = setup(prepared, 3, own);
    const after = setup(prepared, 3, [...own, ...granted], { subclass: granted });
    const ask = (officialIds?: ReadonlySet<number>) => classSpellAsk(after.entry, after.build, before.build, modifiers, own.map(row => row.id),
      undefined, undefined, undefined, officialIds);
    // The draft's copies carry no facts yet: the Compendium's list says which are official.
    expect(ask(new Set([200, 201]))?.spells).toBe(4);
    expect(ask(new Set([200, 201]))?.always).toEqual(new Set(["cure wounds", "bane"]));
    // A homebrew namesake covers nothing, as at the save.
    expect(ask()?.spells).toBe(2);
  });
});
