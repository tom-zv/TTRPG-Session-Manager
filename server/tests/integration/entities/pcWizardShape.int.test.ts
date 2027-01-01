import type { EncounterNumbers } from "shared/DTO/encounterNumbers.js";
import { describe, expect, test } from "vitest";
import { wizardEncounter } from "../../support/wizardEncounter.js";
import { activeWizardForm } from "shared/domain/encounters/dnd5e/pcWizard/shape.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import { damage } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { expected, hasWizard, held, sourceId, wizardBeasts, wizardWorld } from "../../support/wizard.js";

const worn = (sheet: PcSheet) => activeWizardForm(sheet.build, sheet.play);
const change = (sheet: PcSheet, beastId: number, keepTemp = false): Extract<WizardLiveCommand, { kind: "cast" }> => ({
  kind: "cast", sourceId, spellId: sheet.calculated.spells.find(row => row.name === "Polymorph" && row.freeUsePoolId)!.id,
  payment: { kind: "slot", poolId: "slot:4" }, expected: expected(sheet),
  wizard: { classId: ID, shape: { beastId, ...(keepTemp && { keepTemp: true }) } },
});
const grant = (sheet: PcSheet, hp: number) => ({ kind: "setTempHp", hp, expected: { play: sheet.revisions.play } });

async function setup() {
  const made = await wizardWorld(["Polymorph", "Alter Self", "Feather Fall", "Stoneskin"], ["Transmuter", "AU"]);
  const beasts = await wizardBeasts();
  const start = await made.start(10, ["Feather Fall"]);
  const written = await made.book(start, { kind: "copy", spellId: made.ids.Stoneskin, from: "book", payment: "paid" });
  const sheet = await made.prepare(written, "Feather Fall", "Stoneskin");
  const shift = (from: PcSheet, keep = false) => made.run(from, change(from, beasts.Wolf, keep));
  return { ...made, beasts, sheet, shift };
}

