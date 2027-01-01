import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eIdentifiedInventory } from 'shared/domain/encounters/dnd5e/inventory.js';
import type { Item, ItemInput } from 'shared/domain/dnd5e/item.js';
import type { Spell, SpellCreateRequest } from 'shared/domain/dnd5e/spell.js';
import type { PcCatalogCreateInput, PcCatalogMetadata, PcCatalogOptionDetail, PcSpellTerms } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcArmorId, PcBuild, PcClassId, PcFeature, PcFeatureId, PcPoolDefinition, PcSheet, PcSheetConflict } from 'shared/DTO/pcSheets/types.js';
import campaignService from 'src/api/campaigns/campaignService.js';
import { setPcAuthorityReader } from 'src/api/pcSheets/pcSheetAccess.js';
import { storePcBuild, storePcPlay } from 'src/api/pcSheets/pcSheetModel.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { PASSIVE_PERCEPTION_SAVES } from 'shared/domain/encounters/dnd5e/passivePerceptionSaves.testSupport.js';
import { calculatePcSheet } from 'shared/domain/encounters/dnd5e/pcSheet.js';
import { PC_ARMOR_FORMULAS } from 'shared/domain/encounters/dnd5e/pcVitals.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { previewClassRules } from '../../support/pcAcquireSetup.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { withoutPcBackgroundCustom } from 'shared/domain/encounters/dnd5e/pcAcquire/background.js';
import { pcSpellMarks } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { dnd5ePool, withTransaction } from 'src/db.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const WIZARD = 'wiz' as PcClassId;

const pcInput = (name: string) => ({
  name, size: 'medium', ac: 12, hp: 20, speed: 30, imageUrl: null,
  abilityScores: { str: 8, dex: 14, con: 12, int: 16, wis: 10, cha: 10 },
});

const wizard = (build: PcBuild, level = 3): PcBuild => ({
  ...build, startingClassId: WIZARD, levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: WIZARD, spells: [] })),
  classes: [{ id: WIZARD, origin: { name: 'Wizard' }, level, hitDie: 6, rulesClass: 'wizard' }],
});

async function listOption(id: number, campaignId: number, hidden = false) {
  await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET availability = 'listed' WHERE id = ?", [id]);
  await dnd5ePool.execute('INSERT INTO dnd5e.pc_catalog_campaigns (option_id, campaign_id, is_hidden) VALUES (?, ?, ?)', [id, campaignId, hidden]);
}

async function catalogOption(
  kind: string, name: string,
  options: { hidden?: boolean; campaignId?: number; text?: string; choices?: unknown[]; families?: string[]; metadata?: Record<string, unknown> } = {},
) {
  const content = JSON.stringify({ sections: [{ text: options.text ?? `${name} rules.` }], metadata: options.metadata ?? {}, choices: options.choices ?? [] });
  const [result] = await dnd5ePool.execute<ResultSetHeader>(
    `INSERT INTO dnd5e.pc_catalog_options (kind, name, source, families, search_text, content, availability, is_hidden)
     VALUES (?, ?, 'HB', ?, '', ?, ?, ?)`,
    [kind, name, JSON.stringify(options.families ?? []), content, options.campaignId ? 'listed' : 'all', options.hidden ? 1 : 0],
  );
  if (options.campaignId) await listOption(result.insertId, options.campaignId, options.hidden);
  return result.insertId;
}

async function sheetRow(entityId: number) {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
    'SELECT build_revision, play_revision, carry_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [entityId],
  );
  return rows[0] ?? null;
}

async function storedBuild(entityId: number) {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build FROM dnd5e.pc_sheets WHERE entity_id = ?', [entityId]);
  return rows[0]?.build as PcBuild;
}

async function currentHp(entityId: number) {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT current_hp FROM dnd5e.entities WHERE id = ?', [entityId]);
  return rows[0]?.current_hp as number | null;
}

/** Run `revoke` on its own connection once the write has locked the character, then let it finish. */
async function revokedMidWrite<T>(revoke: () => Promise<unknown>, request: () => PromiseLike<T>): Promise<T> {
  let pending: (() => Promise<unknown>) | undefined = revoke;
  const restore = setPcAuthorityReader(async () => {
    const run = pending;
    pending = undefined;
    if (run) await run();
    return { authority: { kind: 'persistent' }, liveActions: false };
  });
  try {
    return await request();
  } finally {
    restore();
  }
}

const feature = (id: string, catalogId: number, choices: PcFeature['choices'] = [], category: PcFeature['category'] = 'feat'): PcFeature => ({
  id: id as PcFeatureId, name: 'Client name', source: { name: 'Client origin', catalogId }, category, choices, paragraphs: ['Client text.'],
});

