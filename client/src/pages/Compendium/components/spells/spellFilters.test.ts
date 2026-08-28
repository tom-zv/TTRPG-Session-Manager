import { describe, expect, test } from "vitest";
import type { SpellSummary } from "shared/domain/dnd5e/spell.js";
import { EMPTY_SPELL_FILTERS, collectSpellFilterOptions, filterSpells, hasActiveSpellFilters, sortSpells } from "./spellFilters.js";

const spell = (overrides: Partial<SpellSummary>): SpellSummary => ({
  id: 1,
  name: "Spell",
  source: "PHB",
  level: 1,
  school: "evocation",
  ritual: false,
  concentration: false,
  castingTime: "1 action",
  castingUnit: "action",
  components: { v: true, s: true, m: false },
  classes: [],
  damageTypes: [],
  saves: [],
  aliases: [],
  ...overrides,
});

const fireBolt = spell({ id: 1, name: "Fire Bolt", level: 0, aliases: ["Firebolt"] });
const alarm = spell({ id: 2, name: "Alarm", level: 1, castingTime: "1 minute", castingUnit: "minute", ritual: true });
const shield = spell({ id: 3, name: "Shield", level: 1, castingTime: "1 reaction", castingUnit: "reaction" });
const fireball = spell({ id: 4, name: "Fireball", level: 3 });
const all = [fireBolt, alarm, shield, fireball];

const names = (spells: SpellSummary[]) => spells.map(entry => entry.name);

describe("spell filters", () => {
  test("name search also matches a spell's aliases", () => {
    expect(names(filterSpells(all, { ...EMPTY_SPELL_FILTERS, search: " firebolt " }))).toEqual(["Fire Bolt"]);
  });

  test("the 'longer' casting filter keeps only spells cast in minutes or hours", () => {
    expect(names(filterSpells(all, { ...EMPTY_SPELL_FILTERS, casting: "longer" }))).toEqual(["Alarm"]);
  });

  test("sorting by level orders by level, then by name within a level", () => {
    expect(names(sortSpells([fireball, shield, alarm, fireBolt], "level"))).toEqual(["Fire Bolt", "Alarm", "Shield", "Fireball"]);
  });
});

describe("spell origin and source filters", () => {
  const official = spell({ id: 10, name: "Cure Wounds", source: "XPHB", origin: "imported" });
  const edited = spell({ id: 11, name: "Fireball", source: "XPHB", origin: "edited" });
  const mine = spell({ id: 12, name: "Table Blast", source: "homebrew", origin: "homebrew" });
  const index = [official, edited, mine];

  test("the origin filter keeps spells of that origin only", () => {
    expect(names(filterSpells(index, { ...EMPTY_SPELL_FILTERS, origin: "edited" }))).toEqual(["Fireball"]);
    expect(names(filterSpells(index, { ...EMPTY_SPELL_FILTERS, origin: "homebrew" }))).toEqual(["Table Blast"]);
  });

  test("origin and source combine, and either counts as an active filter", () => {
    expect(names(filterSpells(index, { ...EMPTY_SPELL_FILTERS, origin: "imported", source: "XPHB" }))).toEqual(["Cure Wounds"]);
    expect(filterSpells(index, { ...EMPTY_SPELL_FILTERS, origin: "homebrew", source: "XPHB" })).toEqual([]);
    expect(hasActiveSpellFilters({ ...EMPTY_SPELL_FILTERS, source: "XPHB" })).toBe(true);
    expect(hasActiveSpellFilters(EMPTY_SPELL_FILTERS)).toBe(false);
  });

  test("the source choices are the distinct sources, in order", () => {
    expect(collectSpellFilterOptions(index).sources).toEqual(["homebrew", "XPHB"]);
  });
});

