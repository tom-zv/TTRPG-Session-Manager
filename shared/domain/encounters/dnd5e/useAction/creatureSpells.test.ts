import { expect, test } from "vitest";
import type { Spell } from "../../../dnd5e/spell.js";
import type { SpellCast } from "../../../dnd5e/spellCast.js";
import type { EntitySpellcasting } from "../entity.js";
import { spendLabel } from "../combat/turnSpends.js";
import { activeUse, bindCreatureUse } from "./bind.js";
import { listedSpells, paymentsFor, sourceNames, ungivenIssue } from "./creatureSpells.js";
import type { UseIntent } from "./types.js";

const one = { who: "creatures", count: { base: 1 } } as const;
const bolt: SpellCast = { steps: [{ targets: one, test: { kind: "attack", reach: "ranged" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 1, sides: 10 } } }] }] };
const blast: SpellCast = { steps: [{ targets: one, test: { kind: "save", ability: "dex" }, results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 8, sides: 6, perLevel: 1 } } }] }] };
const heal: SpellCast = { steps: [{ targets: one, test: null, results: [{ on: "always", kind: "heal", amount: { dice: { base: 2, sides: 8 }, modifier: true } }] }] };
const spell = (level: number, cast: SpellCast, rest: Partial<Spell> = {}) => ({ id: 9, revision: 2, name: "Spell", source: "TEST", school: "evocation", level, concentration: false, castingTime: "1 action", cast, ...rest }) as Spell;

const block = (rest: Partial<EntitySpellcasting>): EntitySpellcasting => ({ name: "Spellcasting", ability: "int", saveDc: 14, spellAttackBonus: 6, descriptions: [], ...rest });
const creature = (...spellcasting: EntitySpellcasting[]) => ({ name: "Mage", role: "creature", actions: [], abilityScores: { str: 8, dex: 14, con: 10, int: 18, wis: 12, cha: 10 }, spellcasting }) as unknown as Parameters<typeof bindCreatureUse>[0];
const entry = { name: "Spell", spellId: 9 };
/** The only spell of the creature, paid in the way named. */
function cast(mage: ReturnType<typeof creature>, read: Spell, label?: string, rest: Partial<UseIntent> = {}) {
  const [row] = listedSpells(mage), names = sourceNames(row);
  const options = paymentsFor(mage, names, read), paid = label === undefined ? options[0] : options.find(option => option.label === label)!;
  const actor = { instanceId: 1, templateId: 7 };
  const bound = bindCreatureUse(mage, { runId: "", actor, source: { kind: "creatureSpell", ...names, castLevel: paid.castLevel, spell: { id: read.id, revision: read.revision } },
    payment: { kind: "cast", casting: paid.casting }, rows: [], totals: [], effect: null, added: [], ...rest }, { spell: read });
  if (!bound.ok) throw new Error(bound.message);
  return { options, use: bound.use };
}

test("a slot of the spell's level or higher pays, casts at its level and is counted for its block", () => {
  const mage = creature(block({ levels: [{ level: 4, slots: 1, spells: [] }, { level: 3, slots: 2, spells: [entry] }, { level: 1, slots: 4, spells: [] }] }));
  const { options, use } = cast(mage, spell(3, blast), "Level 4 slot");
  expect(options.map(({ label }) => label)).toEqual(["Level 3 slot", "Level 4 slot"]);
  expect(use).toMatchObject({ level: 3, castLevel: 4, dc: 14, attack: 6, modifier: 4, spends: "action", command: null, counter: { capacity: 1 } });
  expect(use.rules.steps[0].results[0]).toMatchObject({ amount: { dice: { base: 8, perLevel: 1 } } });
  expect(spendLabel(use.counter!.kind)).toBe("Spellcasting · Level 4 slot");
  expect(use.asks).toBeUndefined();
  // Marked before, it takes neither the slot nor the action.
  const { payment } = { payment: { kind: "cast", casting: options[0].casting, marked: true } as const };
  const again = cast(mage, spell(3, blast), undefined, { payment }).use;
  expect([again.counter, again.spends]).toEqual([undefined, null]);
});

test("uses per day are counted together, and with each for every spell by itself", () => {
  const counterOf = (each: boolean) => {
    const mage = creature(block({ frequencyGroups: [{ frequency: "daily", count: 2, ...(each && { each }), spells: [entry, { name: "Fly" }] }] }));
    return listedSpells(mage).map(row => paymentsFor(mage, sourceNames(row), undefined)[0].counter);
  };
  const [shared, same] = counterOf(false), [own, other] = counterOf(true);
  expect(shared).toEqual(same);
  expect(shared).toMatchObject({ capacity: 2 });
  expect(own!.kind).not.toBe(other!.kind);
  expect(spendLabel(other!.kind)).toBe("Spellcasting · 2/day each · Fly");
});

