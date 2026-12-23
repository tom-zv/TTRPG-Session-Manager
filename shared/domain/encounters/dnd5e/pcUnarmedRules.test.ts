import { describe, expect, test } from "vitest";
import type { PcAbility, PcAttackId, PcBuild, PcClassId, PcFeature, PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";

const row = (name: string, rules: PcInventoryRow["rules"]): PcInventoryRow => ({ rowId: name, name, quantity: 1, equipped: true, rules });
const dagger = row("Dagger", { category: "melee weapon", weapon: { damage: { dice: "1d4", type: "piercing" }, weaponCategory: "simple", properties: ["Finesse", "Light", "Thrown"] } });
const spear = row("Spear", { category: "melee weapon", weapon: { damage: { dice: "1d6", type: "piercing", versatileDice: "1d8" }, weaponCategory: "simple", properties: ["Thrown", "Versatile"] } });
const longsword = row("Longsword", { category: "melee weapon", weapon: { damage: { dice: "1d8", type: "slashing" }, weaponCategory: "martial", properties: ["Versatile"] } });
const shield = row("Shield", { category: "shield", effects: [{ kind: "armorClass", mode: "bonus", value: 2 }] });
const leather = row("Leather", { category: "light armor", effects: [{ kind: "armorClass", mode: "base", value: 11 }] });

const CLASS = "class" as PcClassId;
/** A feature with these marks, given by a class of the build where `classId` is set. */
const holds = (marks: string, classId?: PcClassId): PcFeature => ({
  id: marks as PcFeature["id"], name: "Secret", category: "class", choices: [], paragraphs: [], ...(classId ? { classId } : {}),
  source: { name: "Secret", applied: marks.split(" ").map(mark => `effect.${mark}`) },
});
const MONK_2024 = "weapon=monk2024 unarmed=monk2024", MONK_2014 = "weapon=monk2014 unarmed=monk2014";

interface Setting { rows?: PcInventoryRow[]; level?: number; change?: Partial<PcBuild> }
function sheet(scores: Partial<Record<PcAbility, number>>, features: PcFeature[], { rows = [], level = 1, change }: Setting = {}) {
  const entity: DnD5eEntityDetails = {
    templateId: 1, name: "Bryn", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
    abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10, ...scores }, source: "homebrew", imported: false, locallyEdited: false,
  };
  const build: PcBuild = { ...initialPcBuild(entity), classes: [{ id: CLASS, origin: { name: "Class" }, level, hitDie: 8 }], features, ...change };
  return calculatePcSheet(entity, build, initialPcPlayState(), rows);
}
const line = ({ name, rollValue, damageValues: [{ expression, type }], notes }: ReturnType<typeof sheet>["attacks"][number]) =>
  `${name} ${Number(rollValue) < 0 ? "" : "+"}${rollValue} ${expression} ${type}${notes ? `; ${notes}` : ""}`;
const lines = (...args: Parameters<typeof sheet>) => sheet(...args).attacks.map(line);

