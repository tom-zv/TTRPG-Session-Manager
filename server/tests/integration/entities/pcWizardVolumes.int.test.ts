import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import campaignService from "src/api/campaigns/campaignService.js";
import { createPlayer } from "../../support/factories.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import type { DamagePreview } from "shared/domain/encounters/dnd5e/combat/damagePreview.js";
import type { DamageRequest } from "shared/domain/encounters/dnd5e/combat/damageRequest.js";
import type { EncounterHistory } from "shared/DTO/encounterHistory.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WizardVolumeAction } from "shared/DTO/pcSheets/wizard.js";
import { reconcileWizardInventory, volumeCharges } from "shared/domain/encounters/dnd5e/pcWizard/volumePowers.js";
import { damage } from "../../fixtures/encounters.js";
import { wizardEncounter } from "../../support/wizardEncounter.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { expected, hasWizard, held, sourceId, wizardItems, wizardWorld } from "../../support/wizard.js";

type World = Awaited<ReturnType<typeof wizardWorld>>;
const attune = (made: World, sheet: PcSheet, index: number) => made.run(sheet, {
  kind: "attune", rowId: sheet.inventory.items[index].rowId, completedRest: true, prerequisiteMet: true,
  expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory },
});
const unbind = (made: World, sheet: PcSheet, index: number) => made.run(sheet, {
  kind: "endAttunement", rowId: sheet.inventory.items[index].rowId, completedRest: true, expected: { inventory: sheet.revisions.inventory },
});
const recovery = (sheet: PcSheet) => sheet.calculated.pools.find(row => row.kind === "arcaneRecovery")!;
const prepared = (sheet: PcSheet) => sheet.calculated.spellPreparation.find(row => row.sourceId === sourceId)!;

