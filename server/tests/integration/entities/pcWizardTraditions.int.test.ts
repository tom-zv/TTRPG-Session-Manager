import { describe, expect, test } from "vitest";
import { withTransaction, dnd5ePool } from "src/db.js";
import { readPcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { damage } from "../../fixtures/encounters.js";
import { reviewed } from "../../fixtures/lifecycle.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";
import { payForReaction } from "src/api/pcSheets/pcReactionUse.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { castOptionsOf } from "shared/domain/encounters/dnd5e/useAction/castOptions.js";
import { concentrationWarning } from "shared/domain/encounters/dnd5e/pcConcentration.js";
import { wardPool, wizardPool, type WizardCounter } from "shared/domain/encounters/dnd5e/pcWizard/pools.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { expected, hasWizard, held, sourceId, wizardBeasts, wizardWorld } from "../../support/wizard.js";

const remaining = (sheet: PcSheet, key: WizardCounter) => wizardPool(sheet, sheet.build.classes[0], key)?.current;
const spend = (made: Awaited<ReturnType<typeof wizardWorld>>, sheet: PcSheet, key: WizardCounter) => made.run(sheet, {
  kind: "spendPool", poolId: wizardPool(sheet, sheet.build.classes[0], key)!.id, amount: 1,
});
const ward = (sheet: PcSheet) => wardPool(sheet, sheet.build.classes[0])?.current;
const record = (sheet: PcSheet) => sheet.play.wizards?.[0];
const defenses = ({ calculated }: PcSheet) => [calculated.ac.total, calculated.saves.wis.derived];
const recovery = { kind: "rest", rest: { kind: "short", completed: true, arcaneRecovery: {
  classId: ID, slots: [{ poolId: "slot:1", amount: 1 }],
} } };

describe.skipIf(!hasWizard)("the revised Wizard traditions through the authenticated sheet", () => {
  test("ward absorbs before temporary HP, remains at zero and an abjuration recharges it", async () => {
    const made = await wizardWorld(["Shield", "Alarm", "Counterspell", "Dispel Magic"], ["Abjurer", "XPHB"]);
    let sheet = await made.prepare(await made.start(10, ["Shield", "Alarm"]), "Shield");
    expect(remaining(sheet, "ward")).toBe(1);
    sheet = await made.cast(sheet, "Shield", 1, { createWard: true });
    expect(ward(sheet)).toBe(23);
    sheet = await made.run(sheet, { kind: "setTempHp", hp: 4, expected: { play: sheet.revisions.play } });
    sheet = await made.run(sheet, { kind: "damage", amount: 25 });
    expect([ward(sheet), sheet.vitals.tempHp, sheet.vitals.currentHp]).toEqual([0, 2, sheet.vitals.fullHp]);
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: held(sheet, "Alarm").id, payment: { kind: "ritual" } });
    expect(ward(sheet)).toBe(0);
    sheet = await made.cast(sheet, "Counterspell", 4);
    expect(ward(sheet)).toBe(8);
    sheet = await made.run(sheet, { kind: "spendPool", poolId: wardPool(sheet, sheet.build.classes[0])!.id, amount: 6 });
    sheet = await made.play(sheet, { kind: "fuelWard", slot: "slot:2" });
    expect([ward(sheet), remaining(sheet, "ward"), sheet.play.spent["slot:2"]]).toEqual([6, 0, 1]);
    sheet = await made.rest(sheet, "short");
    expect(ward(sheet)).toBe(6);
    sheet = await made.rest(sheet, "long");
    expect([ward(sheet), remaining(sheet, "ward")]).toEqual([undefined, 1]);
    await made.refuse(sheet, { kind: "fuelWard", slot: "slot:1" });
  });

  test("a named Shield reaction records both changes for Undo but charges only the slot", async () => {
    const made = await wizardWorld(["Shield"], ["Abjurer", "XPHB"]);
    let sheet = await made.prepare(await made.start(6, ["Shield"]), "Shield");
    sheet = await made.cast(sheet, "Shield", 1, { createWard: true });
    sheet = await made.run(sheet, { kind: "damage", amount: 5 });
    expect(ward(sheet)).toBe(10);
    const { send, correct } = await wizardEncounter(made);
    sheet = await made.read();
    const request = {
      key: "spell:" + sourceId + ":" + held(sheet, "Shield").id,
      payment: { kind: "slot", poolId: "slot:1" }, override: false, expected: { ...expected(sheet), reaction: { start: 1, count: 0 } },
    } as const;
    const paid = await withTransaction(dnd5ePool, async connection => payForReaction(connection, {
      userId: made.owner.user.id, campaignId: made.campaign.id, isGm: false,
    }, made.id, request, await readPcSheetRow(connection, made.id, true)));
    expect(paid.use.costs).toEqual([{ kind: "slot", label: "level 1 slot", amount: 1 }]);
    expect(paid.pools).toEqual(expect.arrayContaining([
      expect.objectContaining({ poolId: "slot:1", after: expect.objectContaining({ spent: 2 }) }),
      expect.objectContaining({ label: "Arcane Ward HP", before: expect.objectContaining({ spent: 5 }), after: expect.objectContaining({ spent: 3 }) }),
    ]));
    expect(ward(await made.read())).toBe(10);
    expect(await send([{ type: "useReaction", values: { targetId: 0, ...request } }])).toEqual({ success: true });
    expect(ward(await made.read())).toBe(12);
    await correct();
    expect(ward(await made.read())).toBe(10);
    await correct();
    expect(ward(await made.read())).toBe(12);
  });

  test("Greater Portent records three independent d20s, and Expert Divination recovers a lower slot", async () => {
    const made = await wizardWorld(["Detect Magic"], ["Diviner", "XPHB"]);
    let sheet = await made.prepare(await made.start(14, ["Detect Magic"]), "Detect Magic");
    sheet = await made.rest(sheet, "long");
    expect(record(sheet)?.portent).toHaveLength(3);
    sheet = await made.play(sheet, { kind: "recordPortent", rolls: [9, 2, 19] });
    sheet = await made.play(sheet, { kind: "portent", index: 1 });
    expect(record(sheet)?.portent).toEqual([9, 19, 2]);
    expect(remaining(sheet, "portent")).toBe(2);
    await made.refuse(sheet, { kind: "portent", index: 2 });
    sheet = await spend(made, sheet, "thirdEye");
    sheet = await made.cast(sheet, "Detect Magic", 1);
    sheet = await made.cast(sheet, "Detect Magic", 3, { restore: "slot:1" });
    expect(sheet.play.spent["slot:1"]).toBeUndefined();
    expect(sheet.play.spent["slot:3"]).toBe(1);
    sheet = await made.rest(sheet, "short");
    expect([remaining(sheet, "thirdEye"), remaining(sheet, "portent")]).toEqual([1, 2]);
    const undone = await made.undo(3, [made.wizard, made.subclass!]);
    expect(record(undone)?.portent).toBeUndefined();
    await made.refuse(undone, { kind: "portent", index: 0 });
  });

  test("Arcane Recovery restores exactly one Bladesong", async () => {
    const made = await wizardWorld(["Shield"], ["Bladesinger", "FRHoF"]);
    let sheet = await made.prepare(await made.start(10, ["Shield"]), "Shield");
    sheet = await made.cast(await spend(made, await spend(made, sheet, "bladesong"), "bladesong"), "Shield", 1);
    expect(remaining(sheet, "bladesong")).toBe(1);
    sheet = await made.run(sheet, recovery);
    expect(remaining(sheet, "bladesong")).toBe(2);
  });

  test("Illusory Self restores from a level 2+ slot and both phantasmal summons have independent allowances", async () => {
    const made = await wizardWorld(["Minor Illusion", "Summon Beast", "Summon Fey"], ["Illusionist", "XPHB"]);
    let sheet = await made.start(10);
    const free = (name: string) => {
      const spell = sheet.calculated.spells.find(row => row.name === name && row.freeUsePoolId)!;
      return { kind: "cast", sourceId, spellId: spell.id, payment: { kind: "freeUse", poolId: spell.freeUsePoolId } };
    };
    sheet = await made.run(sheet, free("Summon Beast"));
    await made.command({ expected: expected(sheet), ...free("Summon Beast") }).expect(409);
    sheet = await made.run(sheet, free("Summon Fey"));
    sheet = await spend(made, sheet, "illusorySelf");
    await made.refuse(sheet, { kind: "recharge", feature: "illusorySelf", slot: "slot:1" });
    sheet = await made.play(sheet, { kind: "recharge", feature: "illusorySelf", slot: "slot:2" });
    expect([remaining(sheet, "illusorySelf"), sheet.play.spent["slot:2"]]).toEqual([1, 1]);
  });

  test("Conjurer pays the right minimum for each recharge and cannot split a non-spirit", async () => {
    const made = await wizardWorld(["Summon Fey", "Grease"], ["Conjurer", "AU"]);
    let sheet = await made.start(14, ["Grease"]);
    sheet = await made.book(sheet, { kind: "copy", spellId: made.ids["Summon Fey"], from: "book", payment: "paid" });
    sheet = await made.prepare(sheet, "Summon Fey", "Grease");
    sheet = await spend(made, sheet, "teleport");
    await made.refuse(sheet, { kind: "recharge", feature: "teleport", slot: "slot:2" });
    sheet = await made.play(sheet, { kind: "recharge", feature: "teleport", slot: "slot:3" });
    expect(remaining(sheet, "teleport")).toBe(3);
    await made.command({ kind: "cast", expected: expected(sheet), sourceId, spellId: held(sheet, "Grease").id,
      payment: { kind: "slot", poolId: "slot:1" }, wizard: { classId: ID, splinter: true } }).expect(409);
    sheet = await made.cast(sheet, "Summon Fey", 3, { splinter: true });
    expect(remaining(sheet, "splinter")).toBe(0);
    await made.refuse(sheet, { kind: "recharge", feature: "splinter", slot: "slot:4" });
    sheet = await made.play(sheet, { kind: "recharge", feature: "splinter", slot: "slot:5" });
    expect(remaining(sheet, "splinter")).toBe(1);
  });

  test("Enchanter pays for an additional creature and regains a spent reaction on a slotted Enchantment", async () => {
    const made = await wizardWorld(["Charm Person", "Shield", "Web"], ["Enchanter", "AU"]);
    let sheet = await made.prepare(await made.start(18, ["Charm Person", "Shield"]), "Shield");
    sheet = await made.book(sheet, { kind: "copy", from: "book", spellId: made.ids.Web, payment: "paid" });
    sheet = await made.take("Spell Mastery", [made.pick("spell-mastery-1", "Charm Person"), made.pick("spell-mastery-2", "Web")]);
    sheet = await spend(made, sheet, "charm");
    sheet = await made.cast(sheet, "Charm Person", 0);
    expect(remaining(sheet, "charm")).toBe(0);
    sheet = await made.cast(sheet, "Shield", 1);
    expect(remaining(sheet, "charm")).toBe(0);
    const charm = sheet.calculated.spells.find(row => row.name === "Charm Person" && row.prepared)!;
    const [split] = castOptionsOf(sheet, charm, 1).filter(row => row.pick.use === "split");
    expect(split).toBeDefined();
    // Old WizardCasting switch is gone; non-slot cast refuses Split Enchantment.
    await made.command({ kind: "cast", expected: expected(sheet), sourceId, spellId: charm.id,
      payment: { kind: "slot", poolId: "slot:1" }, wizard: { classId: ID, split: true } }).expect(400);
    await made.command({ kind: "cast", expected: expected(sheet), sourceId, spellId: charm.id,
      payment: { kind: "atWill" }, options: [split.pick] }).expect(409);
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: charm.id,
      payment: { kind: "slot", poolId: "slot:1" }, options: [split.pick] });
    expect([sheet.play.spent["slot:1"], remaining(sheet, "charm"), remaining(sheet, "split")]).toEqual([2, 1, 2]);
    // Exhausting Split Enchantment refuses the next tick with nothing paid.
    sheet = await spend(made, await spend(made, sheet, "split"), "split");
    expect(remaining(sheet, "split")).toBe(0);
    await made.command({ kind: "cast", expected: expected(sheet), sourceId, spellId: charm.id,
      payment: { kind: "slot", poolId: "slot:1" }, options: [split.pick] }).expect(409);
    expect([sheet.play.spent["slot:1"], remaining(sheet, "split")]).toEqual([2, 0]);
  });

  test("Necromancer loses a level of exhaustion with Arcane Recovery and raises more dead for free", async () => {
    const made = await wizardWorld(["Find Familiar", "Animate Dead", "Shield"], ["Necromancer", "AU"]);
    let sheet = await made.prepare(await made.start(14, ["Shield"]), "Shield");
    sheet = await made.cast(sheet, "Shield", 1);
    sheet = await made.run(sheet, { kind: "setExhaustion", level: 2, expected: { play: sheet.revisions.play } });
    sheet = await made.run(sheet, recovery);
    expect(sheet.play.exhaustion).toBe(1);
    const animate = sheet.calculated.spells.find(row => row.name === "Animate Dead" && row.freeUsePoolId)!;
    const [thralls] = castOptionsOf(sheet, animate, 3).filter(row => row.pick.use === "thralls");
    expect(thralls).toBeDefined();
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: animate.id, payment: { kind: "freeUse", poolId: animate.freeUsePoolId },
      options: [thralls.pick] });
    expect(sheet.play.spent[animate.freeUsePoolId!]).toBe(1);
  });

  test("the stone follows the bearer, a slotted change, the level 7 preservation cost, crumbling and re-creation", async () => {
    const made = await wizardWorld(["Alter Self", "Polymorph"], ["Transmuter", "AU"]);
    let sheet = await made.start(14);
    const heldBenefits = () => [sheet.calculated.saves.con.rank, sheet.calculated.speeds.walk, sheet.entity.senses];
    const normal = heldBenefits();
    await made.refuse(sheet, { kind: "stone", benefits: ["speed"] });
    sheet = await made.rest(sheet, "long");
    await made.refuse(sheet, { kind: "stone", benefits: ["speed", "speed"] });
    sheet = await made.play(sheet, { kind: "stone", benefits: ["speed", "darkvision"] });
    expect(heldBenefits()).toEqual(["proficient", 40, ["darkvision 60 ft."]]);
    sheet = await made.play(sheet, { kind: "lendStone" });
    expect(heldBenefits()).toEqual(normal);
    await made.refuse(sheet, { kind: "masterStone", effect: "life" });
    sheet = await made.play(await made.read(), { kind: "takeStone" });
    expect(heldBenefits()).toEqual(["proficient", 40, ["darkvision 60 ft."]]);
    sheet = await made.cast(sheet, "Alter Self", 2);
    sheet = await made.play(sheet, { kind: "stone", benefits: ["mighty-build", "tremorsense"] });
    expect(heldBenefits()).toEqual(["proficient", 30, ["tremorsense 30 ft."]]);
    await made.refuse(sheet, { kind: "masterStone", slot: "slot:6", effect: "youth" });
    sheet = await made.play(sheet, { kind: "masterStone", slot: "slot:7", effect: "youth" });
    expect(sheet.play.spent["slot:7"]).toBe(1);
    sheet = await made.play(sheet, { kind: "masterStone", effect: "panacea" });
    sheet = await made.read();
    expect(heldBenefits()).toEqual(normal);
    await made.refuse(sheet, { kind: "masterStone", effect: "life" });
    sheet = await made.rest(sheet, "long");
    sheet = await made.play(sheet, { kind: "stone", benefits: ["acid", "fire"] });
    expect((sheet.entity.resistances ?? []).map(row => row.damageType).sort()).toEqual(["acid", "fire"]);
    await made.replaceInventory([{ name: "Chain Shirt", quantity: 1, category: "medium armor", equipped: true }]);
    await made.refuse(sheet, { kind: "masterStone", effect: "life" });
    await made.refuse(sheet, { kind: "masterStone", slot: "slot:7", effect: "life" });
    expect((await made.read()).play).toEqual(sheet.play);
    await made.replaceInventory([]);
    sheet = await made.play(sheet, { kind: "masterStone", effect: "life" });
    expect(record(sheet)?.crumbled).toBe(true);
    expect((sheet.entity.resistances ?? []).map(row => row.damageType).sort()).toEqual([]);
  });

  test("a stale client cannot combine two advanced stone benefits in the second answer beside Speed", async () => {
    const made = await wizardWorld(["Alter Self", "Polymorph"], ["Transmuter", "AU"]);
    const sheet = await made.start(10);
    const stone = sheet.build.features.find(row => row.name === "Transmuter's Stone")!;
    const option = await made.detail(stone.source.catalogId!);
    const answer = (name: string, key: string) => ({ key: "branch." + name, selections: [{ key, label: key }] });
    const choices = [answer("stone-benefit", "speed"), answer("stone-second-benefit", "mighty-build-tremorsense")];
    const request = made.asks(sheet, option, choices, stone.id);
    expect((await made.send([request])).status).toBe(400);
    expect((await made.read()).revisions).toEqual(sheet.revisions);
  });

  test("a Potent Stone with no extra benefit can be loaned and recovered without losing its automatic proficiency", async () => {
    const made = await wizardWorld(["Alter Self", "Polymorph"], ["Transmuter", "AU"]);
    let sheet = await made.rest(await made.start(10), "long");
    sheet = await made.play(sheet, { kind: "stone", benefits: [] });
    expect(sheet.calculated.saves.con.rank).toBe("proficient");
    sheet = await made.play(sheet, { kind: "lendStone" });
    expect(record(sheet)?.lentStone).toEqual([]);
    expect(sheet.calculated.saves.con.rank).toBe("none");
    sheet = await made.play(await made.read(), { kind: "takeStone" });
    expect(sheet.calculated.saves.con.rank).toBe("proficient");
    expect(record(sheet)?.lentStone).toBeUndefined();
  });

  test("before Potent Stone only one standard benefit is available", async () => {
    const made = await wizardWorld(["Alter Self"], ["Transmuter", "AU"]);
    let sheet = await made.rest(await made.start(9), "long");
    await made.refuse(sheet, { kind: "stone", benefits: [] });
    await made.refuse(sheet, { kind: "stone", benefits: ["acid", "fire"] });
    await made.refuse(sheet, { kind: "stone", benefits: ["tremorsense"] });
    sheet = await made.play(sheet, { kind: "stone", benefits: ["speed"] });
    expect(sheet.calculated.speeds.walk).toBe(40);
    await made.refuse(sheet, { kind: "masterStone", effect: "life" });
  });

  test("Shape-Shifter's spell and modification have separate uses, and the form limits casting", async () => {
    const made = await wizardWorld(["Alter Self", "Polymorph", "Shield"], ["Transmuter", "AU"]);
    const beasts = await wizardBeasts();
    let sheet = await made.prepare(await made.start(10, ["Shield"]), "Shield");
    const alter = sheet.calculated.spells.find(row => row.name === "Alter Self" && row.prepared)!;
    const [empower] = castOptionsOf(sheet, alter, 2).filter(row => row.pick.use === "empower");
    expect(empower).toBeDefined();
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: alter.id,
      payment: { kind: "slot", poolId: "slot:2" }, options: [empower.pick] });
    expect(remaining(sheet, "empoweredTransmutation")).toBe(2);
    const polymorph = sheet.calculated.spells.find(row => row.name === "Polymorph" && row.freeUsePoolId)!;
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: polymorph.id, payment: { kind: "freeUse", poolId: polymorph.freeUsePoolId },
      wizard: { classId: ID, shape: { beastId: beasts.Wolf } } });
    expect(record(sheet)?.form?.beast.name).toBe("Wolf");
    expect(remaining(sheet, "shapeShifter")).toBe(0);
    expect(sheet.play.spent[polymorph.freeUsePoolId!]).toBe(1);
    await made.command({ kind: "cast", sourceId, expected: expected(sheet), spellId: held(sheet, "Shield").id, payment: { kind: "slot", poolId: "slot:1" } }).expect(409);
    sheet = await made.play(sheet, { kind: "endShape" });
    await made.cast(sheet, "Shield", 1);
  });

  test("Durable Magic follows Haste on the board through a failed save, Undo, Redo and End", async () => {
    const made = await wizardWorld(["Haste"], ["War", "XGE"]);
    const written = await made.book(await made.start(14), { kind: "copy", spellId: made.ids.Haste, from: "book", payment: "paid" });
    const initial = await made.prepare(written, "Haste");
    const normal = defenses(initial);
    const durable = normal.map(value => value + 2);
    const { board, encounterId, correct } = await wizardEncounter(made);
    const cast = await made.cast(await made.read(), "Haste", 3);
    expect(concentrationWarning(cast)).toBeUndefined();
    await board.send({ type: "effect", values: { type: "apply", source: 0, targets: [{ instanceId: 0 }],
      preset: { name: "Haste", concentration: true } } });
    const linked = await made.read();
    expect(defenses(linked)).toEqual(durable);
    expect(concentrationWarning(linked)).toMatch(/combat board/);
    await board.send(damage(0, 1));
    const [check] = board.state.effects!.pending;
    await board.send({ type: "effect", values: { type: "resolve", resolutions: [
      { pendingId: check.id, revision: check.revision, outcome: "failure" },
    ] } });
    const lost = await made.read();
    expect(defenses(lost)).toEqual(normal);
    expect(concentrationWarning(lost)).toBeUndefined();
    await correct(true);
    expect(defenses(await made.read())).toEqual(durable);
    await correct(true);
    expect(defenses(await made.read())).toEqual(normal);
    await board.send(await reviewed(encounterId, "endCombat"));
    const ended = await made.read();
    expect(defenses(ended)).toEqual(normal);
    expect(concentrationWarning(ended)).toBeUndefined();
    expect(ended.play.spent["slot:3"]).toBe(1);
  });

  test("Chronurgy pays for a bead and only a Long Rest lifts Convergent Future exhaustion", async () => {
    const made = await wizardWorld(["Magic Missile"], ["Chronurgy", "EGW"]);
    let sheet = await made.prepare(await made.start(14, ["Magic Missile"]), "Magic Missile");
    sheet = await made.cast(sheet, "Magic Missile", 4, { bead: true });
    expect(remaining(sheet, "abeyance")).toBe(0);
    sheet = await made.play(sheet, { kind: "future" });
    expect(sheet.play.exhaustion).toBe(1);
    await made.command({ kind: "setExhaustion", level: 0, expected: { play: sheet.revisions.play } }).expect(409);
    sheet = await made.rest(sheet, "short");
    expect([remaining(sheet, "abeyance"), sheet.play.exhaustion]).toEqual([1, 1]);
    sheet = await made.rest(sheet, "long");
    expect(sheet.play.exhaustion).toBe(0);
  });

  test("Scribes pays for remote casting, loses pages for the rolled number of rests and reawakens a book", async () => {
    const made = await wizardWorld(["Alarm", "Burning Hands", "Magic Missile", "Shield"], ["Scribes", "TCE"]);
    let sheet = await made.prepare(await made.start(14, ["Alarm", "Burning Hands", "Magic Missile", "Shield"]), "Magic Missile");
    const spells = ["Alarm", "Magic Missile", "Burning Hands"].map(name => held(sheet, name).id);
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: spells[0], payment: { kind: "ritual" }, wizard: { classId: ID, fastRitual: true } });
    sheet = await made.cast(sheet, "Magic Missile", 1, { fromMind: true });
    expect([remaining(sheet, "awakened"), remaining(sheet, "castFromMind")]).toEqual([0, 4]);
    sheet = await made.play(sheet, { kind: "word", spells, total: 3, rests: 2 });
    expect(held(sheet, "Magic Missile").eligible).toBe(false);
    sheet = await made.rest(sheet, "long");
    expect(held(sheet, "Magic Missile").eligible).toBe(false);
    sheet = await made.rest(sheet, "long");
    expect(held(sheet, "Magic Missile").eligible).toBe(true);
    sheet = await made.play(sheet, { kind: "scrivener", spell: spells[1] });
    await made.replaceInventory([{ name: "Plate Armor", quantity: 1, category: "heavy armor", equipped: true }]);
    await made.refuse(sheet, { kind: "useScrivener" });
    await made.replaceInventory([]);
    sheet = await made.play(sheet, { kind: "useScrivener" });
    await made.refuse(sheet, { kind: "useScrivener" });
    sheet = await made.play(sheet, { kind: "loseBook" });
    sheet = await made.rest(sheet, "short");
    sheet = await made.play(sheet, { kind: "awakenBook" });
    expect(held(sheet, "Alarm").inSpellbook).toBe(true);
  });

  test("Overchannel counts its uses until a Long Rest, only on slotted, damaging Wizard spells", async () => {
    const made = await wizardWorld(["Magic Missile", "Shield"], ["Evoker", "XPHB"]);
    let sheet = await made.prepare(await made.start(14, ["Magic Missile", "Shield"]), "Magic Missile", "Shield");
    const reject = (name: string, rank: number) => made.command({
      expected: expected(sheet), kind: "cast", sourceId, spellId: held(sheet, name).id,
      payment: { kind: "slot", poolId: "slot:" + rank }, wizard: { classId: ID, overchannel: true },
    }).expect(409);
    await reject("Shield", 1);
    await reject("Magic Missile", 6);
    sheet = await made.cast(sheet, "Magic Missile", 1, { overchannel: true });
    sheet = await made.cast(sheet, "Magic Missile", 1, { overchannel: true });
    expect(record(sheet)?.overchannel).toBe(2);
    expect(record(await made.rest(sheet, "long"))?.overchannel).toBeUndefined();
  });
});