describe("natural attacks", () => {
  const scores = { str: 16, dex: 18, con: 14 };
  test.each([
    ["talons4", "Talons +5 1d4+3 slashing"], ["talons6", "Talons +5 1d6+3 slashing"],
    ["claws4", "Claws +5 1d4+3 slashing"], ["claws6", "Claws +5 1d6+3 slashing"],
    ["hooves4", "Hooves +5 1d4+3 bludgeoning"], ["hooves6", "Hooves +5 1d6+3 bludgeoning"],
    ["ram4", "Ram +5 1d4+3 bludgeoning"], ["ram6", "Ram +5 1d6+3 bludgeoning"],
    ["horns6", "Horns +5 1d6+3 piercing"], ["horns6Bludgeoning", "Horns +5 1d6+3 bludgeoning"],
    ["bite4", "Bite +5 1d4+3 piercing"], ["bite6", "Bite +5 1d6+3 piercing"], ["bite6Slashing", "Bite +5 1d6+3 slashing"],
    ["constrict6", "Constrict +5 1d6+3 bludgeoning"],
    ["grapplingAppendage6", "Grappling Appendage +5 1d6+3 bludgeoning; Can try to grapple as a bonus action after a hit"],
    // RHW: Constitution for the damage alone. VRGR: for both.
    ["vampiricBiteDamage", "Vampiric Bite +5 1d4+2 piercing"], ["vampiricBite", "Vampiric Bite +4 1d4+2 piercing"],
    ["psychicKnives", "Psychic Knives +6 1d8+4 psychic; Needs empty hands"],
  ])("%s", (rule, expected) => {
    expect(lines(scores, [holds(`unarmed=${rule}`)])).toEqual([expected]);
  });

  // GGR p20: DC 8 + Constitution + proficiency; 2d10, 3d10 from 11 and 4d10 from 17. The question opens at 5.
  test.each([[5, 13, "2d10"], [10, 14, "2d10"], [11, 14, "3d10"], [16, 15, "3d10"], [17, 16, "4d10"]])("Acid Spit at level %i has save DC %i and deals %s", (level, dc, dice) => {
    const [spit] = sheet(scores, [holds("unarmed=acidSpit")], { level }).attacks;
    expect([spit.name, spit.rollValue, spit.damageValues.map(({ expression, type }) => `${expression} ${type}`)]).toEqual(["Acid Spit", dc, [`${dice} acid`]]);
  });

  test("a Naga has two lines; a Tauren and its lineage share one", () => {
    expect(lines(scores, [holds("unarmed=bite4 unarmed=constrict6")])).toEqual(["Bite +5 1d4+3 piercing", "Constrict +5 1d6+3 bludgeoning"]);
    expect(lines(scores, [holds("unarmed=horns6"), { ...holds("unarmed=horns6"), id: "lineage" as PcFeature["id"] }])).toHaveLength(1);
  });

  test("a Monk's Dexterity counts for claws, which make unarmed strikes, and for the VRGR bite, a simple melee weapon", () => {
    const monk = holds(MONK_2014, CLASS);
    expect(lines(scores, [monk, holds("unarmed=claws6 unarmed=vampiricBite")])).toEqual([
      "Unarmed Strike +6 1d4+4 bludgeoning", "Claws +6 1d6+4 slashing", "Vampiric Bite +6 1d4+4 piercing",
    ]);
    expect(lines(scores, [monk, holds("unarmed=claws6")], { rows: [shield] })[1]).toBe("Claws +5 1d6+3 slashing");
  });
});

