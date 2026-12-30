import { readFileSync } from "node:fs";
import { expect, test, vi } from "vitest";
import { lastingsOf, PARALYZING_TENTACLES, SECOND_WIND, SPELL_DEFINITIONS } from "shared/domain/encounters/dnd5e/useAction/definitions.js";
import { spellRecordText, optionRecordText } from "shared/domain/encounters/dnd5e/useAction/source.js";
import { creatureUseEntries } from "shared/domain/encounters/dnd5e/useAction/entries.js";
import { import5eToolsEntities } from "src/imports/5etools/5eToolsEntityImportService.js";
import { import5eToolsSpells } from "src/imports/5etools/5eToolsSpellImportService.js";
import { dnd5ePool } from "src/db.js";
import { buildPack } from "src/imports/5etools/encounterEffects/spells.js";
import { pinnedClasses, pinnedWorld } from "../../support/pinnedPcCatalog.js";
import { fetchSpellById } from "src/api/compendium/spells/spellModel.js";
import { spellDbToDomain } from "src/api/compendium/spells/spellTransformer.js";
import { dnd5eEntityDbToDomain } from "src/api/compendium/entities/dnd5e/dnd5eEntityTransformer.js";
import { readEntity } from "src/api/compendium/entities/dnd5e/dnd5eEntityModel.js";
import actionModel from "src/api/encounters/history/actionModel.js";
import encounterEngineManager from "src/services/encounters/encounterEngineManager.js";
import { CAPTAIN, COPY, LIN, ORIN } from "../../fixtures/reactionTable.js";
import { damage } from "../../fixtures/encounters.js";
import { asToken } from "../../support/http.js";
import { spells, monsters, pinned, cure, table } from "./useActionFixtures.js";

// The central Use flow: reviewed printings, receipts, retries, corrections, refusals and privacy.

test.skipIf(!pinned)("the importers still produce each reviewed printing, including the corrected tentacles", async () => {
  const world = await pinnedWorld({ classFile: pinnedClasses(["fighter", "XPHB"]), throughLevel: 1 });
  expect(optionRecordText(await world.option("classFeature", "Second Wind", 1))).toBe(SECOND_WIND.text);
  const { spell } = JSON.parse(readFileSync(spells, "utf8")) as { spell: { name: string }[] };
  const { monster } = JSON.parse(readFileSync(monsters, "utf8")) as { monster: { name: string }[] };
  const books = await import5eToolsSpells(spell.filter(entry => SPELL_DEFINITIONS.some(def => def.name === entry.name)));
  const bestiary = await import5eToolsEntities(monster.filter(entry => entry.name === PARALYZING_TENTACLES.creature));
  const viewer = { campaignId: null, isGm: true };
  const presets = buildPack([]).effects;
  const db = await dnd5ePool.getConnection();
  try {
    for (const def of SPELL_DEFINITIONS) {
      const id = books.results.find(entry => entry.name === def.name)?.spellId;
      if (!id) throw new Error("Missing imported " + def.name);
      const found = await fetchSpellById(db, id, viewer);
      if (!found) throw new Error("Cannot read " + def.name);
      const record = spellDbToDomain(found.spell, found.tags, viewer);
      expect(spellRecordText(record)).toBe(def.text);
      // Beguiling Magic goes by the school, so a cast with a slot has to name these two.
      const school = record.school.toLowerCase();
      const named = def.school || def.level && /^(?:enchantment|illusion)$/.test(school);
      expect([def.name, def.school]).toEqual([def.name, named ? school : undefined]);
    }
    // Each effect a use leaves is in the reviewed pack, with the variant every slot asks for.
    const missing = SPELL_DEFINITIONS.flatMap(def => lastingsOf(def).flatMap(lasting => {
      const preset = presets.find(row => `core/spells/${row.key}` === lasting.preset);
      const variants = preset?.preset.variants?.map(variant => variant.key) ?? [];
      const wanted = [...Object.values(def.slotVariants ?? {}), ...lasting.variantKey ? [lasting.variantKey] : []];
      return preset && wanted.every(key => variants.includes(key)) ? [] : [def.name];
    }));
    expect(missing).toEqual([]);
    const block = await readEntity(db, bestiary.results[0].entityId!);
    expect(creatureUseEntries(dnd5eEntityDbToDomain(block!))).toContainEqual(expect.objectContaining({
      name: PARALYZING_TENTACLES.name, fingerprint: PARALYZING_TENTACLES.text,
    }));
  } finally { db.release(); }
});

