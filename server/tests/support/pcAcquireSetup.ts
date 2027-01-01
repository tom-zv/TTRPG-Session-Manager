import type { RowDataPacket } from 'mysql2/promise';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { SpellCastingUnit, SpellCreateRequest, Spell } from 'shared/domain/dnd5e/spell.js';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcClass, PcClassId, PcFeature, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { isPcOriginText } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { withRules } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { createCampaign, createGm, createPlayer } from './factories.js';
import { asToken, createHttpAgent } from './http.js';

export const ID = 'rune' as PcClassId;
export const classRules = {
  hitDie: { count: 1, faces: 12 }, savingThrows: ['con', 'wis'],
  spellcasting: { ability: 'wis', progression: 'half', preparation: 'prepared', countByLevel: [2, 3, 4, 5] },
  resources: [{ key: 'runes', label: 'Rune Charges', capacity: { kind: 'formula', by: 'classLevel', factor: 2 }, recovery: [{ on: 'long', kind: 'all' }] }],
} satisfies PcCatalogCreateInput['metadata'];

export async function setup() {
  const http = createHttpAgent();
  const [gm, owner] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [owner.user] });
  const elsewhere = await createCampaign(gm.user);
  const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), owner.token).send({
    name: 'Brann', size: 'medium', ac: 12, hp: 20, speed: 30, imageUrl: null, abilityScores: { str: 8, dex: 14, con: 12, int: 10, wis: 16, cha: 10 },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;

  const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async (token = owner.token) => (await asToken(http.get(url()), token).expect(200)).body as PcSheet;
  // The GM saves: these cases level the character beyond what a player may take without a grant.
  const save = (body: object, token = gm.token) => asToken(http.put(url('/build')), token).send(body);
  const command = (body: object, token = owner.token) => asToken(http.post(url('/commands')), token).send(body);
  const stored = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build, build_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]);
    return rows[0] as { build: PcBuild; build_revision: number } | undefined;
  };

  const options = '/api/dnd5e/pc-options';
  const create = async (input: PcCatalogCreateInput, from?: number) =>
    (await asToken(http.post(from ? `${options}?campaignId=${from}` : options), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
  const detail = async (optionId: number, token = gm.token) =>
    (await asToken(http.get(`${options}/${optionId}?campaignId=${campaign.id}`), token).expect(200)).body as PcCatalogOptionDetail;
  const edit = async (optionId: number, change: Partial<PcCatalogCreateInput>) => {
    const { authoring, revision } = await detail(optionId);
    return asToken(http.put(`${options}/${optionId}`), gm.token).send({ ...authoring, ...change, expectedRevision: revision }).expect(200);
  };
  const hide = (optionId: number, hidden = true) => asToken(http.put(`${options}/${optionId}/visibility`), gm.token).send({ hidden }).expect(200);
  const remove = (optionId: number) => asToken(http.delete(`${options}/${optionId}?cascade=1`), gm.token);
  const onList = (id: number, optionId: number) => asToken(http.put(`/api/dnd5e/spells/${id}/lists`), gm.token).send({ optionIds: [optionId] }).expect(200);
  const createSpell = async (name: string, hidden = false, level = 1, ritual = false, source = 'IRONVALE', classes = ['Wizard'], castingUnit: SpellCastingUnit = 'action') => ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
    name, source, level, school: 'evocation', ritual, concentration: false, castingTime: `1 ${castingUnit}`, castingUnit,
    range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: `${name} rules.`,
    classes, damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
  } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;

  /** A Runeguard with a feature at levels 1 and 4. */
  const runeguard = async () => {
    const [charge, strike] = [
      await create({ kind: 'classFeature', name: 'Rune Charge', description: 'Charge a rune.', level: 1 }),
      await create({ kind: 'classFeature', name: 'Rune Strike', description: 'Strike with a rune.', level: 4 }),
    ];
    const option = await create({
      kind: 'class', name: 'Runeguard', description: 'Guards runes.', metadata: classRules,
      references: [{ relation: 'progression', optionId: charge.id, level: 1 }, { relation: 'progression', optionId: strike.id, level: 4 }],
    });
    return { option: await detail(option.id), charge, strike };
  };
  const acquired = async (level = 3) => {
    const made = await runeguard();
    return { ...made, sheet: (await save(levelTo(await read(), made.option, level)).expect(200)).body as PcSheet };
  };
  const inventoryUrl = `/api/dnd5e/entities/${id}/inventory?campaignId=${campaign.id}`;
  const replaceInventory = (items: unknown[]) => asToken(http.put(inventoryUrl), owner.token).send({ items }).expect(200);
  return { id, http, gm, owner, campaign, elsewhere, read, save, command, stored, create, detail, edit, hide, remove, createSpell, onList, runeguard, levelTo, acquired, replaceInventory };
}

/** Every `catalogId` anywhere in a value: each link a read returns. */
export function catalogIds(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(catalogIds);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, entry]) => key === 'catalogId' ? [entry] : catalogIds(entry));
}

/** The build's features but the entries that only show its species' and background's text. */
export const gainedFeatures = (build: PcBuild): PcFeature[] => build.features.filter(feature => !isPcOriginText(build, feature));

/** The save a client sends after its preview: the class in the build and every ticked line. */
export const levelTo = (sheet: PcSheet, option: PcCatalogOptionDetail, level: number) => {
  const held = sheet.build.classes.find(entry => entry.id === ID);
  const entry: PcClass = held ? { ...held, level } : { id: ID, origin: { name: option.name, catalogId: option.id, choices: [] }, level, hitDie: 8 };
  const build = { ...sheet.build, startingClassId: ID, classes: [entry],
    levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
  const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, classId: ID, characterLevel: level }).lines
    .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
  return { expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, classId: ID, classLevel: level, keys }] };
};

/** Later offers in the same save see the class rules already taken in the preview. */
export function previewClassRules(build: PcBuild, option: PcCatalogOptionDetail): PcBuild {
  return { ...build, classes: build.classes.map(entry => entry.origin.catalogId === option.id
    ? withRules(entry, 'spellcasting', option.metadata.spellcasting, option.metadata) : entry) };
}