async function setup() {
  const http = createHttpAgent();
  const gm = await createGm();
  const owner = await createPlayer();
  const other = await createPlayer();
  const outsider = await createPlayer();
  const campaign = await createCampaign(gm.user, { members: [owner.user, other.user] });
  const elsewhere = await createCampaign(gm.user, { members: [owner.user] });

  const pc = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), owner.token)
    .send(pcInput('Lin')).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  const id = pc.templateId;

  /** The GM makes every level available, for cases where the controlling player raises levels. */
  const allowLevels = async () => { await asToken(http.post(`/api/dnd5e/party-levels?campaignId=${campaign.id}`), gm.token).send({ grants: [{ entityId: id, toLevel: 20 }] }).expect(200); };
  const sheetUrl = (path = '', campaignId = campaign.id, entityId = id) =>
    `/api/dnd5e/entities/${entityId}/pc-sheet${path}?campaignId=${campaignId}`;
  const get = (token: string, campaignId?: number, entityId?: number) =>
    asToken(http.get(sheetUrl('', campaignId, entityId)), token);
  const read = async (token = owner.token) => (await get(token).expect(200)).body as PcSheet;
  const saveBuild = (token: string, body: unknown, campaignId?: number, entityId?: number) =>
    asToken(http.put(sheetUrl('/build', campaignId, entityId)), token).send(body as object);
  const command = (token: string, body: unknown, campaignId?: number, entityId?: number) =>
    asToken(http.post(sheetUrl('/commands', campaignId, entityId)), token).send(body as object);
  const legacy = async (token = owner.token) =>
    ((await asToken(http.get(`/api/dnd5e/entities/mine/${id}?campaignId=${campaign.id}`), token).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
  /** The GM's stat-block editor, the one legacy writer of a PC's template. */
  const editStatBlock = (data: unknown) =>
    asToken(http.put(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), gm.token).send({ data });
  const inventoryUrl = `/api/dnd5e/entities/${id}/inventory?campaignId=${campaign.id}`;
  const inventory = async (token = owner.token) =>
    (await asToken(http.get(inventoryUrl), token).expect(200)).body as DnD5eIdentifiedInventory;
  const replaceInventory = (items: unknown[], token = owner.token) =>
    asToken(http.put(inventoryUrl), token).send({ items }).expect(200);
  const revisions = (sheet: PcSheet) => sheet.revisions;
  /** The character as each of the GM's reads answers it: by ID, by ID in the campaign, and in a batch, which drafts open from. */
  const gmTemplates = async () => {
    const byId = async (query = '') => ((await asToken(http.get(`/api/dnd5e/entities/${id}${query}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
    const batch = (await asToken(http.post('/api/dnd5e/entities/batch'), gm.token).send({ entityIds: [id] }).expect(200)).body as { entities: DnD5eEntityDetails[] };
    return [await byId(), await byId(`?campaignId=${campaign.id}`), ...batch.entities];
  };

  return {
    allowLevels,
    http, gm, owner, other, outsider, campaign, elsewhere, id, sheetUrl, get, read, saveBuild, command, legacy, editStatBlock,
    inventory, replaceInventory, revisions, gmTemplates,
  };
}

describe('who can read and write a character sheet', () => {
  test('the owner and the GM read it; other players, another campaign, a character outside the party and an NPC are the same 404, and nothing is written', async () => {
    const { http, gm, owner, other, outsider, campaign, elsewhere, id, get, read, saveBuild, command, editStatBlock } = await setup();
    await editStatBlock({ skills: { stealth: '+7' }, languages: ['Common', 'Elvish'], alignment: 'CG' }).expect(200);

    const sheet = await read();
    // A legacy edit of build-owned fields advances the build revision, before any build exists.
    expect(sheet.revisions).toEqual({ build: 1, play: 0, inventory: 0 });
    const stored = await sheetRow(id);
    expect(sheet.build.training.languages).toEqual(['Common', 'Elvish']);
    expect(sheet.build.story.alignment).toBe('CG');
    expect(sheet.calculated.skills.stealth.total).toBe(7);
    expect(sheet.vitals).toMatchObject({ currentHp: 20, fullHp: 20, tempHp: 0, conditions: [] });
    expect(sheet.context).toMatchObject({ campaignId: campaign.id, authority: { kind: 'persistent' }, capabilities: { editBuild: true } });
    expect(sheet.context.capabilities.commands).toEqual(expect.arrayContaining(['setCharges', 'spendCharge', 'rest']));
    expect((await read(gm.token)).entity.name).toBe('Lin');

    const npc = ((await asToken(http.post('/api/dnd5e/entities'), gm.token).send({
      data: { name: 'Goblin', role: 'npc', ac: 15, hp: 7, speeds: { walk: 30 }, size: 'small', alignment: 'NE', abilityScores: { str: 8, dex: 14, con: 10, int: 10, wis: 8, cha: 8 } },
      placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { insertId: number }).insertId;
    const save = { expectedRevision: 1, build: sheet.build };
    const spend = { kind: 'setInspiration', inspired: true, expected: { play: 0 } };
    for (const [token, campaignId, entityId] of [
      [other.token, campaign.id, id], [outsider.token, campaign.id, id], [owner.token, elsewhere.id, id], [gm.token, campaign.id, npc],
    ] as const) {
      await get(token, campaignId, entityId).expect(404);
      await saveBuild(token, save, campaignId, entityId).expect(404);
      await command(token, spend, campaignId, entityId).expect(404);
    }

    // Out of the party: the owner loses the sheet, the GM keeps it.
    await asToken(http.delete(`/api/campaigns/${campaign.id}/party/${id}`), gm.token).expect(204);
    await get(owner.token).expect(404);
    await command(owner.token, spend).expect(404);
    await read(gm.token);
    expect(await sheetRow(id)).toEqual(stored);
  });
});

describe('catalog vitals in the sheet and stat block', () => {
  test.each([false, true])('the first build after a GM edit derives AC unless the player supplies it (explicit: %s)', async explicit => {
    const { owner, read, editStatBlock, saveBuild, id, legacy } = await setup();
    const fresh = await read();
    expect(fresh.hasStoredBuild).toBe(false);
    await editStatBlock({ alignment: 'CG' }).expect(200);
    const stale = (await saveBuild(owner.token, { expectedRevision: 0, build: fresh.build }).expect(409)).body as PcSheetConflict;
    expect(stale).toMatchObject({ domain: 'build', sheet: { hasStoredBuild: false, revisions: { build: 1 } } });
    expect(await storedBuild(id)).toBeNull();
    const edited = await read();
    expect(edited.hasStoredBuild).toBe(false);
    const grant = await catalogOption('feat', 'Guard', { metadata: { changes: [{ row: { kind: 'add', to: 'ac', amount: 1 } }] } });
    const saved = (await saveBuild(owner.token, {
      expectedRevision: edited.revisions.build, build: { ...wizard(edited.build, 1), features: [feature('guard', grant)] },
      ...(explicit && { entity: { ac: 12 } }),
    }).expect(200)).body as PcSheet;
    const total = explicit ? 12 : 13;
    for (const sheet of [saved, await read()]) {
      expect(sheet).toMatchObject({ hasStoredBuild: true, revisions: { build: 2 }, calculated: { ac: { total } } });
      expect(sheet.calculated.ac.manual).toBe(explicit ? 12 : undefined);
    }
    expect((await legacy()).ac).toBe(total);
  });

  test('hidden duplicate grants count once for both viewers and in a preview removing either copy', async () => {
    const { gm, owner, read, saveBuild, id } = await setup();
    const metadata = {
      hitPointBonus: { by: 'level', amount: 2 }, changes: [{ row: { kind: 'add', to: 'ac', amount: 1 } }],
      armorFormulas: [PC_ARMOR_FORMULAS.barbarian],
    };
    const first = await catalogOption('feat', 'Hardy', { metadata });
    const other = await catalogOption('feat', 'Stout', { metadata });
    const build: PcBuild = {
      ...wizard((await read()).build), armor: { options: [], manual: null },
      features: [feature('a', first), feature('b', first), feature('c', other)],
    };
    await saveBuild(gm.token, { expectedRevision: 0, build }).expect(200);
    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id IN (?, ?)', [first, other]);
    const full = await read(gm.token);
    const player = await read();
    expect(full.build.features.map(entry => entry.source.catalogId)).toEqual([first, first, other]);
    expect(JSON.stringify(player.build)).not.toMatch(/catalogId|catalogRevision/);
    expect(player.featureCatalog).toBeUndefined();
    for (const sheet of [full, player]) {
      expect(sheet.calculated.hp.bonus).toBe(12);
      expect(sheet.calculated.ac).toMatchObject({ total: 14, formulas: [{ total: 15 }] });
      const preview = (features: PcFeature[]) => calculatePcSheet(sheet.entity, { ...sheet.build, features }, sheet.play);
      const [a, b, c] = sheet.build.features;
      for (const kept of [[a, b, c], [a, c], [b, c]]) {
        expect(preview(kept)).toMatchObject({ hp: { bonus: 12 }, ac: { total: 14, formulas: [{ total: 15 }] } });
      }
      expect(preview([a, b])).toMatchObject({ hp: { bonus: 6 }, ac: { total: 13, formulas: [{ total: 14 }] } });
    }
    const before = await storedBuild(id);
    await saveBuild(owner.token, { expectedRevision: player.revisions.build, build: player.build }).expect(200);
    expect(await storedBuild(id)).toEqual(before);
  });

  test('switching from a typed shield saves the previewed AC, and inventory changes refresh AC without a build write', async () => {
    const { http, gm, owner, read, saveBuild, legacy, replaceInventory, inventory } = await setup();
    const { barbarian, monk } = PC_ARMOR_FORMULAS;
    const grant = await catalogOption('feat', 'Training', { metadata: { armorFormulas: [barbarian, monk] } });
    const typed = 'typed' as PcArmorId;
    const initial = await read();
    const build: PcBuild = {
      ...initial.build, features: [feature('training', grant)],
      armor: { selectedId: typed, manual: null, options: [{ id: typed, label: 'Shield', base: 10, ability: 'dex', shieldBonus: 2 }] },
    };
    const entity = { abilityScores: { ...initial.entity.abilityScores, con: 16, wis: 18 } };
    await saveBuild(owner.token, { expectedRevision: 0, build, entity }).expect(200);
    expect((await read()).calculated.ac).toMatchObject({
      total: 14, formulas: [{ id: barbarian.id, eligible: true, total: 15 }, { id: monk.id, eligible: true, total: 16 }],
    });
    const select = async (selectedId: PcArmorId, total: number) => {
      const { build, revisions } = await read();
      await saveBuild(owner.token, { expectedRevision: revisions.build, build: { ...build, armor: { ...build.armor, selectedId } } }).expect(200);
      const sheet = await read();
      expect(sheet.calculated.ac).toMatchObject({ total, selectedId });
      expect((await legacy()).ac).toBe(total);
      return sheet.revisions.build;
    };
    await select(monk.id, 16);
    await select(typed, 14);
    const revision = await select(barbarian.id, 15);
    const shield = ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
      placement: { campaignIds: null, hidden: false }, name: 'Oak Shield', source: 'HB', category: 'shield', rarity: 'common',
      requiresAttunement: false, aliases: [], details: { effects: [{ kind: 'add', to: 'ac', amount: 2 }] },
    } satisfies ItemInput & { placement: unknown }).expect(201)).body as { item: Item }).item;
    await replaceInventory([{ name: shield.name, itemId: shield.id, quantity: 1 }]);
    const [row] = (await inventory()).items;
    for (const [equipped, total] of [[true, 17], [false, 15]] as const) {
      await replaceInventory([{ ...row, equipped }]);
      const sheet = await read();
      expect(sheet.revisions.build).toBe(revision);
      expect(sheet.calculated.ac).toMatchObject({ total, selectedId: barbarian.id, formulas: [{ total }, { eligible: !equipped }] });
      expect((await legacy()).ac).toBe(total);
    }
    const selected = await read();
    await saveBuild(owner.token, { expectedRevision: revision, build: { ...selected.build, features: [] } }).expect(200);
    const removed = await read();
    expect(removed.build.armor.selectedId).toBeUndefined();
    expect(removed.calculated.ac.total).toBe(12);
    expect((await legacy()).ac).toBe(12);
  });

  test('a typed AC and ordinary size survive a build save, then Verdan writes through and respects a GM correction', async () => {
    const { gm, read, legacy, saveBuild, editStatBlock, id, replaceInventory } = await setup();
    await editStatBlock({ ac: 18, size: 'tiny' }).expect(200);
    const species = await catalogOption('species', 'Verdan', {
      metadata: { sizeByLevel: [{ level: 1, size: 'small' }, { level: 5, size: 'medium' }] },
    });
    const grant = await catalogOption('feat', 'Training', { metadata: { armorFormulas: [PC_ARMOR_FORMULAS.monk] } });
    const save = async (level: number, change: Partial<PcBuild>, size: string) => {
      const { build, revisions } = await read();
      const next = { ...wizard(build, level), ...change };
      await saveBuild(gm.token, { expectedRevision: revisions.build, build: next }).expect(200);
      expect((await read()).calculated).toMatchObject({ size, ac: { total: 18, manual: 18 } });
      expect(await legacy()).toMatchObject({ ac: 18, size });
    };
    await save(4, { features: [feature('training', grant)] }, 'tiny');
    await save(4, { species: { name: 'Verdan', catalogId: species, choices: [] } }, 'small');
    // Only size is stale. The next inventory write must still repair the stat block.
    const revision = (await read()).revisions.build;
    await dnd5ePool.execute("UPDATE dnd5e.entities SET size = 'medium' WHERE id = ?", [id]);
    await replaceInventory([{ name: 'Rope', quantity: 1 }]);
    expect((await legacy()).size).toBe('small');
    expect((await read()).revisions.build).toBe(revision);
    await dnd5ePool.execute("UPDATE dnd5e.entities SET size = 'medium' WHERE id = ?", [id]);
    await editStatBlock({ size: 'small' }).expect(200);
    expect((await read()).build.sizeOverride).toBeUndefined();
    await save(5, {}, 'medium');
    await save(4, {}, 'small');
    await editStatBlock({ size: 'large' }).expect(200);
    expect((await read()).build.sizeOverride).toBe('large');
    await save(5, {}, 'large');
    await save(5, { sizeOverride: null }, 'medium');
    await save(5, { sizeOverride: 'medium' }, 'medium');
    await save(4, {}, 'medium');
    await save(4, { sizeOverride: null }, 'small');
    await save(5, {}, 'medium');
    await save(4, { species: { name: 'Human' } }, 'medium');
  });
});

describe('the build owns the stat-block fields it shares with the entity', () => {
  test('a skill raised only by half proficiency is on the stat block too, with the sheet\'s number', async () => {
    const { owner, read, saveBuild, legacy, allowLevels } = await setup();
    await allowLevels();
    const { build: base, revisions } = await read();
    const build: PcBuild = { ...wizard(base), jackOfAllTrades: true };
    const saved = (await saveBuild(owner.token, { expectedRevision: revisions.build, build, entity: { hp: 24 } }).expect(200)).body as PcSheet;
    const { skills } = await legacy();
    expect(saved.calculated.skills.arcana).toMatchObject({ rank: 'half' });
    expect(Object.keys(skills!)).toHaveLength(Object.keys(saved.calculated.skills).length);
    expect(Number(skills!.arcana)).toBe(saved.calculated.skills.arcana.total);
  });

  test('a build save writes them through, and legacy saves of them update the build and its revision', async () => {
    const { http, gm, owner, campaign, id, read, saveBuild, legacy, editStatBlock, allowLevels } = await setup();
    await allowLevels();
    await editStatBlock({ skills: { stealth: '+7' } }).expect(200);
    const { build: base, revisions: { build: rev } } = await read();
    expect(rev).toBe(1);

    const build: PcBuild = {
      ...wizard(base), training: { ...base.training, languages: ['Common', 'Draconic'] },
      story: { ...base.story, alignment: 'CG' }, skills: { arcana: { rank: 'proficient' } }, saves: { int: { rank: 'proficient' } },
    };
    const saved = (await saveBuild(owner.token, { expectedRevision: 1, build, entity: { hp: 24 } }).expect(200)).body as PcSheet;
    expect(saved.revisions.build).toBe(2);
    expect(saved.calculated.skills.arcana.total).toBe(5);
    // The legacy Stealth total stays a manual override until someone derives it.
    expect(saved.calculated.skills.stealth.total).toBe(7);

    const statBlock = await legacy();
    expect(statBlock).toMatchObject({
      hp: 24, languages: ['Common', 'Draconic'], alignment: 'CG', ac: 12, passivePerception: 10, controllerUserIds: [owner.user.id],
    });
    expect(statBlock.skills).toEqual({ arcana: '+5', stealth: '+7' });
    expect(statBlock.saves).toEqual({ int: '+5' });

    // An unchanged legacy round trip of written-through values is not a build change.
    await editStatBlock({ skills: statBlock.skills, saves: statBlock.saves, languages: statBlock.languages }).expect(200);
    expect((await read()).revisions.build).toBe(2);

    await editStatBlock({ languages: ['Common', 'Elvish'], skills: { ...statBlock.skills, arcana: '+9' } }).expect(200);
    let sheet = await read();
    expect(sheet.revisions.build).toBe(3);
    expect(sheet.build.training.languages).toEqual(['Common', 'Elvish']);
    expect(sheet.calculated.skills.arcana.total).toBe(9);

    await asToken(http.put(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), gm.token).send({ data: { ac: 17 } }).expect(200);
    sheet = await read(gm.token);
    expect(sheet.revisions.build).toBe(4);
    expect(sheet.build.armor.manual).toBe(17);
    expect(sheet.calculated.ac.total).toBe(17);
    expect((await legacy()).languages).toEqual(['Common', 'Elvish']);

    const derived = (await saveBuild(gm.token, {
      expectedRevision: 4, build: { ...sheet.build, skills: { ...sheet.build.skills, arcana: { rank: 'expertise', totalOverride: null } } },
    }).expect(200)).body as PcSheet;
    expect(derived.calculated.skills.arcana.total).toBe(7);
    // A client that leaves overrides out keeps the stored choices: the written-through +7 is not pinned.
    const raised = (await saveBuild(gm.token, {
      expectedRevision: 5, build: { ...derived.build, skills: { arcana: { rank: 'expertise' } } },
      entity: { abilityScores: { ...derived.entity.abilityScores, int: 18 } },
    }).expect(200)).body as PcSheet;
    expect(raised.calculated.skills.arcana.total).toBe(8);
    expect(raised.calculated.skills.stealth.total).toBe(7);
  });

  test('the save that makes an NPC a character again writes the sheet\'s numbers, and keeps only what it changes itself', async () => {
    const { http, gm, owner, campaign, id, read, saveBuild, editStatBlock, allowLevels } = await setup();
    await allowLevels();
    const { build: base, revisions } = await read();
    const build: PcBuild = {
      ...wizard(base), armor: { ...base.armor, manual: null }, training: { ...base.training, languages: ['Common', 'Draconic'] },
      story: { ...base.story, alignment: 'CG' }, skills: { arcana: { rank: 'proficient' } }, saves: { int: { rank: 'proficient' } },
    };
    const saved = (await saveBuild(owner.token, { expectedRevision: revisions.build, build }).expect(200)).body as PcSheet;
    const shown = async () => {
      const { ac, skills, saves, passivePerception, languages, alignment } = ((await asToken(
        http.get(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails }).entity;
      return { ac, skills, saves, passivePerception, languages, alignment };
    };
    const sheets = await shown();
    expect(sheets).toMatchObject({ ac: saved.calculated.ac.total, skills: { arcana: '+5' }, saves: { int: '+5' }, passivePerception: 10 });

    const npc = { ac: 17, skills: { stealth: '+9' }, saves: { str: '+8' }, passivePerception: 19, languages: ['Giant'], alignment: 'NE' };
    await editStatBlock({ role: 'npc', ...npc }).expect(200);
    expect(await shown()).toEqual(npc);
    // The Compendium editor sends the lists it shows along with the role.
    await editStatBlock({ role: 'pc', languages: npc.languages, alignment: npc.alignment, skills: npc.skills, saves: npc.saves }).expect(200);
    expect(await shown()).toEqual(sheets);
    const back = await read();
    expect(back.build).toEqual(saved.build);
    expect(back.revisions.build).toBe(saved.revisions.build + 1);

    await editStatBlock({ role: 'npc', ...npc }).expect(200);
    await editStatBlock({ role: 'pc', ac: 18, saves: { ...npc.saves, dex: '+6' }, languages: ['Giant', 'Elvish'] }).expect(200);
    expect(await shown()).toEqual({ ...sheets, ac: 18, saves: { int: '+5', dex: '+6' }, languages: ['Giant', 'Elvish'] });
    expect((await read()).build.armor.manual).toBe(18);
  });

  test.each([['a player character', false], ['an NPC made a character again', true]])(
    'values recalculated for a score changed in the same save stay automatic, for %s', async (_, npc) => {
      const { owner, read, saveBuild, editStatBlock, allowLevels } = await setup();
      await allowLevels();
      const { build: base, revisions } = await read();
      const build: PcBuild = {
        ...wizard(base), armor: { ...base.armor, manual: null },
        skills: { insight: { rank: 'proficient' } }, saves: { wis: { rank: 'proficient' } },
      };
      const saved = (await saveBuild(owner.token, { expectedRevision: revisions.build, build }).expect(200)).body as PcSheet;
      const { abilityScores } = saved.entity;
      const { calculated } = saved;
      if (npc) await editStatBlock({ role: 'npc' }).expect(200);
      const plus = (total: unknown) => `+${Number(total) + 2}`;
      await editStatBlock({
        ...(npc ? { role: 'pc' } : {}), abilityScores: { ...abilityScores, wis: abilityScores.wis + 4, dex: abilityScores.dex + 4 },
        skills: { insight: plus(calculated.skills.insight.total) }, saves: { wis: plus(calculated.saves.wis.total) },
        // The editor leaves a character's automatic one out, and sends an NPC's.
        ...(npc ? { passivePerception: Number(calculated.passivePerception.total) + 2 } : {}), ac: calculated.ac.total + 2,
      }).expect(200);
      const after = await read();
      expect(after.build).toEqual(saved.build);
      expect([after.calculated.skills.insight.total, after.calculated.saves.wis.total, after.calculated.ac.total])
        .toEqual([Number(calculated.skills.insight.total) + 2, Number(calculated.saves.wis.total) + 2, calculated.ac.total + 2]);
    });

  describe('passive Perception in the Compendium editor\'s save', () => {
    /** A saved character, trained in Perception unless told otherwise: Wisdom 10, proficiency +2, so 12 is shown. */
    const saved = async (trained = true) => {
      const made = await setup();
      await made.allowLevels();
      const { build, revisions } = await made.read();
      await made.saveBuild(made.owner.token, { expectedRevision: revisions.build, build: {
        ...wizard(build), skills: trained ? { perception: { rank: 'proficient' } } : {}, passivePerceptionOverride: null,
      } }).expect(200);
      /** What the sheet shows and stores, and the stat block a player's own characters list. */
      const state = async () => {
        const { build: held, calculated } = await made.read();
        return [calculated.passivePerception.total, held.passivePerceptionOverride, (await made.legacy()).passivePerception];
      };
      return { ...made, state };
    };

    test('a number is typed, whatever the sheet shows, and null makes it automatic again', async () => {
      const { read, editStatBlock, saveBuild, owner, state } = await saved();
      expect(await state()).toEqual([12, null, 12]);
      await editStatBlock({ skills: {}, passivePerception: 12 }).expect(200);
      expect(await state()).toEqual([12, 12, 12]);
      await editStatBlock({ passivePerception: null }).expect(200);
      expect(await state()).toEqual([10, null, 10]);
      await editStatBlock({ passivePerception: 10 }).expect(200);
      expect(await state()).toEqual([10, 10, 10]);
      // The player's own sheet save clears it too.
      const { build, revisions } = await read();
      await saveBuild(owner.token, { expectedRevision: revisions.build, build: { ...build, passivePerceptionOverride: null } }).expect(200);
      expect(await state()).toEqual([10, null, 10]);
    });

    test('typed beside a changed score and skill it stays, and a changed score or skill alone stays automatic', async () => {
      const { read, editStatBlock, state } = await saved();
      const { abilityScores } = (await read()).entity;
      const wiser = { ...abilityScores, wis: 14 };
      await editStatBlock({ abilityScores: wiser, skills: { perception: '+4' } }).expect(200);
      expect(await state()).toEqual([14, null, 14]);
      await editStatBlock({ abilityScores, skills: { perception: '+2' } }).expect(200);
      expect(await state()).toEqual([12, null, 12]);
      await editStatBlock({ abilityScores: wiser, skills: {}, passivePerception: 14 }).expect(200);
      expect(await state()).toEqual([14, 14, 14]);
      await editStatBlock({ abilityScores }).expect(200);
      expect(await state()).toEqual([14, 14, 14]);
    });

    // The Compendium editor sends these bodies in `SaveFlow.test.tsx`.
    test.each(PASSIVE_PERCEPTION_SAVES.map(entry => [entry.name, entry] as const))('the editor\'s own save: %s', async (_, { sheet, observant, wis, shown, steps }) => {
      const { read, saveBuild, owner, allowLevels, legacy, editStatBlock, gmTemplates } = await setup();
      const { build, entity, revisions } = await read();
      if (sheet) {
        await allowLevels();
        const grant = observant && await catalogOption('feat', 'Observant', { metadata: { changes: [{ row: { kind: 'add', to: 'check', amount: 5, only: { skills: ['perception'], purpose: 'passive' } } }] } });
        await saveBuild(owner.token, {
          expectedRevision: revisions.build, build: { ...wizard(build), ...sheet, ...(grant ? { features: [feature('observant', grant)] } : {}) },
          entity: { abilityScores: { ...entity.abilityScores, wis } },
        }).expect(200);
      }
      for (const answer of await gmTemplates()) {
        expect({ skills: answer.skills ?? {}, passivePerception: answer.passivePerception ?? undefined, passivePerceptionState: answer.passivePerceptionState })
          .toEqual({ passivePerception: undefined, ...shown });
      }

      for (const [index, { meanwhile, body, saved: expected }] of steps.entries()) {
        if (meanwhile !== undefined) {
          const held = await read();
          await saveBuild(owner.token, { expectedRevision: held.revisions.build, build: { ...held.build, passivePerceptionOverride: meanwhile } }).expect(200);
        }
        const { entity: answer } = (await editStatBlock({ name: `Lin Ashby ${index}`, ...body }).expect(200)).body as { entity: DnD5eEntityDetails };
        for (const { passivePerception, passivePerceptionState } of [answer, ...await gmTemplates()]) {
          expect({ passivePerception, passivePerceptionState }).toEqual({
            passivePerception: expected.shows, passivePerceptionState: { typed: expected.typed !== null, automatic: expected.automatic },
          });
        }
        expect((await legacy()).passivePerception).toBe(expected.shows);
        const after = await read();
        expect([after.calculated.passivePerception.total, after.build.passivePerceptionOverride]).toEqual([expected.shows, sheet ? expected.typed : undefined]);
      }
    });

    test('only the GM\'s answers say whether a character\'s number is typed, and a save that sends it back stores and refuses nothing', async () => {
      const { http, gm, owner, id, campaign, read, legacy, editStatBlock, gmTemplates } = await saved();
      expect((await gmTemplates()).map(entity => entity.passivePerceptionState)).toEqual([{ typed: false, automatic: 12 }, { typed: false, automatic: 12 }, { typed: false, automatic: 12 }]);
      const batch = (await asToken(http.post('/api/dnd5e/entities/batch'), owner.token).send({ entityIds: [id] }).expect(200)).body as { entities: DnD5eEntityDetails[] };
      const browsed = (await asToken(http.get(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), owner.token)).body as { entity?: DnD5eEntityDetails };
      const summaries = (await asToken(http.get(`/api/dnd5e/entities/summary?campaignId=${campaign.id}`), gm.token).expect(200)).body as unknown;
      expect(batch.entities).toHaveLength(1);
      expect(JSON.stringify([batch, browsed, summaries, await legacy(), await read(), await read(gm.token)])).not.toContain('passivePerceptionState');

      const { entity } = (await editStatBlock({ name: 'Lin Ashby', passivePerceptionState: { typed: true, automatic: 30 } }).expect(200)).body as { entity: DnD5eEntityDetails };
      expect(entity).toMatchObject({ name: 'Lin Ashby', passivePerception: 12, passivePerceptionState: { typed: false, automatic: 12 } });
    });

    test('the automatic number counts an item the character wears, and an NPC has no such state', async () => {
      const { http, gm, id, editStatBlock, gmTemplates, replaceInventory } = await saved();
      const luckstone = ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
        name: 'Luckstone', source: 'HB', category: 'gear', rarity: 'uncommon', requiresAttunement: false, aliases: [],
        details: { effects: [{ kind: "add", to: "check", amount: 3 }] }, placement: { campaignIds: null, hidden: false },
      } satisfies ItemInput & { placement: unknown }).expect(201)).body as { item: Item }).item;
      await replaceInventory([{ name: 'Luckstone', quantity: 1, itemId: luckstone.id, equipped: true }]);
      expect((await gmTemplates()).map(entity => entity.passivePerceptionState)).toEqual(Array(3).fill({ typed: false, automatic: 15 }));
      const { entity } = (await editStatBlock({ role: 'npc' }).expect(200)).body as { entity: DnD5eEntityDetails };
      expect(entity).not.toHaveProperty('passivePerceptionState');
      const read = (await asToken(http.get(`/api/dnd5e/entities/${id}`), gm.token).expect(200)).body as { entity: DnD5eEntityDetails };
      expect(read.entity).not.toHaveProperty('passivePerceptionState');
    });

    test('a character without a saved sheet keeps an automatic number up to date and a typed one as it is', async () => {
      const { legacy, editStatBlock } = await setup();
      const shown = async () => (await legacy()).passivePerception;
      await editStatBlock({ passivePerception: 10 }).expect(200);
      await editStatBlock({ skills: { perception: '+4' } }).expect(200);
      expect(await shown()).toBe(14);
      await editStatBlock({ passivePerception: 17 }).expect(200);
      await editStatBlock({ skills: { perception: '+5' } }).expect(200);
      expect(await shown()).toBe(17);
      await editStatBlock({ passivePerception: null }).expect(200);
      expect(await shown()).toBe(15);
    });
  });
});

describe('build and play revisions are independent', () => {
  test('a slot spent and a later build save both survive, and of two saves from one revision exactly one wins', async () => {
    const { owner, gm, read, saveBuild, command } = await setup();
    const built = (await saveBuild(gm.token, { expectedRevision: 0, build: wizard((await read()).build) }).expect(200)).body as PcSheet;

    const spent = (await command(owner.token, { kind: 'spendPool', poolId: 'slot:1', amount: 1, expected: { build: 1, play: 0 } }).expect(200)).body as PcSheet;
    expect(spent.revisions).toMatchObject({ build: 1, play: 1 });
    await saveBuild(gm.token, { expectedRevision: 1, build: { ...built.build, story: { ...built.build.story, backstory: 'Raised by owls.' } } }).expect(200);

    const fresh = await read();
    expect(fresh.calculated.pools.find(pool => pool.id === 'slot:1')).toMatchObject({ capacity: 4, current: 3 });
    expect(fresh.build.story.backstory).toBe('Raised by owls.');

    const race = await Promise.all(['First', 'Second'].map(name =>
      saveBuild(owner.token, { expectedRevision: 2, build: { ...fresh.build, story: { ...fresh.build.story, notes: name } } })));
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    const lost = race.find(response => response.status === 409)!.body as PcSheetConflict;
    expect(lost).toMatchObject({ reason: 'stale', domain: 'build', sheet: { revisions: { build: 3, play: 1 } } });
    const winner = (race.find(response => response.status === 200)!.body as PcSheet).build.story.notes;
    expect((await read()).build.story.notes).toBe(winner);

    const stale = (await command(owner.token, { kind: 'setXp', xp: 300, expected: { play: 0 } }).expect(409)).body as PcSheetConflict;
    expect(stale).toMatchObject({ reason: 'stale', domain: 'play', sheet: { play: { xp: 0 }, revisions: { play: 1 } } });
  });
});

describe('level records, scores and grants', () => {
  test('levels, origin scores and custom notes read back equal, and only a matching history can lower the class', async () => {
    const { owner, read, saveBuild, allowLevels } = await setup();
    await allowLevels();
    const base = wizard((await read()).build);
    const rich: PcBuild = {
      ...base,
      levels: [1, 2, 3].map(level => ({ level, classId: WIZARD, hp: { method: 'average' as const, value: 4 }, spells: [] })),
      originScores: { method: 'array', base: { str: 8, dex: 14, con: 13, int: 15, wis: 12, cha: 10 } },
      customNotes: [{ decision: 'origin:species', kind: 'typedValue', label: 'Species typed by hand' }],
    };
    const saved = (await saveBuild(owner.token, { expectedRevision: 0, build: rich }).expect(200)).body as PcSheet;
    expect(saved.build).toMatchObject({ levels: rich.levels, originScores: rich.originScores, customNotes: rich.customNotes });
    expect((await read()).build).toMatchObject({ levels: rich.levels, originScores: rich.originScores, customNotes: rich.customNotes });

    for (const levels of [undefined, rich.levels?.slice(0, 2), [...rich.levels!, rich.levels![2]]]) {
      const refused = await saveBuild(owner.token, {
        expectedRevision: saved.revisions.build, build: { ...saved.build, levels }, entity: { hp: 12 },
      }).expect(400);
      expect(refused.body.details).toContainEqual(expect.objectContaining({ path: 'build.levels' }));
      expect(await read()).toMatchObject({ revisions: saved.revisions, build: saved.build, entity: { hp: saved.entity.hp } });
    }

    const plan = resolveChangePlan(saved, { kind: 'removeLevels', fromLevel: 3 }, new Map());
    const lowered = (await saveBuild(owner.token, { expectedRevision: saved.revisions.build, build: plan.build, entity: plan.entity }).expect(200)).body as PcSheet;
    expect(lowered.entity.hp).toBe(15);
    expect(lowered.play.grantedLevel).toBe(20);
    expect(lowered.build.levels?.map(entry => entry.level)).toEqual([1, 2]);
    expect(lowered.build.originScores).toEqual(rich.originScores);
  });

  test('a GM grants a level without touching the build revision; the controlling player is refused and has no such capability', async () => {
    const { gm, owner, read, command } = await setup();
    const before = await read(gm.token);
    expect(before.context.capabilities.commands).toContain('grantLevel');
    expect((await read()).context.capabilities.commands).not.toContain('grantLevel');

    const granted = (await command(gm.token, { kind: 'grantLevel', level: 3, expected: { play: before.revisions.play } }).expect(200)).body as PcSheet;
    expect(granted.play.grantedLevel).toBe(3);
    expect(granted.revisions.build).toBe(before.revisions.build);
    expect(granted.revisions.play).toBe(before.revisions.play + 1);

    const refused = (await command(owner.token, { kind: 'grantLevel', level: 9, expected: { play: granted.revisions.play } }).expect(409)).body as PcSheetConflict;
    expect(refused.reason).toBe('capability');
    expect((await read()).play.grantedLevel).toBe(3);
  });
});

describe('catalog references resolve on the server', () => {
  test('an unassignable option or an invalid class leaves entity and sheet rows unchanged; an accepted one keeps its approved text', async () => {
    const { owner, campaign, elsewhere, id, read, saveBuild, legacy } = await setup();
    const alert = await catalogOption('feat', 'Alert', {
      text: 'Add your proficiency bonus to initiative.',
      choices: [{ key: 'skill', label: 'Skill', kind: 'skill', count: 1, values: [{ value: 'arcana', label: 'Arcana' }, { value: 'history', label: 'History' }] }],
    });
    const hidden = await catalogOption('feat', 'Secret Feat', { hidden: true });
    const scopedAway = await catalogOption('feat', 'Away Feat', { campaignId: elsewhere.id });
    const base = (await read()).build;
    const forgedFeature = (catalogId: number, skill = 'arcana') => ({
      id: 'feat-1' as PcFeatureId, name: 'Whatever', source: { name: 'Forged', catalogId }, category: 'feat' as const,
      choices: [{ key: 'skill', selections: [{ key: skill, label: 'Forged label' }] }], paragraphs: ['Forged text.'],
    });

    const classAsFeat = { ...wizard(base, 1), classes: [{ id: WIZARD, origin: { name: 'Wizard', catalogId: alert, choices: [] }, level: 1, hitDie: 6 as const }] };
    const refused = await saveBuild(owner.token, { expectedRevision: 0, build: classAsFeat, entity: { name: 'Renamed' } }).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: 'build.classes.0.origin.catalogId' })]);
    for (const optionId of [hidden, scopedAway, 999_999]) {
      await saveBuild(owner.token, { expectedRevision: 0, build: { ...base, features: [forgedFeature(optionId)] } }).expect(400);
    }
    await saveBuild(owner.token, { expectedRevision: 0, build: wizard(base, 21) }).expect(400);
    const badChoice = await saveBuild(owner.token, { expectedRevision: 0, build: { ...base, features: [forgedFeature(alert, 'stealth')] } }).expect(400);
    expect(badChoice.body.details).toEqual([expect.objectContaining({ path: 'build.features.0.choices.0.selections.0.key' })]);
    expect(await sheetRow(id)).toBeNull();
    expect((await legacy()).name).toBe('Lin');

    const saved = (await saveBuild(owner.token, { expectedRevision: 0, build: { ...base, features: [forgedFeature(alert)] } }).expect(200)).body as PcSheet;
    expect(saved.build.features[0]).toMatchObject({
      name: 'Alert', source: { name: 'Alert', book: 'HB', catalogId: alert }, paragraphs: ['Add your proficiency bonus to initiative.'],
      choices: [{ key: 'skill', selections: [{ key: 'arcana', label: 'Arcana' }] }],
    });

    // A later catalog edit does not rewrite the acquired text, nor can the client.
    await dnd5ePool.execute(
      "UPDATE dnd5e.pc_catalog_options SET content = JSON_SET(content, '$.sections[0].text', 'Changed.') WHERE id = ?", [alert]);
    const resaved = (await saveBuild(owner.token, {
      expectedRevision: 1, build: { ...saved.build, features: [{ ...saved.build.features[0], name: 'Ever Ready', paragraphs: ['Forged.'] }] },
    }).expect(200)).body as PcSheet;
    expect(resaved.build.features[0]).toMatchObject({ name: 'Ever Ready', paragraphs: ['Add your proficiency bonus to initiative.'] });
    expect(campaign.id).toBeGreaterThan(0);
  });
});

describe('custom rules text on a catalog feature', () => {
  test('stays on the character with its links and acquired text, through hiding and choice changes, until it is restored', async () => {
    const { owner, read, saveBuild } = await setup();
    const tough = await catalogOption('feat', 'Tough', { text: 'Hit point maximum increases.' });
    const origin = await catalogOption('feat', 'Origin', {
      text: 'Pick a feat.', choices: [{ key: 'bonus', label: 'Bonus feat', kind: 'feat', count: 1, filter: { families: [] } }],
    });
    const save = async (edit: (feature: PcFeature) => PcFeature) => {
      const sheet = await read();
      const saved = (await saveBuild(owner.token, {
        expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(edit) },
      }).expect(200)).body as PcSheet;
      return saved.build.features[0];
    };
    // A new feature cannot bring its own text.
    const [acquired] = ((await saveBuild(owner.token, {
      expectedRevision: 0,
      build: { ...(await read()).build, features: [{
        ...feature('origin-1', origin, [{ key: 'bonus', selections: [{ key: 'new', label: 'x', catalogId: tough }] }]), sourceParagraphs: ['Forged.'],
      }] },
    }).expect(200)).body as PcSheet).build.features;
    expect(acquired.paragraphs).toEqual(['Pick a feat.']);
    expect(acquired).not.toHaveProperty('sourceParagraphs');

    const custom = await save(entry => ({ ...entry, paragraphs: ['Our rule.'], sourceParagraphs: ['Forged original.'] }));
    expect(custom).toEqual({ ...acquired, paragraphs: ['Our rule.'], sourceParagraphs: ['Pick a feat.'] });

    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id = ?', [origin]);
    expect(await save(entry => ({ ...entry, paragraphs: ['Our second rule.'] }))).toMatchObject({ paragraphs: ['Our second rule.'], sourceParagraphs: ['Pick a feat.'] });
    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET is_hidden = 0 WHERE id = ?', [origin]);
    expect(await save(entry => ({ ...entry, choices: [] }))).toMatchObject({
      source: acquired.source, choices: [], paragraphs: ['Our second rule.'], sourceParagraphs: ['Pick a feat.'],
    });

    const restored = await save(entry => ({ ...entry, sourceParagraphs: undefined }));
    expect(restored).toEqual({ ...acquired, choices: [] });
  });
});

describe('play commands', () => {
  test('a hidden recovery keeps the granting die on reads and stale answers, and only a controller can spend it', async () => {
    const { owner, other, read, command, id, elsewhere } = await setup();
    const initial = await read();
    const poolId = 'focus' as PcPoolDefinition['id'];
    const allowanceId = 'use' as PcPoolDefinition['id'];
    const grant = await catalogOption('classFeature', 'Recovery', { hidden: true });
    const borrower = await catalogOption('classFeature', 'Other technique', { hidden: true });
    const feature = (name: string, catalogId: number, die: string): PcFeature => ({
      id: `feature-${catalogId}` as PcFeatureId, name, category: 'class', classId: WIZARD, poolIds: [allowanceId],
      source: { name, catalogId, applied: [`effect.dice=${die}`] }, choices: [], paragraphs: [],
    });
    // Both links disappear for this viewer. Only the second feature grants the allowance.
    const provider = feature('Recovery', grant, '1d10');
    await withTransaction(dnd5ePool, async db => {
      await storePcBuild(db, id, {
        ...wizard(initial.build), features: [feature('Other technique', borrower, '1d4'), provider],
        pools: [
          { id: poolId, label: 'Focus', source: { name: 'Wizard' }, capacity: 0, scaling: { classId: WIZARD, kind: 'fixed', amount: 3 },
            recovery: [{ kind: 'optional', on: 'initiative', allowance: 'recovery', healsLevelPlusDie: true }] },
          { id: allowanceId, resourceKey: 'recovery', label: 'Recovery', source: provider.source, capacity: 0,
            scaling: { classId: WIZARD, kind: 'fixed', amount: 1 }, recovery: [{ kind: 'all', on: 'long' }] },
        ],
      }, 1);
      await storePcPlay(db, id, { ...initial.play, spent: { [poolId]: 2 }, offers: [{ poolId, allowanceId, restores: 2 }] },
        { play: 1, carry: 0 });
    });
    const offered = await read();
    expect(JSON.stringify(offered.build)).not.toContain('"catalogId"');
    expect(offered.calculated.offers).toMatchObject([{ allowanceId, restores: 2, healing: { level: 3, die: { count: 1, faces: 10 } } }]);
    const answer = { kind: 'answerRecovery', allowanceId, accept: true, expected: offered.revisions };
    await command(other.token, answer).expect(404);
    await command(owner.token, answer, elsewhere.id).expect(404);
    const stale = await command(owner.token, { ...answer, expected: { ...offered.revisions, build: 0 } }).expect(409);
    expect(stale.body).toMatchObject({ reason: 'stale', domain: 'build', sheet: offered });
    expect(await read()).toEqual(offered);
    await command(owner.token, answer).expect(200);
    const accepted = await read();
    expect(accepted.play.spent).toEqual({ [allowanceId]: 1 });
    expect(accepted.calculated.offers).toEqual([]);
    expect(accepted.revisions.play).toBe(offered.revisions.play + 1);
  });

  test('pools spend to zero, refuse overuse and recover through short and long rests', async () => {
    const { owner, gm, read, saveBuild, command } = await setup();
    await saveBuild(gm.token, { expectedRevision: 0, build: wizard((await read()).build) }).expect(200);
    const run = async (body: Record<string, unknown>, status = 200) => {
      const sheet = await read();
      return (await command(owner.token, { ...body, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(status)).body as PcSheet & PcSheetConflict;
    };

    await run({ kind: 'spendPool', poolId: 'slot:1', amount: 4 });
    const overuse = await run({ kind: 'spendPool', poolId: 'slot:1', amount: 1 }, 409);
    expect(overuse.reason).toBe('resource');
    await run({ kind: 'setHp', hp: 5 });

    const short = await run({ kind: 'rest', rest: { kind: 'short', completed: true, hitDice: [{ poolId: `hd:${WIZARD}`, roll: 4 }] } });
    expect(short.vitals.currentHp).toBe(10);
    expect(short.calculated.pools.find(pool => pool.id === `hd:${WIZARD}`)).toMatchObject({ current: 2 });
    expect(short.calculated.pools.find(pool => pool.id === 'slot:1')).toMatchObject({ current: 0 });

    await run({ kind: 'rest', rest: { kind: 'long', completed: true } });
    const rested = await read();
    expect(rested.vitals.currentHp).toBe(20);
    expect(rested.calculated.pools.find(pool => pool.id === 'slot:1')).toMatchObject({ current: 4 });
    expect(rested.calculated.pools.find(pool => pool.id === `hd:${WIZARD}`)).toMatchObject({ current: 3 });
    expect(rested.revisions.play).toBe(4);
  });

  test('two calls consuming the last item store one decrement', async () => {
    const { owner, command, inventory, replaceInventory } = await setup();
    await replaceInventory([{ name: 'Potion of Healing', quantity: 1 }]);
    const { items: [potion], revision } = await inventory();

    const race = await Promise.all([1, 2].map(() =>
      command(owner.token, { kind: 'consumeItem', rowId: potion.rowId, amount: 1, expected: { inventory: revision } })));
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    expect(await inventory()).toEqual({ items: [], revision: revision + 1 });
  });

  test('gear commands split a tracked copy out of a stack, keep custom attunement server-owned, and set charges within capacity', async () => {
    const { http, gm, owner, id, campaign, read, command, inventory, replaceInventory } = await setup();
    await replaceInventory([{ name: 'Lucky charm', quantity: 2, requiresAttunement: true }]);
    const { items: [stack] } = await inventory();
    const gear = async (body: Record<string, unknown>, status = 200) => {
      const sheet = await read();
      return (await command(owner.token, { ...body, expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } })
        .expect(status)).body as PcSheet & PcSheetConflict;
    };

    const attuned = await gear({ kind: 'attune', rowId: stack.rowId, completedRest: true });
    const [rest, copy] = attuned.inventory.items;
    expect(rest).toMatchObject({ rowId: stack.rowId, quantity: 1 });
    expect(rest.copy).toBeUndefined();
    expect(copy).toMatchObject({ quantity: 1, copy: { attuned: true, customAttunement: { identity: stack.rowId } } });
    expect(copy.rowId).not.toBe(stack.rowId);
    // The other charm is the same custom item: one attuned copy per item.
    expect((await gear({ kind: 'attune', rowId: stack.rowId, completedRest: true }, 409)).reason).toBe('eligibility');
    await gear({ kind: 'attune', rowId: copy.rowId, completedRest: true, customAttunement: { identity: 'forged' } }, 400);

    const wand = ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
      placement: { campaignIds: null, hidden: false }, name: 'Wand of Sparks', source: 'HB', category: 'wand', rarity: 'uncommon',
      requiresAttunement: false, aliases: [], details: { description: 'Sparks.', charges: 3 },
    } satisfies ItemInput & { placement: unknown }).expect(201)).body as { item: Item }).item;
    await asToken(http.post(`/api/dnd5e/entities/${id}/inventory/items?campaignId=${campaign.id}`), owner.token)
      .send({ itemId: wand.id, quantity: 1 }).expect(201);
    const wandRow = (await inventory()).items.find(row => row.itemId === wand.id)!;
    const untracked = (await read()).inventory.items.find(row => row.rowId === wandRow.rowId);
    expect(untracked).toMatchObject({ itemId: wand.id, chargeCapacity: 3 });
    expect(untracked?.copy).toBeUndefined();
    const charges = async (body: Record<string, unknown>, status = 200) => {
      const sheet = await read();
      return (await command(owner.token, { ...body, rowId: wandRow.rowId, expected: { inventory: sheet.revisions.inventory } })
        .expect(status)).body as PcSheet & PcSheetConflict;
    };
    await charges({ kind: 'spendCharge', amount: 2 });
    expect((await inventory()).items.find(row => row.rowId === wandRow.rowId)?.copy).toEqual({ charges: { current: 1, max: 3 } });
    expect((await charges({ kind: 'spendCharge', amount: 2 }, 409)).reason).toBe('resource');
    await charges({ kind: 'setCharges', current: 4 }, 400);
    await charges({ kind: 'setCharges', current: 3 });
    expect((await inventory()).items.find(row => row.rowId === wandRow.rowId)?.copy).toBeUndefined();
  });

  test("a player's conflict carries only what their read shows", async () => {
    const { http, gm, owner, id, campaign, read, command } = await setup();
    const relic = ((await asToken(http.post('/api/dnd5e/items'), gm.token).send({
      placement: { campaignIds: null, hidden: true }, name: 'Sealed Relic', source: 'HB', category: 'wondrous item', rarity: 'rare',
      requiresAttunement: false, aliases: [], details: { description: 'Secret.', charges: 5 },
    } satisfies ItemInput & { placement: unknown }).expect(201)).body as { item: Item }).item;
    await asToken(http.post(`/api/dnd5e/entities/${id}/inventory/items?campaignId=${campaign.id}`), gm.token)
      .send({ itemId: relic.id, quantity: 1 }).expect(201);

    const sheet = await read();
    const stale = (await command(owner.token, { kind: 'consumeItem', rowId: sheet.inventory.items[0].rowId, amount: 1, expected: { inventory: 0 } })
      .expect(409)).body as PcSheetConflict;
    expect(stale.sheet.inventory.items).toEqual([expect.objectContaining({ name: 'Sealed Relic', quantity: 1 })]);
    expect(sheet.inventory.items[0]).not.toHaveProperty('chargeCapacity');
    expect(stale.sheet.inventory.items[0].itemId).toBeUndefined();
    expect(stale.sheet.inventory.items[0]).not.toHaveProperty('chargeCapacity');
    expect(JSON.stringify(stale)).not.toContain('Secret');
    expect((await read(gm.token)).inventory.items[0]).toMatchObject({ itemId: relic.id, chargeCapacity: 5 });
  });
});

describe('campaign access is checked again inside the write', () => {
  test('membership, party placement or an active campaign lost after the request began is the same 404 and writes nothing', async () => {
    const cases = [
      { label: 'membership', gm: false, write: 'command', revoke: (c: number, user: number) => campaignService.removeMember(c, user) },
      { label: 'party', gm: false, write: 'build', revoke: (c: number, _user: number, entity: number) => campaignService.removePartyMember(c, entity) },
      { label: 'archive (player)', gm: false, write: 'build', revoke: (c: number) => campaignService.archiveCampaign(c) },
      { label: 'archive (GM)', gm: true, write: 'command', revoke: (c: number) => campaignService.archiveCampaign(c) },
    ] as const;
    for (const { label, gm: asGm, write, revoke } of cases) {
      const { gm, owner, campaign, id, read, saveBuild, command } = await setup();
      const { build } = await read();
      const token = asGm ? gm.token : owner.token;
      const response = await revokedMidWrite(() => revoke(campaign.id, owner.user.id, id), () => write === 'command'
        ? command(token, { kind: 'setXp', xp: 300, expected: { play: 0 } })
        : saveBuild(token, { expectedRevision: 0, build: wizard(build), entity: { name: 'Changed' } }));
      expect({ label, status: response.status }).toEqual({ label, status: 404 });
      expect(await sheetRow(id)).toBeNull();
      const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT name FROM core.entities WHERE id = ?', [id]);
      expect(rows[0].name).toBe('Lin');
    }
  });
});

describe('acquired catalog and spell links follow the viewer\'s campaign scope', () => {
  test('hidden, out-of-campaign and deleted targets lose their link but keep the snapshot, and a redacted round trip keeps the stored links', async () => {
    const { http, gm, owner, campaign, elsewhere, id, read, saveBuild, command, allowLevels } = await setup();
    await allowLevels();
    const classOption = await catalogOption('class', 'Arcanist', { text: 'Class rules.' });
    const background = await catalogOption('background', 'Sage', { text: 'Background rules.' });
    const tough = await catalogOption('feat', 'Tough', { text: 'Hit point maximum increases.' });
    const origin = await catalogOption('feat', 'Magic Origin', {
      text: 'Pick a feat and a cantrip.',
      choices: [
        { key: 'bonus', label: 'Bonus feat', kind: 'feat', count: 1, filter: { families: [] } },
        { key: 'cantrip', label: 'Cantrip', kind: 'spell', count: 1, filter: { levels: [0] } },
      ],
    });
    const spell = ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
      ...spellInput('Ember Mote', 0, ['Wizard']), placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { spell: Spell }).spell;

    const base = (await read()).build;
    const acquired: PcBuild = {
      ...wizard(base),
      classes: [{ id: WIZARD, origin: { name: 'x', catalogId: classOption, choices: [] }, level: 3, hitDie: 6 }],
      background: { name: 'x', catalogId: background, choices: [] },
      features: [feature('origin-1', origin, [
        { key: 'bonus', selections: [{ key: 'new', label: 'x', catalogId: tough }] },
        { key: 'cantrip', selections: [{ key: 'new', label: 'x', spellId: spell.id }] },
      ])],
    };
    const saved = (await saveBuild(owner.token, { expectedRevision: 0, build: acquired }).expect(200)).body as PcSheet;
    const [bonus, cantrip] = saved.build.features[0].choices;
    expect(bonus.selections).toEqual([{ key: 'pick-1', label: 'Tough', paragraphs: ['Hit point maximum increases.'], catalogId: tough }]);
    expect(cantrip.selections).toEqual([expect.objectContaining({ key: 'pick-1', label: 'Ember Mote', spellId: spell.id })]);
    const full = await storedBuild(id);

    // Hidden (class, Tough, the spell in this campaign), moved to another campaign (Magic Origin), deleted (Sage).
    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id IN (?, ?)', [classOption, tough]);
    await listOption(origin, elsewhere.id);
    await dnd5ePool.execute('DELETE FROM dnd5e.pc_catalog_options WHERE id = ?', [background]);
    await asToken(http.put(`/api/dnd5e/spells/${spell.id}/visibility?campaignId=${campaign.id}`), gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);

    const player = await read();
    expect(JSON.stringify(player.build)).not.toMatch(/catalogId|spellId/);
    // A hidden origin keeps its stored answers' text (none were given here), links stripped (10-r7).
    expect(player.build.classes[0].origin).toEqual({ name: 'Arcanist', book: 'HB', choices: [] });
    expect(player.build.background).toEqual({ name: 'Sage', book: 'HB', choices: [] });
    expect(player.build.features[0]).toMatchObject({
      name: 'Magic Origin', source: { name: 'Magic Origin', book: 'HB' }, paragraphs: ['Pick a feat and a cantrip.'],
      choices: [
        { key: 'bonus', selections: [{ key: 'pick-1', label: 'Tough', paragraphs: ['Hit point maximum increases.'] }] },
        { key: 'cantrip', selections: [expect.objectContaining({ key: 'pick-1', label: 'Ember Mote' })] },
      ],
    });
    const conflict = (await command(owner.token, { kind: 'setXp', xp: 1, expected: { play: 7 } }).expect(409)).body as PcSheetConflict;
    expect(JSON.stringify(conflict.sheet.build)).not.toMatch(/catalogId|spellId/);

    // The GM sees hidden links in this campaign, not out-of-campaign or deleted ones.
    const gmView = await read(gm.token);
    expect(gmView.build.classes[0].origin.catalogId).toBe(classOption);
    expect(gmView.build.features[0].choices[0].selections[0].catalogId).toBe(tough);
    expect(gmView.build.features[0].choices[1].selections[0].spellId).toBe(spell.id);
    expect(gmView.build.features[0].source.catalogId).toBeUndefined();
    expect(gmView.build.background?.catalogId).toBeUndefined();

    // Saving either redacted view back keeps every stored link and snapshot; as nothing changes, no revision advances
    // (catalog-vitals 04-F1).
    const playerSaved = (await saveBuild(owner.token, { expectedRevision: 1, build: player.build }).expect(200)).body as PcSheet;
    expect(await storedBuild(id)).toEqual(full);
    expect(playerSaved.revisions.build).toBe(1);
    await saveBuild(gm.token, { expectedRevision: playerSaved.revisions.build, build: gmView.build }).expect(200);
    expect(await storedBuild(id)).toEqual(full);
    expect((await read(gm.token)).revisions.build).toBe(1);
  });

  test('only the unchanged redacted selection keeps its stored link; a changed one without a link is refused and nothing is written', async () => {
    const { gm, owner, id, read, saveBuild } = await setup();
    const tough = await catalogOption('feat', 'Tough', { text: 'Hit point maximum increases.' });
    const origin = await catalogOption('feat', 'Magic Origin', {
      choices: [{ key: 'bonus', label: 'Bonus feat', kind: 'feat', count: 1, filter: { families: [] } }],
    });
    const base = (await read()).build;
    await saveBuild(owner.token, {
      expectedRevision: 0,
      build: { ...base, features: [feature('origin-1', origin, [{ key: 'bonus', selections: [{ key: 'new', label: 'x', catalogId: tough }] }])] },
    }).expect(200);
    const full = await storedBuild(id);
    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id = ?', [tough]);

    const changedLabel = (sheet: PcSheet): PcBuild => ({
      ...sheet.build,
      features: [{ ...sheet.build.features[0], choices: [{ key: 'bonus', selections: [{ key: 'pick-1', label: 'Tougher', paragraphs: ['Hit point maximum increases.'] }] }] }],
    });
    // The player's view has no link; the GM's keeps the hidden link. Either way, a changed pick
    // without a link is a new pick that names no option.
    const player = await read();
    expect(player.build.features[0].choices[0].selections).toEqual([{ key: 'pick-1', label: 'Tough', paragraphs: ['Hit point maximum increases.'] }]);
    for (const [token, sheet] of [[owner.token, player], [gm.token, await read(gm.token)]] as const) {
      const refused = await saveBuild(token, { expectedRevision: 1, build: changedLabel(sheet) }).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path: 'build.features.0.choices.0.selections.0.catalogId' })]);
      expect(await storedBuild(id)).toEqual(full);
      expect((await read()).revisions.build).toBe(1);
    }

    await saveBuild(owner.token, { expectedRevision: 1, build: player.build }).expect(200);
    expect(await storedBuild(id)).toEqual(full);
  });
});

describe('legacy template writes and the build revision', () => {
  test('a legacy edit of a field a build save replaces makes an older build save stale, with or without a stored build, and play stays free', async () => {
    const { http, gm, owner, campaign, id, read, saveBuild, command, editStatBlock, allowLevels } = await setup();
    await allowLevels();
    // No build yet: a GM rename advances the build revision.
    const before = await read();
    await asToken(http.put(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), gm.token).send({ data: { name: 'Lin the Bold' } }).expect(200);
    expect((await read()).revisions).toEqual({ ...before.revisions, build: 1 });
    const staleFirst = (await saveBuild(owner.token, { expectedRevision: 0, build: before.build, entity: { name: 'Lin' } }).expect(409)).body as PcSheetConflict;
    expect(staleFirst).toMatchObject({ reason: 'stale', domain: 'build', sheet: { entity: { name: 'Lin the Bold' } } });

    const built = (await saveBuild(owner.token, { expectedRevision: 1, build: wizard(before.build) }).expect(200)).body as PcSheet;
    const scores = built.entity.abilityScores;
    await editStatBlock({ abilityScores: { ...scores, int: 18 } }).expect(200);
    const after = await read();
    expect(after.revisions).toEqual({ ...built.revisions, build: built.revisions.build + 1 });
    await saveBuild(owner.token, { expectedRevision: built.revisions.build, build: built.build, entity: { abilityScores: scores } }).expect(409);
    expect((await read()).entity.abilityScores.int).toBe(18);

    // Play commands only check the play revision.
    await command(owner.token, { kind: 'setXp', xp: 300, expected: { play: after.revisions.play } }).expect(200);
  });

  test('maximum HP changes clamp current HP and advance play and carry, through the sheet and legacy writes', async () => {
    const { owner, id, read, saveBuild, command, editStatBlock } = await setup();
    // Null means full: lowering the maximum keeps it full and still advances the vitals revisions.
    await editStatBlock({ hp: 18 }).expect(200);
    expect(await currentHp(id)).toBeNull();
    expect(await sheetRow(id)).toMatchObject({ play_revision: 1, carry_revision: 1 });
    expect((await read()).vitals).toMatchObject({ currentHp: 18, fullHp: 18 });

    // Sheet: lower below current HP, then raise again; the old current HP never returns.
    let sheet = await read();
    sheet = (await command(owner.token, { kind: 'setHp', hp: 15, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    let row = await sheetRow(id);
    sheet = (await saveBuild(owner.token, { expectedRevision: sheet.revisions.build, build: sheet.build, entity: { hp: 10 } }).expect(200)).body as PcSheet;
    expect(sheet.vitals).toMatchObject({ currentHp: 10, fullHp: 10 });
    expect(await currentHp(id)).toBe(10);
    expect(await sheetRow(id)).toMatchObject({ play_revision: row.play_revision + 1, carry_revision: row.carry_revision + 1 });
    sheet = (await saveBuild(owner.token, { expectedRevision: sheet.revisions.build, build: sheet.build, entity: { hp: 20 } }).expect(200)).body as PcSheet;
    expect(sheet.vitals).toMatchObject({ currentHp: 10, fullHp: 20 });

    // Legacy: the same through the stat-block editor.
    sheet = (await command(owner.token, { kind: 'setHp', hp: 15, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    row = await sheetRow(id);
    await editStatBlock({ hp: 10 }).expect(200);
    expect(await currentHp(id)).toBe(10);
    expect(await sheetRow(id)).toMatchObject({ play_revision: row.play_revision + 1, carry_revision: row.carry_revision + 1 });
    await editStatBlock({ hp: 20 }).expect(200);
    expect((await read()).vitals).toMatchObject({ currentHp: 10, fullHp: 20 });
    // A stale play command from before the change is refused.
    await command(owner.token, { kind: 'setHp', hp: 20, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(409);
  });

  test('a legacy save that leaves out a skill or save the stat block listed clears it from the build', async () => {
    const { http, gm, owner, campaign, id, read, saveBuild, legacy, editStatBlock, allowLevels } = await setup();
    await allowLevels();
    const base = await read();
    const build: PcBuild = { ...wizard(base.build), skills: { arcana: { rank: 'proficient' }, history: { rank: 'proficient' } }, saves: { int: { rank: 'proficient' }, wis: { rank: 'proficient' } } };
    await saveBuild(owner.token, { expectedRevision: base.revisions.build, build }).expect(200);
    expect(await legacy()).toMatchObject({ skills: { arcana: '+5', history: '+5' }, saves: { int: '+5', wis: '+2' } });

    // Omitting the whole field in a partial patch clears nothing.
    await editStatBlock({ name: 'Lin II' }).expect(200);
    expect(await legacy()).toMatchObject({ skills: { arcana: '+5', history: '+5' }, saves: { int: '+5', wis: '+2' } });

    let rev = (await read()).revisions.build;
    await editStatBlock({ skills: { history: '+5' } }).expect(200);
    let sheet = await read();
    expect(sheet.revisions.build).toBe(rev + 1);
    expect(sheet.calculated.skills.arcana).toMatchObject({ rank: 'none', total: 3 });
    expect((await legacy()).skills).toEqual({ history: '+5' });

    rev = sheet.revisions.build;
    await asToken(http.put(`/api/dnd5e/entities/${id}?campaignId=${campaign.id}`), gm.token).send({ data: { saves: { int: '+5' } } }).expect(200);
    sheet = await read(gm.token);
    expect(sheet.revisions.build).toBe(rev + 1);
    expect(sheet.calculated.saves.wis).toMatchObject({ rank: 'none', total: 0 });
    expect((await legacy()).saves).toEqual({ int: '+5' });
  });
});

describe('catalog choices are typed and validated on the server', () => {
  test('visible catalog features and picks carry provenance, family and progression metadata', async () => {
    const { gm, owner, read, saveBuild } = await setup();
    const trip = await catalogOption('optionalFeature', 'Trip Attack', { families: ['MV:B'] });
    const omen = await catalogOption('optionalFeature', 'Omen', { families: ['Combat maneuver'] });
    const style = await catalogOption('optionalFeature', 'Dueling', { families: ['FS:F'] });
    const invocation = await catalogOption('optionalFeature', 'Agonizing Blast', { families: ['EI'] });
    const metamagic = await catalogOption('optionalFeature', 'Subtle Spell', { families: ['MM'] });
    const tough = await catalogOption('feat', 'Tough', { families: ['O'] });
    const background = await catalogOption('background', 'Farmer');
    const superiority = await catalogOption('subclassFeature', 'Combat Superiority', {
      choices: [{ key: 'maneuvers', label: 'Maneuvers', kind: 'optionalFeature', level: 3, count: 1, filter: { families: ['MV:B'] } }],
    });
    await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET import_key = 'optionalFeature|agonizing-blast' WHERE id = ?", [invocation]);
    await dnd5ePool.execute(
      "INSERT INTO dnd5e.pc_catalog_relations (option_id, position, relation, target_kind, target_key, target_id) VALUES (?, 0, 'grant', 'feat', 'feat|tough', ?)",
      [background, tough],
    );
    const base = (await read()).build;
    const parent = feature('superiority', superiority, [
      { key: 'maneuvers', selections: [{ key: 'new', label: 'Trip Attack', catalogId: trip }] },
    ], 'subclass');
    const custom = { ...feature('homebrew-omen', omen, [], 'other'), acquiredAtLevel: 5, combatManeuver: false };
    const payload = (level: number) => ({
      expectedRevision: 0,
      build: {
        ...base, background: { name: 'Farmer', catalogId: background, choices: [] },
        featurePlacements: [{ key: custom.id, hidden: true }, { key: "picked-option", level: 2 }],
        features: [
          parent, { ...custom, acquiredAtLevel: level }, feature('dueling', style, [], 'class'),
          feature('invocation', invocation, [], 'class'), feature('metamagic', metamagic, [], 'class'), feature('tough', tough, [], 'feat'),
        ],
      },
    });

    await saveBuild(owner.token, payload(21)).expect(400);
    const saved = (await saveBuild(owner.token, payload(5)).expect(200)).body as PcSheet;
    expect(saved.featureCatalog).toMatchObject({
      [trip]: { kind: 'optionalFeature', origin: 'homebrew', family: 'maneuver' },
      [omen]: { family: 'maneuver' },
      [invocation]: { kind: 'optionalFeature', origin: 'imported', family: 'invocation' },
      [metamagic]: { family: 'metamagic' },
      [tough]: { kind: 'feat', originFeat: true },
      [background]: { grantedFeatIds: [tough] },
      [superiority]: { progression: [{ key: 'maneuvers', level: 3 }] },
    });
    expect(saved.featureCatalog?.[style]?.family).toBeUndefined();
    const stored = (await read()).build;
    expect(stored.features[1]).toMatchObject({ acquiredAtLevel: 5, combatManeuver: false });
    expect(stored.featurePlacements).toEqual(payload(5).build.featurePlacements);

    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET is_hidden = 1 WHERE id IN (?, ?)', [trip, tough]);
    const player = await read();
    expect(player.featureCatalog?.[trip]).toBeUndefined();
    expect(player.featureCatalog?.[tough]).toBeUndefined();
    expect(player.featureCatalog?.[background]?.grantedFeatIds).toBeUndefined();
    expect(player.featureCatalog?.[omen]?.family).toBe('maneuver');
    expect(player.build.features[0].choices[0].selections[0]).toMatchObject({ label: 'Trip Attack', paragraphs: ['Trip Attack rules.'] });
    expect(player.build.features[0].choices[0].selections[0].catalogId).toBeUndefined();
    const gmCatalog = (await read(gm.token)).featureCatalog;
    expect(gmCatalog?.[trip]?.family).toBe('maneuver');
    expect(gmCatalog?.[background]?.grantedFeatIds).toEqual([tough]);
  });

  test('spell picks resolve against the campaign-visible spells and the choice filter; manual answers stay free text', async () => {
    const { http, gm, owner, campaign, id, read, saveBuild } = await setup();
    const learned = await catalogOption('feat', 'Acolyte Rite', {
      choices: [
        { key: 'cantrip', label: 'Cleric cantrip', kind: 'spell', count: 1, filter: { levels: [0], classes: ['Cleric'] } },
        { key: 'note', label: 'Patron', kind: 'manual', text: 'Name your patron.' },
      ],
    });
    const create = async (name: string, level: number, classes: string[], hidden = false) =>
      ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
        ...spellInput(name, level, classes), placement: { campaignIds: null, hidden },
      } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;
    const flame = await create('Holy Spark', 0, ['Cleric']);
    const bolt = await create('Arc Spark', 0, ['Wizard']);
    const bless = await create('Small Blessing', 1, ['Cleric']);
    const secret = await create('Secret Prayer', 0, ['Cleric'], true);
    const base = (await read()).build;
    const save = (selection: Record<string, unknown>) => saveBuild(owner.token, {
      expectedRevision: 0,
      build: { ...base, features: [feature('rite-1', learned, [
        { key: 'cantrip', selections: [{ key: 'pick', label: 'Invented', ...selection }] },
        { key: 'note', selections: [{ key: 'patron', label: 'The Lantern Saint' }] },
      ])] },
    });

    for (const selection of [{ spellId: 999_999_999 }, { spellId: bolt }, { spellId: bless }, { spellId: secret }, {}, { catalogId: learned }]) {
      const refused = await save(selection).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path: expect.stringMatching(/^build\.features\.0\.choices\.0\.selections\.0/) })]);
    }
    expect(await sheetRow(id)).toBeNull();

    const saved = (await save({ spellId: flame }).expect(200)).body as PcSheet;
    expect(saved.build.features[0].choices).toEqual([
      { key: 'cantrip', selections: [{ key: 'pick-1', label: 'Holy Spark', paragraphs: ['Holy Spark rules.'], spellId: flame }] },
      { key: 'note', selections: [{ key: 'patron', label: 'The Lantern Saint' }] },
    ]);
    expect(campaign.id).toBeGreaterThan(0);

    // A changed pick under the held key, without a spell, is not the stored Holy Spark.
    const held = await storedBuild(id);
    const replaced = await saveBuild(owner.token, {
      expectedRevision: 1,
      build: { ...saved.build, features: [{ ...saved.build.features[0], choices: [
        { key: 'cantrip', selections: [{ key: 'pick-1', label: 'Invented replacement' }] },
        saved.build.features[0].choices[1],
      ] }] },
    }).expect(400);
    expect(replaced.body.details).toEqual([expect.objectContaining({ path: 'build.features.0.choices.0.selections.0.spellId' })]);
    expect(await storedBuild(id)).toEqual(held);
    expect((await read()).revisions.build).toBe(1);
  });

  test('a weighted ability choice stores its distribution and weights, refuses illegal allocations and keeps answers through a reimport', async () => {
    const { owner, id, read, saveBuild } = await setup();
    const values = [{ value: 'int', label: 'Intelligence' }, { value: 'wis', label: 'Wisdom' }, { value: 'cha', label: 'Charisma' }];
    const acolyte = await catalogOption('background', 'Acolyte', {
      choices: [{ key: 'scores', label: 'Ability scores', kind: 'weightedAbility', values, distributions: [[2, 1], [1, 1, 1]] }],
    });
    const base = (await read()).build;
    const pick = (key: string, weight?: number) => ({ key, label: key, ...(weight !== undefined ? { weight } : {}) });
    const save = (choice: Record<string, unknown>, expectedRevision = 0) => saveBuild(owner.token, {
      expectedRevision, build: { ...base, features: [feature('acolyte-1', acolyte, [{ key: 'scores', ...choice } as PcFeature['choices'][number]], 'background')] },
    });

    for (const illegal of [
      { distribution: [2, 2], selections: [pick('int', 2), pick('wis', 2)] },
      { distribution: [2, 1], selections: [pick('int', 2)] },
      { distribution: [2, 1], selections: [pick('int', 1), pick('wis', 2)] },
      { distribution: [2, 1], selections: [pick('int', 2), pick('int', 1)] },
      { distribution: [2, 1], selections: [pick('str', 2), pick('wis', 1)] },
      { selections: [pick('int', 2), pick('wis', 1)] },
      { selections: [pick('int'), pick('wis')] },
    ]) {
      await save(illegal).expect(400);
    }
    expect(await sheetRow(id)).toBeNull();

    const saved = (await save({ distribution: [2, 1], selections: [pick('wis', 2), pick('int', 1)] }).expect(200)).body as PcSheet;
    const answer = {
      key: 'scores', distribution: [2, 1],
      selections: [{ key: 'wis', label: 'Wisdom', weight: 2 }, { key: 'int', label: 'Intelligence', weight: 1 }],
    };
    expect(saved.build.features[0].choices).toEqual([answer]);

    // A reimport drops the +2/+1 distribution: the acquired answer stays, and a new answer must fit the new rules.
    await dnd5ePool.execute(
      "UPDATE dnd5e.pc_catalog_options SET content = JSON_SET(content, '$.choices[0].distributions', JSON_ARRAY(JSON_ARRAY(1, 1, 1))) WHERE id = ?",
      [acolyte]);
    const kept = (await saveBuild(owner.token, { expectedRevision: 1, build: saved.build }).expect(200)).body as PcSheet;
    expect(kept.build.features[0].choices).toEqual([answer]);
    // The unchanged save writes nothing (catalog-vitals 04-F1).
    expect(kept.revisions.build).toBe(1);
    await save({ distribution: [2, 1], selections: [pick('cha', 2), pick('int', 1)] }, kept.revisions.build).expect(400);
    const rechosen = (await save({ distribution: [1, 1, 1], selections: [pick('int', 1), pick('wis', 1), pick('cha', 1)] }, kept.revisions.build).expect(200)).body as PcSheet;
    expect(rechosen.build.features[0].choices[0].selections.map(selection => selection.weight)).toEqual([1, 1, 1]);
  });
});

describe("a background's custom parts (O5, O6, O7)", () => {
  const BASE = pcInput('x').abilityScores;
  const values = [{ value: 'int', label: 'Intelligence' }, { value: 'wis', label: 'Wisdom' }, { value: 'cha', label: 'Charisma' }];
  const acolyteOption = () => catalogOption('background', 'Acolyte', {
    metadata: { proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight' }, { kind: 'skill', value: 'religion', label: 'Religion' }] },
    choices: [{ key: 'abilities', label: 'Ability Scores', kind: 'weightedAbility', values, distributions: [[2, 1], [1, 1, 1]] }],
  });
  const standard = (acolyte: number, first: string, second: string) => ({
    optionId: acolyte,
    selections: [{ key: 'abilities', distribution: [2, 1], selections: [{ key: first, label: first, weight: 2 }, { key: second, label: second, weight: 1 }] }],
    keys: [`${acolyte}:abilityIncrease:choice.abilities.${first}`, `${acolyte}:abilityIncrease:choice.abilities.${second}`],
  });

  test('O5: the standard increases refuse an ability the background does not list; custom increases refuse a bad rule, a repeat or an unknown ability or skill', async () => {
    const { owner, id, read, saveBuild } = await setup();
    const acolyte = await acolyteOption();
    const base = (await read()).build;
    const build = { ...base, background: { name: 'Acolyte', catalogId: acolyte, choices: [] }, originScores: { method: 'manual', base: BASE } };
    await saveBuild(owner.token, { expectedRevision: 0, build, acquire: [standard(acolyte, 'str', 'wis')] }).expect(400);
    const custom = (value: unknown) => saveBuild(owner.token, { expectedRevision: 0, build: { ...build, background: { ...build.background, custom: value } } });
    const refused = async (value: unknown, path: string) => {
      const response = await custom(value).expect(400);
      expect(response.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ path })]));
    };
    await refused({ abilities: [{ ability: 'str', amount: 2 }, { ability: 'dex', amount: 2 }] }, 'build.background.custom.abilities');
    await refused({ abilities: [{ ability: 'str', amount: 2 }, { ability: 'str', amount: 1 }] }, 'build.background.custom.abilities');
    await refused({ abilities: [{ ability: 'luck', amount: 2 }, { ability: 'str', amount: 1 }] }, 'build.background.custom.abilities.0.ability');
    await refused({ skills: ['juggling', 'history'] }, 'build.background.custom.skills.0');
    expect(await sheetRow(id)).toBeNull();
  });

  test('O6: standard, then Any ability, then an unrelated save, then Reset to standard: each set of increases is counted once', async () => {
    const { owner, read, saveBuild } = await setup();
    const acolyte = await acolyteOption();
    const base = (await read()).build;
    const build = { ...base, background: { name: 'Acolyte', catalogId: acolyte, choices: [] }, originScores: { method: 'manual', base: BASE } };
    const taken = (await saveBuild(owner.token, { expectedRevision: 0, build, entity: { abilityScores: BASE }, acquire: [standard(acolyte, 'int', 'wis')] }).expect(200)).body as PcSheet;
    expect(taken.entity.abilityScores).toEqual({ ...BASE, int: BASE.int + 2, wis: BASE.wis + 1 });

    // Any ability on: the server takes the standard increases off and adds the custom ones.
    const anyAbility = { abilities: [{ ability: 'str' as const, amount: 2 as const }, { ability: 'dex' as const, amount: 1 as const }] };
    const custom = (await saveBuild(owner.token, {
      expectedRevision: 1, build: { ...taken.build, background: { ...taken.build.background!, custom: anyAbility } },
    }).expect(200)).body as PcSheet;
    expect(custom.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 2, dex: BASE.dex + 1 });
    expect(custom.build.background?.custom).toEqual(anyAbility);
    // The increase marks go; the skills the first save declined stay marked as the character's own (02-R1).
    expect(custom.build.background?.applied).toEqual(['prior.skill:insight', 'prior.skill:religion']);

    // A save that does not touch the background keeps the custom increases, counted once.
    const unrelated = (await saveBuild(owner.token, { expectedRevision: 2, build: { ...custom.build, story: { notes: 'Lamps.' } } }).expect(200)).body as PcSheet;
    expect(unrelated.entity.abilityScores).toEqual(custom.entity.abilityScores);
    expect(unrelated.build.background?.custom).toEqual(anyAbility);

    // Reset to standard and the standard answer in one save: the base plus exactly one set.
    const plain = { ...unrelated.build.background! };
    delete plain.custom;
    const reset = (await saveBuild(owner.token, {
      expectedRevision: 3, build: { ...unrelated.build, background: plain }, acquire: [standard(acolyte, 'cha', 'int')],
    }).expect(200)).body as PcSheet;
    expect(reset.entity.abilityScores).toEqual({ ...BASE, cha: BASE.cha + 2, int: BASE.int + 1 });
    expect(reset.build.background?.custom).toBeUndefined();
  });

  test.each(["same", "different"])("replacing a customized background with the %s entry takes its increases off just once", async which => {
    const { owner, read, saveBuild } = await setup();
    const acolyte = await acolyteOption();
    const name = which === "same" ? "Acolyte" : "Sage";
    const catalogId = which === "same" ? acolyte : await catalogOption("background", name);
    const base = (await read()).build;
    const custom = { abilities: [{ ability: "str", amount: 2 }, { ability: "dex", amount: 1 }] };
    await saveBuild(owner.token, {
      expectedRevision: 0, build: { ...base, background: { name: "Acolyte", catalogId: acolyte, choices: [], custom } },
    }).expect(200);
    const before = await read();
    expect(before.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 2, dex: BASE.dex + 1 });
    const { build, entity } = resolveChangePlan(before, { kind: "background", to: { name, catalogId } }, new Map());
    expect(entity.abilityScores).toEqual(BASE);
    await saveBuild(owner.token, {
      expectedRevision: before.revisions.build, build, entity, acquire: which === "same" ? [standard(acolyte, "int", "wis")] : [],
    }).expect(200);
    const after = await read();
    expect(after.entity.abilityScores).toEqual(which === "same" ? { ...BASE, int: BASE.int + 2, wis: BASE.wis + 1 } : BASE);
    expect(after.build.background?.catalogId).toBe(catalogId);
    expect(after.build.background?.custom).toBeUndefined();
  });

  test('p4e-R2: a Compendium background refuses a custom part that would replace its standard part with less', async () => {
    const { owner, id, read, saveBuild } = await setup();
    const acolyte = await acolyteOption();
    const base = (await read()).build;
    const build = { ...base, background: { name: 'Acolyte', catalogId: acolyte, choices: [] }, originScores: { method: 'manual', base: BASE } };
    const refused = async (custom: unknown, path: string) => {
      const response = await saveBuild(owner.token, { expectedRevision: 0, build: { ...build, background: { ...build.background, custom } } }).expect(400);
      expect(response.body.details).toEqual(expect.arrayContaining([expect.objectContaining({ path })]));
    };
    await refused({ abilities: [] }, 'build.background.custom.abilities');
    await refused({ skills: ['stealth'] }, 'build.background.custom.skills');
    await refused({ skills: [] }, 'build.background.custom.skills');
    expect(await sheetRow(id)).toBeNull();
    // A whole part saves.
    await saveBuild(owner.token, { expectedRevision: 0, build: { ...build, background: { ...build.background, custom: { skills: ['stealth', 'athletics'] } } } }).expect(200);
  });

  describe("p4e-R3: Other proficiencies on a Criminal Rogue", () => {
    // The value as the importer writes it, so the Rogue's held Thieves' Tools are the same training as Criminal's.
    const thieves = { kind: 'tool', value: "thieves' tools", label: "Thieves' Tools" };
    const custom = { skills: ['athletics' as const], tools: ["Navigator's Tools"] };
    /** A Rogue 1 with Criminal, both from the Compendium; `training` is what the first build sends besides. */
    const criminalRogue = async () => {
      const world = await setup();
      await world.allowLevels();
      const rogue = await catalogOption('class', 'Rogue', { metadata: { startingProficiencies: [thieves] } });
      const criminal = await catalogOption('background', 'Criminal', { metadata: { proficiencies: [{ kind: 'skill', value: 'stealth', label: 'Stealth' }, thieves] } });
      const base = (await world.read()).build;
      const build: PcBuild = {
        ...wizard(base, 1), classes: [{ id: WIZARD, origin: { name: 'Rogue', catalogId: rogue, choices: [] }, level: 1, hitDie: 8 }],
        background: { name: 'Criminal', catalogId: criminal, choices: [] },
      };
      const detail = async (optionId: number) =>
        (await asToken(world.http.get(`/api/dnd5e/pc-options/${optionId}?campaignId=${world.campaign.id}`), world.gm.token).expect(200)).body as PcCatalogOptionDetail;
      /** The client's request: every line its plan ticks on the sheet as read. */
      const acquire = async (optionId: number, sheet: PcSheet, at: PcBuild, classId?: PcClassId): Promise<PcAcquireRequest> => ({
        optionId, ...(classId ? { classId, classLevel: 1 } : {}),
        keys: resolveAcquirePlan(await detail(optionId), { build: at, entity: sheet.entity, characterLevel: 1, ...(classId ? { classId } : {}) })
          .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
      });
      const switchSkills = async (sheet: PcSheet) => (await world.saveBuild(world.owner.token, {
        expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: { ...sheet.build.background!, custom } },
      }).expect(200)).body as PcSheet;
      return { ...world, rogue, criminal, build, acquire, switchSkills };
    };
    const training = (sheet: PcSheet) => ({
      stealth: sheet.calculated.skills.stealth.rank, athletics: sheet.calculated.skills.athletics.rank,
      thieves: sheet.build.training.tools.includes("Thieves' Tools"), navigator: sheet.build.training.tools.includes("Navigator's Tools"),
    });

    test("acquired from Criminal, Stealth goes with the standard skills; the Rogue's Thieves' Tools, which Criminal also gives, stay", async () => {
      const { owner, read, saveBuild, rogue, criminal, build, acquire, switchSkills } = await criminalRogue();
      const start = await read();
      const withClass = (await saveBuild(owner.token, {
        expectedRevision: start.revisions.build, build: { ...build, background: undefined }, acquire: [await acquire(rogue, start, build, WIZARD)],
      }).expect(200)).body as PcSheet;
      // Criminal's Thieves' Tools line is already held from the Rogue, so the plan ticks only Stealth.
      const withBackground: PcBuild = { ...withClass.build, background: build.background };
      const fromCriminal = await acquire(criminal, withClass, withBackground);
      expect(fromCriminal.keys).toEqual([`${criminal}:skill:stealth`]);
      await saveBuild(owner.token, { expectedRevision: withClass.revisions.build, build: withBackground, acquire: [fromCriminal] }).expect(200);
      const acquired = await read();
      expect(training(acquired)).toEqual({ stealth: 'proficient', athletics: 'none', thieves: true, navigator: false });

      const swapped = await switchSkills(acquired);
      const expected = { stealth: 'none', athletics: 'proficient', thieves: true, navigator: true };
      expect(training(swapped)).toEqual(expected);
      expect(training(await read())).toEqual(expected);
    });

    test('held by hand before Criminal was linked with no acquisition, Stealth stays when the background takes other skills', async () => {
      const { owner, read, saveBuild, build, switchSkills } = await criminalRogue();
      const start = await read();
      await saveBuild(owner.token, {
        expectedRevision: start.revisions.build,
        build: { ...build, skills: { stealth: { rank: 'proficient' } }, training: { ...build.training, tools: ["Thieves' Tools"] } },
      }).expect(200);
      const held = await read();
      expect(training(held)).toEqual({ stealth: 'proficient', athletics: 'none', thieves: true, navigator: false });

      const swapped = await switchSkills(held);
      const expected = { stealth: 'proficient', athletics: 'proficient', thieves: true, navigator: true };
      expect(training(swapped)).toEqual(expected);
      expect(training(await read())).toEqual(expected);
    });
  });

  test('p4e-R1: updating a customized background from the Compendium keeps its custom parts, and the scores count them once', async () => {
    const { owner, read, saveBuild, command } = await setup();
    const acolyte = await acolyteOption();
    const base = (await read()).build;
    const anyAbility = { abilities: [{ ability: 'str' as const, amount: 2 as const }, { ability: 'dex' as const, amount: 1 as const }], skills: ['stealth' as const, 'athletics' as const] };
    const saved = (await saveBuild(owner.token, {
      expectedRevision: 0, entity: { abilityScores: BASE },
      build: { ...base, background: { name: 'Acolyte', catalogId: acolyte, choices: [], custom: anyAbility }, originScores: { method: 'manual', base: BASE } },
    }).expect(200)).body as PcSheet;
    expect(saved.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 2, dex: BASE.dex + 1 });

    const refreshed = (await command(owner.token, { kind: 'refreshOrigin', originRef: 'background', expected: { build: 1 } }).expect(200)).body as PcSheet;
    expect(refreshed.build.background?.custom).toEqual(anyAbility);
    expect(refreshed.entity.abilityScores).toEqual(saved.entity.abilityScores);
    expect(refreshed.calculated.skills.stealth.rank).toBe('proficient');
    // An unrelated save after the update counts nothing again.
    // The refresh changed nothing stored, so it wrote nothing (catalog-vitals 04-F1).
    expect(refreshed.revisions.build).toBe(1);
    const after = (await saveBuild(owner.token, { expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, story: { notes: 'Bells.' } } }).expect(200)).body as PcSheet;
    expect(after.revisions.build).toBe(2);
    expect(after.entity.abilityScores).toEqual(saved.entity.abilityScores);
    expect(after.build.background?.custom).toEqual(anyAbility);
  });

  test('O7: a typed background with increases, a feat, two skills and a tool saves and reads back; linking it to the Compendium takes all four away', async () => {
    const { owner, read, saveBuild } = await setup();
    const alert = await catalogOption('feat', 'Alert', { families: ['O'] });
    const acolyte = await acolyteOption();
    const base = (await read()).build;
    const feat = feature('feat-alert', alert);
    const custom = {
      abilities: [{ ability: 'str' as const, amount: 1 as const }, { ability: 'con' as const, amount: 1 as const }, { ability: 'cha' as const, amount: 1 as const }],
      feat: feat.id, skills: ['history' as const, 'insight' as const], tools: ['Lamp oil kit'],
    };
    const saved = (await saveBuild(owner.token, {
      expectedRevision: 0, entity: { abilityScores: BASE },
      build: { ...base, background: { name: 'Lamplighter', custom }, originScores: { method: 'manual', base: BASE }, features: [feat] },
    }).expect(200)).body as PcSheet;
    expect(saved.build.background).toEqual({ name: 'Lamplighter', custom });
    expect(saved.entity.abilityScores).toEqual({ ...BASE, str: BASE.str + 1, con: BASE.con + 1, cha: BASE.cha + 1 });
    expect(saved.calculated.skills.history.rank).toBe('proficient');
    expect(saved.calculated.skills.insight.rank).toBe('proficient');
    expect(saved.build.training.tools).toContain('Lamp oil kit');
    expect(saved.build.features.map(entry => entry.source.catalogId)).toContain(alert);

    // Linking, as Custom choices does it: the parts come off the build and the scores, and the link is one save.
    const cleared = withoutPcBackgroundCustom(saved.build, saved.entity);
    const linked = (await saveBuild(owner.token, {
      expectedRevision: 1, entity: { abilityScores: cleared.entity.abilityScores },
      build: { ...cleared.build, background: { name: 'Acolyte', book: 'HB', catalogId: acolyte, choices: [] } },
    }).expect(200)).body as PcSheet;
    expect(linked.build.background?.custom).toBeUndefined();
    expect(linked.entity.abilityScores).toEqual(BASE);
    expect(linked.calculated.skills.history.rank).not.toBe('proficient');
    expect(linked.build.training.tools).not.toContain('Lamp oil kit');
    expect(linked.build.features.map(entry => entry.source.catalogId)).not.toContain(alert);
  });
});

function spellInput(name: string, level: number, classes: string[]) {
  return {
    name, source: 'homebrew', level, school: 'evocation' as const, ritual: false, concentration: false,
    castingTime: '1 action', castingUnit: 'action' as const, range: '60 feet', rangeFeet: 60,
    components: { v: true, s: true, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous',
    description: `${name} rules.`, classes, damageTypes: [], saves: [], conditions: [], aliases: [],
  };
}

// catalog-resource-costs 04 (design §§3–4): a confirmed maneuver spends one die from its class's pool by the pool's ID. The
// GM's Runeguard (two Tactic Dice keyed `superiority-dice`) owns the pool; Shifting Step and Rally Step borrow it.
describe('spending a feature cost from its class pool (catalog-resource-costs 04)', () => {
  const COST = { consumes: [{ resourceKey: 'superiority-dice', amount: 1 }] };
  const TACTIC = { key: 'superiority-dice', label: 'Tactic Dice', capacity: { kind: 'fixed', amount: 2 }, recovery: [{ on: 'long', kind: 'all' }] };
  const OWN = 'pool-own' as PcPoolDefinition['id'];

  /** A Runeguard 1 holding two maneuvers, a feat that keeps a one-die cost without a class, and a counter of the player's own. */
  async function runeguard(provider: 'class' | 'feature' = 'class') {
    const world = await setup();
    const { owner, gm, read, saveBuild } = world;
    const classId = await catalogOption('class', 'Runeguard', { metadata: provider === 'class' ? { resources: [TACTIC] } : {} });
    const drills = provider === 'feature' ? await catalogOption('classFeature', 'Combat Drills', { metadata: { resources: [TACTIC] } }) : undefined;
    const [step, rally] = await Promise.all(['Shifting Step', 'Rally Step'].map(name => catalogOption('optionalFeature', name, { metadata: COST })));
    const feat = await catalogOption('feat', 'Lucky Step', { metadata: COST });
    const detail = async (optionId: number) =>
      (await asToken(world.http.get(`/api/dnd5e/pc-options/${optionId}?campaignId=${world.campaign.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    const request = async (optionId: number, sheet: PcSheet, at: PcBuild): Promise<PcAcquireRequest> => ({
      optionId, classId: WIZARD, classLevel: 1,
      keys: resolveAcquirePlan(await detail(optionId), { build: at, entity: sheet.entity, classId: WIZARD, characterLevel: 1 })
        .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
    });
    const start = await read();
    const build: PcBuild = { ...wizard(start.build, 1), classes: [{ id: WIZARD, origin: { name: 'Runeguard', catalogId: classId, choices: [] }, level: 1, hitDie: 10 }] };
    const acquire = [await request(classId, start, build), ...drills ? [await request(drills, start, build)] : []];
    const withClass = (await saveBuild(gm.token, { expectedRevision: start.revisions.build, build, acquire }).expect(200)).body as PcSheet;
    const maneuver = (id: string, name: string, catalogId: number, patch: Partial<PcFeature> = {}): PcFeature => ({
      id: id as PcFeatureId, name, category: 'class', classId: WIZARD, choices: [], paragraphs: [`${name} rules.`], source: { name, catalogId }, ...patch,
    });
    const features = [
      ...withClass.build.features,
      maneuver('feature-step', 'Shifting Step', step), maneuver('feature-rally', 'Rally Step', rally),
      { ...maneuver('feature-lucky', 'Lucky Step', feat), category: 'feat' as const, classId: undefined },
      { ...maneuver('feature-own', 'Second Breath', 0), source: { name: 'Custom' }, poolIds: [OWN] },
    ];
    const pools: PcPoolDefinition[] = [...withClass.build.pools, { id: OWN, label: 'Second Breath', capacity: 1, source: { name: 'Custom' }, recovery: [{ on: 'short', kind: 'all' }] }];
    await saveBuild(owner.token, { expectedRevision: withClass.revisions.build, build: { ...withClass.build, features, pools } }).expect(200);
    const sheet = await read();
    const dice = sheet.build.pools.find(pool => pool.resourceKey === 'superiority-dice')!;
    const byId = (read: PcSheet, id: string) => read.build.features.find(entry => entry.id === id);
    const left = (read: PcSheet, id: string = dice.id) => read.calculated.pools.find(pool => pool.id === id)?.current;
    const spend = (read: PcSheet, poolId: string = dice.id, token = owner.token) =>
      world.command(token, { kind: 'spendPool', poolId, amount: 1, expected: { build: read.revisions.build, play: read.revisions.play } });
    return { ...world, sheet, dice, byId, left, spend, ids: { classId, drills, step, rally, feat } };
  }

  test('both maneuvers show the one class pool; the feat without a class owner links nothing, even when the player sends the pool', async () => {
    const { owner, read, saveBuild, sheet, dice, byId, left, spend } = await runeguard();
    expect(sheet.build.pools.filter(pool => pool.resourceKey === 'superiority-dice')).toEqual([expect.objectContaining({ label: 'Tactic Dice', scaling: expect.objectContaining({ classId: WIZARD }) })]);
    expect(left(sheet)).toBe(2);
    for (const id of ['feature-step', 'feature-rally']) {
      expect(byId(sheet, id)).toMatchObject({ poolIds: [dice.id], source: { applied: ['consumes.superiority-dice'] } });
    }
    // 03-R1: a feat keeping a one-die cost has no class instance, so it gains no link and no spend control.
    expect(byId(sheet, 'feature-lucky')?.poolIds ?? []).toEqual([]);
    const claimed = sheet.build.features.map(feature => feature.id === 'feature-lucky' ? { ...feature, poolIds: [dice.id] } : feature);
    await saveBuild(owner.token, { expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: claimed } }).expect(200);
    const after = await read();
    expect(byId(after, 'feature-lucky')?.poolIds ?? []).toEqual([]);
    expect(byId(after, 'feature-step')?.poolIds).toEqual([dice.id]);

    // One press through either maneuver is one die from the shared pool, read back by every holder.
    await spend(after).expect(200);
    const spent = await read();
    expect(left(spent)).toBe(1);
    expect(spent.play.spent).toEqual({ [dice.id]: 1 });
  });

  test('two identical spends of the last die: one wins, the other conflicts, and an extra press is refused; a long rest restores both', async () => {
    const { read, sheet, dice, left, spend, command, owner } = await runeguard();
    await spend(sheet).expect(200);
    const last = await read();
    const race = await Promise.all([spend(last), spend(last)]);
    expect(race.map(response => response.status).sort()).toEqual([200, 409]);
    const empty = await read();
    expect(left(empty)).toBe(0);
    expect(empty.play.spent).toEqual({ [dice.id]: 2 });
    expect(empty.revisions.play).toBe(last.revisions.play + 1);
    // A fresh request at zero is refused for the resource, not the revision, and writes nothing.
    const refused = (await spend(empty).expect(409)).body as PcSheetConflict;
    expect(refused.reason).toBe('resource');
    expect(await read()).toEqual(empty);
    await command(owner.token, { kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: empty.revisions.build, play: empty.revisions.play } }).expect(200);
    expect(left(await read())).toBe(2);
  });

  test('a spend replayed after Stop tracking or a play change is stale and changes nothing; a fresh press spends one', async () => {
    const { owner, read, saveBuild, command, sheet, dice, byId, left, spend } = await runeguard();
    await command(owner.token, { kind: 'spendPool', poolId: 'pool-own', amount: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
    const opened = await read();
    // Stop tracking on the borrower Shifting Step: the class keeps its pool, Rally Step keeps the link, the own counter its spend.
    const untrack = opened.build.features.map(feature => feature.id === 'feature-step' ? { ...feature, poolIds: [] } : feature);
    await saveBuild(owner.token, { expectedRevision: opened.revisions.build, build: { ...opened.build, features: untrack } }).expect(200);
    const unlinked = await read();
    expect(byId(unlinked, 'feature-step')).toMatchObject({ poolIds: [], source: { applied: ['consumes.superiority-dice', 'unlinked.superiority-dice'] } });
    expect(byId(unlinked, 'feature-rally')?.poolIds).toEqual([dice.id]);
    expect(unlinked.build.pools.map(pool => pool.id)).toEqual(opened.build.pools.map(pool => pool.id));
    expect(unlinked.play.spent).toEqual({ [OWN]: 1 });

    // The press made before the unlink carries the old build revision: refused, every revision and count unchanged.
    expect(((await spend(opened).expect(409)).body as PcSheetConflict).reason).not.toBe('resource');
    expect(await read()).toEqual(unlinked);
    // A play change in between makes the same request stale again.
    await command(owner.token, { kind: 'setInspiration', inspired: true, expected: { play: unlinked.revisions.play } }).expect(200);
    const inspired = await read();
    await spend(unlinked).expect(409);
    expect(await read()).toEqual(inspired);
    // A new press with fresh revisions is a new spend.
    await spend(inspired).expect(200);
    expect(left(await read())).toBe(1);
    // Reload and an unchanged save keep the unlink, the spend and the player's own counter.
    const again = await read();
    await saveBuild(owner.token, { expectedRevision: again.revisions.build, build: again.build }).expect(200);
    const saved = await read();
    expect(saved.build.features).toEqual(again.build.features);
    expect(saved.play.spent).toEqual({ [OWN]: 1, [dice.id]: 1 });
  });

  test('another player, another campaign, an unknown pool and a hidden pick change nothing and disclose nothing', async () => {
    const { other, owner, gm, elsewhere, campaign, read, sheet, dice, left, spend, command, ids } = await runeguard();
    const body = { kind: 'spendPool', poolId: dice.id, amount: 1, expected: { build: sheet.revisions.build, play: sheet.revisions.play } };
    await command(other.token, body).expect(404);
    await command(owner.token, body, elsewhere.id).expect(404);
    expect(((await spend(sheet, 'pool-missing').expect(409)).body as PcSheetConflict).reason).toBe('resource');
    await command(owner.token, { ...body, amount: 0 }).expect(400);
    expect(await read()).toEqual(sheet);
    // Hiding Shifting Step from the campaign: the player's read keeps the link without the hidden catalog ID; a spend still pays one die.
    await listOption(ids.step, campaign.id, true);
    const hidden = await read();
    const hiddenStep = hidden.build.features.find(feature => feature.id === 'feature-step')!;
    expect(JSON.stringify(hiddenStep)).not.toContain(`"catalogId":${ids.step}`);
    expect(hiddenStep.poolIds).toEqual([dice.id]);
    await spend(hidden, hiddenStep.poolIds![0]).expect(200);
    expect(left(await read(gm.token))).toBe(1);
  });

  test('Stop tracking on the providing feature gives up its grant: borrowers lose the automatic link and the own counter stays', async () => {
    const { owner, read, saveBuild, sheet, dice, byId, left, spend, ids } = await runeguard('feature');
    const provider = sheet.build.features.find(feature => feature.source.catalogId === ids.drills)!;
    expect(provider.poolIds).toEqual([dice.id]);
    expect(dice.source.catalogId).toBe(ids.drills);
    expect(byId(sheet, 'feature-step')?.poolIds).toEqual([dice.id]);
    await spend(sheet).expect(200);
    const spent = await read();

    // A borrower first: Shifting Step unlinks, the provider and Rally Step keep the pool and its spend.
    const borrower = spent.build.features.map(feature => feature.id === 'feature-step' ? { ...feature, poolIds: [] } : feature);
    await saveBuild(owner.token, { expectedRevision: spent.revisions.build, build: { ...spent.build, features: borrower } }).expect(200);
    const afterBorrower = await read();
    expect(byId(afterBorrower, provider.id)?.poolIds).toEqual([dice.id]);
    expect(byId(afterBorrower, 'feature-rally')?.poolIds).toEqual([dice.id]);
    expect(left(afterBorrower)).toBe(1);

    // Then the provider, as Configure uses sends it (the pool definition kept because others share it): the grant is retired.
    const owned = afterBorrower.build.features.map(feature => feature.id === provider.id ? { ...feature, poolIds: [] } : feature);
    await saveBuild(owner.token, { expectedRevision: afterBorrower.revisions.build, build: { ...afterBorrower.build, features: owned } }).expect(200);
    const afterOwner = await read();
    expect(afterOwner.build.pools.map(pool => pool.id)).toEqual([OWN]);
    expect(afterOwner.build.features.flatMap(feature => feature.poolIds ?? [])).toEqual([OWN]);
    expect(byId(afterOwner, 'feature-step')?.source.applied).toEqual(['consumes.superiority-dice', 'unlinked.superiority-dice']);
    expect(left(afterOwner, OWN)).toBe(1);
  });
});

describe('spell payments through the locked sheet', () => {
  const classId = 'hero' as PcClassId;
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const balance = (sheet: PcSheet, id: string) => sheet.calculated.pools.find(pool => pool.id === id)?.current;

  async function acquireSubclass(
    name: 'Monk' | 'Sorcerer' | 'Barbarian', metadata: PcCatalogMetadata, subclassName: string, level: number,
    spells: { name: string; rank: number; ritual?: boolean }[], terms: PcSpellTerms,
  ) {
    const world = await setup();
    const { http, gm, owner, read, saveBuild, command, campaign } = world;
    const options = '/api/dnd5e/pc-options';
    const detail = async (id: number) =>
      (await asToken(http.get(`${options}/${id}?campaignId=${campaign.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    const create = async (input: PcCatalogCreateInput) => {
      const result = await asToken(http.post(options), gm.token).send({ placement: 'global', ...input }).expect(201);
      return detail((result.body as PcCatalogOptionDetail).id);
    };
    for (const spell of spells) {
      await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
        ...spellInput(spell.name, spell.rank, [name]), ritual: spell.ritual ?? false, placement: { campaignIds: null, hidden: false },
      } satisfies SpellCreateRequest).expect(201);
    }
    const parent = await create({ kind: 'class', name, description: name, metadata });
    const subclass = await create({ kind: 'subclass', name: subclassName, parentId: parent.id, description: subclassName, metadata: {
      spellGroups: [{ id: 'magic', label: 'Magic', ability: metadata.spellcasting?.ability ?? 'wis' }],
      spellSuggestions: spells.map(spell => ({
        name: spell.name, source: 'homebrew', level, mode: 'innate',
        spellGrant: { groupId: 'magic', levelBasis: 'classLevel', withSlot: false, terms },
      })),
    } });
    const start = await read();
    const hitDie = { Monk: 8, Sorcerer: 6, Barbarian: 12 } as const;
    const build: PcBuild = {
      ...start.build, startingClassId: classId,
      classes: [{ id: classId, origin: pcBuildOrigin(parent), subclass: pcBuildOrigin(subclass), level, hitDie: hitDie[name] }],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId, spells: [] })),
    };
    const preview = previewClassRules(build, parent);
    const acquire = [parent, subclass].map(option => ({
      optionId: option.id, classId, classLevel: level,
      keys: resolveAcquirePlan(option, { build: option === parent ? build : preview, entity: start.entity, classId, characterLevel: level }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
    }));
    const granted = (await saveBuild(gm.token, { build, expectedRevision: start.revisions.build, acquire }).expect(200)).body as PcSheet;
    const sheet = await read();
    expect(sheet.revisions).toEqual(granted.revisions);
    expect(sheet.build).toEqual(granted.build);
    expect(sheet.play).toEqual(granted.play);
    expect(expected(sheet)).toEqual({ build: 1, play: 0 });
    expect(sheet.play.spent).toEqual({});
    expect(sheet.play.preparedSpellIds).toEqual([]);
    expect(sheet.calculated.spells.map(row => row.name).sort()).toEqual(spells.map(spell => spell.name).sort());
    expect(pcSpellMarks(sheet.build.classes[0].subclass).map(mark => mark.id).sort()).toEqual(sheet.calculated.spells.map(row => row.id).sort());

    const send = (body: object) => command(owner.token, body);
    const save = (before: PcSheet, build: PcBuild) => saveBuild(owner.token, { expectedRevision: before.revisions.build, build });
    async function persisted(response: { body: unknown }) {
      const fresh = await read();
      expect(response.body).toEqual(fresh);
      return fresh;
    }
    async function refused(body: object, unchanged: PcSheet, reason: PcSheetConflict['reason']) {
      const conflict = (await send(body).expect(409)).body as PcSheetConflict;
      expect(conflict.reason).toBe(reason);
      expect(conflict.sheet).toEqual(unchanged);
      expect(await read()).toEqual(unchanged);
    }
    async function race(last: PcSheet, a: object, b: object) {
      const replies = await Promise.all([send(a), send(b)]);
      expect(replies.map(reply => reply.status).sort()).toEqual([200, 409]);
      const empty = await persisted(replies.find(reply => reply.status === 200)!);
      const conflict = replies.find(reply => reply.status === 409)!.body as PcSheetConflict;
      expect(conflict).toMatchObject({ reason: 'stale', domain: 'play' });
      expect(conflict.sheet).toEqual(empty);
      expect(empty.revisions).toEqual({ ...last.revisions, play: last.revisions.play + 1 });
      expect(empty.build).toEqual(last.build);
      expect(empty.play.preparedSpellIds).toEqual(last.play.preparedSpellIds);
      return empty;
    }
    return { ...world, sheet, parent, subclass, create, detail, send, save, persisted, refused, race };
  }

  test('two identical Darkness casts or Flurry and Darkness can spend the last Focus Point only once, even across a rest', async () => {
    const { sheet, create, save, send, persisted, refused, race } = await acquireSubclass('Monk', {
      resources: [{ key: 'focus-points', label: 'Focus Points', capacity: { kind: 'formula', by: 'classLevel', factor: 1 },
        recovery: [{ on: 'short', kind: 'all' }, { on: 'long', kind: 'all' }] }],
    }, 'Shadow', 3, [{ name: 'Darkness', rank: 2 }], { kind: 'resource', resourceKey: 'focus-points', amount: 1 });
    const flurry = await create({ kind: 'classFeature', name: 'Flurry of Blows', description: 'Spend one Focus Point.', level: 2,
      metadata: { consumes: [{ resourceKey: 'focus-points', amount: 1 }] } });
    const linked = await persisted(await save(sheet, { ...sheet.build, features: [
      ...sheet.build.features, { ...feature('flurry', flurry.id, [], 'class'), classId },
    ] }).expect(200));
    const [darkness] = linked.calculated.spells;
    const [pool] = linked.build.pools;
    expect(darkness.rights?.poolId).toBe(pool.id);
    const [flurryPool] = linked.build.features.find(row => row.id === 'flurry')!.poolIds!;
    expect(flurryPool).toBe(pool.id);
    expect(balance(linked, pool.id)).toBe(3);
    const cast = { kind: 'cast', sourceId: darkness.sourceId, spellId: darkness.id, payment: { kind: 'resource', poolId: pool.id } };
    const spend = { kind: 'spendPool', poolId: flurryPool, amount: 1 };
    const leaveOne = async (before: PcSheet) => {
      const last = await persisted(await send({ ...spend, amount: 2, expected: expected(before) }).expect(200));
      expect(balance(last, pool.id)).toBe(1);
      expect(last.play.spent).toEqual({ [pool.id]: 2 });
      return last;
    };
    const last = await leaveOne(linked);
    const request = { ...cast, expected: expected(last) };
    const empty = await race(last, request, request);
    expect(empty.play.spent).toEqual({ [pool.id]: 3 });
    expect(balance(empty, pool.id)).toBe(0);
    const exhausted = { ...cast, expected: expected(empty) };
    await refused(exhausted, empty, 'resource');
    const rested = await persisted(await send({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: expected(empty) }).expect(200));
    expect(rested.revisions).toEqual({ ...empty.revisions, play: empty.revisions.play + 1 });
    expect(rested.build).toEqual(linked.build);
    expect(rested.play.spent).toEqual({});
    expect(balance(rested, pool.id)).toBe(3);
    await refused(exhausted, rested, 'stale');

    const again = await leaveOne(rested);
    const mixed = await race(again, { ...cast, expected: expected(again) }, { ...spend, expected: expected(again) });
    expect(expected(mixed)).toEqual({ build: 2, play: 5 });
    expect(mixed.play.spent).toEqual({ [pool.id]: 3 });
    expect(balance(mixed, pool.id)).toBe(0);
  });

  test('Summon Beast charges three Sorcery Points, while a prepared manual copy can upcast using only its chosen slot', async () => {
    const { sheet, other, owner, elsewhere, command, read, saveBuild, save, send, persisted, refused } = await acquireSubclass('Sorcerer', {
      spellcasting: { ability: 'cha', progression: 'full', preparation: 'known', countByLevel: [2] },
      resources: [{ key: 'sorcery-points', label: 'Sorcery Points', capacity: { kind: 'formula', by: 'classLevel', factor: 1 },
        recovery: [{ on: 'long', kind: 'all' }] }],
    }, 'Shadow', 6, [{ name: 'Summon Beast', rank: 2 }], { kind: 'resource', resourceKey: 'sorcery-points', amount: 3 });
    const [beast] = sheet.calculated.spells;
    const [points] = sheet.build.pools;
    expect(beast.rights?.poolId).toBe(points.id);
    const manual = { sourceId: 'manual', spellId: 'copy' };
    const both = await persisted(await saveBuild(owner.token, {
      expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources: [...sheet.build.spellSources, {
        id: manual.sourceId, origin: { name: 'Independent magic' },
        spells: [{ id: manual.spellId, name: 'Summon Beast', level: 2, availability: 'preparable', withSlot: true }],
      }] },
    }).expect(200));
    const prepared = await persisted(await send({ kind: 'setPrepared', ...manual, prepared: true, expected: expected(both) }).expect(200));
    expect(expected(prepared)).toEqual({ build: 2, play: 1 });
    expect(prepared.play.preparedSpellIds).toEqual(['copy']);
    expect(prepared.play.spent).toEqual({});
    expect(balance(prepared, points.id)).toBe(6);
    expect(balance(prepared, 'slot:3')).toBe(3);
    const payment = { kind: 'resource', poolId: points.id };
    const cast = { kind: 'cast', sourceId: beast.sourceId, spellId: beast.id, payment, expected: expected(prepared) };
    await command(other.token, cast).expect(404);
    await command(owner.token, cast, elsewhere.id).expect(404);
    await send({ ...cast, payment: { ...payment, amount: 1 } }).expect(400);
    expect(await read()).toEqual(prepared);
    await refused({ ...cast, sourceId: manual.sourceId }, prepared, 'eligibility');
    await refused({ ...cast, ...manual }, prepared, 'eligibility');
    const slot = { kind: 'slot', poolId: 'slot:3' };
    await refused({ ...cast, payment: slot }, prepared, 'eligibility');
    const paid = await persisted(await send(cast).expect(200));
    expect(paid.revisions).toEqual({ ...prepared.revisions, play: prepared.revisions.play + 1 });
    expect(paid.play.spent).toEqual({ [points.id]: 3 });
    expect(balance(paid, points.id)).toBe(3);
    expect(balance(paid, 'slot:3')).toBe(3);

    const upcast = await persisted(await send({ ...cast, ...manual, payment: slot, expected: expected(paid) }).expect(200));
    expect(upcast.revisions).toEqual({ ...paid.revisions, play: paid.revisions.play + 1 });
    expect(upcast.play.spent).toEqual({ [points.id]: 3, 'slot:3': 1 });
    expect(balance(upcast, 'slot:3')).toBe(2);
    expect(balance(upcast, 'slot:2')).toBe(3);
    expect(upcast.build).toEqual(prepared.build);
    expect(upcast.play.preparedSpellIds).toEqual(['copy']);

    const short = await persisted(await send({ kind: 'spendPool', poolId: points.id, amount: 1, expected: expected(upcast) }).expect(200));
    expect(expected(short)).toEqual({ build: 2, play: 4 });
    expect(balance(short, points.id)).toBe(2);
    await refused({ ...cast, expected: expected(short) }, short, 'resource');
    const build = structuredClone(short.build);
    delete build.classes[0].subclass;
    const removed = await persisted(await save(short, build).expect(200));
    expect(removed.revisions).toEqual({ ...short.revisions, build: short.revisions.build + 1 });
    expect(removed.calculated.spells).toMatchObject([{ id: 'copy', name: 'Summon Beast', prepared: true }]);
    expect(removed.build.classes[0].subclass).toBeUndefined();
    expect(removed.play.preparedSpellIds).toEqual(['copy']);
    expect(removed.play.spent).toEqual({ [points.id]: 4, 'slot:3': 1 });
    await refused({ ...cast, expected: expected(short) }, removed, 'stale');
    await refused({ ...cast, expected: expected(removed) }, removed, 'eligibility');
    const stale = (await save(short, short.build).expect(409)).body as PcSheetConflict;
    expect(stale).toMatchObject({ reason: 'stale', domain: 'build' });
    expect(stale.sheet).toEqual(removed);
    expect(await read()).toEqual(removed);
  });

  test('Darkness without an acquired class tracker cannot draw on a manual pool with the same label', async () => {
    const { sheet, save, persisted, refused } = await acquireSubclass('Monk', {}, 'Shadow', 3,
      [{ name: 'Darkness', rank: 2 }], { kind: 'resource', resourceKey: 'focus-points', amount: 1 });
    const poolId = 'manual-focus' as PcPoolDefinition['id'];
    const manual = await persisted(await save(sheet, { ...sheet.build, pools: [
      { id: poolId, source: { name: 'Monk' }, label: 'Focus Points', capacity: 3, recovery: [] },
    ] }).expect(200));
    const [darkness] = manual.calculated.spells;
    expect(darkness.binding).toMatchObject({ kind: 'resource', resourceKey: 'focus-points', classId });
    expect(darkness.rights?.poolId).toBeUndefined();
    expect(balance(manual, poolId)).toBe(3);
    await refused({ kind: 'cast', sourceId: darkness.sourceId, spellId: darkness.id,
      payment: { kind: 'resource', poolId }, expected: expected(manual) }, manual, 'eligibility');
  });

  test('a Wild Heart ritual accepts repeated requests without changing either revision or writing a debit', async () => {
    const { sheet, send, persisted, refused } = await acquireSubclass('Barbarian', {}, 'Wild Heart', 3,
      [{ name: 'Speak with Animals', rank: 1, ritual: true }], { kind: 'ritual' });
    const [animals] = sheet.calculated.spells;
    const cast = { kind: 'cast', sourceId: animals.sourceId, spellId: animals.id, expected: expected(sheet) };
    await refused({ ...cast, payment: { kind: 'atWill' } }, sheet, 'eligibility');
    for (let i = 0; i < 2; i++) {
      expect(await persisted(await send({ ...cast, payment: { kind: 'ritual' } }).expect(200))).toEqual(sheet);
    }
  });

  test('Guardian refresh keeps the shared spend until a rest, then Undo retires the final grant and its debit', async () => {
    const { sheet, parent, subclass, http, gm, owner, detail, read, saveBuild, send, persisted, refused, race } =
      await acquireSubclass('Barbarian', {}, 'Spiritual Guardian', 10, [
        { name: 'Augury', rank: 2, ritual: true }, { name: 'Clairvoyance', rank: 3 },
      ], { kind: 'limited', capacity: { kind: 'fixed', uses: 1 }, recovery: 'short', per: 'group', bucketId: 'consult-the-spirits' });
    const augury = sheet.calculated.spells.find(row => row.name === 'Augury')!;
    const sight = sheet.calculated.spells.find(row => row.name === 'Clairvoyance')!;
    const [pool] = sheet.build.pools;
    expect(sheet.calculated.spells.map(row => row.rights?.poolId)).toEqual([pool.id, pool.id]);
    expect(balance(sheet, pool.id)).toBe(1);
    const cast = { kind: 'cast', sourceId: augury.sourceId, spellId: augury.id, payment: { kind: 'freeUse', poolId: pool.id } };
    const sibling = { ...cast, sourceId: sight.sourceId, spellId: sight.id };
    await refused({ ...cast, payment: { kind: 'ritual' }, expected: expected(sheet) }, sheet, 'eligibility');
    const request = { ...cast, expected: expected(sheet) };
    const spent = await race(sheet, request, request);
    expect(spent.play.spent).toEqual({ [pool.id]: 1 });
    expect(balance(spent, pool.id)).toBe(0);
    await refused({ ...sibling, expected: expected(spent) }, spent, 'resource');

    // Withdrawing the spell that spent the use must not refill the surviving sibling.
    const spellSuggestions = subclass.metadata.spellSuggestions!.filter(spell => spell.name === 'Clairvoyance');
    await asToken(http.put(`/api/dnd5e/pc-options/${subclass.id}`), gm.token).send({
      ...subclass.authoring, expectedRevision: subclass.revision, metadata: { ...subclass.metadata, spellSuggestions },
    }).expect(200);
    expect((await read()).build).toEqual(spent.build);
    const result = await send({ kind: 'refreshOrigin', originRef: `subclass:${classId}`, expected: { build: spent.revisions.build } }).expect(200);
    const { refreshIssues, ...saved } = result.body as PcSheet;
    expect(refreshIssues).toEqual([{ field: 'spellSources.spells', message: 'Augury' }]);
    const refreshed = await read();
    expect(refreshed).toEqual(saved);
    expect(expected(refreshed)).toEqual({ build: 2, play: 1 });
    expect(pcSpellMarks(refreshed.build.classes[0].subclass).map(mark => mark.id)).toEqual([sight.id]);
    expect(refreshed.calculated.spells).toMatchObject([{ id: sight.id, rights: { poolId: pool.id } }]);
    expect(refreshed.play.spent).toEqual({ [pool.id]: 1 });
    expect(balance(refreshed, pool.id)).toBe(0);

    const rested = await persisted(await send({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: expected(refreshed) }).expect(200));
    expect(expected(rested)).toEqual({ build: 2, play: 2 });
    expect(rested.play.spent).toEqual({});
    expect(balance(rested, pool.id)).toBe(1);
    await refused({ ...sibling, expected: expected(refreshed) }, rested, 'stale');
    await refused({ ...cast, expected: expected(rested) }, rested, 'eligibility');
    const used = await persisted(await send({ ...sibling, expected: expected(rested) }).expect(200));
    expect(expected(used)).toEqual({ build: 2, play: 3 });
    expect(used.play.spent).toEqual({ [pool.id]: 1 });

    const catalog = new Map([[parent.id, parent], [subclass.id, await detail(subclass.id)]]);
    const undo = resolveChangePlan(used, { kind: 'removeLevels', fromLevel: 10 }, catalog);
    const nine = await persisted(await saveBuild(owner.token, {
      expectedRevision: used.revisions.build, build: undo.build, entity: undo.entity,
    }).expect(200));
    expect(expected(nine)).toEqual({ build: 3, play: 4 });
    expect(nine.build.classes[0].level).toBe(9);
    expect(pcSpellMarks(nine.build.classes[0].subclass)).toEqual([]);
    expect(nine.calculated.spells).toEqual([]);
    expect(nine.build.pools).toEqual([]);
    expect(nine.play.spent).toEqual({});
    expect(nine.play.preparedSpellIds).toEqual([]);
    await refused({ ...sibling, expected: expected(nine) }, nine, 'eligibility');
  });
});
