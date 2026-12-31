import type { RowDataPacket } from "mysql2/promise";
import { expect, test, vi } from "vitest";
import type { PcCatalogOptionDetail, PcCatalogWriteResult } from "shared/DTO/pcCatalog/types.js";
import type { OptionRef, OptionResolveResult } from "shared/domain/dnd5e/references.js";
import { dnd5ePool } from "../../../src/db.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan, readPcOptionPrintings } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { buildOptionLookup } from "src/imports/5etools/convert/replacements.js";
import { createSourceFilter } from "src/imports/5etools/convert/source-filter.js";
import { pcCatalogFixtureInputs, pcCatalogFixtures } from "../../fixtures/5eToolsPcCatalog.js";
import { createCompendium } from "../../support/compendium.js";

const ALERT = "feat:alert|xphb";
const ARCHERY = "feat:archery|xphb";
const SCOUT = "feat:scout|xphb";
const CHAMPION = "subclass:champion|fighter|xphb|xphb";

/** The fixture catalog, where Archery's official text links to Alert. */
function runImport({ scout = false, links = true, champion = "Champion", force = false, only = "", continueOnError = true } = {}) {
  const fixtures = pcCatalogFixtures();
  fixtures.fighter.subclass[0].name = champion;
  Object.assign(fixtures.feats.feat.find(feat => feat.name === "Archery")!, { entries: ["Shoot well. See {@feat Alert|XPHB|the watchful}."] });
  if (scout) fixtures.feats.feat.splice(2, 0, { name: "Scout", source: "XPHB", category: "O", entries: ["Look around."] });
  const [inputs, filter] = [pcCatalogFixtureInputs(fixtures), createSourceFilter({ only: ["XPHB"] })];
  const plan = buildPcCatalogImportPlan(inputs, filter, links ? { option: buildOptionLookup(readPcOptionPrintings(inputs, filter)) } : {});
  expect(plan.invalid).toEqual([]);
  if (only) plan.rows = plan.rows.filter(row => row.key === only);
  return import5eToolsPcCatalog(plan, { revision: "rename-revision", mode: "upsert", continueOnError, force });
}

/** Every column of the options, their links and the other families' texts, in a fixed order. */
async function dump() {
  const stored: Record<string, RowDataPacket[]> = {};
  for (const [table, order] of Object.entries({
    pc_catalog_options: "id", pc_catalog_relations: "option_id, position", items: "id", spells: "id", entities: "id", entity_traits: "id",
  })) {
    stored[table] = (await dnd5ePool.query<RowDataPacket[]>(`SELECT * FROM dnd5e.${table} ORDER BY ${order}`))[0].map(row => ({ ...row }));
  }
  return stored;
}

/** The imported catalog and short reads and writes of its options through the API. */
async function imported() {
  const api = await createCompendium();
  const { send, player, campaign } = api;
  expect((await runImport()).failed).toEqual([]);
  const row = async (key: string) => {
    const [[found]] = await dnd5ePool.execute<Array<RowDataPacket & { id: number; name: string; revision: number; locally_edited: number; official: unknown }>>(
      "SELECT id, name, source, kind, revision, locally_edited, official FROM dnd5e.pc_catalog_options WHERE import_key = ?", [key]);
    return found;
  };
  const detail = async (id: number) => (await send("get", `/pc-options/${id}`).expect(200)).body as PcCatalogOptionDetail;
  return {
    ...api, row, detail,
    text: async (id: number) => (await detail(id)).sections[0]?.text,
    edit: async (key: string, patch: object) => {
      const { id } = await row(key);
      const { revision, authoring } = await detail(id);
      return (await send("put", `/pc-options/${id}`, { ...authoring, ...patch, expectedRevision: revision }).expect(200)).body as PcCatalogWriteResult;
    },
    /** The ID each reference opens for a player. */
    opens: async (...refs: OptionRef[]) => ((await send("post", `/pc-options/resolve?campaignId=${campaign.id}`, { refs }, player.token).expect(200))
      .body as OptionResolveResult).results.map(result => result.option?.id ?? null),
  };
}

