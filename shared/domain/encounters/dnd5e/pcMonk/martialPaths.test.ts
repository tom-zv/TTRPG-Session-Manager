import { describe, expect, test } from "vitest";
import { namedReactions } from "../pcPlayEntries.js";
import { attempt, counter, focusId, held, rest, sheetOf, use } from "./monk.testSupport.js";
import { monkActions } from "./actions.js";

describe("Sun Soul", () => {
  const solar = (level: number) => sheetOf(held(level, "sun", ["bolt", "arc", "sunburst", "sunShield"]));
  test("Burning Hands casts a spell at each rank, Radiant Sun Bolt and Searing Sunburst do not", () => {
    const sheet = solar(20);
    for (const rank of [1, 2, 9]) {
      expect(attempt(sheet, "arc", String(rank), { rolls: Array(2 + rank).fill(3) })).toMatchObject({
        ok: true, change: { castsSpell: true },
      });
    }
    for (const result of [
      attempt(sheet, "bolt", "bolt", { rolls: [6] }),
      attempt(sheet, "sunburst", "0", { rolls: [4, 6] }),
    ]) {
      expect(result.ok).toBe(true);
      expect(result).not.toHaveProperty("change.castsSpell");
    }
  });
  test.each([[6, 2], [7, 2], [8, 3], [11, 4], [17, 7], [19, 8], [20, 9]])("Monk %i can cast through rank %i, paying rank plus one", (level, rank) => {
    const sheet = solar(level);
    const rolls = Array(rank + 2).fill(5);
    expect(use(sheet, "arc", String(rank), { rolls }).play.spent[focusId]).toBe(rank + 1);
    expect(attempt(sheet, "arc", String(rank + 1), { rolls: [...rolls, 5] }).ok).toBe(false);
    expect(use(sheet, "arc", "1", { rolls: [3, 4, 6] }).play.monk?.last?.result).toContain("take 6");
    expect(attempt(sheet, "arc", "0", { rolls: [3, 4] }).ok).toBe(false);
  });
  test("Bolt uses Dexterity for a ranged spell attack and a single point buys the bonus pair", () => {
    const sheet = solar(5);
    const bolt = sheet.calculated.attacks.find(attack => attack.id === "unarmed:sunBolt");
    expect(bolt).toMatchObject({ range: "30 ft", rollValue: 7, damageValues: [{ expression: "1d8+4", type: "radiant" }] });
    expect(use(sheet, "extraBolts", "pair").play.spent[focusId]).toBe(1);
    expect(attempt(sheet, "arc", "1", { rolls: [1, 3, 4] }).ok).toBe(false);
  });
  test("Sunburst has a free base and adds two dice per point through three", () => {
    const sheet = solar(11);
    for (const n of [0, 1, 2, 3]) {
      const result = use(sheet, "sunburst", String(n), { rolls: Array(2 * (1 + n)).fill(6) });
      expect(result.play.spent[focusId] ?? 0).toBe(n);
      expect(result.play.monk?.last?.result).toContain("= " + 12 * (n + 1));
    }
    expect(attempt(sheet, "sunburst", "4", { rolls: Array(10).fill(6) }).ok).toBe(false);
  });
  test("the light shines until extinguished, with a free reaction only while lit", () => {
    const sheet = solar(17);
    expect(namedReactions(sheet)).toMatchObject([{ name: "sunShield", costs: [] }]);
    expect(use(sheet, "sunShield", "retaliate").play.monk?.last?.result).toContain("8 Radiant");
    const out = rest(use(sheet, "sunLight", "extinguish"), { kind: "long", completed: true });
    expect(namedReactions(out)).toEqual([]);
    expect(attempt(out, "sunShield", "retaliate").ok).toBe(false);
    expect(namedReactions(use(out, "sunLight", "restore"))).toHaveLength(1);
  });
});

