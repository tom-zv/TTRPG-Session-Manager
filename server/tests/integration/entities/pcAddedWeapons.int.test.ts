import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import type { ItemListResult } from "shared/domain/dnd5e/item.js";
import type { PcAttack, PcBuild, PcFeatureChoice, PcSheet } from "shared/DTO/pcSheets/types.js";
import { pcUpdatedWeaponCopy } from "shared/domain/encounters/dnd5e/pcItemEffects.js";
import { import5eToolsItems } from "src/imports/5etools/5eToolsItemImportService.js";
import { buildItemImportPlan } from "src/imports/5etools/convert/item-converter.js";
import { asToken } from "../../support/http.js";
import { ID } from "../../support/pcAcquireSetup.js";
import { picks, pinnedClasses, pinnedData, pinnedWorld } from "../../support/pinnedPcCatalog.js";

// An attack added from Gear follows the sheet through real saves: the revised Ranger, Archery and Longbow of the pinned import.

type Row = { name: string; source: string };
const records = (file: string) => JSON.parse(readFileSync(join(pinnedData, `${file}.json`), "utf8")) as Record<string, Row[]>;
const taken = (name: string) => (row: Row) => row.name === name && row.source === "XPHB";

async function world() {
  const base = records("items-base");
  const app = await pinnedWorld({
    classFile: pinnedClasses(["ranger", "XPHB"]), throughLevel: 2, baseItems: base.baseitem, feats: records("feats").feat.filter(taken("Archery")),
  });
  const plan = buildItemImportPlan({ base: { ...base, baseitem: base.baseitem.filter(row => taken("Longbow")(row) || taken("Longsword")(row)) }, items: { item: [] }, variants: { magicvariant: [] } });
  expect((await import5eToolsItems(plan, { revision: "pinned" })).failed).toBe(0);
  const listed = await asToken(app.http.get("/api/dnd5e/items?specifics=true&limit=100"), app.gm.token).expect(200);
  const itemId = (name: string) => (listed.body as ItemListResult).items.find(item => item.name === name)!.id;

  const [ranger, archery] = [await app.option("class", "Ranger"), await app.option("feat", "Archery")];
  const style = ranger.choices.find(choice => "filter" in choice && "families" in choice.filter && choice.filter.families.includes("FS"))!.key;
  /** Saves the Ranger at this level as a level-up does, with these answers. */
  const level = async (to: number, answers: PcFeatureChoice[] = []) => {
    const sheet = await app.read();
    const { build } = app.levelTo(sheet, ranger, to);
    return app.saved([app.asks({ build, entity: sheet.entity }, ranger, answers)], { build });
  };
  const learnArchery = () => level(2, [picks(style, [`new-${archery.id}`, "Archery", { catalogId: archery.id }])]);
  const forget = () => app.undo(2, [ranger, archery]);

  const carry = (equipped: boolean, rowId?: string, item = "Longbow", name = item) =>
    app.replaceInventory([{ name, quantity: 1, itemId: itemId(item), equipped, ...(rowId ? { rowId } : {}) }]);
  const put = async (edit: (build: PcBuild) => PcBuild) => {
    const sheet = await app.read();
    return app.save({ expectedRevision: sheet.revisions.build, build: edit(sheet.build) }, app.owner.token);
  };
  /** Gear's Add attack, by the character's own player. */
  const add = async () => {
    const { calculated: { suggestedAttacks: [{ stored }] } } = await app.read();
    await put(build => ({ ...build, attacks: [stored] })).then(response => expect(response.status).toBe(200));
    return stored;
  };
  /** Changes the added attack as a client would send it. */
  const send = (edit: (attack: PcAttack) => PcAttack) => put(build => ({ ...build, attacks: build.attacks.map(edit) }));
  return { ...app, level, learnArchery, forget, carry, add, send };
}
const line = ({ calculated: { attacks } }: PcSheet) => attacks.map(({ rollValue, damageValues }) => `+${rollValue} ${damageValues[0].expression}`);
const styled = ({ build }: PcSheet) => build.features.some(feature => feature.name === "Archery");
const unmarked = ({ followsItem: _mark, ...attack }: PcAttack): PcAttack => attack;
const adjusted = (attack: PcAttack, adjustment: number): PcAttack => ({ ...attack, roll: { ...attack.roll, adjustment } as PcAttack["roll"] });