test("a second block of the same name counts by its place", () => {
  const twin = block({ levels: [{ level: 1, slots: 1, spells: [entry] }] }), mage = creature(twin, twin, block({ ...twin, name: "Spellcasting (2)" }));
  const rows = listedSpells(mage);
  expect(rows.map(row => spendLabel(paymentsFor(mage, sourceNames(row), undefined)[0].counter!.kind)))
    .toEqual(["Spellcasting · Level 1 slot", "Spellcasting (2) · Level 1 slot", "Spellcasting (2) (2) · Level 1 slot"]);
});

test("each legendary spell comes back by itself, and a shared list together", () => {
  const kinds = (each?: true) => {
    const mage = creature(block({ frequencyGroups: [{ frequency: "legendary", count: 1, ...(each && { each }), spells: [entry, { name: "Fly" }] }] }));
    return new Set(listedSpells(mage).map(row => paymentsFor(mage, sourceNames(row), undefined)[0].counter!.kind));
  };
  expect([kinds(true).size, kinds().size]).toEqual([2, 1]);
});

test("no slots left is an empty pool beside the higher ones, and no number is at will", () => {
  const labels = (slots?: number) => cast(creature(block({ levels: [{ level: 1, ...(slots !== undefined && { slots }), spells: [entry] }, { level: 2, slots: 3, spells: [] }] })), spell(1, blast))
    .options.map(({ label, counter }) => [label, counter?.capacity]);
  expect(labels(0)).toEqual([["Level 1 slot", 0], ["Level 2 slot", 3]]);
  expect(labels()).toEqual([["At will", undefined], ["Level 2 slot", 3]]);
});

test.each([
  ["will", undefined, "At will", undefined], ["constant", undefined, "Constant", undefined], ["ritual", undefined, "Ritual", undefined], ["charges", 3, "3 charges", undefined],
  ["restLong", 1, "1/long rest", 1], ["recharge", 5, "Recharge 5–6", 1], ["legendary", 1, "Legendary action", 1],
] as const)("%s costs what the list says", (frequency, count, label, capacity) => {
  const { options: [option] } = cast(creature(block({ frequencyGroups: [{ frequency, ...(count && { count }), spells: [entry] }] })), spell(3, blast));
  expect([option.label, option.counter?.capacity, option.castLevel]).toEqual([label, capacity, 3]);
});

test.each([["level 5 version", 5], ["as a 5th-level spell", 5], ["at 6th level", 6], ["level 2 version", 3], ["self only", 3], [undefined, 3]])("the note %s casts at level %i", (note, level) => {
  const { use } = cast(creature(block({ frequencyGroups: [{ frequency: "daily", count: 1, spells: [{ ...entry, ...(note && { note }) }] }] })), spell(3, blast));
  expect([use.castLevel, use.remark]).toEqual([level, note]);
});

test("a number that the block leaves out is asked for, only where the spell rests on it, and the block's own is never overruled", () => {
  const bare = creature(block({ ability: undefined, saveDc: undefined, spellAttackBonus: undefined, frequencyGroups: [{ frequency: "will", spells: [entry] }] }));
  const asked = (read: Spell, given?: UseIntent["given"], mage = bare) => {
    const { use } = cast(mage, read, undefined, given && { given });
    return { asks: use.asks?.map(({ key }) => key), issue: ungivenIssue(use, { given }), use };
  };
  expect(asked(spell(3, blast))).toMatchObject({ asks: ["dc"], issue: "Enter the save DC. The stat block has none." });
  expect(asked(spell(3, blast), { dc: 15 })).toMatchObject({ issue: undefined, use: { dc: 15 } });
  expect(asked(spell(3, bolt))).toMatchObject({ asks: ["attack"], issue: undefined });
  expect(asked(spell(3, heal))).toMatchObject({ asks: ["modifier"], issue: "Enter the spellcasting modifier. The stat block has none." });
  expect(asked(spell(3, { steps: [] }))).toMatchObject({ asks: undefined, issue: undefined });
  const full = creature(block({ frequencyGroups: [{ frequency: "will", spells: [entry] }] }));
  expect(asked(spell(3, blast), { dc: 30 }, full).use.dc).toBe(14);
});

test("a block that names another one for its spellcasting ability has that one's numbers", () => {
  const of = (text: string) => cast(creature(block({ name: "Protective Magic (3/Day)", ability: undefined, saveDc: undefined, spellAttackBonus: undefined, descriptions: [text],
    frequencyGroups: [{ frequency: "daily", count: 3, spells: [entry] }] }), block({ name: "Spellcasting (Elf Form Only)" })), spell(3, blast)).use;
  expect(of("The mage casts it, using the same spellcasting ability as Spellcasting.")).toMatchObject({ dc: 14, attack: 6, modifier: 4 });
  expect(of("The mage casts it.").asks).toEqual([{ key: "dc", required: true }]);
});

