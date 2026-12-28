import { describe, expect, test } from "vitest";
import { ID } from "../../support/pcAcquireSetup.js";
import { asToken } from "../../support/http.js";
import { expected, hasWizard, held, sourceId, wizardItems, wizardWorld } from "../../support/wizard.js";

describe.skipIf(!hasWizard)("Wizard spellbook and spells after resting", () => {
  test("Arcane Recovery gains one level only from an attuned, visible Arcane Grimoire", async () => {
    const made = await wizardWorld(["Shield"]);
    const [book] = await wizardItems(made, ["+3 Arcane Grimoire"]);
    let sheet = await made.prepare(await made.start(1, ["Shield"]), "Shield");
    sheet = await made.cast(await made.cast(sheet, "Shield", 1), "Shield", 1);
    const recovery = { kind: "rest", rest: { kind: "short", completed: true, arcaneRecovery: {
      classId: ID, slots: [{ poolId: "slot:1", amount: 2 }],
    } } };
    await made.replaceInventory([{ name: book.name, quantity: 1, requiresAttunement: true }, book]);
    sheet = await made.read();
    const [custom, printed] = sheet.inventory.items;
    const attune = (rowId: string) => made.run(sheet, {
      kind: "attune", rowId, completedRest: true, prerequisiteMet: true,
      expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory },
    });
    const refused = () => made.command({ expected: expected(sheet), ...recovery }).expect(409);
    expect(custom.rules?.wizardBook).toBeUndefined();
    expect(printed.rules?.wizardBook).toBe("arcaneGrimoire");
    sheet = await attune(custom.rowId);
    await refused();
    sheet = await attune(printed.rowId);
    const visibility = (hidden: boolean) => asToken(made.http.put(`/api/dnd5e/items/${book.itemId}/visibility`), made.gm.token)
      .send({ scope: "library", hidden }).expect(200);
    await visibility(true);
    await refused();
    await visibility(false);
    sheet = await made.run(sheet, { kind: "endAttunement", rowId: printed.rowId, completedRest: true, expected: { inventory: sheet.revisions.inventory } });
    await refused();
    sheet = await attune(printed.rowId);
    sheet = await made.run(sheet, recovery);
    expect(sheet.play.spent["slot:1"]).toBeUndefined();
    expect((await made.read()).calculated.pools.find(pool => pool.kind === "arcaneRecovery")?.current).toBe(0);
  });

  test("a visible spell costs time and gold, a failed scroll is spent, and a repeated or stale copy does not charge", async () => {
    const made = await wizardWorld(["Detect Magic", "Shield", "Web", "Fire Bolt", "Light", "Alarm"]);
    let sheet = await made.start(1, ["Fire Bolt", "Shield"]);
    sheet = await made.run(sheet, { kind: "addCoin", coin: "pp", amount: 13, expected: { play: sheet.revisions.play } });
    const copy = { kind: "copy", spellId: made.ids["Detect Magic"], from: "scroll", arcana: 10, payment: "purse" } as const;
    const request = { kind: "wizardBook", expected: expected(sheet), classId: ID, action: copy };
    sheet = await made.book(sheet, copy);
    expect(sheet.play.wizards?.[0].lastCopy).toMatchObject({ minutes: 120, cost: 50, scroll: "failure" });
    expect(sheet.calculated.copperValue).toBe(8000);
    expect(held(sheet, "Detect Magic")).toBeUndefined();
    await made.command(request).expect(409);
    sheet = await made.book(sheet, { ...copy, arcana: 11 });
    const ritual = held(sheet, "Detect Magic");
    expect(ritual).toMatchObject({ ritual: true, inSpellbook: true, prepared: false, magic: { school: "divination" } });
    expect(sheet.calculated.copperValue).toBe(3000);
    const saved = await made.read();
    const house = await made.createSpell("Invented spell");
    await made.onList(house, made.wizard.id);
    await made.show("Alarm");
    for (const spellId of [made.ids["Detect Magic"], made.ids.Light, made.ids.Web, house, made.ids.Alarm]) {
      await made.command({ ...request, expected: expected(saved), action: { ...copy, spellId, payment: "paid", arcana: 30 } }).expect(409);
    }
    await made.show("Alarm", false);
    await made.command({ ...request, expected: expected(saved), action: { ...copy, spellId: made.ids.Alarm } }).expect(409);
    expect((await made.read()).revisions).toEqual(saved.revisions);
    sheet = await made.book(saved, { kind: "copy", from: "library", spellId: made.ids.Alarm, payment: "purse" });
    expect(sheet.calculated.copperValue).toBe(500);
    const cast = { kind: "cast", sourceId, spellId: ritual.id, payment: { kind: "ritual" } };
    await made.run(sheet, cast);
    sheet = await made.play(sheet, { kind: "backup", spells: [held(sheet, "Shield").id], payment: "paid" });
    sheet = await made.play(sheet, { kind: "loseBook" });
    expect(held(sheet, "Shield").inSpellbook).toBe(true);
    expect(held(sheet, "Detect Magic").inSpellbook).toBe(false);
    await made.command({ expected: expected(sheet), ...cast }).expect(409);
    sheet = await made.play(sheet, { kind: "findBook" });
    await made.run(sheet, cast);
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    expect(after.play).toEqual(before.play);
  });

  test("a replacement preserves the cantrip's award and cannot repeat without another Long Rest", async () => {
    const made = await wizardWorld(["Light", "Fire Bolt", "Ray of Frost", "Shield"]);
    let sheet = await made.start(1, ["Shield", "Light"]);
    const original = held(sheet, "Light").id;
    await made.refuse(sheet, { kind: "scribe", spell: original, payment: "paid" });
    sheet.build.training.tools.push("Calligrapher’s Supplies");
    sheet = await made.saved([], { build: sheet.build });
    sheet = await made.play(sheet, { kind: "scribe", spell: original, payment: "paid" });
    const action = { kind: "cantrip", replace: original, spellId: made.ids["Fire Bolt"] } as const;
    const refused = () => made.command({ kind: "wizardBook", expected: expected(sheet), classId: ID, action }).expect(409);
    await refused();
    sheet = await made.rest(sheet, "short");
    await refused();
    sheet = await made.rest(sheet, "long");
    sheet = await made.book(sheet, action);
    expect(held(sheet, "Light")).toBeUndefined();
    expect(sheet.play.wizards?.[0].scrolls).toMatchObject([{ name: "Light", level: 0, casterLevel: 1, count: 1 }]);
    await made.replaceInventory([{ name: "Studded Leather Armor", quantity: 1, category: "light armor", equipped: true }]);
    await made.refuse(sheet, { kind: "useScroll", index: 0 });
    expect((await made.read()).play.wizards?.[0].scrolls?.[0].count).toBe(1);
    await made.replaceInventory([]);
    sheet = await made.play(sheet, { kind: "useScroll", index: 0 });
    await made.refuse(sheet, { kind: "useScroll", index: 0 });
    expect(held(sheet, "Fire Bolt")).toMatchObject({ id: original, prepared: true, level: 0, magic: { school: "evocation" } });
    expect(sheet.build.levels?.[0].spells).toEqual([made.ids.Shield, made.ids["Fire Bolt"]]);
    await made.command({ kind: "wizardBook", classId: ID, expected: expected(sheet), action: { ...action, spellId: made.ids["Ray of Frost"] } }).expect(409);
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    expect(after.play).toEqual(before.play);
  });

  test("Undo of a grant returns earlier ordinary preparations in order without losing their book pages", async () => {
    const made = await wizardWorld(["Shield", "Magic Missile", "Burning Hands", "Web"]);
    let sheet = await made.start(18, ["Shield", "Magic Missile", "Burning Hands"]);
    sheet = await made.book(sheet, { kind: "copy", from: "book", spellId: made.ids.Web, payment: "paid" });
    const original = await made.prepare(sheet, "Shield", "Magic Missile", "Web", "Burning Hands");
    sheet = await made.take("Spell Mastery", [made.pick("spell-mastery-1", "Magic Missile"), made.pick("spell-mastery-2", "Web")]);
    expect(sheet.play.preparedSpellIds).toEqual([held(sheet, "Shield").id, held(sheet, "Burning Hands").id]);
    const { after } = await made.unchanged();
    expect(after.play.releasedPreparations).toHaveLength(2);
    const undone = await made.undo(18, [made.wizard, await made.option("classFeature", "Spell Mastery")]);
    expect(undone.play.preparedSpellIds).toEqual(original.play.preparedSpellIds);
    expect(undone.play.releasedPreparations).toBeUndefined();
    expect(held(undone, "Magic Missile")).toMatchObject({ prepared: true, inSpellbook: true });
    expect(held(undone, "Web")).toMatchObject({ prepared: true, inSpellbook: true });
  });

  test("Mastery replaces one action spell of its own rank and Undo removes only the prepared grant", async () => {
    const made = await wizardWorld(["Alarm", "Magic Missile", "Shield", "Burning Hands", "Web"]);
    let sheet = await made.start(18, ["Alarm", "Magic Missile", "Shield", "Burning Hands"]);
    sheet = await made.book(sheet, { kind: "copy", from: "book", spellId: made.ids.Web, payment: "paid" });
    const prepare = (name: string) => made.run(sheet, { kind: "setPrepared", sourceId, spellId: held(sheet, name).id, prepared: true });
    sheet = await prepare("Magic Missile");
    sheet = await prepare("Burning Hands");
    sheet = await made.take("Spell Mastery", [made.pick("spell-mastery-1", "Magic Missile"), made.pick("spell-mastery-2", "Web")]);
    expect(sheet.play.preparedSpellIds).toEqual([held(sheet, "Burning Hands").id]);
    const chosen = sheet.calculated.spells.find(row => row.binding && row.name === "Magic Missile")!;
    const action = { kind: "mastery", replace: chosen.id, spellId: made.ids["Burning Hands"] } as const;
    const refused = (spellId = action.spellId) => made.command({
      kind: "wizardBook", classId: ID, expected: expected(sheet), action: { ...action, spellId },
    }).expect(409);
    await refused();
    sheet = await made.rest(sheet, "long");
    await refused(made.ids.Web);
    await refused(made.ids.Shield);
    await refused(made.ids.Alarm);
    sheet = await made.book(sheet, action);
    expect(sheet.play.preparedSpellIds).toEqual([]);
    await refused(made.ids["Magic Missile"]);
    const grant = sheet.calculated.spells.find(row => row.id === chosen.id);
    expect(grant).toMatchObject({ name: "Burning Hands", eligible: true, prepared: true, rights: { atWill: true, withSlot: true } });
    await made.run(sheet, { kind: "cast", sourceId, spellId: chosen.id, payment: { kind: "atWill" } });
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    expect(after.play).toEqual(before.play);
    const undone = await made.undo(18, [made.wizard, await made.option("classFeature", "Spell Mastery")]);
    expect(undone.calculated.spells.some(row => row.binding)).toBe(false);
    expect(held(undone, "Web").inSpellbook).toBe(true);
    expect(held(undone, "Magic Missile").canPrepare).toBe(true);
  });

  test("Memorize Spell changes one selection, a prepared ritual survives loss, and unprepared pages cannot be rebuilt", async () => {
    const made = await wizardWorld(["Alarm", "Shield", "Detect Magic", "Magic Missile"]);
    let sheet = await made.start(5, ["Alarm", "Shield", "Detect Magic", "Magic Missile"]);
    const [alarm, shield, detect, missile] = ["Alarm", "Shield", "Detect Magic", "Magic Missile"].map(name => held(sheet, name).id);
    sheet = await made.rest(sheet, "long");
    sheet = await made.play(sheet, { kind: "prepare", spells: [shield, missile] });
    const unprepare = () => made.command({ kind: "setPrepared", sourceId, spellId: shield, prepared: false, expected: expected(sheet) }).expect(409);
    await unprepare();
    sheet = await made.run(sheet, { kind: "rest", rest: { kind: "long", completed: false, completedShortRest: {} } });
    const command = (action: object) => made.command({ kind: "wizard", classId: ID, expected: expected(sheet), action });
    await unprepare();
    await command({ kind: "prepare", spells: [alarm, detect] }).expect(409);
    sheet = await made.play(sheet, { kind: "prepare", spells: [shield, detect] });
    expect(sheet.play.preparedSpellIds).toEqual([shield, detect]);
    await command({ kind: "prepare", spells: [shield, alarm] }).expect(409);
    sheet = await made.play(sheet, { kind: "loseBook" });
    await made.run(sheet, { kind: "cast", sourceId, spellId: detect, payment: { kind: "ritual" } });
    await command({ kind: "rebuild", spells: [alarm], payment: "paid" }).expect(409);
    sheet = await made.play(sheet, { kind: "rebuild", spells: [detect], payment: "paid" });
    expect(held(sheet, "Detect Magic").inSpellbook).toBe(true);
    expect(held(sheet, "Alarm").canPrepare).toBe(false);
  });
});
