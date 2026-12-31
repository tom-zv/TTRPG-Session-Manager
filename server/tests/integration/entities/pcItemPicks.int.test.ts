import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { Item, ItemInput } from 'shared/domain/dnd5e/item.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import type { DamagePreview } from 'shared/domain/encounters/dnd5e/combat/damagePreview.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eIdentifiedInventory, DnD5eInventoryItem } from 'shared/domain/encounters/dnd5e/inventory.js';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcItemPickView } from 'shared/domain/encounters/dnd5e/pcItemPicks.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { loadEncounterEngine } from 'src/services/encounters/encounterSystems.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { createPlayer } from '../../support/factories.js';
import { asToken } from '../../support/http.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// TCE p21 and p45: an infusion or rune gives its benefit through one item, which the player picks from Gear.

const taken = ['Enhanced Defense', 'Enhanced Weapon', 'Hill Rune'];
const records = () => (JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string; source: string }[] })
  .optionalfeature.filter(({ name, source }) => source === 'TCE' && taken.includes(name));

const MAIL: Partial<ItemInput> = { name: 'Chain Mail', category: 'heavy armor', details: { effects: [{ kind: 'armorClass', mode: 'base', value: 16, dexCap: 0 }] } };
const SHIELD: Partial<ItemInput> = { name: 'Shield', category: 'shield', details: { effects: [{ kind: 'armorClass', mode: 'bonus', value: 2 }] } };
const SWORD: Partial<ItemInput> = { name: 'Longsword', category: 'melee weapon', details: { weaponCategory: 'martial', damage: { dice: '1d8', type: 'slashing' }, properties: [] } };

