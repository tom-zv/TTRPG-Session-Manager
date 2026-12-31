import type { PoolConnection } from "mysql2/promise";
import { expect, test, vi } from "vitest";
import { localEffectCandidate, type LibraryEffect } from "shared/DTO/effects/library.js";
import type { EffectSourceKind } from "shared/DTO/effects/library.js";
import type { EffectPreset } from "shared/DTO/effects/types.js";
import { effectAccess } from "src/api/compendium/effects/effectAccess.js";
import { listEffects, upsertCatalogEffect, type SourceLink } from "src/api/compendium/effects/effectService.js";
import { dnd5ePool, withTransaction } from "src/db.js";
import { createCompendium } from "../../support/compendium.js";
import { createPlayer } from "../../support/factories.js";

const spellInput = (name: string) => ({
  name, source: "homebrew", level: 2, school: "evocation", ritual: false, concentration: false, castingTime: "1 action",
  castingUnit: "action", range: "60 feet", components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] },
  duration: "Instantaneous", description: "Rules.", classes: [], damageTypes: [], saves: [], conditions: [], aliases: [],
  placement: { campaignIds: null, hidden: false },
});

async function sources() {
  const world = await createCompendium();
  const { send, createItem, createOption, createEntity } = world;
  const spell = ((await send("post", "/spells", spellInput("Ward spell")).expect(201)).body as { spell: { id: number } }).spell;
  const item = await createItem("Ward item");
  const option = await createOption("Ward option");
  const entity = await createEntity("Ward creature");
  const ids: Record<EffectSourceKind, number> = { spell: spell.id, item: item.id, option: option.id, entity: entity.templateId };
  return { world, ids };
}

let installed = 0;
async function install(ids: Record<EffectSourceKind, number>, count: number) {
  await withTransaction(dnd5ePool, async db => {
    for (let index = 0; index < count; index++, installed++) {
      const links = (["spell", "item", "option", "entity"] as const).map(kind => ({ candidateId: localEffectCandidate(kind, ids[kind]) }));
      const preset: EffectPreset = { name: `Linked ${installed}`, sources: links };
      await upsertCatalogEffect(db, { importKey: `cost/${installed}`, importRevision: "v1", preset });
    }
  });
}

/** Every statement a list request sends on the connection it checks out. */
async function countStatements(task: () => Promise<LibraryEffect[]>) {
  let count = 0;
  const getConnection = dnd5ePool.getConnection.bind(dnd5ePool);
  const checkout = vi.spyOn(dnd5ePool, "getConnection").mockImplementation((async () => {
    const connection: PoolConnection = await getConnection();
    for (const method of ["execute", "query"] as const) {
      const original = connection[method].bind(connection) as (...args: unknown[]) => Promise<unknown>;
      vi.spyOn(connection, method).mockImplementation(((...args: unknown[]) => { count++; return original(...args); }) as never);
    }
    return connection;
  }) as typeof dnd5ePool.getConnection);
  try {
    const listed = await task();
    return { count, listed };
  } finally {
    checkout.mockRestore();
  }
}

test("listing the library sends the same few statements for 5 presets and for 200", async () => {
  const { world, ids } = await sources();
  const { gm, player, campaign } = world;
  const list = (user: typeof gm.user) => countStatements(() => listEffects(effectAccess(user, campaign.id)));
  await install(ids, 5);
  const small = { gm: await list(gm.user), player: await list(player.user) };
  await install(ids, 195);
  const large = { gm: await list(gm.user), player: await list(player.user) };
  expect(small.gm.listed.filter(effect => effect.preset.name?.startsWith("Linked"))).toHaveLength(5);
  expect(large.gm.listed.filter(effect => effect.preset.name?.startsWith("Linked"))).toHaveLength(200);
  expect(large.gm.listed.every(effect => effect.preset.sources?.length === 4)).toBe(true);
  expect(large.player.count).toBe(small.player.count);
  expect(large.gm.count).toBe(small.gm.count);
  expect(large.gm.count).toBeLessThan(15);
});

test("a viewer reads the same links through the batch as one by one: hidden, deleted and missing sources", async () => {
  const { world, ids } = await sources();
  const { send, gm, player, campaign, createItem, createOption, createEntity } = world;
  const scope = `?campaignId=${campaign.id}`;
  const hiddenItem = await createItem("Hidden item");
  const deletedItem = await createItem("Deleted item");
  const hiddenOption = await createOption("Hidden option");
  const deletedOption = await createOption("Deleted option");
  const hiddenEntity = await createEntity("Hidden creature");
  const deletedEntity = await createEntity("Deleted creature");
  const hiddenSpell = ((await send("post", "/spells", spellInput("Hidden spell")).expect(201)).body as { spell: { id: number } }).spell;
  const deletedSpell = ((await send("post", "/spells", spellInput("Deleted spell")).expect(201)).body as { spell: { id: number } }).spell;
  await send("put", `/items/${hiddenItem.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  await send("put", `/pc-options/${hiddenOption.id}/visibility${scope}`, { hidden: true }).expect(200);
  await send("put", `/entities/${hiddenEntity.templateId}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  await send("put", `/spells/${hiddenSpell.id}/visibility${scope}`, { scope: "campaign", hidden: true }).expect(200);
  await send("delete", `/items/${deletedItem.id}${scope}`).expect(res => { if (res.status >= 300) throw new Error(String(res.status)); });
  await send("delete", `/pc-options/${deletedOption.id}${scope}`).expect(res => { if (res.status >= 300) throw new Error(String(res.status)); });
  await send("delete", `/entities/${deletedEntity.templateId}${scope}`).expect(res => { if (res.status >= 300) throw new Error(String(res.status)); });
  await send("delete", `/spells/${deletedSpell.id}${scope}`).expect(res => { if (res.status >= 300) throw new Error(String(res.status)); });
  const links = (kind: EffectSourceKind, many: number[]) => many.map(id => ({ source: { candidateId: localEffectCandidate(kind, id) } }));
  const bound = { candidateId: "2024|xmm|monster|bound", disambiguator: undefined };
  const all: SourceLink[] = [
    ...links("spell", [ids.spell, hiddenSpell.id, deletedSpell.id, 999_999]),
    ...links("item", [ids.item, hiddenItem.id, deletedItem.id, 999_999]),
    ...links("option", [ids.option, hiddenOption.id, deletedOption.id, 999_999]),
    ...links("entity", [ids.entity, hiddenEntity.templateId, deletedEntity.templateId, 999_999]),
    { source: bound, binding: { candidateId: bound.candidateId, kind: "item" as const, id: hiddenItem.id } },
    { source: bound, binding: { candidateId: bound.candidateId, kind: "item" as const, id: ids.item } },
    { source: { candidateId: "2024|xmm|monster|unbound" } },
  ];
  const viewers = [[gm.user, null], [gm.user, campaign.id], [player.user, campaign.id], [player.user, null], [(await createPlayer()).user, campaign.id]] as const;
  const seen = new Set<string>();
  for (const [user, campaignId] of viewers) {
    const access = effectAccess(user, campaignId);
    const { batch, single } = await withTransaction(dnd5ePool, async db => ({
      batch: await access.readableSources!(db, access, all),
      single: await Promise.all(all.map(({ source, binding }) => access.canReadSource!(db, access, source, binding))),
    }));
    expect(batch).toEqual(single);
    seen.add(batch.join());
  }
  // GM, player and non-member answer differently, so the comparison covers both outcomes.
  expect(seen.size).toBeGreaterThan(2);
});
