import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClass, PcClassId, PcFeatureChoice, PcFeatureId, PcSheet, PcSheetConflict } from 'shared/DTO/pcSheets/types.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { asToken } from '../../support/http.js';
import { ID, classRules, setup, catalogIds, gainedFeatures } from '../../support/pcAcquireSetup.js';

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
    // A feat that can be taken twice, so that each source has a copy of its own.
    plan.rows.find(row => row.key === 'feat:tough|phb')!.content.metadata.repeatable = true;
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
      own, { from: { ref: 'species', choice: key }, source: { catalogId: alert.id, applied: ['effect.change={"kind":"add","to":"initiative","amount":5,"rule":"alert"}'] } },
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
    expect(gainedFeatures(after.build)).toEqual([]);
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
  test('a homebrew gift before the lineage does not displace it when either link is hidden or the species is removed', async () => {
    const { save, read, create, hide, remove, owner, stored } = await setup();
    const gift = await create({ kind: 'species', name: 'Duskborn', description: 'At dusk.' });
    const moon = await create({ kind: 'lineage', name: 'Moonshadow', description: 'By moonlight.' });
    const kin = await create({ kind: 'species', name: 'Wildkin', description: 'Of the wild.', choices: [
      { kind: 'catalog', key: 'kin-gift', label: 'Gift', count: 1, optionIds: [gift.id] },
      { kind: 'lineage', key: 'descent', label: 'Descent', count: 1, optionIds: [moon.id] },
    ] });
    const first = await read();
    const selections = [gift, moon].map(({ id, name }, index) => ({
      key: kin.choices[index].key, selections: [{ key: `new-${id}`, label: name, catalogId: id }],
    }));
    const saved = (await save({
      expectedRevision: first.revisions.build, build: { ...first.build, species: pcBuildOrigin(kin) },
      acquire: [{ optionId: kin.id, selections, keys: selections.map(({ key, selections: [pick] }) => `${kin.id}:feature:choice.${key}.${pick.catalogId}`) }],
    }).expect(200)).body as PcSheet;
    const picks = saved.build.features.filter(feature => feature.from?.ref === 'species' && feature.category === 'species');
    expect(picks.map(feature => feature.name)).toEqual(['Duskborn', 'Moonshadow']);
    const before = await stored();
    await hide(moon.id);
    const hiddenLineage = await read(owner.token);
    await hide(kin.id);
    const hidden = await read(owner.token);
    expect(hidden.build.species?.catalogId).toBeUndefined();
    expect(hidden.build.features.find(feature => feature.id === picks[1].id)?.source.catalogId).toBeUndefined();
    expect(hidden).toMatchObject({ lineageFeatureId: picks[1].id });
    expect(saved).toMatchObject({ lineageFeatureId: picks[1].id });
    expect(hiddenLineage).toMatchObject({ lineageFeatureId: picks[1].id });
    expect(catalogIds(hidden)).not.toContain(moon.id);
    expect(catalogIds(hidden)).not.toContain(kin.id);
    expect(hidden.featureCatalog?.[kin.id]).toBeUndefined();
    expect(hidden.featureCatalog?.[moon.id]).toBeUndefined();
    const training = { ...hidden.build.training, languages: ['Common', 'Dwarvish', 'Elvish'] };
    await save({ expectedRevision: hidden.revisions.build, build: { ...hidden.build, training } }, owner.token).expect(200);
    expect((await stored())?.build).toEqual({ ...before!.build, training });
    await hide(kin.id, false);
    await hide(moon.id, false);
    expect(await read(owner.token)).toMatchObject({ lineageFeatureId: picks[1].id });
    await remove(kin.id).expect(204);
    const removed = await read(owner.token);
    expect(removed.build.species?.catalogId).toBeUndefined();
    expect(removed.featureCatalog?.[kin.id]).toBeUndefined();
    expect(removed.lineageFeatureId).toBe(picks[1].id);
  });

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

  test.each([['shown to the player', false], ['hidden from the player', true]])(
    'a class change there and back returns a feat to its level past an older open improvement, %s', async (_name, hidden) => {
      const { save, read, create, detail, hide, stored, owner } = await setup();
      const improvement = await create({ kind: 'classFeature', name: 'Ability Score Improvement', description: 'Improve.', level: 4 });
      const klass = async (name: string) => detail((await create({ kind: 'class', name, description: name,
        references: [{ relation: 'progression', optionId: improvement.id, level: 4 }] })).id);
      const [wizard, bard] = [await klass('Mage'), await klass('Singer')];
      const [hardy, lucky] = [await create({ kind: 'feat', name: 'Hardy', description: 'Hardy.' }), await create({ kind: 'feat', name: 'Lucky', description: 'Lucky.' })];
      const second = 'singer' as PcClassId;
      const at = (level: number) => `feature-feat-at-level-${level}` as PcFeatureId;
      const feat = (option: PcCatalogOptionDetail, level: number): PcBuild['features'][number] =>
        ({ id: at(level), category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices: [], paragraphs: [], acquiredAtLevel: level });
      // Bard 4 on level 8; giving level 4 to the Mage makes it Mage 4, with an improvement nobody took.
      const levels = [ID, ID, ID, second, ID, second, second, second].map((classId, i) => ({ level: i + 1, classId, spells: [] }));
      const build: PcBuild = { ...(await read()).build, startingClassId: ID, levels, features: [feat(hardy, 8)], classes: [
        { id: ID, origin: pcBuildOrigin(wizard), hitDie: 6, level: 4 }, { id: second, origin: pcBuildOrigin(bard), hitDie: 8, level: 4 },
      ] };
      await save({ expectedRevision: 0, build }).expect(200);
      if (hidden) await hide(hardy.id);
      const catalog = new Map([wizard, bard, improvement, lucky, ...hidden ? [] : [hardy]].map(option => [option.id, option]));
      const move = async (toClassId: PcClassId, touch = (next: PcBuild) => next) => {
        const from = await read();
        const plan = resolveChangePlan(from, { kind: 'class', level: 4, toClassId }, catalog);
        await save({ expectedRevision: from.revisions.build, build: touch(plan.build), entity: plan.entity }, owner.token).expect(200);
        return (await stored())!.build.features.map(({ id, source }) => [id, source.catalogId, source.applied ?? []]);
      };
      const mark = `improvement.4.${second}`;
      // The mark is the server's: a save that leaves it out or names another class level changes nothing.
      const forged = (next: PcBuild): PcBuild => ({ ...next, features: next.features.map(row => ({ ...row, source: { ...row.source, applied: [`improvement.1.${ID}`] } })) });
      expect(await move(ID, hidden ? undefined : forged)).toEqual([[at(4), hardy.id, [mark]]]);
      expect(await move(second)).toEqual([[at(8), hardy.id, []]]);

      expect(await move(ID)).toEqual([[at(4), hardy.id, [mark]]]);
      const away = await read();
      await save({ expectedRevision: away.revisions.build, build: { ...away.build, features: [feat(lucky, 4)] } }, owner.token).expect(200);
      expect((await stored())!.build.features.map(row => row.source.applied ?? [])).toEqual([[]]);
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
    expect(first.build.classes[0].origin.applied).toEqual(['choice.tool.Smith tools', 'own.save:con', 'own.save:wis']);
    const again = levelTo(first, option, 1);
    const second = (await save({ ...again, build: withMark(first.build, 'choice.tool.Mason tools') }).expect(200)).body as PcSheet;
    expect(second.build.classes[0].origin.applied).toEqual(['choice.tool.Mason tools', 'own.save:con', 'own.save:wis']);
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

  test('a feat stores its answers and adds its spells once, and a granted spell players cannot see is left out', async () => {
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
      keys: [key(`feature:${gift.id}`), key('skill:choice.skill.arcana'), key('abilityIncrease:fixed.con'), key('spell:rune veil|ironvale'), key('spell:forbidden rune|ironvale')],
    };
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
    // Link 25 ft. species on a 30 ft. character without acquire: stays 30, marked only as declined.
    const linked = (await save({
      expectedRevision: start.revisions.build,
      build: { ...start.build, species: pcBuildOrigin(dwarf) },
    }).expect(200)).body as PcSheet;
    expect(linked.entity.speeds.walk).toBe(30);
    expect((await stored())?.build.species?.applied).toEqual([`declined.${dwarf.id}:speed:walk`]);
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

    // Add 35 ft. lineage on the 25 ft. character without acquiring walk: stays 25, marked only as declined.
    const lineageLinked = (await save({
      expectedRevision: acquiredSpecies.revisions.build,
      build: acquiredSpecies.build,
      acquire: [{ optionId: woodElf.id, keys: [`${woodElf.id}:feature:${woodElf.id}`] }],
    }).expect(200)).body as PcSheet;
    const lineageFeature = (await stored())?.build.features.find(feature => feature.source.catalogId === woodElf.id);
    expect(lineageLinked.entity.speeds.walk).toBe(25);
    expect(lineageFeature?.source.applied).toEqual([`declined.${woodElf.id}:speed:walk`]);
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

describe('a background that leaves its feat only some packages', () => {
  const branch = (alternativeId: string) => ({ groupId: 'spell-package', alternativeId });
  const answer = (key: string): PcFeatureChoice[] => [{ key: 'branch.spell-package', selections: [{ key, label: key }] }];

  async function drifter(metadata: PcCatalogCreateInput['metadata']) {
    const made = await setup();
    const initiate = await made.create({ kind: 'feat', name: 'Initiate', description: 'Choose magic.', metadata: {
      groups: [{ id: 'spell-package', label: 'List', alternatives: ['cleric', 'druid'].map(id => ({ id, label: id })) }],
      proficiencies: [{ kind: 'skill', value: 'religion', label: 'Religion', branch: branch('cleric') }, { kind: 'skill', value: 'nature', label: 'Nature', branch: branch('druid') }],
    } });
    const background = await made.detail((await made.create({ kind: 'background', name: 'Drifter', description: 'Far away.', metadata,
      references: [{ relation: 'grant', optionId: initiate.id }] })).id);
    /** The background as Origin saves it, with its feat's package. */
    const take = async (id: string) => {
      const sheet = await made.read();
      return made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: pcBuildOrigin(background) }, acquire: [
        { optionId: background.id, keys: [`${background.id}:feature:${initiate.id}`] },
        { optionId: initiate.id, selections: answer(id), keys: [`${initiate.id}:skill:${id === 'cleric' ? 'religion' : 'nature'}`] },
      ] }, made.owner.token);
    };
    return { ...made, initiate, background, take };
  }

  test('the granted feat refuses another package and takes the one left; the same feat taken by itself has every one', async () => {
    const made = await drifter({ grantedPackages: ['cleric'] });
    const refused = await made.take('druid').then(response => response);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain("Not one of this choice's values.");
    const taken = await made.take('cleric');
    expect(taken.status).toBe(200);
    const sheet = taken.body as PcSheet;
    expect(sheet.build.features[0].choices).toEqual(answer('cleric'));
    expect(sheet.build.skills.religion?.rank).toBe('proficient');
    const id = 'elsewhere' as PcFeatureId;
    const { name } = made.initiate;
    const again = await made.save({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, features: [...sheet.build.features, { id, name, category: 'feat', source: { name, catalogId: made.initiate.id }, choices: [], paragraphs: [] }] },
      acquire: [{ optionId: made.initiate.id, featureId: id, selections: answer('druid'), keys: [`${made.initiate.id}:skill:nature`] }] }, made.owner.token).expect(200);
    expect(gainedFeatures((again.body as PcSheet).build)[1].choices).toEqual(answer('druid'));
  });

  test('a package held from before the limit stays through an unchanged save and when sent again', async () => {
    const made = await drifter({});
    const sheet = (await made.take('druid')).body as PcSheet;
    await made.edit(made.background.id, { metadata: { grantedPackages: ['cleric'] } });
    const held = await made.read();
    const unchanged = (await made.save({ expectedRevision: held.revisions.build, build: held.build }, made.owner.token).expect(200)).body as PcSheet;
    expect(unchanged.revisions.build).toBe(sheet.revisions.build);
    const [feature] = held.build.features;
    const resent = await made.save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [{ optionId: made.initiate.id, featureId: feature.id, selections: answer('druid'), keys: [] }] }, made.owner.token).expect(200);
    expect((resent.body as PcSheet).build.features).toEqual(held.build.features);
  });
});