describe.skipIf(!hasWizard)("visible prewritten Wizard spellbooks", () => {
  test("breaking a bond during another spell keeps payment and any page still on a surviving copy", async () => {
    const made = await wizardWorld(["Shield", "Glyph of Warding", "Alarm", "Thunderwave", "Arcane Lock"]);
    const [book] = await wizardItems(made, ["Grimoire Infinitus (Dormant)"], "EGW");
    const [verses] = await wizardItems(made, ["Protective Verses"]);
    await made.start(5, ["Shield"]);
    await made.replaceInventory([book, verses]);
    const sheet = await attune(made, await attune(made, await made.read(), 0), 1);
    const [first, second] = sheet.inventory.items;
    const glyph = held(sheet, "Glyph of Warding").id;
    const alarm = held(sheet, "Alarm").id;
    const lock = held(sheet, "Arcane Lock").id;
    const extra = { rowId: first.rowId, spells: [held(sheet, "Thunderwave").id] };
    const paid = { ...sheet.play, tempHp: 10, preparedSpellIds: [glyph, alarm, lock],
      spent: { ...sheet.play.spent, "slot:5": 1 }, wizards: [{ classId: ID, grimoire: extra,
        volumes: [{ rowId: second.rowId, spells: [], offeredHp: 14 }] }] };
    expect(reconcileWizardInventory(sheet, paid, [second, first])).toBe(paid);
    for (const items of [[{ ...first, copy: { ...first.copy, attuned: undefined } }, second], [second]]) {
      const released = reconcileWizardInventory(sheet, paid, items);
      expect(released.preparedSpellIds).toEqual([glyph, lock]);
      expect(released.wizards?.[0].grimoire).toBeUndefined();
      expect(released.wizards?.[0].volumes?.[0].offeredHp).toBe(14);
      expect(released.spent["slot:5"]).toBe(1);
    }
    const active = reconcileWizardInventory(sheet, paid, [first]);
    expect(active.preparedSpellIds).toEqual([glyph, alarm]);
    expect(active.wizards?.[0].grimoire).toEqual(extra);
    expect(active.wizards?.[0].volumes?.[0].offeredHp).toBeUndefined();
    expect(reconcileWizardInventory(sheet, paid, []).preparedSpellIds).toEqual([]);
  });

  test("Exalted grants three extra preparations only on use and two recoveries between Long Rests", async () => {
    const first = ["Shield", "Burning Hands", "Magic Missile", "Grease"];
    const extra = ["Alarm", "Thunderwave", "Charm Person"];
    const made = await wizardWorld([...first, ...extra, "Foresight", "Silent Image"]);
    const [dormant, awakened, exalted] = await wizardItems(made, ["Dormant", "Awakened", "Exalted"].map(tier => "Grimoire Infinitus (" + tier + ")"), "EGW");
    await made.prepare(await made.start(1, first), ...first);
    await made.replaceInventory([exalted, awakened, dormant]);
    let sheet = await made.read();
    expect(held(sheet, "Alarm")).toBeUndefined();
    sheet = await attune(made, sheet, 0);
    const rowId = sheet.inventory.items[0].rowId;
    expect(held(sheet, "Alarm")).toMatchObject({ prepared: false, inSpellbook: true, ritual: true, magic: { school: "abjuration" } });
    expect(held(sheet, "Foresight")).toMatchObject({ eligible: false, canPrepare: false });
    expect(sheet.build.spellSources[0].spells).toHaveLength(4);
    expect(prepared(sheet)).toMatchObject({ count: 4, limit: 4 });
    expect(recovery(sheet)).toMatchObject({ current: 2, capacity: 2 });
    const ritual = { kind: "cast", sourceId, spellId: held(sheet, "Alarm").id, payment: { kind: "ritual" } };
    sheet = await made.run(sheet, ritual);
    const spells = [...first, ...extra].map(name => held(sheet, name).id);
    const prepare = { kind: "prepare", spells, grimoire: rowId } as const;
    await made.refuse(sheet, prepare);
    sheet = await made.rest(sheet, "long");
    await made.refuse(sheet, { kind: "prepare", spells });
    await made.refuse(sheet, { ...prepare, spells: [...spells, held(sheet, "Silent Image").id] });
    sheet = await made.play(sheet, prepare);
    expect(prepared(sheet)).toMatchObject({ count: 7, limit: 7 });
    expect(sheet.play.preparedSpellIds).toHaveLength(4);
    expect(sheet.play.wizards?.[0].grimoire).toEqual({ rowId, spells: spells.slice(4) });
    sheet = await made.cast(await made.cast(sheet, "Charm Person", 1), "Shield", 1);
    const recover = { kind: "rest", rest: { kind: "short", completed: true, arcaneRecovery: {
      classId: ID, slots: [{ poolId: "slot:1", amount: 1 }],
    } } };
    sheet = await made.run(sheet, recover);
    expect(recovery(sheet).current).toBe(1);
    sheet = await made.run(await made.read(), recover);
    expect(recovery(sheet).current).toBe(0);
    sheet = await made.cast(sheet, "Thunderwave", 1);
    await made.command({ ...recover, expected: expected(sheet) }).expect(409);
    sheet = await made.rest(sheet, "long");
    expect(recovery(sheet).current).toBe(2);
    sheet = await unbind(made, sheet, 0);
    expect(recovery(sheet).current).toBe(1);
    expect(prepared(sheet)).toMatchObject({ count: 4, limit: 4 });
    expect(held(sheet, "Alarm")).toBeUndefined();
    expect(sheet.play.wizards?.[0]?.grimoire).toBeUndefined();
    await made.command({ ...ritual, expected: expected(sheet) }).expect(409);
    sheet = await attune(made, sheet, 1);
    await made.refuse(sheet, { ...prepare, grimoire: sheet.inventory.items[1].rowId });
    sheet = await made.play(sheet, { ...prepare, spells: spells.slice(0, 6), grimoire: sheet.inventory.items[1].rowId });
    expect(prepared(sheet)).toMatchObject({ count: 6, limit: 6 });
    expect(recovery(sheet).capacity).toBe(1);
    sheet = await unbind(made, sheet, 1);
    sheet = await attune(made, sheet, 2);
    sheet = await made.rest(sheet, "long");
    sheet = await made.play(sheet, { ...prepare, spells: spells.slice(0, 5), grimoire: sheet.inventory.items[2].rowId });
    expect(prepared(sheet)).toMatchObject({ count: 5, limit: 5 });
  });

  test("the Chronicle lends only missing cantrips while held. Hidden pages and own copies do not duplicate", async () => {
    const made = await wizardWorld(["Mage Hand", "Message", "Mind Sliver", "Detect Thoughts", "Sending", "Shield"]);
    const [book] = await wizardItems(made, ["Crystalline Chronicle"]);
    await made.book(await made.start(5, ["Mage Hand", "Shield"]), {
      kind: "copy", from: "book", spellId: made.ids["Detect Thoughts"], payment: "paid",
    });
    await made.replaceInventory([book]);
    let sheet = await attune(made, await made.read(), 0);
    const rowId = sheet.inventory.items[0].rowId;
    expect(held(sheet, "Message")).toBeUndefined();
    expect(held(sheet, "Sending")).toMatchObject({ inSpellbook: true, canPrepare: true });
    expect(sheet.calculated.spells.filter(row => row.name === "Detect Thoughts")).toHaveLength(1);
    await made.replaceInventory([{ ...book, rowId, equipped: true }]);
    sheet = await made.read();
    expect(held(sheet, "Message")).toMatchObject({ prepared: true, level: 0 });
    expect(sheet.calculated.spells.filter(row => row.name === "Mage Hand")).toHaveLength(1);
    sheet = await made.cast(sheet, "Mind Sliver", 0);
    sheet = await made.prepare(sheet, "Sending");
    const old = held(sheet, "Sending");
    await made.show("Sending");
    expect(held(await made.read(), "Sending")).toBeUndefined();
    await made.command({ kind: "cast", sourceId, spellId: old.id, expected: expected(sheet), payment: { kind: "slot", poolId: "slot:3" } }).expect(409);
    await made.show("Sending", false);
    sheet = await made.read();
    expect(held(sheet, "Sending").prepared).toBe(true);
    const visibility = (hidden: boolean) => asToken(made.http.put("/api/dnd5e/items/" + book.itemId + "/visibility"), made.gm.token)
      .send({ scope: "library", hidden }).expect(200);
    await visibility(true);
    expect(held(await made.read(), "Sending")).toBeUndefined();
    const write = { kind: "copy", from: "volume", spellId: old.spellId!, payment: "paid" } as const;
    await made.command({ kind: "wizardBook", classId: ID, action: write, expected: expected(sheet) }).expect(409);
    await visibility(false);
    sheet = await made.book(sheet, write);
    expect(sheet.play.wizards?.[0].lastCopy).toEqual({ name: "Sending", cost: 30, minutes: 180 });
    expect(sheet.play.preparedSpellIds).toEqual([held(sheet, "Sending").id]);
    expect(held(sheet, "Sending").id).not.toBe(old.id);
    expect(held(sheet, "Sending").prepared).toBe(true);
    sheet = await unbind(made, sheet, 0);
    expect(held(sheet, "Sending").prepared).toBe(true);
    expect(held(sheet, "Mind Sliver")).toBeUndefined();
    expect(held(sheet, "Mage Hand").prepared).toBe(true);
  });

  test("Memorize Spell preserves the unchanged Grimoire page and the rest of the list survives loss of attunement", async () => {
    const first = ["Shield", "Burning Hands", "Magic Missile", "Grease", "Detect Magic", "Mage Armor"];
    const copied = ["Chromatic Orb", "Fog Cloud", "Find Familiar", "Identify"];
    const made = await wizardWorld([...first, ...copied, "Alarm"]);
    const [book] = await wizardItems(made, ["Grimoire Infinitus (Dormant)"], "EGW");
    let sheet = await made.start(5, first);
    for (const name of copied) sheet = await made.book(sheet, { kind: "copy", from: "book", spellId: made.ids[name], payment: "paid" });
    await made.replaceInventory([book]);
    sheet = await attune(made, await made.read(), 0);
    const id = (name: string) => held(sheet, name).id;
    const page = id("Alarm");
    const list = [...first, ...copied.slice(0, 3)].map(id);
    sheet = await made.play(await made.rest(sheet, "long"), {
      kind: "prepare", spells: [...list, page], grimoire: sheet.inventory.items[0].rowId,
    });
    sheet = await made.play(await made.rest(sheet, "short"), { kind: "prepare", spells: [page, ...list.slice(1), id("Identify")] });
    expect(sheet.play.wizards?.[0].grimoire?.spells).toEqual([page]);
    expect(sheet.play.preparedSpellIds).toEqual([...list.slice(1), id("Identify")]);
    sheet = await unbind(made, sheet, 0);
    expect(prepared(sheet)).toMatchObject({ count: 9, limit: 9 });
    sheet = await attune(made, sheet, 0);
    expect(held(sheet, "Alarm").prepared).toBe(false);
    const lowered = await made.undo(5, [made.wizard]);
    expect(prepared(lowered)).toMatchObject({ count: 7, limit: 7 });
    expect(held(lowered, "Identify").prepared).toBe(false);
    expect(held(lowered, "Find Familiar").prepared).toBe(false);
  });

  test("a present page keeps working after loss of the ordinary book, and level loss trims the newest preparation", async () => {
    const first = ["Shield", "Burning Hands", "Magic Missile", "Alarm"];
    const made = await wizardWorld([...first, "Charm Person"]);
    const [book] = await wizardItems(made, ["Grimoire Infinitus (Dormant)"], "EGW");
    await made.prepare(await made.start(2, first), ...first);
    await made.replaceInventory([book]);
    let sheet = await made.prepare(await attune(made, await made.read(), 0), "Charm Person");
    expect(prepared(sheet)).toMatchObject({ count: 5, limit: 5 });
    sheet = await made.undo(2, [made.wizard]);
    expect(prepared(sheet)).toMatchObject({ count: 4, limit: 4 });
    expect(held(sheet, "Charm Person")).toMatchObject({ prepared: false, inVolume: true });
    sheet = await made.play(sheet, { kind: "loseBook" });
    expect(held(sheet, "Shield").inSpellbook).toBe(false);
    expect(held(sheet, "Alarm")).toMatchObject({ inSpellbook: true, inVolume: true });
    sheet = await made.cast(sheet, "Shield", 1);
    sheet = await made.run(sheet, { kind: "rest", rest: { kind: "short", completed: true, arcaneRecovery: {
      classId: ID, slots: [{ poolId: "slot:1", amount: 1 }],
    } } });
    expect(recovery(sheet).current).toBe(0);
    sheet = await unbind(made, sheet, 0);
    expect(held(sheet, "Alarm").inSpellbook).toBe(false);
    expect(held(sheet, "Charm Person")).toBeUndefined();
  });
});