test("a name with brackets is borrowed from by the whole of it, and a shorter one only if it fits a single block", () => {
  const dcOf = (named: string, ...others: string[]) => cast(creature(block({ name: "Gift", ability: undefined, saveDc: undefined, spellAttackBonus: undefined,
    descriptions: [`It uses the same spellcasting ability as ${named}.`], frequencyGroups: [{ frequency: "will", spells: [entry] }] }),
    ...others.map((name, at) => block({ name, saveDc: 11 + at }))), spell(3, blast)).use.dc;
  expect(dcOf("Spellcasting (B)", "Spellcasting (A)", "Spellcasting (B)")).toBe(12);
  expect(dcOf("Spellcasting", "Spellcasting (A)", "Spellcasting")).toBe(12);
  expect(dcOf("Spellcasting", "Spellcasting (A)", "Spellcasting (B)")).toBeUndefined();
});

test("a cantrip grows with the caster level of the note or the block's text, and it is asked for otherwise", () => {
  const cantrip = spell(0, { steps: [{ ...bolt.steps[0], results: [{ on: "landed", kind: "damage", damageTypes: ["fire"], amount: { dice: { base: 1, sides: 10, perLevel: 1 } } }] }] });
  const of = (rest: Partial<EntitySpellcasting>, note?: string) => cast(creature(block({ ...rest, frequencyGroups: [{ frequency: "will", spells: [{ ...entry, ...(note && { note }) }] }] })), cantrip).use;
  expect(of({}, "level 11 version")).toMatchObject({ characterLevel: 11, castLevel: 0 });
  expect(of({ descriptions: ["The mage is a 9th-level spellcaster."] })).toMatchObject({ characterLevel: 9 });
  expect(of({}).asks).toEqual([{ key: "casterLevel", required: true }]);
});

test("a block among the actions takes one, elsewhere the spell takes its own time", () => {
  const quick = spell(3, blast, { castingTime: "1 bonus action" });
  const spends = (displayAs?: EntitySpellcasting["displayAs"]) => cast(creature(block({ ...(displayAs && { displayAs }), frequencyGroups: [{ frequency: "will", spells: [entry] }] })), quick).use.spends;
  expect([spends(), spends("trait"), spends("action"), spends("reaction")]).toEqual(["bonus", "bonus", "action", "reaction"]);
});

test("a spell without a link is its name and its price, and one that is gone, changed or doubled is refused", () => {
  const list = (...spells: { name: string; spellId?: number }[]) => creature(block({ frequencyGroups: [{ frequency: "daily", count: 1, spells }] }));
  const bind = (mage: ReturnType<typeof creature>, spell: { id: number; revision: number } | null, read: Spell | null, castLevel = 0) => bindCreatureUse(mage, { runId: "", actor: { instanceId: 1, templateId: 7 },
    source: { kind: "creatureSpell", block: "Spellcasting", list: "daily:1", name: "Spell", castLevel, spell }, payment: { kind: "cast", casting: paymentsFor(list(entry), { block: "Spellcasting", list: "daily:1", name: "Spell" }, null)[0].casting },
    rows: [], totals: [], effect: null, added: [] }, { spell: read });
  expect(bind(list({ name: "Spell" }), null, null)).toMatchObject({ ok: true, use: { name: "Spell", rules: { steps: [] }, counter: { capacity: 1 } } });
  expect(bind(list({ name: "Other" }), null, null)).toMatchObject({ ok: false });
  expect(bind(list(entry, entry), null, null)).toMatchObject({ ok: false });
  expect(bind(list(entry), null, null)).toMatchObject({ ok: false });
  expect(bind(list({ name: "Spell" }), { id: 9, revision: 2 }, spell(3, blast), 3)).toMatchObject({ ok: false });
  expect(bind(list(entry), { id: 9, revision: 2 }, spell(3, blast), 3)).toMatchObject({ ok: true });
  expect(bind(list(entry), { id: 9, revision: 2 }, spell(3, blast), 5)).toMatchObject({ ok: false, message: "This casts at level 3 now. It was filled in for level 5." });
  expect(bind(list(entry), { id: 9, revision: 1 }, spell(3, blast))).toMatchObject({ ok: false, message: "This spell changed in the Compendium. Open it again." });
});

test("what an effect keeps for its later steps says nothing of the stat block's own words", () => {
  const lasting = spell(3, { steps: [{ targets: one, test: null, results: [{ on: "always", kind: "effect" }] }, { ...blast.steps[0], when: ["enters"] }], effect: { duration: { kind: "manual" } } });
  const { use } = cast(creature(block({ frequencyGroups: [{ frequency: "daily", count: 1, spells: [{ ...entry, note: "level 5 version" }] }] })), lasting);
  const active = activeUse(use);
  expect(active).toMatchObject({ castLevel: 5, dc: 14, modifier: 4 });
  expect(JSON.stringify(active)).not.toMatch(/version|day/);
});
