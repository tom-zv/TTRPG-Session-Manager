import { describe, expect, test } from "vitest";
import type { PcAttack, PcBuild, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { ItemEffect } from "shared/domain/dnd5e/item.js";
import { weaponBonus, type HitChange } from "shared/domain/dnd5e/statChange.js";
import { pcChangeMark } from "./pcVitals.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import type { DnD5eEntityDetails } from "./entity.js";

// Why an attack of the sheet has its numbers. The numbers themselves are in the tests of the weapon rules and the items.

const entity: DnD5eEntityDetails = {
  templateId: 1, name: "Ren", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 16, dex: 14, con: 10, int: 10, wis: 10, cha: 14 }, source: "homebrew", imported: false, locallyEdited: false,
};
let ids = 0;
const gear = (name: string, effects: ItemEffect[] = [], category: "melee weapon" | "ranged weapon" | "wondrous item" = "melee weapon"): PcInventoryRow => ({
  rowId: name, name, quantity: 1, equipped: true, itemId: ++ids,
  rules: { category, effects, ...(category !== "wondrous item" && { weapon: { name, damage: { dice: "1d8", type: "slashing" }, weaponCategory: "martial" } }) },
});
const holds = (...applied: string[]): PcFeature[] => applied.map(mark => ({
  id: mark as PcFeature["id"], name: "held", category: "class", choices: [], paragraphs: [], source: { name: "A gift", applied: [mark] },
}));
const calculate = (items: PcInventoryRow[], build: Partial<PcBuild> = {}) => calculatePcSheet(entity, { ...initialPcBuild(entity), ...build }, initialPcPlayState(), items);
const damage = (amount: HitChange["amount"], more: Partial<HitChange> = {}): HitChange => ({ kind: "add", to: "damage", amount, ...more });
const mine = { only: { with: ["this" as const] } };

const sword = gear("+1 Longsword", weaponBonus(1)), dagger = gear("Dagger");

describe("the card of an attack", () => {
  test("a +1 sword names itself on its own attack and nowhere else", () => {
    const [first, second] = calculate([sword, dagger]).suggestedAttacks;
    expect(first).toMatchObject({ rollValue: 6, attackCard: { counts: [{ source: "+1 Longsword", amount: 1 }] }, damageCard: { counts: [{ source: "+1 Longsword", amount: 1 }] } });
    expect(second.rollValue).toBe(5);
    expect(second).not.toHaveProperty("attackCard");
  });

  test("a style and Aura of Hate are named, each where it counts", () => {
    const items = [{ ...sword, equipped: false }, gear("Longbow", [], "ranged weapon")];
    const [bow] = calculate(items, { features: holds("effect.weapon=archery", "effect.weapon=auraOfHate") }).suggestedAttacks;
    expect(bow).toMatchObject({ rollValue: 2 + 2 + 2, attackCard: { counts: [{ source: "Archery", amount: 2 }] } });
    expect(bow).not.toHaveProperty("damageCard");
    expect(calculate([dagger], { features: holds("effect.weapon=auraOfHate", "effect.weapon=dueling") }).suggestedAttacks[0].damageCard?.counts)
      .toMatchObject([{ source: "Dueling", amount: 2 }, { source: "Aura of Hate", amount: 2 }]);
  });

  test("an older copy holds its bonus inside, and the card says that it counts once", () => {
    const stored = calculate([sword]).suggestedAttacks[0].stored;
    const older: PcAttack = { ...stored, roll: { kind: "attack", ability: "str", proficient: true, adjustment: 1 } };
    delete older.followsItem;
    const [read] = calculate([sword], { attacks: [older] }).attacks;
    expect(read).toMatchObject({ rollValue: 6, attackCard: { counts: [], lost: [{ source: "+1 Longsword", why: "the typed number stands for it" }] } });
    // The same for a bonus that is worked out, and not for a die, which no copy ever held.
    const hate = { attacks: [{ ...older, damage: [{ type: "slashing", dice: { count: 1, sides: 8 }, flat: 6 }] }], features: holds("effect.weapon=auraOfHate") };
    expect(calculate([sword], hate).attacks[0].damageValues).toMatchObject([{ expression: "1d8+6" }]);
    const blazing = { ...sword, rules: { ...sword.rules, effects: [...sword.rules!.effects!, { kind: "add" as const, to: "damage" as const, amount: { count: 2, sides: 6 }, type: "fire", only: { with: ["this" as const] } }] } };
    expect(calculate([blazing], hate).attacks[0].damageValues).toMatchObject([{ expression: "1d8+6" }, { expression: "2d6", type: "fire" }]);
    // What no copy ever held still counts on it, until a total is typed.
    const everywhere = { attacks: [older], features: holds(pcChangeMark({ kind: "add", to: "attack", amount: 2 })) };
    expect(calculate([sword], everywhere).attacks[0].rollValue).toBe(8);
    expect(calculate([sword], { ...everywhere, attacks: [{ ...older, roll: { kind: "attack", ability: "str", proficient: true, override: 9 } }] }).attacks[0].rollValue).toBe(9);
  });

  test("extra dice join the weapon's own damage or stand as a part of their own, and a condition stays a line", () => {
    const blade = gear("Blade", [damage({ count: 1, sides: 6 }, mine), damage({ count: 1, sides: 4 }, { ...mine, type: "fire" }), damage({ count: 2, sides: 6 }, { ...mine, type: "fire", when: "while ablaze" })]);
    const [attack] = calculate([blade]).suggestedAttacks;
    expect(attack.damageValues).toMatchObject([{ expression: "1d8+1d6+3", type: "slashing" }, { expression: "1d4", type: "fire" }]);
    expect(attack.damageCard?.calls).toMatchObject([{ source: "Blade", amount: { count: 2, sides: 6 }, type: "fire", when: "while ablaze" }]);
  });

  test("damage in words keeps its words and says that nothing is added", () => {
    const { stored } = calculate([sword]).suggestedAttacks[0];
    const [read] = calculate([sword], { attacks: [{ ...stored, damage: [{ type: "slashing", expression: "as the table says" }] }] }).attacks;
    expect(read.damageValues[0].expression).toBe("as the table says");
    expect(read.damageCard).toMatchObject({ counts: [], lost: [{ source: "+1 Longsword" }] });
  });

  test("an item that helps every weapon attack reaches the ones typed by hand as a line, and never a spell that only saves", () => {
    const bracers = gear("Bracers", [damage(2, { only: { with: ["rangedWeapon"] } })], "wondrous item");
    const typed: PcAttack = { id: "own" as PcAttack["id"], name: "Old bow", timing: "action", roll: { kind: "attack", ability: "dex", proficient: true }, damage: [{ type: "piercing", dice: { count: 1, sides: 8 }, ability: "dex" }] };
    const [bow] = calculate([bracers], { attacks: [typed] }).attacks;
    expect(bow.damageValues[0].expression).toBe("1d8+2");
    expect(bow.damageCard?.calls).toMatchObject([{ source: "Bracers", amount: 2, when: "with a ranged weapon" }]);
  });
});