describe("Long Death", () => {
  const build = held(17, "death", ["deathTouch", "reaping", "masteryDeath", "longDeath"]);
  test("Mastery can correct a just-recorded zero, Touch gives temporary HP and Hour of Reaping uses the Monk DC", () => {
    const sheet = sheetOf(build);
    expect(attempt(sheet, "masteryDeath", "survive").ok).toBe(false);
    const alive = use(sheetOf(build, { currentHp: 0 }), "masteryDeath", "survive");
    expect([alive.vitals.currentHp, alive.play.spent[focusId]]).toEqual([1, 1]);
    expect(use(alive, "deathTouch", "gain").vitals.tempHp).toBe(20);
    const protectedMonk = sheetOf(build, { play: { ...alive.play, tempHp: 25 } });
    expect(attempt(protectedMonk, "deathTouch", "gain", { temporaryHp: "replace" }))
      .toMatchObject({ ok: true, change: { replacedTempHp: true } });
    expect(use(protectedMonk, "deathTouch", "gain", { temporaryHp: "replace" }).vitals.tempHp).toBe(20);
    const terror = use(sheet, "reaping", "frighten");
    expect(terror.play.monk?.last?.result).toMatch(/Wisdom save, DC 17/);
    expect(use(terror, "turn", "own").play.monk?.effects).toMatchObject([{ duration: "turn" }]);
  });
  test("Mastery absorbs a lethal hit before incapacitation, including temporary HP and exactly one Focus", () => {
    const build = held(18, "death", ["superior", "masteryDeath"]);
    const shielded = use(sheetOf(build, { currentHp: 5 }), "superior", "resist");
    const start = sheetOf(build, { currentHp: 5, play: { ...shielded.play, tempHp: 4 } });
    expect(attempt(start, "masteryDeath", "prevent", { incoming: 8 }).ok).toBe(false);
    expect(attempt(start, "masteryDeath", "prevent").ok).toBe(false);
    for (const incoming of [9, 12]) {
      const alive = use(start, "masteryDeath", "prevent", { incoming });
      expect(alive.vitals).toMatchObject({ currentHp: 1, tempHp: 0 });
      expect(alive.play.spent[focusId]).toBe(4);
      expect(alive.play.monk?.effects).toMatchObject([{ key: "superior", rounds: 10 }]);
      expect(alive.calculated.defenses.resist).toHaveLength(12);
    }
    const empty = sheetOf(build, { currentHp: 5, play: { ...start.play, spent: { [focusId]: 18 } } });
    expect(attempt(empty, "masteryDeath", "prevent", { incoming: 9 }).ok).toBe(false);
  });
  test("two d10 per Focus, at most ten points and no overdraw", () => {
    const sheet = sheetOf(build);
    const dice = (n: number) => ({ rolls: Array(2 * n).fill(10) });
    for (let n = 1; n <= 10; n++) {
      const touch = use(sheet, "longDeath", String(n), dice(n));
      expect(touch.play.spent[focusId]).toBe(n);
      expect(touch.play.monk?.last?.result).toContain(`= ${20 * n} · On a success, take ${10 * n}`);
    }
    expect(attempt(sheet, "longDeath", "11", dice(11)).ok).toBe(false);
    const spent = use(sheet, "longDeath", "10", dice(10));
    expect(attempt(spent, "longDeath", "8", dice(8)).ok).toBe(false);
    expect(attempt(spent, "longDeath", "1", dice(2)).ok).toBe(false);
  });
});

