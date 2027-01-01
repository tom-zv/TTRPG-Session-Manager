import { describe, expect, test } from "vitest";
import type { PcBuild, PcClass, PcFeature } from "shared/DTO/pcSheets/types.js";
import type { ArmorChange, ChangeAmount, HitAmount, OwnChange, RollChange, StatChange } from "shared/domain/dnd5e/statChange.js";
import { changeEffects } from "./combat/applications.js";
import type { BoardChange } from "./combat/changesNow.js";
import { creatureArmor } from "./combat/armorNow.js";
import { creatureNumber } from "./combat/creatureHits.js";
import { normalizeEffects } from "./combat/legacyConditions.js";
import { rollNpcInitiative } from "./combat/prep.js";
import { creatureRolls } from "./combat/rollsNow.js";
import { normalizeRoster } from "./combat/roster.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { applyLiveRolls } from "./pcRolls.js";
import { calculatePcSheet, initialPcBuild, initialPcPlayState } from "./pcSheet.js";
import { pcChangeMark } from "./pcVitals.js";
import { state } from "./testSupport.js";

// An amount that goes by a number of its bearer is that number, or a question to the table. Never a 0 that nobody sees.

const entity: DnD5eEntityDetails = {
  templateId: 1, name: "Ren", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 9, ac: 10, speeds: { walk: 30 },
  abilityScores: { str: 18, dex: 14, con: 10, int: 10, wis: 10, cha: 8 }, source: "homebrew", imported: false, locallyEdited: false,
};
const FIGHTER = "fighter" as PcClass["id"];
const fighter: PcClass = { id: FIGHTER, origin: { name: "Fighter" }, level: 5, hitDie: 10 };
const feature = (rows: OwnChange[], classId?: PcClass["id"]): PcFeature => ({
  id: "held" as PcFeature["id"], name: "Warding", category: classId ? "class" : "feat", choices: [], paragraphs: [], ...(classId && { classId }),
  source: { name: "Warding", catalogId: 9, applied: rows.map(pcChangeMark) },
});
const blank = initialPcBuild(entity);
const sheet = (build: Partial<PcBuild>, changes: BoardChange[] = []) =>
  calculatePcSheet(entity, { ...blank, classes: [fighter], armor: { ...blank.armor, manual: null }, ...build }, initialPcPlayState(), [], { board: { changes } });
const running = <Row extends StatChange>(...rows: Row[]): BoardChange<Row>[] => [{ source: "Warding", id: "effect:warding", rows }];
const save = (amount: HitAmount): RollChange => ({ kind: "add", to: "save", amount });
const ac = (amount: ChangeAmount, more: object = {}): ArmorChange => ({ kind: "add", to: "ac", amount, ...more });

describe("a running effect on a character", () => {
  const card = (amount: HitAmount) => {
    const read = sheet({});
    applyLiveRolls(read, { changes: running(save(amount)) }, 0);
    return read.saves.wis.card;
  };

  test("adds the ability that it names and not the Proficiency Bonus", () => {
    expect([card({ of: "str" }).total, card({ of: "proficiency" }).total, card({ of: "str", times: 0.5 }).total]).toEqual([4, 3, 2]);
  });

  test("asks for a class level, which an effect has none of", () => {
    expect(card({ of: "classLevel" })).toMatchObject({ total: 0, calls: [{ source: "Warding" }] });
    expect(card({ by: "classLevel", steps: [[1, 1], [5, 2]] })).toMatchObject({ total: 0, calls: [{ source: "Warding" }] });
  });
});

describe("a running effect on a creature", () => {
  const ogre = { ac: 11, abilityScores: { str: 19, dex: 8, con: 16, int: 5, wis: 7, cha: 7 }, saves: {} };
  const read = (more: object, amount: HitAmount) => creatureRolls({ ...ogre, ...more }, running(save(amount))).saves.wis!;

  test("adds its own ability and its own Proficiency Bonus", () => {
    expect(read({}, { of: "str" })).toMatchObject({ total: 2, calls: [] });
    expect(read({ cr: "9" }, { of: "proficiency" })).toMatchObject({ total: 2, calls: [] });
    expect(creatureArmor({ ...ogre, cr: "9" }, running(ac({ of: "proficiency" }))).total).toBe(15);
  });

  test("asks where the stat block does not say, and adds nothing unseen", () => {
    expect(read({}, { of: "proficiency" })).toMatchObject({ total: -2, calls: [{ source: "Warding", when: "+ Proficiency Bonus" }] });
    expect(creatureArmor(ogre, running(ac({ of: "proficiency" })))).toMatchObject({ total: 11, calls: [{ source: "Warding", when: "+ Proficiency Bonus" }] });
  });

  test.each([["0", 2], ["1/2", 2], ["4", 2], ["5", 3], ["17", 6], ["30", 9], ["", undefined], ["varies", undefined]])("Challenge Rating %s gives %s", (cr, bonus) =>
    expect(creatureNumber({ cr })("proficiency")).toBe(bonus));
  test("the printed bonus wins over the rating", () => {
    expect(creatureNumber({ cr: "1", printedDetails: { proficiencyBonus: "+4" } })("proficiency")).toBe(4);
    expect(creatureNumber({ cr: "1", printedDetails: { proficiencyBonus: "equals your bonus" } })("proficiency")).toBeUndefined();
  });

  test("rolls its Initiative with its own numbers", () => {
    const board = normalizeRoster(state(2));
    const effects = changeEffects(normalizeEffects(board), board, { type: "apply", source: "manual", targets: [{ instanceId: 0 }],
      preset: { name: "Warding", changes: [{ kind: "add", to: "initiative", amount: { of: "cha" } }] } })!;
    const roll = (numbers?: object) => rollNpcInitiative({ role: "creature", dexterity: 12, numbers }, () => 10, [], { state: { ...board, effects }, roller: board.entityStates[0] });
    expect([roll({ abilityScores: { dex: 12, cha: 16 } }), roll()]).toEqual([14, 11]);
  });
});

describe("what a class feature changes", () => {
  const wis = (amount: HitAmount, classId?: PcClass["id"]) => sheet({ features: [feature([save(amount)], classId)] }).saves.wis.card;

  test("goes by the level of its class, as it does for an attack", () => {
    expect(wis({ of: "classLevel" }, FIGHTER)).toMatchObject({ total: 5, calls: [] });
    expect(wis({ by: "classLevel", steps: [[1, 1], [5, 2], [9, 3]] }, FIGHTER)).toMatchObject({ total: 2, calls: [] });
  });

  test("asks where no class owns it", () => {
    expect(wis({ of: "classLevel" })).toMatchObject({ total: 0, calls: [{ source: "Warding" }] });
  });
});

describe("Armor Class that reaches others", () => {
  const near = ac({ of: "str" }, { reach: 10 });

  test("leaves the sheet as the number of its bearer and counts once on the bearer", () => {
    const { armorAuras, ac: own } = sheet({ features: [feature([near])] });
    expect(armorAuras).toMatchObject([{ source: "Warding", id: "effect:warding", rows: [{ amount: 4, reach: 10 }] }]);
    expect(own.total).toBe(16);
  });

  test.each([[2, 16], [5, 17]])("competes with the running one of the same name: %s from the board", (amount, total) => {
    const { ac: { card } } = sheet({ features: [feature([near])] }, running(ac(amount)));
    expect(card).toMatchObject({ total, lost: [{ source: "Warding" }] });
  });

  test("is sent by nobody who has none", () => {
    expect(sheet({ features: [feature([ac(1)])] })).not.toHaveProperty("armorAuras");
  });
});