/** A level 9 Artificer who knows the three options and has the items in Gear, worn. */
async function world(...items: Partial<ItemInput>[]) {
  const made = await pinnedWorld({ classFile: pinnedClasses(['artificer', 'TCE']), optionalFeatures: records() });
  const artificer = await made.option('class', 'Artificer');
  await made.save(made.levelTo(await made.read(), artificer, 9)).expect(200);
  for (const name of taken) {
    const sheet = await made.read();
    await made.saved([made.asks(sheet, await made.option('optionalFeature', name))], { build: { ...sheet.build, armor: { options: [], manual: null } } });
  }
  const linked = await Promise.all(items.map(async input => ((await asToken(made.http.post('/api/dnd5e/items'), made.gm.token).send({
    source: 'HB', rarity: 'none', requiresAttunement: false, aliases: [], ...input, placement: { campaignIds: null, hidden: false },
  }).expect(201)).body as { item: Item }).item));
  const carry = async (rows: DnD5eInventoryItem[]) => ((await made.replaceInventory(rows)).body as DnD5eIdentifiedInventory).items;
  const rows = await carry(linked.map(({ id, name }) => ({ name, quantity: 1, itemId: id, equipped: true })));

  const featureOf = (sheet: PcSheet, name: string) => sheet.build.features.find(feature => feature.name === name)!;
  /** The build with the feature on this row, as its control in the sheet saves it. */
  const on = (sheet: PcSheet, name: string, itemRowId?: string) => ({ ...sheet.build, features: sheet.build.features.map(feature => {
    if (feature.name !== name) return feature;
    const next = { ...feature, itemRowId };
    if (!itemRowId) delete next.itemRowId;
    return next;
  }) });
  const pick = async (name: string, rowId?: string, token = made.owner.token) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: on(sheet, name, rowId) }, token).expect(200);
    return made.read();
  };
  const statBlock = async () => ((await asToken(made.http.get(`/api/dnd5e/entities/mine/${made.id}?campaignId=${made.campaign.id}`), made.owner.token)
    .expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  const view = (sheet: PcSheet, name: string) => pcItemPickView(sheet.build, sheet.inventory.items, featureOf(sheet, name));
  return { ...made, artificer, linked, rows, carry, featureOf, on, pick, statBlock, view };
}

describe.skipIf(!existsSync(pinnedData))('the item an infusion or rune is on', () => {
  test('Enhanced Defense follows its item: picked, unequipped, moved to another, and gone with the row', async () => {
    const made = await world(MAIL, SHIELD);
    const [mail, shield] = made.rows;
    const before = await made.read();
    expect([before.calculated.ac.total, made.view(before, 'Enhanced Defense')?.rows.map(({ name }) => name)]).toEqual([18, ['Chain Mail', 'Shield']]);

    const worn = await made.pick('Enhanced Defense', mail.rowId);
    expect([worn.calculated.ac.total, (await made.read(made.gm.token)).calculated.ac.total, (await made.statBlock()).ac]).toEqual([19, 19, 19]);
    expect(worn.build.armor).toEqual(before.build.armor);

    await made.carry([{ ...mail, equipped: false }, shield]);
    expect([(await made.read()).calculated.ac.total, (await made.statBlock()).ac]).toEqual([14, 14]);
    // The GM can move it too, and an unchanged save keeps it.
    expect((await made.pick('Enhanced Defense', shield.rowId, made.gm.token)).calculated.ac.total).toBe(15);
    expect((await made.unchanged()).after.calculated.ac.total).toBe(15);

    // The row is gone: nothing counts, no other row takes its place, and the sheet still saves.
    await made.carry([{ ...mail, equipped: true }]);
    const { after } = await made.unchanged();
    expect([after.calculated.ac.total, made.featureOf(after, 'Enhanced Defense').itemRowId, made.view(after, 'Enhanced Defense')?.chosen]).toEqual([16, shield.rowId, undefined]);
    expect((await made.statBlock()).ac).toBe(16);
    expect((await made.pick('Enhanced Defense')).build.features.some(feature => 'itemRowId' in feature)).toBe(false);
  });

  test('level 10 raises it, Undo of that level lowers it, and both leave the pick', async () => {
    const made = await world(MAIL);
    await made.pick('Enhanced Defense', made.rows[0].rowId);
    const nine = await made.read();
    const raised = { ...nine.build, classes: nine.build.classes.map(entry => ({ ...entry, level: 10 })),
      levels: [...nine.build.levels!, { ...nine.build.levels![0], level: 10, spells: [] }] };
    await made.save({ expectedRevision: nine.revisions.build, build: raised }).expect(200);
    expect((await made.read()).calculated.ac.total).toBe(18);
    const undone = await made.undo(10, [made.artificer]);
    expect([undone.calculated.ac.total, made.featureOf(undone, 'Enhanced Defense').itemRowId]).toEqual([17, made.rows[0].rowId]);
  });

  test('a stale save and a player who does not own the character change nothing', async () => {
    const made = await world(MAIL);
    const old = await made.read();
    await made.pick('Enhanced Defense', made.rows[0].rowId);
    const kept = await made.stored();
    await made.save({ expectedRevision: old.revisions.build, build: old.build }, made.owner.token).expect(409);
    const other = await createPlayer();
    const { status } = await made.save({ expectedRevision: (await made.read()).revisions.build, build: old.build }, other.token);
    expect([403, 404]).toContain(status);
    expect(await made.stored()).toEqual(kept);
  });

  test('the bonus of a weapon reaches the attack the player added, and no stored attack holds it', async () => {
    const made = await world(SWORD);
    const [plain] = (await made.read()).calculated.suggestedAttacks;
    const infused = await made.pick('Enhanced Weapon', made.rows[0].rowId);
    const [suggested] = infused.calculated.suggestedAttacks;
    expect([suggested.rollValue, suggested.damageValues[0].expression]).toEqual([Number(plain.rollValue) + 1, '1d8']);
    const sheet = await made.saved([], { build: { ...infused.build, attacks: [suggested.stored] } });
    const line = (from: PcSheet) => from.calculated.attacks.filter(({ id }) => id === suggested.id).map(({ rollValue }) => rollValue);
    expect(line(sheet)).toEqual([suggested.rollValue]);
    const cleared = await made.pick('Enhanced Weapon');
    expect([line(cleared), cleared.build.attacks]).toEqual([[plain.rollValue], sheet.build.attacks]);
  });

  test('a hidden item and a hidden infusion keep their numbers the same for the player and the GM, and name nothing', async () => {
    const made = await world(MAIL);
    await made.carry([{ ...made.rows[0], name: 'Old coat' }]);
    await made.pick('Enhanced Defense', made.rows[0].rowId);
    // Taken twice, for the same item: once, also when the player no longer sees which option the two are.
    await made.saved([], { build: await made.read().then(({ build }) => ({ ...build, features: build.features.flatMap(feature =>
      feature.name === 'Enhanced Defense' ? [feature, { ...feature, id: 'again' as typeof feature.id }] : [feature]) })) });
    await made.hide((await made.option('optionalFeature', 'Enhanced Defense')).id);
    expect([await made.read(), await made.read(made.gm.token)].map(sheet => sheet.calculated.ac.total)).toEqual([17, 17]);

    await asToken(made.http.put(`/api/dnd5e/items/${made.linked[0].id}/visibility`), made.gm.token).send({ scope: 'library', hidden: true }).expect(200);
    const player = await made.read(), gm = await made.read(made.gm.token);
    expect(player.calculated.ac.total).toBe(gm.calculated.ac.total);
    expect(JSON.stringify(player)).not.toContain('Chain Mail');
    // Saving what the player reads keeps the pick.
    const { after } = await made.unchanged();
    expect(after.build.features.filter(feature => feature.itemRowId === made.rows[0].rowId)).toHaveLength(2);
  });

  test('the live board resists poison while the Hill Rune\'s object is in Gear', async () => {
    const made = await world(SHIELD);
    await made.carry([{ ...made.rows[0], equipped: false }]);
    const systemId = await encounterService.getSystemId('dnd5e');
    const board = await encounterService.insertEncounter('dnd5e', { system_id: systemId, campaign_id: made.campaign.id, name: 'Ford', gm_notes: [] }, made.gm.user);
    for (const event of [addEntity(made.id), { type: 'startCombat', values: {} }] satisfies DnD5eEncounterEvent[]) {
      const engine = await loadEncounterEngine(board);
      await engine.dispatch(encounterRequest([event], { encounterId: board, baseVersion: engine.snapshot().version }), made.gm.user);
    }
    const preview = async () => (await asToken(made.http.get(`/api/dnd5e/encounters/${board}/damage-preview`), made.gm.token)
      .query({ campaignId: made.campaign.id, sourceId: 'none', targetIds: '0' }).expect(200)).body as DamagePreview;
    expect(JSON.stringify(await preview())).not.toContain('poison');
    await made.pick('Hill Rune', made.rows[0].rowId);
    expect(JSON.stringify(await preview())).toContain('{"damageType":"poison","kind":"resistance","sources":["Shield"]}');
    expect((await made.read()).calculated.defenses.resist).toMatchObject([{ value: 'poison', item: 'Shield' }]);
    await made.carry([]);
    expect(JSON.stringify(await preview())).not.toContain('poison');
  });
});