test("a forced import that puts an option's name back repairs its references in all four families, and the next run writes nothing", async () => {
  const { send, row, text, edit, opens, createOption, createItem, createEntity } = await imported();
  const official = "Ask {@option Alert|XPHB|feat|the watch}, {@option Alert||feat} or {@option Alert}.";
  const renamed = "Ask {@option Vigil|HB|feat|the watch}, {@option Vigil||feat} or {@option Vigil}.";
  const { id } = await row(ALERT);
  const feat = await createOption("Lookout", { description: official });
  const item = await createItem("Horn", { details: { description: official } });
  const entity = await createEntity("Keeper", { traits: [{ name: "Training", description: official }] });
  const { spell } = (await send("post", "/spells", {
    name: "Watch Call", source: "HB", level: 1, school: "evocation", ritual: false, concentration: false, castingTime: "1 action", castingUnit: "action",
    range: "Self", components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: "Instantaneous", description: official,
    classes: [], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { spell: { id: number } };
  const texts = async () => Promise.all([`/pc-options/${feat.id}`, `/items/${item.id}`, `/entities/${entity.templateId}`, `/spells/${spell.id}`]
    .map(async path => JSON.stringify((await send("get", path).expect(200)).body)));
  const archery = await row(ARCHERY);
  const archeryText = await text(archery.id);
  expect(archeryText).toContain("{@option Alert|XPHB|feat|the watchful}");

  // Archery's text names Alert too, and the repair does not mark it edited.
  expect((await edit(ALERT, { name: "Vigil", source: "HB" })).renamed).toMatchObject({ options: 2, items: 1, entities: 1, spells: 1 });
  for (const body of await texts()) expect(body).toContain(renamed);
  const edited = await dump();

  // An ordinary run leaves the edited option and what refers to it.
  expect(await runImport()).toMatchObject({ inserted: 0, updated: 0, skipped: 1, edited: [{ name: "Alert", source: "XPHB" }], failed: [] });
  expect(await dump()).toEqual(edited);

  const total = edited.pc_catalog_options.length - 1;
  // The repaired Archery is no update of its own.
  expect(await runImport({ force: true })).toMatchObject({ inserted: 0, updated: 1, unchanged: total - 1, skipped: 0, edited: [], failed: [] });
  for (const body of await texts()) expect(body).toContain(official);
  expect(await opens({ name: "Alert", source: "XPHB", kind: "feat" }, { name: "Alert", kind: "feat" }, { name: "Vigil" })).toEqual([id, id, null]);
  expect(await row(ALERT)).toMatchObject({ id, name: "Alert", locally_edited: 0 });
  expect(await text(archery.id)).toBe(archeryText);
  // One revision for each repair, and its own official version as it was.
  expect(await row(ARCHERY)).toEqual({ ...archery, revision: archery.revision + 2 });

  await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET updated_at = '2020-01-01 00:00:00'");
  const settled = await dump();
  for (const force of [false, true]) {
    expect(await runImport({ force })).toMatchObject({ updated: 0, unchanged: total, skipped: 0, failed: [] });
    expect(await dump()).toEqual(settled);
  }
});

test("an ordinary import follows a name that changed upstream under the same key", async () => {
  const { row, text, opens, createOption } = await imported();
  const { id, revision } = await row(CHAMPION);
  const feat = await createOption("Squire", { description: "Serve a {@option Champion|XPHB|subclass|great fighter} with {@option Champion|XPHB|subclassFeature}." });

  expect(await runImport({ champion: "Path of the Champion" })).toMatchObject({ inserted: 0, updated: 1, skipped: 0, failed: [] });
  expect(await row(CHAMPION)).toMatchObject({ id, name: "Path of the Champion", revision: revision + 1, locally_edited: 0 });
  // The feature with the same name keeps its reference.
  expect(await text(feat.id))
    .toBe("Serve a {@option Path of the Champion|XPHB|subclass|great fighter} with {@option Champion|XPHB|subclassFeature}.");
  expect(await opens({ name: "Path of the Champion", source: "XPHB", kind: "subclass" })).toEqual([id]);
  expect(await runImport({ champion: "Path of the Champion" })).toMatchObject({ updated: 0, failed: [] });
});

test("a forced import repairs the kind in a reference, or changes nothing while a link holds the kind", async () => {
  const { send, row, text, edit, createOption } = await imported();
  const feat = await createOption("Lookout", { description: "Take {@option Alert|XPHB|feat}." });
  const { id } = await row(ALERT);
  // Archery links to Alert as well, which would hold its kind.
  await edit(ARCHERY, { references: [], sections: [], description: "Shoot well." });
  await send("put", `/pc-options/${id}`, { expectedRevision: (await row(ALERT)).revision, kind: "optionalFeature", name: "Vigil", source: "XPHB", description: "Watch." }).expect(200);
  const renamed = "Take {@option Vigil|XPHB|optionalFeature}.";
  expect(await text(feat.id)).toBe(renamed);
  const holder = await createOption("Holder", { references: [{ relation: "mention", optionId: id }] });
  const before = await dump();

  expect(await runImport({ force: true, only: ALERT })).toMatchObject({ updated: 0, failed: [{ key: ALERT, message: expect.stringContaining("cannot change kind") as string }] });
  expect(await dump()).toEqual(before);

  await send("delete", `/pc-options/${holder.id}`).expect(204);
  expect(await runImport({ force: true, only: ALERT })).toMatchObject({ updated: 1, failed: [] });
  expect(await row(ALERT)).toMatchObject({ id, name: "Alert", kind: "feat" });
  expect(await text(feat.id)).toBe("Take {@option Alert|XPHB|feat}.");
});

test("references stay when another option took the official name, or when the restored option is deleted", async () => {
  const { send, row, text, edit, createOption } = await imported();
  const feat = await createOption("Lookout", { description: "Take {@option Alert|XPHB|feat}." });
  const { id } = await row(ALERT);
  await edit(ALERT, { name: "Vigil" });
  const renamed = "Take {@option Vigil|XPHB|feat}.";
  expect(await text(feat.id)).toBe(renamed);

  // A tag with the official name would now fit both, so it keeps the name that meant only this one.
  const namesake = await createOption("Alert", { source: "XPHB" });
  expect(await runImport({ force: true, only: ALERT })).toMatchObject({ updated: 1, failed: [] });
  expect(await row(ALERT)).toMatchObject({ id, name: "Alert" });
  expect(await text(feat.id)).toBe(renamed);

  await send("delete", `/pc-options/${namesake.id}`).expect(204);
  await edit(ALERT, { name: "Vigil" });
  await send("delete", `/pc-options/${id}`).expect(204);
  expect(await runImport({ force: true, only: ALERT })).toMatchObject({ updated: 1, failed: [] });
  expect(await row(ALERT)).toMatchObject({ id, name: "Alert" });
  await send("get", `/pc-options/${id}`).expect(404);
  expect(await text(feat.id)).toBe(renamed);
});

test("a failure during the repair leaves the option and its references as they were", async () => {
  const { edit, createOption, createItem, createEntity } = await imported();
  const description = "Take {@option Alert|XPHB|feat}.";
  await createOption("Lookout", { description });
  await createItem("Horn", { details: { description } });
  await createEntity("Keeper", { traits: [{ name: "Training", description }] });
  await edit(ALERT, { name: "Vigil" });
  const before = await dump();
  // The repair writes the creature before it reaches the item.
  await dnd5ePool.query(`CREATE TRIGGER dnd5e.items_test_repair_failure BEFORE UPDATE ON dnd5e.items
    FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'fixture repair failure'`);
  try {
    expect(await runImport({ force: true, only: ALERT })).toMatchObject({ updated: 0, failed: [{ key: ALERT, message: "fixture repair failure" }] });
    expect(await dump()).toEqual(before);
  } finally {
    await dnd5ePool.query("DROP TRIGGER dnd5e.items_test_repair_failure");
  }
});

test("a rename that commits after the import planned its own starts the option again, counted once", async () => {
  const { row, text, edit, createOption } = await imported();
  const { id } = await row(ALERT);
  const feat = await createOption("Lookout", { description: "Take {@option Alert|XPHB|feat}." });
  await edit(ALERT, { name: "Vigil" });
  const renamer = await dnd5ePool.getConnection();
  let pending: ReturnType<typeof runImport> | undefined;
  try {
    await renamer.beginTransaction();
    // As the app repairs the reference with the rename.
    await renamer.execute("UPDATE dnd5e.pc_catalog_options SET name = 'Third Watch' WHERE id = ?", [id]);
    await renamer.execute("UPDATE dnd5e.pc_catalog_options SET content = REPLACE(content, 'Vigil', 'Third Watch') WHERE id = ?", [feat.id]);
    pending = runImport({ force: true, only: ALERT });
    await vi.waitFor(async () => {
      const [waits] = await dnd5ePool.query<RowDataPacket[]>("SELECT 1 FROM performance_schema.data_lock_waits");
      expect(waits).not.toHaveLength(0);
    }, { timeout: 5000, interval: 20 });
    await renamer.commit();
  } finally {
    await renamer.rollback();
    renamer.release();
    await pending;
  }
  expect(await pending).toMatchObject({ updated: 1, failed: [] });
  expect(await row(ALERT)).toMatchObject({ id, name: "Alert", locally_edited: 0 });
  expect(await text(feat.id)).toBe("Take {@option Alert|XPHB|feat}.");
});

test("official text restored in a forced run keeps its links when an option gives up the name they use", async () => {
  const { row, text, edit, opens } = await imported();
  expect((await runImport({ scout: true })).failed).toEqual([]);
  const { id } = await row(ALERT);
  const archery = await row(ARCHERY);
  const link = "{@option Alert|XPHB|feat|the watchful}";

  // Archery itself, or Scout after it in the plan, has the name that Archery's official text uses for Alert.
  await edit(ALERT, { name: "Vigil" });
  await edit(ARCHERY, { name: "Alert" });
  const renamed = await row(ARCHERY);
  expect(await runImport({ scout: true, force: true })).toMatchObject({ updated: 2, failed: [] });
  expect(await text(archery.id)).toContain(link);
  expect((await row(ARCHERY)).revision).toBe(renamed.revision + 1);

  await edit(ALERT, { name: "Vigil" });
  await edit(SCOUT, { name: "Alert" });
  await edit(ARCHERY, { name: "Bow" });
  expect(await runImport({ scout: true, force: true })).toMatchObject({ updated: 3, failed: [] });
  expect(await text(archery.id)).toContain(link);
  expect(await opens({ name: "Alert", source: "XPHB", kind: "feat" })).toEqual([id]);
});

test("references follow each option back when options hold each other's official names", async () => {
  const { row, text, edit, createOption } = await imported();
  expect((await runImport({ scout: true })).failed).toEqual([]);
  const official = "Take {@option Alert|XPHB|feat|gift}, {@option Scout||feat} or {@option Archery}.";
  const feat = await createOption("Witness", { description: official });
  // In plan order Archery, Scout, Alert: each one's name is held by the next.
  await edit(ARCHERY, { name: "Bow" });
  await edit(SCOUT, { name: "Archery" });
  await edit(ALERT, { name: "Scout" });
  expect(await text(feat.id)).toBe("Take {@option Scout|XPHB|feat|gift}, {@option Archery||feat} or {@option Bow}.");

  expect(await runImport({ scout: true, force: true })).toMatchObject({ updated: 3, skipped: 0, failed: [] });
  expect(await text(feat.id)).toBe(official);
  expect([await row(ARCHERY), await row(SCOUT), await row(ALERT)].map(({ name }) => name)).toEqual(["Archery", "Scout", "Alert"]);
  expect(await runImport({ scout: true, force: true })).toMatchObject({ updated: 0, failed: [] });
});

test("two options that swapped names both get them back", async () => {
  const { row, edit } = await imported();
  await edit(ALERT, { name: "Vigil" });
  await edit(ARCHERY, { name: "Alert" });
  await edit(ALERT, { name: "Archery" });
  expect(await runImport({ force: true })).toMatchObject({ updated: 2, failed: [] });
  expect([await row(ALERT), await row(ARCHERY)].map(({ name }) => name)).toEqual(["Alert", "Archery"]);
});

test("links added to official text keep their target when a later option gives up the name they use", async () => {
  const { row, text, edit } = await imported();
  await runImport({ scout: true, links: false });
  const archery = await row(ARCHERY);
  expect(await text(archery.id)).not.toContain("{@option");
  await edit(ALERT, { name: "Vigil" });
  await edit(SCOUT, { name: "Alert" });
  expect((await runImport({ scout: true, force: true })).failed).toEqual([]);
  expect(await text(archery.id)).toContain("{@option Alert|XPHB|feat|the watchful}");
  // Links alone are no change of the option's words.
  expect((await row(ARCHERY)).revision).toBe(archery.revision);
});

test("a new option waits for its name until the option that holds it is renamed", async () => {
  const { row, text, edit, opens, createOption } = await imported();
  const { id } = await row(ALERT);
  const feat = await createOption("Witness", { description: "Take {@option Alert|XPHB|feat|gift}." });
  await edit(ALERT, { name: "Scout" });
  expect(await runImport({ scout: true, force: true })).toMatchObject({ inserted: 1, updated: 1, failed: [] });
  expect(await text(feat.id)).toBe("Take {@option Alert|XPHB|feat|gift}.");
  expect(await opens({ name: "Alert", source: "XPHB", kind: "feat" }, { name: "Scout", kind: "feat" })).toEqual([id, (await row(SCOUT)).id]);
});

test("an option that waits for a name still releases the link that holds the other's kind", async () => {
  const { send, row, edit } = await imported();
  await runImport({ scout: true });
  await edit(ALERT, { name: "Vigil" });
  const scout = await row(SCOUT);
  await send("put", `/pc-options/${scout.id}`, { expectedRevision: scout.revision, kind: "optionalFeature", name: "Alert", source: "XPHB", description: "Look." }).expect(200);
  await edit(ALERT, { references: [{ relation: "mention", optionId: scout.id }] });
  expect(await runImport({ scout: true, force: true, continueOnError: false })).toMatchObject({ updated: 2, failed: [] });
  expect([await row(ALERT), await row(SCOUT)].map(({ name, kind }) => [name, kind])).toEqual([["Alert", "feat"], ["Scout", "feat"]]);
});

test("a save between two rows of the import is repaired like any other text", async () => {
  const { send, row, text, edit } = await imported();
  await runImport({ scout: true });
  const [archery, scout] = [await row(ARCHERY), await row(SCOUT)];
  await edit(ALERT, { name: "Vigil" });
  await edit(ARCHERY, { name: "Bow" });
  // Scout comes between Archery and Alert, so its lock pauses the import after Archery.
  const holder = await dnd5ePool.getConnection();
  let pending: ReturnType<typeof runImport> | undefined;
  try {
    await holder.beginTransaction();
    await holder.execute("SELECT id FROM dnd5e.pc_catalog_options WHERE id = ? FOR UPDATE", [scout.id]);
    pending = runImport({ scout: true, force: true });
    await vi.waitFor(async () => expect((await row(ARCHERY)).name).toBe("Archery"), { timeout: 5000, interval: 20 });
    await send("put", `/pc-options/${archery.id}`, { expectedRevision: (await row(ARCHERY)).revision, kind: "feat", name: "Archery", source: "XPHB", description: "Now take {@option Vigil|XPHB|feat}." }).expect(200);
    await holder.commit();
  } finally {
    await holder.rollback();
    holder.release();
    await pending;
  }
  expect((await pending).failed).toEqual([]);
  expect(await text(archery.id)).toBe("Now take {@option Alert|XPHB|feat}.");
});