async function equipped(books: string[], known: string[], pages: string[], offList?: string[], source = "TCE") {
  const made = await wizardWorld([...new Set([...known, ...pages])], undefined, offList);
  const items = await wizardItems(made, books, source);
  await made.prepare(await made.start(13, known), ...known);
  await made.replaceInventory(items.map(item => ({ ...item, equipped: true })));
  let sheet = await made.read();
  for (const [i] of books.entries()) sheet = await attune(made, sheet, i);
  const command = (current: PcSheet, index: number, action: WizardVolumeAction) => ({
    kind: "wizardVolume", classId: ID, rowId: current.inventory.items[index].rowId, expected: current.revisions, action,
  });
  const use = (current: PcSheet, index: number, action: WizardVolumeAction) => made.run(current, command(current, index, action));
  const denied = (current: PcSheet, index: number, action: WizardVolumeAction) => made.command(command(current, index, action)).expect(409);
  const enhance = (current: PcSheet, name: string) => ({ kind: "enhance", spell: held(current, name).id, confirmed: true } as const);
  const study = (from: string, to: string) => ({ kind: "study", replace: held(sheet, from).id, spell: held(sheet, to).id, studied: true } as const);
  return { ...made, sheet, use, commandVolume: command, denied, enhance, study };
}

describe.skipIf(!hasWizard)("physical Wizard spellbook powers", () => {
  test.each(["PHB", "XPHB"])("Contingency keeps the personal %s ID while study uses the Treatise’s actual pages", async personal => {
    const made = await equipped(["Fulminating Treatise"], ["Shield", "Grease"], ["Contingency"]);
    const { spell } = JSON.parse(readFileSync(join(pinnedData, "spells", "spells-phb.json"), "utf8")) as {
      spell: (Parameters<typeof import5eToolsSpells>[0][number] & { name: string })[];
    };
    const { results: [legacy] } = await import5eToolsSpells(spell.filter(row => row.name === "Contingency"));
    await made.onList(legacy.spellId!, made.wizard.id);
    const spellId = personal === "PHB" ? legacy.spellId! : made.ids.Contingency;
    let sheet = await made.book(made.sheet, { kind: "copy", from: "book", spellId, payment: "paid" });
    const own = held(sheet, "Contingency");
    expect(own).toMatchObject({ source: personal, spellId, prepared: false });
    const study = { kind: "study", replace: held(sheet, "Shield").id, spell: own.id, studied: true } as const;
    if (personal === "PHB") {
      await made.denied(sheet, 0, study);
      sheet = await made.use(sheet, 0, { kind: "write", spells: [own.id], payment: "paid" });
      await made.denied(sheet, 0, { kind: "write", spells: [own.id], payment: "paid" });
    } else {
      await made.show("Contingency");
      sheet = await made.read();
    }
    expect(sheet.inventory.items[0].wizardPages?.[0].magic?.school).toBe(personal === "PHB" ? "abjuration" : "evocation");
    expect(volumeCharges((await made.read()).inventory.items[0])).toBe(3);
    sheet = await made.use(sheet, 0, study);
    expect(sheet.calculated.spells.filter(row => row.name === "Contingency")).toMatchObject([{ id: own.id, source: personal, prepared: true }]);
    expect(held(sheet, "Shield").prepared).toBe(false);
    expect(volumeCharges(sheet.inventory.items[0])).toBe(2);
    await made.denied(sheet, 0, { ...study, replace: held(sheet, "Grease").id });
    expect((await made.read()).play.preparedSpellIds.filter(id => id === own.id)).toHaveLength(1);
  });

  test("study checks the actual printed school, book and charge, recharge at dawn and the spell responsible for a power", async () => {
    const made = await equipped(["Fulminating Treatise", "Heart Weaver's Primer", "Astromancy Archive"],
      ["Shield", "Burning Hands", "Grease"], ["Magic Missile", "Fireball", "Contingency", "Enthrall", "Find the Path"], ["Find the Path", "Enthrall"]);
    let sheet = made.sheet;
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([3, 3, 3]);
    expect(held(sheet, "Contingency").magic?.school).toBe("abjuration");
    await made.denied(sheet, 0, made.study("Shield", "Contingency"));
    await made.denied(sheet, 1, made.study("Shield", "Fireball"));
    await made.denied(sheet, 0, made.study("Shield", "Grease"));
    expect(held(sheet, "Enthrall").canPrepare).toBe(false);
    expect(held(sheet, "Find the Path").canPrepare).toBe(true);
    for (const name of ["Enthrall", "Find the Path"]) {
      await made.command({ kind: "wizardBook", classId: ID, expected: expected(sheet),
        action: { kind: "copy", spellId: made.ids[name], from: "volume", payment: "paid" } }).expect(409);
    }
    const first = made.commandVolume(sheet, 0, made.study("Shield", "Fireball"));
    sheet = await made.run(sheet, first);
    await made.command(first).expect(409);
    expect(held(sheet, "Fireball").prepared).toBe(true);
    expect(held(sheet, "Shield").prepared).toBe(false);
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([2, 3, 3]);
    const cast = made.enhance(sheet, "Fireball");
    await made.denied(sheet, 0, cast);
    sheet = await made.cast(sheet, "Fireball", 3);
    await made.denied(sheet, 1, cast);
    sheet = await made.use(sheet, 0, cast);
    expect(sheet.play.wizards?.[0].lastVolume?.result).toMatch(/extra Force/);
    await made.denied(sheet, 0, cast);
    sheet = await made.use(sheet, 0, made.study("Fireball", "Magic Missile"));
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([0, 3, 3]);
    await made.denied(sheet, 0, made.study("Grease", "Fireball"));
    sheet = await made.rest(await made.read(), "long");
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([0, 3, 3]);
    sheet = await made.run(sheet, { kind: "rest", rest: { kind: "long", dawn: true, completed: true } });
    expect(volumeCharges(sheet.inventory.items[0])).toBeGreaterThan(0);
    sheet = await made.use(sheet, 1, made.study("Grease", "Enthrall"));
    sheet = await made.cast(sheet, "Enthrall", 2);
    sheet = await made.use(sheet, 1, made.enhance(sheet, "Enthrall"));
    sheet = await made.use(sheet, 2, { kind: "adjust", bonus: false, confirmed: true });
    expect(sheet.play.wizards?.[0].lastVolume?.result).toMatch(/−[1-4]/);
    expect(sheet.inventory.items.map(volumeCharges).slice(1)).toEqual([1, 2]);
    sheet = await unbind(made, sheet, 1);
    expect(held(sheet, "Enthrall")).toBeUndefined();
  });

  test("a player can reverse only the automatic loss of another owner's private Verses offer on a reviewed hit", async () => {
    const made = await equipped(["Protective Verses"], ["Shield"], []);
    const player = await createPlayer();
    const campaignId = made.campaign.id;
    await campaignService.addMember(campaignId, player.user.id);
    const { templateId: id } = ((await asToken(made.http.post(`/api/dnd5e/entities/mine?campaignId=${campaignId}`), player.token).send({
      name: "Fern", size: "medium", ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 10, dex: 14, con: 12, int: 10, wis: 12, cha: 10 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    await asToken(made.http.get(`/api/dnd5e/entities/${made.id}/pc-sheet`), player.token).query({ campaignId }).expect(404);
    await made.run(made.sheet, { kind: "setTempHp", hp: 10 });
    const { encounterId, send, correct } = await wizardEncounter(made, false, { id, player });
    const cast = await made.cast(await made.read(), "Shield", 1);
    await made.use(cast, 0, { ...made.enhance(cast, "Shield"), self: true });
    const pending = async () => (await made.read()).play.wizards?.[0].volumes?.[0]?.offeredHp;
    const offer = await pending();
    expect(offer).toBeGreaterThanOrEqual(2);

    const path = `/api/dnd5e/encounters/${encounterId}`;
    const preview = (await asToken(made.http.get(path + "/damage-preview"), player.token)
      .query({ campaignId, sourceId: 0, targetIds: "1" }).expect(200)).body as DamagePreview;
    const { recipient, facts } = preview.recipients[0];
    if (!preview.source || facts.status === "known") throw new Error("This player should have to use the table amount.");
    const values: DamageRequest = {
      encounterId, runId: preview.runId, source: preview.source, actionSource: { kind: "combatant", instanceId: 0 },
      mode: "rolled", portions: [{ damageType: "fire", amount: 4 }], expression: "4",
      recipients: [{ recipient, share: "full", facts, settledAmount: 4 }],
    };
    const hit = { type: "reviewDamage", values } as const;
    expect(await send([hit, { type: "setTempHp", values: { targetId: 1, tempHp: 0 } }])).toMatchObject({ success: false });
    expect(await pending()).toBe(offer);
    expect(await send([hit])).toEqual({ success: true });
    expect(await pending()).toBeUndefined();
    await correct();
    expect(await pending()).toBe(offer);
    await correct();
    expect(await pending()).toBeUndefined();

    const history = await asToken(made.http.get(path + "/history"), player.token).query({ mine: 1, undone: "show" }).expect(200);
    expect(history.text).not.toMatch(/keptFields|wizardChanges|offeredHp|verses|mageCast/i);
    const correction = (history.body as EncounterHistory).entries.find(row => row.reversal === null)?.correction;
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    await asToken(made.http.put(`/api/dnd5e/entities/${id}/controllers`), made.gm.token).send({ userIds: [made.owner.user.id] }).expect(200);
    expect(await send([{ type: "history", values: correction.preview }], correction.preview.version)).toMatchObject({ success: false });
    expect(await pending()).toBeUndefined();
    expect((await made.read()).vitals.tempHp).toBe(6);
  });

  test("Verses applies only to the bound owner and cannot restore an expired live offer", async () => {
    const made = await equipped(["Protective Verses"], ["Shield"], []);
    await made.run(made.sheet, { kind: "setTempHp", hp: 10 });
    const { board, apply, correct } = await wizardEncounter(made);
    const cast = async () => {
      const sheet = await made.cast(await made.read(), "Shield", 1);
      return made.use(sheet, 0, { ...made.enhance(sheet, "Shield"), self: true });
    };
    const accept = (sheet: PcSheet) => ({
      ...made.commandVolume(sheet, 0, { kind: "acceptHp", replace: true }), kind: "wizardVolume" as const,
    });
    const first = await cast();
    expect(first.vitals.tempHp).toBe(10);
    expect(first.play.wizards?.[0].volumes?.[0].offeredHp).toBeGreaterThanOrEqual(2);
    await board.send(damage(0, 3));
    expect(await apply(accept(await made.read()))).toMatchObject({ success: false });
    expect((await made.read()).vitals.tempHp).toBe(7);
    const second = await cast();
    const rolled = second.play.wizards?.[0].volumes?.[0].offeredHp;
    await made.command(accept(second)).expect(409);
    expect(await apply(accept(second))).toEqual({ success: true });
    const used = await made.read();
    expect(used.vitals.tempHp).toBe(rolled);
    expect(used.play.wizards?.[0].volumes?.[0].offeredHp).toBeUndefined();
    expect(volumeCharges(used.inventory.items[0])).toBe(1);
    await correct();
    const restored = await made.read();
    expect(restored.vitals.tempHp).toBe(7);
    expect(restored.play.wizards?.[0].volumes?.[0].offeredHp).toBe(rolled);
    await correct();
    expect((await made.read()).vitals.tempHp).toBe(rolled);
    expect(volumeCharges((await made.read()).inventory.items[0])).toBe(1);
  });

  test("Verses expires on a hit, even a partial one, or a fresh equal grant, before or after the roll", async () => {
    const made = await equipped(["Protective Verses"], ["Shield"], []);
    const shield = { ...made.enhance(made.sheet, "Shield"), self: true } as const;
    const replace = { kind: "acceptHp", replace: true } as const;
    const grant = { kind: "setTempHp", hp: 10 } as const;
    let sheet = made.sheet;
    for (const command of [{ kind: "damage", amount: 1 }, { kind: "damage", amount: 10 }, grant]) {
      sheet = await made.cast(await made.run(sheet, grant), "Shield", 1);
      sheet = await made.use(sheet, 0, shield);
      expect((await made.read()).play.wizards?.[0].volumes?.[0].offeredHp).toBeGreaterThanOrEqual(2);
      await made.run(sheet, command);
      sheet = await made.read();
      expect(sheet.vitals.tempHp).toBe("amount" in command ? 10 - command.amount : 10);
      expect(sheet.play.wizards?.[0].volumes?.[0]?.offeredHp).toBeUndefined();
      await made.denied(sheet, 0, replace);
    }
    sheet = await made.rest(sheet, "long");
    sheet = await made.cast(await made.run(sheet, grant), "Shield", 1);
    sheet = await made.run(sheet, { kind: "damage", amount: 1 });
    await made.denied(await made.read(), 0, shield);
  });

  test("a second copy cannot reuse the first book's cast or outstanding roll", async () => {
    const made = await wizardWorld(["Shield"]);
    const [book] = await wizardItems(made, ["Protective Verses"]);
    await made.prepare(await made.start(13, ["Shield"]), "Shield");
    await made.replaceInventory([{ ...book, equipped: true }, { ...book, equipped: true }]);
    let sheet = await attune(made, await made.read(), 0);
    await made.command({ kind: "attune", rowId: sheet.inventory.items[1].rowId, completedRest: true, prerequisiteMet: true,
      expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } }).expect(409);
    sheet = await made.cast(await made.run(sheet, { kind: "setTempHp", hp: 10 }), "Shield", 1);
    const enhance = { kind: "enhance", spell: held(sheet, "Shield").id, self: true, confirmed: true };
    const act = (index: number, action: object) => ({ kind: "wizardVolume", classId: ID, rowId: sheet.inventory.items[index].rowId, expected: sheet.revisions, action });
    sheet = await made.run(sheet, act(0, enhance));
    sheet = await unbind(made, sheet, 0);
    sheet = await attune(made, sheet, 1);
    await made.command(act(1, enhance)).expect(409);
    await made.command(act(1, { kind: "acceptHp", replace: true })).expect(409);
    sheet = await unbind(made, sheet, 1);
    sheet = await attune(made, sheet, 0);
    await made.command(act(0, { kind: "acceptHp", replace: true })).expect(409);
    const saved = await made.read();
    expect(saved.vitals.tempHp).toBe(10);
    expect(saved.inventory.items.map(volumeCharges)).toEqual([2, 3]);
  });

  test("written pages belong to one copy, the Chronicle can study any school and Protective Verses respects the current grant", async () => {
    const made = await equipped(["Crystalline Chronicle", "Protective Verses", "Duplicitous Manuscript"],
      ["Shield", "Silent Image", "Grease"], ["Detect Thoughts", "Mirror Image", "Arcane Lock", "Flaming Sphere"]);
    let sheet = made.sheet;
    const write = { kind: "write", spells: [held(sheet, "Shield").id], payment: "paid" } as const;
    sheet = await made.use(sheet, 0, { ...write, spells: [...write.spells] });
    await made.denied(sheet, 0, { ...write, spells: [...write.spells] });
    sheet = await made.use(sheet, 1, { kind: "seal" });
    expect(sheet.play.wizards?.[0].volumes?.find(row => row.rowId === sheet.inventory.items[1].rowId)?.sealed).toBe(true);
    sheet = await made.use(sheet, 1, { kind: "unseal" });
    sheet = await made.run(sheet, { kind: "setTempHp", hp: 25 });
    sheet = await made.cast(sheet, "Shield", 1);
    const shield = { ...made.enhance(sheet, "Shield"), self: true } as const;
    sheet = await made.use(sheet, 1, shield);
    const grant = sheet.play.wizards?.[0].volumes?.find(row => row.offeredHp)?.offeredHp;
    expect(grant).toBeGreaterThan(1);
    expect(grant).toBeLessThanOrEqual(20);
    expect(sheet.vitals.tempHp).toBe(25);
    sheet = await made.use(sheet, 1, { kind: "acceptHp", replace: false });
    expect(sheet.vitals.tempHp).toBe(25);
    await made.denied(sheet, 1, { kind: "acceptHp", replace: true });
    await made.denied(sheet, 1, shield);
    sheet = await made.use(await made.cast(sheet, "Shield", 1), 1, shield);
    const nextGrant = sheet.play.wizards?.[0].volumes?.find(row => row.offeredHp)?.offeredHp;
    sheet = await made.use(await made.read(), 1, { kind: "acceptHp", replace: true });
    expect(sheet.vitals.tempHp).toBe(nextGrant);
    sheet = await made.use(sheet, 0, made.study("Shield", "Detect Thoughts"));
    await made.denied(sheet, 1, made.study("Detect Thoughts", "Shield"));
    sheet = await made.use(sheet, 0, made.study("Detect Thoughts", "Shield"));
    sheet = await made.cast(sheet, "Silent Image", 1);
    sheet = await made.use(sheet, 0, made.enhance(sheet, "Silent Image"));
    sheet = await made.use(sheet, 2, made.enhance(sheet, "Silent Image"));
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([0, 1, 2]);
    sheet = await made.play(sheet, { kind: "loseBook" });
    expect(held(sheet, "Shield").inSpellbook).toBe(true);
    sheet = await unbind(made, sheet, 0);
    expect(held(sheet, "Shield").inSpellbook).toBe(false);
  });

  test("the Atlas and Compendium use their own charges. Undeath ends when the spell forces a save.", async () => {
    const made = await equipped(["Atlas of Endless Horizons", "Alchemical Compendium", "Libram of Souls and Flesh"],
      ["Shield", "Grease", "Burning Hands"], ["Word of Recall", "Speak with Dead"], ["Word of Recall", "Speak with Dead"]);
    let sheet = made.sheet;
    expect(held(sheet, "Word of Recall").canPrepare).toBe(true);
    expect(held(sheet, "Speak with Dead").canPrepare).toBe(true);
    sheet = await made.use(sheet, 0, { kind: "escape", confirmed: true });
    sheet = await made.use(sheet, 1, { kind: "transform", charges: 3, object: "Wooden door", confirmed: true });
    expect(sheet.play.wizards?.[0].lastVolume?.result).toMatch(/5 ft/);
    sheet = await made.use(sheet, 2, { kind: "semblance" });
    expect(sheet.play.wizards?.[0].volumes?.[0].semblance).toBe(true);
    sheet = await made.cast(sheet, "Burning Hands", 1);
    expect(sheet.play.wizards?.[0].volumes?.[0].semblance).toBeUndefined();
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([2, 0, 2]);
  });

  test("the Codex requires a conjured creature and a written Evocation uses the revised school", async () => {
    const made = await equipped(["Planecaller's Codex", "Fulminating Treatise"], ["Shield", "Grease"], ["Find Familiar", "Flaming Sphere"]);
    let sheet = await made.cast(made.sheet, "Grease", 1);
    await made.denied(sheet, 0, made.enhance(sheet, "Grease"));
    sheet = await made.use(sheet, 0, made.study("Grease", "Find Familiar"));
    sheet = await made.cast(sheet, "Find Familiar", 1);
    await made.denied(sheet, 0, made.enhance(sheet, "Find Familiar"));
    sheet = await made.use(sheet, 0, { ...made.enhance(sheet, "Find Familiar"), oneCreature: true });
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([1, 3]);
    sheet = await made.book(sheet, { kind: "copy", from: "book", spellId: made.ids["Flaming Sphere"], payment: "paid" });
    expect(held(sheet, "Flaming Sphere").magic?.school).toBe("evocation");
    sheet = await made.use(sheet, 1, { kind: "write", spells: [held(sheet, "Flaming Sphere").id], payment: "paid" });
    sheet = await made.use(sheet, 1, { kind: "study", replace: held(sheet, "Shield").id, spell: held(sheet, "Flaming Sphere").id, studied: true });
    expect(held(sheet, "Flaming Sphere").prepared).toBe(true);
  });

  test("writing and studying Web is legal, but webs, clouds and an Unseen Servant never earn an attack enhancement", async () => {
    const made = await equipped(["Planecaller's Codex"], ["Fog Cloud", "Unseen Servant", "Grease"], ["Web"]);
    let sheet = await made.book(made.sheet, { kind: "copy", from: "book", spellId: made.ids.Web, payment: "paid" });
    const web = held(sheet, "Web").id;
    sheet = await made.use(sheet, 0, { kind: "write", spells: [web], payment: "paid" });
    sheet = await made.use(sheet, 0, { kind: "study", replace: held(sheet, "Grease").id, spell: web, studied: true });
    expect(held(sheet, "Web").prepared).toBe(true);
    for (const name of ["Web", "Fog Cloud", "Unseen Servant"]) {
      sheet = await made.cast(sheet, name, name === "Web" ? 2 : 1);
      expect(sheet.play.wizards?.[0].cast?.volumes).toBeUndefined();
      await made.denied(sheet, 0, made.enhance(sheet, name));
      await made.denied(sheet, 0, { ...made.enhance(sheet, name), oneCreature: true });
      expect(volumeCharges((await made.read()).inventory.items[0])).toBe(2);
    }
  });

  test.each(["PHB", "XPHB"])("the %s Conjure Minor Elementals outcome and slot level decide Codex eligibility", async source => {
    const name = "Conjure Minor Elementals";
    const made = await equipped(["Planecaller's Codex"], ["Shield"], [name]);
    let spellId = made.ids[name]!;
    if (source === "PHB") {
      const { spell } = JSON.parse(readFileSync(join(pinnedData, "spells", "spells-phb.json"), "utf8")) as {
        spell: (Parameters<typeof import5eToolsSpells>[0][number] & { name: string })[];
      };
      const { results: [legacy] } = await import5eToolsSpells(spell.filter(row => row.name === name));
      spellId = legacy.spellId!;
      await made.onList(spellId, made.wizard.id);
    }
    let sheet = await made.book(made.sheet, { kind: "copy", from: "book", spellId, payment: "paid" });
    sheet = await made.prepare(sheet, name);
    const enhance = { ...made.enhance(sheet, name), oneCreature: true } as const;
    sheet = await made.cast(sheet, name, 6);
    await made.denied(sheet, 0, enhance);
    sheet = await made.cast(sheet, name, 4);
    await made.denied(sheet, 0, made.enhance(sheet, name));
    if (source === "PHB") sheet = await made.use(sheet, 0, enhance);
    expect(!!sheet.play.wizards?.[0].lastVolume?.result.includes("Advantage")).toBe(source === "PHB");
    await made.denied(sheet, 0, enhance);
    expect(volumeCharges((await made.read()).inventory.items[0])).toBe(source === "PHB" ? 2 : 3);
  });

  test("Summon Beast uses its actual school at the cast, including a free Illusion and a slotted choice", async () => {
    const made = await wizardWorld(["Minor Illusion", "Summon Beast", "Summon Fey"], ["Illusionist", "XPHB"]);
    const [codex, manuscript] = await wizardItems(made, ["Planecaller's Codex", "Duplicitous Manuscript"], "TCE");
    await made.start(10);
    await made.replaceInventory([codex, manuscript].map(row => ({ ...row, equipped: true })));
    let sheet = await attune(made, await attune(made, await made.read(), 0), 1);
    const spell = sheet.calculated.spells.find(row => row.name === "Summon Beast" && row.freeUsePoolId)!;
    const command = (i: number) => ({ kind: "wizardVolume", classId: ID, rowId: sheet.inventory.items[i].rowId, expected: sheet.revisions,
      action: { kind: "enhance", spell: spell.id, confirmed: true } });
    sheet = await made.run(sheet, { kind: "cast", sourceId, spellId: spell.id, payment: { kind: "freeUse", poolId: spell.freeUsePoolId } });
    expect(sheet.play.wizards?.[0].cast?.volumes).toEqual([sheet.inventory.items[1].rowId]);
    await made.command(command(0)).expect(409);
    sheet = await made.cast(sheet, spell.name, 2, { phantasmal: true });
    await made.command(command(0)).expect(409);
    sheet = await made.cast(sheet, spell.name, 2);
    await made.command(command(1)).expect(409);
    sheet = await made.run(sheet, command(0));
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([2, 3]);
    await made.command(command(0)).expect(409);
  });

  test("Splintered Summons produces two creatures so the Codex cannot charge for either", async () => {
    const made = await wizardWorld(["Summon Fey"], ["Conjurer", "AU"]);
    const [codex] = await wizardItems(made, ["Planecaller's Codex"], "TCE");
    let sheet = await made.start(14);
    sheet = await made.book(sheet, { kind: "copy", spellId: made.ids["Summon Fey"], from: "book", payment: "paid" });
    await made.prepare(sheet, "Summon Fey");
    await made.replaceInventory([{ ...codex, equipped: true }]);
    sheet = await attune(made, await made.read(), 0);
    sheet = await made.cast(sheet, "Summon Fey", 3, { splinter: true });
    const rowId = sheet.inventory.items[0].rowId;
    expect(sheet.play.wizards?.[0].cast?.volumes).toBeUndefined();
    await made.command({ kind: "wizardVolume", classId: ID, rowId, expected: sheet.revisions,
      action: { kind: "enhance", spell: held(sheet, "Summon Fey").id, confirmed: true, oneCreature: true } }).expect(409);
    expect(volumeCharges((await made.read()).inventory.items[0])).toBe(3);
  });

  test("the Tome requires a written spell, once per dawn even when unprepared. Erasing affects this book only", async () => {
    const made = await equipped(["Tome of the Stilled Tongue"], ["Shield"], ["Fireball"], [], "XDMG");
    let sheet = await made.book(made.sheet, { kind: "copy", from: "book", spellId: made.ids.Fireball, payment: "paid" });
    const spell = held(sheet, "Fireball").id;
    const cast = { kind: "tome", spell } as const;
    await made.denied(sheet, 0, cast);
    sheet = await made.use(sheet, 0, { kind: "write", spells: [spell], payment: "paid" });
    sheet = await made.use(sheet, 0, cast);
    expect(held(sheet, "Fireball").prepared).toBe(false);
    expect(sheet.play.spent["slot:3"]).toBeUndefined();
    sheet = await made.rest(await made.read(), "long");
    await made.denied(sheet, 0, cast);
    sheet = await made.run(sheet, { kind: "rest", rest: { kind: "long", dawn: true, completed: true } });
    sheet = await made.use(sheet, 0, cast);
    sheet = await made.use(sheet, 0, { kind: "erase", confirmed: true });
    expect(held(sheet, "Fireball")).toMatchObject({ inSpellbook: true, prepared: false });
    expect(held(sheet, "Fireball").inVolume).toBeUndefined();
  });
});