describe.skipIf(!existsSync(pinnedData))("an attack added from Gear", () => {
  test("a Longbow added at Ranger 1 gains Archery at 2, loses it on Undo and has it again when the level is retaken", async () => {
    const made = await world();
    await made.level(1);
    await made.carry(true);
    const stored = await made.add();
    // Dexterity 14 and proficiency 2.
    expect(line(await made.read())).toEqual(["+4 1d8+2"]);

    const seen = [];
    for (const step of [made.learnArchery, made.forget, made.learnArchery]) {
      await step();
      const [player, gm] = [await made.read(), await made.read(made.gm.token)];
      expect(line(gm)).toEqual(line(player));
      seen.push([styled(player), ...line(player)]);
    }
    expect(seen).toEqual([[true, "+6 1d8+2"], [false, "+4 1d8+2"], [true, "+6 1d8+2"]]);
    // The build held the weapon alone throughout, and saving what was read changes nothing.
    expect((await made.stored())!.build.attacks).toEqual([stored]);
    const { before, after } = await made.unchanged();
    expect([line(after), after.build.attacks, after.revisions]).toEqual([line(before), [stored], before.revisions]);

    // Put away it reads the same; gone from Gear the attack stays with the weapon's own numbers.
    const { rowId } = after.inventory.items[0];
    await made.carry(false, rowId);
    expect(line(await made.read())).toEqual(["+6 1d8+2"]);
    await made.replaceInventory([]);
    expect(line(await made.read())).toEqual(["+4 1d8+2"]);
  });

  test("a Gear row linked to another weapon leaves the attack at its own numbers, and the replacement can be adopted", async () => {
    const made = await world();
    await made.level(1);
    await made.learnArchery();
    await made.carry(true, undefined, "Longsword");
    const sword = await made.add();
    const own = line(await made.read());
    const { rowId } = (await made.read()).inventory.items[0];
    for (const equipped of [true, false]) {
      // The same row, as Change catalog link saves it.
      await made.carry(equipped, rowId, "Longbow", "Longsword");
      const [player, gm] = [await made.read(), await made.read(made.gm.token)];
      expect([player.inventory.items[0].rowId, line(player), line(gm)]).toEqual([rowId, own, own]);
    }
    await made.carry(true, rowId, "Longbow", "Trusty");
    const { calculated: { suggestedAttacks: [{ stored }] } } = await made.read();
    await made.send(attack => pcUpdatedWeaponCopy(attack, stored)).then(response => expect(response.status).toBe(200));
    const adopted = await made.read();
    expect([line(adopted), adopted.build.attacks[0]]).toMatchObject([["+6 1d8+2"], { name: sword.name, roll: { ability: "dex" }, damage: [{ type: "piercing" }] }]);
    // A rename and an equip change are no new link.
    await made.carry(false, rowId, "Longbow", "Renamed");
    expect(line(await made.read())).toEqual(["+6 1d8+2"]);
  });

  test("a save that leaves the mark out keeps the total, and one that also changes the numbers is refused, whichever total it means", async () => {
    const made = await world();
    await made.level(1);
    await made.learnArchery();
    await made.carry(true);
    const stored = await made.add();
    const renamed = await made.send(attack => ({ ...unmarked(attack), name: "Old bow", notes: "Hums" }));
    expect(renamed.status).toBe(200);
    expect([line(renamed.body as PcSheet), (await made.read()).build.attacks[0]]).toMatchObject([["+6 1d8+2"], { name: "Old bow", notes: "Hums", followsItem: stored.followsItem }]);

    const before = await made.stored();
    // A client that kept only the fields it knows and added 1, and one that still held a complete copy with Archery's 2 in it.
    for (const adjustment of [1, 2]) {
      const refused = await made.send(attack => adjusted(unmarked(attack), adjustment));
      expect([refused.status, (refused.body as { details: unknown[] }).details]).toMatchObject([400, [{ path: "build.attacks.0.followsItem" }]]);
    }
    expect(await made.stored()).toEqual(before);

    expect(line((await made.send(attack => adjusted(attack, 1))).body as PcSheet)).toEqual(["+7 1d8+2"]);
    const typed = await made.send(attack => ({ ...unmarked(attack), roll: { kind: "manual", text: "+11" } }));
    expect([typed.status, (typed.body as PcSheet).calculated.attacks[0].rollValue]).toEqual([200, "+11"]);
  });

  test("a copy saved before the mark keeps its numbers through levels, Undo and an unchanged save", async () => {
    const made = await world();
    await made.level(1);
    await made.learnArchery();
    await made.carry(true);
    await made.add();
    // As the older client wrote it: the complete numbers and no mark. Removed first, so nothing marked is held.
    const complete = adjusted(unmarked((await made.read()).build.attacks[0]), 2);
    await made.save({ expectedRevision: (await made.read()).revisions.build, build: { ...(await made.read()).build, attacks: [] } }, made.owner.token).expect(200);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, attacks: [complete] } }, made.owner.token).expect(200);
    expect(line(await made.read())).toEqual(["+6 1d8+2"]);
    await made.forget();
    const { after } = await made.unchanged();
    expect([line(after), after.build.attacks]).toEqual([["+6 1d8+2"], [complete]]);
    expect(after.build.classes.find(entry => entry.id === ID)?.level).toBe(1);
  });
});
