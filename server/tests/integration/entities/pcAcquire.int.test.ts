import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { SpellCreateRequest, Spell } from 'shared/domain/dnd5e/spell.js';
import type { PcCatalogCreateInput, PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogSuggestion, PcCatalogValue } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcManualPoolId, PcPoolDefinition, PcSheet, PcSheetConflict, PcSpell } from 'shared/DTO/pcSheets/types.js';
import { pcAcquiredTrim, pcPlanUnprepared, resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcOpenSubstitutes, pcSubstitutesForReview } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { pcTrainingKey } from 'shared/domain/encounters/dnd5e/pcTraining.js';
import { pcSpellMarks } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { PC_ARMOR_FORMULAS, pcHitPointBonus } from 'shared/domain/encounters/dnd5e/pcVitals.js';
import { PC_FEATURE_DICE_MARK, pcFeatureDice } from 'shared/domain/encounters/dnd5e/pcFeatureDice.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { FEATURE_BENEFITS } from 'src/imports/5etools/convert/featureBenefits.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';

const ID = 'rune' as PcClassId;
const classRules = {
  hitDie: { count: 1, faces: 12 }, savingThrows: ['con', 'wis'],
  spellcasting: { ability: 'wis', progression: 'half', preparation: 'prepared', countByLevel: [2, 3, 4, 5] },
  resources: [{ key: 'runes', label: 'Rune Charges', capacity: { kind: 'formula', by: 'classLevel', factor: 2 }, recovery: [{ on: 'long', kind: 'all' }] }],
} satisfies PcCatalogCreateInput['metadata'];

async function setup() {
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
  const edit = async (optionId: number, change: Partial<PcCatalogCreateInput>) =>
    asToken(http.put(`${options}/${optionId}`), gm.token).send({ ...(await detail(optionId)).authoring, ...change }).expect(200);
  const hide = (optionId: number, hidden = true) => asToken(http.put(`${options}/${optionId}/visibility`), gm.token).send({ hidden }).expect(200);
  const remove = (optionId: number) => asToken(http.delete(`${options}/${optionId}?cascade=1`), gm.token);
  const onList = (id: number, optionId: number) => asToken(http.put(`/api/dnd5e/spells/${id}/lists`), gm.token).send({ optionIds: [optionId] }).expect(200);
  const createSpell = async (name: string, hidden = false, level = 1, ritual = false, source = 'IRONVALE') => ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
    name, source, level, school: 'evocation', ritual, concentration: false, castingTime: '1 action', castingUnit: 'action',
    range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, duration: 'Instantaneous', description: `${name} rules.`,
    classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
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
  /** The save a client sends after its preview: the class in the build and every ticked line. */
  const levelTo = (sheet: PcSheet, option: PcCatalogOptionDetail, level: number) => {
    const held = sheet.build.classes.find(entry => entry.id === ID);
    const entry: PcClass = held ? { ...held, level } : { id: ID, origin: { name: option.name, catalogId: option.id, choices: [] }, level, hitDie: 8 };
    const build = { ...sheet.build, startingClassId: ID, classes: [entry],
      levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
    const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, classId: ID, characterLevel: level }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    return { expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, classId: ID, classLevel: level, keys }] };
  };
  const acquired = async (level = 3) => {
    const made = await runeguard();
    return { ...made, sheet: (await save(levelTo(await read(), made.option, level)).expect(200)).body as PcSheet };
  };
  const inventoryUrl = `/api/dnd5e/entities/${id}/inventory?campaignId=${campaign.id}`;
  const replaceInventory = (items: unknown[]) => asToken(http.put(inventoryUrl), owner.token).send({ items }).expect(200);
  return { id, http, gm, owner, campaign, elsewhere, read, save, command, stored, create, detail, edit, hide, remove, createSpell, onList, runeguard, levelTo, acquired, replaceInventory };
}

describe('Custom Lineage through Build', () => {
  const key = 'custom-lineage-feat';
  const pick = (choice: string, ...ids: number[]): PcFeatureChoice =>
    ({ key: choice, selections: ids.map(id => ({ key: `new-${id}`, label: 'Draft', catalogId: id })) });

  const arcana = { key: 'skill-1', selections: [{ key: 'arcana', label: 'Arcana' }] };

  async function importLineage(previous = false) {
    // Without the two clears, inheritance stripping gives the former parent-owned grants.
    const plan = buildPcCatalogImportPlan({
      classFiles: [], backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
      races: { race: [{
        name: 'Custom Lineage', source: 'TCE', feats: [{ any: 1 }], darkvision: 60, skillProficiencies: [{ any: 1 }],
        _versions: [
          { name: 'Custom Lineage; Darkvision', source: 'TCE', ...previous ? {} : { skillProficiencies: null } },
          { name: 'Custom Lineage; Skill Proficiency', source: 'TCE', ...previous ? {} : { darkvision: null } },
        ],
      }] },
      feats: { feat: [
        { name: 'Tough', source: 'PHB', entries: ['Extra health.'] },
        { name: 'Alert', source: 'PHB', entries: ['Quicker reactions.'], prerequisite: [{ level: 4 }] },
      ] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    expect((await import5eToolsPcCatalog(plan, { revision: previous ? 'previous' : 'fixture', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
  }

  async function lineage(previous = false) {
    const made = await setup();
    await importLineage(previous);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, import_key FROM pc_catalog_options');
    const byKey = (key: string) => made.detail(rows.find(row => row.import_key === key)!.id as number, made.owner.token);
    const [species, dark, skill, tough, alert] = await Promise.all([
      'species:custom lineage|tce', 'lineage:custom lineage; darkvision|custom lineage|tce|tce',
      'lineage:custom lineage; skill proficiency|custom lineage|tce|tce', 'feat:tough|phb', 'feat:alert|phb',
    ].map(byKey));
    const options = new Map([species, dark, skill, tough, alert].map(target => [target.id, target]));
    const request = (option: PcCatalogOptionDetail, build: PcBuild, ...selections: PcFeatureChoice[]): PcAcquireRequest => ({
      optionId: option.id, selections,
      // The parent already requests the child feature. Confirm its benefits separately.
      keys: resolveAcquirePlan(option, { build, selections, options, characterLevel: 1 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked)
        .filter(line => line.apply?.kind !== 'feature' || line.apply.optionId !== option.id)
        .map(line => line.key),
    });
    const take = (build: PcBuild, ...selections: PcFeatureChoice[]) => request(species, build, ...selections);
    const confirm = async (sheet: PcSheet, build: PcBuild, ...acquire: PcAcquireRequest[]) => {
      await made.save({ expectedRevision: sheet.revisions.build, build, acquire }, made.owner.token).expect(200);
      return made.read();
    };
    const start = await made.read();
    const build = { ...start.build, species: { ...pcBuildOrigin(species), applied: ['choice.feats-1-any.Tough'] } };
    return { ...made, species, dark, skill, tough, alert, options, take, request, confirm, start, build };
  }

  test('the same feat chosen independently and through the species keeps separate ownership through switch, override and removal', async () => {
    const { build, start, take, request, confirm, dark, skill, tough, alert, options, save, read, owner, http, campaign, species } = await lineage();
    const manual = await confirm(start, build, { optionId: tough.id, keys: [`${tough.id}:feature:${tough.id}`] });
    const [own] = manual.build.features;
    expect(own.from).toBeUndefined();
    expect(own.source.applied).toContain('effect.hp=level:2');
    expect(manual.build.species?.choices).toEqual([]);
    expect(manual.build.species?.applied).toContain('choice.feats-1-any.Tough');
    const first = await confirm(manual, manual.build, take(manual.build, pick('lineage', dark.id), pick(key, tough.id)), request(dark, manual.build));
    const linked = first.build.features.find(feature => feature.from?.choice === key);
    expect(linked).toMatchObject({ from: { ref: 'species', choice: key }, source: { catalogId: tough.id, applied: ['effect.hp=level:2'] } });
    expect(first.entity.senses).toContain('darkvision 60 ft.');
    const next = await confirm(first, first.build, take(first.build, pick('lineage', skill.id)), request(skill, first.build, arcana));
    expect(next.build.features.filter(feature => feature.category === 'feat')).toEqual([own, linked]);
    expect(next.build.features.filter(feature => feature.from?.choice === 'lineage')).toMatchObject([{ source: { catalogId: skill.id } }]);
    expect(next.build.species?.choices?.filter(answer => answer.key === key)).toMatchObject([{ selections: [{ catalogId: tough.id }] }]);
    expect(next.build.skills.arcana?.rank).toBe('proficient');
    expect(next.entity.senses ?? []).toEqual([]);

    // The player deliberately chooses the level-four feat at Origin.
    const search = await asToken(http.post(`/api/dnd5e/pc-options/eligible?campaignId=${campaign.id}`), owner.token).send({
      classes: [], choice: { owner: 'species', optionId: species.id, key }, kind: 'feat', families: [], sources: [], q: 'Alert', includeUnmet: true,
    }).expect(200);
    expect(search.body).toMatchObject({ rows: [{ id: alert.id }], unmetIds: [alert.id] });
    const replaced = await confirm(next, next.build, take(next.build, pick(key, alert.id)));
    expect(replaced.build.features.filter(feature => feature.category === 'feat')).toMatchObject([
      own, { from: { ref: 'species', choice: key }, source: { catalogId: alert.id, applied: ['effect.initiative=plusFive'] } },
    ]);
    expect(replaced.build.species?.choices?.filter(answer => answer.key === key)).toMatchObject([{ selections: [{ catalogId: alert.id }] }]);
    const clear = resolveChangePlan(replaced, { kind: 'species' }, options);
    await save({ expectedRevision: replaced.revisions.build, build: clear.build, entity: clear.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.species).toBeUndefined();
    expect(after.build.features).toEqual([own]);
    expect(after.calculated.skills.arcana.rank).toBe(start.calculated.skills.arcana.rank);
  });

  test('switching from Skill Proficiency to Darkvision releases only the chosen skill and clearing restores independent sight', async () => {
    const { build, start, take, request, confirm, dark, skill, tough, options, save, read, owner, create } = await lineage();
    const watch = await create({ kind: 'background', name: 'Watch', description: 'Watch.', metadata: {
      senses: { darkvision: 30 }, proficiencies: [{ kind: 'skill', value: 'history', label: 'History' }],
    } });
    options.set(watch.id, watch);
    const draft = { ...build, background: pcBuildOrigin(watch) };
    const first = await confirm(start, draft, request(watch, draft), take(draft, pick('lineage', skill.id), pick(key, tough.id)),
      request(skill, draft, arcana));
    expect(first.entity.senses).toEqual(['darkvision 30 ft.']);
    expect(first.build.skills.arcana?.rank).toBe('proficient');
    const feat = first.build.features.find(feature => feature.from?.choice === key);
    expect(feat?.source.catalogId).toBe(tough.id);
    const next = await confirm(first, first.build, take(first.build, pick('lineage', dark.id)), request(dark, first.build));
    expect(next.build.features.filter(feature => feature.category === 'feat')).toEqual([feat]);
    expect(next.build.features.filter(feature => feature.from?.choice === 'lineage')).toMatchObject([{ source: { catalogId: dark.id } }]);
    expect(next.calculated.skills.arcana.rank).toBe(start.calculated.skills.arcana.rank);
    expect(next.build.skills.history?.rank).toBe('proficient');
    expect(next.entity.senses).toEqual(['darkvision 60 ft.']);
    const clear = resolveChangePlan(next, { kind: 'species' }, options);
    await save({ expectedRevision: next.revisions.build, build: clear.build, entity: clear.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.features).toEqual([]);
    expect(after.build.skills.history?.rank).toBe('proficient');
    expect(after.entity.senses).toEqual(['darkvision 30 ft.']);
  });

  test('a catalog update leaves previous species marks alone until explicit refresh and keeps the linked feat', async () => {
    const { build, start, take, confirm, dark, tough, read, command, stored, detail, owner } = await lineage(true);
    const held = await confirm(start, build, take(build, pick('lineage', dark.id), pick(key, tough.id), arcana));
    expect(held.entity.senses).toEqual(['darkvision 60 ft.']);
    expect(held.build.skills.arcana?.rank).toBe('proficient');
    const before = await stored();
    await importLineage();
    const stale = await read();
    expect(await stored()).toEqual(before);
    expect(stale.entity.senses).toEqual(held.entity.senses);
    expect(stale.build.skills.arcana?.rank).toBe('proficient');
    const refresh = await command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: stale.revisions.build } }).expect(200);
    expect(refresh.body.refreshIssues).toContainEqual(expect.objectContaining({ field: 'choices.skill-1' }));
    const updated = await read();
    expect(updated.entity.senses ?? []).toEqual([]);
    expect(updated.calculated.skills.arcana.rank).toBe(start.calculated.skills.arcana.rank);
    const feat = held.build.features.find(feature => feature.from?.choice === key);
    expect(updated.build.features.filter(feature => feature.from?.choice === key)).toEqual([feat]);
    expect(updated.build.species?.choices).toMatchObject([
      { key: 'lineage', selections: [{ catalogId: dark.id }] }, { key, selections: [{ catalogId: tough.id }] },
    ]);

    // Accept the newly offered sight on the retained child, independently of the species refresh.
    const feature = updated.build.features.find(feature => feature.from?.choice === 'lineage')!;
    const keys = resolveAcquirePlan(await detail(dark.id, owner.token), {
      build: updated.build, entity: updated.entity, featureId: feature.id, characterLevel: 1,
    }).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    await command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: updated.revisions.build }, keys }).expect(200);
    const accepted = await read();
    expect(accepted.entity.senses).toEqual(['darkvision 60 ft.']);
    expect(accepted.calculated.skills.arcana.rank).toBe(start.calculated.skills.arcana.rank);
    expect(accepted.build.features.filter(feature => feature.from?.choice === key)).toEqual([feat]);
  });

  test('Undo takes back both Tipsy Sway abilities while leaving an edited species feat with the player', async () => {
    const { build, start, take, confirm, dark, tough, alert, options, levelTo, detail, save, read, owner } = await lineage();
    const held = await confirm(start, build, take(build, pick('lineage', dark.id), pick(key, tough.id)));
    const features = held.build.features.map(feature => feature.from?.choice === key
      ? { ...feature, sourceParagraphs: feature.paragraphs, paragraphs: ['My extra health.'] } : feature);
    const changed = await confirm(held, { ...held.build, features }, take(held.build, pick(key, alert.id)));
    const edited = changed.build.features.find(feature => feature.source.catalogId === tough.id)!;
    expect(edited.paragraphs).toEqual(['My extra health.']);
    expect(edited.from).toBeUndefined();
    expect(edited.source.applied).toContain('effect.hp=level:2');

    const parent = { className: 'Monk', classSource: 'XPHB', source: 'WoW' };
    const printing = { ...parent, subclassShortName: 'Mystic Brews', subclassSource: 'WoW', level: 6 };
    const names = ['Leap to Your Feet', 'Redirect Attack'];
    const uid = (name: string) => `${name}|Monk|XPHB|Mystic Brews|WoW|6`;
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-monk.json', data: {
        class: [{ name: 'Monk', source: 'XPHB', edition: 'one', hd: { number: 1, faces: 8 }, classFeatures: [] }],
        subclass: [{ ...parent, name: 'Mystic Brews', shortName: 'Mystic Brews', subclassFeatures: [uid('Tipsy Sway')] }],
        subclassFeature: [
          { ...printing, name: 'Tipsy Sway', entries: ['At sixth level.', { type: 'options', entries:
            names.map(name => ({ type: 'refSubclassFeature', subclassFeature: uid(name) })) }] },
          ...names.map(name => ({ ...printing, name, entries: ['An ability.'] })),
        ],
      } }],
      races: { race: [] }, backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] }, feats: { feat: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    expect((await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>("SELECT id FROM pc_catalog_options WHERE kind IN ('class','subclass','subclassFeature')");
    const catalog = await Promise.all(rows.map(row => detail(row.id as number, owner.token)));
    catalog.forEach(option => options.set(option.id, option));
    const monk = catalog.find(option => option.kind === 'class')!;
    const brews = catalog.find(option => option.kind === 'subclass')!;
    const sway = catalog.find(option => option.name === 'Tipsy Sway')!;
    const body = levelTo(changed, monk, 6);
    body.build.classes[0].subclass = pcBuildOrigin(brews);
    const request = (option: PcCatalogOptionDetail) => ({ optionId: option.id, classId: ID,
      keys: resolveAcquirePlan(option, { build: body.build, classId: ID, characterLevel: 6 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) });
    await save({ ...body, acquire: [...body.acquire, request(brews), request(sway)] }).expect(200);
    const six = await read();
    const awards = six.build.features.filter(feature => feature.classId === ID);
    expect(awards.map(feature => feature.name)).toEqual(['Tipsy Sway', ...names]);
    expect(awards[0].source.applied).toContain(`award.subclass:${ID}`);
    for (const child of awards.slice(1)) expect(child.source.applied).toContain(`award.feature:${awards[0].id}`);
    const undo = resolveChangePlan(six, { kind: 'removeLevels', fromLevel: 6 }, options);
    await save({ expectedRevision: six.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const five = await read();
    expect(five.build.classes[0].level).toBe(5);
    expect(five.build.features).toEqual(changed.build.features);
    expect(five.build.species).toEqual(changed.build.species);
  });

  test('refused or stale replacements leave the linked feat, marks and both revisions intact', async () => {
    const { build, start, take, confirm, dark, skill, tough, alert, hide, save, read, stored, owner } = await lineage();
    const held = await confirm(start, build, take(build, pick('lineage', dark.id), pick(key, tough.id)));
    const replacement = take(held.build, pick(key, alert.id));
    await hide(alert.id);
    const before = await read();
    const row = await stored();
    const unchanged = async () => {
      expect(await read()).toEqual(before);
      expect(await stored()).toEqual(row);
    };
    for (const id of [skill.id, 2_147_483_647, alert.id]) {
      const result = await save({ expectedRevision: held.revisions.build, build: held.build,
        acquire: [id === alert.id ? replacement : take(held.build, pick(key, id))] }, owner.token).expect(400);
      expect(result.body.details).toMatchObject([{ path: 'acquire.0.selections.0.selections.0.catalogId' }]);
      await unchanged();
    }
    await hide(alert.id, false);
    const extra = take(held.build, pick(key, tough.id, alert.id));
    const refused = await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [extra] }, owner.token).expect(400);
    expect(refused.body.details).toMatchObject([{ path: 'acquire.0.selections.0.selections' }]);
    await unchanged();
    const conflict = await save({ expectedRevision: start.revisions.build, build: held.build, acquire: [replacement] }, owner.token).expect(409);
    expect(conflict.body).toMatchObject({ reason: 'stale', domain: 'build', sheet: before });
    await unchanged();
    const retried = await confirm(held, held.build, replacement);
    expect(retried.build.features.filter(feature => feature.category === 'feat')).toMatchObject([{ source: { catalogId: alert.id } }]);
    await hide(alert.id);
    const redacted = await read();
    expect(catalogIds(redacted.build)).not.toContain(alert.id);
    const previous = await stored();
    await confirm(redacted, redacted.build);
    expect(await stored()).toEqual(previous);
  });
});

describe('acquiring catalog options with a build save', () => {
  test('Undo Warlock 5 keeps the Ascendant Step and Levitate picked on reopening Warlock 2', async () => {
    const { save, read, create, createSpell, detail, levelTo, owner } = await setup();
    const levitate = await createSpell('Levitate', false, 2);
    const [mind, blast, step, cloak] = await Promise.all(['Eldritch Mind', 'Agonizing Blast', 'Ascendant Step', 'Cloak of Flies'].map(name =>
      create({ kind: 'optionalFeature', name, families: ['EI'], description: 'An invocation.',
        metadata: name === 'Ascendant Step' ? { spellSuggestions: [{ name: 'Levitate', source: 'IRONVALE', mode: 'innate' }] } : {} })));
    const key = (level: number) => `optionalfeatureProgression-1-${level}`;
    const warlock = await detail((await create({
      kind: 'class', name: 'Warlock', description: 'A pact.', choices: [2, 5].map(level => ({
        kind: 'optionalFeature', key: key(level), label: 'Invocations', level, count: 2, filter: { families: ['EI'] },
      })),
    })).id);
    const catalog = new Map([warlock, mind, blast, step, cloak].map(option => [option.id, option]));
    const take = async (sheet: PcSheet, level: number, award: number, ...targets: PcCatalogOptionDetail[]) => {
      const { build, expectedRevision } = levelTo(sheet, warlock, level);
      const selections = [{ key: key(award), selections: targets.map(({ id, name }) => ({ key: `new-${id}`, label: name, catalogId: id })) }];
      const lines = resolveAcquirePlan(warlock, { build, entity: sheet.entity, classId: ID, characterLevel: level, selections }).lines
        .filter(line => line.apply?.kind === 'feature' && !line.alreadyPresent);
      const acquire: PcAcquireRequest[] = [{ optionId: warlock.id, classId: ID, selections, keys: lines.map(line => line.key) }];
      // The preview follows each newly added invocation with its own confirmed grants.
      if (lines.some(line => line.apply?.kind === 'feature' && line.apply.optionId === step.id)) {
        acquire.push({ optionId: step.id, classId: ID, keys: [`${step.id}:spellSource:own`, `${step.id}:spell:levitate|ironvale`] });
      }
      await save({ expectedRevision, build, acquire }).expect(200);
      return read();
    };
    const two = await take(await read(), 2, 2, mind, blast);
    const five = await take(two, 5, 5, step, cloak);
    const edited = await take(five, 5, 2, blast, step);
    const steps = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.source.catalogId === step.id);
    const spells = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source =>
      source.spells.filter(spell => spell.spellId === levitate).map(spell => ({ featureId: source.featureId, id: spell.id })));
    const undo = resolveChangePlan(edited, { kind: 'removeLevels', fromLevel: 5 }, catalog);
    await save({ expectedRevision: edited.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(steps(after)).toMatchObject([{ from: { ref: `class:${ID}`, choice: key(2) } }]);
    expect(steps(edited)).toEqual([...steps(five), ...steps(after)]);
    expect(spells(after)).toMatchObject([{ featureId: steps(after)[0].id }]);
    expect(spells(five)).toMatchObject([{ featureId: steps(five)[0].id }]);
    expect(spells(edited)).toEqual([...spells(five), ...spells(after)]);
    expect(after.build.classes[0].origin.choices).toMatchObject([{ key: key(2), selections: [{ catalogId: blast.id }, { catalogId: step.id }] }]);
  });

  test('replacing a class pick without packages releases only displaced copies and keeps customized text', async () => {
    const { save, read, create, detail, levelTo } = await setup();
    const [first, second, third, fourth] = await Promise.all(['First', 'Second', 'Third', 'Fourth'].map(name =>
      create({ kind: 'feat', name, description: 'A boon.' })));
    const option = await detail((await create({
      kind: 'class', name: 'Boonguard', description: 'Guards boons.', metadata: classRules,
      choices: [{ key: 'boons', label: 'Boons', kind: 'feat', count: 2, filter: { families: [] } }],
    })).id);
    const take = async (sheet: PcSheet, ...targets: PcCatalogOptionDetail[]) => {
      const { build, expectedRevision } = levelTo(sheet, option, 1);
      const selections = [{ key: 'boons', selections: targets.map(({ id, name }) => ({ key: `new-${id}`, label: name, catalogId: id })) }];
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, classId: ID, characterLevel: 1, selections }).lines
        .filter(line => line.kind === 'feature' && line.apply && !line.alreadyPresent).map(line => line.key);
      await save({ expectedRevision, build, acquire: [{ optionId: option.id, classId: ID, classLevel: 1, selections, keys }] }).expect(200);
      return read();
    };
    const held = await take(await read(), first, second);
    const retained = held.build.features.find(feature => feature.source.catalogId === second.id)!;
    expect(retained.from).toEqual({ ref: `class:${ID}`, choice: 'boons' });
    const replaced = await take(held, second, third);
    expect(replaced.build.features.map(feature => feature.source.catalogId)).toEqual([second.id, third.id]);
    expect(replaced.build.features[0].id).toBe(retained.id);
    const features = replaced.build.features.map(feature => feature.id === retained.id
      ? { ...feature, sourceParagraphs: feature.paragraphs, paragraphs: ['My custom boon.'] } : feature);
    const edited = await take({ ...replaced, build: { ...replaced.build, features } }, third, fourth);
    expect(edited.build.features.find(feature => feature.id === retained.id)).toMatchObject({ paragraphs: ['My custom boon.'] });
    expect(edited.build.features.filter(feature => feature.from).map(feature => feature.source.catalogId)).toEqual([third.id, fourth.id]);
  });

  test('undo after moving an earlier level saves the Fighter 2 grant and removes only the Fighter 3 grant', async () => {
    const { save, read, create, detail, owner } = await setup();
    const surge = await create({ kind: 'classFeature', name: 'Action Surge', description: 'Surge.', level: 2 });
    const critical = await create({ kind: 'classFeature', name: 'Improved Critical', description: 'Critical.', level: 3 });
    const fighter = await detail((await create({ kind: 'class', name: 'Fighter', description: 'Fights.', references: [
      { relation: 'progression', optionId: surge.id, level: 2 }, { relation: 'progression', optionId: critical.id, level: 3 },
    ] })).id);
    const catalog = new Map([fighter, surge, critical].map(option => [option.id, option]));
    const wizard = 'wizard' as PcClassId;
    const build: PcBuild = { ...(await read()).build, startingClassId: ID, classes: [
      { id: ID, origin: pcBuildOrigin(fighter), hitDie: 10, level: 2 },
      { id: wizard, origin: { name: 'Wizard', choices: [] }, hitDie: 6, level: 1 },
    ], levels: [ID, wizard, ID].map((classId, i) => ({ level: i + 1, classId, spells: [] })) };
    const acquire = (id: number) => [{ optionId: fighter.id, classId: ID, keys: [`${fighter.id}:feature:${id}`] }];
    await save({ expectedRevision: 0, build, acquire: acquire(surge.id) }).expect(200);
    const start = await read();
    const move = resolveChangePlan(start, { kind: 'class', level: 2, toClassId: ID }, catalog);
    await save({ expectedRevision: start.revisions.build, build: move.build, entity: move.entity, acquire: acquire(critical.id) }, owner.token).expect(200);
    const moved = await read();
    expect(moved.build.features).toMatchObject([{ name: 'Action Surge', acquiredAtLevel: 3 }, { name: 'Improved Critical', acquiredAtLevel: 2 }]);

    const undo = resolveChangePlan(moved, { kind: 'removeLevels', fromLevel: 3 }, catalog);
    expect(undo.removes.filter(row => row.what === 'feature').map(row => row.label)).toEqual(['Improved Critical']);
    await save({ expectedRevision: moved.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const saved = await read();
    expect(saved.build.classes).toMatchObject([{ id: ID, level: 2 }]);
    expect(saved.build.features).toEqual(start.build.features);
  });

  test('moving level 3 of 4 stamps the new feature at 3, undo keeps it at 3 and drops only answers above the lowered level', async () => {
    const { save, read, create, detail } = await setup();
    const gift = await create({ kind: 'classFeature', name: 'Verse', description: 'A verse.', level: 3 });
    const bard = await detail((await create({ kind: 'class', name: 'Singer', description: 'Sings.',
      references: [{ relation: 'progression', optionId: gift.id, level: 3 }] })).id);
    const monk = await detail((await create({ kind: 'class', name: 'Dancer', description: 'Dances.',
      choices: [1, 2].map(level => ({ key: `dance-${level}`, level, label: 'Dance', kind: 'skill' as const, count: 1,
        values: [{ value: level === 1 ? 'performance' : 'acrobatics', label: level === 1 ? 'Performance' : 'Acrobatics' }] })) })).id);
    const second = 'dancer' as PcClassId;
    const build: PcBuild = { ...(await read()).build, startingClassId: ID, classes: [
      { id: ID, origin: pcBuildOrigin(bard), hitDie: 8, level: 2 },
      { id: second, origin: pcBuildOrigin(monk), hitDie: 8, level: 2 },
    ], levels: [1, 2, 3, 4].map(level => ({ level, classId: level <= 2 ? ID : second, spells: [] })) };
    const selections = ['performance', 'acrobatics'].map((key, i) => ({ key: `dance-${i + 1}`, selections: [{ key, label: key }] }));
    const keys = selections.map(choice => `${monk.id}:skill:choice.${choice.key}.${choice.selections[0].key}`);
    const start = (await save({ expectedRevision: 0, build, acquire: [{ optionId: monk.id, classId: second, keys, selections }] }).expect(200)).body as PcSheet;
    expect(start.build.classes[1].origin.choices).toHaveLength(2);
    const catalog = new Map([bard, monk, gift].map(option => [option.id, option]));
    const move = resolveChangePlan(start, { kind: 'class', level: 3, toClassId: ID }, catalog);
    const moved = (await save({ expectedRevision: start.revisions.build, build: move.build, entity: move.entity,
      acquire: [{ optionId: bard.id, classId: ID, keys: [`${bard.id}:feature:${gift.id}`] }] }).expect(200)).body as PcSheet;
    expect(moved.build.features).toMatchObject([{ acquiredAtLevel: 3, classId: ID }]);
    const persisted = await read();
    expect(persisted.build.classes[1].origin.choices?.map(answer => answer.key)).toEqual(['dance-1']);
    expect(persisted.build.skills.performance?.rank).toBe('proficient');
    expect(persisted.build.skills.acrobatics?.rank).toBe('none');
    const undo = resolveChangePlan(moved, { kind: 'removeLevels', fromLevel: 4 }, catalog);
    expect(undo.build.features).toEqual(moved.build.features);
    const last = (await save({ expectedRevision: moved.revisions.build, build: undo.build, entity: undo.entity }).expect(200)).body as PcSheet;
    const next = resolveChangePlan(last, { kind: 'removeLevels', fromLevel: 3 }, catalog);
    expect(next.touchedLevels).toEqual([3]);
    expect(next.build.features).toEqual([]);
  });

  test('a class gives slots, DC and scaled uses, its prepared spell is cast with a slot, and levelling up adds only the new feature', async () => {
    const { save, command, read, createSpell, acquired, levelTo, stored } = await setup();
    const { option, sheet, charge, strike } = await acquired();
    const pool = (from: PcSheet, label: string) => from.calculated.pools.find(entry => entry.label === label);
    expect(sheet.build.classes[0]).toMatchObject({ hitDie: 12, origin: { name: 'Runeguard', catalogRevision: option.revision } });
    expect(sheet.build.features.map(feature => [feature.name, feature.paragraphs])).toEqual([['Rune Charge', ['Charge a rune.']]]);
    expect(pool(sheet, 'Rune Charges')?.capacity).toBe(6);
    expect(sheet.calculated.saves.wis.total).toBe(5);

    // Added by name, as the spell picker does. The server links the Compendium spell.
    const spellId = await createSpell('Rune Bolt');
    const [source] = sheet.build.spellSources;
    const withSpell = (await save({ expectedRevision: 1, build: { ...sheet.build, spellSources: [{
      ...source, spells: [{ id: 'bolt', name: 'Rune Bolt', source: 'IRONVALE', level: 1, availability: 'preparable' }],
    }] } }).expect(200)).body as PcSheet;
    expect(withSpell.calculated.spells[0]).toMatchObject({ spellId, dc: 13, eligible: true });
    const cast = { sourceId: source.id, spellId: 'bolt', expected: { build: 2, play: 0 } };
    await command({ ...cast, kind: 'setPrepared', prepared: true }).expect(200);
    const after = (await command({ ...cast, kind: 'cast', payment: { kind: 'slot', poolId: 'slot:1' }, expected: { build: 2, play: 1 } }).expect(200)).body as PcSheet;
    expect(after.calculated.pools.find(entry => entry.id === 'slot:1')).toMatchObject({ capacity: 3, current: 2 });

    // The same plan again adds nothing, also when its lines are confirmed once more.
    const { expectedRevision, build, acquire: [plan] } = levelTo(await read(), option, 3);
    expect(plan.keys).toEqual([]);
    const before = (await stored())?.build;
    const keys = [`${option.id}:classRules:class`, `${option.id}:spellSource:class`, `${option.id}:pool:runes`, `${option.id}:feature:${charge.id}`];
    const again = (await save({ expectedRevision, build, acquire: [{ ...plan, keys }] }).expect(200)).body as PcSheet;
    expect((await stored())?.build).toEqual(before);

    const request = levelTo(again, option, 4);
    expect(request.acquire[0].keys).toEqual([`${option.id}:feature:${strike.id}`]);
    const levelled = (await save(request).expect(200)).body as PcSheet;
    expect(levelled.build.features.map(feature => feature.name)).toEqual(['Rune Charge', 'Rune Strike']);
    expect(pool(levelled, 'Rune Charges')?.capacity).toBe(8);
  });

  test('a class keeps the typed answer of its own choice, in the save that acquires it and in one that changes it', async () => {
    const { save, read, runeguard, levelTo } = await setup();
    const { option } = await runeguard();
    const request = levelTo(await read(), option, 1);
    const withMark = (build: PcBuild, mark: string) => ({ ...build, classes: build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, applied: [mark] } })) });
    const first = (await save({ ...request, build: withMark(request.build, 'choice.tool.Smith tools') }).expect(200)).body as PcSheet;
    expect(first.build.classes[0].origin.applied).toEqual(['choice.tool.Smith tools']);
    const again = levelTo(first, option, 1);
    const second = (await save({ ...again, build: withMark(first.build, 'choice.tool.Mason tools') }).expect(200)).body as PcSheet;
    expect(second.build.classes[0].origin.applied).toEqual(['choice.tool.Mason tools']);
  });

  test('a forged key, an unreached level, or a hidden or foreign option is refused and the stored build stays', async () => {
    const { save, read, stored, create, hide, elsewhere, acquired } = await setup();
    const { option, strike } = await acquired();
    const secret = await create({ kind: 'feat', name: 'Secret Pact', description: 'Hidden.' });
    await hide(secret.id);
    const foreign = await create({ kind: 'feat', name: 'Away Pact', description: 'Elsewhere.', placement: 'campaign' }, elsewhere.id);
    const before = await stored();
    const { build } = await read();
    const refuse = async (request: Partial<PcAcquireRequest>, path: string) => {
      const response = await save({ expectedRevision: 1, build: { ...build, story: { notes: 'Changed.' } }, acquire: [{ optionId: option.id, classId: ID, keys: [], ...request }] }).expect(400);
      expect(response.body.details).toEqual([expect.objectContaining({ path })]);
    };
    await refuse({ keys: [`${option.id}:classRules:class`, `${option.id}:pool:wishes`] }, 'acquire.0.keys.1');
    await refuse({ keys: [`${option.id}:feature:${strike.id}`] }, 'acquire.0.keys.0');
    await refuse({ classLevel: 4 }, 'acquire.0.classLevel');
    for (const { id } of [secret, foreign]) await refuse({ optionId: id, classId: undefined, keys: [`${id}:feature:${id}`] }, 'acquire.0.optionId');
    expect(await stored()).toEqual(before);
  });

  test('a catalog class keeps the rules its option gave, whatever a save claims, while a custom class keeps typed ones', async () => {
    const { save, acquired } = await setup();
    const { sheet } = await acquired();
    const typed = { spellcasting: { progression: 'full', ability: 'int', preparation: 'known' } } as const;
    const custom: PcClass = { id: 'hedge' as PcClassId, origin: { name: 'Wizard', catalogRevision: 9 }, subclass: { name: 'Hedge' }, level: 1, hitDie: 4, rules: typed };
    const saved = (await save({ expectedRevision: 1, build: {
      ...sheet.build, species: { name: 'Stoneborn' }, background: { name: 'Quarrier' },
      levels: [...sheet.build.levels!, { level: 4, classId: custom.id, spells: [] }],
      classes: [{ ...sheet.build.classes[0], origin: { ...sheet.build.classes[0].origin, catalogRevision: 99 }, rules: typed }, custom],
      pools: sheet.build.pools.map(pool => ({ ...pool, scaling: { kind: 'fixed', amount: 99 } })),
    } }).expect(200)).body as PcSheet;
    expect(saved.build.classes[0]).toEqual(sheet.build.classes[0]);
    expect(saved.build.pools).toEqual(sheet.build.pools);
    expect(saved.build.classes[1]).toEqual({ ...custom, origin: { name: 'Wizard' } });
    expect(saved.build).toMatchObject({ species: { name: 'Stoneborn' }, background: { name: 'Quarrier' } });

    // Removing the class takes its uses along instead of making the save invalid.
    const removed = (await save({ expectedRevision: 2, build: { ...saved.build, startingClassId: undefined, levels: [{ level: 1, classId: custom.id, spells: [] }], classes: [saved.build.classes[1]] } }).expect(200)).body as PcSheet;
    expect(removed.build.pools).toEqual([]);
  });

  test('a feat stores its answers and adds its spells once, and a spell players cannot see is refused', async () => {
    const { save, read, create, detail, createSpell } = await setup();
    const spellId = await createSpell('Rune Veil');
    await createSpell('Forbidden Rune', true);
    const gift = await detail((await create({
      kind: 'feat', name: 'Runic Gift', description: 'A gift.',
      metadata: { spellSuggestions: [{ name: 'Rune Veil', source: 'ironvale', mode: 'known' }, { name: 'Forbidden Rune', source: 'ironvale', mode: 'known' }],
        abilityIncreases: [{ ability: 'con', amount: 1 }] },
      choices: [{ key: 'skill', label: 'Skill', kind: 'skill', count: 1, values: [{ value: 'arcana', label: 'Arcana' }] }],
    })).id);
    const { build } = await read();
    const key = (detail: string) => `${gift.id}:${detail}`;
    const request: PcAcquireRequest = {
      optionId: gift.id, selections: [{ key: 'skill', selections: [{ key: 'arcana', label: 'Forged' }] }],
      keys: [key(`feature:${gift.id}`), key('skill:choice.skill.arcana'), key('abilityIncrease:fixed.con'), key('spell:rune veil|ironvale')],
    };
    await save({ expectedRevision: 0, build, acquire: [{ ...request, keys: [...request.keys, key('spell:forbidden rune|ironvale')] }] }).expect(400);
    const saved = (await save({ expectedRevision: 0, build, acquire: [request] }).expect(200)).body as PcSheet;
    expect(saved.build.features).toEqual([expect.objectContaining({ name: 'Runic Gift', choices: [{ key: 'skill', category: 'skill', selections: [{ key: 'arcana', label: 'Arcana' }] }] })]);
    expect(saved.build.spellSources[0]).toMatchObject({ featureId: saved.build.features[0].id, spells: [{ spellId, details: { paragraphs: ['Rune Veil rules.'] } }] });
    expect(saved.calculated.skills.arcana.rank).toBe('proficient');
    expect(saved.entity.abilityScores.con).toBe(13);

    const again = (await save({ expectedRevision: 1, build: saved.build, acquire: [{ ...request, selections: undefined }] }).expect(200)).body as PcSheet;
    expect(again.build).toEqual(saved.build);
    expect(again.entity.abilityScores.con).toBe(13);
  });

  test('a feature\'s skill picks give proficiency, Expertise raises proficient skills and is stored as Expertise, and a skill without proficiency is refused (N2, N3)', async () => {
    const { save, read, stored, create, detail } = await setup();
    const all = ['arcana', 'history', 'insight', 'stealth'].map(value => ({ value, label: value }));
    const bonus = await detail((await create({
      kind: 'subclassFeature', name: 'Bonus Proficiencies', description: 'You gain proficiency with three skills of your choice.',
      choices: [{ key: 'skill-1', label: 'Choose skill proficiencies', kind: 'skill', count: 3, values: all }],
    })).id);
    const expertise = await detail((await create({
      kind: 'classFeature', name: 'Expertise', description: 'You gain Expertise in two of your skill proficiencies of your choice.',
      choices: [{ key: 'expertise-1', label: 'Choose skills for Expertise', kind: 'expertise', count: 2, values: all }],
    })).id);
    const picks = (key: string, ...skills: string[]) => [{ key, selections: skills.map(skill => ({ key: skill, label: skill })) }];
    const acquire = (option: PcCatalogOptionDetail, selections: ReturnType<typeof picks>, skills: string[]) => ({
      optionId: option.id, selections, keys: [`${option.id}:feature:${option.id}`, ...skills.map(skill => `${option.id}:skill:choice.${selections[0].key}.${skill}`)],
    });

    const first = await read();
    const proficient = (await save({ expectedRevision: 0, build: first.build, acquire: [acquire(bonus, picks('skill-1', 'arcana', 'history', 'insight'), ['arcana', 'history', 'insight'])] }).expect(200)).body as PcSheet;
    expect(['arcana', 'history', 'insight', 'stealth'].map(skill => proficient.build.skills[skill as 'arcana']?.rank)).toEqual(['proficient', 'proficient', 'proficient', undefined]);

    const before = await stored();
    const refused = await save({ expectedRevision: 1, build: proficient.build, acquire: [acquire(expertise, picks('expertise-1', 'arcana', 'stealth'), ['arcana'])] }).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.selections.0.selections.1.key' })]);
    expect(await stored()).toEqual(before);

    // The answer is sent without its rank: the server takes it from the choice.
    const raised = (await save({ expectedRevision: 1, build: proficient.build, acquire: [acquire(expertise, picks('expertise-1', 'arcana', 'history'), ['arcana', 'history'])] }).expect(200)).body as PcSheet;
    expect(raised.build.features.find(feature => feature.name === 'Expertise')?.choices).toEqual([
      { key: 'expertise-1', rank: 'expertise', selections: [{ key: 'arcana', label: 'arcana' }, { key: 'history', label: 'history' }] },
    ]);
    expect(raised.calculated.skills.arcana).toMatchObject({ rank: 'expertise', proficiency: 2 * proficient.calculated.skills.arcana.proficiency });
    expect(raised.calculated.skills.insight.rank).toBe('proficient');
    expect((await stored())?.build.skills).toMatchObject({ arcana: { rank: 'expertise' }, history: { rank: 'expertise' }, insight: { rank: 'proficient' } });
  });

  test('10cut-A3: two Expertise choices of one background, answered in one save, cannot both take one skill; two different skills both are raised', async () => {
    const { save, read, stored, create, detail } = await setup();
    const all = ['arcana', 'insight'].map(value => ({ value, label: value }));
    const bonus = await detail((await create({
      kind: 'feat', name: 'Scholar\'s Start', description: 'Two skills.',
      choices: [{ key: 'skill-1', label: 'Choose skill proficiencies', kind: 'skill', count: 2, values: all }],
    })).id);
    const twin = await detail((await create({
      kind: 'background', name: 'Twin Scholar', description: 'Studied twice.',
      choices: [
        { key: 'expertise-a', label: 'First Expertise', kind: 'expertise', count: 1, values: all },
        { key: 'expertise-b', label: 'Second Expertise', kind: 'expertise', count: 1, values: all },
      ],
    })).id);
    const first = await read();
    const skills = [{ key: 'skill-1', selections: all.map(({ value }) => ({ key: value, label: value })) }];
    const proficient = (await save({ expectedRevision: 0, build: first.build, acquire: [{
      optionId: bonus.id, selections: skills, keys: [`${bonus.id}:feature:${bonus.id}`, `${bonus.id}:skill:choice.skill-1.arcana`, `${bonus.id}:skill:choice.skill-1.insight`],
    }] }).expect(200)).body as PcSheet;
    const build: PcBuild = { ...proficient.build, background: pcBuildOrigin(twin) };
    const answers = (a: string, b: string) => ({
      optionId: twin.id,
      selections: [{ key: 'expertise-a', selections: [{ key: a, label: a }] }, { key: 'expertise-b', selections: [{ key: b, label: b }] }],
      keys: [`${twin.id}:skill:choice.expertise-a.${a}`, `${twin.id}:skill:choice.expertise-b.${b}`],
    });

    const before = await stored();
    const refused = await save({ expectedRevision: proficient.revisions.build, build, acquire: [answers('insight', 'insight')] }).expect(400);
    expect(refused.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.selections.1.selections.0.key' })]);
    expect(await stored()).toEqual(before);

    const raised = (await save({ expectedRevision: proficient.revisions.build, build, acquire: [answers('insight', 'arcana')] }).expect(200)).body as PcSheet;
    expect(raised.build.background?.choices).toEqual([
      { key: 'expertise-a', rank: 'expertise', selections: [{ key: 'insight', label: 'insight' }] },
      { key: 'expertise-b', rank: 'expertise', selections: [{ key: 'arcana', label: 'arcana' }] },
    ]);
    expect((await stored())?.build.skills).toMatchObject({ arcana: { rank: 'expertise' }, insight: { rank: 'expertise' } });
  });

  test('10cut-A3: a skill a background\'s Expertise claims is refused to a species\' Expertise, held or given again by the species\' own proficiency; an unclaimed skill the species gives is raised', async () => {
    const { save, read, stored, create, detail } = await setup();
    const all = ['arcana', 'insight'].map(value => ({ value, label: value }));
    const pick = (key: string, value: string) => ({ key, selections: [{ key: value, label: value }] });
    const feat = await detail((await create({
      kind: 'feat', name: 'Keen Ear', description: 'One skill.', choices: [{ key: 'skill-1', label: 'Choose a skill proficiency', kind: 'skill', count: 1, values: all }],
    })).id);
    const scholar = await detail((await create({
      kind: 'background', name: 'Scholar', description: 'Studied.', choices: [{ key: 'expertise', label: 'Choose Expertise', kind: 'expertise', count: 1, values: all }],
    })).id);
    const lorekin = await detail((await create({
      kind: 'species', name: 'Lorekin', description: 'Keepers of lore.',
      choices: [
        { key: 'skill-1', label: 'Choose a skill proficiency', kind: 'skill', count: 1, values: all },
        { key: 'expertise-1', label: 'Choose Expertise', kind: 'expertise', count: 1, values: all },
      ],
    })).id);
    const first = await read();
    const proficient = (await save({ expectedRevision: 0, build: first.build, acquire: [{
      optionId: feat.id, selections: [pick('skill-1', 'insight')], keys: [`${feat.id}:feature:${feat.id}`, `${feat.id}:skill:choice.skill-1.insight`],
    }] }).expect(200)).body as PcSheet;
    const claimed = (await save({ expectedRevision: proficient.revisions.build, build: { ...proficient.build, background: pcBuildOrigin(scholar) }, acquire: [{
      optionId: scholar.id, selections: [pick('expertise', 'insight')], keys: [`${scholar.id}:skill:choice.expertise.insight`],
    }] }).expect(200)).body as PcSheet;
    expect(claimed.build.skills.insight?.rank).toBe('expertise');
    const species = (sheet: PcSheet, skill: string, expertise = skill) => ({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, species: pcBuildOrigin(lorekin) }, acquire: [{
      optionId: lorekin.id, selections: [pick('skill-1', skill), pick('expertise-1', expertise)],
      keys: [`${lorekin.id}:skill:choice.skill-1.${skill}`, `${lorekin.id}:skill:choice.expertise-1.${expertise}`],
    }] });
    const refused = async (sheet: PcSheet) => {
      const before = await stored();
      const response = await save(species(sheet, 'insight')).expect(400);
      expect(response.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.selections.1.selections.0.key' })]);
      expect(await stored()).toEqual(before);
    };

    // Held: Insight is still at Expertise, and the species' own Insight line is already present.
    await refused(claimed);
    // Cleared in Details → Proficiencies: the background's answer stays, and the species' proficiency would give Insight again.
    const skills = { ...claimed.build.skills };
    delete skills.insight;
    const cleared = (await save({ expectedRevision: claimed.revisions.build, build: { ...claimed.build, skills } }).expect(200)).body as PcSheet;
    expect(cleared.build.skills.insight?.rank).toBeUndefined();
    expect(cleared.build.background?.choices).toEqual([{ key: 'expertise', rank: 'expertise', selections: [{ key: 'insight', label: 'insight' }] }]);
    await refused(cleared);

    // Arcana: not proficient and claimed by no answer. The species' proficiency gives it and its Expertise raises it.
    const raised = (await save(species(cleared, 'arcana')).expect(200)).body as PcSheet;
    expect(raised.build.species?.choices).toEqual([{ ...pick('skill-1', 'arcana'), category: 'skill' }, { ...pick('expertise-1', 'arcana'), rank: 'expertise' }]);
    expect((await stored())?.build.skills).toMatchObject({ arcana: { rank: 'expertise' } });
    expect((await stored())?.build.skills.insight?.rank).toBeUndefined();
  });
});

/** Every `catalogId` anywhere in a value: each link a read returns. */
function catalogIds(value: unknown): unknown[] {
  if (Array.isArray(value)) return value.flatMap(catalogIds);
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, entry]) => key === 'catalogId' ? [entry] : catalogIds(entry));
}

describe('training by destination (02)', () => {
  /** The keys a client ticks after its preview: every line the plan can apply. */
  const keysOf = (option: PcCatalogOptionDetail, build: PcBuild, entity: PcSheet['entity'], selections: PcFeatureChoice[]) =>
    resolveAcquirePlan(option, { build, entity, characterLevel: 1, selections }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);

  test('a player saves three picks of one mixed choice and a typed language, each in its destination; a made-up or ineligible pick or an unknown skill is refused', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const typed = (category: 'skill' | 'tool' | 'language', key: string, label: string, extra: Partial<PcCatalogValue> = {}): PcCatalogValue => ({ value: `${category}:${key}`, label, category, ...extra });
    const wanderer = await detail((await create({
      kind: 'background', name: 'Wanderer', description: 'Roams.',
      choices: [
        { key: 'stl-1', label: 'Choose 3 skill, tool or language proficiencies', kind: 'proficiency', count: 3, values: [
          typed('skill', 'arcana', 'Arcana'), typed('tool', 'lute', 'Lute'), typed('language', 'elvish', 'Elvish'),
          typed('skill', 'history', 'History', { eligibility: 'untrained' }),
        ] },
        { key: 'language-other', label: 'Other language', kind: 'manual', text: 'One other language.', training: { kind: 'language', count: 1 } },
        { key: 'skill-other', label: 'A skill', kind: 'manual', text: 'One skill.', training: { kind: 'skill', count: 1 } },
      ],
    })).id);
    const first = await read();
    const build: PcBuild = { ...first.build, background: pcBuildOrigin(wanderer), skills: { history: { rank: 'proficient' } } };
    const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
    const request = (selections: PcFeatureChoice[]) => ({ expectedRevision: 0, build, acquire: [{ optionId: wanderer.id, selections, keys: keysOf(wanderer, build, first.entity, selections) }] });

    const before = await stored();
    for (const [selections, path] of [
      [[pick('stl-1', { key: 'tool:made-up', label: 'Made-up Kit' })], 'acquire.0.selections.0.selections.0.key'],
      [[pick('stl-1', { key: 'skill:history', label: 'History' })], 'acquire.0.selections.0.selections.0.key'],
      [[pick('skill-other', { key: 'juggling', label: 'Juggling' })], 'acquire.0.selections.0.selections.0.label'],
    ] as const) {
      const refused = await save(request([...selections]), owner.token).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path })]);
      expect(await stored()).toEqual(before);
    }

    const selections = [
      pick('stl-1', { key: 'skill:arcana', label: 'Arcana' }, { key: 'tool:lute', label: 'Lute' }, { key: 'language:elvish', label: 'Elvish' }),
      pick('language-other', { key: 'draconic', label: 'Draconic' }),
    ];
    await save(request(selections), owner.token).expect(200);
    const saved = await read();
    expect(saved.build.skills.arcana?.rank).toBe('proficient');
    expect(saved.build.training).toMatchObject({ tools: ['Lute'], languages: ['Elvish', 'Draconic'] });
    expect(saved.build.background?.choices).toEqual(selections);
  });

  test('case I: Perception set by hand stays when the species that also gives it goes; a save cannot write its own ownership mark', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({
      kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [{ kind: 'skill', value: 'perception', label: 'Perception' }] },
    })).id);
    const first = await read();
    const manual = (await save({ expectedRevision: 0, build: { ...first.build, skills: { perception: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    // A forged mark on the request is dropped: only the server records what the character held before.
    const forged = { ...manual.build, species: { ...pcBuildOrigin(astral), applied: ['prior.skill:stealth', 'grant.made-up'] } };
    const taken = (await save({ expectedRevision: manual.revisions.build, build: forged, acquire: [{ optionId: astral.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);

    const removal = resolveChangePlan(taken, { kind: 'species' }, new Map([[astral.id, astral]]));
    await save({ expectedRevision: taken.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.species).toBeUndefined();
    expect(after.build.skills.perception?.rank).toBe('proficient');
  });
});

describe('training ownership on the server (02 fix round 1)', () => {
  const typed = (category: 'skill' | 'tool' | 'language' | 'save', key: string, label: string, extra: Partial<PcCatalogValue> = {}): PcCatalogValue =>
    ({ value: `${category}:${key}`, label, category, ...extra });
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  const fixed = (kind: 'skill' | 'tool', value: string, label: string) => ({ kind, value, label });
  const withoutFeature = (build: PcBuild, name: string): PcBuild => ({ ...build, features: build.features.filter(feature => feature.name !== name) });

  test('02-R1/R2: a species linked without an acquire request records Perception set by hand; a resend without the mark keeps it, and clearing the species after a reload keeps Perception', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({ kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception')] } })).id);
    const first = await read();
    const manual = (await save({ expectedRevision: 0, build: { ...first.build, skills: { perception: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const linked = (await save({ expectedRevision: manual.revisions.build, build: { ...manual.build, species: pcBuildOrigin(astral) } }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);
    // The client drops the mark: the server keeps it, as it is the server's record.
    const resent = (await save({ expectedRevision: linked.revisions.build, build: { ...linked.build, species: { ...linked.build.species!, applied: [] } } }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);
    // Kept as stored, the resend changes nothing, so it writes nothing (catalog-vitals 04-F1).
    expect(resent.revisions.build).toBe(linked.revisions.build);

    const reloaded = await read();
    const removal = resolveChangePlan(reloaded, { kind: 'species' }, new Map([[astral.id, astral]]));
    await save({ expectedRevision: reloaded.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200);
    expect((await read()).build.skills.perception?.rank).toBe('proficient');
  });

  test('02-R1: a species line declined at its link, then set by hand, stays when the species goes', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({ kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception')] } })).id);
    const first = await read();
    const declined = (await save({ expectedRevision: 0, build: { ...first.build, species: pcBuildOrigin(astral) }, acquire: [{ optionId: astral.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
    expect(declined.build.skills.perception?.rank ?? 'none').toBe('none');
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);
    const manual = (await save({ expectedRevision: declined.revisions.build, build: { ...declined.build, skills: { perception: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const removal = resolveChangePlan(await read(), { kind: 'species' }, new Map([[astral.id, astral]]));
    await save({ expectedRevision: manual.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200);
    expect((await read()).build.skills.perception?.rank).toBe('proficient');
  });

  test('02-R2: a feat taking Perception a species gave owns it too; after the species goes and a reload, removing the feat takes Perception and its other skill', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({ kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception')] } })).id);
    const watchful = await detail((await create({ kind: 'feat', name: 'Watchful', description: 'Watches.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception'), fixed('skill', 'arcana', 'Arcana')] } })).id);
    const first = await read();
    const ticked = (option: PcCatalogOptionDetail, build: PcBuild) =>
      resolveAcquirePlan(option, { build, entity: first.entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const withSpecies = { ...first.build, species: pcBuildOrigin(astral) };
    const species = (await save({ expectedRevision: 0, build: withSpecies, acquire: [{ optionId: astral.id, keys: ticked(astral, withSpecies) }] }, owner.token).expect(200)).body as PcSheet;
    expect(species.build.skills.perception?.rank).toBe('proficient');
    const feat = (await save({ expectedRevision: species.revisions.build, build: species.build,
      acquire: [{ optionId: watchful.id, keys: [`${watchful.id}:feature:${watchful.id}`, ...ticked(watchful, species.build)] }] }, owner.token).expect(200)).body as PcSheet;
    expect(feat.build.skills.arcana?.rank).toBe('proficient');
    expect((await stored())?.build.features[0].source.applied ?? []).not.toContain('prior.skill:perception');

    const removal = resolveChangePlan(await read(), { kind: 'species' }, new Map([[astral.id, astral], [watchful.id, watchful]]));
    const cleared = (await save({ expectedRevision: feat.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200)).body as PcSheet;
    expect(cleared.build.skills.perception?.rank).toBe('proficient');
    const reloaded = await read();
    expect(reloaded.build.features[0].source.applied ?? []).not.toContain('prior.skill:perception');
    await save({ expectedRevision: reloaded.revisions.build, build: withoutFeature(reloaded.build, 'Watchful') }, owner.token).expect(200);
    const after = await read();
    expect([after.build.skills.perception?.rank ?? 'none', after.build.skills.arcana?.rank ?? 'none']).toEqual(['none', 'none']);
  });

  test('02-R3/R4: a class\'s level-2 tool answer on a Lute held by hand is not its own; Undo keeps the Lute and takes the level-2 save it gave', async () => {
    const { save, read, stored, create, detail } = await setup();
    const minstrel = await detail((await create({ kind: 'class', name: 'Minstrel', description: 'Plays.', choices: [
      { key: 'tool-2', level: 2, label: 'An instrument', kind: 'proficiency', count: 1, values: [typed('tool', 'lute', 'Lute'), typed('tool', 'flute', 'Flute')] },
      { key: 'save-2', level: 2, label: 'A save', kind: 'proficiency', count: 1, values: [typed('save', 'cha', 'Charisma')] },
    ] })).id);
    const first = await read();
    const levelOne: PcBuild = { ...first.build, startingClassId: ID, training: { ...first.build.training, tools: ['Lute'] },
      classes: [{ id: ID, origin: pcBuildOrigin(minstrel), hitDie: 8, level: 1 }], levels: [{ level: 1, classId: ID, spells: [] }] };
    const one = (await save({ expectedRevision: 0, build: levelOne, acquire: [{ optionId: minstrel.id, classId: ID, keys: [] }] }).expect(200)).body as PcSheet;
    const levelTwo: PcBuild = { ...one.build, classes: [{ ...one.build.classes[0], level: 2 }], levels: [...one.build.levels!, { level: 2, classId: ID, spells: [] }] };
    const selections = [pick('tool-2', { key: 'tool:lute', label: 'Lute' }), pick('save-2', { key: 'save:cha', label: 'Charisma' })];
    const keys = resolveAcquirePlan(minstrel, { build: levelTwo, entity: one.entity, classId: ID, characterLevel: 2, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const two = (await save({ expectedRevision: one.revisions.build, build: levelTwo, acquire: [{ optionId: minstrel.id, classId: ID, classLevel: 2, selections, keys }] }).expect(200)).body as PcSheet;
    expect(two.build.saves?.cha?.rank).toBe('proficient');
    expect((await stored())?.build.classes[0].origin.applied).toContain('prior.training:choice.tool-2.tool:lute');

    const reloaded = await read();
    const undo = resolveChangePlan(reloaded, { kind: 'removeLevels', fromLevel: 2 }, new Map([[minstrel.id, minstrel]]));
    await save({ expectedRevision: reloaded.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const after = await read();
    expect(after.build.training.tools).toEqual(['Lute']);
    expect(after.build.saves?.cha?.rank ?? 'none').toBe('none');
    expect(after.build.classes[0].origin.applied ?? []).not.toContain('prior.training:choice.tool-2.tool:lute');
  });

  test('02-R5: a removed feat takes the Lute it gave, a pick changed to Flute releases the Lute, and a refresh dropping the answer releases it and reports it', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const skilled = await detail((await create({ kind: 'feat', name: 'Tuneful', description: 'Plays.', choices: [
      { key: 'tool-1', label: 'An instrument', kind: 'proficiency', count: 1, values: [typed('tool', 'lute', 'Lute'), typed('tool', 'flute', 'Flute')] },
    ] })).id);
    const first = await read();
    const take = (sheet: PcSheet, tool: 'lute' | 'flute', featureId?: string) => {
      const selections = [pick('tool-1', { key: `tool:${tool}`, label: tool === 'lute' ? 'Lute' : 'Flute' })];
      const keys = [...(featureId ? [] : [`${skilled.id}:feature:${skilled.id}`]), `${skilled.id}:training:choice.tool-1.tool:${tool}`];
      return save({ expectedRevision: sheet.revisions.build, build: sheet.build,
        acquire: [{ optionId: skilled.id, ...(featureId ? { featureId } : {}), selections, keys }] } as object, owner.token);
    };
    const taken = (await take(first, 'lute').expect(200)).body as PcSheet;
    expect(taken.build.training.tools).toEqual(['Lute']);

    // Removed straight from Features: no change plan, only the build without the feature.
    const removed = (await save({ expectedRevision: taken.revisions.build, build: withoutFeature(taken.build, 'Tuneful') }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.training.tools ?? []).toEqual([]);

    const again = (await take(removed, 'lute').expect(200)).body as PcSheet;
    const featureId = again.build.features[0].id;
    const changed = (await take(again, 'flute', featureId).expect(200)).body as PcSheet;
    expect(changed.build.training.tools).toEqual(['Flute']);

    await edit(skilled.id, { choices: [{ key: 'tool-1', label: 'An instrument', kind: 'proficiency', count: 1, values: [typed('tool', 'lute', 'Lute')] }] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${featureId}`, expected: { build: changed.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.tool-1' })]);
    expect(refreshed.build.features[0].choices).toEqual([]);
    expect((await read()).build.training.tools ?? []).toEqual([]);
  });

  test('removing the sole Drum proficiency also releases tool Expertise from a separate feature', async () => {
    const { save, read, create, detail, owner } = await setup();
    const practice = await detail((await create({ kind: 'feat', name: 'Practice', description: 'Practice.',
      metadata: { proficiencies: [fixed('tool', 'drum', 'Drum')] } })).id);
    const expert = await detail((await create({ kind: 'feat', name: 'Expert', description: 'Expert.', choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'drum', 'Drum')] },
    ] })).id);
    const first = await read();
    await save({ expectedRevision: 0, build: first.build, acquire: [
      { optionId: practice.id, keys: [`${practice.id}:feature:${practice.id}`, `${practice.id}:training:tool.drum`] },
    ] }, owner.token).expect(200);
    const one = await read();
    await save({ expectedRevision: one.revisions.build, build: one.build, acquire: [
      { optionId: expert.id, selections: [pick('expertise-1', { key: 'tool:drum', label: 'Drum' })],
        keys: [`${expert.id}:feature:${expert.id}`, `${expert.id}:training:choice.expertise-1.tool:drum`] },
    ] }, owner.token).expect(200);
    const both = await read();
    expect(both.build.toolExpertise).toEqual(['Drum']);
    await save({ expectedRevision: both.revisions.build, build: withoutFeature(both.build, 'Practice') }, owner.token).expect(200);
    const last = await read();
    expect(last.build.features.map(feature => feature.source.catalogId)).toEqual([expert.id]);
    expect(last.build.training.tools).toEqual([]);
    expect(last.build.toolExpertise).toBeUndefined();
  });

  test('02-R6: a tool Expertise answer the character cannot take is refused, whether the feature carries it or the request names only the Expertise line', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const sneak = await detail((await create({ kind: 'feat', name: 'Sneak', description: 'Picks locks.', choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'thieves-tools', "Thieves' Tools"), typed('skill', 'stealth', 'Stealth')] },
    ] })).id);
    const burglar = await detail((await create({ kind: 'feat', name: 'Burglar', description: 'Gets tools and Expertise.', metadata: { proficiencies: [fixed('tool', 'thieves-tools', "Thieves' Tools")] }, choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'thieves-tools', "Thieves' Tools")] },
    ] })).id);
    const first = await read();
    const before = await stored();
    const answer = [pick('expertise-1', { key: 'tool:thieves-tools', label: "Thieves' Tools" })];
    // The feature carries its own answer and the request sends no selections (AcquireOptionForm).
    const featureId = 'feature-sneak' as PcFeatureId;
    const source = { ...pcBuildOrigin(sneak) };
    delete source.choices;
    const carried: PcBuild = { ...first.build, features: [{ id: featureId, name: 'Sneak', category: 'feat', paragraphs: [], level: 1, acquiredAtLevel: 1, source, choices: answer }] };
    // The preview has no line for the pick, so the client ticks none.
    const carriedRefused = await save({ expectedRevision: 0, build: carried, acquire: [{ optionId: sneak.id, featureId, keys: [] }] }, owner.token).expect(400);
    expect(carriedRefused.body.details).toEqual([{ path: 'build.features.0.choices.0.selections.0.key', message: 'Choose a tool the character is proficient with.' }]);
    expect(await stored()).toEqual(before);
    // The tool line comes earlier in the plan, but the request ticks only the Expertise.
    const untickedRefused = await save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: burglar.id, selections: answer,
      keys: [`${burglar.id}:feature:${burglar.id}`, `${burglar.id}:training:choice.expertise-1.tool:thieves-tools`] }] }, owner.token).expect(400);
    expect(untickedRefused.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.keys.1', message: 'Choose a tool the character is proficient with.' })]);
    expect(await stored()).toEqual(before);
    // Ticked with its tool line, the same answer is taken.
    const taken = (await save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: burglar.id, selections: answer,
      keys: [`${burglar.id}:feature:${burglar.id}`, `${burglar.id}:training:tool.thieves-tools`, `${burglar.id}:training:choice.expertise-1.tool:thieves-tools`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.toolExpertise).toEqual(["Thieves' Tools"]);
    // A resend keeps the accepted answer without judging it again.
    const resent = (await save({ expectedRevision: taken.revisions.build, build: taken.build }, owner.token).expect(200)).body as PcSheet;
    expect(resent.build.toolExpertise).toEqual(["Thieves' Tools"]);
    // A feature added in the build with an answer it cannot take, and no acquire request at all, is refused too.
    const changed: PcBuild = { ...resent.build, features: [...resent.build.features, { ...carried.features[0], choices: [pick('expertise-1', { key: 'skill:stealth', label: 'Stealth' })] }] };
    const unasked = await save({ expectedRevision: resent.revisions.build, build: changed }, owner.token).expect(400);
    expect(unasked.body.details).toEqual([expect.objectContaining({ message: 'Choose a skill the character is proficient in.' })]);
    expect((await stored())?.build.features).toHaveLength(1);
  });

  test('02-R7: a typed skill choice for Expertise in a proficient skill refuses an untrained pick and raises a trained one', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const scholar = await detail((await create({ kind: 'feat', name: 'Scholar', description: 'Studies.', choices: [
      { key: 'skill-1', label: 'A studied skill', kind: 'skill', count: 1, values: [typed('skill', 'arcana', 'Arcana', { eligibility: 'proficient', rank: 'expertise' })] },
    ] })).id);
    const first = await read();
    const selections = [pick('skill-1', { key: 'skill:arcana', label: 'Arcana' })];
    const keys = [`${scholar.id}:feature:${scholar.id}`, `${scholar.id}:skill:choice.skill-1.skill:arcana.expertise`];
    const before = await stored();
    await save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: scholar.id, selections, keys }] }, owner.token).expect(400);
    expect(await stored()).toEqual(before);
    const trained = (await save({ expectedRevision: 0, build: { ...first.build, skills: { arcana: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const raised = (await save({ expectedRevision: trained.revisions.build, build: trained.build, acquire: [{ optionId: scholar.id, selections, keys }] }, owner.token).expect(200)).body as PcSheet;
    expect(raised.build.skills.arcana?.rank).toBe('expertise');
  });

  test('02-R12: an origin\'s manual answer in its marks is judged like a selection: an unknown skill or a save named "wish" is refused', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const sage = await detail((await create({ kind: 'background', name: 'Hermit Sage', description: 'Reads.', choices: [
      { key: 'skill-other', label: 'A skill', kind: 'manual', text: 'One skill.', training: { kind: 'skill', count: 1 } },
      { key: 'save-other', label: 'A save', kind: 'manual', text: 'One save.', training: { kind: 'save', count: 1 } },
    ] })).id);
    const first = await read();
    const before = await stored();
    for (const mark of ['choice.skill-other.juggling', 'choice.save-other.wish']) {
      const refused = await save({ expectedRevision: 0, build: { ...first.build, background: { ...pcBuildOrigin(sage), applied: [mark] } } }, owner.token).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path: 'build.background.applied' })]);
      expect(await stored()).toEqual(before);
    }
    await save({ expectedRevision: 0, build: { ...first.build, background: { ...pcBuildOrigin(sage), applied: ['choice.skill-other.history', 'choice.save-other.wisdom'] } } }, owner.token).expect(200);
  });
});

describe('training answers on save and refresh (02 fix round 2)', () => {
  const typed = (category: 'skill' | 'tool', key: string, label: string): PcCatalogValue => ({ value: `${category}:${key}`, label, category });
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  /** The lines a client ticks after its preview, for these answers. */
  const ticked = (option: PcCatalogOptionDetail, sheet: PcSheet, selections: PcFeatureChoice[], featureId?: PcFeatureId) =>
    resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections, ...(featureId ? { featureId } : {}) }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);

  test('02-R14: a feature\'s carried answer is judged whatever the request sends: none, or only another answer; nothing is stored', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const sneak = await detail((await create({ kind: 'feat', name: 'Sneak', description: 'Picks locks.', choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'thieves-tools', "Thieves' Tools")] },
      { key: 'skill-1', label: 'A skill', kind: 'skill', count: 1, values: [typed('skill', 'arcana', 'Arcana')] },
    ] })).id);
    const first = await read();
    const before = await stored();
    const featureId = 'feature-sneak' as PcFeatureId;
    const source = { ...pcBuildOrigin(sneak) };
    delete source.choices;
    const arcana = pick('skill-1', { key: 'skill:arcana', label: 'Arcana' });
    const carrying = (choices: PcFeatureChoice[]): PcBuild => ({ ...first.build,
      features: [{ id: featureId, name: 'Sneak', category: 'feat', paragraphs: [], level: 1, acquiredAtLevel: 1, source, choices }] });
    const carried = carrying([pick('expertise-1', { key: 'tool:thieves-tools', label: "Thieves' Tools" })]);
    const arcanaKeys = ticked(sneak, first, [arcana], featureId).filter(key => key.includes(':choice.'));
    expect(arcanaKeys).toHaveLength(1);
    for (const request of [{ selections: [], keys: [] }, { selections: [arcana], keys: arcanaKeys }]) {
      const refused = await save({ expectedRevision: 0, build: carried, acquire: [{ optionId: sneak.id, featureId, ...request }] }, owner.token).expect(400);
      expect(refused.body.details).toEqual([{ path: 'build.features.0.choices.0.selections.0.key', message: 'Choose a tool the character is proficient with.' }]);
      expect(await stored()).toEqual(before);
    }
    // The same request with a carried answer the character can take is saved.
    const taken = (await save({ expectedRevision: 0, build: carrying([arcana]), acquire: [{ optionId: sneak.id, featureId, selections: [], keys: arcanaKeys }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.skills.arcana?.rank).toBe('proficient');
    expect(taken.build.features[0].choices).toEqual([arcana]);
  });

  /** A feat whose plain skill choice gives History or Arcana. */
  const loreChoice = { key: 'skill-1', label: 'A lore skill', kind: 'skill' as const, count: 1, values: [{ value: 'history', label: 'History' }, { value: 'arcana', label: 'Arcana' }] };
  const history = [pick('skill-1', { key: 'history', label: 'History' })];
  const takeLore = async (save: (body: object, token?: string) => ReturnType<ReturnType<typeof createHttpAgent>['put']>, lore: PcCatalogOptionDetail, sheet: PcSheet, token: string) => {
    const keys = [`${lore.id}:feature:${lore.id}`, ...resolveAcquirePlan(lore, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections: history }).lines
      .filter(line => line.apply && !line.unticked).map(line => line.key)];
    return (await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: lore.id, selections: history, keys }] }, token).expect(200)).body as PcSheet;
  };

  test('02-R15: a refresh that removes a skill choice releases the History its answer gave', async () => {
    const { save, read, stored, create, detail, edit, command, owner } = await setup();
    const lore = await detail((await create({ kind: 'feat', name: 'Lore', description: 'Knows things.', choices: [loreChoice] })).id);
    const taken = await takeLore(save, lore, await read(), owner.token);
    expect(taken.build.skills.history?.rank).toBe('proficient');
    // The server records where the untyped pick went.
    expect((await stored())?.build.features[0].choices).toEqual([{ ...history[0], category: 'skill' }]);

    await edit(lore.id, { choices: [] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${taken.build.features[0].id}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([{ field: 'choices.skill-1', message: 'A choice no longer fits and was removed: History.' }]);
    expect(refreshed.build.features[0].choices).toEqual([]);
    expect((await read()).build.skills.history?.rank ?? 'none').toBe('none');
  });

  test('02-R15: History set by hand before the pick stays when a refresh removes the skill choice', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const lore = await detail((await create({ kind: 'feat', name: 'Lore', description: 'Knows things.', choices: [loreChoice] })).id);
    const blank = await read();
    const manual = (await save({ expectedRevision: 0, build: { ...blank.build, skills: { history: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const taken = await takeLore(save, lore, manual, owner.token);
    expect(taken.build.features[0].choices).toEqual([{ ...history[0], category: 'skill' }]);

    await edit(lore.id, { choices: [] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${taken.build.features[0].id}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.skill-1' })]);
    expect((await read()).build.skills.history?.rank).toBe('proficient');
  });

  test('02-R16: a refresh keeps Lute of a two-instrument answer, releases and reports only the Flute the catalog dropped, and reopens one slot', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const instruments = (...values: PcCatalogValue[]) => [{ key: 'tool-2', label: 'Two instruments', kind: 'proficiency' as const, count: 2, values }];
    const lute = typed('tool', 'lute', 'Lute');
    const duet = await detail((await create({ kind: 'feat', name: 'Duet', description: 'Plays two.', choices: instruments(lute, typed('tool', 'flute', 'Flute')) })).id);
    const first = await read();
    const both = [pick('tool-2', { key: 'tool:lute', label: 'Lute' }, { key: 'tool:flute', label: 'Flute' })];
    const taken = (await save({ expectedRevision: 0, build: first.build,
      acquire: [{ optionId: duet.id, selections: both, keys: [`${duet.id}:feature:${duet.id}`, ...ticked(duet, first, both)] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.training.tools).toEqual(['Lute', 'Flute']);

    await edit(duet.id, { choices: instruments(lute, typed('tool', 'drum', 'Drum')) });
    const featureId = taken.build.features[0].id;
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${featureId}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([{ field: 'choices.tool-2', message: 'Two instruments no longer fits and was removed: Flute.' }]);
    expect(refreshed.build.features[0].choices).toEqual([pick('tool-2', { key: 'tool:lute', label: 'Lute' })]);
    const after = await read();
    expect(after.build.training.tools).toEqual(['Lute']);

    // The freed slot takes Drum beside the kept Lute.
    const refilled = [pick('tool-2', { key: 'tool:lute', label: 'Lute' }, { key: 'tool:drum', label: 'Drum' })];
    const current = await detail(duet.id);
    const drum = ticked(current, after, refilled, featureId);
    expect(drum).toEqual([`${duet.id}:training:choice.tool-2.tool:drum`]);
    const again = (await save({ expectedRevision: after.revisions.build, build: after.build, acquire: [{ optionId: duet.id, featureId, selections: refilled, keys: drum }] }, owner.token).expect(200)).body as PcSheet;
    expect(again.build.training.tools).toEqual(['Lute', 'Drum']);
  });

  test('02-R17: a resend of the same background with its marks cleared keeps its grant mark; a genuine retake releases the old grant', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const minstrel = await detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
      metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
      choices: [{ key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('tool', 'flute', 'Flute'), eligibility: 'untrained' }] }],
    })).id);
    const first = await read();
    const linked = { ...first.build, background: pcBuildOrigin(minstrel) };
    const taken = (await save({ expectedRevision: 0, build: linked, acquire: [{ optionId: minstrel.id, keys: [`${minstrel.id}:training:tool.lute`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.training.tools).toEqual(['Lute']);
    expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);

    // Same link, every mark cleared, no answers or custom parts, unchanged scores in the patch: nothing is released.
    const resent = (await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, background: { ...taken.build.background!, applied: [] } },
      entity: { abilityScores: taken.entity.abilityScores } }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
    expect(resent.build.training.tools).toEqual(['Lute']);
    // The option gave the Lute, so its substitute is still not asked.
    const reloaded = await read();
    expect(resolveAcquirePlan(minstrel, { build: reloaded.build, entity: reloaded.entity, characterLevel: 1,
      selections: [pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines.some(line => line.label === 'Flute')).toBe(false);

    // Taking the same background anew through the change plan releases its Lute; declining it this time leaves it out.
    const retake = resolveChangePlan(reloaded, { kind: 'background', to: { name: minstrel.name, catalogId: minstrel.id } }, new Map([[minstrel.id, minstrel]]));
    expect(retake.build.training.tools).toEqual([]);
    await save({ expectedRevision: reloaded.revisions.build, build: retake.build, entity: retake.entity, acquire: [{ optionId: minstrel.id, keys: [] }] }, owner.token).expect(200);
    const after = await read();
    expect(after.build.training.tools).toEqual([]);
    expect((await stored())?.build.background?.applied).toEqual(['prior.training:tool.lute']);
  });

  test('02-R18: the same resend with an unrelated score edit keeps the background\'s grant mark and its substitute closed', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const minstrel = await detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
      metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
      choices: [{ key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('tool', 'flute', 'Flute'), eligibility: 'untrained' }] }],
    })).id);
    const first = await read();
    const taken = (await save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(minstrel) },
      acquire: [{ optionId: minstrel.id, keys: [`${minstrel.id}:training:tool.lute`] }] }, owner.token).expect(200)).body as PcSheet;
    const { str } = taken.entity.abilityScores;
    // Minstrel gives no ability increase, so raising or lowering STR releases nothing it gave.
    for (const score of [str + 1, str]) {
      const current = await read();
      await save({ expectedRevision: current.revisions.build, build: { ...current.build, background: { ...current.build.background!, applied: [] } },
        entity: { abilityScores: { ...current.entity.abilityScores, str: score } } }, owner.token).expect(200);
      const reloaded = await read();
      expect(reloaded.entity.abilityScores.str).toBe(score);
      expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
      expect(reloaded.build.training.tools).toEqual(['Lute']);
      expect(resolveAcquirePlan(minstrel, { build: reloaded.build, entity: reloaded.entity, characterLevel: 1,
        selections: [pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines.some(line => line.label === 'Flute')).toBe(false);
    }
  });

  test('02-R18: taking a background anew that only increased a score releases that increase', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const athlete = await detail((await create({ kind: 'background', name: 'Athlete', description: 'Trains.', metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }] } })).id);
    const first = await read();
    const taken = (await save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(athlete) },
      acquire: [{ optionId: athlete.id, keys: [`${athlete.id}:abilityIncrease:fixed.str`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.entity.abilityScores.str).toBe(first.entity.abilityScores.str + 2);
    expect((await stored())?.build.background?.applied).toEqual(['fixed.str']);
    const retake = resolveChangePlan(taken, { kind: 'background', to: { name: athlete.name, catalogId: athlete.id } }, new Map([[athlete.id, athlete]]));
    expect(retake.entity.abilityScores.str).toBe(first.entity.abilityScores.str);
    await save({ expectedRevision: taken.revisions.build, build: retake.build, entity: retake.entity, acquire: [{ optionId: athlete.id, keys: [] }] }, owner.token).expect(200);
    expect((await read()).entity.abilityScores.str).toBe(first.entity.abilityScores.str);
    expect((await stored())?.build.background?.applied ?? []).toEqual([]);
  });

  test('02-R19: a save that releases only the background\'s increase keeps the grant mark of the Lute it still holds', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const minstrel = await detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
      metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }], proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
      choices: [{ key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('tool', 'flute', 'Flute'), eligibility: 'untrained' }] }],
    })).id);
    const first = await read();
    const { str } = first.entity.abilityScores;
    const taken = (await save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(minstrel) },
      acquire: [{ optionId: minstrel.id, keys: [`${minstrel.id}:abilityIncrease:fixed.str`, `${minstrel.id}:training:tool.lute`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.entity.abilityScores.str).toBe(str + 2);
    expect([...(await stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'grant.lute=tool:lute']);

    // Marks cleared, STR back down, Lute still held: only the increase is released.
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, background: { ...taken.build.background!, applied: [] } },
      entity: { abilityScores: { ...taken.entity.abilityScores, str } } }, owner.token).expect(200);
    const reloaded = await read();
    expect(reloaded.entity.abilityScores.str).toBe(str);
    expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
    expect(reloaded.build.training.tools).toEqual(['Lute']);
    const plan = resolveAcquirePlan(minstrel, { build: reloaded.build, entity: reloaded.entity, characterLevel: 1,
      selections: [pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines;
    expect(plan.some(line => line.label === 'Flute')).toBe(false);
    // The released increase is offered again.
    expect(plan.find(line => line.key === `${minstrel.id}:abilityIncrease:fixed.str`)?.alreadyPresent).toBeFalsy();
  });
});

describe('a partial background retake (Q39)', () => {
  const typed = (key: string, label: string): PcCatalogValue => ({ value: `tool:${key}`, label, category: 'tool' });
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  const [drum, horn] = [{ key: 'tool:drum', label: 'Drum' }, { key: 'tool:horn', label: 'Horn' }];
  /** Minstrel: +2 STR, a fixed Lute with a Flute substitute, and two instruments of the player's choice. */
  const minstrel = async ({ create, detail }: Awaited<ReturnType<typeof setup>>) => detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
    metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }], proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
    choices: [
      { key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('flute', 'Flute'), eligibility: 'untrained' }] },
      { key: 'instruments', label: 'Two instruments', kind: 'proficiency', count: 2, values: [typed('drum', 'Drum'), typed('horn', 'Horn'), typed('viol', 'Viol')] },
    ],
  })).id);
  /** The background taken with every line: STR, Lute, and Drum and Horn. */
  const taken = async (made: Awaited<ReturnType<typeof setup>>, option: PcCatalogOptionDetail) => {
    const first = await made.read();
    const both = [pick('instruments', drum, horn)];
    const sheet = (await made.save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(option) }, acquire: [{ optionId: option.id, selections: both,
      keys: [`${option.id}:abilityIncrease:fixed.str`, `${option.id}:training:tool.lute`, `${option.id}:training:choice.instruments.tool:drum`, `${option.id}:training:choice.instruments.tool:horn`] }] }, made.owner.token).expect(200)).body as PcSheet;
    expect(sheet.build.training.tools).toEqual(['Lute', 'Drum', 'Horn']);
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'grant.lute=tool:lute']);
    return { str: first.entity.abilityScores.str, sheet };
  };
  /** A save of the same background with its marks and answers cleared: the scores and tools it keeps. */
  const cleared = (made: Awaited<ReturnType<typeof setup>>, sheet: PcSheet, tools: string[], str = sheet.entity.abilityScores.str) => made.save({
    expectedRevision: sheet.revisions.build,
    build: { ...sheet.build, background: { ...sheet.build.background!, applied: [], choices: [] }, training: { ...sheet.build.training, tools } },
    entity: { abilityScores: { ...sheet.entity.abilityScores, str } },
  }, made.owner.token).expect(200);
  const clear = async (made: Awaited<ReturnType<typeof setup>>, option: PcCatalogOptionDetail) => {
    const sheet = await made.read();
    const removal = resolveChangePlan(sheet, { kind: 'background' }, new Map([[option.id, option]]));
    await made.save({ expectedRevision: sheet.revisions.build, build: removal.build, entity: removal.entity }, made.owner.token).expect(200);
    return made.read();
  };

  test('02-R19 sequence 1: a released Lute is declined; resends keep that, and a Lute set by hand later stays when the background goes', async () => {
    const made = await setup();
    const option = await minstrel(made);
    const { sheet } = await taken(made, option);
    // Scores unchanged, Lute given up: the increase and both picks stay, the Lute is declined.
    await cleared(made, sheet, ['Drum', 'Horn']);
    const released = await made.read();
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'prior.training:tool.lute']);
    expect(released.build.background?.choices).toEqual([pick('instruments', drum, horn)]);
    expect(released.build.training.tools).toEqual(['Drum', 'Horn']);
    const plan = resolveAcquirePlan(option, { build: released.build, entity: released.entity, characterLevel: 1, selections: released.build.background?.choices ?? [] }).lines;
    expect(plan.find(line => line.key === `${option.id}:training:tool.lute`)?.alreadyPresent).toBeFalsy();

    // An unchanged resend and another cleared-marks resend change nothing.
    await made.save({ expectedRevision: released.revisions.build, build: released.build }, made.owner.token).expect(200);
    await cleared(made, await made.read(), ['Drum', 'Horn']);
    const resent = await made.read();
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'prior.training:tool.lute']);
    expect(resent.build.background?.choices).toEqual([pick('instruments', drum, horn)]);

    // Lute by hand, then a reload and the background cleared: the Lute stays, the background's picks go.
    await made.save({ expectedRevision: resent.revisions.build, build: { ...resent.build, training: { ...resent.build.training, tools: ['Drum', 'Horn', 'Lute'] } } }, made.owner.token).expect(200);
    expect((await made.read()).build.training.tools).toEqual(['Drum', 'Horn', 'Lute']);
    const after = await clear(made, option);
    expect(after.build.background).toBeUndefined();
    expect(after.build.training.tools).toEqual(['Lute']);
  });

  test('02-R19 sequence 2: releasing STR and Drum reopens only the Drum pick; Lute keeps its grant and Horn its answer, and a Drum set by hand later stays', async () => {
    const made = await setup();
    const option = await minstrel(made);
    const { str, sheet } = await taken(made, option);
    await cleared(made, sheet, ['Lute', 'Horn'], str);
    const released = await made.read();
    expect(released.entity.abilityScores.str).toBe(str);
    expect((await made.stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
    expect(released.build.background?.choices).toEqual([pick('instruments', horn)]);
    expect(released.build.training.tools).toEqual(['Lute', 'Horn']);
    // One slot is open again, and the substitute stays closed.
    const plan = resolveAcquirePlan(option, { build: released.build, entity: released.entity, characterLevel: 1,
      selections: [pick('instruments', horn, drum), pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines;
    expect(plan.filter(line => line.apply && !line.alreadyPresent).map(line => line.key))
      .toEqual([`${option.id}:abilityIncrease:fixed.str`, `${option.id}:training:choice.instruments.tool:drum`]);

    await made.save({ expectedRevision: released.revisions.build, build: { ...released.build, training: { ...released.build.training, tools: ['Lute', 'Horn', 'Drum'] } } }, made.owner.token).expect(200);
    const manual = await made.read();
    expect(manual.build.training.tools).toEqual(['Lute', 'Horn', 'Drum']);
    expect(manual.build.background?.choices).toEqual([pick('instruments', horn)]);
    const after = await clear(made, option);
    expect(after.build.training.tools).toEqual(['Drum']);
  });

  test('02-R19: training released from a background and acquired again is the background\'s again and goes with it', async () => {
    const made = await setup();
    const option = await minstrel(made);
    const { sheet } = await taken(made, option);
    await cleared(made, sheet, ['Horn']);
    const released = await made.read();
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'prior.training:tool.lute']);
    expect(released.build.background?.choices).toEqual([pick('instruments', horn)]);

    const again = [pick('instruments', horn, drum)];
    await made.save({ expectedRevision: released.revisions.build, build: released.build, acquire: [{ optionId: option.id, selections: again,
      keys: [`${option.id}:training:tool.lute`, `${option.id}:training:choice.instruments.tool:drum`] }] }, made.owner.token).expect(200);
    const reacquired = await made.read();
    expect(reacquired.build.training.tools).toEqual(['Horn', 'Lute', 'Drum']);
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'grant.lute=tool:lute']);
    expect(reacquired.build.background?.choices).toEqual(again);
    expect((await clear(made, option)).build.training.tools).toEqual([]);
  });
});

describe('a partial background retake judges each contribution (Q39, 02-R20–R22)', () => {
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  const [drum, arcana] = [{ key: 'tool:drum', label: 'Drum' }, { key: 'skill:arcana', label: 'Arcana' }];
  const note = 'choice.story.Raised by bards';
  type Made = Awaited<ReturnType<typeof setup>>;
  /** Busker: +2 STR, a fixed Lute, one typed instrument, a Drum or Arcana pick at Expertise, and a free note. */
  const busker = async ({ create, detail }: Made) => detail((await create({ kind: 'background', name: 'Busker', description: 'Plays for coin.',
    metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }], proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
    choices: [
      { key: 'other', label: 'One instrument', kind: 'manual', text: 'Any instrument.', training: { kind: 'tool', count: 1 } },
      { key: 'expert', label: 'A craft at Expertise', kind: 'proficiency', count: 1, values: [
        { value: 'tool:drum', label: 'Drum', category: 'tool', rank: 'expertise' }, { value: 'skill:arcana', label: 'Arcana', category: 'skill', rank: 'expertise' },
      ] },
      { key: 'story', label: 'Your story', kind: 'manual', text: 'Where you learned.' },
    ],
  })).id);
  /** A second source of Arcana and Drum. */
  const loreborn = async ({ create, detail }: Made) => detail((await create({ kind: 'species', name: 'Loreborn', description: 'Remembers.',
    metadata: { proficiencies: [{ kind: 'skill', value: 'arcana', label: 'Arcana' }, { kind: 'tool', value: 'drum', label: 'Drum' }] } })).id);
  const acquire = async (made: Made, option: PcCatalogOptionDetail, sheet: PcSheet, build: PcBuild, selections: PcFeatureChoice[] = []) => {
    const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, selections, keys }] }, made.owner.token).expect(200);
    return made.read();
  };
  /** The background taken with STR, Lute, the note, and either the typed instrument or the `expert` pick. */
  const take = (made: Made, option: PcCatalogOptionDetail, sheet: PcSheet, { typed, expert }: { typed?: string; expert?: { key: string; label: string } }) =>
    acquire(made, option, sheet, { ...sheet.build, background: { ...pcBuildOrigin(option), applied: [note, ...typed ? [`choice.other.${typed}`] : []] } },
      expert ? [pick('expert', expert)] : []);
  /** The same background sent with its marks, answers and tool Expertise cleared, scores unchanged: what it keeps. */
  const cleared = async (made: Made, sheet: PcSheet, kept: Partial<PcBuild>) => {
    const build: PcBuild = { ...sheet.build, background: { ...sheet.build.background!, applied: [], choices: [] }, ...kept };
    if (!('toolExpertise' in kept)) delete build.toolExpertise;
    await made.save({ expectedRevision: sheet.revisions.build, build, entity: { abilityScores: sheet.entity.abilityScores } }, made.owner.token).expect(200);
    return made.read();
  };
  const edit = async (made: Made, sheet: PcSheet, patch: Partial<PcBuild>) => {
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, ...patch } }, made.owner.token).expect(200);
    return made.read();
  };
  const clear = async (made: Made, ref: 'background' | 'species', ...options: PcCatalogOptionDetail[]) => {
    const sheet = await made.read();
    const removal = resolveChangePlan(sheet, { kind: ref }, new Map(options.map(option => [option.id, option])));
    await made.save({ expectedRevision: sheet.revisions.build, build: removal.build, entity: removal.entity }, made.owner.token).expect(200);
    return made.read();
  };
  const marks = async (made: Made) => [...(await made.stored())?.build.background?.applied ?? []].sort();
  const tools = (sheet: PcSheet) => [...sheet.build.training.tools].sort();
  const expertOpen = (option: PcCatalogOptionDetail, sheet: PcSheet) => resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 1 })
    .lines.some(line => line.key === `${option.id}:training:choice.expert` && line.unticked === 'choice');

  test('a background that shared Lute can relinquish it after the first owner leaves, without claiming a later manual Lute', async () => {
    const made = await setup();
    const first = await made.detail((await made.create({ kind: 'species', name: 'Songbird', description: 'Plays.',
      metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'instrument' }] } })).id);
    const option = await busker(made);
    const blank = await made.read();
    const trained = await acquire(made, first, blank, { ...blank.build, species: pcBuildOrigin(first) });
    const both = await take(made, option, trained, { expert: drum });
    expect(tools(both)).toEqual(['Drum', 'Lute']);
    expect(await marks(made)).toContain('share.lute=tool:lute');
    const last = await clear(made, 'species', first, option);
    expect(tools(last)).toEqual(['Drum', 'Lute']);

    const released = await cleared(made, last, { training: { ...last.build.training, tools: ['Drum'] }, toolExpertise: ['Drum'] });
    expect(await marks(made)).toEqual([note, 'fixed.str', 'prior.training:tool.lute']);
    expect(released.build.background?.choices).toEqual(both.build.background?.choices);
    expect(released.build.toolExpertise).toEqual(['Drum']);
    expect(tools(released)).toEqual(['Drum']);
    const manual = await edit(made, released, { training: { ...released.build.training, tools: ['Drum', 'Lute'] } });
    expect(tools(manual)).toEqual(['Drum', 'Lute']);
    const after = await clear(made, 'background', option);
    expect(tools(after)).toEqual(['Lute']);
    expect(after.build.toolExpertise).toBeUndefined();
    expect(after.entity.abilityScores).toEqual(blank.entity.abilityScores);
  });

  test('02-R20: a released typed instrument leaves its answer mark and reopens it, the note stays, and a Drum set by hand later stays', async () => {
    const made = await setup();
    const option = await busker(made);
    const taken = await take(made, option, await made.read(), { typed: 'Drum' });
    expect(tools(taken)).toEqual(['Drum', 'Lute']);
    expect(await marks(made)).toEqual(['choice.other.Drum', note, 'fixed.str', 'grant.lute=tool:lute']);

    const released = await cleared(made, taken, { training: { ...taken.build.training, tools: ['Lute'] } });
    expect(tools(released)).toEqual(['Lute']);
    // No answer and no decline: the typed choice is open again, and the note and the retained grants stay.
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    // Unchanged and cleared-marks resends change nothing.
    await made.save({ expectedRevision: released.revisions.build, build: released.build }, made.owner.token).expect(200);
    const resent = await cleared(made, await made.read(), {});
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);

    const manual = await edit(made, resent, { training: { ...resent.build.training, tools: ['Lute', 'Drum'] } });
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    expect(manual.build.background?.applied ?? []).not.toContain('choice.other.Drum');
    expect(tools(await clear(made, 'background', option))).toEqual(['Drum']);
  });

  test('02-R21: with Drum held before, giving up only the Drum Expertise reopens the pick, and Expertise restored by hand survives removal', async () => {
    const made = await setup();
    const option = await busker(made);
    const blank = await made.read();
    const own = await edit(made, blank, { training: { ...blank.build.training, tools: ['Drum'] } });
    const taken = await take(made, option, own, { expert: drum });
    expect(taken.build.toolExpertise).toEqual(['Drum']);
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute', 'prior.training:choice.expert.tool:drum']);

    const released = await cleared(made, taken, {});
    expect(tools(released)).toEqual(['Drum', 'Lute']);
    expect(released.build.toolExpertise).toBeUndefined();
    expect(released.build.background?.choices).toEqual([]);
    // The Drum is the character's own: no decline, no claim.
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    expect(expertOpen(option, released)).toBe(true);

    const manual = await edit(made, released, { toolExpertise: ['Drum'] });
    expect(manual.build.toolExpertise).toEqual(['Drum']);
    const after = await clear(made, 'background', option);
    expect(tools(after)).toEqual(['Drum']);
    expect(after.build.toolExpertise).toEqual(['Drum']);
  });

  test('02-R21: a Drum the pick gave, kept without its Expertise, stays the background\'s claim and goes with it', async () => {
    const made = await setup();
    const option = await busker(made);
    const taken = await take(made, option, await made.read(), { expert: drum });
    expect(tools(taken)).toEqual(['Drum', 'Lute']);
    const released = await cleared(made, taken, {});
    expect(released.build.background?.choices).toEqual([]);
    expect(await marks(made)).toEqual([note, 'claim.tool:drum', 'fixed.str', 'grant.lute=tool:lute']);
    expect(expertOpen(option, released)).toBe(true);
    expect(tools(await clear(made, 'background', option))).toEqual([]);
  });

  test('02-R22: an Arcana the pick gave, kept at proficient, is released with the background; held before, it stays', async () => {
    for (const before of [false, true]) {
      const made = await setup();
      const option = await busker(made);
      const blank = await made.read();
      const start = before ? await edit(made, blank, { skills: { arcana: { rank: 'proficient' } } }) : blank;
      const taken = await take(made, option, start, { expert: arcana });
      expect(taken.build.skills.arcana?.rank).toBe('expertise');

      const released = await cleared(made, taken, { skills: { ...taken.build.skills, arcana: { rank: 'proficient' } } });
      expect(released.build.skills.arcana?.rank).toBe('proficient');
      expect(released.build.background?.choices).toEqual([]);
      expect(await marks(made)).toEqual([note, ...before ? [] : ['claim.skill:arcana'], 'fixed.str', 'grant.lute=tool:lute']);
      expect(expertOpen(option, released)).toBe(true);
      // An unchanged resend keeps the claim.
      await made.save({ expectedRevision: released.revisions.build, build: released.build }, made.owner.token).expect(200);
      expect(await marks(made)).toEqual([note, ...before ? [] : ['claim.skill:arcana'], 'fixed.str', 'grant.lute=tool:lute']);

      const after = await clear(made, 'background', option);
      expect(after.build.skills.arcana?.rank ?? 'none').toBe(before ? 'proficient' : 'none');
    }
  });

  test('02-R22: a second source keeps the Arcana and Drum the background still claims; each goes with its last owner', async () => {
    const made = await setup();
    const [option, species] = [await busker(made), await loreborn(made)];
    const arcaneTaken = await take(made, option, await made.read(), { expert: arcana });
    const released = await cleared(made, arcaneTaken, { skills: { ...arcaneTaken.build.skills, arcana: { rank: 'proficient' } } });
    expect(await marks(made)).toEqual([note, 'claim.skill:arcana', 'fixed.str', 'grant.lute=tool:lute']);
    // Loreborn adds Drum and finds Arcana claimed by the background: both are its own too.
    const both = await acquire(made, species, released, { ...released.build, species: pcBuildOrigin(species) });
    expect(both.build.species?.applied ?? []).toEqual([]);
    expect(tools(both)).toEqual(['Drum', 'Lute']);

    const withoutBackground = await clear(made, 'background', option, species);
    expect(withoutBackground.build.skills.arcana?.rank).toBe('proficient');
    expect(tools(withoutBackground)).toEqual(['Drum']);
    const withoutSpecies = await clear(made, 'species', species);
    expect(withoutSpecies.build.skills.arcana?.rank ?? 'none').toBe('none');
    expect(tools(withoutSpecies)).toEqual([]);
  });

  test('02-R22: the pick taken anew owns its Arcana again, without the claim, and goes with the background', async () => {
    const made = await setup();
    const option = await busker(made);
    const taken = await take(made, option, await made.read(), { expert: arcana });
    const released = await cleared(made, taken, { skills: { ...taken.build.skills, arcana: { rank: 'proficient' } } });
    expect(await marks(made)).toContain('claim.skill:arcana');

    const again = await acquire(made, option, released, released.build, [pick('expert', arcana)]);
    expect(again.build.skills.arcana?.rank).toBe('expertise');
    expect(again.build.background?.choices).toEqual([pick('expert', arcana)]);
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    expect((await clear(made, 'background', option)).build.skills.arcana?.rank ?? 'none').toBe('none');
  });
});

describe('a class\'s answers live on the class (10cut-A2)', () => {
  test('a class feature that makes the class its spell source copies none of them: a player reads no hidden pick through it, and saving the read back keeps the class\'s answer', async () => {
    const { owner, save, read, stored, create, detail, hide, createSpell } = await setup();
    await createSpell('Rune Veil');
    const boon = await create({ kind: 'feat', name: 'Starlit Boon', description: 'A boon.' });
    const veil = await detail((await create({
      kind: 'classFeature', name: 'Veil Rune', description: 'Learn a veil.', level: 1,
      metadata: { spellSuggestions: [{ name: 'Rune Veil', source: 'ironvale', mode: 'known' }] },
    })).id);
    const option = await detail((await create({
      kind: 'class', name: 'Boonguard', description: 'Guards boons.', metadata: classRules,
      choices: [{ key: 'boon', label: 'Boon', kind: 'feat', count: 1, filter: { families: [] } }],
    })).id);
    const ticked = (lines: ReturnType<typeof resolveAcquirePlan>['lines']) => lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);

    // The class taken with its boon answered and its own spell source left unticked, as a review of an update may leave it.
    const first = await read();
    const build: PcBuild = { ...first.build, startingClassId: ID, levels: [{ level: 1, classId: ID, spells: [] }], classes: [{ id: ID, origin: { name: option.name, catalogId: option.id, choices: [] }, level: 1, hitDie: 12 }] };
    const selections = [{ key: 'boon', selections: [{ key: `new-${boon.id}`, label: boon.name, catalogId: boon.id }] }];
    const classKeys = ticked(resolveAcquirePlan(option, { build, entity: first.entity, classId: ID, characterLevel: 1, selections }).lines)
      .filter(key => key !== `${option.id}:spellSource:class`);
    const classed = (await save({ expectedRevision: first.revisions.build, build, acquire: [{ optionId: option.id, classId: ID, classLevel: 1, selections, keys: classKeys }] }).expect(200)).body as PcSheet;
    expect(classed.build.spellSources).toEqual([]);
    expect(classed.build.classes[0].origin.choices).toEqual([{ key: 'boon', selections: [expect.objectContaining({ catalogId: boon.id })] }]);

    // A class feature with a spell, following the class: its spell makes the class's source.
    const featureKeys = ticked(resolveAcquirePlan(veil, { build: classed.build, entity: classed.entity, classId: ID, characterLevel: 1 }).lines);
    const withVeil = (await save({ expectedRevision: classed.revisions.build, build: classed.build, acquire: [{ optionId: veil.id, classId: ID, keys: featureKeys }] }).expect(200)).body as PcSheet;
    expect(withVeil.build.spellSources).toEqual([expect.objectContaining({ classId: ID, origin: expect.objectContaining({ catalogId: option.id }) })]);
    expect(withVeil.build.spellSources[0].origin).not.toHaveProperty('choices');

    await hide(boon.id);
    const seen = await read(owner.token);
    expect(seen.build.classes[0].origin.choices).toEqual([{ key: 'boon', selections: [expect.objectContaining({ label: boon.name })] }]);
    expect(catalogIds(seen.build)).not.toContain(boon.id);

    await save({ expectedRevision: seen.revisions.build, build: seen.build }, owner.token).expect(200);
    expect((await stored())?.build.classes[0].origin.choices).toEqual([{ key: 'boon', selections: [expect.objectContaining({ catalogId: boon.id })] }]);
  });
});

describe('catalog changes after an option was acquired', () => {
  test('an edited class reads as changed until a refresh updates its rules, and a deleted one as removed on a sheet that still renders', async () => {
    const { command, read, edit, remove, acquired } = await setup();
    const { option, sheet } = await acquired();
    const ref = `class:${ID}` as const;
    expect(new Set(Object.values(sheet.catalogStates ?? {}))).toEqual(new Set(['current']));

    await edit(option.id, { metadata: { ...classRules, spellcasting: { ...classRules.spellcasting, progression: 'full' },
      resources: [{ ...classRules.resources[0], capacity: { kind: 'formula', by: 'classLevel', factor: 3 } }] } });
    const changed = await read();
    expect(changed.catalogStates?.[ref]).toBe('changed');
    expect(changed.calculated).toEqual(sheet.calculated);

    const refresh = { kind: 'refreshOrigin', originRef: ref, expected: { build: 1 } };
    const stale = (await command({ ...refresh, expected: { build: 0 } }).expect(409)).body as PcSheetConflict;
    expect(stale).toMatchObject({ reason: 'stale', domain: 'build', sheet: { revisions: { build: 1 } } });
    const refreshed = (await command(refresh).expect(200)).body as PcSheet;
    expect(refreshed.revisions.build).toBe(2);
    expect(new Set(Object.values(refreshed.catalogStates ?? {}))).toEqual(new Set(['current']));
    expect(refreshed.calculated.effectiveCasterLevel).toBe(3);
    expect(refreshed.calculated.pools.find(pool => pool.label === 'Rune Charges')?.capacity).toBe(9);

    await remove(option.id);
    const removed = await read();
    expect(removed.catalogStates?.[ref]).toBe('removed');
    // A deleted option's links are left out of the sheet, its numbers are not.
    const numbers = ({ calculated }: PcSheet) => [calculated.saves, calculated.effectiveCasterLevel, calculated.pools.map(({ label, capacity, current }) => [label, capacity, current])];
    expect(numbers(removed)).toEqual(numbers(refreshed));
    await command({ ...refresh, expected: { build: 2 } }).expect(409);
    expect((await read()).revisions.build).toBe(2);
  });

  test('a refreshed feature keeps custom text and fitting answers, and reports the answers it dropped', async () => {
    const { save, command, read, create, edit } = await setup();
    const value = (name: string) => ({ value: name, label: name });
    const choice = (key: string, ...names: string[]) => ({ key, label: key, kind: 'skill' as const, count: 1, values: names.map(value) });
    const feat = await create({ kind: 'feat', name: 'Adept', description: 'Old text.', choices: [choice('first', 'arcana', 'history'), choice('second', 'nature', 'history')] });
    const answers = [{ key: 'first', selections: [{ key: 'arcana', label: 'arcana' }] }, { key: 'second', selections: [{ key: 'nature', label: 'nature' }] }];
    const { build } = await read();
    const held = (await save({ expectedRevision: 0, build, acquire: [{ optionId: feat.id, selections: answers, keys: [`${feat.id}:feature:${feat.id}`] }] }).expect(200)).body as PcSheet;
    await save({ expectedRevision: 1, build: { ...held.build, features: held.build.features.map(feature =>
      ({ ...feature, paragraphs: ['Our text.'], sourceParagraphs: feature.paragraphs })) } }).expect(200);

    await edit(feat.id, { sections: [{ text: 'New text.' }], choices: [choice('first', 'arcana'), choice('second', 'history')] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${held.build.features[0].id}`, expected: { build: 2 } }).expect(200)).body as PcSheet;
    expect(refreshed.build.features[0]).toMatchObject({ paragraphs: ['Our text.'], sourceParagraphs: ['New text.'], choices: [answers[0]] });
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.second' })]);
    expect(await read()).not.toHaveProperty('refreshIssues');
  });

  test('a hidden option never shows players that it changed and cannot be refreshed, and an origin without a revision is current', async () => {
    const { id, gm, command, read, edit, hide, acquired } = await setup();
    const { option } = await acquired();
    const ref = `class:${ID}` as const;
    await edit(option.id, { name: 'Runewarden' });
    await hide(option.id);
    const player = await read();
    expect(player.catalogStates?.[ref]).toBe('current');
    expect(player.build.classes[0].origin).toEqual({ name: 'Runeguard', book: 'homebrew', choices: [] });
    expect((await read(gm.token)).catalogStates?.[ref]).toBe('changed');
    await command({ kind: 'refreshOrigin', originRef: ref, expected: { build: 1 } }).expect(409);

    await hide(option.id, false);
    await dnd5ePool.execute("UPDATE dnd5e.pc_sheets SET build = JSON_REMOVE(build, '$.classes[0].origin.catalogRevision') WHERE entity_id = ?", [id]);
    expect((await read()).catalogStates?.[ref]).toBe('current');
  });
});

describe('P8-speed R1: walking speed marks on first link, lineage creation, manual raise and hidden links', () => {
  test('first species link at equal speed without acquire marks walk, survives manual raise, and keeps unchanged hidden links intact', async () => {
    const { save, read, stored, create, hide, owner } = await setup();
    const dragonborn = await create({
      kind: 'species', name: 'Dragonborn', description: 'Draconic ancestry.',
      metadata: { speeds: { walk: 30 }, abilityIncreases: [{ ability: 'str', amount: 2 }] },
    });
    const initial = await read();
    expect(initial.entity.speeds.walk).toBe(30);

    // First species link at equal speed with no acquire request at all.
    const linked = (await save({
      expectedRevision: initial.revisions.build,
      build: { ...initial.build, species: pcBuildOrigin(dragonborn) },
    }).expect(200)).body as PcSheet;
    expect(linked.entity.speeds.walk).toBe(30);
    expect((await stored())?.build.species?.applied).toEqual(['speed.walk.30']);

    // Later manual increase to 40 keeps the mark and offers no walk decision.
    const raised = (await save({
      expectedRevision: linked.revisions.build,
      build: linked.build,
      entity: { speeds: { ...linked.entity.speeds, walk: 40 } },
    }).expect(200)).body as PcSheet;
    expect(raised.entity.speeds.walk).toBe(40);
    expect((await stored())?.build.species?.applied).toEqual(['speed.walk.30']);
    const walkAfterRaise = resolveAcquirePlan(dragonborn, { build: raised.build, entity: raised.entity, characterLevel: 1 })
      .lines.find(line => line.kind === 'speed');
    expect(walkAfterRaise?.alreadyPresent).toBe(true);

    // Unchanged hidden species link survives a player save without losing its stored link or mark.
    await hide(dragonborn.id);
    const seen = await read(owner.token);
    expect(seen.build.species).not.toHaveProperty('catalogId');
    expect(seen.build.species).not.toHaveProperty('applied');
    await save({ expectedRevision: seen.revisions.build, build: seen.build, entity: { speeds: { ...seen.entity.speeds, walk: 45 } } }, owner.token).expect(200);
    expect((await stored())?.build.species).toMatchObject({ catalogId: dragonborn.id, applied: ['speed.walk.30'] });
  });

  test('new equal lineage feature records its walk mark both on direct build link and via acquire, and preserves hidden links', async () => {
    const { save, read, stored, create, hide, owner } = await setup();
    const woodElf = await create({
      kind: 'lineage', name: 'Wood Elf', description: 'Fleet of foot.',
      metadata: { speeds: { walk: 35 } },
    });
    const swiftElf = await create({
      kind: 'lineage', name: 'Swift Elf', description: 'Also fleet of foot.',
      metadata: { speeds: { walk: 35 } },
    });

    // Raise walk speed to 35 first, then add Wood Elf directly in build.features without acquire.
    const start = await read();
    const at35 = (await save({
      expectedRevision: start.revisions.build,
      build: start.build,
      entity: { speeds: { ...start.entity.speeds, walk: 35 } },
    }).expect(200)).body as PcSheet;

    const directId = 'feature-wood-elf' as PcSheet['build']['features'][number]['id'];
    const direct = (await save({
      expectedRevision: at35.revisions.build,
      build: {
        ...at35.build,
        features: [{ id: directId, name: woodElf.name, source: { name: woodElf.name, catalogId: woodElf.id }, category: 'species', choices: [], paragraphs: [] }],
      },
    }).expect(200)).body as PcSheet;
    expect((await stored())?.build.features.find(feature => feature.id === directId)?.source.applied).toEqual(['speed.walk.35']);

    // Add Swift Elf via acquire with only its feature line (walk 35 is already present).
    const acquired = (await save({
      expectedRevision: direct.revisions.build,
      build: direct.build,
      acquire: [{ optionId: swiftElf.id, keys: [`${swiftElf.id}:feature:${swiftElf.id}`] }],
    }).expect(200)).body as PcSheet;
    const swiftFeature = (await stored())?.build.features.find(feature => feature.source.catalogId === swiftElf.id);
    expect(swiftFeature?.source.applied).toEqual(['speed.walk.35']);

    // Later manual increase to 45 leaves neither lineage offering walk 35.
    const raised = (await save({
      expectedRevision: acquired.revisions.build,
      build: acquired.build,
      entity: { speeds: { ...acquired.entity.speeds, walk: 45 } },
    }).expect(200)).body as PcSheet;
    expect(resolveAcquirePlan(woodElf, { build: raised.build, entity: raised.entity, featureId: directId, characterLevel: 1 })
      .lines.find(line => line.kind === 'speed')?.alreadyPresent).toBe(true);
    expect(resolveAcquirePlan(swiftElf, { build: raised.build, entity: raised.entity, featureId: swiftFeature!.id, characterLevel: 1 })
      .lines.find(line => line.kind === 'speed')?.alreadyPresent).toBe(true);

    // Unchanged hidden lineage feature survives a player save with its stored link and mark intact.
    await hide(woodElf.id);
    const seen = await read(owner.token);
    expect(seen.build.features.find(feature => feature.id === directId)?.source).not.toHaveProperty('catalogId');
    await save({ expectedRevision: seen.revisions.build, build: seen.build, entity: { speeds: { ...seen.entity.speeds, walk: 50 } } }, owner.token).expect(200);
    expect((await stored())?.build.features.find(feature => feature.id === directId)?.source).toMatchObject({ catalogId: woodElf.id, applied: ['speed.walk.35'] });
  });

  test('differing first species or lineage speed is not marked until acquired, and acquiring sets and marks it', async () => {
    const { save, read, stored, create } = await setup();
    const dwarf = await create({ kind: 'species', name: 'Dwarf', description: 'Stout.', metadata: { speeds: { walk: 25 } } });
    const woodElf = await create({ kind: 'lineage', name: 'Wood Elf', description: 'Fleet.', metadata: { speeds: { walk: 35 } } });

    const start = await read();
    // Link 25 ft. species on a 30 ft. character without acquire: stays 30 and unmarked.
    const linked = (await save({
      expectedRevision: start.revisions.build,
      build: { ...start.build, species: pcBuildOrigin(dwarf) },
    }).expect(200)).body as PcSheet;
    expect(linked.entity.speeds.walk).toBe(30);
    expect((await stored())?.build.species?.applied).toBeUndefined();
    expect(resolveAcquirePlan(dwarf, { build: linked.build, entity: linked.entity, characterLevel: 1 })
      .lines.find(line => line.kind === 'speed')?.alreadyPresent).toBeUndefined();

    // Acquire the species walk speed: sets 25 and marks it.
    const acquiredSpecies = (await save({
      expectedRevision: linked.revisions.build,
      build: linked.build,
      acquire: [{ optionId: dwarf.id, keys: [`${dwarf.id}:speed:walk`] }],
    }).expect(200)).body as PcSheet;
    expect(acquiredSpecies.entity.speeds.walk).toBe(25);
    expect((await stored())?.build.species?.applied).toEqual(['speed.walk.25']);

    // Add 35 ft. lineage on the 25 ft. character without acquiring walk: stays 25 and unmarked.
    const lineageLinked = (await save({
      expectedRevision: acquiredSpecies.revisions.build,
      build: acquiredSpecies.build,
      acquire: [{ optionId: woodElf.id, keys: [`${woodElf.id}:feature:${woodElf.id}`] }],
    }).expect(200)).body as PcSheet;
    const lineageFeature = (await stored())?.build.features.find(feature => feature.source.catalogId === woodElf.id);
    expect(lineageLinked.entity.speeds.walk).toBe(25);
    expect(lineageFeature?.source.applied).toBeUndefined();
    expect(resolveAcquirePlan(woodElf, { build: lineageLinked.build, entity: lineageLinked.entity, featureId: lineageFeature!.id, characterLevel: 1 })
      .lines.find(line => line.kind === 'speed')?.alreadyPresent).toBeUndefined();

    // Acquire the lineage walk speed: sets 35 and marks it without disturbing species mark.
    const acquiredLineage = (await save({
      expectedRevision: lineageLinked.revisions.build,
      build: lineageLinked.build,
      acquire: [{ optionId: woodElf.id, featureId: lineageFeature!.id, keys: [`${woodElf.id}:speed:walk`] }],
    }).expect(200)).body as PcSheet;
    expect(acquiredLineage.entity.speeds.walk).toBe(35);
    expect((await stored())?.build.species?.applied).toEqual(['speed.walk.25']);
    expect((await stored())?.build.features.find(feature => feature.id === lineageFeature!.id)?.source.applied).toEqual(['speed.walk.35']);
  });
});

describe('one ability award per feat and owner', () => {
  const values = ['str', 'dex', 'con', 'wis'].map(value => ({ value, label: value.toUpperCase() }));
  const boost = (keys: string[], distribution?: number[]): PcFeatureChoice => ({
    key: 'boost', ...(distribution ? { distribution } : {}),
    selections: keys.map((key, i) => ({ key, label: key, ...(distribution ? { weight: distribution[i] } : {}) })),
  });
  const linked = (linkedSave: 'untrained' | 'any'): PcCatalogCreateInput => ({
    kind: 'feat', name: 'Resilient', description: 'One increase and its save.',
    choices: [{ key: 'boost', kind: 'ability', label: 'Increase', count: 1, amount: 1, ceiling: 20, linkedSave, values }],
  });
  const scores = { str: 10, dex: 10, con: 10, int: 10, wis: 13, cha: 10 };
  const id = 'feature-feat-at-level-4' as PcFeatureId;
  const feat = (option: PcCatalogOptionDetail, choices: PcFeatureChoice[] = []): PcBuild['features'][number] => ({
    id, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices, paragraphs: [],
  });

  test('ASI admits each distribution separately and rejects combined, unticked, partial and over-cap answers without a write', async () => {
    const { create, read, save, owner } = await setup();
    const asi = await create({ kind: 'feat', name: 'Ability Score Improvement', description: 'Two points.',
      choices: [{ key: 'boost', label: 'Increase', kind: 'weightedAbility', distributions: [[2], [1, 1]], values, ceiling: 20 }] });
    const first = await read();
    const key = (ability: string) => `${asi.id}:abilityIncrease:choice.boost.${ability}`;
    const take = (sheet: PcSheet, answer: PcFeatureChoice, keys: string[], str = 10) => save({
      expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [feat(asi)] }, entity: { abilityScores: { ...scores, str } },
      acquire: [{ optionId: asi.id, featureId: id, selections: [answer], keys }],
    }, owner.token);
    const single = boost(['str'], [2]);
    const split = boost(['dex', 'con'], [1, 1]);
    await take(first, boost(['str', 'dex', 'con'], [2, 1, 1]), []).expect(400);
    await take(first, single, [key('str')], 19).expect(400);
    await take(first, single, [], 19).expect(400);
    await take(first, split, [key('dex')]).expect(400);
    await take(first, boost(['dex', 'dex'], [1, 1]), [key('dex')]).expect(400);
    await save({ expectedRevision: 0, build: first.build, acquire: [
      { optionId: asi.id, selections: [single], keys: [`${asi.id}:feature:${asi.id}`, key('str')] },
      { optionId: asi.id, selections: [split], keys: [key('dex'), key('con')] },
    ] }, owner.token).expect(400);
    expect(await read()).toEqual(first);
    await take(first, single, [key('str')]).expect(200);
    const taken = await read();
    expect(taken.entity.abilityScores).toEqual({ ...scores, str: 12 });
    await save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [{
      optionId: asi.id, featureId: id, selections: [split], keys: [key('dex'), key('con')],
    }] }, owner.token).expect(200);
    const changed = await read();
    expect(changed.entity.abilityScores).toEqual({ ...scores, dex: 11, con: 11 });
    expect(changed.build.features[0].choices[0].distribution).toEqual([1, 1]);
    await save({ expectedRevision: changed.revisions.build, build: { ...changed.build, features: [] },
      entity: { abilityScores: { ...changed.entity.abilityScores, cha: 9 } } }, owner.token).expect(200);
    expect((await read()).entity.abilityScores).toEqual({ ...scores, cha: 9 });
  });

  test('Resilient rejects a split, a missing half, and ineligible carried answers even with no tick or acquisition', async () => {
    const { create, read, save, owner } = await setup();
    const option = await create(linked('untrained'));
    const first = await read();
    const keys = [`${option.id}:abilityIncrease:choice.boost.wis`, `${option.id}:save:choice.boost.wis`];
    const build = { ...first.build, features: [feat(option, [boost(['wis'])])] };
    const send = (build: PcBuild, keys?: string[]) => save({ expectedRevision: 0, build, entity: { abilityScores: scores },
      ...(keys && { acquire: [{ optionId: option.id, featureId: id, keys }] }) }, owner.token);
    await send(build, [keys[0], `${option.id}:save:choice.boost.str`]).expect(400);
    await send(build, [keys[0]]).expect(400);
    await send(build, [keys[1]]).expect(400);
    const trained: PcBuild = { ...build, saves: { wis: { rank: 'proficient' } } };
    await send(trained, keys).expect(400);
    await send(trained, []).expect(400);
    await send(trained).expect(400);
    expect(await read()).toEqual(first);
    await send({ ...build, saves: { dex: { rank: 'proficient' } } }, keys).expect(200);
    const taken = await read();
    expect(taken.entity.abilityScores).toEqual({ ...scores, wis: 14 });
    expect(taken.build.saves.wis?.rank).toBe('proficient');
    expect(taken.build.training.tools ?? []).toEqual([]);
    await save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [{ optionId: option.id, featureId: id, keys }] }, owner.token).expect(200);
    const replay = await read();
    expect(replay.entity.abilityScores.wis).toBe(14);
    await save({ expectedRevision: replay.revisions.build, build: { ...replay.build, features: [] } }, owner.token).expect(200);
    const removed = await read();
    expect(removed.entity.abilityScores).toEqual(scores);
    expect(removed.build.saves.wis?.rank).toBe('none');
    expect(removed.build.saves.dex?.rank).toBe('proficient');
  });

  test('PHB Resilient preserves a manual WIS save on replacement and refresh drops only the new grant and point', async () => {
    const { create, edit, command, read, save, owner } = await setup();
    const option = await create(linked('any'));
    const first = await read();
    const request = (ability: string) => ({ optionId: option.id, featureId: id, selections: [boost([ability])],
      keys: [`${option.id}:abilityIncrease:choice.boost.${ability}`, `${option.id}:save:choice.boost.${ability}`] });
    await save({ expectedRevision: 0, build: { ...first.build, features: [feat(option)], saves: { wis: { rank: 'proficient' } } },
      entity: { abilityScores: scores }, acquire: [request('wis')] }, owner.token).expect(200);
    const taken = await read();
    expect(taken.entity.abilityScores.wis).toBe(14);
    expect(taken.build.features[0].source.applied).toContain('prior.save:choice.boost.wis');
    await save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [request('str')] }, owner.token).expect(200);
    const changed = await read();
    expect(changed.entity.abilityScores).toEqual({ ...scores, str: 11 });
    expect(changed.build.saves.wis?.rank).toBe('proficient');
    expect(changed.build.saves.str?.rank).toBe('proficient');
    await edit(option.id, { choices: [] });
    const refresh = await command({ kind: 'refreshOrigin', originRef: `feature:${id}`, expected: { build: changed.revisions.build } }).expect(200);
    expect(refresh.body.refreshIssues).toMatchObject([{ field: 'choices.boost' }]);
    const after = await read();
    expect(after.entity.abilityScores).toEqual(scores);
    expect(after.build.features[0].source.applied ?? []).toEqual([]);
    expect(after.build.saves.str?.rank).toBe('none');
    expect(after.build.saves.wis?.rank).toBe('proficient');
  });

  test('Potent Dragonmark checks the visible mark by ID, including a choice whose source was hidden after preview', async () => {
    const { create, read, save, owner, hide } = await setup();
    const mark = await create({ kind: 'feat', name: 'Mark of Healing', description: 'Healing.', families: ['D'],
      choices: [{ key: 'casting', label: 'Casting', kind: 'ability', context: 'spellcasting', count: 1, values }] });
    const potent = await create({ kind: 'feat', name: 'Potent Dragonmark', description: 'Increase.',
      choices: [{ key: 'dragonmark-ability', kind: 'ability', count: 1, label: 'Increase', values, ceiling: 20 }] });
    const first = await read();
    await save({ expectedRevision: 0, build: { ...first.build, features: [feat(mark, [{ ...boost(['wis']), key: 'casting' }])] },
      entity: { abilityScores: scores } }, owner.token).expect(200);
    const held = await read();
    const take = (key: string) => save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [{ optionId: potent.id, selections: [{ ...boost([key]), key: 'dragonmark-ability' }],
        keys: [`${potent.id}:feature:${potent.id}`, `${potent.id}:abilityIncrease:choice.dragonmark-ability.${key}`] }] }, owner.token);
    await take('str').expect(400);
    await hide(mark.id);
    await take('wis').expect(400);
    await hide(mark.id, false);
    expect((await read()).entity.abilityScores).toEqual(scores);
    await take('wis').expect(200);
    expect((await read()).entity.abilityScores.wis).toBe(14);
  });

  test('Undo of level 4 persists the change plan once and leaves separately held save proficiency', async () => {
    const { create, read, save, owner } = await setup();
    const option = await create(linked('any'));
    const first = await read();
    const build: PcBuild = { ...first.build, startingClassId: ID, classes: [{ id: ID, origin: { name: 'Singer' }, level: 4, hitDie: 8 }],
      levels: [1, 2, 3, 4].map(level => ({ level, classId: ID, spells: [] })), saves: { wis: { rank: 'proficient' } } };
    await save({ expectedRevision: 0, build, entity: { abilityScores: scores } }).expect(200);
    const start = await read();
    await save({ expectedRevision: start.revisions.build, build: { ...start.build, features: [feat(option)] },
      acquire: [{ optionId: option.id, featureId: id, selections: [boost(['wis'])], keys: [`${option.id}:abilityIncrease:choice.boost.wis`] }] }, owner.token).expect(200);
    const taken = await read();
    expect(taken.entity.abilityScores.wis).toBe(14);
    const undo = resolveChangePlan(taken, { kind: 'removeLevels', fromLevel: 4 }, new Map([[option.id, option]]));
    expect(undo.entity.abilityScores.wis).toBe(13);
    await save({ expectedRevision: taken.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.entity.abilityScores.wis).toBe(13);
    expect(after.build.features).toEqual([]);
    expect(after.build.saves.wis?.rank).toBe('proficient');
  });
});

describe('accepted defenses and senses (03)', () => {
  const choice = (...values: string[]) => ({
    kind: 'proficiency' as const, key: 'element', label: 'Energy resistance', count: 2,
    values: values.map(value => ({ category: 'resistances' as const, value: `resistances:${value}`, label: value })),
  });
  const picks = (...values: string[]) => [{ key: 'element', selections: values.map(value => ({ key: `resistances:${value}`, label: 'Forged' })) }];
  const take = (option: PcCatalogOptionDetail, build: PcBuild, selections: PcFeatureChoice[] = [], options?: Map<number, PcCatalogOptionDetail>): PcAcquireRequest => ({
    optionId: option.id, selections,
    keys: resolveAcquirePlan(option, { build, selections, options, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });

  test.each([false, true])('03-R2: Change checks defenses and senses on save when a hidden feature overlaps (%s)', async overlap => {
    const { create, read, save, owner, hide } = await setup();
    const traits = { senses: { darkvision: 60 }, defenses: [{ category: 'resistances' as const, value: 'fire' }] };
    const night = await create({ kind: 'background', name: 'Night watch', description: 'On watch.', metadata: traits });
    const day = await create({ kind: 'background', name: 'Day watch', description: 'On watch.' });
    const gift = await create({ kind: 'feat', name: 'Gift', description: 'Gift.', metadata: overlap ? traits : {} });
    const build = { ...(await read()).build, background: pcBuildOrigin(night) };
    await save({ build, expectedRevision: 0, acquire: [take(night, build), take(gift, build)] }, owner.token).expect(200);
    await hide(gift.id);
    const before = await read();
    expect(before.build.features[0].source).toEqual({ name: 'Gift', book: 'homebrew' });
    expect(before.entity).toMatchObject({ senses: ['darkvision 60 ft.'], resistances: [{ damageType: 'fire' }] });
    const plan = resolveChangePlan(before, { kind: 'background', to: pcBuildOrigin(day) }, new Map([[night.id, night], [day.id, day]]));
    expect(plan.pending.map(row => row.label).sort()).toEqual(['Darkvision 60 ft.', 'Fire resistance', 'Gift']);
    expect([...plan.keeps, ...plan.removes]).toEqual([]);
    await save({ expectedRevision: before.revisions.build, build: plan.build, entity: plan.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.background?.catalogId).toBe(day.id);
    expect(after.build.features[0].source).toEqual(before.build.features[0].source);
    expect(after.entity.senses ?? []).toEqual(overlap ? before.entity.senses : []);
    expect(after.entity.resistances ?? []).toEqual(overlap ? before.entity.resistances : []);
  });

  test.each(['traits only', 'partial', 'full'])('03-R1: Scout keeps its accepted traits once through a same-background retake and reload (%s)', async mode => {
    const { create, read, save, owner } = await setup();
    const perception = { kind: 'skill' as const, value: 'perception', label: 'Perception' };
    const kin = mode === 'partial' ? await create({ kind: 'species', name: 'Watch Kin', description: 'Alert.', metadata: { proficiencies: [perception] } }) : undefined;
    const scout = await create({ kind: 'background', name: 'Scout', description: 'Night watch.', metadata: {
      senses: { darkvision: 60 }, defenses: [{ category: 'resistances', value: 'fire' }], proficiencies: kin ? [perception] : [],
    }, choices: mode === 'traits only' ? [] : [{ kind: 'skill', key: 'training', label: 'Training', count: 1, values: [
      { value: 'skill:stealth', label: 'Stealth', category: 'skill' }, { value: 'skill:arcana', label: 'Arcana', category: 'skill' },
    ] }] });
    const catalog = new Map([[scout.id, scout]]);
    if (kin) catalog.set(kin.id, kin);
    const build = { ...(await read()).build, background: pcBuildOrigin(scout), ...(kin && { species: pcBuildOrigin(kin) }) };
    const selections = mode === 'traits only' ? [] : [{ key: 'training', selections: [{ key: 'skill:stealth', label: 'Stealth' }] }];
    const acquire = [take(scout, build, selections)];
    if (kin) acquire.push(take(kin, build));
    await save({ expectedRevision: 0, build, acquire }, owner.token).expect(200);
    const held = await read();
    const marks = (sheet: PcSheet) => sheet.build.background?.applied?.filter(mark => mark.startsWith('trait.'));
    expect(marks(held)).toHaveLength(2);
    expect(held.build.skills.stealth?.rank ?? 'none').toBe(selections.length ? 'proficient' : 'none');
    const plan = resolveChangePlan(held, { kind: 'background', to: pcBuildOrigin(scout) }, catalog);
    const { keys } = take(scout, plan.build);
    expect(keys).toEqual([`${scout.id}:sense:darkvision.60`, `${scout.id}:defense:resistances.fire.1`]);
    const saved = (await save({ expectedRevision: held.revisions.build, build: plan.build, entity: plan.entity,
      acquire: [{ optionId: scout.id, keys }] }, owner.token).expect(200)).body as PcSheet;
    for (const sheet of [saved, await read()]) {
      expect(marks(sheet)).toEqual(marks(held));
      expect(sheet.build.skills.perception?.rank ?? 'none').toBe(kin ? 'proficient' : 'none');
      expect(sheet.build.skills.stealth?.rank ?? 'none').toBe('none');
      expect(sheet.build.background?.choices).toEqual([]);
      expect(sheet.entity).toMatchObject({ senses: ['darkvision 60 ft.'], resistances: [{ damageType: 'fire', conditionNote: null }] });
    }
  });

  test('a controlling player can replace and refresh two defenses without taking a manual or independent copy', async () => {
    const { create, read, save, owner, command, edit } = await setup();
    const boon = await create({ kind: 'feat', name: 'Boon of Energy Resistance', description: 'Two types.', choices: [choice('cold', 'fire', 'acid')] });
    const background = await create({ kind: 'background', name: 'Firewalker', description: 'Heat.', metadata: { defenses: [{ category: 'resistances', value: 'fire' }] } });
    const build = { ...(await read()).build, background: pcBuildOrigin(background) };
    for (const wrong of [picks('cold', 'cold'), picks('force'), picks('acid', 'cold', 'fire')]) {
      await save({ build, expectedRevision: 0, acquire: [take(boon, build, wrong)] }, owner.token).expect(400);
    }
    const manual = [{ damageType: 'cold', conditionNote: null }, { damageType: 'acid', conditionNote: 'In rain' }];
    await save({ build, expectedRevision: 0, entity: { resistances: [{ damageType: 'cold' }, manual[1]] }, acquire: [
      take(boon, build, picks('fire', 'cold')), take(background, build),
    ] }, owner.token).expect(200);
    const held = await read();
    expect(held.entity.resistances).toEqual([...manual, { damageType: 'fire', conditionNote: null }]);
    expect(held.build.features[0].choices[0].selections.map(pick => pick.label)).toEqual(['fire', 'cold']);
    expect(held.build.training.tools).toEqual([]);
    await save({ build: held.build, expectedRevision: held.revisions.build, acquire: [take(boon, held.build, picks('acid', 'cold'))] }, owner.token).expect(200);
    const changed = await read();
    expect(changed.entity.resistances).toEqual([...manual, { damageType: 'fire', conditionNote: null }, { damageType: 'acid', conditionNote: null }]);
    await edit(boon.id, { choices: [choice('fire', 'cold')] });
    const ref = `feature:${held.build.features[0].id}`;
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: ref, expected: { build: changed.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.element' })]);
    expect(refreshed.build.features[0].choices[0].selections.map(pick => pick.key)).toEqual(['resistances:cold']);
    expect((await read()).entity.resistances).toEqual([...manual, { damageType: 'fire', conditionNote: null }]);
    const release = resolveChangePlan(refreshed, { kind: 'background' }, new Map([[background.id, background], [boon.id, boon]]));
    await save({ expectedRevision: refreshed.revisions.build, build: { ...release.build, features: [] }, entity: release.entity }, owner.token).expect(200);
    expect((await read()).entity.resistances).toEqual(manual);
  });

  test('a lineage takes over the parent element once and replays the acquired copy until explicit refresh', async () => {
    const { create, read, save, command, owner, edit, detail } = await setup();
    const legacy = await create({ kind: 'lineage', name: 'Infernal', description: 'Fire.', metadata: {
      replacesParentGrants: ['element'], defenses: [{ category: 'resistances', value: 'fire' }],
    } });
    const parent = await detail((await create({ kind: 'species', name: 'Tiefling', description: 'Legacy.', choices: [
      { ...choice('poison', 'fire', 'necrotic'), count: 1 }, { kind: 'lineage', key: 'lineage', label: 'Legacy', count: 1, optionIds: [legacy.id] },
    ] })).id);
    const build = { ...(await read()).build, species: pcBuildOrigin(parent) };
    await save({ expectedRevision: 0, build, acquire: [take(parent, build, picks('poison'))] }, owner.token).expect(200);
    const first = await read();
    expect(first.entity.resistances).toEqual([{ damageType: 'poison', conditionNote: null }]);
    const answer = [{ key: 'lineage', selections: [{ key: 'pick-1', label: legacy.name, catalogId: legacy.id }] }];
    const options = new Map([[legacy.id, legacy]]);
    await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [
      take(parent, first.build, answer, options), take(legacy, first.build),
    ] }, owner.token).expect(200);
    const held = await read();
    expect(held.entity.resistances).toEqual([{ damageType: 'fire', conditionNote: null }]);
    expect(held.build.species?.choices?.map(choice => choice.key)).toEqual(['lineage']);
    expect(held.build.species?.applied).toContain('replaced.element');
    await edit(legacy.id, { metadata: { replacesParentGrants: ['element'], defenses: [{ category: 'resistances', value: 'necrotic' }] } });
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [{ optionId: parent.id, selections: answer, keys: [] }] }, owner.token).expect(200);
    const replay = await read();
    expect(replay.entity.resistances).toEqual([{ damageType: 'fire', conditionNote: null }]);
    const current = await detail(legacy.id);
    await command({ kind: 'refreshOrigin', originRef: `feature:${held.build.features[0].id}`, expected: { build: replay.revisions.build },
      keys: take(current, replay.build).keys }).expect(200);
    const refreshed = await read();
    expect(refreshed.entity.resistances).toEqual([{ damageType: 'necrotic', conditionNote: null }]);
    await save({ expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, features: [] } }, owner.token).expect(200);
    const cleared = await read();
    expect(cleared.entity.resistances).toEqual([]);
    expect(cleared.build.species?.choices).toEqual([]);
    expect(cleared.build.species?.applied ?? []).not.toContain('replaced.element');
  });

  test('a held parent restores an accepted fixed defense after a lineage and a refresh, never a declined grant', async () => {
    const { create, read, save, command, owner, edit, detail } = await setup();
    const variant = await create({ kind: 'lineage', name: 'Ixalan', description: 'Variant.', metadata: {
      replacesParentGrants: ['resistances-fire', 'resistances-cold'],
    } });
    const parent = await detail((await create({ kind: 'species', name: 'Goblin', description: 'Parent.', metadata: {
      defenses: [
        { category: 'resistances', value: 'fire', grantId: 'resistances-fire' },
        { category: 'resistances', value: 'cold', grantId: 'resistances-cold' },
      ],
    }, choices: [{ kind: 'lineage', key: 'lineage', label: 'Variant', count: 1, optionIds: [variant.id] }] })).id);
    const build = { ...(await read()).build, species: pcBuildOrigin(parent) };
    await save({ expectedRevision: 0, build, acquire: [{ optionId: parent.id, keys: [`${parent.id}:defense:resistances-fire`] }] }, owner.token).expect(200);
    const first = await read();
    expect(first.entity.resistances?.map(entry => entry.damageType)).toEqual(['fire']);
    const answer = [{ key: 'lineage', selections: [{ key: 'pick-1', label: variant.name, catalogId: variant.id }] }];
    await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [
      take(parent, first.build, answer, new Map([[variant.id, variant]])),
    ] }, owner.token).expect(200);
    const held = await read();
    expect(held.entity.resistances).toEqual([]);
    await edit(parent.id, { description: 'New wording.' });
    await command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: held.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.entity.resistances).toEqual([]);
    await save({ expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, features: [] } }, owner.token).expect(200);
    expect((await read()).entity.resistances?.map(entry => entry.damageType)).toEqual(['fire']);
  });

  test('06-F004: save, reload, clear Dwarf, add Keenness and refresh the other range without double counting', async () => {
    const { create, read, save, command, edit, owner, detail, hide } = await setup();
    const background = await create({ kind: 'background', name: 'Scout', description: 'Night watch.', metadata: { senses: { darkvision: 60 } } });
    const dwarf = await create({ kind: 'species', name: 'Dwarf', description: 'Night vision.', metadata: { senses: { darkvision: 120 } } });
    const keen = await create({ kind: 'feat', name: 'Keenness', description: 'Sight.', metadata: { senseEffects: [{ sense: 'darkvision', mode: 'add', distance: 60 }] } });
    const build = { ...(await read()).build, background: pcBuildOrigin(background) };
    await save({ build, expectedRevision: 0, acquire: [take(background, build)] }, owner.token).expect(200);
    const one = await read();
    expect(one.entity.senses).toEqual(['darkvision 60 ft.']);
    const withDwarf = { ...one.build, species: pcBuildOrigin(dwarf) };
    await save({ build: withDwarf, expectedRevision: one.revisions.build, acquire: [take(dwarf, withDwarf)] }, owner.token).expect(200);
    const both = await read();
    expect(both.entity.senses).toEqual(['darkvision 120 ft.']);
    await hide(background.id);
    const redacted = await read();
    expect(redacted.build.background?.applied).toBeUndefined();
    const change = resolveChangePlan(redacted, { kind: 'species' }, new Map([[dwarf.id, dwarf]]));
    expect(change.entity.senses).toEqual(['darkvision 120 ft.']);
    await save({ build: change.build, entity: change.entity, expectedRevision: both.revisions.build }, owner.token).expect(200);
    await hide(background.id, false);
    const cleared = await read();
    expect(cleared.entity.senses).toEqual(['darkvision 60 ft.']);
    await save({ build: cleared.build, expectedRevision: cleared.revisions.build, acquire: [take(keen, cleared.build)] }, owner.token).expect(200);
    const added = await read();
    expect(added.entity.senses).toEqual(['darkvision 120 ft.']);
    await edit(background.id, { metadata: { senses: { darkvision: 90 } } });
    const forged = { ...added.build.background!, applied: ['trait.invalid'] };
    await save({ build: { ...added.build, background: forged }, expectedRevision: added.revisions.build }, owner.token).expect(200);
    const stored = await read();
    expect(stored.entity.senses).toEqual(['darkvision 120 ft.']);
    await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: stored.revisions.build },
      keys: take(await detail(background.id), stored.build).keys }).expect(200);
    const refreshed = await read();
    expect(refreshed.entity.senses).toEqual(['darkvision 150 ft.']);
    await save({ build: { ...refreshed.build, features: [] }, expectedRevision: refreshed.revisions.build }, owner.token).expect(200);
    expect((await read()).entity.senses).toEqual(['darkvision 90 ft.']);
  });
});

// The shapes `featureBenefits.ts` imports by catalog key, taken in build saves: substitutes, saves, psychic resistance and
// the attunement limit (15). The owner kind does not change these checks, so most are feats here.
describe('keyed feature benefits (15)', () => {
  const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const untrained = (category: 'tool' | 'save', key: string, label: string): PcCatalogValue => ({ category, value: `${category}:${key}`, label, eligibility: 'untrained' });
  const tool = (label: string) => untrained('tool', slug(label), label);
  const fixedTool = (label: string) => ({ kind: 'tool' as const, value: label.toLowerCase(), label, source: 'XPHB', grantId: `tool-${slug(label)}` });
  const instead = (key: string, primary: string, values: PcCatalogValue[]) =>
    ({ kind: 'proficiency' as const, key, label: `Instead of ${primary}`, count: 1, substituteFor: `tool-${slug(primary)}`, values });
  const pick = (key: string, ...values: PcCatalogValue[]): PcFeatureChoice => ({ key, selections: values.map(value => ({ key: value.value, label: value.label })) });
  /** The request a client sends: every line its preview ticks. */
  const take = (option: PcCatalogOptionDetail, sheet: PcSheet, selections: PcFeatureChoice[] = []): PcAcquireRequest => ({
    optionId: option.id, selections,
    keys: resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, selections, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });
  /** The same request with a key the server makes no line for. */
  const forced = (request: PcAcquireRequest, option: PcCatalogOptionDetail, ...keys: string[]): PcAcquireRequest =>
    ({ ...request, keys: [...request.keys, ...keys.map(key => `${option.id}:training:${key}`)] });
  const withTools = (sheet: PcSheet, ...tools: string[]) => ({ ...sheet.build, training: { ...sheet.build.training, tools } });

  const armorerInput = (): PcCatalogCreateInput => ({ kind: 'feat', name: 'Tools of the Trade', description: 'Armorer.', metadata: {
    proficiencies: [{ kind: 'armor', value: 'heavy', label: 'Heavy' }, fixedTool("Smith's Tools")],
  }, choices: [instead('tool-instead', "Smith's Tools", [tool("Tinker's Tools"), tool("Alchemist's Supplies")])] });

  test('case A: without Smith\'s Tools the substitute is refused and the feature gives them; with them held, one other tool and Smith\'s kept on removal', async () => {
    const { create, detail, read, save, stored, owner } = await setup();
    const armorer = await detail((await create(armorerInput())).id);
    const fresh = await read();
    const answered = take(armorer, fresh, [pick('tool-instead', tool("Tinker's Tools"))]);
    // No substitute is open: its answer makes no line, and a forced key is refused with nothing written.
    expect(answered.keys.some(key => key.includes('tool-instead'))).toBe(false);
    expect((await save({ expectedRevision: 0, build: fresh.build, acquire: [forced(answered, armorer, 'choice.tool-instead.tool:tinker-s-tools')] }, owner.token)
      .expect(400)).body.details).toEqual([{ path: 'acquire.0.selections.0.selections.0.key', message: 'The character cannot take this value now.' }]);
    expect((await read()).revisions.build).toBe(0);
    await save({ expectedRevision: 0, build: fresh.build, acquire: [take(armorer, fresh)] }, owner.token).expect(200);
    const given = await read();
    expect([given.build.training.armor, given.build.training.tools]).toEqual([['Heavy'], ["Smith's Tools"]]);
    expect((await stored())?.build.features[0].source.applied).toEqual(['grant.tool-smith-s-tools=tool:smith-s-tools']);
    await save({ expectedRevision: given.revisions.build, build: { ...given.build, features: [] } }, owner.token).expect(200);
    const left = await read();
    expect([left.build.training.armor, left.build.training.tools]).toEqual([[], []]);

    // Smith's Tools trained by hand first: the substitute is open for one different tool, never two.
    const held = (await save({ expectedRevision: left.revisions.build, build: withTools(left, "Smith's Tools") }, owner.token).expect(200)).body as PcSheet;
    const two = take(armorer, held, [pick('tool-instead', tool("Tinker's Tools"), tool("Alchemist's Supplies"))]);
    expect((await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [two] }, owner.token).expect(400)).body.details)
      .toEqual([{ path: 'acquire.0.selections.0.selections', message: 'Choose at most 1.' }]);
    expect((await read()).revisions.build).toBe(held.revisions.build);
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(armorer, held, [pick('tool-instead', tool("Tinker's Tools"))])] }, owner.token).expect(200);
    const taken = await read();
    expect([taken.build.training.armor, taken.build.training.tools]).toEqual([['Heavy'], ["Smith's Tools", "Tinker's Tools"]]);
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, owner.token).expect(200);
    const after = await read();
    expect([after.build.training.armor, after.build.training.tools]).toEqual([[], ["Smith's Tools"]]);
  });

  test('case B: both base tools held give two substitute picks that cannot share one tool', async () => {
    const { create, detail, read, save, owner } = await setup();
    const artisans = [tool("Smith's Tools"), tool("Tinker's Tools"), tool("Potter's Tools")];
    const alchemist = await detail((await create({ kind: 'feat', name: 'Tools of the Trade', description: 'Alchemist.', metadata: {
      proficiencies: [fixedTool("Alchemist's Supplies"), fixedTool('Herbalism Kit')],
    }, choices: [instead('tool-instead-1', "Alchemist's Supplies", artisans), instead('tool-instead-2', 'Herbalism Kit', [tool("Alchemist's Supplies"), ...artisans])] })).id);
    const first = await read();
    const held = (await save({ expectedRevision: 0, build: withTools(first, "Alchemist's Supplies", 'Herbalism Kit') }, owner.token).expect(200)).body as PcSheet;
    const same = take(alchemist, held, [pick('tool-instead-1', tool("Tinker's Tools")), pick('tool-instead-2', tool("Tinker's Tools"))]);
    // The second slot cannot take the value the first already took.
    expect((await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [same] }, owner.token).expect(400)).body.details)
      .toEqual([{ path: 'acquire.0.selections.1.selections.0.key', message: 'The character cannot take this value now.' }]);
    expect((await read()).build.training.tools).toEqual(["Alchemist's Supplies", 'Herbalism Kit']);
    const distinct = [pick('tool-instead-1', tool("Tinker's Tools")), pick('tool-instead-2', tool("Potter's Tools"))];
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(alchemist, held, distinct)] }, owner.token).expect(200);
    const taken = await read();
    expect(taken.build.training.tools).toEqual(["Alchemist's Supplies", 'Herbalism Kit', "Tinker's Tools", "Potter's Tools"]);
    // Reopened with its answers, the feature adds nothing.
    const featureId = taken.build.features[0].id;
    expect(resolveAcquirePlan(alchemist, { build: taken.build, entity: taken.entity, featureId, selections: distinct, characterLevel: 1, answered: true }).lines
      .filter(line => line.apply && !line.alreadyPresent)).toEqual([]);
  });

  test('Iron Mind with Wisdom held: Intelligence instead, and leaving takes only Intelligence', async () => {
    const { create, detail, read, save, owner } = await setup();
    const ironMind = await detail((await create({ kind: 'feat', name: 'Iron Mind', description: 'Mind.', metadata: {
      proficiencies: [{ kind: 'save', value: 'wis', label: 'Wisdom', grantId: 'save-wis' }],
    }, choices: [{ kind: 'proficiency', key: 'save-instead', label: 'Instead of Wisdom', count: 1, substituteFor: 'save-wis',
      values: [untrained('save', 'int', 'Intelligence'), untrained('save', 'cha', 'Charisma')] }] })).id);
    const first = await read();
    const held = (await save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    await save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [take(ironMind, held, [pick('save-instead', untrained('save', 'int', 'Intelligence'))])] }, owner.token).expect(200);
    const taken = await read();
    expect([taken.build.saves.wis?.rank, taken.build.saves.int?.rank]).toEqual(['proficient', 'proficient']);
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, owner.token).expect(200);
    const left = await read();
    expect([left.build.saves.wis?.rank, left.build.saves.int?.rank ?? 'none']).toEqual(['proficient', 'none']);
  });

  test('case D: psychic resistance stays while a second source holds it and goes with the last', async () => {
    const { create, detail, read, save, owner } = await setup();
    const psychic = { category: 'resistances' as const, value: 'psychic', grantId: 'resistances-psychic' };
    const guarded = await detail((await create({ kind: 'feat', name: 'Guarded Mind', description: 'Mind.', metadata: { defenses: [psychic] } })).id);
    const ward = await detail((await create({ kind: 'background', name: 'Mindwarden', description: 'Ward.', metadata: { defenses: [psychic] } })).id);
    const first = await read();
    const build = { ...first.build, background: pcBuildOrigin(ward) };
    await save({ expectedRevision: 0, build, acquire: [take(ward, { ...first, build }), take(guarded, { ...first, build })] }, owner.token).expect(200);
    const both = await read();
    expect(both.entity.resistances).toEqual([{ damageType: 'psychic', conditionNote: null }]);
    expect(both.entity.conditionImmunities ?? []).toEqual([]);
    await save({ expectedRevision: both.revisions.build, build: { ...both.build, features: [] } }, owner.token).expect(200);
    const one = await read();
    expect(one.entity.resistances).toEqual([{ damageType: 'psychic', conditionNote: null }]);
    const clear = resolveChangePlan(one, { kind: 'background' }, new Map([[ward.id, ward]]));
    await save({ expectedRevision: one.revisions.build, build: clear.build, entity: clear.entity }, owner.token).expect(200);
    expect((await read()).entity.resistances ?? []).toEqual([]);
  });

  test('case J and policy 3: a limit of 4 admits a fourth attunement, a forged mark is not kept, and after its owner goes the overage stays and new attunement is refused', async () => {
    const { create, detail, read, save, stored, command, owner, replaceInventory } = await setup();
    // A background owner: its marks pass through the request's origin, where only the server writes an ownership mark.
    const adept = await detail((await create({ kind: 'background', name: 'Item Adept', description: 'Adept.', metadata: { attunementLimit: 4 } })).id);
    await replaceInventory([1, 2, 3, 4, 5].map(n => ({ name: `Charm ${n}`, quantity: 1, requiresAttunement: true })));
    const attune = async (index: number, status = 200) => {
      const sheet = await read();
      return (await command({ kind: 'attune', rowId: sheet.inventory.items[index].rowId, completedRest: true,
        expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } }).expect(status)).body as PcSheet & PcSheetConflict;
    };
    for (const index of [0, 1, 2]) await attune(index);
    expect((await attune(3, 409)).reason).toBe('eligibility');

    const first = await read();
    const linked = { ...first, build: { ...first.build, background: pcBuildOrigin(adept) } };
    await save({ expectedRevision: first.revisions.build, build: linked.build, acquire: [take(adept, linked)] }, owner.token).expect(200);
    const taken = await read();
    expect(taken.calculated.attunement).toEqual({ limit: 4, used: 3, available: 1 });
    expect((await stored())?.build.background?.applied).toEqual(['attunement.4']);
    // A request can neither raise the limit by writing the mark itself nor drop the server's.
    const forged = { ...taken.build, background: { ...taken.build.background!, applied: ['attunement.6'] } };
    await save({ expectedRevision: taken.revisions.build, build: forged }, owner.token).expect(200);
    expect((await stored())?.build.background?.applied).toEqual(['attunement.4']);
    expect((await attune(3)).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
    expect((await attune(4, 409)).reason).toBe('eligibility');

    const full = await read();
    const clear = resolveChangePlan(full, { kind: 'background' }, new Map([[adept.id, adept]]));
    await save({ expectedRevision: full.revisions.build, build: clear.build, entity: clear.entity }, owner.token).expect(200);
    const over = await read();
    expect(over.calculated.attunement).toEqual({ limit: 3, used: 4, available: 0 });
    expect(over.inventory.items.filter(item => item.copy?.attuned)).toHaveLength(4);
    expect((await attune(4, 409)).reason).toBe('eligibility');
  });

  // Fix round 1 (Q56). The requests below are the ones a client's preview sends: a feature a class level grants with no
  // line left to add gets no request of its own (acquireDraft.test.ts proves the preview's side).
  type Made = Awaited<ReturnType<typeof setup>>;
  const save = (key: string, label: string) => untrained('save', key, label);
  const fixedSave = (ability: string, label: string) => ({ kind: 'save' as const, value: ability, label, grantId: `save-${ability}` });
  const items = (made: Made) => made.replaceInventory([1, 2, 3, 4, 5].map(n => ({ name: `Charm ${n}`, quantity: 1, requiresAttunement: true })));
  const attune = async ({ read, command }: Made, index: number, status = 200) => {
    const sheet = await read();
    return (await command({ kind: 'attune', rowId: sheet.inventory.items[index].rowId, completedRest: true,
      expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } }).expect(status)).body as PcSheet & PcSheetConflict;
  };
  /** A class whose level 2 grants `granted`; the character starts at level 1 with `start` (training set by hand). */
  const classWith = async (made: Made, granted: PcCatalogCreateInput, start: Partial<PcBuild> = {}) => {
    const feature = await made.detail((await made.create(granted)).id);
    const klass = await made.detail((await made.create({ kind: 'class', name: 'Vanguard', description: 'Leads.',
      references: [{ relation: 'progression', optionId: feature.id, level: 2 }] })).id);
    const first = await made.read();
    const build: PcBuild = { ...first.build, ...start, startingClassId: ID,
      classes: [{ id: ID, origin: pcBuildOrigin(klass), hitDie: 8, level: 1 }], levels: [{ level: 1, classId: ID, spells: [] }] };
    const one = (await made.save({ expectedRevision: first.revisions.build, build, acquire: [{ optionId: klass.id, classId: ID, keys: [] }] }).expect(200)).body as PcSheet;
    return { feature, klass, one, catalog: new Map([[klass.id, klass], [feature.id, feature]]) };
  };
  /** Level 2 with the parent's request, then the requests `children` adds (a granted feature's own lines). */
  const levelTwo = (sheet: PcSheet, klass: PcCatalogOptionDetail, feature: PcCatalogOptionDetail, children: PcAcquireRequest[] = [], before: PcAcquireRequest[] = []) => ({
    expectedRevision: sheet.revisions.build,
    build: { ...sheet.build, classes: [{ ...sheet.build.classes[0], level: 2 }], levels: [...sheet.build.levels!, { level: 2, classId: ID, spells: [] }] },
    acquire: [...before, { optionId: klass.id, classId: ID, classLevel: 2, keys: [`${klass.id}:feature:${feature.id}`] }, ...children],
  });
  const undoTwo = async (made: Made, catalog: ReadonlyMap<number, PcCatalogOptionDetail>) => {
    const sheet = await made.read();
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, catalog);
    await made.save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, made.owner.token).expect(200);
    return made.read();
  };
  const ranks = (sheet: PcSheet, ...abilities: ('wis' | 'cha' | 'int')[]) => abilities.map(ability => sheet.build.saves[ability]?.rank ?? 'none');

  const undoAdept = async (mode: 'visible' | 'hidden' | 'equal source' | 'manual limit' | 'edited text' | 'extra copy' | 'independent copy') => {
    const made = await setup();
    const { create, save, read, detail, owner, command, gm } = made;
    const adept = await create({ kind: 'classFeature', name: 'Magic Item Adept', description: 'Adept.', level: 10, metadata: { attunementLimit: 4 } });
    const artificer = await create({ kind: 'class', name: 'Artificer', description: 'Makes things.',
      references: [{ relation: 'progression', optionId: adept.id, level: 10 }] });
    const nine = made.levelTo(await read(), artificer, 9);
    await save(nine).expect(200);
    await command({ kind: 'grantLevel', level: 10, expected: { play: (await read()).revisions.play } }, gm.token).expect(200);
    const ten = made.levelTo(await read(), artificer, 10);
    expect(ten.acquire).toMatchObject([{ optionId: artificer.id, keys: [`${artificer.id}:feature:${adept.id}`] }]);
    await save(ten, owner.token).expect(200);
    const taken = await read();
    const [award] = taken.build.features;
    expect(award).toMatchObject({ classId: ID, level: 10, acquiredAtLevel: 10, source: { catalogId: adept.id } });
    const manual = { ...award, id: 'independent', source: { name: adept.name } };
    const build = { ...taken.build, features: [award, manual] };
    if (mode === 'edited text') build.features[0] = { ...award, paragraphs: ['My wording.'], sourceParagraphs: award.paragraphs };
    // Direct link to the same option, with the same class and level. Echoing the award's marks cannot confer ownership.
    if (mode === 'independent copy') build.features.unshift({ ...award, id: 'direct' as PcFeatureId });
    if (mode === 'extra copy') build.features.push({ ...award, id: 'extra' as PcFeatureId, extra: true });
    if (mode === 'manual limit') build.attunementLimit = 5;
    if (mode === 'equal source') build.background = pcBuildOrigin(await create({
      kind: 'background', name: 'Collector', description: 'Collects.', metadata: { attunementLimit: 4 },
    }));
    await save({ expectedRevision: taken.revisions.build, build }, owner.token).expect(200);
    if (mode === 'hidden') {
      await items(made);
      for (let index = 0; index < 4; index++) await attune(made, index);
    }
    if (mode !== 'visible') await made.hide(adept.id);
    const sheet = await read();
    const visible = await detail(artificer.id, owner.token);
    const options = new Map([[visible.id, visible]]);
    if (mode === 'visible') options.set(adept.id, adept);
    expect(visible.references.map(row => row.option.id)).toEqual(mode === 'visible' ? [adept.id] : []);
    const projected = sheet.build.features.find(row => row.id === award.id)!;
    expect(projected.source.catalogId).toBe(mode === 'visible' ? adept.id : undefined);
    expect(projected.source.applied).toEqual(mode === 'visible' ? ['attunement.4', 'award.class:rune'] : ['attunement.4']);
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 10 }, options);
    expect(undo.keeps.map(row => row.id)).toContain('independent');
    const outcome = [undo.keeps, undo.removes, undo.pending].map(rows => rows.some(row => row.id === award.id));
    expect(outcome).toEqual([mode === 'edited text', mode === 'visible', mode !== 'visible' && mode !== 'edited text']);
    await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.classes[0].level).toBe(9);
    expect(after.build.features.map(row => row.id)).toEqual([
      ...(mode === 'edited text' ? [award.id] : []), ...(mode === 'independent copy' ? ['direct'] : []),
      'independent', ...(mode === 'extra copy' ? ['extra'] : []),
    ]);
    return { made, after };
  };

  test('09-R7: after the player undoes a hidden Artificer 10 award the four items stay attuned at 4/3 and a fifth is refused', async () => {
    const { made, after } = await undoAdept('hidden');
    expect(after.calculated.attunement).toEqual({ used: 4, limit: 3, available: 0 });
    expect(after.inventory.items.filter(row => row.copy?.attuned)).toHaveLength(4);
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
  });

  test.each([
    ['visible', 3], ['equal source', 4], ['manual limit', 5], ['edited text', 4], ['extra copy', 4], ['independent copy', 4],
  ] as const)('09-R7: Artificer Undo with %s leaves the limit at %i', async (mode, limit) => {
    const { after } = await undoAdept(mode);
    expect(after.calculated.attunement.limit).toBe(limit);
  });

  test('15-R1: a level that grants Magic Item Adept with only the parent request raises the limit; an equal owner linked without a request does not stack; Undo and loss fall back', async () => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Magic Item Adept', description: 'Adept.', level: 2, metadata: { attunementLimit: 4 } });
    await made.save(levelTwo(one, klass, feature)).expect(200);
    expect((await made.stored())?.build.features.map(entry => entry.source.applied)).toEqual([['attunement.4', 'award.class:rune']]);
    await items(made);
    for (const index of [0, 1, 2, 3]) await attune(made, index);
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
    expect((await made.read()).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });

    // A background with the same limit, linked by hand with no request, holds it too: still 4, never 8.
    const adept = await made.detail((await made.create({ kind: 'background', name: 'Collector', description: 'Collects.', metadata: { attunementLimit: 4 } })).id);
    const held = await made.read();
    await made.save({ expectedRevision: held.revisions.build, build: { ...held.build, background: pcBuildOrigin(adept) } }, made.owner.token).expect(200);
    expect((await made.stored())?.build.background?.applied).toEqual(['attunement.4']);
    expect((await made.read()).calculated.attunement.limit).toBe(4);
    // Undo of level 2 takes the feature's limit; the background's stays.
    expect((await undoTwo(made, catalog)).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
    const kept = await made.read();
    const clear = resolveChangePlan(kept, { kind: 'background' }, new Map([[adept.id, adept]]));
    await made.save({ expectedRevision: kept.revisions.build, build: clear.build, entity: clear.entity }, made.owner.token).expect(200);
    expect((await made.read()).calculated.attunement).toEqual({ limit: 3, used: 4, available: 0 });
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
  });

  test('15-R1: a feature added to the build by hand, with no request, holds its limit until it goes', async () => {
    const made = await setup();
    const adept = await made.detail((await made.create({ kind: 'feat', name: 'Collector', description: 'Collects.', metadata: { attunementLimit: 5 } })).id);
    const first = await made.read();
    const added = { ...first.build, features: [{ id: 'feature-collector' as PcFeatureId, category: 'feat' as const, name: adept.name,
      source: { name: adept.name, catalogId: adept.id }, paragraphs: [], choices: [] }] };
    const saved = (await made.save({ expectedRevision: 0, build: added }, made.owner.token).expect(200)).body as PcSheet;
    expect(saved.calculated.attunement.limit).toBe(5);
    expect((await made.stored())?.build.features[0].source.applied).toEqual(['attunement.5']);
    await made.save({ expectedRevision: saved.revisions.build, build: { ...saved.build, features: [] } }, made.owner.token).expect(200);
    expect((await made.read()).calculated.attunement.limit).toBe(3);
  });

  test('15-R2: a granted Slippery Mind on a Wisdom save held by hand, saved with only the parent request, leaves the save on Undo', async () => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made,
      { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2, metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } },
      { saves: { wis: { rank: 'proficient' } } });
    await made.save(levelTwo(one, klass, feature)).expect(200);
    expect((await made.stored())?.build.features[0].source.applied).toEqual(['award.class:rune', 'prior.save:wis']);
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual(['proficient']);
  });

  test('15-R2: a declined Slippery Mind save, set by hand later, stays on Undo; one a feat of the same save gave goes with its last owner', async () => {
    const declined = await setup();
    const one = await classWith(declined, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2, metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } });
    const two = (await declined.save(levelTwo(one.one, one.klass, one.feature)).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis')).toEqual(['none']);
    expect((await declined.stored())?.build.features[0].source.applied).toEqual(['award.class:rune', 'prior.save:wis']);
    await declined.save({ expectedRevision: two.revisions.build, build: { ...two.build, saves: { wis: { rank: 'proficient' } } } }, declined.owner.token).expect(200);
    expect(ranks(await undoTwo(declined, one.catalog), 'wis')).toEqual(['proficient']);

    // A feat earlier in the same save gives Wisdom: the granted feature owns it as a second claim, not as the character's.
    const shared = await setup();
    const made = await classWith(shared, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2, metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } });
    const steady = await shared.detail((await shared.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const feat = { optionId: steady.id, keys: [`${steady.id}:feature:${steady.id}`, `${steady.id}:save:wis`] };
    const both = (await shared.save(levelTwo(made.one, made.klass, made.feature, [], [feat])).expect(200)).body as PcSheet;
    const slippery = (await shared.stored())?.build.features.find(entry => entry.name === 'Slippery Mind');
    expect(slippery?.source.applied ?? []).not.toContain('prior.save:wis');
    await shared.save({ expectedRevision: both.revisions.build, build: { ...both.build, features: both.build.features.filter(entry => entry.name !== 'Steady') } }, shared.owner.token).expect(200);
    expect(ranks(await shared.read(), 'wis')).toEqual(['proficient']);
    expect(ranks(await undoTwo(shared, made.catalog), 'wis')).toEqual(['none']);
  });

  const ironMindInput = (): PcCatalogCreateInput => ({ kind: 'feat', name: 'Iron Mind', description: 'Mind.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] },
    choices: [{ kind: 'proficiency', key: 'save-instead', label: 'Instead of Wisdom', count: 1, substituteFor: 'save-wis', values: [save('int', 'Intelligence'), save('cha', 'Charisma')] }] });

  test('15-R3: a taken substitute stays the owner\'s after its trigger goes: flagged for review, a new pick refused, released with its owner', async () => {
    const made = await setup();
    const ironMind = await made.detail((await made.create(ironMindInput())).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'proficient' } } } }, made.owner.token).expect(200)).body as PcSheet;
    await made.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(ironMind, held, [pick('save-instead', save('int', 'Intelligence'))])] }, made.owner.token).expect(200);
    const taken = await made.read();
    // Wisdom cleared by hand: Intelligence and its answer stay, and the answer is flagged.
    const cleared = (await made.save({ expectedRevision: taken.revisions.build, build: { ...taken.build, saves: { ...taken.build.saves, wis: { rank: 'none' } } } }, made.owner.token).expect(200)).body as PcSheet;
    expect(ranks(cleared, 'wis', 'int')).toEqual(['none', 'proficient']);
    const featureId = cleared.build.features[0].id;
    expect(cleared.build.features[0].choices).toEqual([pick('save-instead', save('int', 'Intelligence'))]);
    expect(pcSubstitutesForReview(ironMind, { build: cleared.build, featureId, characterLevel: 1 })).toEqual(['save-instead']);
    // A new pick needs the trigger: Charisma is refused and nothing is written.
    const charisma = [pick('save-instead', save('cha', 'Charisma'))];
    expect((await made.save({ expectedRevision: cleared.revisions.build, build: cleared.build,
      acquire: [{ optionId: ironMind.id, featureId, selections: charisma, keys: [`${ironMind.id}:save:choice.save-instead.save:cha`] }] }, made.owner.token).expect(400)).body.details)
      .toEqual([{ path: 'acquire.0.selections.0.selections.0.key', message: 'The character cannot take this value now.' }]);
    expect((await made.read()).revisions.build).toBe(cleared.revisions.build);
    await made.save({ expectedRevision: cleared.revisions.build, build: { ...cleared.build, features: [] } }, made.owner.token).expect(200);
    expect(ranks(await made.read(), 'wis', 'int')).toEqual(['none', 'none']);
  });

  test('15-R3: Smith\'s Tools cleared by hand keeps the Armorer\'s substitute tool until the Armorer goes', async () => {
    const made = await setup();
    const armorer = await made.detail((await made.create(armorerInput())).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: withTools(first, "Smith's Tools") }, made.owner.token).expect(200)).body as PcSheet;
    await made.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(armorer, held, [pick('tool-instead', tool("Tinker's Tools"))])] }, made.owner.token).expect(200);
    const taken = await made.read();
    const cleared = (await made.save({ expectedRevision: taken.revisions.build, build: withTools(taken, "Tinker's Tools") }, made.owner.token).expect(200)).body as PcSheet;
    expect([cleared.build.training.armor, cleared.build.training.tools]).toEqual([['Heavy'], ["Tinker's Tools"]]);
    expect(pcSubstitutesForReview(armorer, { build: cleared.build, featureId: cleared.build.features[0].id, characterLevel: 1 })).toEqual(['tool-instead']);
    await made.save({ expectedRevision: cleared.revisions.build, build: { ...cleared.build, features: [] } }, made.owner.token).expect(200);
    const left = await made.read();
    expect([left.build.training.armor, left.build.training.tools]).toEqual([[], []]);
  });

  test('15-R4: a refresh that drops a fixed save releases it with its grant mark; a save another feat claims, or held before, stays', async () => {
    const slippery = (): PcCatalogCreateInput => ({ kind: 'feat', name: 'Slippery Mind', description: 'Slippery.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom'), fixedSave('cha', 'Charisma')] } });
    const refresh = async (made: Made, optionId: number) => {
      await made.edit(optionId, { metadata: { proficiencies: [fixedSave('cha', 'Charisma')] } });
      const sheet = await made.read();
      const feature = sheet.build.features.find(entry => entry.source.catalogId === optionId)!;
      await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } }).expect(200);
      return { sheet: await made.read(), stored: (await made.stored())?.build.features.find(entry => entry.id === feature.id)?.source.applied };
    };
    const sole = await setup();
    const option = await sole.detail((await sole.create(slippery())).id);
    await sole.save({ expectedRevision: 0, build: (await sole.read()).build, acquire: [take(option, await sole.read())] }, sole.owner.token).expect(200);
    expect((await sole.stored())?.build.features[0].source.applied).toEqual(['grant.save-wis=save:wis', 'grant.save-cha=save:cha']);
    const after = await refresh(sole, option.id);
    expect(ranks(after.sheet, 'wis', 'cha')).toEqual(['none', 'proficient']);
    expect(after.stored).toEqual(['grant.save-cha=save:cha']);

    // Wisdom held by hand before the feat (no grant mark), and a second feat's Wisdom: both stay.
    const other = await setup();
    const again = await other.detail((await other.create(slippery())).id);
    const steady = await other.detail((await other.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const start = await other.read();
    await other.save({ expectedRevision: 0, build: start.build, acquire: [take(again, start), take(steady, start)] }, other.owner.token).expect(200);
    expect(ranks((await refresh(other, again.id)).sheet, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
    const manual = await setup();
    const third = await manual.detail((await manual.create(slippery())).id);
    const blank = await manual.read();
    const wise = (await manual.save({ expectedRevision: 0, build: { ...blank.build, saves: { wis: { rank: 'proficient' } } } }, manual.owner.token).expect(200)).body as PcSheet;
    await manual.save({ expectedRevision: wise.revisions.build, build: wise.build, acquire: [take(third, wise)] }, manual.owner.token).expect(200);
    expect(ranks((await refresh(manual, third.id)).sheet, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
  });

  test('15-R5: two requests of one save cannot give one substitute slot two answers; one answer is one grant, released with its feature', async () => {
    const made = await setup();
    const ironMind = await made.detail((await made.create(ironMindInput())).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'proficient' } } } }, made.owner.token).expect(200)).body as PcSheet;
    const open = (await made.save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [{ optionId: ironMind.id, keys: [`${ironMind.id}:feature:${ironMind.id}`] }] }, made.owner.token).expect(200)).body as PcSheet;
    const featureId = open.build.features[0].id;
    const answer = (key: 'int' | 'cha', label: string) => ({ optionId: ironMind.id, featureId, selections: [pick('save-instead', save(key, label))],
      keys: [`${ironMind.id}:save:choice.save-instead.save:${key}`] });
    expect((await made.save({ expectedRevision: open.revisions.build, build: open.build, acquire: [answer('int', 'Intelligence'), answer('cha', 'Charisma')] }, made.owner.token)
      .expect(400)).body.details).toEqual([{ path: 'acquire.1.selections.0.selections', message: 'Give one answer to this choice in a save.' }]);
    const unchanged = await made.read();
    expect([unchanged.revisions.build, ...ranks(unchanged, 'int', 'cha')]).toEqual([open.revisions.build, 'none', 'none']);
    const twice = (await made.save({ expectedRevision: open.revisions.build, build: open.build, acquire: [answer('int', 'Intelligence')] }, made.owner.token)
      .expect(200)).body as PcSheet;
    expect(ranks(twice, 'wis', 'int', 'cha')).toEqual(['proficient', 'proficient', 'none']);
    await made.save({ expectedRevision: twice.revisions.build, build: { ...twice.build, features: [] } }, made.owner.token).expect(200);
    expect(ranks(await made.read(), 'wis', 'int')).toEqual(['proficient', 'none']);
  });

  test.each([
    ['slot 1 changed to the tool slot 2 kept', "Potter's Tools", 'tool-instead-1'],
    ['slot 2 changed to the tool slot 1 kept', "Tinker's Tools", 'tool-instead-2'],
  ])('15-R6: %s is refused without a write', async (_, value, slot) => {
    const made = await setup();
    const artisans = [tool("Tinker's Tools"), tool("Potter's Tools"), tool("Smith's Tools")];
    const alchemist = await made.detail((await made.create({ kind: 'feat', name: 'Tools of the Trade', description: 'Alchemist.', metadata: {
      proficiencies: [fixedTool("Alchemist's Supplies"), fixedTool('Herbalism Kit')],
    }, choices: [instead('tool-instead-1', "Alchemist's Supplies", artisans), instead('tool-instead-2', 'Herbalism Kit', artisans)] })).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: withTools(first, "Alchemist's Supplies", 'Herbalism Kit') }, made.owner.token).expect(200)).body as PcSheet;
    await made.save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [take(alchemist, held, [pick('tool-instead-1', tool("Tinker's Tools")), pick('tool-instead-2', tool("Potter's Tools"))])] }, made.owner.token).expect(200);
    const taken = await made.read();
    const tools = taken.build.training.tools.filter(name => name !== value);
    const hand = (await made.save({ expectedRevision: taken.revisions.build, build: { ...taken.build, training: { ...taken.build.training, tools } } }, made.owner.token).expect(200)).body as PcSheet;
    const featureId = hand.build.features[0].id;
    const selections = [pick(slot, tool(value))];
    const keys = [`${alchemist.id}:training:choice.${slot}.tool:${slug(value)}`];
    expect((await made.save({ expectedRevision: hand.revisions.build, build: hand.build, acquire: [{ optionId: alchemist.id, featureId, selections, keys }] }, made.owner.token)
      .expect(400)).body.details).toEqual([{ path: 'acquire.0.selections.0.selections.0.key', message: 'The character cannot take this value now.' }]);
    const after = await made.read();
    expect([after.revisions.build, after.build.training.tools, after.build.features[0].choices]).toEqual([hand.revisions.build, tools, hand.build.features[0].choices]);
  });

  test('15-R7: a player reads the limit a hidden owner holds, keeps it through an unchanged save, and the command guard agrees', async () => {
    const made = await setup();
    const adept = await made.detail((await made.create({ kind: 'feat', name: 'Item Adept', description: 'Adept.', metadata: { attunementLimit: 4 } })).id);
    await items(made);
    for (const index of [0, 1, 2]) await attune(made, index);
    const first = await made.read();
    await made.save({ expectedRevision: first.revisions.build, build: first.build, acquire: [take(adept, first)] }, made.owner.token).expect(200);
    await made.hide(adept.id);
    const player = await made.read();
    expect(player.build.features[0].source).toEqual({ name: 'Item Adept', book: 'homebrew', applied: ['attunement.4'] });
    expect(player.calculated.attunement).toEqual({ limit: 4, used: 3, available: 1 });
    const resent = (await made.save({ expectedRevision: player.revisions.build, build: player.build }, made.owner.token).expect(200)).body as PcSheet;
    expect(resent.calculated.attunement.limit).toBe(4);
    expect((await made.stored())?.build.features[0].source).toMatchObject({ catalogId: adept.id, applied: ['attunement.4'] });
    expect((await attune(made, 3)).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
    expect((await made.read()).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
  });

  test('15-R8: Rogue 15 Undo cannot confirm either save until the hidden fixed grant is checked', async () => {
    const { create, read, save, levelTo, command, owner, gm, hide } = await setup();
    const wisdom = fixedSave('wis', 'Wisdom');
    const steady = await create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [wisdom] } });
    const mind = await create({ kind: 'classFeature', name: 'Slippery Mind', description: 'Mind.', level: 15,
      metadata: { proficiencies: [wisdom, fixedSave('cha', 'Charisma')] } });
    const rogue = await create({ kind: 'class', name: 'Rogue', description: 'Rogue.',
      references: [{ relation: 'progression', optionId: mind.id, level: 15 }] });
    await save(levelTo(await read(), rogue, 14)).expect(200);
    const base = await read();
    await command({ kind: 'grantLevel', level: 15, expected: { play: base.revisions.play } }, gm.token).expect(200);
    await save({ expectedRevision: base.revisions.build, build: base.build, acquire: [take(steady, base)] }, owner.token).expect(200);
    const step = levelTo(await read(), rogue, 15);
    const child = { optionId: mind.id, classId: ID, keys: [`${mind.id}:save:cha`] };
    await save({ ...step, acquire: [...step.acquire, child] }, owner.token).expect(200);
    await hide(steady.id);
    const sheet = await read();
    expect(ranks(sheet, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
    expect(sheet.build.features[0].source).toEqual({ name: 'Steady', book: 'homebrew' });
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 15 }, new Map([[rogue.id, rogue], [mind.id, mind]]));
    // Slippery Mind is a linked class feature that goes, so the unrelated hidden Steady is also Checked on save (08-R8, accepted
    // as conservative): the redaction cannot tell it from a nested award. The locked save keeps it below.
    expect(undo.pending.map(row => row.label).sort()).toEqual(['CHA saving throws', 'Steady', 'WIS saving throws']);
    expect([...undo.keeps, ...undo.removes].filter(row => row.what === 'training' || row.label === 'Steady')).toEqual([]);
    await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.classes[0].level).toBe(14);
    expect(ranks(after, 'wis', 'cha')).toEqual(['proficient', 'none']);
    expect(after.build.features).toEqual([sheet.build.features[0]]);
  });

  test.each([
    ['a Wisdom answer', { choices: [{ kind: 'proficiency' as const, key: 'save-1', label: 'A save', count: 1, values: [save('wis', 'Wisdom')] }] }, [pick('save-1', save('wis', 'Wisdom'))]],
    ['a fixed Wisdom save', { metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } }, []],
  ])('15-R8: Undo as a player keeps the Wisdom save of a hidden feat (%s) and takes only Charisma', async (_, steadyInput, selections) => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2,
      metadata: { proficiencies: [fixedSave('wis', 'Wisdom'), fixedSave('cha', 'Charisma')] } });
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', ...steadyInput })).id);
    const feat = take(steady, one, selections);
    const withFeat = (await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [feat] }).expect(200)).body as PcSheet;
    expect(ranks(withFeat, 'wis')).toEqual(['proficient']);
    const child = { optionId: feature.id, classId: ID, keys: [`${feature.id}:save:cha`] };
    const two = (await made.save(levelTwo(withFeat, klass, feature, [child])).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
    await made.hide(steady.id);
    const player = await made.read();
    expect(player.build.features.find(entry => entry.name === 'Steady')?.source.catalogId).toBeUndefined();
    const after = await undoTwo(made, catalog);
    expect(ranks(after, 'wis', 'cha')).toEqual(['proficient', 'none']);
    expect(after.build.features.map(entry => [entry.name, entry.source.catalogId])).toEqual([['Steady', undefined]]);
    expect((await made.stored())?.build.features.map(entry => entry.source.catalogId)).toEqual([steady.id]);
  });

  test('15-R9: a half Wisdom save comes back when the grant goes, by removal or Undo; Expertise set by hand stays', async () => {
    const slippery = { kind: 'feat' as const, name: 'Slippery Mind', description: 'Slippery.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } };
    const plain = await setup();
    const option = await plain.detail((await plain.create(slippery)).id);
    const first = await plain.read();
    const half = (await plain.save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'half' } } } }, plain.owner.token).expect(200)).body as PcSheet;
    const taken = (await plain.save({ expectedRevision: half.revisions.build, build: half.build, acquire: [take(option, half)] }, plain.owner.token).expect(200)).body as PcSheet;
    expect(ranks(taken, 'wis')).toEqual(['proficient']);
    expect((await plain.stored())?.build.features[0].source.applied).toEqual(['grant.save-wis=save:wis', 'rank.save:wis=half']);
    const removed = (await plain.save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, plain.owner.token).expect(200)).body as PcSheet;
    expect(ranks(removed, 'wis')).toEqual(['half']);
    // Raised to Expertise by hand after the grant: removal keeps it.
    const again = (await plain.save({ expectedRevision: removed.revisions.build, build: removed.build, acquire: [take(option, removed)] }, plain.owner.token).expect(200)).body as PcSheet;
    const expert = (await plain.save({ expectedRevision: again.revisions.build, build: { ...again.build, saves: { wis: { rank: 'expertise' } } } }, plain.owner.token).expect(200)).body as PcSheet;
    await plain.save({ expectedRevision: expert.revisions.build, build: { ...expert.build, features: [] } }, plain.owner.token).expect(200);
    expect(ranks(await plain.read(), 'wis')).toEqual(['expertise']);

    const undo = await setup();
    const { feature, klass, one, catalog } = await classWith(undo, { ...slippery, kind: 'classFeature', level: 2 }, { saves: { wis: { rank: 'half' } } });
    const two = (await undo.save(levelTwo(one, klass, feature, [{ optionId: feature.id, classId: ID, keys: [`${feature.id}:save:wis`] }])).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis')).toEqual(['proficient']);
    const plan = resolveChangePlan(await undo.read(), { kind: 'removeLevels', fromLevel: 2 }, catalog);
    expect(plan.build.saves.wis?.rank).toBe('half');
    expect(ranks(await undoTwo(undo, catalog), 'wis')).toEqual(['half']);
  });

  // Fix round 2 (Q56). Keyed records use the grants `featureBenefits.ts` emits; the Armorer's heavy armor is 02's, named in place.
  type Granted = { kind: 'weapon' | 'armor' | 'skill' | 'tool'; label: string };
  const level = (sheet: PcSheet, { kind, label }: Granted) => kind === 'skill'
    ? sheet.build.skills[label.toLowerCase() as 'insight']?.rank ?? 'none'
    : sheet.build.training[({ weapon: 'weapons', armor: 'armor', tool: 'tools' } as const)[kind]].includes(label) ? 'proficient' : 'none';
  const rankMarks = async (made: Made) => {
    const build = (await made.stored())?.build;
    return (build?.features ?? []).flatMap(entry => (entry.source.applied ?? []).filter(mark => mark.startsWith('rank.')).map(mark => `${entry.name}: ${mark}`));
  };
  const refreshFeature = async (made: Made, optionId: number, change: Partial<PcCatalogCreateInput>) => {
    await made.edit(optionId, change);
    const sheet = await made.read();
    const feature = sheet.build.features.find(entry => entry.source.catalogId === optionId)!;
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } }).expect(200);
    return made.read();
  };
  const HEAVY = { kind: 'armor' as const, value: 'heavy', label: 'Heavy', grantId: 'armor-heavy' };
  const keyed = (key: string, extra: PcCatalogProficiency[] = []): PcCatalogProficiency[] => [...extra, ...FEATURE_BENEFITS[key].fixed!.map(grant => ({ ...grant }))];

  test.each([
    ['EFA Battle Ready', keyed('subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa'), { kind: 'weapon', label: 'Martial' }, undefined],
    ['EFA Artillerist', keyed('subclassFeature:tools of the trade|artificer|efa|artillerist|efa|3|efa'), { kind: 'weapon', label: 'Hand Crossbow' }, { kind: 'tool', label: "Woodcarver's Tools" }],
    ['XPHB Valor', keyed('subclassFeature:martial training|bard|xphb|valor|xphb|3|xphb'), { kind: 'armor', label: 'Medium' }, { kind: 'armor', label: 'Shield' }],
    ['XPHB Mercy', keyed('subclassFeature:implements of mercy|monk|xphb|mercy|xphb|3|xphb'), { kind: 'skill', label: 'Insight' }, { kind: 'skill', label: 'Medicine' }],
    ['EFA Armorer', keyed('subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa', [HEAVY]), { kind: 'armor', label: 'Heavy' }, { kind: 'tool', label: "Smith's Tools" }],
  ] as [string, PcCatalogProficiency[], Granted, Granted | undefined][])('15-R4: %s: a refresh with no dropped answer releases its sole dropped grant and keeps manual or overlapping training', async (name, proficiencies, dropped, kept) => {
    const without = { metadata: { proficiencies: proficiencies.filter(grant => grant.label !== dropped.label) } };
    const markOf = (grant: PcCatalogProficiency) => `grant.${grant.grantId}=`;
    // Sole owner: every fixed grant is marked, and the refresh releases the dropped one with its mark.
    const sole = await setup();
    const option = await sole.detail((await sole.create({ kind: 'feat', name, description: name, metadata: { proficiencies } })).id);
    const fresh = await sole.read();
    await sole.save({ expectedRevision: 0, build: fresh.build, acquire: [take(option, fresh)] }, sole.owner.token).expect(200);
    const marks = (await sole.stored())?.build.features[0].source.applied ?? [];
    expect(proficiencies.filter(grant => !marks.some(mark => mark.startsWith(markOf(grant))))).toEqual([]);
    const after = await refreshFeature(sole, option.id, without);
    expect([level(after, dropped), kept && level(after, kept)]).toEqual(['none', kept && 'proficient']);
    const left = (await sole.stored())?.build.features[0].source.applied ?? [];
    expect(left.filter(mark => mark.startsWith(markOf(proficiencies.find(grant => grant.label === dropped.label)!)))).toEqual([]);
    expect(left).toHaveLength(proficiencies.length - 1);

    // Held by hand before the grant: no grant mark, and it stays.
    const manual = await setup();
    const own = await manual.detail((await manual.create({ kind: 'feat', name, description: name, metadata: { proficiencies } })).id);
    const blank = await manual.read();
    const hand: PcBuild = dropped.kind === 'skill' ? { ...blank.build, skills: { insight: { rank: 'proficient' } } }
      : { ...blank.build, training: { ...blank.build.training, [{ weapon: 'weapons', armor: 'armor', tool: 'tools' }[dropped.kind]]: [dropped.label] } };
    const held = (await manual.save({ expectedRevision: 0, build: hand }, manual.owner.token).expect(200)).body as PcSheet;
    await manual.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(own, held)] }, manual.owner.token).expect(200);
    expect(level(await refreshFeature(manual, own.id, without), dropped)).toBe('proficient');

    // A second feat's overlapping grant keeps it through the refresh; that feat's removal is the final release, and no
    // owner holds a mark for it afterwards.
    const overlap = await setup();
    const first = await overlap.detail((await overlap.create({ kind: 'feat', name, description: name, metadata: { proficiencies } })).id);
    const drill = await overlap.detail((await overlap.create({ kind: 'feat', name: 'Drill', description: 'Drill.', metadata: {
      proficiencies: proficiencies.filter(grant => grant.label === dropped.label) } })).id);
    const start = await overlap.read();
    await overlap.save({ expectedRevision: 0, build: start.build, acquire: [take(first, start)] }, overlap.owner.token).expect(200);
    const one = await overlap.read();
    await overlap.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(drill, one)] }, overlap.owner.token).expect(200);
    const both = await refreshFeature(overlap, first.id, without);
    expect(level(both, dropped)).toBe('proficient');
    await overlap.save({ expectedRevision: both.revisions.build, build: { ...both.build, features: both.build.features.filter(entry => entry.name !== 'Drill') } }, overlap.owner.token).expect(200);
    const gone = await overlap.read();
    expect([level(gone, dropped), kept && level(gone, kept)]).toEqual(['none', kept && 'proficient']);
    const owned = (await overlap.stored())?.build.features.flatMap(entry => entry.source.applied ?? []) ?? [];
    expect(owned.filter(mark => mark.includes(dropped.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')))).toEqual([]);
  });

  // Q57: a second claimant records its accepted fixed grant (`share.`), apart from the `grant.` mark a substitute reads.
  const marksNaming = async (made: Made, identity: string) => ((await made.stored())?.build.features ?? [])
    .flatMap(entry => (entry.source.applied ?? []).filter(mark => mark.endsWith(`=${identity}`) || mark.endsWith(`.${identity}=half`)).map(mark => `${entry.name}: ${mark}`));
  const leave = async (made: Made, name: string, optionId: number, way: 'removal' | 'refresh', without: Partial<PcCatalogCreateInput>) => {
    if (way === 'refresh') return refreshFeature(made, optionId, without);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== name) } }).expect(200);
    return made.read();
  };

  test.each(['removal', 'refresh'] as const)('15-R4 (Q57): Battle Ready leaves by %s; Drill\'s second claim keeps Martial through reload, and its refresh with no dropped pick is the final release', async way => {
    const made = await setup();
    const proficiencies = keyed('subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa');
    const martial = proficiencies.find(grant => grant.label === 'Martial')!;
    const ready = await made.detail((await made.create({ kind: 'feat', name: 'Battle Ready', description: 'Ready.', metadata: { proficiencies } })).id);
    const drill = await made.detail((await made.create({ kind: 'feat', name: 'Drill', description: 'Drill.', metadata: { proficiencies: [martial] } })).id);
    const start = await made.read();
    await made.save({ expectedRevision: 0, build: start.build, acquire: [take(ready, start)] }).expect(200);
    const one = await made.read();
    // Martial is held: Drill's request applies nothing, so its line earns no grant mark, only the share mark.
    expect(take(drill, one).keys).toEqual([`${drill.id}:feature:${drill.id}`]);
    await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(drill, one)] }).expect(200);
    expect(await marksNaming(made, 'weapon:martial')).toEqual(['Battle Ready: grant.weapon-martial=weapon:martial', 'Drill: share.weapon-martial=weapon:martial']);

    await leave(made, 'Battle Ready', ready.id, way, { metadata: { proficiencies: proficiencies.filter(grant => grant !== martial) } });
    const reloaded = await made.read();
    expect(level(reloaded, { kind: 'weapon', label: 'Martial' })).toBe('proficient');
    expect(await marksNaming(made, 'weapon:martial')).toEqual(['Drill: share.weapon-martial=weapon:martial']);
    // A player's request can neither forge nor drop the mark.
    await made.save({ expectedRevision: reloaded.revisions.build, build: reloaded.build }, made.owner.token).expect(200);
    expect(await marksNaming(made, 'weapon:martial')).toEqual(['Drill: share.weapon-martial=weapon:martial']);

    const after = await refreshFeature(made, drill.id, { metadata: { proficiencies: [] } });
    expect(level(after, { kind: 'weapon', label: 'Martial' })).toBe('none');
    expect(after.build.features.find(entry => entry.name === 'Drill')?.choices).toEqual([]);
    expect(await marksNaming(made, 'weapon:martial')).toEqual([]);
  });

  test.each([
    ['removal', 'none', 'none'], ['refresh', 'none', 'none'], ['removal', 'half', 'half'], ['refresh', 'half', 'half'], ['refresh', 'proficient', 'proficient'],
  ] as const)('15-R4 (Q57): a parent-only Slippery Mind beside a WIS feat that leaves by %s; from %s, its final refresh gives %s with no mark left', async (way, start, result) => {
    const made = await setup();
    const { feature, klass, one } = await classWith(made, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2,
      metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } }, start === 'none' ? {} : { saves: { wis: { rank: start } } });
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const withFeat = (await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(steady, one)] }).expect(200)).body as PcSheet;
    // Only the parent's request: the granted feature is settled as a second claim (or, from a value held by hand, as not its own).
    await made.save(levelTwo(withFeat, klass, feature)).expect(200);
    expect(await marksNaming(made, 'save:wis')).toEqual(start === 'proficient' ? [] : [
      'Steady: grant.save-wis=save:wis', ...start === 'half' ? ['Steady: rank.save:wis=half'] : [], 'Slippery Mind: share.save-wis=save:wis',
    ]);

    await leave(made, 'Steady', steady.id, way, { metadata: { proficiencies: [] } });
    const reloaded = await made.read();
    expect(ranks(reloaded, 'wis')).toEqual(['proficient']);
    expect(await marksNaming(made, 'save:wis')).toEqual(start === 'proficient' ? [] : [
      'Slippery Mind: share.save-wis=save:wis', ...start === 'half' ? ['Slippery Mind: rank.save:wis=half'] : [],
    ]);
    expect(ranks(await refreshFeature(made, feature.id, { metadata: { proficiencies: [] } }), 'wis')).toEqual([result]);
    expect(await marksNaming(made, 'save:wis')).toEqual([]);
  });

  test('15-R4 (Q57): Iron Mind beside a WIS feat keeps its open substitute and answer as ownership changes; the feat\'s exit adds no trigger', async () => {
    const made = await setup();
    const ironMind = await made.detail((await made.create(ironMindInput())).id);
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const first = await made.read();
    await made.save({ expectedRevision: 0, build: first.build, acquire: [take(steady, first)] }).expect(200);
    const held = await made.read();
    const answer = [pick('save-instead', save('int', 'Intelligence'))];
    await made.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(ironMind, held, answer)] }).expect(200);
    expect(await marksNaming(made, 'save:wis')).toEqual(['Steady: grant.save-wis=save:wis', 'Iron Mind: share.save-wis=save:wis']);
    const substitutes = (sheet: PcSheet) => {
      const featureId = sheet.build.features.find(entry => entry.name === 'Iron Mind')!.id;
      return [pcOpenSubstitutes(ironMind, { build: sheet.build, featureId, characterLevel: 1 }), pcSubstitutesForReview(ironMind, { build: sheet.build, featureId, characterLevel: 1 })];
    };
    expect(substitutes(await made.read())).toEqual([['save-instead'], []]);

    const after = await leave(made, 'Steady', steady.id, 'removal', {});
    expect(ranks(after, 'wis', 'int')).toEqual(['proficient', 'proficient']);
    expect(substitutes(after)).toEqual([['save-instead'], []]);
    expect(after.build.features.map(entry => [entry.name, entry.choices])).toEqual([['Iron Mind', answer]]);
    // An unchanged refresh keeps the answer and adds no second substitute.
    const refreshed = await refreshFeature(made, ironMind.id, {});
    expect([ranks(refreshed, 'wis', 'int'), refreshed.build.features[0].choices, substitutes(refreshed)]).toEqual([['proficient', 'proficient'], answer, [['save-instead'], []]]);
    expect(await marksNaming(made, 'save:wis')).toEqual(['Iron Mind: share.save-wis=save:wis']);
  });

  /** A half Wisdom save raised by a feat, then Slippery Mind at level 2 with the parent request only (Wisdom held). */
  const overlapping = async () => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2,
      metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } }, { saves: { wis: { rank: 'half' } } });
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const withFeat = (await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(steady, one)] }).expect(200)).body as PcSheet;
    expect(await rankMarks(made)).toEqual(['Steady: rank.save:wis=half']);
    const two = (await made.save(levelTwo(withFeat, klass, feature)).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis')).toEqual(['proficient']);
    const dropFeat = async (token?: string) => {
      const sheet = await made.read(token);
      return (await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Steady') } }, token)
        .expect(200)).body as PcSheet;
    };
    return { made, feature, catalog, steady, dropFeat };
  };

  test.each(['Undo', 'direct removal'])('15-R9: the feat leaves first in its own save; Slippery Mind carries the half baseline through reload, and %s gives it back', async way => {
    const { made, catalog, dropFeat } = await overlapping();
    expect(ranks(await dropFeat(), 'wis')).toEqual(['proficient']);
    expect(await rankMarks(made)).toEqual(['Slippery Mind: rank.save:wis=half']);
    // The client reads the carried baseline on the visible owner; its plan sends half.
    const reloaded = await made.read();
    expect(reloaded.build.features.find(entry => entry.name === 'Slippery Mind')?.source.applied).toContain('rank.save:wis=half');
    const after = way === 'Undo' ? await undoTwo(made, catalog)
      : (await made.save({ expectedRevision: reloaded.revisions.build, build: { ...reloaded.build, features: [] } }).expect(200)).body as PcSheet;
    expect(ranks(after, 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test('15-R9: Slippery Mind leaves first by Undo; the feat keeps its baseline and its later removal gives half back', async () => {
    const { made, catalog, dropFeat } = await overlapping();
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual(['proficient']);
    expect(await rankMarks(made)).toEqual(['Steady: rank.save:wis=half']);
    expect(ranks(await dropFeat(), 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test('15-R9: a refresh that drops the last claim gives half back and clears the carried baseline', async () => {
    const { made, feature, dropFeat } = await overlapping();
    await dropFeat();
    const after = await refreshFeature(made, feature.id, { metadata: { proficiencies: [] } });
    expect(ranks(after, 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test('15-R9: a hidden survivor carries the baseline without disclosing its link; Undo later gives half back', async () => {
    const { made, feature, catalog, dropFeat } = await overlapping();
    await made.hide(feature.id);
    const player = await dropFeat(made.owner.token);
    expect(ranks(player, 'wis')).toEqual(['proficient']);
    const hidden = player.build.features.find(entry => entry.name === 'Slippery Mind')!;
    expect([hidden.source.catalogId, hidden.source.applied]).toEqual([undefined, undefined]);
    expect(JSON.stringify(await made.read())).not.toContain('rank.');
    expect(await rankMarks(made)).toEqual(['Slippery Mind: rank.save:wis=half']);
    await made.hide(feature.id, false);
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test.each([['expertise', 'expertise', ['Slippery Mind: rank.save:wis=half']], ['none', 'none', []]] as const)('15-R9: Wisdom set to %s by hand after the carry stays %s through Undo; the baseline goes when no longer needed', async (rank, result, marks) => {
    const { made, catalog, dropFeat } = await overlapping();
    const carried = await dropFeat();
    await made.save({ expectedRevision: carried.revisions.build, build: { ...carried.build, saves: { ...carried.build.saves, wis: { rank } } } }).expect(200);
    expect(await rankMarks(made)).toEqual(marks);
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual([result]);
    expect(await rankMarks(made)).toEqual([]);
  });

  /** Implements of Mercy (its real keyed grants) at level 2, with Insight as `start` sets it; `decline` leaves Insight out. */
  const mercy = async (start: Partial<PcBuild>, decline = false) => {
    const made = await setup();
    const fixed = keyed('subclassFeature:implements of mercy|monk|xphb|mercy|xphb|3|xphb');
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Implements of Mercy', description: 'Mercy.', level: 2, metadata: { proficiencies: fixed } }, start);
    const keys = resolveAcquirePlan(feature, { build: one.build, entity: one.entity, classId: ID, characterLevel: 2 }).lines
      .filter(line => line.apply && !line.alreadyPresent && line.kind !== 'feature' && !(decline && line.key.endsWith(':skill:insight'))).map(line => line.key);
    const two = (await made.save(levelTwo(one, klass, feature, [{ optionId: feature.id, classId: ID, keys }])).expect(200)).body as PcSheet;
    const insight = async () => (await made.read()).build.skills.insight?.rank ?? 'none';
    return { made, feature, catalog, two, insight };
  };

  test('15-R11: Mercy\'s Insight over Half records the baseline; Undo, direct removal and a later manual Expertise each keep the right rank', async () => {
    const undo = await mercy({ skills: { insight: { rank: 'half' } } });
    expect([undo.two.build.skills.insight?.rank, undo.two.build.skills.medicine?.rank]).toEqual(['proficient', 'proficient']);
    expect(await rankMarks(undo.made)).toEqual(['Implements of Mercy: rank.skill:insight=half']);
    const plan = resolveChangePlan(await undo.made.read(), { kind: 'removeLevels', fromLevel: 2 }, undo.catalog);
    expect([plan.build.skills.insight?.rank, plan.build.skills.medicine?.rank]).toEqual(['half', 'none']);
    const undone = await undoTwo(undo.made, undo.catalog);
    expect([undone.build.skills.insight?.rank, undone.build.skills.medicine?.rank]).toEqual(['half', 'none']);

    const direct = await mercy({ skills: { insight: { rank: 'half' } } });
    await direct.made.save({ expectedRevision: direct.two.revisions.build, build: { ...direct.two.build, features: [] } }).expect(200);
    expect(await direct.insight()).toBe('half');
    expect(await rankMarks(direct.made)).toEqual([]);

    const expert = await mercy({ skills: { insight: { rank: 'half' } } });
    await expert.made.save({ expectedRevision: expert.two.revisions.build, build: { ...expert.two.build, skills: { ...expert.two.build.skills, insight: { rank: 'expertise' } } } }).expect(200);
    expect((await undoTwo(expert.made, expert.catalog)).build.skills.insight?.rank).toBe('expertise');
    expect(await rankMarks(expert.made)).toEqual([]);
  });

  test('15-R11: a separately granted Insight Expertise goes back to proficient, never to the baseline; Mercy\'s own release then gives half', async () => {
    const { made, catalog, insight } = await mercy({ skills: { insight: { rank: 'half' } } });
    const keen = await made.detail((await made.create({ kind: 'feat', name: 'Keen', description: 'Keen.', metadata: {
      proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight', rank: 'expertise' }] } })).id);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(keen, sheet)] }).expect(200);
    expect(await insight()).toBe('expertise');
    const keenHeld = await made.read();
    await made.save({ expectedRevision: keenHeld.revisions.build, build: { ...keenHeld.build, features: keenHeld.build.features.filter(entry => entry.name !== 'Keen') } }).expect(200);
    expect(await insight()).toBe('proficient');
    expect(await rankMarks(made)).toEqual(['Implements of Mercy: rank.skill:insight=half']);
    expect((await undoTwo(made, catalog)).build.skills.insight?.rank).toBe('half');
  });

  /** Mercy over Half Insight, then a feat that also gives Insight (a visible second proficiency), then `insight` set by hand. */
  const mercyAndFeat = async (insight?: 'expertise') => {
    const made = await mercy({ skills: { insight: { rank: 'half' } } });
    const feat = await made.made.detail((await made.made.create({ kind: 'feat', name: 'Insightful', description: 'Insightful.', metadata: {
      proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight', grantId: 'skill-insight' }] } })).id);
    const sheet = await made.made.read();
    await made.made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(feat, sheet)] }).expect(200);
    if (insight) {
      const held = await made.made.read();
      await made.made.save({ expectedRevision: held.revisions.build, build: { ...held.build, skills: { ...held.build.skills, insight: { rank: insight } } } }).expect(200);
    }
    return { ...made, catalog: new Map([...made.catalog, [feat.id, feat]]) };
  };
  const dropMercy = async ({ made }: Awaited<ReturnType<typeof mercy>>) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Implements of Mercy') } }).expect(200);
  };
  const dropInsightful = async ({ made }: Awaited<ReturnType<typeof mercy>>) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Insightful') } }).expect(200);
  };

  test.each(['Undo', 'direct removal'])('15-R11: manual Insight Expertise beside a second visible proficiency stays when Mercy leaves by %s, through reload and the feat\'s later removal', async way => {
    const held = await mercyAndFeat('expertise');
    // The Undo plan, read either way, agrees with the saved result of both paths.
    const plan = resolveChangePlan(await held.made.read(), { kind: 'removeLevels', fromLevel: 2 }, held.catalog);
    expect([plan.build.skills.insight?.rank, plan.build.skills.medicine?.rank]).toEqual(['expertise', 'none']);
    await (way === 'Undo' ? undoTwo(held.made, held.catalog) : dropMercy(held));
    const reloaded = await held.made.read();
    expect([reloaded.build.skills.insight?.rank, reloaded.build.skills.medicine?.rank]).toEqual(['expertise', 'none']);
    // The feat carries the baseline while it claims Insight; its removal leaves the manual Expertise and the baseline goes.
    expect(await rankMarks(held.made)).toEqual(['Insightful: rank.skill:insight=half']);
    await dropInsightful(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['expertise', []]);
  });

  test.each(['Undo', 'direct removal'])('15-R11: without manual Expertise, Mercy leaving by %s keeps Insight proficient on the feat, which carries Half back on its removal', async way => {
    const held = await mercyAndFeat();
    if (way === 'Undo') await undoTwo(held.made, held.catalog);
    else await dropMercy(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['proficient', ['Insightful: rank.skill:insight=half']]);
    await dropInsightful(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['half', []]);
  });

  /** Mercy over `start`, then Keen, whose answer gives Insight Expertise alone (no proficiency of its own). */
  const keenAnswer: PcFeatureChoice = { key: 'expert', selections: [{ key: 'insight', label: 'Insight' }] };
  const mercyAndKeen = async (start: Partial<PcBuild>) => {
    const made = await mercy(start);
    const keen = await made.made.detail((await made.made.create({ kind: 'feat', name: 'Keen', description: 'Keen.', choices: [
      { key: 'expert', label: 'Expertise', kind: 'expertise', count: 1, values: [{ value: 'insight', label: 'Insight' }] }] })).id);
    const sheet = await made.made.read();
    await made.made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(keen, sheet, [keenAnswer])] }).expect(200);
    expect(await made.insight()).toBe('expertise');
    return { ...made, catalog: new Map([...made.catalog, [keen.id, keen]]) };
  };

  test.each(['Undo', 'direct removal'])('Q58: Mercy leaving first by %s takes Keen\'s Expertise with the last proficiency, back to Half, through reload and Keen\'s later removal', async way => {
    const held = await mercyAndKeen({ skills: { insight: { rank: 'half' } } });
    const keenBefore = (await held.made.stored())?.build.features.find(entry => entry.name === 'Keen');
    expect(keenBefore?.choices).toEqual([expect.objectContaining(keenAnswer)]);
    const plan = resolveChangePlan(await held.made.read(), { kind: 'removeLevels', fromLevel: 2 }, held.catalog);
    expect(plan.build.skills.insight?.rank).toBe('half');
    await (way === 'Undo' ? undoTwo(held.made, held.catalog) : dropMercy(held));
    const reloaded = await held.made.read();
    expect([reloaded.build.skills.insight?.rank, reloaded.build.skills.medicine?.rank]).toEqual(['half', 'none']);
    // Keen stays as it was, its answer kept and nothing re-acquired; the baseline went with the last proficiency.
    expect((await held.made.stored())?.build.features.map(entry => [entry.name, entry.source, entry.choices])).toEqual([['Keen', keenBefore?.source, keenBefore?.choices]]);
    expect(await rankMarks(held.made)).toEqual([]);
    const keenHeld = await held.made.read();
    await held.made.save({ expectedRevision: keenHeld.revisions.build, build: { ...keenHeld.build, features: [] } }).expect(200);
    expect(await held.insight()).toBe('half');
  });

  test('Q58: Keen leaving first returns Insight to proficient; Mercy\'s later direct removal gives Half', async () => {
    const held = await mercyAndKeen({ skills: { insight: { rank: 'half' } } });
    const sheet = await held.made.read();
    await held.made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Keen') } }).expect(200);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['proficient', ['Implements of Mercy: rank.skill:insight=half']]);
    await dropMercy(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['half', []]);
  });

  test('Q58: Insight proficient by hand under Keen stays at Expertise when Mercy leaves directly; Expertise set by hand stays too', async () => {
    const base = await mercyAndKeen({ skills: { insight: { rank: 'proficient' } } });
    await dropMercy(base);
    expect(await base.insight()).toBe('expertise');

    const manual = await mercy({ skills: { insight: { rank: 'half' } } });
    const sheet = await manual.made.read();
    await manual.made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { ...sheet.build.skills, insight: { rank: 'expertise' } } } }).expect(200);
    await dropMercy(manual);
    expect(await manual.insight()).toBe('expertise');
  });

  test('15-R11: Insight held by hand, or declined, records no baseline; Undo keeps the manual value either way', async () => {
    const own = await mercy({ skills: { insight: { rank: 'proficient' } } });
    expect(await rankMarks(own.made)).toEqual([]);
    expect((await undoTwo(own.made, own.catalog)).build.skills.insight?.rank).toBe('proficient');

    const declined = await mercy({ skills: { insight: { rank: 'half' } } }, true);
    expect([await declined.insight(), await rankMarks(declined.made)]).toEqual(['half', []]);
    const sheet = await declined.made.read();
    await declined.made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { ...sheet.build.skills, insight: { rank: 'proficient' } } } }).expect(200);
    const after = await undoTwo(declined.made, declined.catalog);
    expect([after.build.skills.insight?.rank, after.build.skills.medicine?.rank]).toEqual(['proficient', 'none']);
  });
});

describe('catalog counters and recovery', () => {
  const monkWithFocus = async () => {
    const made = await setup();
    const strike = await made.create({ kind: 'classFeature', name: 'Focused Strike', description: 'Pay one Focus.', level: 1,
      metadata: { consumes: [{ resourceKey: 'focus', amount: 1 }] } });
    const monk = await made.detail((await made.create({ kind: 'class', name: 'Monk', description: 'Discipline.', metadata: {
      resources: [{ key: 'focus', label: 'Focus Points', capacity: { kind: 'table', by: 'classLevel', table: [1, 2, 3] }, recovery: [{ on: 'long', kind: 'all' }] }],
    }, references: [{ relation: 'progression', optionId: strike.id, level: 1 }] })).id);
    const sheet = (await made.save(made.levelTo(await made.read(), monk, 1)).expect(200)).body as PcSheet;
    return { ...made, monk, strike, sheet, focus: sheet.build.pools[0].id };
  };

  test('refreshing the class replaces saved recovery without replacing the counter or its spend', async () => {
    const { monk, focus, sheet, command, edit, detail, read } = await monkWithFocus();
    await command({ kind: 'spendPool', poolId: focus, amount: 1, expected: sheet.revisions }).expect(200);
    const recovery = [
      { on: 'short', kind: 'all' }, { on: 'long', kind: 'all' }, { on: 'initiative', kind: 'floor', amount: 4, fromLevel: 15 },
    ] satisfies PcBuild['pools'][number]['recovery'];
    await edit(monk.id, { metadata: { ...monk.metadata, resources: [{ ...monk.metadata.resources![0], recovery }] } });
    const changed = await detail(monk.id);
    await edit(monk.id, {});
    expect((await detail(monk.id)).authoring).toEqual(changed.authoring);
    expect((await read()).build.pools).toEqual(sheet.build.pools);
    await command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: sheet.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.build.pools).toMatchObject([{ id: focus, recovery }]);
    expect(refreshed.play.spent).toEqual({ [focus]: 1 });
    await command({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: refreshed.revisions }).expect(200);
    expect((await read()).play.spent).toEqual({});
  });

  test('06-R1: Add from Compendium and relinking a feature resolve its costs immediately without a child request', async () => {
    const { create, owner, save, read, sheet, focus } = await monkWithFocus();
    const step = await create({ kind: 'classFeature', name: 'Quick Step', description: 'Pay one Focus.', level: 1,
      metadata: { consumes: [{ resourceKey: 'focus', amount: 1 }], attunementLimit: 4 } });
    const other = await create({ kind: 'classFeature', name: 'Balance', description: 'Stand firm.', level: 1 });
    const id = 'feature-step' as PcFeatureId;
    const link = async (before: PcSheet, option: PcCatalogOptionDetail) => {
      const feature = { id, name: option.name, category: 'class' as const, classId: ID, choices: [], paragraphs: [],
        poolIds: before.build.features.find(entry => entry.id === id)?.poolIds,
        source: { name: option.name, catalogId: option.id, applied: ['consumes.forged', 'unlinked.focus'] } };
      const features = [...before.build.features.filter(entry => entry.id !== id), feature];
      await save({ expectedRevision: before.revisions.build, build: { ...before.build, features } }, owner.token).expect(200);
      return read();
    };
    const added = await link(sheet, step);
    const expected = { id, source: { catalogId: step.id, applied: ['attunement.4', 'consumes.focus'] }, poolIds: [focus] };
    expect(added.build.features.at(-1)).toMatchObject(expected);
    const changed = await link(added, other);
    expect(changed.build.features.at(-1)?.poolIds ?? []).toEqual([]);
    const relinked = await link(changed, step);
    expect(relinked.build.features.at(-1)).toMatchObject(expected);
    expect(relinked.play.spent).toEqual({});
  });

  // 13-F001: Features → Add with the default "Its own class" names no class: the server records the one class holding the
  // feature's parent, so its cost links the class pool, with or without an acquire request of its own.
  describe('a cost-bearing feature added with its own class (13-F001)', () => {
    const flurryOf = async (made: Awaited<ReturnType<typeof monkWithFocus>>, extra: object = {}) => made.create({
      kind: 'classFeature', name: 'Flurry of Blows', description: 'Spend one Focus Point.', level: 2, parentId: made.monk.id,
      metadata: { consumes: [{ resourceKey: 'focus', amount: 1 }], ...extra },
    });
    const added = (option: PcCatalogOptionDetail): PcFeature => ({ id: 'feature-flurry' as PcFeatureId, name: option.name, category: 'class',
      source: { name: option.name, catalogId: option.id }, choices: [], paragraphs: [] });
    /** The player's Add as the form sends it: the feature without a class, and its request when the plan has a line. */
    const add = async (made: Awaited<ReturnType<typeof monkWithFocus>>, option: PcCatalogOptionDetail, before: PcSheet) => {
      const feature = added(option);
      const build = { ...before.build, features: [...before.build.features, feature] };
      const keys = resolveAcquirePlan(option, { build, entity: before.entity, featureId: feature.id, characterLevel: 2 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      const acquire = keys.length ? [{ optionId: option.id, featureId: feature.id, keys }] : undefined;
      await made.save({ expectedRevision: before.revisions.build, build, ...acquire ? { acquire } : {} }, made.owner.token).expect(200);
      return { sheet: await made.read(), keys };
    };

    test('sole Monk 2, no request (no plan line): Flurry of Blows records the Monk and links Focus Points after GET', async () => {
      const made = await monkWithFocus();
      const two = (await made.save(made.levelTo(made.sheet, made.monk, 2)).expect(200)).body as PcSheet;
      const flurry = await made.detail((await flurryOf(made)).id, made.owner.token);
      const { sheet, keys } = await add(made, flurry, two);
      expect(keys).toEqual([]);
      expect(sheet.build.features.find(feature => feature.id === 'feature-flurry')).toMatchObject({ classId: ID, poolIds: [made.focus] });
      expect((await made.read(made.gm.token)).build.features.find(feature => feature.id === 'feature-flurry')).toMatchObject({ classId: ID, poolIds: [made.focus] });
    });

    test('sole Monk 2, with a request (a counter of its own): the acquisition records the Monk and links Focus Points', async () => {
      const made = await monkWithFocus();
      const two = (await made.save(made.levelTo(made.sheet, made.monk, 2)).expect(200)).body as PcSheet;
      const flurry = await made.detail((await flurryOf(made, { resources: [{ key: 'flurries', label: 'Flurries', capacity: { kind: 'fixed', amount: 2 }, recovery: [{ on: 'long', kind: 'all' }] }] })).id, made.owner.token);
      const { sheet, keys } = await add(made, flurry, two);
      expect(keys).toHaveLength(1);
      const feature = sheet.build.features.find(entry => entry.id === 'feature-flurry');
      expect(feature?.classId).toBe(ID);
      expect(feature?.poolIds).toContain(made.focus);
    });

    test('two classes holding the parent: the owner is ambiguous and the cost stays unlinked', async () => {
      const made = await monkWithFocus();
      const second = 'second' as PcClassId;
      const [entry] = made.sheet.build.classes;
      const build = { ...made.sheet.build, classes: [entry, { ...entry, id: second, level: 1 }],
        levels: [...made.sheet.build.levels ?? [], { level: 2, classId: second, spells: [] }] };
      const both = (await made.save({ expectedRevision: made.sheet.revisions.build, build }).expect(200)).body as PcSheet;
      const flurry = await made.detail((await flurryOf(made)).id, made.owner.token);
      const { sheet } = await add(made, flurry, both);
      const feature = sheet.build.features.find(entry => entry.id === 'feature-flurry');
      expect(feature?.classId).toBeUndefined();
      expect(feature?.poolIds ?? []).toEqual([]);
    });

    test('an explicit unlink of the added Flurry survives level-up', async () => {
      const made = await monkWithFocus();
      const two = (await made.save(made.levelTo(made.sheet, made.monk, 2)).expect(200)).body as PcSheet;
      const flurry = await made.detail((await flurryOf(made)).id, made.owner.token);
      const { sheet } = await add(made, flurry, two);
      const features = sheet.build.features.map(entry => entry.id === 'feature-flurry' ? { ...entry, poolIds: [] } : entry);
      await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features } }, made.owner.token).expect(200);
      const three = (await made.save(made.levelTo(await made.read(), made.monk, 3)).expect(200)).body as PcSheet;
      expect(three.build.features.find(entry => entry.id === 'feature-flurry')).toMatchObject({ classId: ID, poolIds: [] });
      expect((await made.read()).build.features.find(entry => entry.id === 'feature-flurry')?.poolIds).toEqual([]);
    });
  });

  test('06-R2: untracking Focus survives level-up and refresh until the feature is reacquired', async () => {
    const { monk, strike, sheet, focus, owner, save, read, levelTo, edit, command } = await monkWithFocus();
    const [feature] = sheet.build.features;
    expect(feature.poolIds).toEqual([focus]);
    await command({ kind: 'spendPool', expected: { build: sheet.revisions.build, play: sheet.revisions.play }, poolId: focus, amount: 1 }).expect(200);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [{ ...feature, poolIds: [] }] } }, owner.token).expect(200);
    const unlinked = await read();
    expect(unlinked.build.features[0].poolIds).toEqual([]);
    await save(levelTo(unlinked, monk, 2)).expect(200);
    const two = await read();
    expect(two.build.features[0].poolIds).toEqual([]);
    expect(two.calculated.pools.find(pool => pool.id === focus)).toMatchObject({ current: 1, capacity: 2 });
    await edit(strike.id, { description: 'Spend one Focus Point.' });
    await command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: two.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.build.features[0].poolIds).toEqual([]);
    await edit(monk.id, { description: 'New discipline.' });
    await command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: refreshed.revisions.build } }).expect(200);
    const held = await read();
    expect(held.build.features[0].poolIds).toEqual([]);
    await save({ expectedRevision: held.revisions.build, build: { ...held.build, features: [] } }, owner.token).expect(200);
    await save(levelTo(await read(), monk, 2)).expect(200);
    const reacquired = await read();
    expect(reacquired.build.features).toMatchObject([{ source: { catalogId: strike.id }, poolIds: [focus] }]);
    expect(reacquired.play.spent).toEqual({ [focus]: 1 });
  });

  test('a hidden consumer can stop tracking uses without taking its class pool with it', async () => {
    const { strike, focus, hide, read, owner, save } = await monkWithFocus();
    await hide(strike.id);
    const hidden = await read();
    const [feature] = hidden.build.features;
    expect(feature.source.catalogId).toBeUndefined();
    expect(feature.source.applied).toBeUndefined();
    // The editor cannot identify the last link as borrowed without the hidden marks.
    await save({ expectedRevision: hidden.revisions.build, build: { ...hidden.build, features: [{ ...feature, poolIds: [] }], pools: [] } }, owner.token).expect(200);
    const saved = await read();
    expect(saved.build.pools.map(pool => pool.id)).toEqual([focus]);
    expect(saved.build.features[0].poolIds).toEqual([]);
    expect(saved.build.features[0].source.applied).toBeUndefined();
  });

  test('a parent-only consumer keeps its grants and shares the class counter through spend, removal, rest and Undo', async () => {
    const { create, detail, levelTo, read, save, command, owner } = await setup();
    const strike = await create({ kind: 'classFeature', name: 'Focused Strike', description: 'Pay one Focus.', level: 2, metadata: {
      consumes: [{ resourceKey: 'focus', amount: 1 }], attunementLimit: 4,
      proficiencies: [{ kind: 'save', value: 'wis', label: 'Wisdom', grantId: 'save-wis' }],
    } });
    const metabolism = await create({ kind: 'classFeature', name: 'Uncanny Metabolism', description: 'Recover Focus.', level: 2, metadata: {
      resources: [{ key: 'metabolism', label: 'Uncanny Metabolism', capacity: { kind: 'fixed', amount: 1 }, recovery: [{ on: 'long', kind: 'all' }] }],
    } });
    const monk = await detail((await create({ kind: 'class', name: 'Monk', description: 'Discipline.', metadata: {
      resources: [{ key: 'focus', label: 'Focus Points', capacity: { kind: 'table', by: 'classLevel', table: [0, 2, 3] }, recovery: [{ on: 'long', kind: 'all' }] }],
    }, references: [strike, metabolism].map(feature => ({ relation: 'progression', optionId: feature.id, level: 2 })) })).id);
    const first = levelTo(await read(), monk, 1);
    first.build.saves.wis = { rank: 'proficient' };
    const one = (await save(first).expect(200)).body as PcSheet;
    const two = levelTo(one, monk, 2);
    // Strike's only training is already held. Only Metabolism needs a child confirmation.
    await save({ ...two, acquire: [...two.acquire, { optionId: metabolism.id, classId: ID, keys: [`${metabolism.id}:pool:metabolism`] }] }).expect(200);
    const sheet = await read();
    const [focus, use] = sheet.build.pools;
    expect(sheet.build.features).toMatchObject([
      { classId: ID, source: { catalogId: strike.id }, poolIds: [focus.id] },
      { classId: ID, source: { catalogId: metabolism.id }, poolIds: [use.id] },
    ]);
    expect(sheet.calculated.attunement.limit).toBe(4);
    expect(sheet.play.spent).toEqual({});
    for (const pool of [focus, use]) {
      const { build, play } = (await read()).revisions;
      await command({ kind: 'spendPool', expected: { build, play }, poolId: pool.id, amount: 1 }).expect(200);
    }
    const spent = await read();
    expect(spent.play.spent).toEqual({ [focus.id]: 1, [use.id]: 1 });
    // The feature editor omits the last referenced pool when removing the consumer.
    await save({ expectedRevision: spent.revisions.build, build: { ...spent.build, features: spent.build.features.slice(1), pools: [use] } }, owner.token).expect(200);
    const removed = await read();
    expect(removed.build.saves.wis?.rank).toBe('proficient');
    expect(removed.calculated.attunement.limit).toBe(3);
    expect(removed.calculated.pools.find(pool => pool.id === focus.id)).toMatchObject({ current: 1, capacity: 2 });
    await command({ kind: 'rest', expected: { build: removed.revisions.build, play: removed.revisions.play }, rest: { kind: 'long', completed: true } }).expect(200);
    const rested = await read();
    expect(rested.play.spent).toEqual({});
    const undo = resolveChangePlan(rested, { kind: 'removeLevels', fromLevel: 2 }, new Map([monk, metabolism, strike].map(option => [option.id, option])));
    await save({ expectedRevision: rested.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.pools).toEqual([]);
    expect(after.build.features).toEqual([]);
    expect(after.build.classes[0].level).toBe(1);
  });

  test('an imported Wizard keeps one linked tracker across resaves, a failed rest, recovery and reload, until replaced', async () => {
    const { create, detail, levelTo, read, save, command } = await setup();
    const { rows, invalid } = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/wizard.json', data: {
        class: [{ name: 'Wizard', source: 'XPHB', hd: { number: 1, faces: 6 }, casterProgression: 'full', spellcastingAbility: 'int',
          preparedSpellsProgression: [4, 5, 6] }],
        classFeature: [{ name: 'Arcane Recovery', source: 'XPHB', className: 'Wizard', classSource: 'XPHB', level: 1 }],
      } }],
      feats: { feat: [] }, backgrounds: { background: [] }, races: { race: [] }, optionalFeatures: { optionalfeature: [] },
    });
    expect(invalid).toEqual([]);
    const recovery = await create({ kind: 'classFeature', name: 'Arcane Recovery', level: 1, description: 'Recover slots.',
      metadata: rows.find(row => row.kind === 'classFeature')!.content.metadata });
    const wizard = await create({ kind: 'class', name: 'Wizard', description: 'Wizard rules.',
      metadata: rows.find(row => row.kind === 'class')!.content.metadata, references: [{ relation: 'progression', optionId: recovery.id, level: 1 }] });
    const tracker = `arcane-recovery:${ID}`;
    const acquired = (await save(levelTo(await read(), await detail(wizard.id), 3)).expect(200)).body as PcSheet;
    expect(acquired.build.classes[0].rules?.arcaneRecovery).toBe(true);
    expect(acquired.build.features).toMatchObject([{ source: { catalogId: recovery.id }, classId: ID, poolIds: [tracker] }]);
    expect(acquired.build.pools).toEqual([]);
    expect(acquired.calculated.pools.filter(pool => pool.kind === 'arcaneRecovery')).toMatchObject([{ id: tracker, current: 1 }]);
    const entry = acquired.build.classes[0];
    await save({ expectedRevision: acquired.revisions.build, build: { ...acquired.build, story: { notes: 'New notes' },
      classes: [{ ...entry, rules: { arcaneRecovery: false } }] } }).expect(200);
    const saved = await read();
    expect(saved.build.classes[0]).toEqual(entry);
    const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });
    for (const poolId of ['slot:1', 'slot:2']) {
      await command({ kind: 'spendPool', expected: expected(await read()), poolId, amount: 1 }).expect(200);
    }
    const spent = await read();
    const slots = [{ poolId: 'slot:1', amount: 1 }, { poolId: 'slot:2', amount: 1 }];
    const rest = (sheet: PcSheet, picks: typeof slots) => command({ kind: 'rest', expected: expected(sheet),
      rest: { kind: 'short', completed: true, arcaneRecovery: { classId: ID, slots: picks } } });
    await rest(spent, slots).expect(409);
    expect(await read()).toMatchObject({ revisions: spent.revisions, play: spent.play });
    await rest(spent, slots.slice(1)).expect(200);
    const recovered = await read();
    expect(recovered.play.spent).toEqual({ 'slot:1': 1, [tracker]: 1 });
    await rest(recovered, slots.slice(0, 1)).expect(409);
    await command({ kind: 'rest', expected: expected(recovered), rest: { kind: 'long', completed: true } }).expect(200);
    const rested = await read();
    expect(rested.play.spent).toEqual({});
    const other = await create({ kind: 'class', name: 'Scholar', description: 'No recovery.', metadata: { spellcasting: entry.rules!.spellcasting } });
    const replaced = (await save({ expectedRevision: rested.revisions.build, build: {
      ...rested.build, classes: [{ ...entry, origin: pcBuildOrigin(other) }], features: [], spellSources: [],
    }, acquire: [{ optionId: other.id, classId: ID, keys: [`${other.id}:classRules:class`] }] }).expect(200)).body as PcSheet;
    const forged = (await save({ expectedRevision: replaced.revisions.build, build: {
      ...replaced.build, classes: [{ ...replaced.build.classes[0], rules: entry.rules }],
    } }).expect(200)).body as PcSheet;
    for (const sheet of [replaced, forged, await read()]) {
      expect(sheet.build.classes[0].rules).toEqual({ spellcasting: entry.rules?.spellcasting });
      expect(sheet.calculated.pools.some(pool => pool.kind === 'arcaneRecovery')).toBe(false);
    }
  });
});

// 09-R2: a feature's typed training fallback of two tools, saved the way the client sends it (one selection per real value under
// its own stable key, every new value as a training line), applied by the real server and read back after a reload.
describe('a feature\'s typed training answer through the real save (09-R2)', () => {
  const field = async () => {
    const world = await setup();
    const kit = await world.detail((await world.create({
      kind: 'feat', name: 'Field Kit', description: 'Two tools.',
      choices: [
        { key: 'tools', label: 'Field tools', kind: 'manual', text: 'Name two tools.', training: { kind: 'tool', count: 2 } },
        { key: 'motto', label: 'Motto', kind: 'manual', text: 'Your motto.' },
      ],
    })).id);
    const pick = (...values: [string, string][]): PcFeatureChoice => ({ key: 'tools', selections: values.map(([key, label]) => ({ key, label })) });
    const keysOf = (build: PcBuild, entity: PcSheet['entity'], selections: PcFeatureChoice[], featureId?: PcFeatureId) =>
      resolveAcquirePlan(kit, { build, entity, characterLevel: 1, selections, ...(featureId ? { featureId } : {}) }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    /** The first save: the feature itself with its answers. */
    const add = async (selections: PcFeatureChoice[]) => {
      const first = await world.read();
      const keys = keysOf({ ...first.build, features: [] }, first.entity, selections);
      return world.save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{ optionId: kit.id, selections, keys }] }, world.owner.token);
    };
    /** Edit choices / Edit feature: the build with the new answers and the acquire request `trainingAcquire` makes: only the new picks' lines. */
    const edit = async (selections: PcFeatureChoice[], kept: string[]) => {
      const sheet = await world.read();
      const feature = sheet.build.features[0];
      const keys = keysOf(sheet.build, sheet.entity, selections, feature.id).filter(key => !kept.some(value => key.endsWith(`.${value}`)));
      const build = { ...sheet.build, features: [{ ...feature, choices: selections }] };
      return world.save({ expectedRevision: sheet.revisions.build, build, acquire: keys.length === 0 ? [] : [{ optionId: kit.id, featureId: feature.id, selections, keys }] }, world.owner.token);
    };
    return { ...world, kit, pick, add, edit };
  };

  test('Horn and Viol typed on a new feature are two selections with their own keys, both applied and kept after a reload; the old shared key is refused', async () => {
    const { add, pick, read, kit, owner, save } = await field();
    const first = await read();
    const refused = await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{
      optionId: kit.id, selections: [{ key: 'tools', selections: [{ key: 'manual', label: 'Horn' }, { key: 'manual', label: 'Viol' }] }],
      keys: [`${kit.id}:feature:${kit.id}`],
    }] }, owner.token);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toMatch(/repeated/);

    await add([pick(['horn', 'Horn'], ['viol', 'Viol'])]).then(response => expect(response.status).toBe(200));
    const saved = await read();
    expect(saved.build.training.tools).toEqual(['Horn', 'Viol']);
    expect(saved.build.features[0].choices).toEqual([pick(['horn', 'Horn'], ['viol', 'Viol'])]);
  });

  test('Edit choices with Horn kept and Viol replacing Lute applies Viol and releases Lute; only-Viol releases Horn too; a changed note alone acquires nothing', async () => {
    const { add, edit, pick, read } = await field();
    expect((await add([pick(['horn', 'Horn'], ['lute', 'Lute'])])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['Horn', 'Lute']);

    expect((await edit([pick(['horn', 'Horn'], ['viol', 'Viol'])], ['horn'])).status).toBe(200);
    const swapped = await read();
    expect(swapped.build.training.tools).toEqual(['Horn', 'Viol']);
    expect(swapped.build.features[0].choices).toEqual([pick(['horn', 'Horn'], ['viol', 'Viol'])]);

    expect((await edit([pick(['viol', 'Viol'])], ['viol'])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['Viol']);

    const withNote: PcFeatureChoice[] = [pick(['viol', 'Viol']), { key: 'motto', selections: [{ key: 'manual', label: 'Steady' }] }];
    expect((await edit(withNote, ['viol'])).status).toBe(200);
    const noted = await read();
    expect(noted.build.training.tools).toEqual(['Viol']);
    expect(noted.build.features[0].choices).toEqual(withNote);
  });

  test('09-R8: Hebrew, mixed-script and long common-prefix names each save under their own bounded key, reload, are replaced and are removed', async () => {
    const { add, edit, pick, read, save, owner } = await field();
    const prefix = 'Ensemble '.repeat(30);
    const keyOf = (name: string) => pcTrainingKey(name);
    const hebrew = pick([keyOf('חליל'), 'חליל'], [keyOf('תוף'), 'תוף']);
    expect(hebrew.selections.map(entry => entry.key)).toEqual(['חליל', 'תוף']);
    expect((await add([hebrew])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['חליל', 'תוף']);
    expect((await read()).build.features[0].choices).toEqual([hebrew]);

    // Replace one with a mixed-script name, then the pair with two long names that share a long prefix.
    const mixed = pick([keyOf('חליל'), 'חליל'], [keyOf('Horn חליל'), 'Horn חליל']);
    expect((await edit([mixed], ['חליל'])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['חליל', 'Horn חליל']);

    const long = pick([keyOf(`${prefix}one`), `${prefix}one`], [keyOf(`${prefix}two`), `${prefix}two`]);
    expect(new Set(long.selections.map(entry => entry.key)).size).toBe(2);
    expect(long.selections.every(entry => entry.key.length <= 64)).toBe(true);
    expect((await edit([long], [])).status).toBe(200);
    const reloaded = await read();
    expect(reloaded.build.training.tools).toEqual([`${prefix}one`, `${prefix}two`]);
    expect(reloaded.build.features[0].choices).toEqual([long]);

    // The same names again change nothing, and ordinary Horn/horn/Viol still work beside them.
    expect((await edit([long], long.selections.map(entry => entry.key))).status).toBe(200);
    expect((await edit([pick(['horn', 'Horn'], ['viol', 'Viol'])], [])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['Horn', 'Viol']);

    // Names without letters or numbers, and a long name ending in digits, each keep a hash key through save, reload, replacement and removal.
    const odd = ['🎵', '🎹'];
    const oddPick = pick([keyOf(odd[0]), odd[0]], [keyOf(odd[1]), odd[1]]);
    expect(oddPick.selections.every(entry => /^#[0-9a-z]{11}$/.test(entry.key))).toBe(true);
    expect((await edit([oddPick], [])).status).toBe(200);
    expect((await read()).build.features[0].choices).toEqual([oddPick]);
    expect((await read()).build.training.tools).toEqual(expect.arrayContaining(odd));
    const digits = `${'a'.repeat(200)}32531`;
    const swapped = pick([keyOf('!!!'), '!!!'], [keyOf(digits), digits]);
    expect((await edit([swapped], oddPick.selections.map(entry => entry.key))).status).toBe(200);
    expect((await read()).build.features[0].choices).toEqual([swapped]);
    expect((await read()).build.training.tools).toEqual(expect.arrayContaining(['!!!', digits]));
    expect((await read()).build.training.tools).not.toContain('🎵');

    // Removing the feature releases what its answer gave.
    expect((await edit([hebrew], [])).status).toBe(200);
    const sheet = await read();
    expect(sheet.build.training.tools).toEqual(['חליל', 'תוף']);
    expect((await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [] } }, owner.token)).status).toBe(200);
    expect((await read()).build.training.tools).toEqual([]);
  });

  test('a value that is no destination value, or three tools for two places, is refused and nothing is stored', async () => {
    const { add, pick, stored } = await field();
    const before = await stored();
    expect((await add([pick(['horn', 'Horn'], ['viol', 'Viol'], ['lute', 'Lute'])])).status).toBe(400);
    expect(await stored()).toEqual(before);
  });
});

describe('initiative and movement from accepted owners through the real save (08)', () => {
  /** The request a client sends: every line its preview ticks, or those `keep` allows. */
  const take = (option: PcCatalogOptionDetail, sheet: PcSheet, build = sheet.build, keep: (key: string) => boolean = () => true): PcAcquireRequest => ({
    optionId: option.id,
    keys: resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key).filter(keep),
  });
  const owlinInput = (patch: Partial<PcCatalogCreateInput['metadata']> = {}): PcCatalogCreateInput => ({
    kind: 'species', name: 'Owlin', description: 'Feathered.', metadata: { speeds: { walk: 30 }, walkingSpeeds: [{ mode: 'fly' }], ...patch },
  });
  const withOwlin = async (made: Awaited<ReturnType<typeof setup>>) => {
    const owlin = await made.detail((await made.create(owlinInput())).id);
    const first = await made.read();
    const build = { ...first.build, species: pcBuildOrigin(owlin) };
    const taken = (await made.save({ expectedRevision: first.revisions.build, build, acquire: [take(owlin, first, build)] }).expect(200)).body as PcSheet;
    return { owlin, taken };
  };

  test('08-R1: a player reads the initiative and flight of hidden owners as the GM does, through an unchanged save, a command and last removal', async () => {
    const made = await setup();
    const alert = await made.detail((await made.create({ kind: 'feat', name: 'Alert', description: 'Ready.', metadata: { initiative: 'proficiency' } })).id);
    const { owlin, taken } = await withOwlin(made);
    await made.save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [take(alert, taken)] }).expect(200);
    const gmBefore = await made.read(made.gm.token);
    // DEX 14 (+2) and proficiency +2: the GM reads 4, and flight equal to the 30-foot walk.
    expect([gmBefore.calculated.initiative.total, gmBefore.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);
    await made.hide(alert.id);
    await made.hide(owlin.id);

    const player = await made.read();
    expect(player.build.features[0].source).toEqual({ name: 'Alert', book: 'homebrew', applied: ['effect.initiative=proficiency'] });
    expect(player.build.species).toMatchObject({ name: 'Owlin', applied: ['effect.walking=fly'] });
    expect(player.build.species).not.toHaveProperty('catalogId');
    expect([player.calculated.initiative.total, player.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);
    const gm = await made.read(made.gm.token);
    expect([gm.calculated.initiative.total, gm.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);

    const resent = (await made.save({ expectedRevision: player.revisions.build, build: player.build }, made.owner.token).expect(200)).body as PcSheet;
    expect([resent.calculated.initiative.total, resent.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);
    const kept = await made.stored();
    expect(kept?.build.features[0].source).toMatchObject({ catalogId: alert.id, applied: ['effect.initiative=proficiency'] });
    expect(kept?.build.species).toMatchObject({ catalogId: owlin.id, applied: ['speed.walk.30', 'effect.walking=fly'] });

    const inspired = (await made.command({ kind: 'setInspiration', inspired: true, expected: { play: resent.revisions.play } }).expect(200)).body as PcSheet;
    expect([inspired.calculated.initiative.total, inspired.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);

    // A typed copy sent with the marks of a hidden owner grants nothing: only the restored stored owner holds them.
    const forged = { ...resent.build, features: [{ ...resent.build.features[0], name: 'Alerted', source: { ...resent.build.features[0].source, name: 'Alerted' } }] };
    const typed = (await made.save({ expectedRevision: resent.revisions.build, build: forged }, made.owner.token).expect(200)).body as PcSheet;
    expect([typed.build.features[0].source, typed.calculated.initiative.total]).toEqual([{ name: 'Alerted', book: 'homebrew' }, 2]);
    const removed = (await made.save({ expectedRevision: typed.revisions.build, build: { ...typed.build, features: [] } }, made.owner.token).expect(200)).body as PcSheet;
    expect(removed.calculated.initiative.total).toBe(2);
    expect((await made.read(made.gm.token)).calculated.initiative.total).toBe(2);
  });

  test('08-R5: taking only a new walk on a held species keeps its accepted flight; the explicit refresh then reconciles revision and marks', async () => {
    const made = await setup();
    const { owlin, taken } = await withOwlin(made);
    expect(taken.build.species).toMatchObject({ catalogRevision: owlin.revision, applied: ['speed.walk.30', 'effect.walking=fly'] });
    // The catalog drops the flight, grants initiative and raises the walk.
    await made.edit(owlin.id, { metadata: { speeds: { walk: 35 }, initiative: 'proficiency' } });
    const revised = await made.detail(owlin.id);
    const walk = take(revised, taken, taken.build, key => key === `${owlin.id}:speed:walk`);
    expect(walk.keys).toEqual([`${owlin.id}:speed:walk`]);
    const walked = (await made.save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [walk] }).expect(200)).body as PcSheet;
    expect(walked.build.species).toMatchObject({ catalogRevision: owlin.revision, applied: ['effect.walking=fly', 'speed.walk.35'] });
    expect([walked.calculated.speeds, walked.calculated.initiative.total]).toEqual([{ walk: 35, fly: 35 }, 2]);

    const refreshed = (await made.command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: walked.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.build.species).toMatchObject({ catalogRevision: revised.revision, applied: ['speed.walk.35', 'effect.initiative=proficiency'] });
    expect([refreshed.calculated.speeds, refreshed.calculated.initiative.total]).toEqual([{ walk: 35 }, 4]);
  });
});

describe('imported fixed PHB spell grants', () => {
  const printing = async (name: string, level = 1, source = 'XPHB', alias: string[] = []) => {
    const { results } = await import5eToolsSpells([{
      name, source, level, alias, school: 'V', time: [{ number: 1, unit: 'action' }],
      range: { type: 'point', distance: { type: 'feet', amount: 60 } }, components: { v: true },
      duration: [{ type: 'instant' }], entries: [`${source} rules.`],
    }]);
    expect(results[0].status).toBe('inserted');
    return results[0].spellId!;
  };

  async function catalog() {
    const made = await setup();
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-artificer.json', data: {
        class: [{ name: 'Artificer', source: 'EFA', hd: { number: 1, faces: 8 }, casterProgression: 'artificer', spellcastingAbility: 'int',
          preparedSpellsProgression: [2, 3, 4, 5, 6] }],
        subclass: [{ name: 'Armorer', shortName: 'Armorer', className: 'Artificer', classSource: 'EFA', source: 'TCE', edition: 'classic',
          additionalSpells: [{ prepared: { 3: ['magic missile', 'thunderwave'], 5: ['mirror image', 'shatter'] } }],
          subclassFeatures: ['Tools of the Trade|Artificer|TCE|Armorer|TCE|3'] }],
        subclassFeature: [{ name: 'Tools of the Trade', className: 'Artificer', classSource: 'TCE', source: 'TCE',
          subclassShortName: 'Armorer', subclassSource: 'TCE', level: 3, entries: ['Training.'] }],
      } }],
      feats: { feat: [{ name: 'Storm Gift', source: 'XPHB', edition: 'one', additionalSpells: [{ innate: { _: ['thunderwave'] } }] }] },
      itemsBase: { baseitem: [{ name: "Leatherworker's Tools", type: 'AT', source: 'PHB' }] },
      backgrounds: { background: [] }, races: { race: [] }, optionalFeatures: { optionalfeature: [] },
    });
    expect(plan.invalid).toEqual([]);
    await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false });
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, kind FROM pc_catalog_options');
    const detail = (kind: string) => made.detail(rows.find(row => row.kind === kind)!.id as number);
    const [artificer, armorer, tools, gift] = await Promise.all([detail('class'), detail('subclass'), detail('subclassFeature'), detail('feat')]);
    return { ...made, artificer, armorer, tools, gift };
  }

  const take = (option: PcCatalogOptionDetail, build: PcBuild, level: number, selections?: PcFeatureChoice[]): PcAcquireRequest => {
    const classId = option.kind === 'feat' ? undefined : ID;
    const { lines } = resolveAcquirePlan(option, { build, characterLevel: level, classId, selections });
    return { optionId: option.id, classId, selections, keys: lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) };
  };

  test('Elyra keeps her Armorer printings through retry, re-confirmation and Undo, then loses only that subclass’s grants', async () => {
    const { read, save, levelTo, artificer, armorer, tools, gift, command } = await catalog();
    const missile = await printing('Magic Missile');
    const wave = await printing('Thunderwave');
    const mirror = await printing('Mirror Image', 2);
    const start = levelTo(await read(), artificer, 2);
    const prior = ["Smith's Tools", 'Flute'];
    start.build.training.tools = prior;
    await save(start).expect(200);
    const three = levelTo(await read(), artificer, 3);
    three.build.classes[0].subclass = pcBuildOrigin(armorer);
    const selections = [{ key: 'tool-instead', selections: [{ key: 'tool:leatherworker-s-tools', label: "Leatherworker's Tools" }] }];
    const subclass = take(armorer, three.build, 3);
    await save({ ...three, acquire: [...three.acquire, subclass, take(tools, three.build, 3, selections), take(gift, three.build, 3)] }).expect(200);
    const held = await read();
    expect(held.build.training).toMatchObject({ armor: ['Heavy'], tools: [...prior, "Leatherworker's Tools"] });
    expect(held.build.features.find(row => row.source.catalogId === tools.id)?.choices).toMatchObject(selections);
    const [source, independent] = held.build.spellSources;
    expect(source.spells).toMatchObject([
      { spellId: missile, source: 'XPHB', name: 'Magic Missile', availability: 'alwaysPrepared' },
      { spellId: wave, source: 'XPHB', name: 'Thunderwave', availability: 'alwaysPrepared' },
    ]);
    expect(independent.spells).toMatchObject([{ spellId: wave, source: 'XPHB' }]);
    expect(pcSpellMarks(held.build.classes[0].subclass).map(mark => mark.id)).toEqual(source.spells.map(spell => spell.id));

    const five = levelTo(held, artificer, 5);
    const more = take(armorer, five.build, 5);
    const attempt = { ...five, acquire: [...five.acquire, more] };
    expect((await save(attempt).expect(400)).body.details).toEqual([{ path: 'acquire.1.keys.1', message: 'The spell is not available.' }]);
    expect(await read()).toMatchObject({ revisions: held.revisions, build: held.build });
    const shatter = await printing('Shatter', 2);
    await save(attempt).expect(200);
    const saved = await read();
    const spells = saved.build.spellSources[0].spells;
    expect(spells).toMatchObject([...source.spells,
      { spellId: mirror, source: 'XPHB', level: 2, availability: 'alwaysPrepared' },
      { spellId: shatter, source: 'XPHB', level: 2, availability: 'alwaysPrepared' },
    ]);

    await printing('Thunderwave', 1, 'PHB');
    await save({ expectedRevision: saved.revisions.build, build: saved.build, acquire: [subclass, more] }).expect(200);
    const again = await read();
    expect(again.build.spellSources).toEqual(saved.build.spellSources);
    expect(again.build.classes[0].subclass).toEqual(saved.build.classes[0].subclass);
    await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: again.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.build.spellSources).toEqual(saved.build.spellSources);

    const options = new Map([artificer, armorer, tools, gift].map(option => [option.id, option]));
    const undo = resolveChangePlan(refreshed, { kind: 'removeLevels', fromLevel: 5 }, options);
    await save({ build: undo.build, expectedRevision: refreshed.revisions.build }).expect(200);
    const lowered = await read();
    expect(lowered.build.spellSources).toEqual([source, independent]);
    const remove = resolveChangePlan(lowered, { kind: 'subclass', classId: ID }, options);
    await save({ build: remove.build, expectedRevision: lowered.revisions.build }).expect(200);
    const left = await read();
    expect(left.build.spellSources.flatMap(row => row.spells)).toEqual(independent.spells);
    expect(left.build.training).toMatchObject({ armor: [], tools: prior });
  });

  test('a fresh grant prefers PHB even when XPHB was imported first', async () => {
    const { save, read, gift, owner } = await catalog();
    await printing('Thunderwave');
    const exact = await printing('Thunderwave', 1, 'PHB');
    const { build } = await read();
    await save({ build, expectedRevision: 0, acquire: [take(gift, build, 1)] }, owner.token).expect(200);
    expect((await read()).build.spellSources).toMatchObject([{ spells: [
      { spellId: exact, source: 'PHB', name: 'Thunderwave', details: { paragraphs: ['PHB rules.'] } },
    ] }]);
  });

  test.each([
    ['PHB', 'hidden'], ['PHB', 'elsewhere'], ['XPHB', 'hidden'], ['XPHB', 'elsewhere'],
  ])('a %s printing that is %s refuses the grant without revealing it or saving anything', async (source, scope) => {
    const { save, read, gift, http, gm, campaign, elsewhere, owner } = await catalog();
    const fallback = await printing('Thunderwave');
    const id = source === 'PHB' ? await printing('Thunderwave', 1, 'PHB') : fallback;
    const path = `/api/dnd5e/spells/${id}`;
    if (scope === 'hidden') {
      await asToken(http.put(`${path}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
    } else {
      await asToken(http.put(`${path}/campaigns`), gm.token).send({ campaignIds: [elsewhere.id] }).expect(200);
    }
    const { build, revisions } = await read();
    const request = { build, expectedRevision: 0, acquire: [take(gift, build, 1)] };
    for (const token of [owner.token, gm.token]) {
      expect((await save(request, token).expect(400)).body.details).toEqual([{ path: 'acquire.0.keys.2', message: 'The spell is not available.' }]);
    }
    expect(await read()).toMatchObject({ build, revisions });
  });

  test('XPHB aliases, renamed imports and homebrew namesakes cannot supply a grant', async () => {
    const { save, read, gift, createSpell, owner, http, gm } = await catalog();
    const { build, revisions } = await read();
    const request = { build, expectedRevision: 0, acquire: [take(gift, build, 1)] };
    const refused = async () => {
      expect((await save(request, owner.token).expect(400)).body.details).toEqual([{ path: 'acquire.0.keys.2', message: 'The spell is not available.' }]);
      expect((await read()).revisions).toEqual(revisions);
    };
    const rename = async (id: number, name: string) => {
      const path = `/api/dnd5e/spells/${id}`;
      const { spell } = (await asToken(http.get(`${path}/official`), gm.token).expect(200)).body;
      await asToken(http.put(path), gm.token).send({ ...spell, name, aliases: [] }).expect(200);
    };
    const other = await printing('Rolling Thunder', 1, 'XPHB', ['Thunderwave']);
    await refused();
    await rename(other, 'Thunderwave');
    await refused();
    await asToken(http.delete(`/api/dnd5e/spells/${other}`), gm.token).expect(204);
    await rename(await printing('Thunderwave'), 'Distant Thunder');
    await refused();
    await createSpell('Thunderwave', false, 1, false, 'XPHB');
    await refused();
  });

  test('a PHB manual reference stays unlinked and neither a stale ID nor a homebrew grant can claim XPHB', async () => {
    const { save, read, create, detail, owner, gm, http } = await setup();
    const stale = await printing('Thunderwave', 1, 'PHB');
    await asToken(http.delete(`/api/dnd5e/spells/${stale}`), gm.token).expect(204);
    await printing('Thunderwave');
    const homebrew = await detail((await create({ kind: 'feat', name: 'Echo', description: 'Magic.',
      metadata: { spellSuggestions: [{ name: 'Thunderwave', source: 'PHB', mode: 'prepared' }] },
      choices: [{ kind: 'spell', key: 'pick', label: 'Spell', count: 1, filter: { levels: [1] } }] })).id);
    const { build, revisions } = await read();
    const manual = (spellId?: number) => ({ ...build, spellSources: [{ id: 'own', origin: { name: 'Own' },
      spells: [{ id: 'wave', name: 'Thunderwave', source: 'PHB', level: 1, availability: 'alwaysPrepared', spellId }] }] });
    const grant = take(homebrew, build, 1);
    expect((await save({ expectedRevision: 0, build, acquire: [grant] }, owner.token).expect(400)).body.details)
      .toMatchObject([{ path: 'acquire.0.keys.2' }]);
    const selections = [{ key: 'pick', selections: [{ key: 'pick', label: 'Thunderwave', spellId: stale }] }];
    expect((await save({ expectedRevision: 0, build, acquire: [{ ...grant, selections }] }, owner.token).expect(400)).body.details)
      .toMatchObject([{ path: 'acquire.0.selections.0.selections.0.spellId' }]);
    expect((await save({ expectedRevision: 0, build: manual(stale) }, owner.token).expect(400)).body.details)
      .toMatchObject([{ path: 'build.spellSources.0.spells.0.spellId' }]);
    expect(await read()).toMatchObject({ revisions, build });
    await save({ expectedRevision: 0, build: manual() }, owner.token).expect(200);
    const [spell] = (await read()).build.spellSources[0].spells;
    expect(spell.source).toBe('PHB');
    expect(spell.spellId).toBeUndefined();
  });
});

describe('catalog spell grants', () => {
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const daily = { uses: 1, per: 'group', recovery: 'long' } as const;
  const pick = (key: string, spellId: number) => ({ key, selections: [{ key: 'pick', spellId, label: 'Forged' }] });

  test('Archfey gets one prepared Misty Step at three, with Pact and a private allowance retained only through explicit refresh', async () => {
    const { read, create, detail, save, owner, command, levelTo, edit, createSpell } = await setup();
    await createSpell('Misty Step', false, 2);
    const warlock = await detail((await create({ kind: 'class', name: 'Warlock', description: 'Pact.', metadata: {
      spellcasting: { ability: 'cha', progression: 'pact', preparation: 'known', countByLevel: [2, 3, 4] },
    } })).id);
    const terms = { kind: 'limited', capacity: { kind: 'ability', ability: 'cha' }, recovery: 'long', per: 'spell' } as const;
    const grant = { groupId: 'spells-1', levelBasis: 'classLevel', withSlot: true } as const;
    const step = { name: 'Misty Step', source: 'IRONVALE', level: 3, mode: 'prepared', spellGrant: grant } as const;
    const fey = await detail((await create({ kind: 'subclass', name: 'Archfey', parentId: warlock.id, description: 'Steps of the Fey.', metadata: {
      spellGroups: [{ id: 'spells-1', label: 'Magic' }], spellSuggestions: [step],
    } })).id);
    const first = await read();
    const at = (level: number) => {
      const request = levelTo(first, warlock, level);
      request.build.classes[0].subclass = pcBuildOrigin(fey);
      return request;
    };
    const three = at(3);
    const keys = resolveAcquirePlan(fey, { build: three.build, classId: ID, characterLevel: 3 }).lines.filter(line => line.apply).map(line => line.key);
    const award = { optionId: fey.id, classId: ID, keys };
    const two = at(2);
    await save({ ...two, acquire: [...two.acquire, award] }).expect(400);
    const legacy = (await save({ ...three, acquire: [...three.acquire, award] }).expect(200)).body as PcSheet;
    const [source] = legacy.build.spellSources;
    const [row] = source.spells;
    await edit(fey.id, { metadata: { ...fey.metadata, spellSuggestions: [{ ...step, spellGrant: { ...grant, terms } }] } });
    const unchanged = (await save({ build: legacy.build, expectedRevision: legacy.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(unchanged.build.spellSources).toEqual([source]);
    expect(unchanged.build.pools).toEqual([]);
    const refresh = async (sheet: PcSheet) => (await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`,
      expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    const acquired = await refresh(unchanged);
    const [pool] = acquired.build.pools;
    const poolId = pool.id;
    expect(acquired.calculated.spells).toMatchObject([{ id: row.id, prepared: true, binding: { ...terms, withSlot: true, poolId }, rights: { poolId, withSlot: true } }]);
    const cast = { kind: 'cast', spellId: row.id, sourceId: source.id };
    const used = (await command({ ...cast, expected: expected(acquired), payment: { kind: 'freeUse', poolId } }).expect(200)).body as PcSheet;
    const forged = structuredClone(used.build);
    forged.pools.push({ id: 'manual' as PcManualPoolId, label: 'Other', source: { name: 'Other' }, capacity: 2, recovery: [] });
    forged.pools[0].scaling = { kind: 'fixed', amount: 99 };
    Object.assign(forged.spellSources[0].spells[0], { binding: { kind: 'chain' }, atWill: true, freeUsePoolId: 'slot:1', note: 'Blink', attackOverride: 7, dcOverride: 16 });
    const restored = (await save({ build: forged, expectedRevision: used.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(restored.build.pools).toEqual([pool, forged.pools[1]]);
    const replay = (await save({ build: restored.build, expectedRevision: restored.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(replay.revisions).toEqual(restored.revisions);
    expect(restored.build.spellSources[0].spells).toEqual([{ ...used.build.spellSources[0].spells[0], note: 'Blink', attackOverride: 7, dcOverride: 16 }]);
    await edit(fey.id, { metadata: { ...fey.metadata, spellSuggestions: [{ ...step, spellGrant: { ...grant, terms } }] }, description: 'Updated.' });
    const kept = await refresh(restored);
    expect(kept.calculated.spells).toMatchObject([{ id: row.id, attack: 7, dc: 16, note: 'Blink', rights: { poolId } }]);
    expect(kept.calculated.pools.find(candidate => candidate.id === poolId)).toMatchObject({ current: 0, spent: 1 });
    await command({ ...cast, payment: { kind: 'slot', poolId: `pact:${ID}` }, expected: expected(kept) }).expect(200);
    const paid = await read();
    expect(paid.play.spent).toMatchObject({ [poolId]: 1, [`pact:${ID}`]: 1 });
    const undo = resolveChangePlan(paid, { kind: 'removeLevels', fromLevel: 3 }, new Map([warlock, fey].map(detail => [detail.id, detail])));
    await save({ build: undo.build, entity: undo.entity, expectedRevision: paid.revisions.build }, owner.token).expect(200);
    const after = await read();
    expect(after.calculated.spells).toEqual([]);
    expect(after.build.pools).toEqual([forged.pools[1]]);
    expect(after.play.spent[poolId]).toBeUndefined();
  });

  test('Shadow Sorcerer pays three points from the acquired class and refuses invented or transplanted bindings', async () => {
    const { read, save, owner, detail, create, levelTo, createSpell, command } = await setup();
    const sorcerer = await detail((await create({ kind: 'class', name: 'Sorcerer', description: 'Magic.', metadata: {
      spellcasting: { ability: 'cha', progression: 'full', preparation: 'known', countByLevel: [2] },
      resources: [{ key: 'sorcery-points', label: 'Sorcery Points', capacity: { kind: 'formula', by: 'classLevel', factor: 1 }, recovery: [{ on: 'long', kind: 'all' }] }],
    } })).id);
    const terms = { kind: 'resource', resourceKey: 'sorcery-points', amount: 3 } as const;
    const shadow = await detail((await create({ kind: 'subclass', name: 'Shadow', parentId: sorcerer.id, description: 'Beasts.', metadata: {
      spellGroups: [{ id: 'spells-1', label: 'Magic' }], spellSuggestions: [{ name: 'Summon Beast', source: 'IRONVALE', level: 6, mode: 'innate',
        spellGrant: { groupId: 'spells-1', terms, withSlot: false, levelBasis: 'classLevel' } }],
    } })).id);
    const six = levelTo(await read(), sorcerer, 6);
    six.build.classes[0].subclass = pcBuildOrigin(shadow);
    const keys = resolveAcquirePlan(shadow, { build: six.build, classId: ID, characterLevel: 6 }).lines.filter(line => line.apply).map(line => line.key);
    const request = { ...six, acquire: [...six.acquire, { optionId: shadow.id, classId: ID, keys }] };
    await save(request).expect(400);
    expect((await read()).revisions.build).toBe(0);
    await createSpell('Summon Beast', false, 2);
    const held = (await save(request).expect(200)).body as PcSheet;
    const [source] = held.build.spellSources;
    const [row] = source.spells;
    const [points] = held.build.pools;
    expect(held.build.pools).toHaveLength(1);
    expect(row.binding).toEqual({ ...terms, classId: ID });
    expect(row.freeUsePoolId).toBeUndefined();
    expect(held.calculated.spells).toMatchObject([{ rights: { withSlot: false, poolId: points.id } }]);
    const submit = (spells: object[], id: string = source.id) => save({
      expectedRevision: held.revisions.build, build: { ...held.build, spellSources: [{ ...source, id, spells }] },
    }, owner.token);
    await submit([row], 'other-source').expect(400);
    await submit([row, { ...row, id: 'copy' }]).expect(400);
    expect((await read()).revisions).toEqual(held.revisions);
    const restored = (await submit([{ ...row, binding: { ...terms, amount: 1, classId: 'other' }, freeUsePoolId: points.id }]).expect(200)).body as PcSheet;
    expect(restored.build.spellSources).toEqual([source]);
    const stripped = structuredClone(restored.build);
    delete stripped.spellSources[0].spells[0].binding;
    stripped.pools = [];
    await save({ expectedRevision: restored.revisions.build, build: stripped }, owner.token).expect(200);
    const saved = await read();
    expect(saved.build.spellSources).toEqual([source]);
    expect(saved.build.pools).toEqual([points]);
    const cast = { kind: 'cast', spellId: row.id, sourceId: source.id, expected: expected(saved) };
    await command({ ...cast, payment: { kind: 'freeUse', poolId: points.id } }).expect(409);
    await command({ ...cast, payment: { kind: 'resource', poolId: points.id } }).expect(200);
    const used = await read();
    expect(used.play.spent[points.id]).toBe(3);
    const build = structuredClone(used.build);
    delete build.classes[0].subclass;
    await save({ build, expectedRevision: used.revisions.build }, owner.token).expect(200);
    const removed = await read();
    expect(removed.calculated.spells).toEqual([]);
    expect(removed.play.spent[points.id]).toBe(3);
  });

  test('refresh joins a spent daily list without refilling it and reports only a withdrawn spell', async () => {
    const { save, command, read, create, detail, createSpell, edit } = await setup();
    await createSpell('Faerie Fire');
    await createSpell('Darkness', false, 2);
    const fire = { name: 'Faerie Fire', source: 'IRONVALE', mode: 'innate', spellGrant: { groupId: 'gift', daily } } as const;
    const darkness = { ...fire, name: 'Darkness' };
    const gift = await detail((await create({ kind: 'feat', name: 'Gift', description: 'Magic.', metadata: {
      spellGroups: [{ id: 'gift', label: 'Magic', ability: 'wis' }],
      spellSuggestions: [fire, { ...darkness, spellGrant: { groupId: 'gift', daily: { ...daily, per: 'spell' } } }],
    } })).id);
    const { build } = await read();
    const keys = resolveAcquirePlan(gift, { build, characterLevel: 1 }).lines.filter(row => row.apply).map(row => row.key);
    const held = (await save({ build, expectedRevision: 0, acquire: [{ optionId: gift.id, keys }] }).expect(200)).body as PcSheet;
    const [source] = held.build.spellSources;
    const [light, dark] = source.spells;
    const poolId = light.freeUsePoolId!;
    expect(dark.freeUsePoolId).not.toBe(poolId);
    const used = (await command({ kind: 'cast', sourceId: source.id, spellId: light.id,
      payment: { kind: 'freeUse', poolId }, expected: expected(held) }).expect(200)).body as PcSheet;
    const refresh = async (sheet: PcSheet) => (await command({ kind: 'refreshOrigin', originRef: `feature:${source.featureId}`,
      expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    await edit(gift.id, { metadata: { ...gift.metadata, spellSuggestions: [fire, darkness] } });
    const joined = await refresh(used);
    expect(joined.refreshIssues).toBeUndefined();
    expect(joined.build.spellSources[0].spells).toEqual([light, { ...dark, freeUsePoolId: poolId }]);
    expect(joined.build.pools).toMatchObject([{ id: poolId }]);
    expect(joined.play.spent[poolId]).toBe(1);
    await command({ kind: 'cast', sourceId: source.id, spellId: dark.id,
      payment: { kind: 'freeUse', poolId }, expected: expected(joined) }).expect(409);
    await edit(gift.id, { metadata: { ...gift.metadata, spellSuggestions: [fire] } });
    const released = await refresh(joined);
    expect(released.refreshIssues).toEqual([{ field: 'spellSources.spells', message: 'Darkness' }]);
    expect(released.play.spent[poolId]).toBe(1);
    const saved = await read();
    expect(saved.build.spellSources[0].spells).toEqual([light]);
    expect(saved.refreshIssues).toBeUndefined();
  });

  test('the selected feat grants one free cast, then a slot, without spending the independent book copy', async () => {
    const { save, command, read, create, detail, createSpell, levelTo, onList, owner, edit } = await setup();
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: {
      spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true },
    } })).id);
    const detect = await createSpell('Detect Magic', false, 1, true);
    const hidden = await createSpell('Hidden Magic', true);
    const wrong = await createSpell('Other Magic');
    await onList(detect, wizard.id);
    const option = await detail((await create({ kind: 'feat', name: 'Initiate', description: 'Magic.', metadata: {
      spellGroups: [{ id: 'gift', label: 'Magic', abilityChoiceKey: 'casting' }],
    }, choices: [
      { kind: 'ability', context: 'spellcasting', key: 'casting', label: 'Ability', count: 1, values: [{ value: 'wis', label: 'Wisdom' }] },
      { kind: 'spell', key: 'one', label: 'Spell', mode: 'innate', count: 1, filter: { levels: [1], classes: ['Wizard'] },
        spellGrant: { groupId: 'gift', daily, withSlot: true } },
    ] })).id);
    const first = await read();
    const request = levelTo(first, wizard, 1);
    const take = (spellId: number) => {
      const selections = [{ key: 'casting', selections: [{ key: 'wis', label: 'Wisdom' }] }, pick('one', spellId)];
      const keys = resolveAcquirePlan(option, { build: request.build, characterLevel: 1, selections }).lines.filter(row => row.apply).map(row => row.key);
      return { optionId: option.id, keys, selections };
    };
    const book = (spellId: number) => ({
      ...request.build, levels: [{ level: 1, classId: ID, spells: [spellId] }],
      spellSources: [{ id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, ritualFromSpellbook: true,
        spells: [{ id: 'book-copy', spellId, name: 'Forged', level: 1, availability: 'preparable', inSpellbook: true, atWill: true }] }],
    });
    const start = (featId: number, bookId: number) => save({ ...request, build: book(bookId), acquire: [...request.acquire, take(featId)] }, owner.token);
    await start(hidden, detect).expect(400);
    await start(detect, wrong).expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const sheet = (await start(detect, detect).expect(200)).body as PcSheet;
    const [bookSource, feat] = sheet.build.spellSources;
    expect(bookSource.spells).toMatchObject([{ name: 'Detect Magic', inSpellbook: true, availability: 'preparable' }]);
    expect(bookSource.spells[0].atWill).toBeUndefined();
    expect(feat).toMatchObject({ ability: 'wis', featureId: sheet.build.features[0].id, spells: [{ spellId: detect, availability: 'alwaysPrepared', withSlot: true }] });
    const poolId = feat.spells[0].freeUsePoolId!;
    const cast = { kind: 'cast', sourceId: feat.id, spellId: feat.spells[0].id };
    const free = { ...cast, payment: { kind: 'freeUse', poolId } };
    const balances = (sheet: PcSheet) => [poolId, 'slot:1'].map(id => sheet.calculated.pools.find(pool => pool.id === id)?.current);
    expect(balances(sheet)).toEqual([1, 2]);
    await command({ kind: 'cast', sourceId: 'book', spellId: 'book-copy', payment: { kind: 'ritual' }, expected: expected(sheet) }).expect(200);
    const used = (await command({ ...free, expected: expected(sheet) }).expect(200)).body as PcSheet;
    expect(balances(used)).toEqual([0, 2]);
    await command({ ...free, expected: expected(used) }).expect(409);
    expect(balances(await read())).toEqual([0, 2]);
    const paid = (await command({ ...cast, payment: { kind: 'slot', poolId: 'slot:1' }, expected: expected(used) }).expect(200)).body as PcSheet;
    expect(balances(paid)).toEqual([0, 1]);
    const rested = (await command({ kind: 'rest', expected: expected(paid), rest: { kind: 'long', completed: true } }).expect(200)).body as PcSheet;
    expect(balances(rested)).toEqual([1, 2]);
    const again = (await command({ ...free, expected: expected(rested) }).expect(200)).body as PcSheet;
    const tampered = structuredClone(again.build);
    tampered.pools[0].capacity = 99;
    Object.assign(tampered.spellSources[1].spells[0], { withSlot: false, atWill: true, freeUsePoolId: 'slot:1' });
    tampered.spellSources[1].ability = 'str';
    const restored = (await save({ build: tampered, expectedRevision: again.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(balances(restored)).toEqual([0, 2]);
    expect(restored.build.spellSources[1]).toEqual(feat);
    await edit(option.id, { choices: option.choices.map(choice => choice.kind === 'spell'
      ? { ...choice, spellGrant: { groupId: 'gift', daily, withSlot: false } } : choice) as PcCatalogCreateInput['choices'] });
    const refreshed = (await command({ kind: 'refreshOrigin', expected: { build: restored.revisions.build }, originRef: `feature:${feat.featureId}` }).expect(200)).body as PcSheet;
    expect(balances(refreshed)).toEqual([0, 2]);
    expect(refreshed.build.spellSources[1].spells[0].withSlot).toBe(false);
    await command({ ...cast, payment: { kind: 'slot', poolId: 'slot:1' }, expected: expected(refreshed) }).expect(409);
    const removed = (await save({ expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, features: [] } }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.spellSources).toEqual([bookSource]);
    expect(removed.build.pools).toEqual([]);
    expect(removed.play.spent[poolId]).toBeUndefined();
  });

  test('Warlock 11 receives a single level-six Arcanum on its own list, never from a manual slotless spell', async () => {
    const { save, command, read, create, detail, createSpell, levelTo, onList } = await setup();
    const warlock = await detail((await create({ kind: 'class', name: 'Warlock', description: 'Pact.', metadata: {
      spellcasting: { ability: 'cha', progression: 'pact', preparation: 'known', countByLevel: [10], fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }] },
    } })).id);
    const arcanum = await createSpell('Arcane Gate', false, 6);
    const second = await createSpell('Circle of Death', false, 6);
    await onList(arcanum, warlock.id);
    await onList(second, warlock.id);
    const first = await read();
    const take = (level: number, spells: number[]) => {
      const request = levelTo(first, warlock, level);
      const picks = spells.map((spellId, index) => ({ id: `pick-${index}`, spellId, name: 'Spell', level: 6, availability: 'alwaysPrepared', withSlot: false }));
      return save({ ...request, build: { ...request.build, levels: request.build.levels.map(row => row.level === level ? { ...row, spells } : row),
        spellSources: [{ id: 'pact', classId: ID, origin: { name: 'Warlock', catalogId: warlock.id },
          spells: [...picks, { id: 'manual', name: 'Manual', level: 6, availability: 'alwaysPrepared', withSlot: false }] }] } });
    };
    await take(10, [arcanum]).expect(400);
    await take(11, [arcanum, second]).expect(400);
    const saved = (await take(11, [arcanum]).expect(200)).body as PcSheet;
    expect(saved.calculated.spells).toMatchObject([{ eligible: true, withSlot: false, prepared: true }, { eligible: false }]);
    const poolId = saved.calculated.spells[0].freeUsePoolId!;
    const cast = { kind: 'cast', sourceId: 'pact', spellId: 'pick-0', payment: { kind: 'freeUse', poolId } };
    await command({ ...cast, payment: { kind: 'slot', poolId: `pact:${ID}` }, expected: expected(saved) }).expect(409);
    const used = (await command({ ...cast, expected: expected(saved) }).expect(200)).body as PcSheet;
    await command({ ...cast, expected: expected(used) }).expect(409);
    const undo = resolveChangePlan(used, { kind: 'removeLevels', fromLevel: 11 }, new Map([[warlock.id, warlock]]));
    expect(undo.drops.spentPoolIds).toEqual([poolId]);
    const lowered = (await save({ expectedRevision: used.revisions.build, build: undo.build }).expect(200)).body as PcSheet;
    expect(lowered.build.spellSources[0].spells.map(spell => spell.id)).toEqual(['manual']);
    expect(lowered.play.spent[poolId]).toBeUndefined();
  });

  test('a package switch replaces only the old branch and refuses a pick from the wrong one atomically', async () => {
    const { read, save, createSpell, create, detail, owner } = await setup();
    const spellId = await createSpell('Shield');
    const alternatives = [{ id: 'cleric', label: 'Cleric' }, { id: 'wizard', label: 'Wizard' }];
    const option = await detail((await create({ kind: 'feat', name: 'Initiate', description: 'Choose magic.', metadata: {
      groups: [{ id: 'spell-package', label: 'List', alternatives }],
      spellGroups: alternatives.map(({ id, label }) => ({ id, label, ability: id === 'cleric' ? 'wis' : 'int',
        branch: { groupId: 'spell-package', alternativeId: id } })),
    }, choices: alternatives.map(({ id }) => ({
      kind: 'spell', key: id, label: 'Spell', count: 1, mode: 'innate', filter: { levels: [1] },
      spellGrant: { groupId: id, withSlot: false, daily },
    })) })).id);
    const take = (sheet: PcSheet, branch: string, key = branch) => {
      const selections = [{ key: 'branch.spell-package', selections: [{ key: branch, label: branch }] }, pick(key, spellId)];
      const keys = resolveAcquirePlan(option, { build: sheet.build, characterLevel: 1, selections }).lines.filter(row => row.apply && !row.alreadyPresent).map(row => row.key);
      return save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: option.id, keys, selections }] }, owner.token);
    };
    const first = await read();
    await take(first, 'wizard', 'cleric').expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const held = (await take(first, 'wizard').expect(200)).body as PcSheet;
    expect(held.build.spellSources).toMatchObject([{ ability: 'int', spells: [{ spellId, withSlot: false }] }]);
    const switched = (await take(held, 'cleric').expect(200)).body as PcSheet;
    expect(switched.build.spellSources).toMatchObject([{ ability: 'wis', spells: [{ spellId, withSlot: false }] }]);
    expect(switched.build.features[0].choices.map(row => row.key)).toEqual(['branch.spell-package', 'cleric']);
    expect(switched.build.pools).toHaveLength(1);
    expect(switched.build.pools[0].id).not.toBe(held.build.pools[0].id);
  });

  test.each([
    ['an earlier book spell prepared at level 2 is the newest and is unprepared', 'book', ['Book spell 4 (no longer prepared)']],
    ['a spell learned at level 2 and prepared there goes with it, and nothing else is unprepared', 'learned', []],
    ['preparations at the new limit change nothing', 'none', []],
  ] as const)('Undo of Wizard 2 keeps the first book and copied spell, and removes only the new level awards (Q69: %s)', async (_, fifth, unprepared) => {
    const { read, save, command, createSpell, create, detail, levelTo, onList, owner, gm } = await setup();
    const put = (body: object) => save(body, owner.token);
    await command({ kind: 'grantLevel', level: 2, expected: { play: 0 } }, gm.token).expect(200);
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: {
      spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true },
    } })).id);
    const picks: { name: string; spellId: number; id: string; level: number; availability: string; inSpellbook: boolean }[] = [];
    for (let index = 0; index < 9; index++) {
      const name = `Book spell ${index}`;
      const spellId = await createSpell(name);
      await onList(spellId, wizard.id);
      picks.push({ name, spellId, id: `book-${index}`, level: 1, availability: 'preparable', inSpellbook: true });
    }
    const first = await read();
    const request = levelTo(first, wizard, 1);
    const book = picks.slice(0, 6);
    const source = { id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, spells: book, ritualFromSpellbook: true };
    const start = (spells: typeof picks) => put({ ...request, build: { ...request.build, spellSources: [{ ...source, spells }],
      levels: [{ classId: ID, level: 1, spells: spells.map(row => row.spellId) }] } });
    await start(picks.slice(0, 7)).expect(400);
    await start(book).expect(200);
    const one = await read();
    expect(one.build.spellSources[0].spells).toHaveLength(6);
    expect(one.calculated.spellPreparation[0].limit).toBe(4);
    expect(one.calculated.pools.find(pool => pool.id === 'slot:1')?.capacity).toBe(2);
    const prepare = async (sheet: PcSheet, id: string, sourceId = 'book') => (await command({ kind: 'setPrepared', sourceId, spellId: id,
      prepared: true, expected: expected(sheet) }).expect(200)).body as PcSheet;
    let sheet = one;
    for (const spell of book.slice(0, 4)) sheet = await prepare(sheet, spell.id);
    // An independent book copy, and a feat's own source with a prepared spell and an always-prepared one.
    const gift = { id: 'gift', name: 'Gift spell', spellId: await createSpell('Gift spell'), level: 1, availability: 'preparable' };
    const ward = { id: 'ward', name: 'Ward spell', spellId: await createSpell('Ward spell'), level: 1, availability: 'alwaysPrepared' };
    const copied = (await put({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      spellSources: [{ ...sheet.build.spellSources[0], spells: [...sheet.build.spellSources[0].spells, picks[8]] },
        { id: 'feat', origin: { name: 'Gift' }, spells: [gift, ward] }] } }).expect(200)).body as PcSheet;
    const two = levelTo(copied, wizard, 2);
    const extra = picks.slice(6, 8);
    await put({ ...two, build: { ...two.build, levels: [...copied.build.levels!, { level: 2, classId: ID, spells: extra.map(row => row.spellId) }],
      spellSources: [{ ...copied.build.spellSources[0], spells: [...copied.build.spellSources[0].spells, ...extra] }, copied.build.spellSources[1]] } }).expect(200);
    const saved = await read();
    expect(saved.build.levels?.flatMap(level => level.spells)).toEqual(picks.slice(0, 8).map(spell => spell.spellId));
    expect(saved.calculated.pools.find(pool => pool.id === 'slot:1')?.capacity).toBe(3);
    sheet = fifth === 'none' ? saved : await prepare(saved, fifth === 'book' ? book[4].id : extra[0].id);
    // The feat's spell is prepared last: the newest overall, but not the class source's.
    const ready = await prepare(sheet, gift.id, 'feat');
    expect(ready.calculated.spellPreparation[0]).toMatchObject({ count: fifth === 'none' ? 4 : 5, limit: 5 });
    const undo = resolveChangePlan(ready, { kind: 'removeLevels', fromLevel: 2 }, new Map([[wizard.id, wizard]]));
    expect(undo.removes.filter(row => row.what === 'spell').map(row => row.label)).toEqual([...extra.map(row => row.name), ...unprepared]);
    await put({ expectedRevision: ready.revisions.build, build: undo.build }).expect(200);
    const lowered = await read();
    expect(lowered.build.spellSources).toEqual(copied.build.spellSources);
    expect(lowered.play.preparedSpellIds).toEqual([...book.slice(0, 4).map(spell => spell.id), gift.id]);
    expect(lowered.calculated.spellPreparation).toMatchObject([{ sourceId: 'book', limit: 4, count: 4 }, { sourceId: 'feat', count: 1 }]);
    expect(lowered.calculated.spells.find(spell => spell.id === ward.id)).toMatchObject({ prepared: true });
    await command({ kind: 'setPrepared', sourceId: 'book', spellId: book[5].id, prepared: true, expected: expected(lowered) }).expect(409);
  });
});

describe('spell packages saved as the client sends them (12 fix round 1)', () => {
  const daily = { uses: 1, per: 'group', recovery: 'long' } as const;
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const FEAT = 'feature-initiate' as PcFeatureId;
  const alternatives = [{ id: 'cleric', label: 'Cleric' }, { id: 'wizard', label: 'Wizard' }, { id: 'notes', label: 'Notes' }];
  const branch = (id: string): PcFeatureChoice => ({ key: 'branch.spell-package', selections: [{ key: id, label: id }] });
  const pick = (key: string, ...spells: { spellId: number; name: string }[]): PcFeatureChoice => ({
    key, selections: spells.map(spell => ({ key: `pick-${spell.spellId}`, spellId: spell.spellId, label: spell.name })),
  });

  async function packaged(repeatable = false) {
    const made = await setup();
    const shield = { spellId: await made.createSpell('Shield'), name: 'Shield' };
    const missile = { spellId: await made.createSpell('Magic Missile'), name: 'Magic Missile' };
    const bless = { spellId: await made.createSpell('Bless'), name: 'Bless' };
    const option = await made.detail((await made.create({ kind: 'feat', name: 'Initiate', description: 'Choose magic.', metadata: {
      groups: [{ id: 'spell-package', label: 'Package', alternatives }],
      spellGroups: [
        { id: 'cleric', label: 'Cleric', ability: 'wis', branch: { groupId: 'spell-package', alternativeId: 'cleric' } },
        { id: 'wizard', label: 'Wizard', ability: 'int', branch: { groupId: 'spell-package', alternativeId: 'wizard' } },
      ],
    }, choices: [
      ...['cleric', 'wizard'].map(id => ({
        kind: 'spell' as const, key: `${id}-pick`, label: 'Spell', count: 1, mode: 'innate' as const, filter: { levels: [1] },
        branch: { groupId: 'spell-package', alternativeId: id },
        spellGrant: { groupId: id, withSlot: false, ...(repeatable
          ? { terms: id === 'wizard' ? { kind: 'chain' as const } : { kind: 'ritual' as const } } : { daily }) },
      })),
      { kind: 'manual' as const, key: 'notes-text', label: 'Notes', text: 'Use the rules text.', branch: { groupId: 'spell-package', alternativeId: 'notes' } },
    ] })).id);
    const feature = (choices: PcFeatureChoice[]): PcBuild['features'][number] => ({
      id: FEAT, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices, paragraphs: [],
    });
    const lines = (sheet: PcSheet, selections: PcFeatureChoice[], build = sheet.build) => resolveAcquirePlan(option, { build, characterLevel: 1, featureId: FEAT, selections })
      .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    /** The Features form's Add: the feature carries the active answer, the request names the lines it grants. */
    const add = (sheet: PcSheet, choices: PcFeatureChoice[]) => {
      const build = { ...sheet.build, features: [...sheet.build.features, feature(choices)] };
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId: FEAT, keys: lines(sheet, choices, build) }] }, made.owner.token);
    };
    /** A held editor's save: the kept answers replace the feature's, and the request carries the answers given with only the lines they add. */
    const edit = (sheet: PcSheet, kept: PcFeatureChoice[], given: PcFeatureChoice[]) => {
      const before = new Set(lines(sheet, []));
      const build = { ...sheet.build, features: sheet.build.features.map(held => held.id === FEAT ? { ...held, choices: kept } : held) };
      const keys = lines(sheet, given, build).filter(key => !before.has(key));
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId: FEAT, selections: given, keys }] }, made.owner.token);
    };
    return { ...made, shield, missile, bless, option, add, edit };
  }

  test('Add keeps the selected package and its pick after a reload; without the package answer the pick is refused; a manual-only package keeps its branch', async () => {
    const { add, read, shield, option } = await packaged();
    const first = await read();
    // The raw feature of the earlier form: the pick without the synthetic package answer.
    await add(first, [pick('wizard-pick', shield)]).expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const saved = (await add(first, [branch('wizard'), pick('wizard-pick', shield)]).expect(200)).body as PcSheet;
    expect(saved.build.spellSources).toMatchObject([{ ability: 'int', featureId: FEAT, spells: [{ spellId: shield.spellId, withSlot: false }] }]);
    expect(saved.build.pools).toHaveLength(1);
    const reloaded = await read();
    expect(reloaded.build.features.find(held => held.id === FEAT)?.choices.map(row => row.key)).toEqual(['branch.spell-package', 'wizard-pick']);
    expect(reloaded.build.spellSources).toEqual(saved.build.spellSources);
    expect(resolveAcquirePlan(option, { build: reloaded.build, characterLevel: 1, featureId: FEAT }).lines.filter(line => line.apply && !line.alreadyPresent && line.kind === 'spell')).toEqual([]);
  });

  test('switching packages replaces Chain with ritual-only rights even without a pool to protect', async () => {
    const { add, read, edit, save, owner, shield, bless, command } = await packaged(true);
    const held = (await add(await read(), [branch('wizard'), pick('wizard-pick', shield)]).expect(200)).body as PcSheet;
    const [chain] = held.calculated.spells;
    expect(chain).toMatchObject({ binding: { kind: 'chain' }, rights: { atWill: true, ritual: true, withSlot: false } });
    expect(held.build.pools).toEqual([]);
    const next = [branch('cleric'), pick('cleric-pick', bless)];
    const switched = (await edit(held, next, next).expect(200)).body as PcSheet;
    const [ritual] = switched.calculated.spells;
    expect(ritual.id).not.toBe(chain.id);
    const forged = structuredClone(switched.build);
    forged.spellSources[0].spells[0].binding = chain.binding;
    const saved = (await save({ build: forged, expectedRevision: switched.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(saved.calculated.spells).toMatchObject([{ spellId: bless.spellId, ability: 'wis', binding: { kind: 'ritual' },
      rights: { ritual: true, atWill: false, withSlot: false } }]);
    const cast = { kind: 'cast', sourceId: ritual.sourceId, spellId: ritual.id, expected: expected(saved) };
    await command({ ...cast, payment: { kind: 'atWill' } }).expect(409);
    await command({ ...cast, payment: { kind: 'ritual' } }).expect(200);
    expect((await read()).build).toEqual(saved.build);
  });

  test('a manual-only package is saved with its branch and adds nothing', async () => {
    const { add, read } = await packaged();
    const saved = (await add(await read(), [branch('notes')]).expect(200)).body as PcSheet;
    expect(saved.build.spellSources).toEqual([]);
    const reloaded = await read();
    expect(reloaded.build.features.find(held => held.id === FEAT)?.choices.map(row => [row.key, row.selections[0].key])).toEqual([['branch.spell-package', 'notes']]);
  });

  test('a held pick replaced and a package switched after the save replace the copy and its payment together, beside an independent copy', async () => {
    const { add, edit, read, command, shield, missile, bless } = await packaged();
    const first = await read();
    const independent = { id: 'manual-source', origin: { name: 'Manual' }, spells: [{ id: 'manual-copy', name: 'Shield', spellId: shield.spellId, level: 1, availability: 'preparable' }] } as unknown as PcBuild['spellSources'][number];
    const base = (await add({ ...first, build: { ...first.build, spellSources: [independent] } }, [branch('wizard'), pick('wizard-pick', shield)]).expect(200)).body as PcSheet;
    const feat = base.build.spellSources.find(source => source.featureId === FEAT)!;
    const oldPool = feat.spells[0].freeUsePoolId!;
    const spent = (await command({ kind: 'cast', sourceId: feat.id, spellId: feat.spells[0].id, payment: { kind: 'freeUse', poolId: oldPool }, expected: expected(base) }).expect(200)).body as PcSheet;
    expect(spent.play.spent[oldPool]).toBe(1);

    // Replace the pick inside the package.
    const replaced = (await edit(spent, [branch('wizard'), pick('wizard-pick', missile)], [pick('wizard-pick', missile)]).expect(200)).body as PcSheet;
    const afterReplace = replaced.build.spellSources.find(source => source.featureId === FEAT)!;
    expect(afterReplace).toMatchObject({ ability: 'int', spells: [{ spellId: missile.spellId }] });
    expect(afterReplace.spells).toHaveLength(1);
    // The group's one daily use is the package's, not the spell's: a new pick keeps the pool and what was spent of it.
    expect(afterReplace.spells[0].freeUsePoolId).toBe(oldPool);
    expect(replaced.play.spent[oldPool]).toBe(1);
    expect(replaced.build.pools.map(pool => pool.id)).toEqual([oldPool]);
    expect(replaced.build.spellSources.find(source => source.id === 'manual-source')?.spells).toEqual(independent.spells);

    // Switch the package: the first one's answer, copy and payment go; the second's arrive.
    const switched = (await edit(replaced, [branch('cleric'), pick('cleric-pick', bless)], [branch('cleric'), pick('cleric-pick', bless)]).expect(200)).body as PcSheet;
    const afterSwitch = switched.build.spellSources.find(source => source.featureId === FEAT)!;
    expect(afterSwitch).toMatchObject({ ability: 'wis', spells: [{ spellId: bless.spellId }] });
    expect(afterSwitch.spells).toHaveLength(1);
    expect(switched.build.pools).toHaveLength(1);
    expect(switched.build.pools[0].id).toBe(afterSwitch.spells[0].freeUsePoolId);
    expect(switched.build.pools[0].id).not.toBe(oldPool);
    expect(switched.play.spent[oldPool]).toBeUndefined();
    expect(switched.build.features.find(held => held.id === FEAT)?.choices.map(row => row.key)).toEqual(['branch.spell-package', 'cleric-pick']);
    expect(switched.build.spellSources.find(source => source.id === 'manual-source')?.spells).toEqual(independent.spells);
    const reloaded = await read();
    expect(reloaded.build.spellSources).toEqual(switched.build.spellSources);
    expect(reloaded.build.pools).toEqual(switched.build.pools);
    expect(reloaded.play.spent).toEqual({});
  });

  test('a half-answered held pick is completed with the full answer: both local copies survive the save and a reload', async () => {
    const { create, detail, createSpell, save, read, owner } = await setup();
    const light = { spellId: await createSpell('Light', false, 0), name: 'Light' };
    const spark = { spellId: await createSpell('Spark', false, 0), name: 'Spark' };
    const option = await detail((await create({ kind: 'feat', name: 'Cantrip Initiate', description: 'Two cantrips.', choices: [
      { kind: 'spell', key: 'cantrips', label: 'Cantrips', count: 2, mode: 'known', filter: { levels: [0] } },
    ] })).id);
    const feat: PcBuild['features'][number] = { id: FEAT, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices: [], paragraphs: [] };
    const first = await read();
    const held = (await save({ expectedRevision: first.revisions.build, build: { ...first.build, features: [feat] } }, owner.token).expect(200)).body as PcSheet;
    const answer = (...spells: typeof light[]): PcFeatureChoice => ({ key: 'cantrips', selections: spells.map(spell => ({ key: `pick-${spell.spellId}`, spellId: spell.spellId, label: spell.name })) });
    const keysOf = (sheet: PcSheet, selections: PcFeatureChoice[]) => resolveAcquirePlan(option, { build: sheet.build, characterLevel: 1, featureId: FEAT, selections })
      .lines.filter(line => line.apply && !line.alreadyPresent && line.kind === 'spell').map(line => line.key);
    const one = (await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [{ optionId: option.id, featureId: FEAT, selections: [answer(light)], keys: keysOf(held, [answer(light)]) }] }, owner.token).expect(200)).body as PcSheet;
    const [copy] = one.build.spellSources[0].spells;
    expect(one.build.spellSources[0].spells.map(row => row.spellId)).toEqual([light.spellId]);

    // After a reload the open pick still holds the first cantrip; finishing it sends both and only the new line.
    const reloaded = await read();
    expect(reloaded.build.features[0].choices[0].selections.map(row => row.spellId)).toEqual([light.spellId]);
    const full = [answer(light, spark)];
    const keys = keysOf(reloaded, full);
    expect(keys).toHaveLength(1);
    const done = (await save({ expectedRevision: reloaded.revisions.build, build: reloaded.build, acquire: [{ optionId: option.id, featureId: FEAT, selections: full, keys }] }, owner.token).expect(200)).body as PcSheet;
    expect(done.build.spellSources[0].spells.map(row => row.spellId)).toEqual([light.spellId, spark.spellId]);
    expect(done.build.spellSources[0].spells[0].id).toBe(copy.id);
    const after = await read();
    expect(after.build.spellSources).toEqual(done.build.spellSources);
    expect(after.build.features[0].choices[0].selections.map(row => row.spellId)).toEqual([light.spellId, spark.spellId]);
    expect(keysOf(after, full)).toEqual([]);
  });
});

describe('Cold Caster\'s "a different Wizard cantrip" package (Q72)', () => {
  const FEAT = 'feature-cold-caster' as PcFeatureId;
  const pkg = (id: string) => ({ groupId: 'spell-package', alternativeId: id });
  const branch = (id: string): PcFeatureChoice => ({ key: 'branch.spell-package', selections: [{ key: id, label: id }] });
  const KEY = 'spells-2-known-_-1';

  async function coldCaster() {
    const made = await setup();
    const ray = { spellId: await made.createSpell('Ray of Frost', false, 0), name: 'Ray of Frost' };
    const bolt = { spellId: await made.createSpell('Fire Bolt', false, 0), name: 'Fire Bolt' };
    // The pinned FRHoF conversion: package 1 names Ray of Frost, package 2 asks for a Wizard cantrip.
    const option = await made.detail((await made.create({ kind: 'feat', name: 'Cold Caster', description: 'Frost.', metadata: {
      groups: [{ id: 'spell-package', label: 'Spell package', alternatives: [{ id: 'spells-1', label: 'Spell package 1' }, { id: 'spells-2', label: 'Spell package 2' }] }],
      spellGroups: [{ id: 'spells-1', label: 'Spell package 1', ability: 'int', branch: pkg('spells-1') }, { id: 'spells-2', label: 'Spell package 2', ability: 'int', branch: pkg('spells-2') }],
      spellSuggestions: [{ name: 'Ray of Frost', source: 'IRONVALE', mode: 'known', spellGrant: { groupId: 'spells-1' } }],
    }, choices: [{
      kind: 'spell', key: KEY, label: 'Choose spells', count: 1, mode: 'known', filter: { levels: [0], classes: ['Wizard'] },
      branch: pkg('spells-2'), spellGrant: { groupId: 'spells-2' },
    }] })).id);
    /** The Features form's Add: the feature carries the answers, the request names the lines they grant. */
    const add = (sheet: PcSheet, choices: PcFeatureChoice[]) => {
      const feature: PcBuild['features'][number] = { id: FEAT, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices, paragraphs: [] };
      const build = { ...sheet.build, features: [...sheet.build.features, feature] };
      const keys = resolveAcquirePlan(option, { build, characterLevel: 1, featureId: FEAT, selections: choices })
        .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId: FEAT, keys }] }, made.owner.token);
    };
    const pick = (spell: { spellId: number; name: string }): PcFeatureChoice => ({ key: KEY, selections: [{ key: `pick-${spell.spellId}`, spellId: spell.spellId, label: spell.name }] });
    return { ...made, ray, bolt, add, pick };
  }
  const names = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name));

  test('the alternative refuses Ray of Frost on save and takes another Wizard cantrip', async () => {
    const { add, pick, ray, bolt, read } = await coldCaster();
    const first = await read();
    const refused = (await add(first, [branch('spells-2'), pick(ray)]).expect(400)).body as { details: { path: string; message: string }[] };
    expect(refused.details).toEqual([expect.objectContaining({ message: 'Cold Caster grants Ray of Frost in its other package: choose a different spell.' })]);
    expect((await read()).revisions).toEqual(first.revisions);
    const saved = (await add(first, [branch('spells-2'), pick(bolt)]).expect(200)).body as PcSheet;
    expect(names(saved)).toEqual(['Fire Bolt']);
  });

  test('package 1 still grants Ray of Frost', async () => {
    const { add, read } = await coldCaster();
    await add(await read(), [branch('spells-1')]).expect(200);
    expect(names(await read())).toEqual(['Ray of Frost']);
  });
});

describe('Undo\'s preparation trim (Q69 fix round 1)', () => {
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  /** The ids a change plan unprepares while their spells stay in the build: what the client confirms. */
  const unpreparedBy = (plan: ReturnType<typeof resolveChangePlan>) => plan.drops.preparedSpellIds
    .filter(id => plan.build.spellSources.some(source => source.spells.some(spell => spell.id === id)));

  /** A Wizard 2 with six book spells at INT `int`, every one of them preparable, nothing prepared yet. */
  async function wizardTwo(spellcasting: NonNullable<PcCatalogCreateInput['metadata']>['spellcasting'], int: number) {
    const made = await setup();
    const { read, save, command, createSpell, create, detail, levelTo, onList, owner } = made;
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: { spellcasting } })).id);
    const book: { name: string; spellId: number; id: string; level: number; availability: string; inSpellbook: boolean }[] = [];
    for (let index = 0; index < 6; index++) {
      const name = `Book spell ${index}`;
      const spellId = await createSpell(name);
      await onList(spellId, wizard.id);
      book.push({ name, spellId, id: `book-${index}`, level: 1, availability: 'preparable', inSpellbook: true });
    }
    const first = await read();
    const request = levelTo(first, wizard, 2);
    await save({ ...request, entity: { abilityScores: { ...first.entity.abilityScores, int } }, build: { ...request.build,
      spellSources: [{ id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, spells: book, ritualFromSpellbook: true }],
      levels: [{ classId: ID, level: 1, spells: book.map(row => row.spellId) }, { classId: ID, level: 2, spells: [] }] } }).expect(200);
    const prepare = async (sheet: PcSheet, id: string, prepared = true) => (await command({ kind: 'setPrepared', sourceId: 'book', spellId: id,
      prepared, expected: expected(sheet) }).expect(200)).body as PcSheet;
    const undo = (sheet: PcSheet) => resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, new Map([[wizard.id, wizard]]));
    const put = (sheet: PcSheet, plan: ReturnType<typeof undo>, unprepared = unpreparedBy(plan)) =>
      made.save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity, unprepared }, owner.token);
    return { ...made, wizard, book, prepare, undo, put };
  }

  test('19-R1: with an item that sets INT, the preview names exactly what the save unprepares', async () => {
    const { read, book, prepare, undo, put, replaceInventory, gm } = await wizardTwo({
      ability: 'int', progression: 'full', preparation: 'prepared', countFormula: { ability: 'int', levelFactor: 1 }, bookByLevel: [6, 2], allowLowerBookLevels: true,
    }, 16);
    const headband = ((await asToken(createHttpAgent().post('/api/dnd5e/items'), gm.token).send({
      name: 'Headband', source: 'HB', category: 'wondrous item', rarity: 'uncommon', requiresAttunement: false, aliases: [],
      details: { effects: [{ kind: 'abilityScore', ability: 'int', mode: 'set', value: 19 }] }, placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { item: { id: number } }).item;
    await replaceInventory([{ name: 'Headband', quantity: 1, itemId: headband.id, equipped: true }]);
    let sheet = await read();
    // INT 19 from the item: 4 + 2 at Wizard 2, 4 + 1 at Wizard 1 (INT 16 alone would give 3 + 2 and 3 + 1).
    for (const spell of book) sheet = await prepare(sheet, spell.id);
    expect(sheet.calculated.spellPreparation[0]).toMatchObject({ limit: 6, count: 6 });
    const plan = undo(sheet);
    expect(unpreparedBy(plan)).toEqual(['book-5']);
    await put(sheet, plan).expect(200);
    const saved = await read();
    expect(saved.play.preparedSpellIds).toEqual(sheet.play.preparedSpellIds.filter(id => !plan.drops.preparedSpellIds.includes(id)));
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ limit: 5, count: 5 });
    expect(saved.build.spellSources[0].spells.map(spell => spell.id)).toEqual(book.map(spell => spell.id));
  });

  test('19-R3: a preparation changed after the preview refuses the confirmed trim with a 409, and a fresh confirmation saves', async () => {
    const { read, book, prepare, undo, put, stored } = await wizardTwo({
      ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true,
    }, 10);
    let sheet = await read();
    for (const spell of book.slice(0, 5)) sheet = await prepare(sheet, spell.id);
    const confirmed = undo(sheet);
    expect(unpreparedBy(confirmed)).toEqual(['book-4']);
    // Another controller unprepares and prepares Book spell 0 again before the save takes the lock: it is now the newest.
    let moved = await prepare(sheet, 'book-0', false);
    moved = await prepare(moved, 'book-0');
    expect(moved.revisions.build).toBe(sheet.revisions.build);
    const refused = (await put(sheet, confirmed).expect(409)).body as PcSheetConflict;
    expect(refused).toMatchObject({ reason: 'stale', domain: 'play' });
    const unchanged = await read();
    expect(unchanged.revisions).toEqual(moved.revisions);
    expect(unchanged.play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4', 'book-0']);
    expect((await stored())?.build.classes[0].level).toBe(2);
    // The client's fresh plan from the latest sheet names the new newest, and its confirmation saves.
    const fresh = undo(unchanged);
    expect(unpreparedBy(fresh)).toEqual(['book-0']);
    await put(unchanged, fresh).expect(200);
    expect((await read()).play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4']);
  });
});

describe('a moved level\'s preparation trim (Q69 fix round 2)', () => {
  const FT = 'fighter' as PcClassId;
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

  /**
   * A formula Wizard 1 / Fighter 1 / Wizard 2 in character-level order (INT 16: 3 + 2 at Wizard 2), with book 0–4
   * prepared in order. Fighter 2 gives Action Surge, and with `keen` a feature that raises INT by 2.
   */
  async function wizardFighterWizard(keen: boolean) {
    const made = await setup();
    const { read, save, command, createSpell, create, detail, onList, owner } = made;
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: { spellcasting: {
      ability: 'int', progression: 'full', preparation: 'prepared', countFormula: { ability: 'int', levelFactor: 1 }, bookByLevel: [6, 2], allowLowerBookLevels: true,
    } } })).id);
    const surge = await create({ kind: 'classFeature', name: 'Action Surge', description: 'Surge.', level: 2 });
    const drill = await create({ kind: 'classFeature', name: 'Keen Drill', description: 'Study.', level: 2, metadata: { abilityIncreases: [{ ability: 'int', amount: 2 }] } });
    const fighter = await detail((await create({ kind: 'class', name: 'Fighter', description: 'Fights.', references: [
      { relation: 'progression', optionId: surge.id, level: 2 }, ...(keen ? [{ relation: 'progression' as const, optionId: drill.id, level: 2 }] : []),
    ] })).id);
    const book: { name: string; spellId: number; id: string; level: number; availability: string; inSpellbook: boolean }[] = [];
    for (let index = 0; index < 6; index++) {
      const name = `Book spell ${index}`;
      const spellId = await createSpell(name);
      await onList(spellId, wizard.id);
      book.push({ name, spellId, id: `book-${index}`, level: 1, availability: 'preparable', inSpellbook: true });
    }
    const first = await read();
    const entity = { ...first.entity, abilityScores: { ...first.entity.abilityScores, int: 16 } };
    const build: PcBuild = { ...first.build, startingClassId: ID, classes: [
      { id: ID, origin: { name: wizard.name, catalogId: wizard.id, choices: [] }, level: 2, hitDie: 6 },
      { id: FT, origin: pcBuildOrigin(fighter), level: 1, hitDie: 10 },
    ], levels: [{ level: 1, classId: ID, spells: book.map(row => row.spellId) }, { level: 2, classId: FT, spells: [] }, { level: 3, classId: ID, spells: [] }],
    spellSources: [{ id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, spells: book, ritualFromSpellbook: true }] } as PcBuild;
    const keys = resolveAcquirePlan(wizard, { build, entity, classId: ID, characterLevel: 3 }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    await save({ expectedRevision: 0, build, entity: { abilityScores: entity.abilityScores }, acquire: [{ optionId: wizard.id, classId: ID, keys }] }).expect(200);
    const prepare = async (sheet: PcSheet, id: string, prepared = true) => (await command({ kind: 'setPrepared', sourceId: 'book', spellId: id,
      prepared, expected: expected(sheet) }).expect(200)).body as PcSheet;
    let sheet = await read();
    for (const spell of book.slice(0, 5)) sheet = await prepare(sheet, spell.id);
    expect(sheet.calculated.spellPreparation[0]).toMatchObject({ sourceId: 'book', limit: 5, count: 5 });
    const catalog = new Map([wizard, fighter, await detail(surge.id), await detail(drill.id)].map(option => [option.id, option]));
    /**
     * The client's Confirm for moving level 3 to the Fighter: the change plan, the requests its acquisition preview sends
     * (Fighter 2's features, then Keen Drill's increase), and the trim worked out on the build and entity they leave.
     */
    const confirm = (from: PcSheet) => {
      const plan = resolveChangePlan(from, { kind: 'class', level: 3, toClassId: FT }, catalog);
      const features = [surge, ...(keen ? [drill] : [])];
      const acquire: PcAcquireRequest[] = [{ optionId: fighter.id, classId: FT, keys: features.map(row => `${fighter.id}:feature:${row.id}`) }];
      let int = plan.entity.abilityScores.int;
      if (keen) {
        const raise = resolveAcquirePlan(catalog.get(drill.id)!, { build: plan.build, entity: plan.entity, classId: FT, characterLevel: 3 }).lines
          .filter(line => line.apply?.kind === 'abilityIncrease');
        acquire.push({ optionId: drill.id, classId: FT, keys: raise.map(line => line.key) });
        int += 2;
      }
      const settled = pcAcquiredTrim(from, plan, { build: plan.build, entity: { ...plan.entity, abilityScores: { ...plan.entity.abilityScores, int } } });
      const body = (unprepared: string[]) => ({ expectedRevision: from.revisions.build, build: plan.build, entity: plan.entity, acquire, unprepared });
      return { plan, settled, unprepared: pcPlanUnprepared(settled), body };
    };
    return { ...made, prepare, confirm, sheet, put: (body: object) => save(body, owner.token) };
  }

  test('19-R3: a preparation changed after the preview refuses the move with a 409, nothing changes, and a fresh confirmation saves', async () => {
    const { read, prepare, confirm, sheet, put, stored } = await wizardFighterWizard(false);
    const confirmed = confirm(sheet);
    expect(confirmed.unprepared).toEqual(['book-4']);
    expect(confirmed.settled.removes.filter(row => row.what === 'spell').map(row => row.label)).toEqual(['Book spell 4 (no longer prepared)']);
    // Another controller unprepares and prepares Book spell 0 again before the save takes the lock: it is now the newest.
    let moved = await prepare(sheet, 'book-0', false);
    moved = await prepare(moved, 'book-0');
    expect(moved.revisions.build).toBe(sheet.revisions.build);
    const refused = (await put(confirmed.body(confirmed.unprepared)).expect(409)).body as PcSheetConflict;
    expect(refused).toMatchObject({ reason: 'stale', domain: 'play' });
    const unchanged = await read();
    expect(unchanged.revisions).toEqual(moved.revisions);
    expect(unchanged.play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4', 'book-0']);
    expect(unchanged.build.features).toEqual([]);
    expect((await stored())?.build.classes.map(entry => [entry.id, entry.level])).toEqual([[ID, 2], [FT, 1]]);
    // The client's fresh confirmation from the latest sheet names the new newest, and saves with the acquisition.
    const fresh = confirm(unchanged);
    expect(fresh.unprepared).toEqual(['book-0']);
    await put(fresh.body(fresh.unprepared)).expect(200);
    const saved = await read();
    expect(saved.build.classes.map(entry => [entry.id, entry.level])).toEqual([[ID, 1], [FT, 2]]);
    expect(saved.build.features.map(feature => feature.name)).toEqual(['Action Surge']);
    expect(saved.play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4']);
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ limit: 4, count: 4 });
    expect(saved.build.spellSources[0].spells.map(spell => spell.id)).toEqual(sheet.build.spellSources[0].spells.map(spell => spell.id));
  });

  test('a move whose acquisition raises the limit saves on the first confirmation, unpreparing nothing', async () => {
    const { read, confirm, sheet, put } = await wizardFighterWizard(true);
    const confirmed = confirm(sheet);
    // The plan alone (INT 16) would take Book spell 4; Keen Drill's INT 18 keeps all five at Wizard 1 (4 + 1).
    expect(pcPlanUnprepared(confirmed.plan)).toEqual(['book-4']);
    expect(confirmed.unprepared).toEqual([]);
    expect(confirmed.settled.removes.filter(row => row.what === 'spell')).toEqual([]);
    // The pre-acquisition list is what the server refuses: confirming it would loop on 409.
    expect((await put(confirmed.body(pcPlanUnprepared(confirmed.plan))).expect(409)).body).toMatchObject({ reason: 'stale', domain: 'play' });
    await put(confirmed.body(confirmed.unprepared)).expect(200);
    const saved = await read();
    expect(saved.entity.abilityScores.int).toBe(18);
    expect(saved.build.features.map(feature => feature.name)).toEqual(['Action Surge', 'Keen Drill']);
    expect(saved.play.preparedSpellIds).toEqual(sheet.play.preparedSpellIds);
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ limit: 5, count: 5 });
  });
});

describe('catalog vitals marks through the real save (catalog-vitals 02)', () => {
  const take = (option: PcCatalogOptionDetail, sheet: PcSheet, build = sheet.build, characterLevel = 3): PcAcquireRequest => ({
    optionId: option.id,
    keys: resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });
  const marks = (build: PcBuild | undefined) => build && [build.species, ...build.features.map(feature => feature.source)]
    .flatMap(origin => (origin?.applied ?? []).filter(mark => mark.startsWith('effect.')));

  test('a player takes a Dwarf and Tough; a forged mark or an unplanned key changes nothing; removing Tough leaves the Dwarf', async () => {
    const made = await setup();
    const leveled = await made.acquired(3);
    const dwarf = await made.detail((await made.create({ kind: 'species', name: 'Dwarf', description: 'Stout.', metadata: { hitPointBonus: { by: 'level', amount: 1 } } })).id);
    const tough = await made.detail((await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', metadata: { hitPointBonus: { by: 'level', amount: 2 } } })).id);
    const build = { ...leveled.sheet.build, species: pcBuildOrigin(dwarf) };
    const species = (await made.save({ expectedRevision: leveled.sheet.revisions.build, build, acquire: [take(dwarf, leveled.sheet, build)] }, made.owner.token).expect(200)).body as PcSheet;
    const both = (await made.save({ expectedRevision: species.revisions.build, build: species.build, acquire: [take(tough, species)] }, made.owner.token).expect(200)).body as PcSheet;
    expect(marks(both.build)).toEqual(['effect.hp=level:1', 'effect.hp=level:2']);
    expect(marks((await made.stored())?.build)).toEqual(['effect.hp=level:1', 'effect.hp=level:2']);

    // A refused key leaves the stored sheet as it was.
    const before = await made.stored();
    await made.save({ expectedRevision: both.revisions.build, build: both.build, acquire: [{ optionId: tough.id, keys: [`${tough.id}:feature:999999`] }] }, made.owner.token).expect(400);
    expect(await made.stored()).toEqual(before);
    // A mark the request adds to a held owner is not the player's to grant: the stored owner's marks stay.
    const forged = { ...both.build, features: both.build.features.map(feature => feature.source.catalogId === tough.id
      ? { ...feature, source: { ...feature.source, applied: ['effect.hp=flat:40', ...feature.source.applied ?? []] } } : feature) };
    const resent = await made.save({ expectedRevision: both.revisions.build, build: forged }, made.owner.token);
    expect(resent.status).toBe(200);
    expect(marks((await made.stored())?.build)).toEqual(['effect.hp=level:1', 'effect.hp=level:2']);

    const current = await made.read();
    const withoutTough = { ...current.build, features: current.build.features.filter(feature => feature.source.catalogId !== tough.id) };
    const removed = (await made.save({ expectedRevision: current.revisions.build, build: withoutTough }, made.owner.token).expect(200)).body as PcSheet;
    expect(marks(removed.build)).toEqual(['effect.hp=level:1']);
    expect(marks((await made.stored())?.build)).toEqual(['effect.hp=level:1']);
  });

  test('a per-class-level feature added from the Compendium records its class; removing the formula owner clears the selection in that save', async () => {
    const made = await setup();
    const leveled = await made.acquired(3);
    const resilience = await made.detail((await made.create({
      kind: 'classFeature', name: 'Draconic Resilience', description: 'Scales.', level: 1, parentId: leveled.option.id,
      metadata: { hitPointBonus: { by: 'class', amount: 1 }, armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] },
    })).id, made.owner.token);
    const feature: PcFeature = { id: 'feature-resilience' as PcFeatureId, name: resilience.name, category: 'class', source: { name: resilience.name, catalogId: resilience.id }, choices: [], paragraphs: [] };
    const added = (await made.save({ expectedRevision: leveled.sheet.revisions.build, build: { ...leveled.sheet.build, features: [...leveled.sheet.build.features, feature] } }, made.owner.token).expect(200)).body as PcSheet;
    const held = added.build.features.find(entry => entry.id === feature.id);
    expect(held).toMatchObject({ classId: ID, source: { applied: ['effect.hp=class:1', 'effect.armor=formula:draconic-2024'] } });

    const armor: PcBuild['armor'] = { options: [], selectedId: PC_ARMOR_FORMULAS.draconic2024.id, manual: null };
    const selected = (await made.save({ expectedRevision: added.revisions.build, build: { ...added.build, armor } }, made.owner.token).expect(200)).body as PcSheet;
    expect(selected.build.armor.selectedId).toBe('formula:draconic-2024');
    const gone = { ...selected.build, features: selected.build.features.filter(entry => entry.id !== feature.id) };
    const removed = (await made.save({ expectedRevision: selected.revisions.build, build: gone }, made.owner.token).expect(200)).body as PcSheet;
    expect(removed.build.armor).toEqual({ options: [], manual: null });
    expect((await made.stored())?.build.armor).toEqual({ options: [], manual: null });
    // A formula no held owner grants is refused, and nothing is stored.
    const before = await made.stored();
    await made.save({ expectedRevision: removed.revisions.build, build: { ...removed.build, armor } }, made.owner.token).expect(400);
    expect(await made.stored()).toEqual(before);
  });

  test('02-R1: a per-class-level feature acquired fresh by its own key follows the one class holding its parent; two holders name none', async () => {
    const made = await setup();
    const leveled = await made.acquired(3);
    const resilience = await made.detail((await made.create({
      kind: 'classFeature', name: 'Draconic Resilience', description: 'Scales.', level: 1, parentId: leveled.option.id,
      metadata: { hitPointBonus: { by: 'class', amount: 1 }, armorFormulas: [PC_ARMOR_FORMULAS.draconic2024] },
    })).id, made.owner.token);
    const request = take(resilience, leveled.sheet);
    expect(request.keys).toEqual([`${resilience.id}:feature:${resilience.id}`]);
    const created = (await made.save({ expectedRevision: leveled.sheet.revisions.build, build: leveled.sheet.build, acquire: [request] }, made.owner.token).expect(200)).body as PcSheet;
    const owned = (build: PcBuild | undefined) => build?.features.filter(entry => entry.source.catalogId === resilience.id);
    expect(owned(created.build)).toMatchObject([{ classId: ID, source: { applied: ['effect.hp=class:1', 'effect.armor=formula:draconic-2024'] } }]);
    expect(owned((await made.stored())?.build)).toMatchObject([{ classId: ID }]);
    expect(pcHitPointBonus(created.build)).toBe(3);

    // A second class holding the same parent: the fresh copy follows neither and counts no class levels.
    const other = await setup();
    const runeguard = await other.runeguard();
    const sheet = await other.read();
    const second = 'rune-2' as PcClassId;
    const classes: PcClass[] = [ID, second].map(id => ({ id, origin: { name: runeguard.option.name, catalogId: runeguard.option.id, choices: [] }, level: 2, hitDie: 8 }));
    const twice = { ...sheet.build, startingClassId: ID, classes, levels: [ID, ID, second, second].map((classId, index) => ({ level: index + 1, classId, spells: [] })) };
    const held = (await other.save({ expectedRevision: sheet.revisions.build, build: twice }).expect(200)).body as PcSheet;
    const ambiguous = await other.detail((await other.create({
      kind: 'classFeature', name: 'Draconic Resilience', description: 'Scales.', level: 1, parentId: runeguard.option.id,
      metadata: { hitPointBonus: { by: 'class', amount: 1 } },
    })).id);
    const unlinked = (await other.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(ambiguous, held, held.build, 4)] }).expect(200)).body as PcSheet;
    const copy = unlinked.build.features.find(entry => entry.source.catalogId === ambiguous.id);
    expect(copy).toMatchObject({ source: { applied: ['effect.hp=class:1'] } });
    expect(copy?.classId).toBeUndefined();
    expect(pcHitPointBonus(unlinked.build)).toBe(0);
  });

  test('02-R2: replacing a selected formula\'s last owner by a class pick clears the selection; a replacement granting it keeps it', async () => {
    const { save, read, create, detail, levelTo, stored } = await setup();
    const grant = { armorFormulas: [PC_ARMOR_FORMULAS.monk] };
    const [first, plain, again] = await Promise.all([
      create({ kind: 'feat', name: 'Still Mind', description: 'A boon.', metadata: grant }),
      create({ kind: 'feat', name: 'Plain Boon', description: 'A boon.' }),
      create({ kind: 'feat', name: 'Still Body', description: 'A boon.', metadata: grant }),
    ]);
    const option = await detail((await create({
      kind: 'class', name: 'Boonguard', description: 'Guards boons.', metadata: classRules,
      choices: [{ key: 'boons', label: 'Boons', kind: 'feat', count: 1, filter: { families: [] } }],
    })).id);
    const take = (sheet: PcSheet, target: PcCatalogOptionDetail, armor = sheet.build.armor) => {
      const { build, expectedRevision } = levelTo({ ...sheet, build: { ...sheet.build, armor } }, option, 1);
      const selections = [{ key: 'boons', selections: [{ key: `new-${target.id}`, label: target.name, catalogId: target.id }] }];
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, classId: ID, characterLevel: 1, selections }).lines
        .filter(line => line.kind === 'feature' && line.apply && !line.alreadyPresent).map(line => line.key);
      return save({ expectedRevision, build, acquire: [{ optionId: option.id, classId: ID, classLevel: 1, selections, keys }] });
    };
    const held = await take(await read(), first).expect(200).then(() => read());
    const armor: PcBuild['armor'] = { options: [], selectedId: PC_ARMOR_FORMULAS.monk.id, manual: null };
    const selected = (await take(held, first, armor).expect(200)).body as PcSheet;
    expect(selected.build.armor.selectedId).toBe('formula:monk');
    // The same save re-grants it through the new pick: the selection stays.
    const regranted = (await take(selected, again).expect(200)).body as PcSheet;
    expect(regranted.build.features.map(feature => feature.source.catalogId)).toEqual([again.id]);
    expect(regranted.build.armor.selectedId).toBe('formula:monk');
    // A pick granting nothing takes the last owner: the save succeeds and stores no selection.
    const cleared = (await take(regranted, plain).expect(200)).body as PcSheet;
    expect(cleared.build.features.map(feature => feature.source.catalogId)).toEqual([plain.id]);
    expect(cleared.build.armor).toEqual({ options: [], manual: null });
    expect((await stored())?.build.armor).toEqual({ options: [], manual: null });
  });
});

// catalog-effects-gaps 04 (D3, D6, design §4): the reviewed Fighter pools and feature dice, from the real converter through
// the import, the build save, commands and Undo. Excerpts of the pinned XPHB Fighter, Battle Master, Rogue and WoW copies.
describe('Fighter pools and feature dice through the real save (catalog-effects-gaps 04)', () => {
  const SAME = ['Use it again after a rest.'];
  const bm = { className: 'Fighter', classSource: 'XPHB', subclassShortName: 'Battle Master', subclassSource: 'XPHB', source: 'XPHB' };
  const fighterFeature = (name: string, level: number) => ({ name, source: 'XPHB', className: 'Fighter', classSource: 'XPHB', level, entries: SAME });

  async function catalog() {
    const made = await setup();
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-fighter.json', data: {
        class: [{ name: 'Fighter', source: 'XPHB', edition: 'one', hd: { number: 1, faces: 10 },
          classTableGroups: [{ colLabels: ['Second Wind'], rows: Array.from({ length: 20 }, (_, i) => [i < 3 ? 2 : i < 9 ? 3 : 4]) }],
          classFeatures: [
            'Second Wind|Fighter|XPHB|1', 'Action Surge|Fighter|XPHB|2', { classFeature: 'Fighter Subclass|Fighter|XPHB|3', gainSubclassFeature: true },
            'Indomitable|Fighter|XPHB|9', 'Indomitable|Fighter|XPHB|13', 'Action Surge|Fighter|XPHB|17', 'Indomitable|Fighter|XPHB|17',
          ] }],
        subclass: [{ name: 'Battle Master', shortName: 'Battle Master', source: 'XPHB', className: 'Fighter', classSource: 'XPHB', edition: 'one',
          optionalfeatureProgression: [{ name: 'Maneuvers', featureType: ['MV:B'], progression: { 3: 3, 7: 5, 10: 7, 15: 9 } }],
          subclassFeatures: ['Battle Master|Fighter|XPHB|Battle Master|XPHB|3'] }],
        classFeature: [
          fighterFeature('Second Wind', 1),
          ...[2, 17].map(level => fighterFeature('Action Surge', level)), ...[9, 13, 17].map(level => fighterFeature('Indomitable', level)),
          { ...fighterFeature('Fighter Subclass', 3), entries: ['Choose a subclass.'] },
        ],
        subclassFeature: [
          { ...bm, name: 'Battle Master', level: 3, entries: [{ type: 'refSubclassFeature', subclassFeature: 'Combat Superiority|Fighter|XPHB|Battle Master|XPHB|3' }] },
          { ...bm, name: 'Combat Superiority', level: 3, entries: ['Four Superiority Dice, d8s.'] },
        ],
      } }, { file: 'class/class-warrior.json', data: {
        class: [{ name: 'Warrior', source: 'WoW', _copy: { name: 'Fighter', source: 'XPHB' } }],
        subclass: [{ name: 'Battle Master', shortName: 'Battle Master', source: 'WoW', className: 'Warrior', classSource: 'WoW',
          _copy: { name: 'Battle Master', source: 'XPHB', shortName: 'Battle Master', className: 'Fighter', classSource: 'XPHB' } }],
      } }, { file: 'class/class-rogue.json', data: {
        class: [{ name: 'Rogue', source: 'XPHB', edition: 'one', hd: { number: 1, faces: 8 }, classFeatures: ['Sneak Attack|Rogue|XPHB|1'],
          classTableGroups: [{ colLabels: ['Sneak Attack'], rows: Array.from({ length: 20 }, (_, i) => [{ type: 'dice', toRoll: [{ number: Math.ceil((i + 1) / 2), faces: 6 }] }]) }] }],
        classFeature: [{ name: 'Sneak Attack', source: 'XPHB', className: 'Rogue', classSource: 'XPHB', level: 1, entries: ['Extra damage.'] }],
      } }],
      optionalFeatures: { optionalfeature: [{ name: 'Trip Attack', source: 'XPHB', featureType: ['MV:B'], consumes: { name: 'Superiority Die' }, entries: ['Trip.'] },
        { name: 'Ambush', source: 'XPHB', featureType: ['MV:B'], consumes: { name: 'Superiority Die' }, entries: ['Ambush.'] }] },
      feats: { feat: [] }, backgrounds: { background: [] }, races: { race: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    expect(plan.unsupported).toEqual([]);
    expect((await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, import_key FROM pc_catalog_options');
    const byKey = (key: string) => made.detail(rows.find(row => row.import_key === key)!.id as number);
    return { ...made, byKey };
  }

  /** The GM's save of a Fighter (or Warrior) of the Battle Master at `level`, confirming every line and pool, as Build's preview does. */
  async function fighterAt(made: Awaited<ReturnType<typeof catalog>>, copy: 'xphb' | 'wow', level: number, picks: PcCatalogOptionDetail[] = []) {
    const [fighter, master] = await Promise.all(copy === 'wow'
      ? [made.byKey('class:warrior|wow'), made.byKey('subclass:battle master|warrior|wow|wow')]
      : [made.byKey('class:fighter|xphb'), made.byKey('subclass:battle master|fighter|xphb|xphb')]);
    const children = await Promise.all(['subclassFeature:battle master|fighter|xphb|battle master|xphb|3|xphb',
      'subclassFeature:combat superiority|fighter|xphb|battle master|xphb|3|xphb',
      'classFeature:action surge|fighter|xphb|2|xphb', 'classFeature:indomitable|fighter|xphb|9|xphb'].map(made.byKey));
    const body = made.levelTo(await made.read(), fighter, level);
    body.build.classes[0].subclass = pcBuildOrigin(master);
    const request = (option: PcCatalogOptionDetail, selections?: PcFeatureChoice[]): PcAcquireRequest => ({ optionId: option.id, classId: ID, ...selections ? { selections } : {},
      keys: resolveAcquirePlan(option, { build: body.build, entity: (body as { entity?: DnD5eEntityDetails }).entity, classId: ID, characterLevel: level, ...selections ? { selections } : {} }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) });
    // The subclass's maneuver picks come before Combat Superiority: the picks are confirmed before their pool exists.
    const maneuvers = master.choices.find(choice => choice.kind === 'optionalFeature')!;
    const selections = picks.length ? [{ key: maneuvers.key, selections: picks.map(pick => ({ key: `new-${pick.id}`, label: pick.name, catalogId: pick.id })) }] : undefined;
    await made.save({ ...body, acquire: [...body.acquire, request(master, selections), ...children.map(option => request(option))] }).expect(200);
    return { sheet: await made.read(), fighter, master, children };
  }
  const counts = (sheet: PcSheet) => [...sheet.build.pools].sort((a, b) => String(a.resourceKey).localeCompare(String(b.resourceKey))).map(pool => {
    const calculated = sheet.calculated.pools.find(entry => entry.id === pool.id)!;
    return [pool.resourceKey, pool.label, calculated.capacity, calculated.current];
  });
  const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });

  test.each(['xphb', 'wow'] as const)('Brakka (XPHB) and Garona (WoW copy) at 13: one entry per base feature, the four pools, rests, and an unchanged save keeps marks and spends (%s)', async copy => {
    const made = await catalog();
    const { sheet, children: [, superiority] } = await fighterAt(made, copy, 13);
    const names = sheet.build.features.map(feature => feature.name);
    expect(names.filter(name => name === 'Action Surge')).toHaveLength(1);
    expect(names.filter(name => name === 'Indomitable')).toHaveLength(1);
    expect(counts(sheet)).toEqual([
      ['action-surge', 'Action Surge', 1, 1], ['indomitable', 'Indomitable', 2, 2],
      ['second-wind', 'Second Wind', 4, 4], ['superiority-dice', 'Superiority Dice', 5, 5],
    ]);
    for (const pool of sheet.build.pools) {
      expect(sheet.build.features.filter(feature => feature.poolIds?.includes(pool.id)).map(feature => feature.name)).toEqual([pool.label === 'Superiority Dice' ? 'Combat Superiority' : pool.label]);
    }
    const dice = sheet.build.features.find(feature => feature.source.catalogId === superiority.id)!;
    expect(pcFeatureDice(dice, sheet.build.classes)).toEqual({ count: 5, faces: 10 });

    // The server records the imported cost even before sibling pools are linked.
    const trip = await made.byKey('optionalFeature:trip attack|xphb');
    expect(trip.metadata.consumes).toEqual([{ resourceKey: 'superiority-dice', amount: 1 }]);
    const maneuver: PcFeature = { id: 'feature-trip' as PcFeatureId, name: trip.name, category: 'class', classId: ID, choices: [], paragraphs: [],
      source: { name: trip.name, catalogId: trip.id } };
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [...sheet.build.features, maneuver] } }, made.owner.token).expect(200);
    const withManeuver = await made.read();
    expect(withManeuver.build.features.at(-1)).toMatchObject({ id: maneuver.id, source: { catalogId: trip.id } });
    // catalog-resource-costs 02 (01-G1): the direct save borrows exactly the existing Combat Superiority pool, which stays single.
    const superiorityPool = sheet.build.pools.find(pool => pool.resourceKey === 'superiority-dice')!;
    expect(withManeuver.build.features.at(-1)?.poolIds).toEqual([superiorityPool.id]);
    expect(withManeuver.build.features.find(feature => feature.id === dice.id)?.poolIds).toEqual([superiorityPool.id]);
    expect(withManeuver.build.pools).toEqual(sheet.build.pools);
    expect(withManeuver.build.features.at(-1)?.source.applied).toEqual(['consumes.superiority-dice']);

    for (const pool of withManeuver.build.pools) {
      await made.command({ kind: 'spendPool', expected: expected(await made.read()), poolId: pool.id, amount: pool.resourceKey === 'second-wind' ? 4 : 1 }).expect(200);
    }
    const spent = await made.read();
    expect(counts(spent).map(row => row[3])).toEqual([0, 1, 0, 4]);
    // An unchanged save, and one that drops or forges the dice mark, keep the stored marks and the spends.
    const forged = spent.build.features.map(feature => feature.id === dice.id
      ? { ...feature, source: { ...feature.source, applied: ['effect.dice=20d20'] } } : feature);
    for (const build of [spent.build, { ...spent.build, features: forged }]) {
      await made.save({ expectedRevision: (await made.read()).revisions.build, build }, made.owner.token).expect(200);
      const kept = await made.read();
      expect(kept.build.features).toEqual(spent.build.features);
      expect(kept.build.pools).toEqual(spent.build.pools);
      expect(kept.play.spent).toEqual(spent.play.spent);
    }
    await made.command({ kind: 'rest', expected: expected(await made.read()), rest: { kind: 'short', completed: true } }).expect(200);
    const short = await made.read();
    expect(counts(short).map(row => row[3])).toEqual([1, 1, 1, 5]);
    await made.command({ kind: 'rest', expected: expected(short), rest: { kind: 'long', completed: true } }).expect(200);
    expect(counts(await made.read()).map(row => row[3])).toEqual([1, 2, 4, 5]);
  });

  // catalog-resource-costs 02 (design §3, §4 cases 1–2): confirmed maneuvers are real features on the Fighter that borrow the one
  // Combat Superiority pool. Server-owned marks and links survive unchanged, hidden and forged saves; an explicit unlink survives
  // provider replacement; a stale write changes nothing.
  test.each(['xphb', 'wow'] as const)('Brakka confirms Ambush and Trip Attack: one pool through spend, reload, stale and forged saves, unlink and provider replacement (%s)', async copy => {
    const made = await catalog();
    const [ambush, trip] = await Promise.all(['optionalFeature:ambush|xphb', 'optionalFeature:trip attack|xphb'].map(made.byKey));
    const { sheet, master, children: [, superiority] } = await fighterAt(made, copy, 3, [ambush, trip]);
    const pool = sheet.build.pools.find(entry => entry.resourceKey === 'superiority-dice')!;
    const byOption = (read: PcSheet, option: PcCatalogOptionDetail) => read.build.features.filter(feature => feature.source.catalogId === option.id);
    const current = (read: PcSheet, id = pool.id) => read.calculated.pools.find(entry => entry.id === id)?.current;
    const maneuverKey = master.choices.find(choice => choice.kind === 'optionalFeature')!.key;
    expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice')).toHaveLength(1);
    expect(byOption(sheet, superiority)).toEqual([expect.objectContaining({ classId: ID, poolIds: [pool.id] })]);
    for (const option of [ambush, trip]) {
      expect(byOption(sheet, option)).toEqual([expect.objectContaining({ classId: ID, from: { ref: `subclass:${ID}`, choice: maneuverKey },
        poolIds: [pool.id], source: expect.objectContaining({ applied: ['consumes.superiority-dice'] }) })]);
    }
    expect(sheet.calculated.pools.find(entry => entry.id === pool.id)).toMatchObject({ capacity: 4, current: 4 });

    // One spend through a borrower's counter: the single pool, and so every counter showing it, reads 3/4 after reload.
    const before = await made.read();
    await made.command({ kind: 'spendPool', expected: expected(before), poolId: pool.id, amount: 1 }).expect(200);
    const spent = await made.read();
    expect(current(spent)).toBe(3);
    // A repeat with the old revisions conflicts and changes nothing.
    await made.command({ kind: 'spendPool', expected: expected(before), poolId: pool.id, amount: 1 }).expect(409);
    const unchanged = await made.read();
    expect(unchanged.revisions).toEqual(spent.revisions);
    expect(current(unchanged)).toBe(3);

    // An unchanged save keeps every mark, link and the spend; a stale one is refused.
    await made.save({ expectedRevision: spent.revisions.build, build: spent.build }, made.owner.token).expect(200);
    const saved = await made.read();
    expect(saved.build.features).toEqual(spent.build.features);
    expect(saved.build.pools).toEqual(spent.build.pools);
    expect(saved.play.spent).toEqual(spent.play.spent);

    // Forged marks on a held maneuver and a typed namesake: the stored marks stay, the namesake gets none and links nothing.
    const [heldAmbush] = byOption(saved, ambush);
    const namesake: PcFeature = { id: 'feature-namesake' as PcFeatureId, name: 'Ambush', category: 'class', classId: ID, choices: [], paragraphs: ['Typed.'],
      source: { name: 'Ambush', applied: ['consumes.superiority-dice', 'subclass.1'] } };
    const forged = saved.build.features.map(feature => feature.id === heldAmbush.id
      ? { ...feature, source: { ...feature.source, applied: ['unlinked.superiority-dice', 'consumes.focus', 'subclass.999'] } } : feature);
    await made.save({ expectedRevision: saved.revisions.build, build: { ...saved.build, features: [...forged, namesake] } }, made.owner.token).expect(200);
    const afterForged = await made.read();
    // A save from the revision before that change is stale: refused, nothing written.
    await made.save({ expectedRevision: saved.revisions.build, build: { ...saved.build, features: saved.build.features.filter(feature => feature.id !== heldAmbush.id) } }, made.owner.token).expect(409);
    expect(await made.read()).toEqual(afterForged);
    expect(byOption(afterForged, ambush)).toEqual([heldAmbush]);
    expect(afterForged.build.features.find(feature => feature.id === namesake.id)).toMatchObject({ source: { name: 'Ambush' } });
    expect(afterForged.build.features.find(feature => feature.id === namesake.id)?.source.applied).toBeUndefined();
    expect(afterForged.build.features.find(feature => feature.id === namesake.id)?.poolIds ?? []).toEqual([]);

    // A hidden pick read and saved back by the player keeps its link, marks and the spend.
    await made.hide(ambush.id);
    const hiddenRead = await made.read();
    await made.save({ expectedRevision: hiddenRead.revisions.build, build: hiddenRead.build }, made.owner.token).expect(200);
    await made.hide(ambush.id, false);
    const afterHidden = await made.read();
    expect(byOption(afterHidden, ambush)).toEqual([heldAmbush]);
    expect(current(afterHidden)).toBe(3);

    // The player stops tracking the cost on Ambush: the unlink is remembered and survives an unchanged save.
    const untrack = afterHidden.build.features.filter(feature => feature.id !== namesake.id)
      .map(feature => feature.id === heldAmbush.id ? { ...feature, poolIds: [] } : feature);
    await made.save({ expectedRevision: afterHidden.revisions.build, build: { ...afterHidden.build, features: untrack } }, made.owner.token).expect(200);
    const unlinked = await made.read();
    expect(byOption(unlinked, ambush)).toEqual([expect.objectContaining({ poolIds: [], source: expect.objectContaining({ applied: ['consumes.superiority-dice', 'unlinked.superiority-dice'] }) })]);
    expect(byOption(unlinked, trip)[0].poolIds).toEqual([pool.id]);
    await made.save({ expectedRevision: unlinked.revisions.build, build: unlinked.build }, made.owner.token).expect(200);
    expect((await made.read()).build.features).toEqual(unlinked.build.features);

    // Removing the provider (the pool left in the request) retires the pool and every link; acquiring it again makes a new
    // pool that Trip Attack borrows while Ambush stays unlinked.
    const [provider] = byOption(unlinked, superiority);
    const reread = await made.read();
    await made.save({ expectedRevision: reread.revisions.build, build: { ...reread.build, features: reread.build.features.filter(feature => feature.id !== provider.id) } }).expect(200);
    const without = await made.read();
    expect(without.build.pools.filter(entry => entry.resourceKey === 'superiority-dice')).toEqual([]);
    expect(without.build.features.flatMap(feature => feature.poolIds ?? []).filter(id => id === pool.id)).toEqual([]);
    const keys = resolveAcquirePlan(superiority, { build: without.build, entity: without.entity, classId: ID, characterLevel: 3 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    await made.save({ expectedRevision: without.revisions.build, build: without.build, acquire: [{ optionId: superiority.id, classId: ID, keys }] }).expect(200);
    const replaced = await made.read();
    const [fresh] = replaced.build.pools.filter(entry => entry.resourceKey === 'superiority-dice');
    expect(fresh.id).not.toBe(pool.id);
    expect(byOption(replaced, trip)[0].poolIds).toEqual([fresh.id]);
    expect(byOption(replaced, ambush)[0].poolIds).toEqual([]);
    expect(current(replaced, fresh.id)).toBe(4);
  });

  test('a maneuver added directly without a class, or before any provider, links nothing; one added with the Fighter after its provider borrows it', async () => {
    const made = await catalog();
    const trip = await made.byKey('optionalFeature:trip attack|xphb');
    const add = async (patch: Partial<PcFeature>) => {
      const before = await made.read();
      const feature: PcFeature = { id: `feature-trip-${before.build.features.length}` as PcFeatureId, name: trip.name, category: 'class', choices: [], paragraphs: [],
        source: { name: trip.name, catalogId: trip.id }, ...patch };
      await made.save({ expectedRevision: before.revisions.build, build: { ...before.build, features: [...before.build.features, feature] } }, made.owner.token).expect(200);
      return (await made.read()).build.features.find(entry => entry.id === feature.id)!;
    };
    const fighter = await made.byKey('class:fighter|xphb');
    await made.save(made.levelTo(await made.read(), fighter, 3)).expect(200);
    // No provider yet, with the Fighter named.
    expect((await add({ classId: ID })).poolIds ?? []).toEqual([]);
    const { sheet } = await fighterAt(made, 'xphb', 3);
    const pool = sheet.build.pools.find(entry => entry.resourceKey === 'superiority-dice')!;
    // The earlier one now borrows; one without a class does not.
    expect(sheet.build.features.find(entry => entry.id.startsWith('feature-trip'))?.poolIds).toEqual([pool.id]);
    const loose = await add({});
    expect(loose.classId).toBeUndefined();
    expect(loose.poolIds ?? []).toEqual([]);
  });

  // 04-R1: Features → Add with the default "Its own class" sends the feature without a class, as the form does. The server
  // records the one class holding its parent, so the dice read that class's level after a reload; two such classes stay
  // unlinked, and an explicit class holds.
  test('Nyx: Sneak Attack added directly to a Rogue 5 without it follows the Rogue and reads 3d6 after reload; ambiguous stays unlinked; explicit holds', async () => {
    const made = await catalog();
    const rogue = await made.byKey('class:rogue|xphb');
    const sneakOption = await made.byKey('classFeature:sneak attack|rogue|xphb|1|xphb');
    await made.save(made.levelTo(await made.read(), rogue, 5)).expect(200);
    const leveled = await made.read();
    const without = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.source.catalogId !== sneakOption.id);
    await made.save({ expectedRevision: leveled.revisions.build, build: { ...leveled.build, features: without(leveled) } }, made.owner.token).expect(200);
    const five = await made.read();
    expect(without(five)).toEqual(five.build.features);

    const add = async (before: PcSheet, patch: Partial<PcFeature> = {}) => {
      const feature: PcFeature = { id: 'feature-sneak' as PcFeatureId, name: sneakOption.name, category: 'class', level: 1, choices: [], paragraphs: [],
        source: { name: sneakOption.name, book: 'XPHB', catalogId: sneakOption.id }, ...patch };
      const build = { ...before.build, features: [...without(before), feature] };
      const keys = resolveAcquirePlan(sneakOption, { build, entity: before.entity, featureId: feature.id, characterLevel: 5 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      const acquire = keys.length ? [{ optionId: sneakOption.id, featureId: feature.id, keys }] : undefined;
      await made.save({ expectedRevision: before.revisions.build, build, ...acquire ? { acquire } : {} }, made.owner.token).expect(200);
      const sheet = await made.read();
      return { sheet, added: sheet.build.features.find(entry => entry.id === feature.id)! };
    };
    const { sheet: sole, added } = await add(five);
    expect(added.classId).toBe(ID);
    expect(added.source.applied?.filter(mark => mark.startsWith(PC_FEATURE_DICE_MARK))).toHaveLength(1);
    expect(pcFeatureDice(added, sole.build.classes)).toEqual({ count: 3, faces: 6 });
    // An unchanged save keeps the link and the mark.
    await made.save({ expectedRevision: sole.revisions.build, build: sole.build }, made.owner.token).expect(200);
    expect((await made.read()).build.features.find(entry => entry.id === added.id)).toEqual(added);

    // Two classes holding the Rogue (the GM adds the second): the default add names none; an explicit class is kept and reads its own level.
    const second = 'second' as PcClassId;
    const [entry] = sole.build.classes;
    const twoClasses = { ...sole.build, features: without(sole), classes: [entry, { ...entry, id: second, level: 2 }],
      levels: [...sole.build.levels ?? [], { level: 6, classId: second, spells: [] }, { level: 7, classId: second, spells: [] }] };
    await made.save({ expectedRevision: sole.revisions.build, build: twoClasses }).expect(200);
    const both = await made.read();
    const ambiguous = await add(both);
    expect(ambiguous.added.classId).toBeUndefined();
    expect(pcFeatureDice(ambiguous.added, ambiguous.sheet.build.classes)).toBeUndefined();
    const explicit = await add(ambiguous.sheet, { classId: second });
    expect(explicit.added.classId).toBe(second);
    expect(pcFeatureDice(explicit.added, explicit.sheet.build.classes)).toEqual({ count: 1, faces: 6 });
  });

  test('Nyx: Sneak Attack reads the Rogue column through Undo; a typed namesake gains no mark; removing the class unlinks its dice', async () => {
    const made = await catalog();
    const rogue = await made.byKey('class:rogue|xphb');
    await made.save(made.levelTo(await made.read(), rogue, 5)).expect(200);
    const five = await made.read();
    const sneak = five.build.features.find(feature => feature.name === 'Sneak Attack')!;
    expect(sneak.source.applied?.filter(mark => mark.startsWith(PC_FEATURE_DICE_MARK))).toHaveLength(1);
    expect(pcFeatureDice(sneak, five.build.classes)).toEqual({ count: 3, faces: 6 });

    const options = new Map([rogue, await made.byKey('classFeature:sneak attack|rogue|xphb|1|xphb')].map(option => [option.id, option]));
    const undo = resolveChangePlan(five, { kind: 'removeLevels', fromLevel: 5 }, options);
    await made.save({ build: undo.build, expectedRevision: five.revisions.build }).expect(200);
    const four = await made.read();
    expect(pcFeatureDice(four.build.features.find(feature => feature.id === sneak.id)!, four.build.classes)).toEqual({ count: 2, faces: 6 });

    // A typed feature of the same name, with a forged mark, is stored without it.
    const namesake: PcFeature = { id: 'feature-typed' as PcFeatureId, name: 'Sneak Attack', category: 'class', classId: ID, choices: [], paragraphs: ['Typed.'],
      source: { name: 'Sneak Attack', applied: [`${PC_FEATURE_DICE_MARK}9d6`] } };
    await made.save({ expectedRevision: four.revisions.build, build: { ...four.build, features: [...four.build.features, namesake] } }, made.owner.token).expect(200);
    const typed = (await made.read()).build.features.find(feature => feature.id === namesake.id)!;
    expect(typed.source.applied).toBeUndefined();
    expect(pcFeatureDice(typed, four.build.classes)).toBeUndefined();

    const withTyped = await made.read();
    const removal = resolveChangePlan(withTyped, { kind: 'removeLevels', fromLevel: 1 }, options);
    await made.save({ build: removal.build, expectedRevision: withTyped.revisions.build }).expect(200);
    const left = await made.read();
    expect(left.build.classes).toEqual([]);
    expect(left.build.features.filter(feature => feature.classId !== undefined)).toEqual([]);
    expect(left.build.features.flatMap(feature => pcFeatureDice(feature, left.build.classes) ?? [])).toEqual([]);
  });
});

// catalog-resource-costs 02 (design §3, §4 case 4): a Psi Warrior 5 / Soulknife 9 each pay from their own subclass's Psionic
// Power. A power of the other subclass, or a three-die cost, never links. GM-authored homebrew in the shape of the D2 rows.
describe('Psionic Energy Dice per subclass instance (catalog-resource-costs 02)', () => {
  const ROGUE = 'rogue' as PcClassId;
  const table = [0, 0, 4, 4, 6, 6, 6, 6, 8, 8, 8, 8, 10, 10, 10, 10, 12, 12, 12, 12];
  const dice = { resources: [{ key: 'psionic-energy-dice', label: 'Psionic Energy Dice', capacity: { kind: 'table' as const, by: 'classLevel' as const, table },
    recovery: [{ on: 'short' as const, kind: 'fixed' as const, amount: 1 }, { on: 'long' as const, kind: 'all' as const }] }] };
  const pay = (amount: number) => ({ consumes: [{ resourceKey: 'psionic-energy-dice', amount }] });

  test('Protective Field pays the Fighter, Psychic Teleportation the Rogue; the wrong parent and a three-die cost stay manual; rests refill each', async () => {
    const made = await setup();
    const { create, detail, save, read, command } = made;
    const option = async (input: PcCatalogCreateInput) => detail((await create(input)).id);
    const fighter = await option({ kind: 'class', name: 'Fighter', description: 'Fights.' });
    const rogue = await option({ kind: 'class', name: 'Rogue', description: 'Sneaks.' });
    const psi = await option({ kind: 'subclass', name: 'Psi Warrior', description: 'Mind.', parentId: fighter.id });
    const knife = await option({ kind: 'subclass', name: 'Soulknife', description: 'Blades.', parentId: rogue.id });
    const power = (parent: PcCatalogOptionDetail) => option({ kind: 'subclassFeature', name: 'Psionic Power', description: 'Dice.', level: 3, parentId: parent.id, metadata: dice });
    const [psiPower, knifePower] = [await power(psi), await power(knife)];
    const field = await option({ kind: 'subclassFeature', name: 'Protective Field', description: 'Shield.', level: 3, parentId: psi.id, metadata: pay(1) });
    const teleport = await option({ kind: 'subclassFeature', name: 'Psychic Teleportation', description: 'Blink.', level: 3, parentId: knife.id, metadata: pay(1) });
    const bastion = await option({ kind: 'subclassFeature', name: 'Bulwark', description: 'Three dice.', level: 3, parentId: psi.id, metadata: pay(3) });

    const start = await read();
    const classes: PcClass[] = [
      { id: ID, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(psi), level: 5, hitDie: 10 },
      { id: ROGUE, origin: pcBuildOrigin(rogue), subclass: pcBuildOrigin(knife), level: 9, hitDie: 8 },
    ];
    const build: PcBuild = { ...start.build, startingClassId: ID, classes,
      levels: Array.from({ length: 14 }, (_, i) => ({ level: i + 1, classId: i < 5 ? ID : ROGUE, spells: [] })) };
    const request = (target: PcCatalogOptionDetail, classId: PcClassId): PcAcquireRequest => ({ optionId: target.id, classId, keys: resolveAcquirePlan(target,
      { build, entity: start.entity, classId, characterLevel: 14 }).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) });
    await save({ expectedRevision: start.revisions.build, build, acquire: [
      request(field, ID), request(psiPower, ID), request(knifePower, ROGUE), request(teleport, ROGUE), request(field, ROGUE), request(bastion, ID),
    ] }).expect(200);
    const sheet = await read();
    const poolOn = (classId: PcClassId) => sheet.build.pools.find(pool => pool.resourceKey === 'psionic-energy-dice' && pool.scaling?.classId === classId)!;
    const [psiPool, knifePool] = [poolOn(ID), poolOn(ROGUE)];
    const linked = (target: PcCatalogOptionDetail) => sheet.build.features.filter(feature => feature.source.catalogId === target.id)
      .map(feature => [feature.classId, feature.poolIds ?? []]);
    expect(linked(field)).toEqual([[ID, [psiPool.id]], [ROGUE, []]]);
    expect(linked(teleport)).toEqual([[ROGUE, [knifePool.id]]]);
    expect(linked(bastion)).toEqual([[ID, []]]);
    expect(sheet.build.features.find(feature => feature.source.catalogId === bastion.id)?.source.applied).toBeUndefined();
    expect(sheet.build.features.find(feature => feature.source.catalogId === field.id)?.source.applied).toEqual(['consumes.psionic-energy-dice', `subclass.${psi.id}`]);

    const now = async () => {
      const read2 = await read();
      return { read: read2, counts: [psiPool.id, knifePool.id].map(id => read2.calculated.pools.find(pool => pool.id === id)?.current) };
    };
    expect((await now()).counts).toEqual([6, 8]);
    const spend = async (poolId: string) => {
      const { read: before } = await now();
      await command({ kind: 'spendPool', expected: { build: before.revisions.build, play: before.revisions.play }, poolId, amount: 1 }).expect(200);
    };
    await spend(psiPool.id);
    await spend(psiPool.id);
    await spend(knifePool.id);
    expect((await now()).counts).toEqual([4, 7]);
    const rest = async (kind: 'short' | 'long') => {
      const { read: before } = await now();
      await command({ kind: 'rest', expected: { build: before.revisions.build, play: before.revisions.play }, rest: { kind, completed: true } }).expect(200);
    };
    await rest('short');
    expect((await now()).counts).toEqual([5, 8]);
    await rest('long');
    expect((await now()).counts).toEqual([6, 8]);

    // An unchanged save keeps every link and mark.
    const { read: last } = await now();
    await save({ expectedRevision: last.revisions.build, build: last.build }, made.owner.token).expect(200);
    expect((await read()).build.features).toEqual(last.build.features);
  });
});

// catalog-resource-costs 02 fix round 1 (02-R1–R6): ownership of the shared dice through the real save and fresh reads.
describe('shared dice ownership evidence through the real save (catalog-resource-costs 02 fix round 1)', () => {
  const SECOND = 'warlord' as PcClassId;
  const ROGUE = 'rogue' as PcClassId;
  const psiTable = [0, 0, 4, 4, 6, 6, 6, 6, 8, 8, 8, 8, 10, 10, 10, 10, 12, 12, 12, 12];
  const resource = (key: string, label: string, table = psiTable) => ({ resources: [{ key, label, capacity: { kind: 'table' as const, by: 'classLevel' as const, table },
    recovery: [{ on: 'long' as const, kind: 'all' as const }] }] });
  const pay = (key: string, amount = 1) => ({ consumes: [{ resourceKey: key, amount }] });
  type Made = Awaited<ReturnType<typeof setup>>;
  const keysOf = (option: PcCatalogOptionDetail, build: PcBuild, entity: DnD5eEntityDetails, classId: PcClassId) =>
    resolveAcquirePlan(option, { build, entity, classId, characterLevel: build.classes.reduce((sum, entry) => sum + entry.level, 0) }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
  /** The GM's save acquiring each option on its class, as Build's preview confirms them. */
  const acquire = async (made: Made, ...requests: [PcCatalogOptionDetail, PcClassId][]) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: requests.map(([option, classId]): PcAcquireRequest => ({ optionId: option.id, classId, keys: keysOf(option, sheet.build, sheet.entity, classId) })) }).expect(200);
    return made.read();
  };
  /** A player's direct save of the build as read with `change` applied to it. */
  const put = async (made: Made, change: (build: PcBuild) => PcBuild, token = made.owner.token) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: change(sheet.build) }, token).expect(200);
    return made.read();
  };
  const withPoolIds = (id: PcFeatureId, poolIds: string[]) => (build: PcBuild): PcBuild =>
    ({ ...build, features: build.features.map(feature => feature.id === id ? { ...feature, poolIds: poolIds as PcFeature['poolIds'] } : feature) });
  const byOption = (sheet: PcSheet, option: PcCatalogOptionDetail) => sheet.build.features.filter(feature => feature.source.catalogId === option.id);
  const twoClasses = async (made: Made, first: PcClass, second: PcClass) => {
    const start = await made.read();
    await made.save({ expectedRevision: start.revisions.build, build: { ...start.build, startingClassId: first.id, classes: [first, second],
      levels: Array.from({ length: first.level + second.level }, (_, i) => ({ level: i + 1, classId: i < first.level ? first.id : second.id, spells: [] })) } }).expect(200);
  };

  test('02-R1/R5/R6: Psi costs need the bound Psionic Power; a player cannot add the dice; a hidden former parent never reaches the player', async () => {
    const made = await setup();
    const option = async (input: PcCatalogCreateInput) => made.detail((await made.create(input)).id);
    const fighter = await option({ kind: 'class', name: 'Fighter', description: 'Fights.' });
    const rogue = await option({ kind: 'class', name: 'Rogue', description: 'Sneaks.' });
    const psi = await option({ kind: 'subclass', name: 'Psi Warrior', description: 'Mind.', parentId: fighter.id });
    const other = await option({ kind: 'subclass', name: 'Mind Knight', description: 'Other.', parentId: fighter.id });
    const knife = await option({ kind: 'subclass', name: 'Soulknife', description: 'Blades.', parentId: rogue.id });
    const power = (parent: PcCatalogOptionDetail) => option({ kind: 'subclassFeature', name: 'Psionic Power', description: 'Dice.', level: 3, parentId: parent.id,
      metadata: resource('psionic-energy-dice', 'Psionic Energy Dice') });
    const [psiPower, knifePower] = [await power(psi), await power(knife)];
    const field = await option({ kind: 'subclassFeature', name: 'Protective Field', description: 'Shield.', level: 3, parentId: psi.id, metadata: pay('psionic-energy-dice') });
    const well = await option({ kind: 'optionalFeature', name: 'Psychic Well', description: 'Unrelated dice.', metadata: resource('psionic-energy-dice', 'Psychic Well') });
    const spark = await option({ kind: 'optionalFeature', name: 'Mind Spark', description: 'No parent.', metadata: pay('psionic-energy-dice') });
    await twoClasses(made, { id: ID, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(psi), level: 5, hitDie: 10 },
      { id: ROGUE, origin: pcBuildOrigin(rogue), subclass: pcBuildOrigin(knife), level: 9, hitDie: 8 });

    // 02-R1: Psionic Power skipped, an unrelated grant of the key on the Fighter: Field and an unparented consumer stay manual.
    let sheet = await acquire(made, [well, ID], [field, ID], [spark, ID], [knifePower, ROGUE]);
    const wellPool = sheet.build.pools.find(pool => pool.source.catalogId === well.id)!;
    const knifePool = sheet.build.pools.find(pool => pool.source.catalogId === knifePower.id)!;
    expect(wellPool.scaling).toMatchObject({ classId: ID });
    expect(byOption(sheet, field).map(feature => feature.poolIds ?? [])).toEqual([[]]);
    expect(byOption(sheet, spark).map(feature => feature.poolIds ?? [])).toEqual([[]]);
    // The real Psionic Power arrives: Field links exactly its pool, never the substitute's; Mind Spark stays manual.
    sheet = await acquire(made, [psiPower, ID]);
    const psiPool = sheet.build.pools.find(pool => pool.source.catalogId === psiPower.id)!;
    expect(byOption(sheet, psiPower)).toEqual([expect.objectContaining({ classId: ID, poolIds: [psiPool.id] })]);
    expect(byOption(sheet, field)).toEqual([expect.objectContaining({ classId: ID, poolIds: [psiPool.id],
      source: expect.objectContaining({ applied: ['consumes.psionic-energy-dice', `subclass.${psi.id}`] }) })]);
    expect(byOption(sheet, spark).map(feature => feature.poolIds ?? [])).toEqual([[]]);
    const [fieldId] = byOption(sheet, field).map(feature => feature.id);

    // 02-R5: the player sends the Rogue's dice and the substitute beside Field's link, and a counter of their own.
    const own: PcBuild['pools'][number] = { id: 'pool-own-field' as PcBuild['pools'][number]['id'], label: 'Own', capacity: 2, source: { name: 'Own' }, recovery: [] };
    sheet = await put(made, build => withPoolIds(fieldId, [psiPool.id, knifePool.id, wellPool.id, own.id])({ ...build, pools: [...build.pools, own] }));
    expect(byOption(sheet, field)[0].poolIds).toEqual([psiPool.id, own.id]);
    // Stop tracking, then the link sent back: refused the same way, the unlink kept, the own counter untouched.
    sheet = await put(made, withPoolIds(fieldId, [own.id]));
    expect(byOption(sheet, field)[0]).toMatchObject({ poolIds: [own.id], source: { applied: ['consumes.psionic-energy-dice', `subclass.${psi.id}`, 'unlinked.psionic-energy-dice'] } });
    sheet = await put(made, withPoolIds(fieldId, [own.id, psiPool.id, knifePool.id]));
    expect(byOption(sheet, field)[0].poolIds).toEqual([own.id]);
    // The independent counter still spends on its own and the dice stay full.
    const spend = async (poolId: string) => {
      const before = await made.read();
      await made.command({ kind: 'spendPool', expected: { build: before.revisions.build, play: before.revisions.play }, poolId, amount: 1 }).expect(200);
      return made.read();
    };
    sheet = await spend(own.id);
    expect([own.id, psiPool.id].map(id => sheet.calculated.pools.find(pool => pool.id === id)?.current)).toEqual([1, 6]);
    // Removing the unrelated well with its pool (as Build's removal sends it) leaves Field's state as it was, and an unchanged save after.
    sheet = await put(made, build => ({ ...build, features: build.features.filter(feature => feature.source.catalogId !== well.id),
      pools: build.pools.filter(pool => pool.id !== wellPool.id) }), made.gm.token);
    expect(sheet.build.pools.some(pool => pool.id === wellPool.id)).toBe(false);
    expect(byOption(sheet, field)[0].poolIds).toEqual([own.id]);
    const unchanged = await put(made, build => build);
    expect(unchanged.build).toEqual(sheet.build);

    // 02-R6: the GM moves Field under the visible Mind Knight and hides the Psi Warrior. The player's read carries no mark naming
    // it, an unchanged save keeps the stored mark, and the GM still reads it.
    await made.edit(field.id, { parentId: other.id });
    await made.hide(psi.id);
    const player = await made.read();
    expect(JSON.stringify(player)).not.toContain(`subclass.${psi.id}`);
    expect(player.build.features.find(feature => feature.id === fieldId)?.source.applied).toEqual(['consumes.psionic-energy-dice', 'unlinked.psionic-energy-dice']);
    await made.save({ expectedRevision: player.revisions.build, build: player.build }, made.owner.token).expect(200);
    const stored = (await made.stored())!.build.features.find(feature => feature.id === fieldId)!;
    expect(stored.source.applied).toEqual(['consumes.psionic-energy-dice', `subclass.${psi.id}`, 'unlinked.psionic-energy-dice']);
    expect(stored.poolIds).toEqual([own.id]);
    expect((await made.read(made.gm.token)).build.features.find(feature => feature.id === fieldId)?.source.applied).toContain(`subclass.${psi.id}`);
    expect(await made.read()).toEqual({ ...player, revisions: expect.anything() });
  });

  test('02-R2/R4: an ungranted copy owns nothing; a detached copy on one class keeps its ID, link and spend while another class gets its own grant', async () => {
    const made = await setup();
    const option = async (input: PcCatalogCreateInput) => made.detail((await made.create(input)).id);
    const fighter = await option({ kind: 'class', name: 'Fighter', description: 'Fights.' });
    const warlord = await option({ kind: 'class', name: 'Warlord', description: 'Leads.' });
    const superiority = await option({ kind: 'optionalFeature', name: 'Combat Superiority', description: 'Dice.', metadata: resource('superiority-dice', 'Superiority Dice', [0, 0, 4, 4, 4, 4, 5]) });
    const ambush = await option({ kind: 'optionalFeature', name: 'Ambush', description: 'Hide.', metadata: pay('superiority-dice') });
    const trip = await option({ kind: 'optionalFeature', name: 'Trip Attack', description: 'Trip.', metadata: pay('superiority-dice') });
    await twoClasses(made, { id: ID, origin: pcBuildOrigin(fighter), level: 3, hitDie: 10 }, { id: SECOND, origin: pcBuildOrigin(warlord), level: 3, hitDie: 10 });
    let sheet = await acquire(made, [superiority, ID], [ambush, ID]);
    const pool = sheet.build.pools.find(entry => entry.resourceKey === 'superiority-dice')!;
    const [original] = byOption(sheet, superiority);
    expect(original.poolIds).toEqual([pool.id]);
    expect(byOption(sheet, ambush)[0].poolIds).toEqual([pool.id]);

    // 02-R2: a second copy added directly holds no pool, and claiming the ID for it is not a grant.
    const copy: PcFeature = { id: 'feature-copy' as PcFeatureId, name: superiority.name, category: 'class', classId: ID, choices: [], paragraphs: [],
      source: { name: superiority.name, catalogId: superiority.id } };
    sheet = await put(made, build => ({ ...build, features: [...build.features, { ...copy, poolIds: [pool.id] as PcFeature['poolIds'] }] }));
    expect(sheet.build.features.find(feature => feature.id === copy.id)?.poolIds ?? []).toEqual([]);
    expect(sheet.build.pools).toEqual([pool]);
    // The original removed with the pool still sent for Ambush: the pool and its link retire; the copy restores nothing.
    sheet = await put(made, build => ({ ...build, features: build.features.filter(feature => feature.id !== original.id) }));
    expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice')).toEqual([]);
    expect(byOption(sheet, ambush)[0].poolIds ?? []).toEqual([]);
    expect(sheet.build.features.find(feature => feature.id === copy.id)?.poolIds ?? []).toEqual([]);
    expect(await put(made, build => build)).toEqual({ ...sheet, revisions: expect.anything() });
    sheet = await put(made, build => ({ ...build, features: build.features.filter(feature => feature.id !== copy.id) }));

    // 02-R4: a fresh grant on the Fighter, one spend, then Configure uses makes it manual (scaling dropped, key kept).
    sheet = await acquire(made, [superiority, ID]);
    const first = sheet.build.pools.find(entry => entry.resourceKey === 'superiority-dice')!;
    expect(byOption(sheet, ambush)[0].poolIds).toEqual([first.id]);
    const spendOn = async (poolId: string) => {
      const before = await made.read();
      await made.command({ kind: 'spendPool', expected: { build: before.revisions.build, play: before.revisions.play }, poolId, amount: 1 }).expect(200);
    };
    await spendOn(first.id);
    sheet = await put(made, build => ({ ...build, pools: build.pools.map(entry => {
      if (entry.id !== first.id) return entry;
      const manual = { ...entry, capacity: 4 };
      delete manual.scaling;
      return manual;
    }) }));
    const manual = sheet.build.pools.find(entry => entry.id === first.id)!;
    expect(manual).toMatchObject({ resourceKey: 'superiority-dice', capacity: 4 });
    expect(manual.scaling).toBeUndefined();
    expect(byOption(sheet, ambush)[0].poolIds).toEqual([first.id]);
    expect(sheet.calculated.pools.find(entry => entry.id === first.id)?.current).toBe(3);
    // The Warlord's own grant is offered and made; Trip Attack on the Warlord borrows it, Ambush keeps the manual copy.
    expect(resolveAcquirePlan(superiority, { build: sheet.build, entity: sheet.entity, classId: SECOND, characterLevel: 6 }).lines
      .find(line => line.kind === 'pool')?.alreadyPresent).toBeFalsy();
    sheet = await acquire(made, [superiority, SECOND], [trip, SECOND]);
    const second = sheet.build.pools.find(entry => entry.resourceKey === 'superiority-dice' && entry.scaling?.classId === SECOND)!;
    expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice').map(entry => entry.id)).toEqual([first.id, second.id]);
    expect(byOption(sheet, superiority).map(feature => [feature.classId, feature.poolIds])).toEqual([[ID, [first.id]], [SECOND, [second.id]]]);
    expect(byOption(sheet, trip)[0].poolIds).toEqual([second.id]);
    expect(byOption(sheet, ambush)[0].poolIds).toEqual([first.id]);
    expect([first.id, second.id].map(id => sheet.calculated.pools.find(entry => entry.id === id)?.current)).toEqual([3, 4]);
    // A replay of either class's grant adds nothing; detached on both classes, each keeps its copy and gets none.
    const replay = (classId: PcClassId) => resolveAcquirePlan(superiority, { build: sheet.build, entity: sheet.entity, classId, characterLevel: 6 }).lines
      .find(line => line.kind === 'pool')?.alreadyPresent;
    expect([replay(ID), replay(SECOND)]).toEqual([true, true]);
    sheet = await put(made, build => ({ ...build, pools: build.pools.map(entry => {
      if (entry.id !== second.id) return entry;
      const detached = { ...entry, capacity: 4 };
      delete detached.scaling;
      return detached;
    }) }));
    expect([replay(ID), replay(SECOND)]).toEqual([true, true]);
    sheet = await acquire(made, [superiority, ID], [superiority, SECOND]);
    expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice').map(entry => [entry.id, entry.scaling])).toEqual([[first.id, undefined], [second.id, undefined]]);
    expect(byOption(sheet, superiority)).toHaveLength(2);
    expect([byOption(sheet, ambush)[0].poolIds, byOption(sheet, trip)[0].poolIds]).toEqual([[first.id], [second.id]]);
    expect(sheet.calculated.pools.find(entry => entry.id === first.id)?.current).toBe(3);
  });

  test('02-R2/R5 omitted definition: a player claim with the dice left out neither restores nor relinks; manual conversion, overlap, own and other counters stay', async () => {
    const made = await setup();
    const option = async (input: PcCatalogCreateInput) => made.detail((await made.create(input)).id);
    const fighter = await option({ kind: 'class', name: 'Fighter', description: 'Fights.' });
    const superiority = await option({ kind: 'optionalFeature', name: 'Combat Superiority', description: 'Dice.', metadata: resource('superiority-dice', 'Superiority Dice', [0, 0, 4, 4, 4, 4, 5]) });
    const ambush = await option({ kind: 'optionalFeature', name: 'Ambush', description: 'Hide.', metadata: pay('superiority-dice') });
    const trip = await option({ kind: 'optionalFeature', name: 'Trip Attack', description: 'Trip.', metadata: pay('superiority-dice') });
    const start = await made.read();
    await made.save({ expectedRevision: start.revisions.build, build: { ...start.build, startingClassId: ID, classes: [{ id: ID, origin: pcBuildOrigin(fighter), level: 3, hitDie: 10 }],
      levels: Array.from({ length: 3 }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) } }).expect(200);
    let sheet = await acquire(made, [superiority, ID], [ambush, ID], [trip, ID]);
    const pool = sheet.build.pools.find(entry => entry.resourceKey === 'superiority-dice')!;
    const [original] = byOption(sheet, superiority);
    const [ambushId, tripId] = [byOption(sheet, ambush)[0].id, byOption(sheet, trip)[0].id];
    expect([original, ...byOption(sheet, ambush), ...byOption(sheet, trip)].map(feature => feature.poolIds)).toEqual([[pool.id], [pool.id], [pool.id]]);
    // A player's own counter and a manual counter of another key, both linked to Trip Attack; then one die spent.
    const own: PcPoolDefinition = { id: 'own' as PcManualPoolId, label: 'Own', capacity: 2, source: { name: 'Own' }, recovery: [] };
    const other: PcPoolDefinition = { id: 'other-key' as PcManualPoolId, label: 'Runes', capacity: 1, source: { name: 'Runes' }, resourceKey: 'runes', recovery: [] };
    const withoutDice = (build: PcBuild) => build.pools.filter(entry => entry.id !== pool.id);
    sheet = await put(made, build => withPoolIds(tripId, [own.id, other.id])({ ...build, pools: [...build.pools, own, other] }));
    expect(byOption(sheet, trip)[0]).toMatchObject({ poolIds: [own.id, other.id], source: { applied: expect.arrayContaining(['unlinked.superiority-dice']) } });
    await made.command({ kind: 'spendPool', expected: { build: sheet.revisions.build, play: sheet.revisions.play }, poolId: pool.id, amount: 1 }).expect(200);

    // 02-R5: the unlinked Trip Attack sends the dice ID back. With the definition included (control) or omitted, Trip stays
    // unlinked, Ambush keeps the pool and its spend, and Trip's own and other-key counters stay.
    for (const pools of [(build: PcBuild) => build.pools, withoutDice]) {
      sheet = await put(made, build => withPoolIds(tripId, [own.id, other.id, pool.id])({ ...build, pools: pools(build) }));
      expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice')).toEqual([pool]);
      expect([byOption(sheet, trip)[0].poolIds, byOption(sheet, ambush)[0].poolIds]).toEqual([[own.id, other.id], [pool.id]]);
      expect(sheet.calculated.pools.find(entry => entry.id === pool.id)?.current).toBe(3);
    }
    expect((await put(made, build => build)).build).toEqual(sheet.build);

    // 02-R2: an ungranted copy that claims the ID while the original is removed. With the definition included (control) or
    // omitted, nothing restores the pool and no feature keeps the link; the independent counters stay.
    const copy: PcFeature = { id: 'feature-copy' as PcFeatureId, name: superiority.name, category: 'class', classId: ID, choices: [], paragraphs: [],
      source: { name: superiority.name, catalogId: superiority.id } };
    sheet = await put(made, build => ({ ...build, features: [...build.features, copy] }));
    const locked = sheet;
    for (const pools of [(build: PcBuild) => build.pools, withoutDice]) {
      const stored = await made.stored();
      await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?', [JSON.stringify({ ...stored!.build, ...locked.build }), made.id]);
      sheet = await put(made, build => ({ ...build, pools: pools(build), features: build.features.filter(feature => feature.id !== original.id)
        .map(feature => feature.id === copy.id ? { ...feature, poolIds: [pool.id] as PcFeature['poolIds'] } : feature) }));
      expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice')).toEqual([]);
      expect([copy.id, ambushId, tripId].map(id => sheet.build.features.find(feature => feature.id === id)?.poolIds ?? [])).toEqual([[], [], [own.id, other.id]]);
      expect((await put(made, build => build)).build).toEqual(sheet.build);
    }

    // A genuine overlap the locked build records (the copy also holds the granted ID) survives the original's removal with the
    // definition omitted: the pool, its spend and Ambush's link stay.
    const overlap = { ...locked.build, features: locked.build.features.map(feature => feature.id === copy.id ? { ...feature, poolIds: [pool.id] } : feature) };
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?', [JSON.stringify({ ...(await made.stored())!.build, ...overlap }), made.id]);
    sheet = await put(made, build => ({ ...build, pools: withoutDice(build), features: build.features.filter(feature => feature.id !== original.id) }));
    expect(sheet.build.pools.filter(entry => entry.resourceKey === 'superiority-dice')).toEqual([pool]);
    expect([copy.id, ambushId, tripId].map(id => sheet.build.features.find(feature => feature.id === id)?.poolIds)).toEqual([[pool.id], [pool.id], [own.id, other.id]]);
    expect(sheet.calculated.pools.find(entry => entry.id === pool.id)?.current).toBe(3);

    // A deliberate manual conversion in one save keeps the link Trip sends to it.
    sheet = await put(made, build => withPoolIds(tripId, [own.id, other.id, pool.id])({ ...build, pools: build.pools.map(entry => {
      if (entry.id !== pool.id) return entry;
      const manual = { ...entry, capacity: 4 };
      delete manual.scaling;
      return manual;
    }) }));
    expect(sheet.build.pools.find(entry => entry.id === pool.id)?.scaling).toBeUndefined();
    expect(byOption(sheet, trip)[0].poolIds).toEqual([own.id, other.id, pool.id]);
    expect(byOption(sheet, ambush)[0].poolIds).toEqual([pool.id]);
  });

  test('02-R3: another key keeps the class link beside a sibling counter, and a player still links it by hand', async () => {
    const made = await setup();
    const { option: runeguard } = await made.runeguard();
    const burst = await made.detail((await made.create({ kind: 'optionalFeature', name: 'Rune Burst', description: 'Spend a rune.', metadata: pay('runes') })).id);
    const well = await made.detail((await made.create({ kind: 'optionalFeature', name: 'Rune Well', description: 'Own runes.', metadata: resource('runes', 'Rune Well', [2, 2, 2]) })).id);
    await made.save(made.levelTo(await made.read(), runeguard, 3)).expect(200);
    let sheet = await acquire(made, [burst, ID]);
    const classPool = sheet.build.pools.find(pool => pool.resourceKey === 'runes' && pool.source.catalogId === runeguard.id)!;
    expect(byOption(sheet, burst)[0].poolIds).toEqual([classPool.id]);
    sheet = await acquire(made, [well, ID]);
    const wellPool = sheet.build.pools.find(pool => pool.source.catalogId === well.id)!;
    expect(wellPool).toMatchObject({ resourceKey: 'runes', scaling: { classId: ID } });
    expect(byOption(sheet, burst)[0].poolIds).toEqual([classPool.id]);
    // Unrelated keys keep the existing direct-save behavior: a link the player adds by hand stays.
    const trick: PcFeature = { id: 'feature-trick' as PcFeatureId, name: 'Rune Trick', category: 'class', choices: [], paragraphs: ['Typed.'], source: { name: 'Rune Trick' },
      poolIds: [classPool.id] as PcFeature['poolIds'] };
    sheet = await put(made, build => ({ ...build, features: [...build.features, trick] }));
    expect(sheet.build.features.find(feature => feature.id === trick.id)?.poolIds).toEqual([classPool.id]);
    // Removing the sibling keeps the class pool and Rune Burst's link.
    sheet = await put(made, build => ({ ...build, features: build.features.filter(feature => feature.source.catalogId !== well.id) }), made.gm.token);
    expect(sheet.build.pools.some(pool => pool.id === classPool.id)).toBe(true);
    expect(byOption(sheet, burst)[0].poolIds).toEqual([classPool.id]);
  });
});

describe('catalog spell filters and slot-level grants', () => {
  type Spell5e = Pick<SpellCreateRequest, 'name'> & Partial<SpellCreateRequest>;
  type Made = Awaited<ReturnType<typeof setup>>;

  async function scene() {
    const made = await setup();
    const spell = async (input: Spell5e) => ((await asToken(made.http.post('/api/dnd5e/spells'), made.gm.token).send({
      source: 'IRONVALE', level: 1, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
      range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, duration: 'Instantaneous', description: 'Rules.',
      classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false }, ...input,
    } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;
    // A full caster: rank 2 slots at level 3.
    const option = await made.detail((await made.create({
      kind: 'class', name: 'Abjurer', description: 'Casts.', metadata: { ...classRules, spellcasting: { ...classRules.spellcasting, progression: 'full' } },
    })).id);
    const level = async (to: number) => (await made.save(made.levelTo(await made.read(), option, to)).expect(200)).body as PcSheet;
    return { ...made, spell, option, level };
  }
  const answer = (key: string, ...spellIds: number[]) =>
    ({ key, selections: spellIds.map(spellId => ({ key: `new-spell-${spellId}`, label: 'Picked', spellId })) });
  /** The save a client sends for a feat or invocation: every ticked line its preview shows. */
  const take = (sheet: PcSheet, detail: PcCatalogOptionDetail, selections?: PcFeatureChoice[]) => {
    const characterLevel = Math.max(1, sheet.build.classes.reduce((sum, entry) => sum + entry.level, 0));
    const featureId = sheet.build.features.find(feature => feature.source.catalogId === detail.id)?.id;
    const keys = resolveAcquirePlan(detail, { build: sheet.build, entity: sheet.entity, characterLevel, featureId, selections }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    return { expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: detail.id, featureId, selections, keys }] };
  };
  const spellIds = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.spellId)).sort();
  const refused = async (made: Made, body: object) => {
    const before = await made.read();
    await made.save(body).expect(400);
    expect((await made.read()).revisions).toEqual(before.revisions);
    expect((await made.stored())?.build).toEqual(before.build);
  };

  async function dragonmark({ create, detail, spell }: Awaited<ReturnType<typeof scene>>, spellSuggestions?: PcCatalogSuggestion[]) {
    const shield = await spell({ name: 'Shield', classes: ['Sorcerer'] });
    const key = 'spells-1-prepared-_-rest-1-1';
    const terms = { kind: 'limited', capacity: { kind: 'fixed', uses: 1 }, recovery: 'short', per: 'spell' } as const;
    const mark = await detail((await create({
      kind: 'feat', name: 'Aberrant Dragonmark', description: 'Aberrant Magic.',
      metadata: { spellGroups: [{ id: 'spells-1', label: 'Magic', ability: 'con' }], spellSuggestions },
      choices: [{ kind: 'spell', key, label: 'Choose spells', mode: 'prepared', count: 1, filter: { levels: [1], classes: ['Sorcerer'] },
        spellGrant: { groupId: 'spells-1', withSlot: true, terms } }],
    })).id);
    return { shield, key, terms, mark };
  }

  test('Dragonmark keeps its checked cast and private links across a hidden spell, hidden owner and player resave', async () => {
    const made = await scene();
    const { read, save, spell, hide, http, gm, campaign, owner, command, stored } = made;
    const { shield, key, terms, mark } = await dragonmark(made);
    const first = await read();
    const request = take(first, mark, [answer(key, shield)]);
    const pending = take(first, mark, [answer(key, await spell({ name: 'Wrong class' }))]);
    await save(pending, owner.token).expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const granted = (await save(request, owner.token).expect(200)).body as PcSheet;
    const [source] = granted.build.spellSources;
    const [row] = source.spells;
    const poolId = row.freeUsePoolId!;
    const rights = { withSlot: true, ritual: false, atWill: false, poolId };
    expect(granted.calculated.spells).toMatchObject([{ ability: 'con', prepared: true, rights, binding: { ...terms, poolId, withSlot: true } }]);
    const cast = async (sheet: PcSheet) => (await command({ kind: 'cast', spellId: row.id, sourceId: source.id, payment: { kind: 'freeUse', poolId },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    await asToken(http.put(`/api/dnd5e/spells/${shield}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
    for (const hiddenOwner of [false, true]) {
      if (hiddenOwner) await hide(mark.id);
      const hidden = await read();
      const saved = (await save({ expectedRevision: hidden.revisions.build, build: hidden.build }, owner.token).expect(200)).body as PcSheet;
      const reread = await read();
      expect(saved.revisions).toEqual(hidden.revisions);
      const used = await cast(reread);
      for (const sheet of [hidden, saved, reread, used]) {
        const [feature] = sheet.build.features;
        expect(feature.choices[0].selections[0].spellId).toBeUndefined();
        expect(sheet.build.spellSources[0].spells[0].spellId).toBeUndefined();
        const [view] = sheet.calculated.spells;
        expect(view.spellId).toBeUndefined();
        expect(view).toMatchObject({ eligible: true, prepared: true, rights });
        const link = hiddenOwner ? undefined : mark.id;
        expect(feature.source.catalogId).toBe(link);
        expect(pcSpellMarks(feature.source)).toHaveLength(hiddenOwner ? 0 : 1);
        expect(sheet.build.spellSources[0].origin.catalogId).toBe(link);
        expect(sheet.calculated.pools.find(pool => pool.id === poolId)?.source.catalogId).toBe(link);
      }
      expect(used.play.spent[poolId]).toBe(1);
      expect((await stored())?.build).toEqual(granted.build);
      await command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: used.revisions.build, play: used.revisions.play } }).expect(200);
    }
    const current = await read();
    const removed = (await save({ expectedRevision: current.revisions.build, build: { ...current.build, features: [] } }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.spellSources).toEqual([]);
    expect(removed.build.pools).toEqual([]);
    const retry = { ...request, expectedRevision: removed.revisions.build, build: removed.build };
    await save(retry, owner.token).expect(400);
    await hide(mark.id, false);
    await save(retry, owner.token).expect(400);
    expect((await read()).revisions).toEqual(removed.revisions);
  });

  test('removing a hidden Dragonmark saves only the manual copy from a mixed list and retires the spent use', async () => {
    const made = await scene();
    const { read, save, spell, hide, owner, command, stored } = made;
    await spell({ name: 'Light', level: 0 });
    const { shield, key, mark } = await dragonmark(made, [
      { name: 'Light', source: 'IRONVALE', mode: 'known', spellGrant: { groupId: 'spells-1' } },
    ]);
    const granted = (await save(take(await read(), mark, [answer(key, shield)]), owner.token).expect(200)).body as PcSheet;
    const [source] = granted.build.spellSources;
    const row = source.spells.find(spell => spell.spellId === shield)!;
    const poolId = row.freeUsePoolId!;
    const manual: PcSpell = { id: 'mine' as PcSpell['id'], name: 'Shield', level: 1, availability: 'preparable', note: 'My copy', dcOverride: 15 };
    source.spells.push(manual);
    const added = (await save({ expectedRevision: granted.revisions.build, build: granted.build }, owner.token).expect(200)).body as PcSheet;
    await command({ kind: 'cast', spellId: row.id, sourceId: source.id, payment: { kind: 'freeUse', poolId },
      expected: { build: added.revisions.build, play: added.revisions.play } }).expect(200);
    await hide(mark.id);
    const hidden = await read();
    expect(hidden.play.spent[poolId]).toBe(1);
    expect(hidden.build.features[0].source.catalogId).toBeUndefined();
    expect(pcSpellMarks(hidden.build.features[0].source)).toEqual([]);
    expect(hidden.build.spellSources[0].origin.catalogId).toBeUndefined();
    expect(hidden.build.spellSources[0].spells.map(spell => spell.name).sort()).toEqual(['Light', 'Shield', 'Shield']);
    const build = withoutFeature(hidden.build, hidden.build.features[0].id);
    const forged = structuredClone(build);
    forged.spellSources[0].spells.find(spell => spell.id === manual.id)!.binding = { kind: 'chain' };
    await save({ expectedRevision: hidden.revisions.build, build: forged }, owner.token).expect(400);
    expect((await read()).revisions).toEqual(hidden.revisions);
    const removed = (await save({ expectedRevision: hidden.revisions.build, build }, owner.token).expect(200)).body as PcSheet;
    for (const sheet of [removed, await read()]) {
      expect(sheet.build.features).toEqual([]);
      expect(sheet.build.spellSources).toMatchObject([{ id: source.id, spells: [manual] }]);
      expect(sheet.build.spellSources[0].featureId).toBeUndefined();
      expect(sheet.build.spellSources[0].origin).toEqual({ name: mark.name });
      expect(sheet.calculated.spells[0].rights).toBeUndefined();
      expect(sheet.build.pools).toEqual([]);
      expect(sheet.play.spent[poolId]).toBeUndefined();
    }
    expect((await stored())?.build.spellSources).toEqual(removed.build.spellSources);
    expect(removed.build.spellSources[0].spells).toEqual([manual]);
  });

  test('Abjuration Adept: a rank 2 grant arrives with rank 2 slots, leaves with Undo through a refresh, and is offered once again', async () => {
    const made = await scene();
    const { spell, option, level, create, detail, save, read, command } = made;
    const shield = await spell({ name: 'Shield', school: 'abjuration' });
    const restoration = await spell({ name: 'Lesser Restoration', school: 'abjuration', level: 2 });
    const adept = await detail((await create({
      kind: 'feat', name: 'Abjuration Adept', description: 'Wards.',
      metadata: {
        spellGroups: [{ id: 'abj', label: 'Abjuration', ability: 'int' }],
        spellSuggestions: [['Shield', 1], ['Lesser Restoration', 2]].map(([name, rank]) => ({
          name: name as string, source: 'IRONVALE', mode: 'prepared' as const, level: rank as number,
          spellGrant: { groupId: 'abj', levelBasis: 'slotLevel' as const },
        })),
      },
    })).id);
    await level(1);
    await save(take(await read(), adept)).expect(200);
    expect(spellIds(await read())).toEqual([shield]);
    // An independent copy on the character's own list.
    const typed = await read();
    await save({ expectedRevision: typed.revisions.build, build: { ...typed.build, spellSources: [...typed.build.spellSources, {
      id: 'own', origin: { name: 'Typed' }, spells: [{ id: 'typed', name: 'Lesser Restoration', level: 2, availability: 'learned', spellId: restoration }],
    }] } }).expect(200);
    await level(2);
    await level(3);
    await save(take(await read(), adept)).expect(200);
    const three = await read();
    expect(spellIds(three)).toEqual([shield, restoration, restoration].sort());

    const undo = resolveChangePlan(three, { kind: 'removeLevels', fromLevel: 3 }, new Map([[option.id, option], [adept.id, adept]]));
    await save({ expectedRevision: three.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const two = await read();
    expect(spellIds(two)).toEqual([shield, restoration].sort());
    expect(two.build.spellSources.find(source => source.id === 'own')?.spells).toHaveLength(1);
    await command({ kind: 'refreshOrigin', originRef: `feature:${two.build.features[0].id}`, expected: { build: two.revisions.build } }).expect(200);
    expect(spellIds(await read())).toEqual(spellIds(two));

    await level(3);
    await save(take(await read(), adept)).expect(200);
    const again = await read();
    expect(spellIds(again)).toEqual(spellIds(three));
    await save(take(again, adept)).expect(200);
    expect(spellIds(await read())).toEqual(spellIds(three));
  });

  test('Fey-Touched: Misty Step and one Divination or Enchantment spell from one prompt; another school is refused', async () => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const step = await spell({ name: 'Misty Step', school: 'conjuration', level: 2 });
    const sense = await spell({ name: 'Detect Magic', school: 'divination' });
    const bolt = await spell({ name: 'Magic Missile' });
    const fey = await detail((await create({
      kind: 'feat', name: 'Fey-Touched', description: 'Fey.',
      metadata: {
        spellGroups: [{ id: 'fey', label: 'Fey Magic', ability: 'int' }],
        spellSuggestions: [{ name: 'Misty Step', source: 'IRONVALE', mode: 'prepared', spellGrant: { groupId: 'fey' } }],
      },
      choices: [{ kind: 'spell', key: 'school', label: 'Choose spells', count: 1, mode: 'prepared', spellGrant: { groupId: 'fey' },
        filter: { levels: [1], schools: ['divination', 'enchantment'] } }],
    })).id);
    expect(fey.choices).toHaveLength(1);
    await level(1);
    await refused(made, take(await read(), fey, [answer('school', bolt)]));
    await save(take(await read(), fey, [answer('school', sense)])).expect(200);
    expect(spellIds(await read())).toEqual([step, sense].sort());
  });

  test('Ritual Caster: two ritual picks, one more at level 5; a spell that is no ritual is refused', async () => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const [alarm, sense, find] = [await spell({ name: 'Alarm', ritual: true }), await spell({ name: 'Detect Magic', ritual: true }), await spell({ name: 'Find Familiar', ritual: true })];
    const bolt = await spell({ name: 'Magic Missile' });
    const rituals = (key: string, count: number, at?: number) => ({
      kind: 'spell' as const, key, label: 'Choose spells', count, level: at, mode: 'prepared' as const, filter: { levels: [1], ritual: true as const },
    });
    const caster = await detail((await create({
      kind: 'feat', name: 'Ritual Caster', description: 'Rituals.', choices: [rituals('first', 2), rituals('fifth', 1, 5)],
    })).id);
    await level(4);
    await refused(made, take(await read(), caster, [answer('first', alarm, bolt)]));
    await save(take(await read(), caster, [answer('first', alarm, sense)])).expect(200);
    await refused(made, take(await read(), caster, [answer('fifth', find)]));
    await level(5);
    const five = await read();
    await refused(made, take(five, caster, [...five.build.features[0].choices, answer('fifth', bolt)]));
    await save(take(five, caster, [...five.build.features[0].choices, answer('fifth', find)])).expect(200);
    expect(spellIds(await read())).toEqual([alarm, sense, find].sort());
  });

  test('a named choice and an own-list choice refuse a spell outside them', async () => {
    const made = await scene();
    const { spell, level, option, create, detail, save, read, onList } = made;
    const [fog, jump, ward] = [await spell({ name: 'Fog Cloud' }), await spell({ name: 'Jump' }), await spell({ name: 'Ward' })];
    await onList(ward, option.id);
    const feat = await detail((await create({
      kind: 'feat', name: 'Initiate', description: 'Initiate.', choices: [
        { kind: 'spell', key: 'named', label: 'Named', count: 1, filter: { names: ['fog cloud'] } },
        { kind: 'spell', key: 'own', label: 'Own list', count: 1, filter: { ownList: true } },
      ],
    })).id);
    await level(1);
    await refused(made, take(await read(), feat, [answer('named', jump)]));
    await refused(made, take(await read(), feat, [answer('own', jump)]));
    await save(take(await read(), feat, [answer('named', fog), answer('own', ward)])).expect(200);
    expect(spellIds(await read())).toEqual([fog, ward].sort());
  });

  test.each([
    ['Eldritch Spear', 'a range of 10+ feet'],
    ['Repelling Blast', 'an attack roll'],
  ])('%s takes only a known damaging Warlock cantrip and gives no second copy', async (name, condition) => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const cantrip = (input: Spell5e) => spell({ level: 0, classes: ['Warlock'], damageTypes: ['force'], ...input });
    const blast = await cantrip({ name: 'Eldritch Blast' });
    const unheld = await cantrip({ name: 'Chill Touch' });
    const harmless = await cantrip({ name: 'Mage Hand', damageTypes: [] });
    const foreign = await cantrip({ name: 'Fire Bolt', classes: ['Wizard'] });
    const label = `Choose a known damaging Warlock cantrip with ${condition}`;
    const invocation = await detail((await create({
      kind: 'optionalFeature', name, description: 'An invocation.', families: ['EI'],
      choices: [{ kind: 'spell', key: 'cantrip', label, count: 1, filter: { levels: [0], classes: ['Warlock'], damageTypes: ['force'], known: true } }],
    })).id);
    expect(invocation.choices[0].label).toBe(label);
    await level(2);
    const bare = await read();
    await save({ expectedRevision: bare.revisions.build, build: { ...bare.build, spellSources: [{
      id: 'own', origin: { name: 'Typed' }, spells: [blast, harmless, foreign].map(spellId => (
        { id: `copy-${spellId}`, name: 'Cantrip', level: 0, availability: 'learned', spellId })),
    }] } }).expect(200);
    for (const wrong of [unheld, harmless, foreign]) await refused(made, take(await read(), invocation, [answer('cantrip', wrong)]));
    await save(take(await read(), invocation, [answer('cantrip', blast)])).expect(200);
    const held = await read();
    expect(held.build.features[0].choices).toMatchObject([{ key: 'cantrip', selections: [{ spellId: blast }] }]);
    expect(spellIds(held)).toEqual([blast, harmless, foreign].sort());

    // Changing the saved target on the sheet is judged the same way, and the saved one is kept as it is.
    const retarget = (spellId: number) => ({ expectedRevision: held.revisions.build, build: { ...held.build,
      features: held.build.features.map(feature => ({ ...feature, choices: [answer('cantrip', spellId)] })) } });
    await refused(made, retarget(unheld));
    await save({ expectedRevision: held.revisions.build, build: held.build }).expect(200);
    expect((await read()).build.features[0].choices).toEqual(held.build.features[0].choices);
  });

  test('a new known target must survive the save: a copy the same save removes is refused, an independent one is not', async () => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const cantrip = (name: string) => spell({ name, level: 0, classes: ['Warlock'], damageTypes: ['force'] });
    const blast = await cantrip('Eldritch Blast');
    const touch = await cantrip('Chill Touch');
    const feat = await detail((await create({
      kind: 'feat', name: 'Initiate', description: 'Initiate.', choices: [{ kind: 'spell', key: 'taught', label: 'Cantrip', count: 1, filter: { levels: [0] } }],
    })).id);
    const invocation = await detail((await create({
      kind: 'optionalFeature', name: 'Agonizing Blast', description: 'An invocation.', families: ['EI'],
      choices: [{ kind: 'spell', key: 'cantrip', label: 'Target', count: 1, filter: { levels: [0], known: true } }],
    })).id);
    await level(2);
    const bare = await read();
    await save({ expectedRevision: bare.revisions.build, build: { ...bare.build, spellSources: [{
      id: 'own', origin: { name: 'Typed' }, spells: [{ id: 'touch', name: 'Chill Touch', level: 0, availability: 'learned', spellId: touch }],
    }] } }).expect(200);
    await save(take(await read(), feat, [answer('taught', blast)])).expect(200);
    await save(take(await read(), invocation, [answer('cantrip', touch)])).expect(200);
    const held = await read();

    // The feat's answer is cleared with its copy still sent, and the invocation retargeted to that copy.
    const features = (build: PcBuild, target: boolean) => build.features.map(feature => feature.source.catalogId === feat.id
      ? { ...feature, choices: [] } : target ? { ...feature, choices: [answer('cantrip', blast)] } : feature);
    const direct = (sheet: PcSheet) => ({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: features(sheet.build, true) } });
    const acquired = (sheet: PcSheet) => ({ ...take(sheet, invocation, [answer('cantrip', blast)]), build: { ...sheet.build, features: features(sheet.build, false) } });
    await refused(made, direct(held));
    await refused(made, acquired(held));

    await save({ expectedRevision: held.revisions.build, build: { ...held.build, spellSources: [...held.build.spellSources, {
      id: 'kept', origin: { name: 'Typed' }, spells: [{ id: 'blast', name: 'Eldritch Blast', level: 0, availability: 'learned', spellId: blast }],
    }] } }).expect(200);
    await save(direct(await read())).expect(200);
    const after = await read();
    expect(spellIds(after)).toEqual([blast, touch].sort());
    expect(after.build.features.find(feature => feature.source.catalogId === invocation.id)?.choices)
      .toMatchObject([{ selections: [{ spellId: blast }] }]);
  });
});
