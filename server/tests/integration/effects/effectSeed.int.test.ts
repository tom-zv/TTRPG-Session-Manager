import { expect, test } from "vitest";
import type { LibraryEffect } from "shared/DTO/effects/library.js";
import { fetchEffects } from "src/api/compendium/effects/effectModel.js";
import { upsertCatalogEffect } from "src/api/compendium/effects/effectService.js";
import { dnd5ePool, withReadSnapshot, withTransaction } from "src/db.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsPcCatalog } from "src/imports/5etools/5eToolsPcCatalogImportService.js";
import { buildPcCatalogImportPlan } from "src/imports/5etools/convert/pc-catalog-converter.js";
import { compilePacks } from "src/imports/5etools/encounterEffects/compile.js";
import { enumerateInventory } from "src/imports/5etools/encounterEffects/inventory.js";
import { fixturePack } from "src/imports/5etools/encounterEffects/packTypes.js";
import { installPacks } from "src/imports/5etools/encounterEffects/seed.js";
import { createCompendium } from "../../support/compendium.js";

test("a second install keeps the ID and revision, then a hidden local edit resets to the latest baseline", async () => {
  const { campaign, player, send } = await createCompendium();
  const { inventory, pack, monster } = fixturePack();
  const [owner] = (await import5eToolsEntities([monster])).results;
  expect(owner.status).toBe("inserted");
  await send("put", `/entities/${owner.entityId}`, { data: { name: "Renamed Viper" } }).expect(200);
  const install = () => installPacks(compilePacks(inventory, [pack]));
  const first = await install();
  expect(first.unavailable).toEqual(["legendaryGroup:glass den|xmm"]);
  expect(await install()).toEqual(first);
  const [{ id }] = first.installed;
  const path = `/effects/${id}`;
  const scope = `?campaignId=${campaign.id}`;
  const read = () => send("get", path + scope, undefined, player.token);
  const preset = pack.effects[0].preset;
  expect((await send("get", "/effects" + scope, undefined, player.token).expect(200)).body)
    .toEqual([{ kind: "library", id, revision: 1, origin: "imported", preset, sourceLinks: [{ kind: "entity", id: owner.entityId }] }]);

  await send("put", path + scope, { revision: 1, patch: { name: "Local" } }).expect(200);
  await send("put", path + "/visibility" + scope, { revision: 2, scope: "campaign", hidden: true }).expect(200);
  preset.name = "Revised";
  expect(await install()).toEqual(first);
  expect((await send("get", path + scope).expect(200)).body).toMatchObject({
    id, revision: 4, preset: { ...preset, name: "Local" }, gm: { locallyEdited: true, hidden: true, overridden: true },
  });
  await read().expect(404);
  await send("post", path + "/reset" + scope, { revision: 4 }).expect(200);
  await read().expect(404);
  await send("put", path + "/visibility" + scope, { revision: 5, scope: "campaign", hidden: null }).expect(200);
  expect((await read().expect(200)).body.preset).toEqual(preset);
  await send("put", `/entities/${owner.entityId}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  const hidden = (await read().expect(200)).body;
  expect(hidden.preset.sources).toEqual([]);
  expect(hidden).not.toHaveProperty("sourceLinks");
});

test("a partial installation clears obsolete bindings and never adopts a namesake from an earlier edition", async () => {
  const { campaign, gm, player, send } = await createCompendium();
  const { inventory, pack, monster } = fixturePack();
  const [classic] = (await import5eToolsEntities([{ ...monster, source: "MM" }])).results;
  expect(classic.status).toBe("inserted");
  const install = () => installPacks(compilePacks(inventory, [pack]));
  const first = await install();
  const [{ id }] = first.installed;
  const read = async () => (await send("get", `/effects/${id}?campaignId=${campaign.id}`, undefined, player.token).expect(200)).body;
  const source = pack.effects[0].preset.sources![0];
  expect(first.unavailable).toContain(source.candidateId);
  expect((await read()).preset.sources).toEqual([]);

  const [revised] = (await import5eToolsEntities([monster])).results;
  expect(revised.status).toBe("inserted");
  expect((await install()).unavailable).not.toContain(source.candidateId);
  expect((await read()).preset.sources).toEqual([source]);
  await send("delete", `/entities/${revised.entityId}`).expect(200);
  expect(await install()).toEqual(first);
  const [row] = await withReadSnapshot(dnd5ePool, db =>
    fetchEffects(db, { userId: gm.user.id, isGm: true, campaignId: campaign.id }, id));
  expect(row.metadata.sourceBindings).toEqual([]);
  expect(row.preset.sources).toEqual([source]);
  expect((await read()).preset.sources).toEqual([]);
});

test("an incompatible installed feature rolls back an earlier preset in the same pack transaction", async () => {
  const { send } = await createCompendium();
  const { inventory, pack, monster } = fixturePack();
  const feat = { name: "Dreamer", source: "XPHB", entries: ["Check for sleep."] };
  const plan = buildPcCatalogImportPlan({
    classFiles: [], races: { race: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
    feats: { feat: [{ ...feat, edition: "classic" }] },
  });
  expect(plan.rows).toHaveLength(1);
  await import5eToolsPcCatalog(plan, { revision: "classic", mode: "upsert", continueOnError: false });
  const extended = { ...inventory, ...enumerateInventory([{ path: "mixed", data: { monster: [monster], feat: [feat] } }]) };
  const candidateId = "2024|xphb|feat|dreamer";
  const compiled = compilePacks(extended, [pack, {
    family: "features", inputDigest: inventory.inputDigest,
    reviews: [{ candidateId, outcomes: [{ key: "dream", effectKey: "dream" }] }],
    effects: [{ key: "dream", preset: { name: "Dream", description: "End on waking.", sources: [{ candidateId }] } }],
  }]);
  expect(compiled.report.errors).toEqual([]);
  await expect(installPacks(compiled)).rejects.toThrow(/incompatible option source.*dreamer/);
  expect((await send("get", "/effects").expect(200)).body).toEqual([]);
});

test("an install takes away the effects no pack writes any more, and homebrew made from one stays on its own", async () => {
  const { campaign, player, send } = await createCompendium();
  const { inventory, pack } = fixturePack();
  const scope = `?campaignId=${campaign.id}`;
  const before = (importKey: string, name: string) => withTransaction(dnd5ePool, db => upsertCatalogEffect(db, {
    importKey, importRevision: "old", preset: { name }, metadata: { sourceBindings: [] } }));
  const old = await before("core/spells/bright-mark", "Bright Mark");
  const dropped = await before("core/monsters/forgotten", "Forgotten");
  const other = await before("core/items/kept", "Kept");
  const mine = (await send("post", `/effects/${old}/duplicate${scope}`, { revision: 1, name: "My mark" }, player.token).expect(201)).body as LibraryEffect;
  expect(mine.basedOn).toEqual({ id: old, name: "Bright Mark" });

  // Only the monster pack is installed, so the items keep their rows. No pack writes spells at all.
  const { installed, removed } = await installPacks(compilePacks(inventory, [pack]));
  expect(removed).toBe(2);
  const left = (await send("get", "/effects" + scope).expect(200)).body as LibraryEffect[];
  expect(left.map(({ id }) => id)).toEqual(expect.arrayContaining([other, installed[0].id]));
  expect(left.map(({ id }) => id)).not.toContain(old);
  expect(left.map(({ id }) => id)).not.toContain(dropped);
  const kept = (await send("get", `/effects/${mine.id}${scope}`, undefined, player.token).expect(200)).body as LibraryEffect;
  expect(kept.preset).toEqual({ name: "My mark" });
  expect(kept).not.toHaveProperty("basedOn");
});
