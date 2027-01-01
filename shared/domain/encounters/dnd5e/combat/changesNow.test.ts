import { expect, test } from "vitest";
import { attackNumber, damageNumbers } from "shared/domain/dnd5e/hitNumbers.js";
import type { HitChange } from "shared/domain/dnd5e/statChange.js";
import { state } from "../testSupport.js";
import { changeEffects } from "./applications.js";
import { boardHits, changesNow } from "./changesNow.js";
import { creatureQuestion, printedKinds } from "./creatureHits.js";
import { normalizeEffects } from "./legacyConditions.js";
import { normalizeRoster } from "./roster.js";

const die = (count: number, sides: number) => ({ count, sides });
const row = (to: HitChange["to"], amount: HitChange["amount"], more: Partial<HitChange> = {}): HitChange => ({ kind: "add", to, amount, ...more });
const start = normalizeRoster(state(4));
type Effects = ReturnType<typeof normalizeEffects>;
const give = (effects: Effects, source: number, name: string, target: number, ...changes: HitChange[]) =>
  changeEffects(effects, start, { type: "apply", source, preset: { name, changes }, targets: [{ instanceId: target }] })!;
const none = normalizeEffects(start);
const ogre = { abilityScores: { str: 19, dex: 8, con: 16, int: 5, wis: 7, cha: 7 } };
const ask = (effects: Effects, id: number, text = "Melee Attack Roll: +6", nameOf = (on: number): string | undefined => `Member ${on}`) =>
  creatureQuestion(ogre, boardHits(changesNow(effects, id, { nameOf })), printedKinds(text));

test("two effects on one creature both count with its attacks, and the same one twice once", () => {
  const effects = give(give(give(none, 0, "Bless", 1, row("attack", die(1, 4))), 2, "Bane", 1, row("attack", die(-1, 4))), 3, "Bless", 1, row("attack", die(1, 4)));
  const card = attackNumber(6, ask(effects, 1));
  expect([card.total, card.dice]).toEqual([6, [die(1, 4), die(-1, 4)]]);
  expect(attackNumber(6, ask(effects, 2)).dice).toEqual([]);
});

test("what an effect gives its caster counts for the caster alone, and only against whoever has it", () => {
  const effects = give(none, 0, "Hex", 1, row("damage", die(1, 6), { type: "necrotic", of: "caster" }));
  const deals = [{ dice: [], flat: 0, type: "fire" }];
  expect(damageNumbers(deals, ask(effects, 1))).toMatchObject({ counts: [], calls: [] });
  expect(damageNumbers(deals, ask(effects, 0)).calls).toMatchObject([{ source: "Hex", type: "necrotic", when: "against Member 1" }]);
  expect(damageNumbers(deals, { ...ask(effects, 0), target: 1 }).counts).toMatchObject([{ source: "Hex", amount: die(1, 6), type: "necrotic" }]);
  expect(damageNumbers(deals, { ...ask(effects, 0), target: 2 })).toMatchObject({ counts: [], calls: [] });
  // A reader who may not know of that creature hears nothing of it.
  expect(changesNow(effects, 0, { nameOf: () => undefined })).toEqual([]);
});

test.each([
  ["Melee Weapon Attack: +6 to hit", ["meleeWeapon", "unarmed"]],
  ["Ranged Spell Attack: +6 to hit", ["rangedSpell"]],
  ["Melee Attack Roll: +6, reach 5 ft.", ["meleeWeapon", "unarmed", "meleeSpell"]],
  ["Melee or Ranged Weapon Attack: +6 to hit", ["meleeWeapon", "unarmed", "rangedWeapon"]],
])("what a creature attacks with is read from %s", (text, kinds) => expect(printedKinds(text)).toEqual(kinds));

test("a movement limit needs its own active condition on that recipient", () => {
  const pattern = changeEffects(none, start, {
    type: "apply", source: 0, preset: { name: "Pattern", conditions: [{ name: "charmed" }],
      changes: [{ kind: "atMost", to: "speed", amount: 0, while: "charmed" }] },
    targets: [{ instanceId: 1, overrides: { suppress: ["charmed"] } }, { instanceId: 2 }],
  })!;
  const both = changeEffects(pattern, start, {
    type: "apply", source: 3, preset: { name: "Another charm", conditions: [{ name: "charmed" }] }, targets: [{ instanceId: 1 }],
  })!;
  expect(changesNow(both, 1)).toEqual([]);
  expect(changesNow(both, 2)).toMatchObject([{ source: "Pattern", rows: [{ kind: "atMost", amount: 0 }] }]);
});
