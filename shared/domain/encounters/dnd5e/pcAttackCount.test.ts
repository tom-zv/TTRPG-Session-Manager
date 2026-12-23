import { describe, expect, test } from "vitest";
import type { PcAttack, PcAttackId, PcBuild, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import { validatePcBuildSave } from "./pcSheetValidation.js";

const entity: DnD5eEntityDetails = {
  templateId: 1, name: "Vesna", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 16, dex: 10, con: 10, int: 10, wis: 10, cha: 16 }, source: "homebrew", imported: false, locallyEdited: false,
};
const feature = (name: string, mark: string | undefined, classId?: string, level?: number): PcFeature => ({
  id: name as PcFeature["id"], name, category: "class", choices: [], paragraphs: [], level, classId: classId as PcFeature["classId"],
  source: { name, ...(mark ? { applied: [mark] } : {}) },
});
const attack = (id: string, change: Partial<PcAttack> = {}): PcAttack =>
  ({ id: id as PcAttackId, name: id, timing: "action", roll: { kind: "attack", ability: "str", proficient: true }, damage: [], ...change });
const build = (levels: Record<string, number>, features: PcFeature[], change: Partial<PcBuild> = {}): PcBuild => ({
  ...initialPcBuild(entity), features, ...change,
  classes: Object.entries(levels).map(([id, level]) => ({ id: id as PcBuild["classes"][number]["id"], origin: { name: id, choices: [] }, level, hitDie: 8 })),
});
const read = (held: PcBuild, items: PcInventoryRow[] = []) => {
  const { attacksPerAction, pactWeapon } = calculatePcSheet(entity, held, initialPcPlayState(), items);
  return [attacksPerAction, pactWeapon?.attacks, pactWeapon?.attackId];
};

const FIVE = "effect.attacks=1,1,1,1,2";
const extra = (classId?: string) => feature(`Extra Attack ${classId}`, FIVE, classId, 5);
const thirsting = feature("Thirsting Blade", "effect.pactAttacks=2", "warlock");
const devouring = feature("Devouring Blade", "effect.pactAttacks=3", "warlock");

describe("attacks per Attack action", () => {
  test("the highest class table counts at that class's own level, and tables never add up", () => {
    const three = feature("Two Extra Attacks", "effect.attacks=1,1,1,1,1,1,1,1,1,1,3", "fighter", 11);
    expect(read(build({ fighter: 5, paladin: 5 }, [extra("fighter"), extra("paladin")]))).toEqual([2, undefined, undefined]);
    expect(read(build({ fighter: 11, barbarian: 5 }, [extra("fighter"), three, extra("barbarian")]))[0]).toBe(3);
    expect(read(build({ fighter: 4, rogue: 16 }, [extra("fighter")]))[0]).toBe(1);
    expect(read(build({ fighter: 20 }, [extra("fighter")]))[0]).toBe(2);
  });

  test("a feature without its class, a typed one and a malformed mark count for nothing", () => {
    const wrong = ["effect.attacks=", "effect.attacks=2,,2", "effect.attacks=0", "effect.attacks=11", "effect.attacks=2.5", `effect.attacks=${Array(21).fill(2).join()}`, "effect.pactAttacks=2,3", "effect.pactAttacks=x"];
    expect(read(build({ fighter: 9 }, [extra(), feature("Extra Attack", undefined, "fighter"), ...wrong.map(mark => feature(mark, mark, "fighter"))]))).toEqual([1, undefined, undefined]);
  });
});

describe("the pact weapon", () => {
  const held = (features: PcFeature[], pactWeaponId: string | undefined, attacks: PcAttack[] = [attack("sword"), attack("item:row")]) =>
    build({ paladin: 5, warlock: 12 }, [extra("paladin"), ...features], { attacks, ...(pactWeaponId ? { pactWeaponId: pactWeaponId as PcAttackId } : {}) });
  const row = (equipped?: true): PcInventoryRow => ({ rowId: "row", name: "Longsword", quantity: 1, equipped });

  test("has its invocation's number or the class's, whichever is higher", () => {
    expect(read(held([thirsting], "sword"))).toEqual([2, 2, "sword"]);
    expect(read(held([thirsting, devouring], "sword"))).toEqual([2, 3, "sword"]);
    const fighter = feature("Three Extra Attacks", "effect.attacks=4", "paladin");
    expect(read(held([fighter, devouring], "sword"))).toEqual([4, 4, "sword"]);
    expect(read(held([], "sword"))).toEqual([2, undefined, undefined]);
  });

  test("is named only while its attack can be made with the item in hand", () => {
    expect([read(held([thirsting], "item:row"), [row(true)])[2], read(held([thirsting], "item:row"), [row()])[2], read(held([thirsting], "item:row"))[2]]).toEqual(["item:row", undefined, undefined]);
    expect(read(held([thirsting], "gone"))).toEqual([2, 2, undefined]);
    for (const change of [{ timing: "bonus action" }, { roll: { kind: "save", ability: "str" } }, { roll: { kind: "spell", sourceId: "s", spellId: "eb", roll: "attack" } }] as Partial<PcAttack>[]) {
      expect(read(held([thirsting], "sword", [attack("sword", change)]))[2]).toBeUndefined();
    }
  });

  test("is saved as one bounded ID, also one that names no attack now", () => {
    const save = (pactWeaponId?: unknown) => validatePcBuildSave({ expectedRevision: 0, build: { ...build({ warlock: 5 }, []), ...(pactWeaponId === undefined ? {} : { pactWeaponId }) } }).ok;
    expect([save(), save("item:row"), save("gone")]).toEqual([true, true, true]);
    for (const wrong of [null, 3, "", "x".repeat(500), ["sword"]]) expect(save(wrong)).toBe(false);
  });
});
