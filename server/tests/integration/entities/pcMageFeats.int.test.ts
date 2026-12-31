import { reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { MageAction } from "shared/DTO/pcSheets/warcraft.js";
import { mageFeats } from "shared/domain/encounters/dnd5e/pcWarcraft/identity.js";
import { clearcastingTrigger } from "shared/domain/encounters/dnd5e/pcWarcraft/mage.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import { expected, hasWizard, held, sourceId, wizardItems, wizardWorld } from "../../support/wizard.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";

const names = ["Clearcasting", "Fingers of Frost", "Hot Streak"];
async function setup(take: string[], spells = ["Fire Bolt", "Light", "Ray of Frost", "Shield"], catalog: string[] = []) {
  const made = await wizardWorld([...spells, ...catalog]);
  let sheet = await made.start(12, spells);
  const feats = (JSON.parse(readFileSync(join(pinnedData, "feats.json"), "utf8")) as { feat: { name: string; source: string }[] })
    .feat.filter(row => names.includes(row.name) && row.source === "WoW");
  await made.load({ feats });
  for (const name of take) sheet = await made.saved([made.asks(sheet, await made.option("feat", name))]);
  return { ...made, sheet };
}

function react(sheet: PcSheet, name: string) {
  return {
    kind: "cast", expected: expected(sheet), sourceId, spellId: held(sheet, name).id, payment: { kind: "atWill" },
    clearcasting: { at: sheet.play.mageCast?.at ?? 1, critical: true },
  } as const;
}

describe.skipIf(!hasWizard)("WoW Mage feats on the authenticated character", () => {
  test("a paid item or scroll grants only the follow-ups of its actual printing", async () => {
    const made = await setup(names, ["Fire Bolt", "Ray of Frost", "Light"], ["Magic Missile", "Scorching Ray"]);
    const gear = await wizardItems(made, ["Wand of Magic Missiles", "Circlet of Blasting", "Driftglobe"], "XDMG");
    const build = made.sheet.build;
    build.training.tools.push("Calligrapher’s Supplies");
    await made.saved([], { build });
    await made.replaceInventory(gear.map(item => ({ ...item, equipped: true })));
    let sheet = await made.read();
    const item = (name: string) => {
      const source = sheet.calculated.itemSpells.find(row => row.item === name)!;
      const { name: spell, level, cost, poolId } = source.spells.find(row => row.cost.kind !== "atWill")!;
      return { kind: "castItem", rowId: source.rowId, name: spell, level, expected: sheet.revisions,
        payment: cost.kind === "perRest" ? { kind: "perRest", poolId } : cost };
    };
    const attack = item("Circlet of Blasting");
    sheet = await made.run(sheet, attack);
    expect(clearcastingTrigger(await made.read())?.name).toBe("Scorching Ray");
    expect(sheet.play.mageCast?.rank).toBe(2);
    expect(sheet.play.mageCast?.external?.magic?.damage).toContain("fire");
    expect(sheet.play.mageCast).not.toHaveProperty("printing");
    await made.command(attack).expect(409);
    const pending = sheet.play.mageCast;
    sheet = await made.run(sheet, item("Driftglobe"));
    expect((await made.read()).play.mageCast).toEqual(pending);
    const stale = react(sheet, "Light");
    sheet = await made.run(sheet, item("Wand of Magic Missiles"));
    expect(clearcastingTrigger(sheet)).toBeUndefined();
    expect(sheet.play.mageCast?.external?.name).toBe("Magic Missile");
    expect(sheet.play.mageCast?.rank).toBe(1);
    await made.command({ ...stale, expected: expected(sheet) }).expect(409);
    sheet = await made.run(sheet, { kind: "warcraft", action: { kind: "mage",
      action: { kind: "damage", element: "force", at: sheet.play.mageCast!.at, amount: 4, ones: 1 } } });
    expect(sheet.play.mage?.damage?.total).toBe(5);
    sheet = await made.play(sheet, { kind: "scribe", spell: held(sheet, "Fire Bolt").id, payment: "paid" });
    expect(sheet.play.wizards?.[0]?.scrolls?.[0]).toMatchObject({ source: "XPHB", timing: { longCast: false, sustained: false } });
    sheet = await made.play(sheet, { kind: "useScroll", index: 0 });
    expect(clearcastingTrigger(await made.read())?.name).toBe("Fire Bolt");
    await made.refuse(sheet, { kind: "useScroll", index: 0 });
    sheet = await made.run(sheet, react(sheet, "Light"));
    expect(sheet.play.mageCast).toBeUndefined();
    expect(sheet.play.spent["slot:1"]).toBeUndefined();
  });

  test("only an actual spell attack allows a confirmed critical and a legal Action cantrip", async () => {
    const made = await setup(["Clearcasting"], ["Fire Bolt", "Light", "Produce Flame", "Shield", "Magic Missile"]);
    const before = await made.prepare(made.sheet, "Shield", "Magic Missile");
    expect(mageFeats(before.build)).toEqual({ clearcasting: true, frost: false, streak: false });
    expect(before.entity.abilityScores.int).toBe(17);
    expect(before.play.warcraftRenown).toBeUndefined();
    await made.command(react(before, "Light")).expect(409);
    let sheet = await made.cast(before, "Magic Missile", 1);
    expect(clearcastingTrigger(sheet)).toBeUndefined();
    await made.command(react(sheet, "Light")).expect(409);
    sheet = await made.cast(sheet, "Fire Bolt", 0);
    expect(clearcastingTrigger(sheet)?.name).toBe("Fire Bolt");
    const next = react(sheet, "Light");
    await made.command({ ...next, clearcasting: { ...next.clearcasting, critical: false } }).expect(400);
    await made.command({ ...next, clearcasting: { ...next.clearcasting, at: next.clearcasting.at + 1 } }).expect(409);
    await made.command(react(sheet, "Produce Flame")).expect(409);
    await made.command({ ...react(sheet, "Shield"), payment: { kind: "slot", poolId: "slot:1" } }).expect(409);
    sheet = await made.run(sheet, next);
    expect(sheet.play.spent["slot:1"]).toBe(1);
    expect(sheet.play.mageCast).toBeUndefined();
    await made.command(next).expect(409);
    sheet = await made.cast(sheet, "Fire Bolt", 0);
    sheet = await made.rest(sheet, "short");
    expect(clearcastingTrigger(sheet)).toBeUndefined();
  });

  test("Hot Streak alone cannot spend the Clearcasting reaction", async () => {
    const made = await setup(["Hot Streak"]);
    const sheet = await made.cast(made.sheet, "Fire Bolt", 0);
    expect(sheet.play.mageCast).toBeDefined();
    expect(clearcastingTrigger(sheet)).toBeUndefined();
    await made.command(react(sheet, "Light")).expect(409);
  });

  test("rolls Frostbite, preserves separate burning targets through reload, and refuses changed casting or damage facts", async () => {
    const made = await setup(names);
    const action = (sheet: PcSheet, choice: MageAction) => ({
      kind: "warcraft", action: { kind: "mage", action: choice }, expected: expected(sheet),
    });
    const cold = await made.cast(made.sheet, "Ray of Frost", 0);
    const frost = action(cold, { kind: "damage", element: "cold", at: cold.play.mageCast!.at,
      restrained: true, resistant: true, amount: 8 });
    const result = await made.run(cold, frost);
    const rolls = result.play.mage!.damage!.frostbite!;
    expect(rolls).toHaveLength(result.calculated.proficiency);
    expect(rolls.every(die => die >= 1 && die <= 4)).toBe(true);
    expect(result.play.mage!.damage!.total).toBe(rolls.reduce((sum, value) => sum + value, 8));
    expect((await made.read()).play.mage).toEqual(result.play.mage);
    await made.command(frost).expect(409);
    const fire = await made.cast(result, "Fire Bolt", 0);
    await made.command({ ...frost, expected: expected(fire) }).expect(409);
    const impact = { kind: "damage", element: "fire", amount: 9, at: fire.play.mageCast!.at, target: "Wolf" } as const;
    await made.command(action(fire, { ...impact, ones: 1 })).expect(409);
    const one = await made.run(fire, action(fire, impact));
    const both = await made.run(one, action(one, { ...impact, target: "Boar", burning: 1 }));
    expect((await made.read()).play.mage?.burning).toEqual([{ target: "Wolf", dice: 1 }, { target: "Boar", dice: 2 }]);
    const tick = await made.run(both, action(both, { kind: "tick", target: "Boar", resistant: true }));
    const dice = tick.play.mage!.damage!.burning!;
    expect(tick.play.mage!.damage!.total).toBe(Math.floor((dice[0] + dice[1]) / 2));
    await made.run(tick, action(tick, { kind: "extinguish", target: "Wolf" }));
    expect((await made.read()).play.mage?.burning).toEqual([{ target: "Boar", dice: 2 }]);
  });

  test("on a live copy the mark and cantrip are one reversible action, with no second reaction or stale payment", async () => {
    const made = await setup(["Clearcasting"]);
    const { board, apply, correct, stored } = await wizardEncounter(made, true);
    const first = await made.cast(await made.read(), "Fire Bolt", 0);
    const request = react(first, "Ray of Frost");
    await made.command(request).expect(409);
    expect(await apply(request, 1)).toMatchObject({ success: false });
    expect(await apply(request, 0, (await stored()).version - 1)).toMatchObject({ success: false });
    expect(await apply(request)).toEqual({ success: true });
    expect(reactionSpent(board.state, 0)).toBe(true);
    expect(reactionSpent(board.state, 1)).toBe(false);
    const cast = await made.read();
    expect(clearcastingTrigger(cast)?.name).toBe("Ray of Frost");
    expect(await apply(react(cast, "Light"))).toMatchObject({ success: false });
    expect((await made.read()).play).toEqual(cast.play);
    await correct();
    expect(reactionSpent(board.state, 0)).toBe(false);
    expect((await made.read()).play.mageCast).toEqual(first.play.mageCast);
    await correct();
    expect(reactionSpent(board.state, 0)).toBe(true);
    expect((await made.read()).play.mageCast).toEqual(cast.play.mageCast);
  });
});
