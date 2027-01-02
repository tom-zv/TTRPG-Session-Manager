import { isDeepStrictEqual } from "node:util";
import { describe, expect, test } from "vitest";
import { spellEffectPreset } from "shared/domain/dnd5e/spellEffect.js";
import { isHitPointChange } from "shared/domain/dnd5e/statChange.js";
import { validateSpellCast } from "shared/domain/dnd5e/spellCast.js";
import { diceOf, grown } from "shared/domain/encounters/dnd5e/useAction/amounts.js";
import { resolveUse } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { deriveSpellCast } from "./spell-cast.js";
import { needsConcentration } from "./spell-converter.js";
import { effectOf, RULES_BY_SOURCE, spellCastOf } from "./spellRules.js";
import { spellRecords } from "../../../../tests/fixtures/bookSpells.js";
import { importedSpells, type SpellRecord } from "../../../../tests/fixtures/importedSpells.js";

// The written rules against the pinned 5etools records themselves, so a row that no longer matches its spell fails. It
// needs the importer's cache (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.

const spells = importedSpells();

describe.skipIf(spells.length === 0)("the rules of every imported spell", () => {
  const keyOf = (source: string, name: string) => `${name}|${source}`;
  const printed = new Map([...importedSpells({ legacy: true }), ...spells].map(spell => [keyOf(spell.source, spell.name), spell]));
  const wrong = (is: (spell: SpellRecord) => boolean) => spells.filter(is).map(({ source, name }) => keyOf(source, name));

  test("each row has its spell, and each correction still finds the steps it corrects", () => {
    expect(Object.entries(RULES_BY_SOURCE).flatMap(([source, rules]) => Object.entries(rules).flatMap(([name, { steps, ...rule }]) => {
      const spell = printed.get(keyOf(source, name));
      const found = spell && (!steps || spell.page === steps.page && isDeepStrictEqual(deriveSpellCast(spell, effectOf(rule) ?? null).steps, steps.from)
        && isDeepStrictEqual(spellCastOf(spell).steps, steps.to));
      return found ? [] : [keyOf(source, name)];
    }))).toEqual([]);
  });

  test("every imported spell has a valid cast", () => {
    expect([spells.length, spells.filter(({ source }) => source === "XPHB").length]).toEqual([649, 391]);
    expect(wrong(spell => !validateSpellCast(spellCastOf(spell)).ok)).toEqual([]);
  });

  // Message is heard and answered at once.
  test("a spell that lasts leaves an effect with something to say", () => {
    expect(wrong(spell => {
      const { effect } = spellCastOf(spell);
      const lasts = spell.duration.some(({ type }) => type !== "instant");
      return effect ? spell.source !== "XPHB" && ![effect, ...effect.variants?.map(({ rules }) => rules) ?? []].some(rules => rules.conditions?.length || rules.reminders?.length || rules.saves?.length || rules.changes?.length)
        : lasts;
    })).toEqual(["Message|XPHB"]);
  });

  // A variant keeps whatever it does not name, and most of them lie on somebody else.
  test("a part of a spell says itself what it defends against once the spell's own effect does", () => {
    expect(wrong(spell => {
      const { effect } = spellCastOf(spell);
      return !!effect?.changes && !!effect.variants?.some(({ rules }) => !rules.changes);
    })).toEqual([]);
  });

  test("a correction covers its spell, and none whose text prints another amount", () => {
    const celestial = printed.get("Conjure Celestial|XPHB")!;
    const heals = (spell: Record<string, unknown>) => spellCastOf(spell).steps.some(({ results }) => results.some(({ kind }) => kind === "heal"));
    expect(heals(celestial)).toBe(true);
    expect(heals({ ...celestial, entries: JSON.parse(JSON.stringify(celestial.entries).replaceAll("4d12", "5d12")) as unknown })).toBe(false);
  });

  test("Aid and its kind change the Hit Point maximum by rows, with no healing of their own", () => {
    const rows = (name: string, source = "XPHB", castLevel?: number) => {
      const preset = spellEffectPreset({ name, level: 2, concentration: false, cast: spellCastOf(printed.get(`${name}|${source}`)!) }, { castLevel })!;
      return [preset, ...preset.variants?.map(({ rules }) => rules) ?? []].flatMap(({ changes }) => changes?.filter(isHitPointChange) ?? []);
    };
    expect([2, 3, 9].map(slot => rows("Aid", "XPHB", slot))).toEqual([5, 10, 40].map(amount => [{ kind: "add", to: "hpMax", amount, current: true }]));
    expect(spellCastOf(printed.get("Aid|XPHB")!).steps.flatMap(({ results }) => results.map(({ kind }) => kind))).toEqual(["effect"]);
    expect(rows("Heroes' Feast")).toEqual([{ kind: "add", to: "hpMax", amount: { ask: "2d10" }, current: true }]);
  });

  // The caster picks which of the two rolls grows: the row takes the cold one.
  test("Hunger of Hadar grows in one of its two damage rolls", () => {
    const atFive = { level: 3, castLevel: 5, characterLevel: 9, modifier: 4 };
    const amounts = spellCastOf(printed.get("Hunger of Hadar|XPHB")!).steps.flatMap(({ results }) => results.flatMap(result =>
      result.kind === "damage" && result.amount.dice ? [[...result.damageTypes, grown(result.amount.dice, atFive), result.amount.dice.sides]] : []));
    expect(amounts).toEqual([["cold", 4, 6], ["acid", 2, 6]]);
  });

  // Read in the books and not in the rows, so a wrong correction fails here.
  test.each([
    ["Moonfire", "WoW", { slot: 2, step: 0, outcome: "resisted", total: 13 }, { dice: "3d8", damage: [6], effects: 0 }],
    ["Emberstorm", "WoW", { slot: 5, step: 0, outcome: "resisted", total: 30 }, { dice: "7d8", damage: [15], effects: 1 }],
    ["Eye Beam", "WoW", { slot: 3, step: 1, outcome: "landed", total: 14 }, { dice: "4d6", damage: [14], effects: 0 }],
    ["Negative Energy Flood", "AU", { slot: 6, step: 0, outcome: "landed", total: 47 }, { dice: "4d10+25", damage: [47], effects: 0 }],
    ["Frostbite", "XGE", { slot: 0, step: 0, outcome: "resisted", total: 9 }, { dice: "3d6", damage: [], effects: 0 }],
  ] as const)("%s of %s does what its book says", (name, source, { slot, step, outcome, total }, expected) => {
    const spell = printed.get(keyOf(source, name))!, cast = spellCastOf(spell), member = { instanceId: 1, templateId: 1 };
    const resolved = resolveUse(cast, { runId: "run", actor: { instanceId: 2, templateId: 2 }, source: { kind: "creatureAction", section: "", name, state: 0 }, payment: { kind: "none" },
      rows: [{ step, target: member, outcome }], totals: [{ step, result: 0, amount: total }], effect: { kind: "own", variant: null }, added: [] });
    const row = resolved.ok ? resolved.steps[0].rows[0] : undefined;
    const [first] = cast.steps[step].results;
    expect({ dice: first.kind === "damage" && diceOf(first.amount, { level: spell.level, castLevel: slot, characterLevel: 11, modifier: 4 }).text,
      damage: row?.damage.map(({ amount }) => amount), effects: row?.effects.length }).toEqual(expected);
  });

  test("the 2014 Hex deals its damage, asks for an ability and lasts longer from a higher slot", () => {
    const spell = printed.get("Hex|PHB")!;
    const preset = (castLevel: number) => spellEffectPreset({ name: "Hex", level: 1, concentration: true, cast: spellCastOf(spell) }, { castLevel })!;
    expect([1, 2, 3, 4, 5, 9].map(castLevel => preset(castLevel).duration)).toEqual([60, 60, 480, 480, 1440, 1440].map(count => expect.objectContaining({ kind: "minutes", count }) as unknown));
    const damage = [{ kind: "add", to: "damage", amount: { count: 1, sides: 6 }, type: "necrotic", of: "caster" }];
    expect(preset(1)).toMatchObject({ concentration: true, changes: damage });
    expect(preset(1).variants).toHaveLength(6);
    expect(preset(1).variants!.every(({ rules }) => isDeepStrictEqual(rules.changes, damage))).toBe(true);
  });

  test("two books can have a spell of the same name", () => {
    const targets = (source: string) => spellCastOf(printed.get(`Mass Polymorph|${source}`)!).steps[0].targets;
    expect([targets("XGE"), targets("WoW")]).toEqual([
      { who: "creatures", count: { base: 10 } },
      { who: "creatures", count: null, creatureTypes: ["beast", "giant", "humanoid", "monstrosity"] },
    ]);
  });

  test("the stand-ins of other tests need concentration and leave an effect where the book's spells do", () => {
    const facts = (spell: Record<string, unknown>) => ({ name: spell.name, concentration: needsConcentration(spell), effect: spellCastOf(spell).effect });
    expect(spellRecords.map(facts)).toEqual(spellRecords.map(({ name }) => facts(printed.get(`${name}|XPHB`)!)));
  });
});