test("a capped heal, its slot and its private receipt survive reload, retry, Undo and Redo together", async () => {
  const t = await table();
  await t.send(damage(ORIN, 3));
  const before = await t.hp(ORIN), version = (await t.stored()).version;
  const use = t.draft(cure(await t.sheet()));
  expect(await t.receipt(use)).toEqual({ saved: false });
  expect(await t.apply(use)).toEqual({ success: true });
  const operation = t.player.operations.at(-1)!;
  const { operationId } = operation;
  expect(operation.appliedEvents).toEqual([{ type: "heal", values: {
    targetId: ORIN, source: { kind: "combatant", instanceId: LIN }, amount: 7,
  } }]);
  expect(await t.hp(ORIN)).toBe(before + 3);
  expect(await t.slots()).toBe(1);
  const saved = { saved: true, operationId, version: version + 1, isEffective: true };
  expect(await t.receipt(use)).toEqual(saved);
  expect(await t.receipt(use, t.sam)).toEqual({ saved: false });
  expect(await t.receipt(use, t.gm)).toEqual({ saved: false });
  const broadcasts = t.player.operations.length;
  encounterEngineManager.discardEngine(t.encounterId);
  expect(await t.apply(use, t.player, version)).toEqual({ success: true, recovered: true });
  expect(await t.apply({ ...use, intent: { ...use.intent, targets: [use.intent.actor] } })).toMatchObject({ success: false });
  expect(await t.apply(use, t.table)).toMatchObject({ success: false });
  expect(t.player.operations).toHaveLength(broadcasts);
  expect((await t.stored()).version).toBe(version + 1);
  expect((await t.entry(operationId)).summary).toContain("Cure Wounds");
  await t.reverse(operationId);
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.slots()).toBe(2);
  expect(await t.receipt(use)).toEqual({ ...saved, isEffective: false });
  expect(await t.apply(use)).toEqual({ success: true, recovered: true });
  expect(await t.hp(ORIN)).toBe(before);
  expect(await t.slots()).toBe(2);
  await t.reverse(operationId);
  expect(await t.hp(ORIN)).toBe(before + 3);
  expect(await t.slots()).toBe(1);
});

test("an unrelated sheet change survives the cast and its correction", async () => {
  const t = await table();
  await t.send(damage(ORIN, 9));
  const use = t.draft(cure(await t.sheet()));
  const inspiration = { kind: "setInspiration", inspired: true } as const;
  await t.command(inspiration);
  expect(await t.apply(use)).toEqual({ success: true });
  expect((await t.sheet()).play.inspired).toBe(true);
  await t.reverse(t.player.operations.at(-1)!.operationId);
  expect((await t.sheet()).play.inspired).toBe(true);
  expect(await t.slots()).toBe(2);
});

test("an earlier mark is trusted at zero and never restored, even on a full-HP target", async () => {
  const t = await table();
  await t.spend(2);
  const use = t.draft(cure(await t.sheet(), true));
  const before = await t.rawPlay();
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  expect((await t.entry(operationId)).summary).toContain("Already marked");
  await t.reverse(operationId);
  await t.reverse(operationId);
  expect(await t.rawPlay()).toEqual(before);
  expect(await t.slots()).toBe(0);
});

test("a failed append, a second copy, another controller and a depleted slot cannot deliver a heal", async () => {
  const t = await table();
  await t.send(damage(ORIN, 8));
  const before = await t.stored(), sheet = await t.rawPlay(), use = t.draft(cure(await t.sheet()));
  expect(await t.apply(use, await t.join(t.sam))).toMatchObject({ success: false });
  expect(await t.apply({ ...use, intent: { ...use.intent, actor: t.copy(COPY) } })).toMatchObject({ success: false });
  expect(await t.apply({ ...use, controllerRevision: use.controllerRevision + 1 })).toMatchObject({ success: false });
  expect(await t.apply(use, t.player, before.version, [damage(ORIN, 2)])).toMatchObject({ success: false });
  const failure = vi.spyOn(actionModel, "append").mockRejectedValueOnce(new Error("append failed"));
  try {
    expect(await t.apply(use)).toEqual({ success: false, error: "append failed" });
  } finally { failure.mockRestore(); }
  expect(await t.rawPlay()).toEqual(sheet);
  expect(await t.receipt(use)).toEqual({ saved: false });
  await t.spend(2);
  expect(await t.apply(use)).toMatchObject({ success: false });
  expect(await t.stored()).toEqual(before);
});

test("a later slot use blocks the whole correction", async () => {
  const t = await table();
  await t.send(damage(ORIN, 8));
  expect(await t.apply(t.draft(cure(await t.sheet())))).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  await t.spend(1);
  expect((await t.entry(operationId)).correction).toEqual({ ok: false, reason: "resource" });
  const rewind = await asToken(t.http.get(`/api/dnd5e/encounters/${t.encounterId}/history/${operationId}/rewind-preview`), t.gm.token)
    .query({ kind: "rewind" }).expect(200);
  expect(rewind.body).toMatchObject({ ok: false, reason: "resource" });
  expect(await t.slots()).toBe(0);
});

test("only a visible ally qualifies, and Activity keeps status-only HP private", async () => {
  const t = await table();
  const use = t.draft(cure(await t.sheet()), CAPTAIN);
  expect(await t.apply(use)).toMatchObject({ success: false });
  await t.send({ type: "roster", values: { expectedVersion: (await t.stored()).version,
    command: { type: "edit", instanceId: CAPTAIN, affiliation: "ally" } } });
  await t.send(damage(CAPTAIN, 2));
  expect(await t.apply(use)).toEqual({ success: true });
  const { operationId } = t.player.operations.at(-1)!;
  const entry = await t.entry(operationId);
  expect(entry.results).toEqual([]);
  expect(entry.summary).not.toContain("7");
  expect((await t.entry(operationId, t.gm)).results).toHaveLength(1);
});