describe("the plain unarmed strike", () => {
  const bryn = { str: 17 };
  test("Unarmed Fighting: 1d8 with empty hands, 1d6 with a weapon, a shield or both", () => {
    const fighter = [holds("unarmed=unarmedFighting")];
    const LESS = "1d8 without a weapon or shield in hand";
    expect(lines(bryn, fighter)).toEqual(["Unarmed Strike +5 1d8+3 bludgeoning; 1d6 while holding a weapon or shield"]);
    for (const rows of [[shield], [longsword], [longsword, shield]]) {
      expect(lines(bryn, fighter, { rows })).toEqual([`Unarmed Strike +5 1d6+3 bludgeoning; ${LESS}`]);
    }
    const armor = { selectedId: "a", manual: null, options: [{ id: "a", label: "Shield", base: 10, shieldBonus: 2 }] } as unknown as PcBuild["armor"];
    expect(lines(bryn, fighter, { change: { armor } })).toEqual([`Unarmed Strike +5 1d6+3 bludgeoning; ${LESS}`]);
    // Armor alone fills no hand.
    expect(lines(bryn, fighter, { rows: [leather] })[0]).toContain("1d8+3");
  });

  test("Tavern Brawler: 1d4+3. A Lupin changes the type alone, also of another feature's die", () => {
    expect(lines(bryn, [holds("unarmed=tavernBrawler")])).toEqual(["Unarmed Strike +5 1d4+3 bludgeoning"]);
    expect(lines(bryn, [holds("unarmed=slashing")])).toEqual(["Unarmed Strike +5 4 slashing"]);
    expect(lines({ str: 6 }, [holds("unarmed=slashing")])).toEqual(["Unarmed Strike +0 0 slashing"]);
    expect(lines(bryn, [holds("unarmed=slashing"), holds("unarmed=tavernBrawler")])).toEqual(["Unarmed Strike +5 1d4+3 slashing"]);
  });

  test("several features give one line with the best die", () => {
    expect(lines(bryn, [holds("unarmed=tavernBrawler"), holds("unarmed=unarmedFighting"), holds("unarmed=claws4")]).map(text => text.split(" ").slice(0, 4).join(" ")))
      .toEqual(["Unarmed Strike +5 1d8+3", "Claws +5 1d4+3 slashing"]);
  });

  test("Martial Arts die by Monk level, and Dexterity, only unarmored and with Monk weapons", () => {
    const kiri = { str: 8, dex: 16 };
    const dice = (mark: string) => [1, 4, 5, 10, 11, 16, 17, 20].map(level => /\dd\d+/.exec(lines(kiri, [holds(mark, CLASS)], { level })[0])?.[0]);
    expect(dice(MONK_2024)).toEqual(["1d6", "1d6", "1d8", "1d8", "1d10", "1d10", "1d12", "1d12"]);
    expect(dice(MONK_2014)).toEqual(["1d4", "1d4", "1d6", "1d6", "1d8", "1d8", "1d10", "1d10"]);
    const monk = [holds(MONK_2024, CLASS)];
    expect(lines(kiri, monk)).toEqual(["Unarmed Strike +5 1d6+3 bludgeoning"]);
    expect(lines(kiri, monk, { rows: [spear, dagger] })).toEqual(["Unarmed Strike +5 1d6+3 bludgeoning"]);
    for (const rows of [[shield], [leather], [longsword]]) {
      expect(lines(kiri, monk, { rows })).toEqual(["Unarmed Strike +1 0 bludgeoning; Limited by worn armor, a shield or an equipped weapon"]);
    }
  });

  test("the die follows the Monk's own level, not the character's", () => {
    const FIGHTER = "fighter" as PcClassId;
    const classes = [{ id: CLASS, origin: { name: "Monk" }, level: 4, hitDie: 8 as const }, { id: FIGHTER, origin: { name: "Fighter" }, level: 8, hitDie: 10 as const }];
    expect(lines({ str: 8, dex: 16 }, [holds(MONK_2024, CLASS)], { change: { classes } })).toEqual(["Unarmed Strike +7 1d6+3 bludgeoning"]);
  });

  test("a Monk with Unarmed Fighting rolls the 1d8 with Dexterity", () => {
    expect(lines({ str: 8, dex: 16 }, [holds(MONK_2024, CLASS), holds("unarmed=unarmedFighting")])[0]).toContain("+5 1d8+3");
  });

  test("College of Dance: Dexterity and the Bardic Inspiration die, not in armor or with a shield", () => {
    const dara = { str: 10, dex: 16 };
    const bard = [holds("unarmed=bardicDamage", CLASS)];
    expect([3, 5, 10, 15].map(level => lines(dara, bard, { level })[0])).toEqual([
      "Unarmed Strike +5 1d6+3 bludgeoning", "Unarmed Strike +6 1d8+3 bludgeoning", "Unarmed Strike +7 1d10+3 bludgeoning", "Unarmed Strike +8 1d12+3 bludgeoning",
    ]);
    expect(lines(dara, bard, { level: 3, rows: [longsword] })[0]).toContain("+5 1d6+3");
    for (const rows of [[shield], [leather]]) expect(lines(dara, bard, { level: 3, rows })[0]).toContain("+2 1 bludgeoning");
    // The Dexterity to hit counts for another feature's die, whose damage stays on Strength.
    expect(lines({ str: 14, dex: 16 }, [holds("unarmed=bardicDamage"), holds("unarmed=unarmedFighting")])[0]).toContain("+5 1d8+2");
  });
});