describe("Ascendant Dragon", () => {
  const dragon = (level = 17) => {
    const build = held(level, "dragon", ["disciple", "breath", "step", "wings", "wyrm", "ascendant"]);
    for (const key of ["breath-of-the-dragon", "draconic-presence", "wings-unfurled", "aspect-of-the-wyrm"]) build.pools.push(counter(key, 1));
    return sheetOf(build);
  };
  test("PB allowance first, then 2 Focus, and augmentation adds 1 to either price", () => {
    const input = { choices: ["Poison"], rolls: [1, 2, 3, 4] };
    const sheet = dragon();
    const first = use(sheet, "breath", "augmentLine", input);
    expect(first.play.spent).toEqual({ [focusId]: 1, "breath-of-the-dragon": 1 });
    expect(first.play.monk?.last?.name).toContain("90 × 5 ft");
    const repeat = use(first, "breath", "augmentCone", input);
    expect(repeat.play.spent[focusId]).toBe(4);
    const basic = use(repeat, "breath", "normalCone", { ...input, rolls: [1, 2, 3] });
    expect(basic.play.spent[focusId]).toBe(6);
    expect(attempt(dragon(16), "breath", "augmentLine", input).ok).toBe(false);
    expect(use(dragon(10), "breath", "normalLine", { ...input, rolls: [2, 4] }).play.monk?.last?.result).toContain("2d8");
  });
  test("Presence spends the reaction first and its allowance only when a failure becomes a success", () => {
    const sheet = dragon();
    expect(namedReactions(sheet)).toMatchObject([{ name: "disciple", costs: [] }]);
    const initial = use(sheet, "disciple", "persuasion", { rolls: [2] });
    expect(initial.play.spent).toEqual({});
    expect(namedReactions(initial)).toEqual([]);
    const failure = use(initial, "resolvePresence", "failure");
    const reroll = use(failure, "disciple", "intimidation", { rolls: [18] });
    const success = use(reroll, "resolvePresence", "success");
    expect(success.play.spent).toEqual({ "draconic-presence": 1 });
    expect(namedReactions(success)).toEqual([]);
    expect(attempt(success, "disciple", "intimidation", { rolls: [11] }).ok).toBe(false);
  });
  test("Wings follows a Step and the Aura costs 3 only on repeat, with an explosion per activation", () => {
    const sheet = dragon();
    expect(attempt(sheet, "wings", "fly").ok).toBe(false);
    const wings = use(use(sheet, "step", "free"), "wings", "fly");
    expect(wings.calculated.speeds.fly).toBe(55);
    expect(use(wings, "turn", "next").calculated.speeds.fly).toBeUndefined();
    const aura = use(sheet, "wyrm", "Cold");
    expect(aura.calculated.defenses.resist).toContainEqual({ value: "cold" });
    expect(aura.play.spent[focusId]).toBeUndefined();
    const input = { rolls: [1, 4, 7], choices: ["Lightning"] };
    const fury = use(aura, "ascendant", "damage", input);
    expect(attempt(fury, "ascendant", "damage", input).ok).toBe(false);
    const frightened = use(fury, "wyrm", "Fear");
    expect(frightened.play.spent[focusId]).toBe(3);
    expect(frightened.calculated.defenses.resist).toEqual([]);
    expect(attempt(frightened, "wyrmFear", "fear").ok).toBe(false);
    expect(use(use(frightened, "turn", "own"), "wyrmFear", "fear").play.spent[focusId]).toBe(3);
  });
});

describe("Astral Self", () => {
  const sheet = sheetOf(held(17, "astral", ["extra", "arms", "visage", "body", "awakened"]));
  test("arms and visage together cost two, body is free and enables its reaction only while present", () => {
    const arms = use(sheet, "arms", "arms", { rolls: [1, 7] });
    expect(attempt(arms, "activateBody", "body").ok).toBe(false);
    const together = use(arms, "visage", "visage");
    expect(together.play.spent[focusId]).toBe(2);
    const body = use(use(sheet, "arms", "both", { rolls: [12, 7] }), "activateBody", "body");
    expect(body.play.spent[focusId]).toBe(2);
    expect(namedReactions(body)).toMatchObject([{ name: "body", costs: [] }]);
    const reduction = use(body, "body", "reduce", { choices: ["Fire"], incoming: 20, rolls: [9] });
    expect(reduction.play.monk?.last?.result).toContain("8 damage remains");
    const gone = use(reduction, "end", "arms");
    expect(namedReactions(gone)).toEqual([]);
    expect(monkActions(gone)?.effect("body")).toBeUndefined();
  });
  test("awakening gives AC and the extra attack, uses Wisdom, and Advantage keeps the high die", () => {
    const awakened = use(sheet, "awakened", "awaken", { rolls: [5, 9] });
    expect(awakened.play.spent[focusId]).toBe(5);
    expect(awakened.calculated.ac.total).toBe(sheet.calculated.ac.total + 2);
    expect(awakened.calculated.attacks.find(row => row.id === "unarmed:astral")).toMatchObject({ rollValue: 9, damageValues: [{ type: "force", expression: "1d12+3" }] });
    expect(use(awakened, "spirit", "insight", { rolls: [11, 16] }).play.monk?.last?.result).toContain("= 19");
    expect(use(awakened, "astralStrength", "strength", { rolls: [11] }).play.monk?.last?.result).toContain("= 14");
    expect(use(awakened, "barrage", "three").play.monk?.last?.name).toContain("Astral Barrage");
    const hit = use(awakened, "empoweredArms", "extra", { rolls: [7] });
    expect(attempt(hit, "empoweredArms", "extra", { rolls: [2] }).ok).toBe(false);
    expect(rest(hit, { kind: "short", completed: true }).calculated.ac.total).toBe(sheet.calculated.ac.total);
  });
});