describe.skipIf(!hasWizard)("AU Shape-Shifter with the revised Polymorph errata", () => {
  test("rechecks player-visible XMM Beasts at cast and keeps the original mental stats, proficiencies, HP and entity", async () => {
    const made = await setup();
    const { sheet, beasts } = made;
    expect(sheet.wizardBeasts?.map(row => row.name)).toEqual(["Dire Wolf", "Giant Ape", "Wolf"]);
    await asToken(made.http.put("/api/dnd5e/entities/" + beasts["Dire Wolf"] + "/visibility"), made.gm.token)
      .send({ scope: "library", hidden: true }).expect(200);
    for (const name of ["Dire Wolf", "Goblin Warrior", "Swarm of Rats"]) {
      await made.command(change(sheet, beasts[name])).expect(409);
    }
    await made.shift(sheet);
    const shifted = await made.read();
    expect(shifted.wizardBeasts?.map(row => row.name)).toEqual(["Giant Ape", "Wolf"]);
    const { abilities, ac, speeds, skills } = shifted.calculated;
    expect([ac.total, speeds.walk, skills.stealth.total]).toEqual([12, 40, 4]);
    expect([abilities.str.score, abilities.dex.score, abilities.con.score]).toEqual([14, 15, 12]);
    for (const score of ["int", "wis", "cha"] as const) expect(abilities[score]).toEqual(sheet.calculated.abilities[score]);
    expect(shifted.entity).toEqual(sheet.entity);
    expect(shifted.vitals).toMatchObject({ tempHp: 11, currentHp: sheet.vitals.currentHp });
    expect(worn(shifted)?.beast).not.toHaveProperty("id");
    expect(worn(shifted)?.beast.actions?.[0].name).toMatch(/Bite/);
    const reverted = await made.play(shifted, { kind: "endShape" });
    expect(reverted.vitals.tempHp).toBe(0);
    expect(reverted.calculated.abilities).toEqual(sheet.calculated.abilities);
  });

  test("keeping other temporary HP still lasts only as long as the form, which a rest, zero or Incapacitated ends", async () => {
    const made = await setup();
    let sheet = await made.shift(await made.run(made.sheet, grant(made.sheet, 16)), true);
    expect([worn(sheet)?.beast.name, sheet.vitals.tempHp]).toEqual(["Wolf", 16]);
    await made.command({ kind: "cast", sourceId, expected: expected(sheet), spellId: held(sheet, "Stoneskin").id,
      payment: { kind: "slot", poolId: "slot:4" } }).expect(409);
    sheet = await made.cast(sheet, "Feather Fall", 1);
    sheet = await made.run(sheet, { kind: "damage", amount: 4 });
    expect([worn(sheet)?.beast.name, sheet.vitals.tempHp]).toEqual(["Wolf", 12]);
    sheet = await made.play(sheet, { kind: "endShape" });
    expect([worn(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
    await made.refuse(sheet, { kind: "endShape" });
    sheet = await made.shift(await made.rest(sheet, "long"));
    sheet = await made.run(sheet, { kind: "damage", amount: 11 });
    expect([worn(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
    sheet = await made.shift(await made.rest(sheet, "long"));
    sheet = await made.run(sheet, { kind: "setConditions", conditions: [{ id: "stun", name: "Stunned" }], expected: { play: sheet.revisions.play } });
    expect([worn(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
    sheet = await made.run(sheet, { kind: "setConditions", conditions: [], expected: { play: sheet.revisions.play } });
    sheet = await made.shift(await made.rest(sheet, "long"));
    sheet = await made.rest(sheet, "short");
    expect([sheet.play.wizards?.[0]?.form, sheet.vitals.tempHp]).toEqual([undefined, 0]);
  });

  test("a carried stone melds with other gear and works again after transforming back", async () => {
    const made = await setup();
    let sheet = await made.play(await made.rest(made.sheet, "long"), { kind: "stone", benefits: ["speed", "acid"] });
    expect(sheet.calculated.saves.con.rank).toBe("proficient");
    sheet = await made.shift(sheet);
    expect(sheet.calculated.saves.con.rank).toBe("none");
    expect(sheet.calculated.defenses.resist).toEqual([]);
    expect(sheet.calculated.speeds.walk).toBe(40);
    await made.refuse(sheet, { kind: "lendStone" });
    sheet = await made.play(sheet, { kind: "endShape" });
    expect(sheet.calculated.saves.con.rank).toBe("proficient");
    expect(sheet.calculated.defenses.resist).toContainEqual(expect.objectContaining({ value: "acid" }));
  });

  test("Undo at the acquisition level ends the form", async () => {
    const made = await setup();
    await made.shift(made.sheet);
    const undone = await made.undo(10, [made.wizard, made.subclass!]);
    expect([worn(undone), undone.vitals.tempHp, undone.wizardBeasts]).toEqual([undefined, 0, undefined]);
  });
});

const release = (sheet: PcSheet): WizardLiveCommand => ({
  kind: "wizard", classId: ID, action: { kind: "endShape" }, expected: expected(sheet),
});
const shapeStatus = (sheet: PcSheet) => [worn(sheet)?.beast.name ?? null, sheet.vitals.tempHp,
  sheet.calculated.pools.find(pool => pool.label === "Shape-Shifter")?.current,
  sheet.calculated.pools.find(pool => pool.id === "slot:4")?.current];

describe.skipIf(!hasWizard)("Shape-Shifter on the player's bound combatant", () => {
  test("one live payment, private replay and a form that a hit ends and Undo brings back", async () => {
    const app = await setup();
    const { apply, correct, board, stored } = await wizardEncounter(app, true);
    const initial = await app.read();
    const request = change(initial, app.beasts.Wolf);
    await app.command(request).expect(409);
    expect(await apply(request, 1)).toMatchObject({ success: false });
    expect(await apply(request, 0, (await stored()).version - 1)).toMatchObject({ success: false });
    expect((await app.read()).revisions).toEqual(initial.revisions);
    expect(await apply(request)).toEqual({ success: true });
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 11, 0, 2]);
    expect(board.state.entityStates[0].isConcentrating).toBe(true);
    expect(board.state.entityStates[1].tempHp ?? 0).toBe(0);
    expect(board.state.effects?.applications[0].snapshot.name).toBe("Polymorph");
    expect(board.state.effects?.applications[0].active?.rules.effect).toMatchObject({ endsWithoutTempHp: true });
    expect(await apply(request)).toMatchObject({ success: false });
    await correct();
    expect(shapeStatus(await app.read())).toEqual([null, 0, 1, 3]);
    expect(board.state.entityStates[0].isConcentrating).toBe(false);
    await correct();
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 11, 0, 2]);
    await board.send(damage(0, 5));
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 6, 0, 2]);
    await board.send(damage(0, 6));
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
    await correct(true);
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 6, 0, 2]);
    await correct(true);
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
    await correct(true);
    // Incapacitated is the same way out: the form and its temporary HP go together, and come back together.
    await board.send({ type: "effect", values: { type: "apply", source: "manual", targets: [{ instanceId: 0 }],
      preset: { name: "Dazed", conditions: [{ name: "incapacitated" }] } } });
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
    expect(board.state.entityStates[0].tempHp).toBe(0);
    expect([board.state.effects?.applications.map(row => row.snapshot.name), board.state.effects?.followUps]).toEqual([["Dazed"], undefined]);
    await correct(true);
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 6, 0, 2]);
    expect(board.state.entityStates[0].tempHp).toBe(6);
  });

  test("public armor follows the chosen copy alone across a hit, expiry, player Undo and a new read", async () => {
    const app = await setup();
    const { apply, correct, board, encounterId } = await wizardEncounter(app, true);
    const armor = async () => ((await asToken(app.http.get("/api/dnd5e/encounters/" + encounterId + "/numbers"),
      app.owner.token).query({ campaignId: app.campaign.id }).expect(200)).body as EncounterNumbers).members.map(row => [row.instanceId, row.ac, row.card?.base.source]);
    const made = async () => { const { total, base } = (await app.read()).calculated.ac.card; return [total, base.source]; };
    const own = await made();
    const unchanged = [[0, ...own], [1, ...own]];
    expect(await armor()).toEqual(unchanged);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    const wolf = await made();
    expect(wolf).not.toEqual(own);
    const shown = [[0, ...wolf], [1, ...own]];
    expect(await armor()).toEqual(shown);
    await board.send(damage(0, 2));
    expect(await armor()).toEqual(shown);
    expect(await apply(release(await app.read()))).toEqual({ success: true });
    expect(await armor()).toEqual(unchanged);
    await correct();
    expect(await armor()).toEqual(shown);
    expect((await app.read()).vitals.tempHp).toBe(9);
  });

  test.each(["resetEncounter", "endCombat"] as const)("%s after leaving the form in the fight leaves the saved HP and the paid use", async via => {
    const app = await setup();
    const { apply, board, encounterId } = await wizardEncounter(app);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    expect(await apply(release(await app.read()))).toEqual({ success: true });
    expect(board.state.entityStates[0].isConcentrating).toBe(false);
    await board.send(await reviewed(encounterId, via));
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
  });

  test("Reset ends a form whose temporary HP belonged to the fight", async () => {
    const app = await setup();
    const { apply, board, encounterId } = await wizardEncounter(app);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    await board.send(await reviewed(encounterId, "resetEncounter"));
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
  });
});