test("the player's own attack comes first and stays, and the line is not part of the build", () => {
  const mine = { id: "attack-1" as PcAttackId, name: "Unarmed Strike", timing: "action" as const, roll: { kind: "manual" as const, text: "+9" }, damage: [{ type: "force", expression: "2d6" }] };
  const { attacks } = sheet({ str: 16 }, [holds("unarmed=tavernBrawler")], { change: { attacks: [mine] } });
  expect(attacks.map(line)).toEqual(["Unarmed Strike ++9 2d6 force", "Unarmed Strike +5 1d4+3 bludgeoning"]);
  expect(attacks.map(attack => attack.id)).toEqual(["attack-1", "unarmed:strike"]);
});

test("without a rule, or with one the sheet does not know, there is no line, and a name never says whose it is", () => {
  expect(lines({ str: 16 }, [])).toEqual([]);
  expect(lines({ str: 16 }, [holds("weapon=monk2024"), holds("unarmed=kick")])).toEqual([]);
  expect(JSON.stringify(sheet({ str: 16 }, [holds("unarmed=claws4 unarmed=tavernBrawler")]).attacks)).not.toContain("Secret");
});

describe("the Martial Arts die on a Monk weapon in the gear list", () => {
  const offered = (rows: PcInventoryRow[], level: number, mark = MONK_2024) =>
    sheet({ str: 8, dex: 16 }, [holds(mark, CLASS)], { rows, level }).suggestedAttacks.map(({ name, damageValues, notes }) => [name, damageValues[0].expression, notes ?? ""].join(" ").trim());

  test("replaces a smaller die, never a larger one, and drops a two-handed die it beats", () => {
    expect(offered([dagger, spear], 1)).toEqual(["Dagger 1d6+3", "Spear 1d6+3 Two-handed: 1d8"]);
    expect(offered([dagger, spear], 5)).toEqual(["Dagger 1d8+3", "Spear 1d8+3"]);
    expect(offered([spear], 11)).toEqual(["Spear 1d10+3"]);
    expect(offered([spear], 1, MONK_2014)).toEqual(["Spear 1d6+3 Two-handed: 1d8"]);
  });

  test("counts only while Martial Arts does", () => {
    expect(offered([dagger, shield], 11)).toEqual(["Dagger 1d4+3"]);
    expect(offered([dagger, longsword], 11)).toEqual(["Dagger 1d4+3", "Longsword 1d8-1"]);
    expect(offered([dagger], 11, "weapon=monk2024")).toEqual(["Dagger 1d4+3"]);
  });
});

// PHB p76 prints a d4 and XPHB p101 a d6 in Martial Arts itself. XPHB Spear: 1d6, Versatile 1d8.
describe("Martial Arts without a Monk level, and a two-handed die that is no bigger", () => {
  const scores = { dex: 16 };
  test("a Monk rule with no class level rolls the level 1 die, a Bardic Damage rule none", () => {
    expect(lines(scores, [holds(MONK_2014)])).toEqual(["Unarmed Strike +5 1d4+3 bludgeoning"]);
    expect(lines(scores, [holds(MONK_2024)])).toEqual(["Unarmed Strike +5 1d6+3 bludgeoning"]);
    expect(lines(scores, [holds("unarmed=bardicDamage")])).toEqual(["Unarmed Strike +5 1 bludgeoning"]);
  });

  test("the two-handed note goes once the Martial Arts die reaches it", () => {
    const note = (level: number) => sheet(scores, [holds(MONK_2024, CLASS)], { rows: [spear], level }).suggestedAttacks[0].notes;
    expect(note(1)).toBe("Two-handed: 1d8");
    expect(note(5)).toBeFalsy();
    expect(note(11)).toBeFalsy();
  });
});
