import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { pinnedData } from "../../support/pinnedPcCatalog.js";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import type { WizardVolumeAction } from "shared/DTO/pcSheets/wizard.js";
import { reconcileWizardInventory, volumeCharges } from "shared/domain/encounters/dnd5e/pcWizard/volumePowers.js";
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
        volumes: [{ rowId: second.rowId, spells: [] }] }] };
    expect(reconcileWizardInventory(sheet, paid, [second, first])).toBe(paid);
    for (const items of [[{ ...first, copy: { ...first.copy, attuned: undefined } }, second], [second]]) {
      const released = reconcileWizardInventory(sheet, paid, items);
      expect(released.preparedSpellIds).toEqual([glyph, lock]);
      expect(released.wizards?.[0].grimoire).toBeUndefined();
      expect(released.spent["slot:5"]).toBe(1);
    }
    const active = reconcileWizardInventory(sheet, paid, [first]);
    expect(active.preparedSpellIds).toEqual([glyph, alarm]);
    expect(active.wizards?.[0].grimoire).toEqual(extra);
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
  const study = (from: string, to: string) => ({ kind: "study", replace: held(sheet, from).id, spell: held(sheet, to).id, studied: true } as const);
  return { ...made, sheet, use, commandVolume: command, denied, study };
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

  test("study checks the actual printed school, book and chargeand recharge at dawn", async () => {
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
    sheet = await made.use(sheet, 0, made.study("Fireball", "Magic Missile"));
    sheet = await made.use(sheet, 0, made.study("Magic Missile", "Fireball"));
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([0, 3, 3]);
    await made.denied(sheet, 0, made.study("Grease", "Magic Missile"));
    sheet = await made.rest(await made.read(), "long");
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([0, 3, 3]);
    sheet = await made.run(sheet, { kind: "rest", rest: { kind: "long", dawn: true, completed: true } });
    expect(volumeCharges(sheet.inventory.items[0])).toBeGreaterThan(0);
    sheet = await made.use(sheet, 1, made.study("Grease", "Enthrall"));
    expect(sheet.inventory.items.map(volumeCharges).slice(1)).toEqual([2, 3]);
    sheet = await unbind(made, sheet, 1);
    expect(held(sheet, "Enthrall")).toBeUndefined();
  });

  test("written pages belong to one copy, the Verses can be sealed and the Chronicle can study any school", async () => {
    const made = await equipped(["Crystalline Chronicle", "Protective Verses", "Duplicitous Manuscript"],
      ["Shield", "Silent Image", "Grease"], ["Detect Thoughts", "Mirror Image", "Arcane Lock", "Flaming Sphere"]);
    let sheet = made.sheet;
    const write = { kind: "write", spells: [held(sheet, "Shield").id], payment: "paid" } as const;
    sheet = await made.use(sheet, 0, { ...write, spells: [...write.spells] });
    await made.denied(sheet, 0, { ...write, spells: [...write.spells] });
    sheet = await made.use(sheet, 1, { kind: "seal" });
    expect(sheet.play.wizards?.[0].volumes?.find(row => row.rowId === sheet.inventory.items[1].rowId)?.sealed).toBe(true);
    sheet = await made.use(sheet, 1, { kind: "unseal" });
    sheet = await made.use(sheet, 0, made.study("Shield", "Detect Thoughts"));
    await made.denied(sheet, 1, made.study("Detect Thoughts", "Shield"));
    sheet = await made.use(sheet, 0, made.study("Detect Thoughts", "Shield"));
    expect(sheet.inventory.items.map(volumeCharges)).toEqual([1, 3, 3]);
    sheet = await made.play(sheet, { kind: "loseBook" });
    expect(held(sheet, "Shield").inSpellbook).toBe(true);
    sheet = await unbind(made, sheet, 0);
    expect(held(sheet, "Shield").inSpellbook).toBe(false);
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
