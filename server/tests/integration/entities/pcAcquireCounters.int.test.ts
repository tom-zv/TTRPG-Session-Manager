import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcManualPoolId, PcPoolDefinition, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { PC_ARMOR_FORMULAS, pcHitPointBonus } from 'shared/domain/encounters/dnd5e/pcVitals.js';
import { PC_FEATURE_DICE_MARK, pcFeatureDice } from 'shared/domain/encounters/dnd5e/pcFeatureDice.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, classRules, setup } from '../../support/pcAcquireSetup.js';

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

// character-rules C4-2: the printed 2014 Channel Divinity and the point and dice pools through the import, the build save,
// commands and Undo. Excerpts of the pinned PHB Cleric and Paladin and the TCE Psi Warrior.
describe('printed pools through the real save (character-rules C4-2)', () => {
  const ROGUE = 'rogue' as PcClassId;
  const feature = (name: string, className: string, level: number, extra: object = {}) =>
    ({ name, className, level, classSource: 'PHB', source: 'PHB', entries: ['Rules.'], ...extra });
  const channel = { consumes: { name: 'Channel Divinity' } };
  const psi = { subclassShortName: 'Psi Warrior', subclassSource: 'TCE', source: 'TCE' };

  async function catalog() {
    const made = await setup();
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/pools.json', data: {
        class: [
          { name: 'Cleric', source: 'PHB', hd: { number: 1, faces: 8 },
            classFeatures: [2, 6, 18].map(level => `Channel Divinity|Cleric||${level}`) },
          { name: 'Paladin', source: 'PHB', hd: { number: 1, faces: 10 }, classFeatures: ['Lay on Hands|Paladin||1', 'Sacred Oath|Paladin||3'] },
          { name: 'Fighter', source: 'PHB', hd: { number: 1, faces: 10 }, classFeatures: ['Indomitable|Fighter||9'] },
          { name: 'Rogue', source: 'PHB', hd: { number: 1, faces: 8 } },
          { name: 'Barbarian', source: 'PHB', hd: { number: 1, faces: 12 }, classFeatures: ['Rage|Barbarian||1'], classTableGroups: [{ colLabels: ['Rages'],
            rows: Array.from({ length: 20 }, (_, i) => [i === 19 ? 'Unlimited' : `${i < 2 ? 2 : i < 5 ? 3 : i < 11 ? 4 : i < 16 ? 5 : 6}`]) }] },
          { name: 'Druid', source: 'PHB', hd: { number: 1, faces: 8 }, classFeatures: ['Wild Shape|Druid||2', 'Archdruid|Druid||20'] },
          { name: 'Cleric', source: 'XPHB', hd: { number: 1, faces: 8 }, classTableGroups: [{ colLabels: ['Channel Divinity'],
            rows: Array.from({ length: 20 }, (_, i) => [i < 1 ? 0 : i < 5 ? 2 : i < 17 ? 3 : 4]) }] },
          { name: 'Paladin', source: 'XPHB', hd: { number: 1, faces: 10 }, classTableGroups: [{ colLabels: ['Channel Divinity'],
            rows: Array.from({ length: 20 }, (_, i) => [i < 2 ? 0 : i < 10 ? 2 : 3]) }] },
        ],
        subclass: [
          { name: 'Light Domain', shortName: 'Light', className: 'Cleric', classSource: 'PHB', source: 'PHB',
            subclassFeatures: ['Warding Flare|Cleric||Light||1'] },
          { name: 'Life Domain', shortName: 'Life', className: 'Cleric', classSource: 'PHB', source: 'PHB',
            subclassFeatures: ['Channel Divinity: Preserve Life|Cleric||Life||2'] },
          { name: 'Oath of Devotion', shortName: 'Devotion', className: 'Paladin', classSource: 'PHB', source: 'PHB',
            subclassFeatures: ['Sacred Weapon|Paladin||Devotion||3'] },
          { name: 'Psi Warrior', shortName: 'Psi Warrior', className: 'Fighter', classSource: 'PHB', source: 'TCE',
            subclassFeatures: ['Psionic Power|Fighter||Psi Warrior|TCE|3', 'Protective Field|Fighter||Psi Warrior|TCE|3'] },
        ],
        classFeature: [
          ...[2, 6, 18].map(level => feature('Channel Divinity', 'Cleric', level)),
          feature('Rage', 'Barbarian', 1),
          feature('Wild Shape', 'Druid', 2, { entries: ['You can use this feature twice. You regain expended uses when you finish a short or long rest.'] }),
          feature('Archdruid', 'Druid', 20, { entries: ['At 20th level, you can use your Wild Shape an unlimited number of times.'] }),
          feature('Indomitable', 'Fighter', 9, { entries: ["You can't use this feature again until you finish a long rest."] }),
          feature('Lay on Hands', 'Paladin', 1),
          feature('Sacred Oath', 'Paladin', 3, { entries: [{ type: 'refClassFeature', classFeature: 'Channel Divinity|Paladin||3' }] }),
          feature('Channel Divinity', 'Paladin', 3),
        ],
        subclassFeature: [
          feature('Channel Divinity: Preserve Life', 'Cleric', 2, { ...channel, subclassShortName: 'Life', subclassSource: 'PHB' }),
          feature('Sacred Weapon', 'Paladin', 3, { ...channel, subclassShortName: 'Devotion', subclassSource: 'PHB' }),
          feature('Psionic Power', 'Fighter', 3, psi),
          feature('Protective Field', 'Fighter', 3, { ...psi, consumes: { name: 'Psionic Energy Die' } }),
          feature('Warding Flare', 'Cleric', 1, { subclassShortName: 'Light', subclassSource: 'PHB', entries: [
            'You can use this feature a number of times equal to your Wisdom modifier (a minimum of once). You regain all expended uses when you finish a long rest.',
          ] }),
        ],
      } }],
      races: { race: [{ name: 'Orc', source: 'XPHB', entries: [
        { type: 'entries', name: 'Adrenaline Rush', entries: ['You can use this trait a number of times equal to your Proficiency Bonus, and you regain all expended uses when you finish a Short or Long Rest.'] },
        { type: 'entries', name: 'Relentless Endurance', entries: ["Once you use this trait, you can't do so again until you finish a Long Rest."] },
      ] }] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    expect((await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, import_key FROM pc_catalog_options');
    const byKey = (key: string) => made.detail(rows.find(row => row.import_key === key)!.id as number);
    const current = async () => {
      const sheet = await made.read();
      const expected = { build: sheet.revisions.build, play: sheet.revisions.play };
      const counts = Object.fromEntries(sheet.build.pools.map(pool => {
        const view = sheet.calculated.pools.find(entry => entry.id === pool.id)!;
        return [pool.resourceKey, [view.current, view.capacity]];
      }));
      const id = (key: string) => sheet.build.pools.find(pool => pool.resourceKey === key)!.id;
      return { sheet, expected, counts, id };
    };
    const spend = async (key: string, amount: number) => {
      const { expected, id } = await current();
      await made.command({ kind: 'spendPool', expected, poolId: id(key), amount }).expect(200);
    };
    const rest = async (kind: 'short' | 'long') => {
      const { expected } = await current();
      await made.command({ kind: 'rest', expected, rest: { kind, completed: true } }).expect(200);
    };
    const undo = async (fromLevel: number, options: PcCatalogOptionDetail[]) => {
      const { sheet } = await current();
      const change = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel }, new Map(options.map(option => [option.id, option])));
      await made.save({ expectedRevision: sheet.revisions.build, build: change.build }).expect(200);
    };
    /** The GM's save of one class at `level`, confirming the class's lines and each feature's, as Build's preview does. */
    const climb = async (option: PcCatalogOptionDetail, subclass: PcCatalogOptionDetail, level: number, features: PcCatalogOptionDetail[]) => {
      const body = made.levelTo(await made.read(), option, level);
      body.build.classes[0].subclass = pcBuildOrigin(subclass);
      const requests = features.map((target): PcAcquireRequest => ({ optionId: target.id, classId: ID, keys: resolveAcquirePlan(target,
        { build: body.build, entity: (body as { entity?: DnD5eEntityDetails }).entity, classId: ID, characterLevel: level }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) }));
      await made.save({ ...body, acquire: [...body.acquire, ...requests] }).expect(200);
    };
    /** Sets the character's classes, in the order taken, and confirms the class lines and each feature's as `climb` does. */
    const classes = async (taken: { id: PcClassId; option: PcCatalogOptionDetail; subclass?: PcCatalogOptionDetail; level: number; features?: PcCatalogOptionDetail[] }[]) => {
      const sheet = await made.read();
      const build: PcBuild = {
        ...sheet.build, startingClassId: taken[0].id,
        classes: taken.map(({ id, option, subclass, level }) => {
          const held = sheet.build.classes.find(entry => entry.id === id);
          return { ...(held ?? { id, origin: pcBuildOrigin(option), ...(subclass ? { subclass: pcBuildOrigin(subclass) } : {}), hitDie: 8 as const }), level };
        }),
        levels: taken.flatMap(({ id, level }) => Array.from({ length: level }, () => id)).map((classId, i) => ({ level: i + 1, classId, spells: [] })),
      };
      const characterLevel = build.levels!.length;
      const acquire = taken.flatMap(({ id, option, level, features = [] }) => [option, ...features].map((target): PcAcquireRequest => ({
        optionId: target.id, classId: id, ...(target === option ? { classLevel: level } : {}),
        keys: resolveAcquirePlan(target, { build, entity: sheet.entity, classId: id, characterLevel }).lines
          .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
      })));
      await made.save({ expectedRevision: sheet.revisions.build, build, acquire }).expect(200);
    };
    const linked = async (option: PcCatalogOptionDetail) => (await made.read()).build.features.find(entry => entry.source.catalogId === option.id)?.poolIds;
    return { ...made, byKey, current, spend, rest, undo, climb, classes, linked };
  }

  test('Oren, a 2014 Cleric 6, spends both Channel Divinity uses, gets them back on a Short Rest and has one after Undo to 5', async () => {
    const made = await catalog();
    const [cleric, life, preserve] = await Promise.all(['class:cleric|phb', 'subclass:life|cleric|phb|phb',
      'subclassFeature:channel divinity: preserve life|cleric|phb|life|phb|2|phb'].map(made.byKey));
    await made.climb(cleric, life, 6, [preserve]);
    const six = await made.current();
    expect(six.counts).toEqual({ 'channel-divinity': [2, 2] });
    expect(await made.linked(preserve)).toEqual([six.id('channel-divinity')]);
    await made.spend('channel-divinity', 2);
    expect((await made.current()).counts['channel-divinity']).toEqual([0, 2]);
    await made.rest('short');
    expect((await made.current()).counts['channel-divinity']).toEqual([2, 2]);
    await made.undo(6, [cleric, life, preserve]);
    expect((await made.current()).counts['channel-divinity']).toEqual([1, 1]);
  });

  test('a 2014 Paladin 5 pays Lay on Hands in points: only a Long Rest refills them and Undo to 4 leaves 20', async () => {
    const made = await catalog();
    const [paladin, devotion, hands, weapon] = await Promise.all(['class:paladin|phb', 'subclass:devotion|paladin|phb|phb',
      'classFeature:lay on hands|paladin|phb|1|phb', 'subclassFeature:sacred weapon|paladin|phb|devotion|phb|3|phb'].map(made.byKey));
    await made.climb(paladin, devotion, 5, [hands, weapon]);
    const five = await made.current();
    expect(five.counts).toEqual({ 'lay-on-hands': [25, 25], 'channel-divinity': [1, 1] });
    expect(await made.linked(hands)).toEqual([five.id('lay-on-hands')]);
    expect(await made.linked(weapon)).toEqual([five.id('channel-divinity')]);
    await made.spend('lay-on-hands', 12);
    await made.spend('channel-divinity', 1);
    await made.rest('short');
    expect((await made.current()).counts).toEqual({ 'lay-on-hands': [13, 25], 'channel-divinity': [1, 1] });
    await made.rest('long');
    expect((await made.current()).counts['lay-on-hands']).toEqual([25, 25]);
    await made.undo(5, [paladin, devotion, hands, weapon]);
    expect((await made.current()).counts['lay-on-hands']).toEqual([20, 20]);
  });

  // character-rules C4-3, cross-077 (PHB p. 164): the two classes share the uses, never add them.
  describe('Channel Divinity of a 2014 Cleric and Paladin', () => {
    const PALADIN = 'paladin' as PcClassId;
    const both = async () => {
      const made = await catalog();
      const [cleric, life, preserve, paladin, devotion, weapon] = await Promise.all(['class:cleric|phb', 'subclass:life|cleric|phb|phb',
        'subclassFeature:channel divinity: preserve life|cleric|phb|life|phb|2|phb', 'class:paladin|phb', 'subclass:devotion|paladin|phb|phb',
        'subclassFeature:sacred weapon|paladin|phb|devotion|phb|3|phb'].map(made.byKey));
      const asCleric = (level: number) => ({ id: ID, option: cleric, subclass: life, level, features: [preserve] });
      const asPaladin = (level: number) => ({ id: PALADIN, option: paladin, subclass: devotion, level, features: [weapon] });
      const channel = async () => (await made.read()).build.pools.filter(pool => pool.resourceKey === 'channel-divinity' || pool.label === 'Channel Divinity');
      return { ...made, asCleric, asPaladin, channel, preserve, weapon, options: [cleric, life, preserve, paladin, devotion, weapon] };
    };

    test('a Cleric 6 with one use spent takes Paladin 4: the same pool of two pays both options, and Undo leaves it', async () => {
      const made = await both();
      await made.classes([made.asCleric(6)]);
      await made.spend('channel-divinity', 1);
      const before = await made.current();
      await made.classes([made.asCleric(6), made.asPaladin(4)]);
      const after = await made.current();
      expect(after.counts['channel-divinity']).toEqual([1, 2]);
      expect(await made.channel()).toMatchObject([{ id: before.id('channel-divinity'), scaling: { classId: ID, sharers: [{ classId: PALADIN }] } }]);
      expect([await made.linked(made.preserve), await made.linked(made.weapon)]).toEqual([[before.id('channel-divinity')], [before.id('channel-divinity')]]);
      await made.spend('channel-divinity', 1);
      expect((await made.current()).counts['channel-divinity']).toEqual([0, 2]);
      await made.undo(7, made.options);
      const [left] = await made.channel();
      expect(left).toMatchObject({ id: before.id('channel-divinity'), source: { name: 'Cleric' }, scaling: { classId: ID } });
      expect(left.scaling).not.toHaveProperty('sharers');
      expect((await made.current()).counts['channel-divinity']).toEqual([0, 2]);
      await made.rest('short');
      expect((await made.current()).counts['channel-divinity']).toEqual([2, 2]);
    });

    test('a Paladin 4 who takes Cleric reaches the second use at Cleric 6, and Undo of the Cleric leaves the Paladin its one', async () => {
      const made = await both();
      await made.classes([made.asPaladin(4)]);
      const id = (await made.current()).id('channel-divinity');
      await made.classes([made.asPaladin(4), made.asCleric(2)]);
      expect((await made.current()).counts['channel-divinity']).toEqual([1, 1]);
      await made.classes([made.asPaladin(4), made.asCleric(6)]);
      expect((await made.current()).counts['channel-divinity']).toEqual([2, 2]);
      await made.undo(5, made.options);
      expect(await made.channel()).toMatchObject([{ id, source: { name: 'Paladin' }, scaling: { classId: PALADIN } }]);
      expect((await made.current()).counts['channel-divinity']).toEqual([1, 1]);
    });

    test('a save without the class that gave the pool first hands it to the other, with its links and spent use', async () => {
      const made = await both();
      await made.classes([made.asCleric(6)]);
      await made.classes([made.asCleric(6), made.asPaladin(4)]);
      const id = (await made.current()).id('channel-divinity');
      await made.spend('channel-divinity', 1);
      const { sheet } = await made.current();
      const paladin = { ...sheet.build, startingClassId: PALADIN, classes: sheet.build.classes.filter(entry => entry.id === PALADIN),
        features: sheet.build.features.filter(entry => entry.classId === PALADIN),
        levels: Array.from({ length: 4 }, (_, i) => ({ level: i + 1, classId: PALADIN, spells: [] })) };
      await made.save({ expectedRevision: sheet.revisions.build, build: paladin }).expect(200);
      expect(await made.channel()).toMatchObject([{ id, source: { name: 'Paladin', catalogId: made.options[3].id }, scaling: { classId: PALADIN } }]);
      expect(await made.linked(made.weapon)).toEqual([id]);
      expect((await made.current()).counts['channel-divinity']).toEqual([0, 1]);
    });

    test('a hand-made counter keeps its place: no class adds a second one by itself', async () => {
      const made = await both();
      const { sheet } = await made.current();
      const own: PcPoolDefinition = { id: 'pool-own' as PcManualPoolId, label: 'Channel Divinity', capacity: 2, source: { name: 'Cleric' }, recovery: [{ on: 'short', kind: 'all' }] };
      await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, pools: [own] } }).expect(200);
      await made.classes([made.asCleric(6), made.asPaladin(4)]);
      expect(await made.channel()).toEqual([own]);
    });

    test('the 2024 Cleric 6 and Paladin 3 keep three and two uses of their own (cross-076)', async () => {
      const made = await catalog();
      const [cleric, paladin] = await Promise.all(['class:cleric|xphb', 'class:paladin|xphb'].map(made.byKey));
      await made.classes([{ id: ID, option: cleric, level: 6 }, { id: PALADIN, option: paladin, level: 3 }]);
      const { sheet } = await made.current();
      expect(sheet.calculated.pools.filter(pool => pool.label === 'Channel Divinity').map(pool => [pool.scaling?.classId, pool.capacity])).toEqual([[ID, 3], [PALADIN, 2]]);
    });
  });

  // barbarian-050, 051 and E7: the printed Rages column, its last row the word Unlimited.
  test('a 2014 Barbarian counts two to six Rages by level, returned by a Long Rest alone, and has no limit at 20', async () => {
    const made = await catalog();
    const [barbarian, rage] = await Promise.all(['class:barbarian|phb', 'classFeature:rage|barbarian|phb|1|phb'].map(made.byKey));
    const at = async (level: number) => {
      await made.classes([{ id: ID, option: barbarian, level }]);
      return (await made.current()).counts.rages;
    };
    for (const [level, uses] of [[1, 2], [3, 3], [6, 4], [12, 5], [17, 6]]) expect(await at(level)).toEqual([uses, uses]);
    const id = (await made.current()).id('rages');
    expect(await made.linked(rage)).toEqual([id]);
    await at(19);
    await made.spend('rages', 4);
    await made.rest('short');
    expect((await made.current()).counts.rages).toEqual([2, 6]);
    await at(20);
    const view = async () => (await made.read()).calculated.pools.find(pool => pool.id === id);
    expect(await view()).toMatchObject({ unlimited: true, spent: 0 });
    await made.spend('rages', 3);
    expect((await made.read()).play.spent).toEqual({ [id]: 4 });
    // Back at 19 the six uses return as they were left.
    await made.undo(20, [barbarian, rage]);
    expect(await view()).not.toHaveProperty('unlimited');
    expect((await made.current()).counts.rages).toEqual([2, 6]);
    await made.rest('long');
    expect((await made.current()).counts.rages).toEqual([6, 6]);
  });

  test('a 2014 Druid takes Wild Shape twice between rests, and without a limit from Archdruid on', async () => {
    const made = await catalog();
    const [druid, shape, archdruid] = await Promise.all(['class:druid|phb', 'classFeature:wild shape|druid|phb|2|phb', 'classFeature:archdruid|druid|phb|20|phb'].map(made.byKey));
    await made.classes([{ id: ID, option: druid, level: 19, features: [shape] }]);
    const nineteen = await made.current();
    const id = nineteen.id('wild-shape');
    expect(nineteen.counts).toEqual({ 'wild-shape': [2, 2] });
    expect(await made.linked(shape)).toEqual([id]);
    await made.spend('wild-shape', 2);
    await made.classes([{ id: ID, option: druid, level: 20 }]);
    const { sheet } = await made.current();
    expect(sheet.calculated.pools.find(pool => pool.id === id)).toMatchObject({ unlimited: true });
    await made.spend('wild-shape', 1);
    await made.undo(20, [druid, shape, archdruid]);
    expect((await made.current()).counts).toEqual({ 'wild-shape': [0, 2] });
    await made.rest('short');
    expect((await made.current()).counts).toEqual({ 'wild-shape': [2, 2] });
  });

  // A character saved with the earlier fixed count of two reads the rule from Update on.
  test('Update gives a Wild Shape saved as a fixed two its level rule, with its counter and spent use', async () => {
    const made = await catalog();
    const [druid, shape] = await Promise.all(['class:druid|phb', 'classFeature:wild shape|druid|phb|2|phb'].map(made.byKey));
    const uses = shape.metadata.resources![0];
    await made.edit(shape.id, { metadata: { ...shape.metadata, resources: [{ ...uses, capacity: { kind: 'fixed', amount: 2 } }] } });
    await made.classes([{ id: ID, option: druid, level: 20, features: [await made.detail(shape.id)] }]);
    await made.spend('wild-shape', 1);
    const before = await made.current();
    expect(before.counts).toEqual({ 'wild-shape': [1, 2] });
    await made.edit(shape.id, { metadata: shape.metadata });
    const feature = before.sheet.build.features.find(entry => entry.source.catalogId === shape.id)!;
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: before.expected.build } }).expect(200);
    const after = await made.read();
    expect(after.calculated.pools.find(pool => pool.id === before.id('wild-shape'))).toMatchObject({ unlimited: true });
    expect(after.play.spent).toEqual({ [before.id('wild-shape')]: 1 });
  });

  test('a Psi Warrior 3 / Rogue 2 sizes its TCE dice by the character: six, Long Rest only, four after Undo to level 4', async () => {
    const made = await catalog();
    const [fighter, rogue, warrior, power, field] = await Promise.all(['class:fighter|phb', 'class:rogue|phb',
      'subclass:psi warrior|fighter|phb|tce', 'subclassFeature:psionic power|fighter|phb|psi warrior|tce|3|tce',
      'subclassFeature:protective field|fighter|phb|psi warrior|tce|3|tce'].map(made.byKey));
    const start = await made.read();
    const classes: PcClass[] = [
      { id: ID, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(warrior), level: 3, hitDie: 10 },
      { id: ROGUE, origin: pcBuildOrigin(rogue), level: 2, hitDie: 8 },
    ];
    const build: PcBuild = { ...start.build, startingClassId: ID, classes,
      levels: Array.from({ length: 5 }, (_, i) => ({ level: i + 1, classId: i < 3 ? ID : ROGUE, spells: [] })) };
    const requests = [field, power].map((target): PcAcquireRequest => ({ optionId: target.id, classId: ID, keys: resolveAcquirePlan(target,
      { build, entity: start.entity, classId: ID, characterLevel: 5 }).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) }));
    await made.save({ expectedRevision: start.revisions.build, build, acquire: requests }).expect(200);
    const five = await made.current();
    expect(five.counts).toEqual({ 'psionic-energy-dice': [6, 6] });
    expect(await made.linked(field)).toEqual([five.id('psionic-energy-dice')]);
    await made.spend('psionic-energy-dice', 3);
    await made.rest('short');
    expect((await made.current()).counts['psionic-energy-dice']).toEqual([3, 6]);
    await made.rest('long');
    expect((await made.current()).counts['psionic-energy-dice']).toEqual([6, 6]);
    await made.undo(5, [fighter, rogue, warrior, power, field]);
    expect((await made.current()).counts['psionic-energy-dice']).toEqual([4, 4]);
  });

  test('an Orc 5 gets every Adrenaline Rush back on a Short Rest and Relentless Endurance only on a Long one; Undo to 4 keeps the spend', async () => {
    const made = await catalog();
    const [fighter, warrior, orc] = await Promise.all(['class:fighter|phb', 'subclass:psi warrior|fighter|phb|tce', 'species:orc|xphb'].map(made.byKey));
    await made.climb(fighter, warrior, 5, []);
    const leveled = await made.read();
    const build = { ...leveled.build, species: pcBuildOrigin(orc) };
    const keys = resolveAcquirePlan(orc, { build, entity: leveled.entity, characterLevel: 5 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    await made.save({ expectedRevision: leveled.revisions.build, build, acquire: [{ optionId: orc.id, keys }] }).expect(200);
    expect((await made.current()).counts).toEqual({ 'adrenaline-rush': [3, 3], 'relentless-endurance': [1, 1] });
    await made.spend('adrenaline-rush', 2);
    await made.spend('relentless-endurance', 1);
    await made.rest('short');
    expect((await made.current()).counts).toEqual({ 'adrenaline-rush': [3, 3], 'relentless-endurance': [0, 1] });
    await made.spend('adrenaline-rush', 2);
    await made.undo(5, [fighter, warrior, orc]);
    expect((await made.current()).counts['adrenaline-rush']).toEqual([0, 2]);
  });

  test('a 2014 Light Cleric flares as often as Wisdom allows and a Short Rest returns nothing', async () => {
    const made = await catalog();
    const [cleric, light, flare] = await Promise.all(['class:cleric|phb', 'subclass:light|cleric|phb|phb',
      'subclassFeature:warding flare|cleric|phb|light|phb|1|phb'].map(made.byKey));
    await made.climb(cleric, light, 1, [flare]);
    expect((await made.current()).counts['warding-flare']).toEqual([3, 3]);
    await made.spend('warding-flare', 3);
    await made.rest('short');
    expect((await made.current()).counts['warding-flare']).toEqual([0, 3]);
    await made.rest('long');
    expect((await made.current()).counts['warding-flare']).toEqual([3, 3]);
    const wisdom = async (wis: number) => {
      const sheet = await made.read();
      await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build,
        entity: { abilityScores: { ...sheet.entity.abilityScores, wis } } }).expect(200);
      return (await made.current()).counts['warding-flare'];
    };
    expect(await wisdom(18)).toEqual([4, 4]);
    expect(await wisdom(16)).toEqual([3, 3]);
  });

  test('a 2014 Fighter 13 has two uses of Indomitable, refilled by a Long Rest, and one after Undo to 12', async () => {
    const made = await catalog();
    const [fighter, warrior, indomitable] = await Promise.all(['class:fighter|phb', 'subclass:psi warrior|fighter|phb|tce',
      'classFeature:indomitable|fighter|phb|9|phb'].map(made.byKey));
    await made.climb(fighter, warrior, 13, [indomitable]);
    expect((await made.current()).counts.indomitable).toEqual([2, 2]);
    await made.spend('indomitable', 2);
    await made.rest('short');
    expect((await made.current()).counts.indomitable).toEqual([0, 2]);
    await made.rest('long');
    expect((await made.current()).counts.indomitable).toEqual([2, 2]);
    await made.undo(13, [fighter, warrior, indomitable]);
    expect((await made.current()).counts.indomitable).toEqual([1, 1]);
  });
});

