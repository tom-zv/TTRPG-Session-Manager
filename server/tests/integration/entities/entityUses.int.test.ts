import type { RowDataPacket } from "mysql2/promise";
import { expect, test } from "vitest";
import type { ActionUse } from "shared/domain/dnd5e/actionUse.js";
import type { DnD5eEntityDetails } from "shared/domain/encounters/dnd5e/entity.js";
import { dnd5ePool } from "src/db.js";
import type { FiveEToolsMonster } from "src/imports/5etools/convert/types.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { createCompendium } from "../../support/compendium.js";

const hold: ActionUse = { steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: { kind: "attack", reach: "melee" }, results: [{ on: "landed", kind: "effect" }] }],
  effect: { duration: { kind: "manual" }, conditions: [{ name: "grappled" }] } };
const claw = { name: "Claw", description: "Melee Attack Roll: +5. Hit: 5 Slashing damage.", actionType: "action", use: hold };

test("what an action and a trait leave is stored with them, goes along with a copy, and is refused when it says nothing", async () => {
  const t = await createCompendium();
  const drake = await t.createEntity("Drake", { actions: [claw], traits: [{ name: "Stench", description: "It reeks.", use: hold }] });
  const read = async (id: number) => ((await t.send("get", `/entities/${id}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  expect(await read(drake.templateId)).toMatchObject({ actions: [{ use: hold }], traits: [{ use: hold }] });
  const copy = ((await t.send("post", `/entities/${drake.templateId}/duplicate?campaignId=${t.campaign.id}`, {}).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  expect(await read(copy.templateId)).toMatchObject({ actions: [{ use: hold }], traits: [{ use: hold }] });
  const bad = await t.send("put", `/entities/${drake.templateId}`, { data: { actions: [{ ...claw, use: { steps: hold.steps } }] } }).expect(400);
  expect(bad.body).toMatchObject({ details: [{ path: "actions.0.use.steps.0.results.0" }] });
  expect((await read(drake.templateId)).actions).toMatchObject([{ use: hold }]);
});

test("a player who can read the creature is not told what its actions could leave", async () => {
  const t = await createCompendium();
  const drake = await t.createEntity("Drake", { actions: [claw], traits: [{ name: "Stench", description: "It reeks.", use: hold }] });
  const answer = await t.send("get", `/entities/${drake.templateId}?campaignId=${t.campaign.id}`, undefined, t.player.token).expect(200);
  expect(answer.body).toMatchObject({ entity: { actions: [{ name: "Claw" }] } });
  expect(answer.text).not.toContain("grappled");
});

test("a character that was a creature has nothing of it on its sheet", async () => {
  const t = await createCompendium();
  const drake = await t.createEntity("Drake", { role: "pc", actions: [claw], traits: [{ name: "Stench", description: "It reeks.", use: hold }] });
  const sheet = await t.send("get", `/entities/${drake.templateId}/pc-sheet?campaignId=${t.campaign.id}`).expect(200);
  expect(sheet.text).toContain("Claw");
  expect(sheet.text).not.toContain("grappled");
});

test("the import gives a creature of the book what its actions leave, and passes over one that the table edited", async () => {
  const t = await createCompendium();
  // A creature of the reviewed list, with a text of our own.
  const ghoul: FiveEToolsMonster = { name: "Ghoul", source: "XMM", action: [{ name: "Claw", entries: ["{@atkr m} {@hit 4}, reach 5 ft. {@h}4 ({@damage 1d4 + 2}) Slashing damage. {@actSave con} {@dc 10}, one creature. {@actSaveFail} It cannot move."] }] };
  const run = () => import5eToolsEntities([ghoul], { revision: "01b77a4f43acd1de2822250d1046f1a4d83334ec" });
  expect(await run()).toMatchObject({ inserted: 1 });
  const find = async () => {
    const [[row]] = await dnd5ePool.query<RowDataPacket[]>("SELECT id FROM entities WHERE import_key = 'ghoul|xmm'");
    return ((await t.send("get", `/entities/${row.id}`).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  };
  const imported = await find();
  expect(imported.actions).toMatchObject([{ use: { effect: { conditions: [{ name: "paralyzed" }] } } }]);
  expect(await run()).toMatchObject({ unchanged: 1 });
  await t.send("put", `/entities/${imported.templateId}`, { data: { actions: [{ ...imported.actions![0], use: hold }] } }).expect(200);
  expect(await run()).toMatchObject({ skipped: 1 });
  expect((await find()).actions).toMatchObject([{ use: hold }]);
});

test("a save that leaves the lists out keeps the spells, and what the traits and actions leave", async () => {
  const t = await createCompendium();
  const spellcasting = [{ name: "Spellcasting", descriptions: [], frequencyGroups: [{ frequency: "will", spells: [{ name: "Light" }] }] }];
  const drake = await t.createEntity("Drake", { actions: [claw], traits: [{ name: "Stench", description: "It reeks.", use: hold }], spellcasting });
  await t.send("put", `/entities/${drake.templateId}`, { data: { hp: 44 } }).expect(200);
  const { body } = await t.send("get", `/entities/${drake.templateId}`).expect(200);
  expect(body).toMatchObject({ entity: { hp: 44, actions: [{ use: hold }], traits: [{ use: hold }], spellcasting } });
});
