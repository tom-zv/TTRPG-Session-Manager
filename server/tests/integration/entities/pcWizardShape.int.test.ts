import { describe, expect, test } from "vitest";
import { wizardCast } from "shared/domain/encounters/dnd5e/pcWizard/cast.js";
import type { WizardLiveCommand } from "shared/DTO/pcSheets/wizard.js";
import { dnd5ePool } from "src/db.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { readPcSheetRow, storePcBinding } from "src/api/pcSheets/pcSheetModel.js";
import { forgetPcAuthority } from "../../fixtures/legacyPcModel.js";
import { damage } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";
import type { PcSheet, PcSpellSourceId, PcSpellView } from "shared/DTO/pcSheets/types.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { expected, hasWizard, held, sourceId, wizardBeasts, wizardWorld } from "../../support/wizard.js";

const form = (sheet: PcSheet) => sheet.play.wizards?.[0]?.form;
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
  test("Plant Growth's longer casting mode ends Shape-Shifter, removing only its own grant", async () => {
    const made = await setup();
    const sheet = await made.shift(made.sheet);
    // A second class contributes a spell whose default casting time is an Action.
    const spell: PcSpellView = { ...held(sheet, "Feather Fall"), sourceId: "druid" as PcSpellSourceId, name: "Plant Growth",
      level: 3, magic: { school: "transmutation", castingUnit: "action", damage: [] } };
    sheet.calculated.spells = [spell];
    const cast = { sourceId: spell.sourceId, spellId: spell.id, payment: { kind: "slot", poolId: "slot:3" }, castLevel: 3 } as const;
    for (const keep of [false, true]) {
      if (keep) {
        delete form(sheet)!.temporary;
        sheet.play.tempHp = sheet.vitals.tempHp = 15;
      }
      for (const long of [false, true]) {
        const result = wizardCast(sheet, undefined, { cast, change: {} }, {}, long);
        if ("ok" in result) throw new Error(JSON.stringify(result.issue));
        expect(!!result.change.play?.wizards?.[0].form).toBe(!long);
        expect(result.change.play?.tempHp).toBe(keep ? 15 : long ? 0 : 11);
      }
    }
  });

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
    expect(form(shifted)?.beast).not.toHaveProperty("id");
    expect(form(shifted)?.beast.actions?.[0].name).toMatch(/Bite/);
    const reverted = await made.play(shifted, { kind: "endShape" });
    expect(reverted.vitals.tempHp).toBe(0);
    expect(reverted.calculated.abilities).toEqual(sheet.calculated.abilities);
  });

  test("Keep, a later replacement with equal HP and partial damage never cause another source's Temporary HP to expire", async () => {
    const made = await setup();
    let sheet = await made.shift(await made.run(made.sheet, grant(made.sheet, 16)), true);
    expect(form(sheet)?.temporary).toBeUndefined();
    expect(sheet.vitals.tempHp).toBe(16);
    sheet = await made.run(sheet, { kind: "damage", amount: 4 });
    expect(form(sheet)?.saves).toEqual([10]);
    sheet = await made.play(sheet, { kind: "maintainShape" });
    expect(form(sheet)?.saves).toBeUndefined();
    sheet = await made.play(sheet, { kind: "endShape" });
    expect(sheet.vitals.tempHp).toBe(12);
    sheet = await made.shift(await made.rest(sheet, "long"));
    expect(form(sheet)?.temporary).toBe(true);
    sheet = await made.run(sheet, grant(sheet, 11));
    expect(form(await made.read())?.temporary).toBeUndefined();
    sheet = await made.run(sheet, { kind: "damage", amount: 5 });
    sheet = await made.play(sheet, { kind: "endShape" });
    expect(sheet.vitals.tempHp).toBe(6);
  });

  test("zero ends the form even after replacement, a failed save or Incapacitated removes only an outstanding grant", async () => {
    const made = await setup();
    let sheet = await made.shift(made.sheet);
    sheet = await made.run(sheet, grant(sheet, 4));
    sheet = await made.run(sheet, { kind: "damage", amount: 4 });
    expect([form(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
    sheet = await made.rest(sheet, "long");
    sheet = await made.run(sheet, change(sheet, made.beasts["Giant Ape"]));
    sheet = await made.run(sheet, { kind: "damage", amount: 49 });
    expect(form(sheet)?.saves).toEqual([24]);
    sheet = await made.run(sheet, { kind: "damage", amount: 26 });
    sheet = await made.run(sheet, { kind: "damage", amount: 5 });
    expect(form(await made.read())?.saves).toEqual([24, 13, 10]);
    sheet = await made.play(sheet, { kind: "maintainShape" });
    expect(form(sheet)?.saves).toEqual([13, 10]);
    sheet = await made.play(sheet, { kind: "endShape" });
    expect(sheet.vitals.tempHp).toBe(0);
    sheet = await made.shift(await made.rest(sheet, "long"));
    sheet = await made.run(sheet, { kind: "setConditions", conditions: [{ id: "stun", name: "Stunned" }], expected: { play: sheet.revisions.play } });
    expect([form(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
  });

  test("only a legal Transmutation can take over Concentration, and a Short Rest expires the form", async () => {
    const made = await setup();
    let sheet = await made.shift(made.sheet);
    await made.command({ kind: "cast", sourceId, expected: expected(sheet), spellId: held(sheet, "Stoneskin").id,
      payment: { kind: "slot", poolId: "slot:4" } }).expect(409);
    sheet = await made.cast(sheet, "Feather Fall", 1);
    expect(form(sheet)?.beast.name).toBe("Wolf");
    sheet = await made.cast(sheet, "Alter Self", 2);
    expect([form(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
    sheet = await made.shift(await made.rest(sheet, "long"));
    sheet = await made.rest(sheet, "short");
    expect([form(sheet), sheet.vitals.tempHp]).toEqual([undefined, 0]);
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

  test("Undo at the acquisition level releases only this spell's grant", async () => {
    const made = await setup();
    await made.shift(made.sheet);
    const undone = await made.undo(10, [made.wizard, made.subclass!]);
    expect([form(undone), undone.vitals.tempHp, undone.wizardBeasts]).toEqual([undefined, 0, undefined]);
  });
});

const release = (sheet: PcSheet): WizardLiveCommand => ({
  kind: "wizard", classId: ID, action: { kind: "endShape" }, expected: expected(sheet),
});
const shapeStatus = (sheet: PcSheet) => [form(sheet)?.beast.name ?? null, sheet.vitals.tempHp,
  sheet.calculated.pools.find(pool => pool.label === "Shape-Shifter")?.current,
  sheet.calculated.pools.find(pool => pool.id === "slot:4")?.current];

describe.skipIf(!hasWizard)("Shape-Shifter on the player's bound combatant", () => {
  test("one live payment, private replay and reversible loss of Concentration on a hit", async () => {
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
    expect(await apply(request)).toMatchObject({ success: false });
    await correct();
    expect(shapeStatus(await app.read())).toEqual([null, 0, 1, 3]);
    expect(board.state.entityStates[0].isConcentrating).toBe(false);
    await correct();
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 11, 0, 2]);
    await board.send(damage(0, 5));
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 6, 0, 2]);
    const [check] = board.state.effects!.pending;
    expect(check.reason).toBe("concentration");
    await board.send({ type: "effect", values: { type: "resolve", resolutions: [
      { pendingId: check.id, revision: check.revision, outcome: "failure" },
    ] } });
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
    await correct(true);
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 6, 0, 2]);
    expect(board.state.effects!.pending[0].id).toBe(check.id);
    await correct(true);
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
  });

  test("a positive GM correction preserves ownership, an equal new grant releases it and zero always ends the spell", async () => {
    const app = await setup();
    await app.run(app.sheet, grant(app.sheet, 15));
    const { apply, correct, board } = await wizardEncounter(app);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    await board.send({ type: "setTempHp", values: { targetId: 0, tempHp: 7, correction: true } });
    expect(form(await app.read())?.temporary).toBe(true);
    const fresh = { type: "setTempHp", values: { targetId: 0, tempHp: 7 } } as const;
    await board.send(fresh);
    expect(form(await app.read())?.temporary).toBeUndefined();
    await correct(true);
    expect(form(await app.read())?.temporary).toBe(true);
    await correct(true);
    expect(await apply(release(await app.read()))).toEqual({ success: true });
    expect(shapeStatus(await app.read())).toEqual([null, 7, 0, 2]);
    await correct();
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 7, 0, 2]);
    await board.send(damage(0, 7));
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
    expect(board.state.entityStates[0].isConcentrating).toBe(false);
    await correct(true);
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 7, 0, 2]);
  });

  test("the board pays a second concentrating Transmutation once and ends the original effect", async () => {
    const app = await setup();
    const { apply, correct, board } = await wizardEncounter(app);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    const sheet = await app.read();
    const spell = sheet.calculated.spells.find(row => row.name === "Alter Self" && row.prepared)!;
    const cast = { kind: "cast", sourceId, spellId: spell.id, payment: { kind: "slot", poolId: "slot:2" }, expected: expected(sheet) } as const;
    await app.command(cast).expect(409);
    expect(await apply(cast)).toEqual({ success: true });
    expect(board.state.effects!.applications).toHaveLength(0);
    const ended = await app.read();
    expect(shapeStatus(ended)).toEqual([null, 0, 0, 2]);
    expect(ended.play.spent["slot:2"]).toBe(1);
    await correct();
    const restored = await app.read();
    expect(shapeStatus(restored)).toEqual(["Wolf", 11, 0, 2]);
    expect(restored.play.spent["slot:2"]).toBeUndefined();
  });

  test.each(["event", "archive"])("a missing bound copy releases only live form ownership on %s", async via => {
    const app = await setup();
    await app.run(app.sheet, grant(app.sheet, 8));
    const { apply, encounterId, board } = await wizardEncounter(app);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 11, 0, 2]);
    const row = await readPcSheetRow(dnd5ePool, app.id);
    expect(row.play?.tempHp).toBe(8);
    await storePcBinding(dnd5ePool, app.id, { encounterId, instanceId: 99 }, row.playRevision);
    if (via === "archive") {
      await campaignService.archiveCampaign(app.campaign.id);
      await campaignService.restoreCampaign(app.campaign.id);
    } else {
      await board.send(damage(0, 1));
    }
    const released = await readPcSheetRow(dnd5ePool, app.id);
    expect(released.binding).toBeNull();
    expect(released.playRevision).toBe(row.playRevision + 1);
    const offBoard = await app.read();
    expect(shapeStatus(offBoard)).toEqual(["Wolf", 8, 0, 2]);
    expect(form(offBoard)?.temporary).toBeUndefined();
    expect(form(offBoard)?.board).toBeUndefined();
    expect((await app.play(offBoard, { kind: "endShape" })).vitals.tempHp).toBe(8);
  });

  test("adopting a legacy running board keeps the first cast, its payment and its correction together", async () => {
    const app = await setup();
    await app.shift(app.sheet);
    const { apply, correct, encounterId, board } = await wizardEncounter(app);
    await forgetPcAuthority(dnd5ePool, app.id);
    const before = await app.read();
    expect(before.context.authority.kind).toBe("live");
    const spell = before.calculated.spells.find(row => row.name === "Alter Self" && row.prepared)!;
    const request = { kind: "cast", sourceId, spellId: spell.id, payment: { kind: "slot", poolId: "slot:2" },
      expected: expected(before) } as const;
    expect(await apply(request)).toEqual({ success: true });
    const paid = await readPcSheetRow(dnd5ePool, app.id);
    expect(paid.binding).toEqual({ encounterId, instanceId: 0 });
    expect(paid.playRevision).toBe(before.revisions.play + 1);
    expect(paid.play?.spent["slot:2"]).toBe(1);
    expect(paid.play?.wizards?.[0].form).toBeUndefined();
    expect(shapeStatus(await app.read())).toEqual([null, 0, 0, 2]);
    expect(await apply(request)).toMatchObject({ success: false });
    expect((await readPcSheetRow(dnd5ePool, app.id)).playRevision).toBe(paid.playRevision);
    await correct();
    const restored = await app.read();
    expect(shapeStatus(restored)).toEqual(["Wolf", 11, 0, 2]);
    expect(board.state.entityStates[0].isConcentrating).toBe(true);
    expect(restored.play.spent["slot:2"]).toBeUndefined();
    await correct();
    expect((await app.read()).play.spent["slot:2"]).toBe(1);
    expect(board.state.entityStates[0].isConcentrating).toBe(false);
  });

  test.each([true, false])("Reset never returns a first spell's temporary HP after casting again (B active %s)", async active => {
    const app = await setup();
    await app.shift(app.sheet);
    const { apply, board, encounterId } = await wizardEncounter(app);
    const end = async () => expect(await apply(release(await app.read()))).toEqual({ success: true });
    await end();
    const afterA = await app.read();
    // Shape-Shifter's modification has its own once-per-Long-Rest limit, even with a slot.
    expect(await apply(change(afterA, app.beasts["Dire Wolf"]))).toMatchObject({
      success: false, error: "No use of this Wizard benefit remains.",
    });
    const pool = afterA.calculated.pools.find(row => row.label === "Shape-Shifter")!;
    expect(pool.current).toBe(0);
    const corrected = await app.run(afterA, { kind: "restorePool", poolId: pool.id, amount: 1 });
    const opening = corrected.play.wizards?.[0]?.openingFormAt;
    expect(opening).toBeDefined();
    expect(await apply(change(corrected, app.beasts["Dire Wolf"]))).toEqual({ success: true });
    const afterB = await app.read();
    expect(form(afterB)?.at).not.toBe(opening);
    expect(form(afterB)?.beast.name).toBe("Dire Wolf");
    expect(afterB.play.wizards?.[0]?.openingFormAt).toBe(opening);
    if (!active) await end();
    await board.send(await reviewed(encounterId, "resetEncounter"));
    const fresh = await app.read();
    expect([form(fresh), fresh.vitals.tempHp, fresh.play.wizards?.[0]?.openingFormAt]).toEqual([undefined, 0, undefined]);
  });

  test("public armor follows the chosen copy alone across a hit, expiry, player Undo and a new read", async () => {
    const app = await setup();
    const { apply, correct, board, encounterId } = await wizardEncounter(app, true);
    const armor = async () => (await asToken(app.http.get("/api/dnd5e/encounters/" + encounterId + "/roster-armor"),
      app.owner.token).query({ campaignId: app.campaign.id }).expect(200)).body.armor;
    expect(await armor()).toEqual([]);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    const current = await app.read();
    const shown = [{ instanceId: 0, ac: current.calculated.ac.total }];
    expect(await armor()).toEqual(shown);
    await board.send(damage(0, 2));
    expect(await armor()).toEqual(shown);
    expect(await apply(release(await app.read()))).toEqual({ success: true });
    expect(await armor()).toEqual([]);
    await correct();
    expect(await armor()).toEqual(shown);
    expect((await app.read()).vitals.tempHp).toBe(9);
  });

  test("a form made on the board cannot consume the character's untouched saved balance on Reset", async () => {
    const app = await setup();
    await app.run(app.sheet, grant(app.sheet, 15));
    const { apply, board, encounterId } = await wizardEncounter(app);
    expect(await apply(change(await app.read(), app.beasts.Wolf))).toEqual({ success: true });
    expect(shapeStatus(await app.read())).toEqual(["Wolf", 11, 0, 2]);
    await board.send(await reviewed(encounterId, "resetEncounter"));
    const sheet = await app.read();
    expect(shapeStatus(sheet)).toEqual(["Wolf", 15, 0, 2]);
    expect(form(sheet)?.temporary).toBeUndefined();
    expect((await app.play(sheet, { kind: "endShape" })).vitals.tempHp).toBe(15);
  });

  test("a carried form gains a board Concentration check, while End returns surviving HP to the sheet", async () => {
    const app = await setup();
    const prepared = await app.run(app.sheet, grant(app.sheet, 15));
    await app.shift(prepared, true);
    const { board, encounterId } = await wizardEncounter(app);
    expect(board.state.entityStates[0].isConcentrating).toBe(true);
    await board.send(damage(0, 3));
    expect(board.state.effects!.pending).toHaveLength(1);
    await board.send(await reviewed(encounterId, "endCombat"));
    const sheet = await app.read();
    expect(shapeStatus(sheet)).toEqual(["Wolf", 12, 0, 2]);
    expect(form(sheet)?.board).toBeUndefined();
    expect(form(sheet)?.saves).toEqual([10]);
    expect((await app.play(sheet, { kind: "endShape" })).vitals.tempHp).toBe(12);
  });
});