// character-rules C4-3 (C4-2-R1): the TCE Psi Warrior and Soulknife are printed on the 2014 classes and copied onto the 2024
// ones. Both copies grant the same features, whose parent is the 2014 record: absent in the default selection. Excerpts of
// the pinned PHB, XPHB and TCE entries, with their headings and nested references.
describe('the TCE psionic dice on either edition of the class (character-rules C4-3)', () => {
  const FIGHTER = 'fighter' as PcClassId;
  const ROGUE = 'rogue' as PcClassId;
  const WARRIOR = 'subclassFeature:%|fighter|phb|psi warrior|tce|3|tce';
  const KNIFE = 'subclassFeature:%|rogue|phb|soulknife|tce|';

  async function psionics(filter: Parameters<typeof createSourceFilter>[0]) {
    const made = await setup();
    const rules = (className: string, subclass: string) => (name: string, level: number, nested: string[] = [], pays = false) => ({
      name, level, className, classSource: 'PHB', source: 'TCE', subclassShortName: subclass, subclassSource: 'TCE',
      ...(pays ? { consumes: { name: 'Psionic Energy Die' } } : {}),
      entries: ['Rules.', ...nested.map(target => ({ type: 'refSubclassFeature', subclassFeature: `${target}|${className}||${subclass}|TCE|${level}` }))],
    });
    const [warrior, knife] = [rules('Fighter', 'Psi Warrior'), rules('Rogue', 'Soulknife')];
    const printed = (name: string, className: string, reprint: string, levels: string[]) => {
      const record = { name, shortName: name, source: 'TCE', className };
      return [
        { ...record, classSource: 'PHB', reprintedAs: [reprint], subclassFeatures: levels },
        { ...record, classSource: 'XPHB', _copy: { ...record, classSource: 'PHB', _preserve: { reprintedAs: true } } },
      ];
    };
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/psionics.json', data: {
        class: ['PHB', 'XPHB'].flatMap(source => [
          { name: 'Fighter', source, hd: { number: 1, faces: 10 } }, { name: 'Rogue', source, hd: { number: 1, faces: 8 } },
        ]),
        subclass: [
          ...printed('Psi Warrior', 'Fighter', 'Psi Warrior|Fighter|XPHB|XPHB', ['Psi Warrior|Fighter||Psi Warrior|TCE|3']),
          ...printed('Soulknife', 'Rogue', 'Soulknife|Rogue|XPHB|XPHB', ['Soulknife|Rogue||Soulknife|TCE|3', 'Soul Blades|Rogue||Soulknife|TCE|9']),
        ],
        subclassFeature: [
          warrior('Psi Warrior', 3, ['Psionic Power']), warrior('Psionic Power', 3, ['Protective Field', 'Psionic Strike']),
          warrior('Protective Field', 3, [], true), warrior('Psionic Strike', 3, [], true),
          knife('Soulknife', 3, ['Psionic Power']), knife('Psionic Power', 3),
          knife('Soul Blades', 9, ['Psychic Teleportation']), knife('Psychic Teleportation', 9, [], true),
        ],
      } }], races: { race: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter(filter));
    expect(plan.invalid).toEqual([]);
    expect((await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, import_key FROM pc_catalog_options WHERE deleted_at IS NULL');
    const keys = new Map(rows.map(row => [row.import_key as string, row.id as number]));
    const option = (key: string) => made.detail(keys.get(key)!);
    /** The subclass's own lines and those of every feature under it, as Build's preview confirms them. */
    const requests = async (build: PcBuild, target: PcCatalogOptionDetail, classId: PcClassId, characterLevel: number): Promise<PcAcquireRequest[]> => {
      const { lines } = resolveAcquirePlan(target, { build, classId, characterLevel });
      const taken = lines.filter(line => line.apply && !line.unticked && !(line.apply.kind === 'feature' && line.apply.optionId === target.id));
      const nested = await Promise.all(taken.flatMap(line => line.apply?.kind === 'feature' ? [made.detail(line.apply.optionId)] : []));
      const below = await Promise.all(nested.map(child => requests(build, child, classId, characterLevel)));
      return [{ optionId: target.id, classId, keys: taken.map(line => line.key) }, ...below.flat()];
    };
    /** Psi Warrior 5 / Soulknife 9, each class of its own edition. */
    const both = async (fighterSource: string, rogueSource: string) => {
      const [fighter, rogue, psi, blade] = await Promise.all([`class:fighter|${fighterSource}`, `class:rogue|${rogueSource}`,
        `subclass:psi warrior|fighter|${fighterSource}|tce`, `subclass:soulknife|rogue|${rogueSource}|tce`].map(option));
      const start = await made.read();
      const build: PcBuild = { ...start.build, startingClassId: FIGHTER, classes: [
        { id: FIGHTER, origin: pcBuildOrigin(fighter), subclass: pcBuildOrigin(psi), level: 5, hitDie: 10 },
        { id: ROGUE, origin: pcBuildOrigin(rogue), subclass: pcBuildOrigin(blade), level: 9, hitDie: 8 },
      ], levels: Array.from({ length: 14 }, (_, i) => ({ level: i + 1, classId: i < 5 ? FIGHTER : ROGUE, spells: [] })) };
      const acquire = [...await requests(build, psi, FIGHTER, 14), ...await requests(build, blade, ROGUE, 14)];
      await made.save({ expectedRevision: start.revisions.build, build, acquire }).expect(200);
      return { psi, blade };
    };
    const state = async () => {
      const sheet = await made.read();
      const feature = (key: string) => sheet.build.features.find(entry => entry.source.catalogId === keys.get(key))!;
      const links = (key: string) => feature(key).poolIds ?? [];
      const pool = (classId: PcClassId, name: string) => sheet.build.pools
        .find(entry => entry.resourceKey === 'psionic-energy-dice' && entry.source.catalogId === keys.get(name) && links(name).includes(entry.id)
          && feature(name).classId === classId)!.id;
      return { sheet, feature, links, psi: pool(FIGHTER, WARRIOR.replace('%', 'psionic power')), knife: pool(ROGUE, `${KNIFE.replace('%', 'psionic power')}3|tce`) };
    };
    const saveBuild = async (change: (build: PcBuild) => PcBuild) => {
      const sheet = await made.read();
      await made.save({ expectedRevision: sheet.revisions.build, build: change(sheet.build) }).expect(200);
    };
    return { ...made, keys, both, state, saveBuild, requests, option };
  }

  const FIELD = WARRIOR.replace('%', 'protective field');
  const STRIKE = WARRIOR.replace('%', 'psionic strike');
  const TELEPORT = `${KNIFE.replace('%', 'psychic teleportation')}9|tce`;

  test.each([
    ['the default selection, 2024 classes', {}, 'xphb', 'xphb'],
    ['a wider selection, 2024 classes', { exclude: [], includeReprinted: true }, 'xphb', 'xphb'],
    ['a wider selection, 2014 classes', { exclude: [], includeReprinted: true }, 'phb', 'phb'],
    ['a wider selection, one class of each edition', { exclude: [], includeReprinted: true }, 'xphb', 'phb'],
  ])('%s: each subclass pays from its own dice, by pool', async (_, filter, fighterSource, rogueSource) => {
    const made = await psionics(filter);
    expect(made.keys.has('subclass:psi warrior|fighter|phb|tce')).toBe('exclude' in filter);
    await made.both(fighterSource, rogueSource);
    const { sheet, links, psi, knife } = await made.state();
    expect(psi).not.toBe(knife);
    expect(sheet.build.pools).toHaveLength(2);
    expect([links(FIELD), links(STRIKE), links(TELEPORT)]).toEqual([[psi], [psi], [knife]]);
    await made.command({ kind: 'spendPool', poolId: psi, amount: 1, expected: sheet.revisions }).expect(200);
    expect((await made.read()).play.spent).toEqual({ [psi]: 1 });
    // An unrelated save leaves both links.
    await made.saveBuild(build => ({ ...build, training: { ...build.training, languages: ['Elvish'] } }));
    expect((await made.state()).links(FIELD)).toEqual([psi]);
  });

  test('an unlink the player made stays through a save and Update from Compendium', async () => {
    const made = await psionics({});
    await made.both('xphb', 'xphb');
    const { psi, feature } = await made.state();
    await made.saveBuild(build => ({ ...build, features: build.features.map(entry => entry.id === feature(FIELD).id ? { ...entry, poolIds: [] } : entry) }));
    await made.saveBuild(build => build);
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature(FIELD).id}`, expected: { build: (await made.read()).revisions.build } }).expect(200);
    const after = await made.state();
    expect(after.links(FIELD)).toEqual([]);
    expect(after.links(STRIKE)).toEqual([psi]);
  });

  test('the links outlive the removed heading and an Update of the dice and of a power', async () => {
    const made = await psionics({});
    await made.both('xphb', 'xphb');
    const heading = WARRIOR.replace('%', 'psi warrior');
    const { psi, feature } = await made.state();
    await made.saveBuild(build => ({ ...build, features: build.features.filter(entry => entry.id !== feature(heading).id) }));
    for (const key of [WARRIOR.replace('%', 'psionic power'), FIELD]) {
      await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature(key).id}`, expected: { build: (await made.read()).revisions.build } }).expect(200);
    }
    const after = await made.state();
    expect(after.psi).toBe(psi);
    expect([after.links(FIELD), after.links(STRIKE)]).toEqual([[psi], [psi]]);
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
