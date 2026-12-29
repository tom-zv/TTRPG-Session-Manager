import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcOriginRef, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { outsideFeatureId, resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcBuildOrigin, pcOriginAt } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { catalogIds, gainedFeatures, ID, setup } from '../../support/pcAcquireSetup.js';
import { picks, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// A class feature picked inside another class feature (Divine Order's Protector) is a feature of its own: saved once with
// its text and training, and gone with its pick, its parent or its level.

const CLASS = `class:${ID}` as const;
const pick = (option: PcCatalogOptionDetail): PcFeatureChoice => ({ key: 'role', selections: [{ key: 'pick-1', label: option.name, catalogId: option.id }] });
const named = (build: PcBuild, name: string) => build.features.filter(feature => feature.name === name);
const withAnswer = (build: PcBuild, id: PcFeature['id'], choices: PcFeatureChoice[]): PcBuild =>
  ({ ...build, features: build.features.map(feature => feature.id === id ? { ...feature, choices } : feature) });

async function divineOrder() {
  const made = await setup();
  const { create, detail, save, read, levelTo, owner } = made;
  const protector = await create({ kind: 'classFeature', name: 'Protector', description: 'Trained for battle.', level: 1, metadata: {
    proficiencies: [{ kind: 'weapon', value: 'martial', label: 'Martial' }, { kind: 'armor', value: 'heavy', label: 'Heavy' }],
  } });
  const sage = await create({ kind: 'classFeature', name: 'Thaumaturge', description: 'Trained in lore.', level: 1, metadata: {
    proficiencies: [{ kind: 'skill', value: 'arcana', label: 'Arcana' }],
  } });
  const order = await create({ kind: 'classFeature', name: 'Divine Order', description: 'Choose a role.', level: 1,
    choices: [{ kind: 'catalog', key: 'role', label: 'Choose a role', count: 1, optionIds: [protector.id, sage.id] }] });
  const cleric = await create({ kind: 'class', name: 'Cleric', description: 'Serves.', metadata: { hitDie: { count: 1, faces: 8 } },
    references: [{ relation: 'progression', optionId: order.id, level: 1 }] });
  const roles = [await detail(protector.id), await detail(sage.id)];
  const [orderDetail, clericDetail] = [await detail(order.id), await detail(cleric.id)];
  const options = new Map([...roles, orderDetail, clericDetail].map(option => [option.id, option]));

  /** The request for one held feature's answer and the training of the feature it makes, as the preview sends them. */
  const answer = (build: PcBuild, target: PcCatalogOptionDetail, featureId?: PcFeature['id']): PcAcquireRequest[] => [
    { optionId: order.id, classId: ID, ...(featureId ? { featureId } : {}), selections: [pick(target)], keys: [`${order.id}:feature:choice.role.${target.id}`] },
    { optionId: target.id, classId: ID, keys: resolveAcquirePlan(target, { build, characterLevel: 1, classId: ID }).lines
      .filter(line => line.apply && line.apply.kind !== 'feature').map(line => line.key) },
  ];
  /** Cleric 1 with its Divine Order; its role answered, or only labelled as characters saved before had it. */
  const start = async (role?: PcCatalogOptionDetail, label = false) => {
    const levelled = levelTo(await read(), clericDetail, 1);
    const first = (await save(levelled).expect(200)).body as PcSheet;
    if (!role) return first;
    const parent = named(first.build, 'Divine Order')[0];
    const body = label ? { build: withAnswer(first.build, parent.id, [pick(role)]) } : { build: first.build, acquire: answer(first.build, role, parent.id) };
    await save({ expectedRevision: first.revisions.build, ...body }).expect(200);
    return read();
  };
  const saveBack = async (sheet: PcSheet, token = owner.token) => {
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build }, token).expect(200);
    return read(token);
  };
  return { ...made, protector: roles[0], sage: roles[1], order: orderDetail, cleric: clericDetail, options, answer, start, saveBack };
}

describe('a class feature picked inside another', () => {
  test('is saved once with its text and training, and a second save, even one asking for it again, adds nothing', async () => {
    const { start, saveBack, protector, answer, save, read, order } = await divineOrder();
    const sheet = await start(protector);
    const parent = named(sheet.build, 'Divine Order')[0];
    expect(named(sheet.build, 'Protector')).toEqual([expect.objectContaining({
      classId: ID, level: 1, paragraphs: ['Trained for battle.'], from: { ref: `feature:${parent.id}`, choice: 'role' },
    })]);
    expect(sheet.build.training).toMatchObject({ weapons: ['Martial'], armor: ['Heavy'] });
    expect(resolveAcquirePlan(order, { build: sheet.build, characterLevel: 1, featureId: parent.id }).lines.filter(line => !line.alreadyPresent)).toEqual([]);

    const again = await saveBack(sheet);
    expect(again.build).toEqual(sheet.build);
    await save({ expectedRevision: again.revisions.build, build: again.build, acquire: answer(again.build, protector, parent.id) }).expect(200);
    expect((await read()).build.features).toEqual(sheet.build.features);
  });

  test.each(['the saved answer', 'an acquisition alone'])('changing %s swaps the child and its training; a value another feature gives stays', async route => {
    const { start, protector, sage, answer, save, read, create } = await divineOrder();
    const armored = await create({ kind: 'feat', name: 'Heavily Armored', description: 'Heavy armor.', metadata: { proficiencies: [{ kind: 'armor', value: 'heavy', label: 'Heavy' }] } });
    let sheet = await start(protector);
    await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: armored.id, keys: [`${armored.id}:feature:${armored.id}`] }] }).expect(200);
    sheet = await read();
    const parent = named(sheet.build, 'Divine Order')[0];
    const build = route === 'the saved answer' ? withAnswer(sheet.build, parent.id, [pick(sage)]) : sheet.build;
    await save({ expectedRevision: sheet.revisions.build, build, acquire: answer(sheet.build, sage, parent.id) }).expect(200);
    const after = await read();
    expect(after.build.features.map(feature => feature.name).sort()).toEqual(['Divine Order', 'Heavily Armored', 'Thaumaturge']);
    expect(named(after.build, 'Divine Order')[0].choices).toMatchObject([{ key: 'role', selections: [{ catalogId: sage.id }] }]);
    expect(after.build.training).toMatchObject({ weapons: [], armor: ['Heavy'] });
    expect(after.build.skills.arcana?.rank).toBe('proficient');
  });

  test.each(['a save without the parent', 'an undone level'])('%s takes the child and its training', async route => {
    const { start, protector, save, read, options } = await divineOrder();
    const sheet = await start(protector);
    const undone = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 1 }, options);
    // A client that knows nothing of the link sends the child back.
    const change = route === 'an undone level' ? { build: undone.build, entity: undone.entity }
      : { build: { ...sheet.build, features: named(sheet.build, 'Protector') } };
    await save({ expectedRevision: sheet.revisions.build, ...change }).expect(200);
    const after = await read();
    expect(after.build.features).toEqual([]);
    expect(after.build.training).toMatchObject({ weapons: [], armor: [] });
  });

  test('a refresh that drops the answer takes the child; one whose target is only hidden stays', async () => {
    const { start, protector, sage, order, edit, hide, command, read, gm } = await divineOrder();
    const sheet = await start(protector);
    const parent = named(sheet.build, 'Divine Order')[0];
    const refresh = async () => command({ kind: 'refreshOrigin', originRef: `feature:${parent.id}`, expected: { build: (await read()).revisions.build } }).expect(200);
    await hide(protector.id);
    await refresh();
    expect(named((await read(gm.token)).build, 'Protector')).toHaveLength(1);

    await hide(protector.id, false);
    await edit(order.id, { choices: [{ kind: 'catalog', key: 'role', label: 'Choose a role', count: 1, optionIds: [sage.id] }] });
    await refresh();
    const after = await read();
    expect(after.build.features.map(feature => feature.name)).toEqual(['Divine Order']);
    expect(after.build.training).toMatchObject({ weapons: [], armor: [] });
  });
});

describe('a character that stored only the label', () => {
  test('keeps it unchanged through unrelated saves, and takes the missing feature when asked', async () => {
    const { start, saveBack, protector, answer, save, read } = await divineOrder();
    const sheet = await start(protector, true);
    expect(sheet.build.features.map(feature => feature.name)).toEqual(['Divine Order']);
    const saved = await saveBack({ ...sheet, build: { ...sheet.build, training: { ...sheet.build.training, languages: ['Elvish'] } } });
    expect(saved.build.features).toEqual(sheet.build.features);
    expect(saved.build.training).toEqual({ ...sheet.build.training, languages: ['Elvish'] });

    await save({ expectedRevision: saved.revisions.build, build: saved.build, acquire: answer(saved.build, protector, named(saved.build, 'Divine Order')[0].id) }).expect(200);
    const taken = await read();
    expect(taken.build.features.map(feature => feature.name)).toEqual(['Divine Order', 'Protector']);
    expect(taken.build.training.armor).toEqual(['Heavy']);
  });
});

describe('a role hidden from the players', () => {
  test('is neither offered, granted nor named', async () => {
    const { start, sage, order, detail, hide, answer, save, stored, owner } = await divineOrder();
    const sheet = await start();
    const before = await stored();
    await hide(sage.id);
    expect(JSON.stringify(await detail(order.id, owner.token))).not.toContain('Thaumaturge');
    const parent = named(sheet.build, 'Divine Order')[0];
    const acquire = answer(sheet.build, sage, parent.id).map(request => ({ ...request, selections: request.selections && [{ key: 'role', selections: [{ key: 'pick-1', label: 'A role', catalogId: sage.id }] }] }));
    for (const token of [owner.token, undefined]) {
      const refused = await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire }, token).expect(400);
      expect(JSON.stringify(refused.body)).not.toContain('Thaumaturge');
    }
    expect(await stored()).toEqual(before);
  });

  test('held from before, it survives a player saving the read back and still goes with a changed answer', async () => {
    const { start, saveBack, protector, sage, answer, hide, save, read, gm, owner } = await divineOrder();
    const first = await start(protector);
    await hide(protector.id);
    const kept = await saveBack(await read(owner.token));
    expect((await read(gm.token)).build.features.map(feature => feature.id)).toEqual(first.build.features.map(feature => feature.id));
    const parent = named(kept.build, 'Divine Order')[0];
    await save({ expectedRevision: kept.revisions.build, build: withAnswer(kept.build, parent.id, [pick(sage)]), acquire: answer(kept.build, sage, parent.id) }, owner.token).expect(200);
    const after = await read();
    expect(after.build.features.map(feature => feature.name)).toEqual(['Divine Order', 'Thaumaturge']);
    expect(after.build.training).toMatchObject({ weapons: [], armor: [] });
  });
});

// ─── Fix round 1: a move, a shared training, and picks a package makes by itself ──────────────────

/** Every line of these requests, worked out on the build each finds, as the preview sends them. */
const lines = (option: PcCatalogOptionDetail, build: PcBuild, featureId?: PcFeature['id'], selections?: PcFeatureChoice[]) =>
  resolveAcquirePlan(option, { build, characterLevel: 3, classId: ID, ...(featureId ? { featureId } : {}), ...(selections ? { selections } : {}) }).lines
    .filter(line => line.apply && !line.alreadyPresent && line.key !== `${option.id}:feature:${option.id}`).map(line => line.key);

test('a moved level takes an outside pick to its new id with its child, and leaves another copy and a relinked child alone', async () => {
  const { create, detail, read, save, protector, sage, order, options } = await divineOrder();
  const style = await create({ kind: 'optionalFeature', name: 'Pact Style', description: 'A style.' });
  const pact = await detail((await create({ kind: 'class', name: 'Pactkeeper', description: 'Keeps pacts.', metadata: { hitDie: { count: 1, faces: 8 } },
    choices: [{ kind: 'catalog', key: 'style', label: 'Style', count: 1, level: 2, optionIds: [style.id] }] })).id);
  const fighter = 'fighter' as PcClassId;
  const decision = (level: number) => `level:${level}:line:${pact.id}:feature:choice.style`;
  const [outside, own] = [outsideFeatureId(decision(3)), 'feature-own' as PcFeature['id']];
  const held = (id: PcFeature['id']): PcFeature => ({ id, name: order.name, category: 'class', source: { name: order.name, catalogId: order.id }, paragraphs: [], choices: [], classId: ID });
  const sheet = await read();
  const build: PcBuild = {
    ...sheet.build, startingClassId: ID, features: [held(outside), held(own)],
    classes: [{ id: ID, origin: { name: pact.name, catalogId: pact.id, choices: [] }, level: 2, hitDie: 8 }, { id: fighter, origin: { name: 'Fighter' }, level: 1, hitDie: 10 }],
    levels: [ID, fighter, ID].map((classId, i) => ({ level: i + 1, classId, spells: [] })),
    customNotes: [{ decision: decision(3), kind: 'outsideList', label: 'Style: Divine Order (outside the list)' }],
  };
  await save({ expectedRevision: sheet.revisions.build, build, acquire: [
    { optionId: order.id, classId: ID, featureId: outside, selections: [pick(protector)], keys: lines(order, build, outside, [pick(protector)]) },
    { optionId: protector.id, classId: ID, keys: lines(protector, build) },
    { optionId: order.id, classId: ID, featureId: own, selections: [pick(sage)], keys: lines(order, build, own, [pick(sage)]) },
    { optionId: sage.id, classId: ID, keys: lines(sage, build) },
  ] }).expect(200);
  const taken = await read();
  const [child, other] = [named(taken.build, 'Protector')[0], named(taken.build, 'Thaumaturge')[0]];
  expect([child.from?.ref, other.from?.ref]).toEqual([`feature:${outside}`, `feature:${own}`]);

  const moved = outsideFeatureId(decision(2));
  const plan = resolveChangePlan(taken, { kind: 'class', level: 2, toClassId: ID }, new Map([...options, [pact.id, pact]]));
  const links = (of: PcBuild) => of.features.map(feature => [feature.id, feature.from?.ref]);
  const expected = [[moved, undefined], [own, undefined], [child.id, `feature:${moved}`], [other.id, `feature:${own}`]];
  expect(links(plan.build)).toEqual(expected);
  // The request's own links count for nothing: one sent to another parent is put back.
  const relinked = { ...plan.build, features: plan.build.features.map(feature => feature.from ? { ...feature, from: { ...feature.from, ref: `feature:${own}` as const } } : feature) };
  await save({ expectedRevision: taken.revisions.build, build: relinked, entity: { hp: plan.entity.hp } }).expect(200);
  const after = await read();
  expect(links(after.build)).toEqual(expected);
  expect(after.build.training).toMatchObject({ weapons: ['Martial'], armor: ['Heavy'] });
  expect(after.build.skills.arcana?.rank).toBe('proficient');
  // Its training is still its own: it goes with the pick.
  await save({ expectedRevision: after.revisions.build, build: { ...after.build, customNotes: [], features: after.build.features.filter(feature => feature.id !== moved) } }).expect(200);
  const gone = await read();
  expect(gone.build.features.map(feature => feature.id)).toEqual([own, other.id]);
  expect(gone.build.training).toMatchObject({ weapons: [], armor: [] });
});

test.each(['nothing else', 'the player', 'another feature'])('switching to a role that gives a training the first gave keeps it once, also held by %s', async source => {
  const { create, detail, edit, read, save, start, protector, order } = await divineOrder();
  const martial = { kind: 'weapon' as const, value: 'martial', label: 'Martial' };
  const [warden, feat] = [
    await detail((await create({ kind: 'classFeature', name: 'Warden', description: 'Guards.', level: 1, metadata: { proficiencies: [martial, { kind: 'armor', value: 'medium', label: 'Medium' }] } })).id),
    await create({ kind: 'feat', name: 'Weapon Master', description: 'Weapons.', metadata: { proficiencies: [martial] } }),
  ];
  await edit(order.id, { choices: [{ kind: 'catalog', key: 'role', label: 'Choose a role', count: 1, optionIds: [protector.id, warden.id] }] });
  const first = await start();
  const parent = named(first.build, 'Divine Order')[0];
  const before = source === 'the player' ? { ...first.build, training: { ...first.build.training, weapons: ['Martial'] } } : first.build;
  await save({ expectedRevision: first.revisions.build, build: before, acquire: [
    ...source === 'another feature' ? [{ optionId: feat.id, keys: [`${feat.id}:feature:${feat.id}`] }, { optionId: feat.id, keys: [`${feat.id}:training:weapon.martial`] }] : [],
    { optionId: order.id, classId: ID, featureId: parent.id, selections: [pick(protector)], keys: [`${order.id}:feature:choice.role.${protector.id}`] },
    { optionId: protector.id, classId: ID, keys: [...source === 'nothing else' ? [`${protector.id}:training:weapon.martial`] : [], `${protector.id}:training:armor.heavy`] },
  ] }).expect(200);
  const taken = await read();
  expect(taken.build.training).toMatchObject({ weapons: ['Martial'], armor: ['Heavy'] });

  // The editor's requests: Martial is asked for again exactly when only the first role gave it (nestedFeatures.test.tsx).
  await save({ expectedRevision: taken.revisions.build, build: withAnswer(taken.build, parent.id, [pick(warden)]), acquire: [
    { optionId: order.id, classId: ID, featureId: parent.id, selections: [pick(warden)], keys: [`${order.id}:feature:choice.role.${warden.id}`] },
    { optionId: warden.id, classId: ID, keys: [...source === 'nothing else' ? [`${warden.id}:training:weapon.martial`] : [], `${warden.id}:training:armor.medium`] },
  ] }).expect(200);
  const switched = await read();
  expect(switched.build.features.filter(feature => feature.from).map(feature => feature.name)).toEqual(['Warden']);
  expect(switched.build.training).toMatchObject({ weapons: ['Martial'], armor: ['Medium'] });
  const marks = named(switched.build, 'Warden')[0].source.applied ?? [];
  expect(marks.some(mark => mark.startsWith('prior.') && mark.includes('martial'))).toBe(source === 'the player');

  await save({ expectedRevision: switched.revisions.build, build: { ...switched.build, features: switched.build.features.filter(feature => feature.id !== parent.id) } }).expect(200);
  expect((await read()).build.training).toMatchObject({ weapons: source === 'nothing else' ? [] : ['Martial'], armor: [] });
});

/** Divine Order as a homebrew package: its Fighter alternative makes the `martial` role by itself, its Scholar one asks nothing. */
async function packaged() {
  const made = await divineOrder();
  const { create, detail, edit, start, save, read, command, order, protector, sage } = made;
  const lore = await create({ kind: 'classFeature', name: 'Loremaster', description: 'Reads.', level: 1 });
  const branch = (alternativeId: string) => ({ groupId: 'path', alternativeId });
  const shape = (martial: number[], alternatives = ['martial', 'lore']) => ({ // every alternative but `martial` makes the Loremaster
    metadata: { groups: [{ id: 'path', label: 'Path', alternatives: alternatives.map(id => ({ id, label: id })) }] },
    choices: alternatives.map(id => ({ kind: 'catalog' as const, key: id, label: 'Role', count: 1, optionIds: id === 'martial' ? martial : [lore.id], branch: branch(id) })),
  });
  await edit(order.id, shape([protector.id]));
  const path = (id: string): PcFeatureChoice => ({ key: 'branch.path', selections: [{ key: id, label: id }] });
  const line = (id: number, key = 'martial') => `${order.id}:feature:choice.${key}.${id}`;
  const first = await start();
  const parent = named(first.build, 'Divine Order')[0];
  await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [
    { optionId: order.id, classId: ID, featureId: parent.id, selections: [path('martial')], keys: [line(protector.id)] },
    { optionId: protector.id, classId: ID, keys: [`${protector.id}:training:weapon.martial`, `${protector.id}:training:armor.heavy`] },
  ] }).expect(200);
  const taken = await read();
  expect(named(taken.build, 'Divine Order')[0].choices.map(choice => choice.key)).toEqual(['branch.path']);
  const refresh = async (keys?: string[]) => {
    await command({ kind: 'refreshOrigin', originRef: `feature:${parent.id}`, ...(keys ? { keys } : {}), expected: { build: (await read()).revisions.build } }).expect(200);
    return read();
  };
  return { ...made, lore, shape, path, line, parent, taken, refresh, order: await detail(order.id), sage };
}
const held = (sheet: PcSheet) => [sheet.build.features.filter(feature => feature.name !== 'Divine Order').map(feature => [feature.name, Boolean(feature.from)]), sheet.build.training.weapons, sheet.build.training.armor];
const PROTECTED = [[['Protector', true]], ['Martial'], ['Heavy']];

describe('a pick a package makes by itself', () => {
  test.each(['a refresh with the new line', 'a refresh without it', 'the new line alone'])('the GM names another target: %s gives up the old child and its training', async route => {
    const { edit, order, shape, sage, line, refresh, saveBack, taken, save, read } = await packaged();
    await edit(order.id, shape([sage.id]));
    expect(held(await saveBack(taken))).toEqual(PROTECTED);
    if (route === 'the new line alone') {
      const sheet = await read();
      await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: order.id, classId: ID, featureId: named(sheet.build, 'Divine Order')[0].id, keys: [line(sage.id)] }] }).expect(200);
    } else await refresh(route === 'a refresh without it' ? undefined : [line(sage.id)]);
    expect(held(await read())).toEqual([route === 'a refresh without it' ? [] : [['Thaumaturge', true]], [], []]);
  });

  test.each(['the alternative', 'every alternative'])('the GM removes %s: the child goes on a refresh, an edited one stays without its link', async removed => {
    const { edit, order, shape, refresh, saveBack, taken } = await packaged();
    const own = { ...taken.build, features: taken.build.features.map(feature => feature.name === 'Protector' ? { ...feature, sourceParagraphs: feature.paragraphs, paragraphs: ['Mine.'] } : feature) };
    if (removed === 'every alternative') await saveBack({ ...taken, build: own });
    await edit(order.id, removed === 'the alternative' ? shape([], ['lore', 'craft']) : { metadata: {}, choices: [] });
    const after = await refresh();
    // As a changed answer leaves it: what an edited copy gave stays with it.
    expect(held(after)).toEqual(removed === 'the alternative' ? [[], [], []] : [[['Protector', false]], ['Martial'], ['Heavy']]);
  });

  test('a hidden target stays through a refresh', async () => {
    const { hide, protector, refresh, read, gm } = await packaged();
    await hide(protector.id);
    await refresh();
    expect(held(await read(gm.token))).toEqual(PROTECTED);
  });

  test('a save that only answers the package anew takes the child of the one left behind', async () => {
    const { save, read, taken, parent, path } = await packaged();
    await save({ expectedRevision: taken.revisions.build, build: withAnswer(taken.build, parent.id, [path('lore')]) }).expect(200);
    expect(held(await read())).toEqual([[], [], []]);
  });
});

test('a slot answered by the player is never filled by the package when its answer is hidden', async () => {
  const { edit, order, shape, protector, sage, save, saveBack, read, detail, hide, line, path, parent, taken, owner, gm } = await packaged();
  await edit(order.id, shape([protector.id, sage.id]));
  const answer: PcFeatureChoice = { ...pick(protector), key: 'martial' };
  await save({ expectedRevision: taken.revisions.build, build: withAnswer(taken.build, parent.id, [path('martial'), answer]) }).expect(200);
  await hide(protector.id);
  const seen = await read(owner.token);
  const plan = resolveAcquirePlan(await detail(order.id, owner.token), { build: seen.build, characterLevel: 1, classId: ID, featureId: parent.id });
  expect(plan.lines.filter(entry => entry.kind === 'feature' && entry.apply && !entry.alreadyPresent)).toEqual([]);
  await save({ expectedRevision: seen.revisions.build, build: seen.build, acquire: [{ optionId: order.id, classId: ID, featureId: parent.id, keys: [line(sage.id)] }] }, owner.token).expect(400);
  await saveBack(seen, owner.token);
  expect(held(await read(gm.token))).toEqual(PROTECTED);
});

// ─── Fix round 2: a hidden pick beside an accepted line, and a preview that cannot tell who gives a training ─────

// The client's own preview makes the requests. Only the two components that draw a choice are left out: they need the
// client's `src/` alias, which means the server here. The path is a value so the server's type check does not follow it either.
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type PreviewAcquire = (
  base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> },
) => { loading: boolean; requests: PcAcquireRequest[] };

test('accepting one missing role keeps the hidden one the saved answer still names, until the answer drops it', async () => {
  const { create, edit, order, shape, protector, sage, save, read, hide, line, path, parent, taken, gm, owner } = await packaged();
  const others = [await create({ kind: 'classFeature', name: 'Warden', description: 'Guards.', level: 1 }), await create({ kind: 'classFeature', name: 'Herald', description: 'Calls.', level: 1 })];
  const four = shape([protector.id, sage.id, ...others.map(role => role.id)]);
  await edit(order.id, { ...four, choices: four.choices.map(choice => choice.key === 'martial' ? { ...choice, count: 2 } : choice) });
  const roles = (...targets: PcCatalogOptionDetail[]): PcFeatureChoice => ({ key: 'martial', selections: targets.map((role, i) => ({ key: `pick-${i + 1}`, label: role.name, catalogId: role.id })) });
  await save({ expectedRevision: taken.revisions.build, build: withAnswer(taken.build, parent.id, [path('martial'), roles(protector, sage)]) }).expect(200);
  await hide(protector.id);
  const seen = await read(owner.token);
  await save({ expectedRevision: seen.revisions.build, build: seen.build, acquire: [{ optionId: order.id, classId: ID, featureId: parent.id, keys: [line(sage.id)] }] }, owner.token).expect(200);
  const both = await read(gm.token);
  expect(held(both)).toEqual([[['Protector', true], ['Thaumaturge', true]], ['Martial'], ['Heavy']]);

  await save({ expectedRevision: both.revisions.build, build: withAnswer(both.build, parent.id, [path('martial'), roles(sage)]) }).expect(200);
  expect(held(await read(gm.token))).toEqual([[['Thaumaturge', true]], [], []]);
});

test.each([
  ['an unrelated feat cannot be read', false], ['the old role is hidden', false], ['the unreadable feat gives it too', true], ['everything is read', false],
] as const)('a new role holds the training the old one gave when %s, by the keys the preview sends', async (state, shared) => {
  const { create, detail, edit, read, save, start, hide, protector, order, options, owner } = await divineOrder();
  const martial = { kind: 'weapon' as const, value: 'martial', label: 'Martial' };
  const warden = await detail((await create({ kind: 'classFeature', name: 'Warden', description: 'Guards.', level: 1, metadata: { proficiencies: [martial, { kind: 'armor', value: 'medium', label: 'Medium' }] } })).id);
  const feat = await create({ kind: 'feat', name: 'Weapon Master', description: 'Weapons.', metadata: { proficiencies: shared ? [martial] : [] } });
  await edit(order.id, { choices: [{ kind: 'catalog', key: 'role', label: 'Choose a role', count: 1, optionIds: [protector.id, warden.id] }] });
  const first = await start(protector);
  const parent = named(first.build, 'Divine Order')[0];
  await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{ optionId: feat.id, keys: [`${feat.id}:feature:${feat.id}`] }] }).expect(200);
  if (state === 'the old role is hidden') await hide(protector.id);

  const seen = await read(owner.token);
  expect(named(seen.build, 'Protector')[0].source.catalogId).toBe(state === 'the old role is hidden' ? undefined : protector.id);
  const unread = state === 'an unrelated feat cannot be read' || state === 'the unreadable feat gives it too';
  const readable = new Map([...options, [warden.id, warden], [feat.id, await detail(feat.id)], [order.id, await detail(order.id, owner.token)]]);
  if (unread) readable.delete(feat.id);
  if (state === 'the old role is hidden') readable.delete(protector.id);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const preview = previewAcquire(
    { build: seen.build, entity: seen.entity, previous: seen.build },
    [{ optionId: order.id, classId: ID, featureId: parent.id, editing: true }],
    { ticks: {}, choices: { [`${order.id}@${ID}@${parent.id}`]: { role: { picks: pick(warden).selections, dirty: true } } } },
    { options: readable, failed: new Set(unread ? [feat.id] : []) },
  );
  expect(preview.loading).toBe(false);
  expect(preview.requests.at(-1)?.keys).toEqual([`${warden.id}:training:weapon.martial`, `${warden.id}:training:armor.medium`]);
  await save({ expectedRevision: seen.revisions.build, build: withAnswer(seen.build, parent.id, [pick(warden)]), acquire: preview.requests }, owner.token).expect(200);
  const switched = await read();
  expect(switched.build.features.map(feature => feature.name).sort()).toEqual(['Divine Order', 'Warden', 'Weapon Master']);
  expect(switched.build.training).toMatchObject({ weapons: ['Martial'], armor: ['Medium'] });
  expect((named(switched.build, 'Warden')[0].source.applied ?? []).filter(mark => mark.startsWith('prior.'))).toEqual([]);

  await save({ expectedRevision: switched.revisions.build, build: { ...switched.build, features: switched.build.features.filter(feature => feature.id !== parent.id) } }).expect(200);
  expect((await read()).build.training).toMatchObject({ weapons: shared ? ['Martial'] : [], armor: [] });
});

// ─── An Update that adds a feature with features of its own ───────────────────

type UpdateDraft = {
  previewAcquire: (base: object, items: object[], answers: object, catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) =>
  { loading: boolean; needed: number[]; requests: PcAcquireRequest[]; nodes: { depth: number; lines: { state: string; line: { label: string } }[] }[] };
  updateAdditions: (ref: PcOriginRef, option: PcCatalogOptionDetail, build: PcBuild, keys: readonly string[]) => { items: object[]; answers: object };
  updateCommandLines: (option: PcCatalogOptionDetail, keys: readonly string[], requests: readonly PcAcquireRequest[]) => object;
};

/** A Runeguard 2 with the counter Outer Runes, whose class grants Outer Rune only since: Outer grants Inner, which has a counter and a spell and grants Deep, which trains. */
async function runes() {
  const made = await setup();
  const { create, detail, edit, read, save, levelTo, command } = made;
  const { option } = await made.runeguard();
  const { metadata } = (await detail(option.id)).authoring!;
  await edit(option.id, { metadata: { ...metadata, resources: [...metadata.resources ?? [], { key: 'outer', label: 'Outer Runes', capacity: { kind: 'fixed', amount: 2 }, recovery: [{ on: 'long', kind: 'all' }] }] } });
  await made.createSpell('Rune Light');
  const link = (optionId: number) => [{ relation: 'feature' as const, optionId }];
  const deep = await create({ kind: 'classFeature', name: 'Deep Rune', description: 'Deep.', level: 1, metadata: { proficiencies: [{ kind: 'armor', value: 'heavy', label: 'Heavy' }] } });
  const inner = await create({ kind: 'classFeature', name: 'Inner Rune', description: 'Inner.', level: 1, references: link(deep.id), metadata: {
    resources: [{ key: 'inner', label: 'Inner Charges', capacity: { kind: 'formula', by: 'classLevel', factor: 1 }, recovery: [{ on: 'long', kind: 'all' }] }],
    spellSuggestions: [{ name: 'Rune Light', source: 'ironvale', mode: 'known' }],
  } });
  const late = await create({ kind: 'classFeature', name: 'Late Rune', description: 'Late.', level: 3 });
  const outer = await create({ kind: 'classFeature', name: 'Outer Rune', description: 'Outer.', level: 1, references: [...link(inner.id), ...link(late.id)] });
  /** From now on the class grants Outer Rune. */
  const grant = async () => {
    const { references } = (await detail(option.id)).authoring!;
    await edit(option.id, { references: [...references, { relation: 'progression', optionId: outer.id, level: 1 }] });
  };
  const start = async () => { await save(levelTo(await read(), await detail(option.id), 2)).expect(200); };
  /** An Update of `ref` as its review sends it, taking the lines that add `names`; `named` is every line the review shows below them. */
  const update = async (ref: PcOriginRef, names: string[], token = made.owner.token) => {
    const { previewAcquire, updateAdditions, updateCommandLines } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as UpdateDraft;
    const sheet = await read(token);
    const origin = pcOriginAt(sheet.build, ref)!;
    const target = await detail(origin.catalogId!, token);
    const [kind, held] = ref.split(':');
    const { lines } = resolveAcquirePlan(target, { build: sheet.build, entity: sheet.entity, characterLevel: 2, leftOut: sheet.leftOutClassFeatures,
      ...(kind === 'class' ? { classId: held as PcClassId } : { featureId: held as PcFeature['id'] }) });
    const keys = lines.filter(line => line.kind === 'feature' && !line.alreadyPresent && names.includes(line.label)).map(line => line.key);
    const { items, answers } = updateAdditions(ref, target, sheet.build, keys);
    const options = new Map([[target.id, target]]);
    const preview = () => previewAcquire({ build: sheet.build, entity: sheet.entity, previous: sheet.build, defaults: false, withoutHidden: true, leftOut: sheet.leftOutClassFeatures }, items, answers, { options, failed: new Set() });
    for (let step = 0; step < 6; step += 1) for (const id of preview().needed) if (!options.has(id)) options.set(id, await detail(id, token));
    expect(preview().loading).toBe(false);
    const body = { kind: 'refreshOrigin', originRef: ref, ...updateCommandLines(target, keys, preview().requests), expected: { build: sheet.revisions.build } };
    const after = (await command(body, token).expect(200)).body as PcSheet;
    return { after, body, named: preview().nodes.flatMap(node => node.depth > 0 ? node.lines.filter(view => view.state === 'add').map(view => view.line.label) : []) };
  };
  const offered = async () => Object.entries((await read()).catalogStates ?? {}).flatMap(([ref, state]) => state === 'changed' ? [ref] : []);
  return { ...made, option, outer, inner, deep, late, grant, start, update, offered };
}

/** What a character holds, without the IDs each save makes anew. */
function shape(build: PcBuild) {
  const name = new Map(build.features.map(feature => [`feature:${feature.id}`, feature.name]));
  return {
    features: build.features.map(({ name: own, classId, level, acquiredAtLevel, source, poolIds }) => ({
      own, classId, level, acquiredAtLevel, pools: poolIds?.length ?? 0,
      marks: (source.applied ?? []).map(mark => mark.replace(/feature:[\w-]+/, ref => name.get(ref) ?? 'gone').replace(/(spell|pool)-[0-9a-f-]{36}/g, '$1')),
    })).sort((a, b) => a.own.localeCompare(b.own)),
    pools: build.pools.map(pool => [pool.label, pool.scaling]).sort(),
    spells: build.spellSources.flatMap(source => source.spells.map(spell => spell.name)),
    armor: build.training.armor,
  };
}

describe('an Update that adds a feature which grants features itself', () => {
  test.each(['player', 'GM'] as const)('brings them at any depth, once, as taking the class does (%s)', async viewer => {
    const made = await runes();
    await made.start();
    await made.grant();
    const token = viewer === 'GM' ? made.gm.token : made.owner.token;
    const { after, named: shown } = await made.update(CLASS, ['Outer Rune'], token);
    expect(shown).toEqual(expect.arrayContaining(['Inner Rune', 'Deep Rune', 'Inner Charges']));
    expect(shown).not.toContain('Late Rune');
    expect(after.build.features.map(feature => feature.name).sort()).toEqual(['Deep Rune', 'Inner Rune', 'Outer Rune', 'Rune Charge']);
    expect(after.build.pools.filter(pool => pool.label === 'Inner Charges')).toHaveLength(1);
    // The class held this counter before the feature it is named after.
    expect(named(after.build, 'Outer Rune')[0].poolIds).toEqual(after.build.pools.flatMap(pool => pool.label === 'Outer Runes' ? [pool.id] : []));
    expect(after.build.spellSources.flatMap(source => source.spells.map(spell => spell.name))).toEqual(['Rune Light']);
    expect([after.build.training.armor, await made.offered()]).toEqual([['Heavy'], []]);
    const updated = shape((await made.stored())!.build);

    // The same class taken now, by a save.
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, classes: [], features: [], pools: [], spellSources: [], levels: [], startingClassId: undefined } }).expect(200);
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as UpdateDraft;
    const empty = await made.read();
    const taken = made.levelTo(empty, await made.detail(made.option.id), 2);
    const options = new Map(await Promise.all([made.option, made.outer, made.inner, made.deep].map(async ({ id }) => [id, await made.detail(id)] as const)));
    const { requests } = previewAcquire({ build: taken.build, entity: empty.entity, previous: empty.build }, [{ optionId: made.option.id, classId: ID }], { ticks: {}, choices: {} }, { options, failed: new Set() });
    await made.save({ ...taken, acquire: requests }).expect(200);
    expect(updated).toEqual(shape((await made.stored())!.build));
  });

  test.each(['player', 'GM'] as const)('leaves out one hidden from the campaign, unnamed, and offers it on the feature that grants it once shown (%s)', async viewer => {
    const made = await runes();
    await made.start();
    await made.grant();
    await made.hide(made.inner.id);
    const { after, named: shown, body } = await made.update(CLASS, ['Outer Rune'], viewer === 'GM' ? made.gm.token : made.owner.token);
    expect([shown, JSON.stringify([after, body]).includes('Inner Rune'), JSON.stringify(after).includes('unavailable.')]).toEqual([[], false, false]);
    expect(after.build.features.map(feature => feature.name).sort()).toEqual(['Outer Rune', 'Rune Charge']);
    expect(await made.offered()).toEqual([]);
    await made.hide(made.inner.id, false);
    const ref = `feature:${named(after.build, 'Outer Rune')[0].id}` as const;
    expect(await made.offered()).toEqual([ref]);

    const second = await made.update(ref, ['Inner Rune']);
    expect(second.after.build.features.map(feature => feature.name).sort()).toEqual(['Deep Rune', 'Inner Rune', 'Outer Rune', 'Rune Charge']);
    expect([second.after.build.training.armor, await made.offered()]).toEqual([['Heavy'], []]);
    expect(second.after.build.pools.find(pool => pool.label === 'Inner Charges')?.scaling).toMatchObject({ classId: ID });
  });

  test('takes one already held as it is, and gives one of a later level at that level', async () => {
    const made = await runes();
    await made.edit(made.option.id, { references: [...(await made.detail(made.option.id)).authoring!.references, { relation: 'progression', optionId: made.deep.id, level: 1 }] });
    await made.start();
    const before = named((await made.read()).build, 'Deep Rune');
    expect(before).toHaveLength(1);
    await made.grant();
    const { after } = await made.update(CLASS, ['Outer Rune']);
    expect(named(after.build, 'Deep Rune')).toEqual(before);
    const ref = `feature:${named(after.build, 'Outer Rune')[0].id}` as const;
    const raised = made.levelTo(after, await made.detail(made.option.id), 3);
    await made.save({ ...raised, acquire: [...raised.acquire, { optionId: made.outer.id, featureId: ref.slice(8), keys: [`${made.outer.id}:feature:${made.late.id}`] }] }).expect(200);
    expect(named((await made.read()).build, 'Late Rune')).toHaveLength(1);
  });

  test('does not bring back one deleted by hand under a feature held before, nor take a request for it', async () => {
    const made = await runes();
    await made.start();
    await made.grant();
    await made.update(CLASS, ['Outer Rune']);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.name !== 'Deep Rune') } }).expect(200);
    const extra = await made.create({ kind: 'classFeature', name: 'Extra Rune', description: 'Extra.', level: 1 });
    await made.edit(made.option.id, { references: [...(await made.detail(made.option.id)).authoring!.references, { relation: 'progression', optionId: extra.id, level: 1 }] });
    const { after, named: shown } = await made.update(CLASS, ['Extra Rune']);
    expect([shown, after.build.features.map(feature => feature.name).sort()]).toEqual([[], ['Extra Rune', 'Inner Rune', 'Outer Rune', 'Rune Charge']]);
    const refused = await made.command({ kind: 'refreshOrigin', originRef: CLASS, expected: { build: after.revisions.build },
      acquire: [{ optionId: made.inner.id, classId: ID, keys: [`${made.inner.id}:feature:${made.deep.id}`] }] }).expect(400);
    expect(refused.body.details).toEqual([{ path: 'acquire.0.optionId', message: 'This update does not add this feature.' }]);
    expect((await made.read()).revisions.build).toBe(after.revisions.build);
  });
});

// ─── A feat or option picked inside a feat or option ──────────────────────────

// The pinned records (01b77a4f) with the fields the importer reads.
const LISTS = ['Cleric', 'Druid', 'Wizard'] as const;
type List = typeof LISTS[number];
const initiateSpells = (list: List) => ({ ability: { choose: ['int', 'wis', 'cha'] }, innate: { _: { daily: { 1: [{ choose: `level=1|class=${list}` }] } } },
  known: { _: [{ choose: `level=0|class=${list}`, count: 2 }] } });
const pinned = {
  feats: [
    { name: 'Magic Initiate', source: 'XPHB', page: 201, category: 'O', repeatable: true,
      entries: ['You gain the following benefits.', { type: 'entries', name: 'Level 1 Spell', entries: ['You can also cast the spell using any spell slots you have.'] }],
      additionalSpells: LISTS.map(list => ({ name: `${list} Spells`, ...initiateSpells(list) })),
      _versions: LISTS.map(list => ({ name: `Magic Initiate; ${list}`, source: 'XPHB', additionalSpells: [initiateSpells(list)] })) },
    { name: 'Tough', source: 'XPHB', page: 202, category: 'O', entries: ['Your Hit Point maximum increases by an amount equal to twice your character level.'] },
  ],
  backgrounds: [{ name: 'Acolyte', source: 'XPHB', page: 178, edition: 'one', feats: [{ 'magic initiate; cleric|xphb': true }], entries: ['Serves a temple.'] },
    { name: 'Farmer', source: 'XPHB', page: 181, edition: 'one', feats: [{ 'tough|xphb': true }], entries: ['Grew up close to the land.'] }],
  races: [{ name: 'Human', source: 'XPHB', page: 194, edition: 'one', size: ['M'], speed: 30, feats: [{ anyFromCategory: { category: ['O'], count: 1 } }], entries: ['Versatile.'] }],
  optionalFeatures: [{ name: 'Lessons of the First Ones', source: 'XPHB', page: 156, featureType: ['EI'],
    featProgression: [{ name: 'Origin Feat', category: ['O'], progression: { '*': 1 } }], entries: ['You gain one Origin feat of your choice.'] }],
};

/**
 * Saves what the client's own preview sends for these items, each option answered as given: the preview is read again
 * after each answer, as a pick brings the option it names. `increases`: the player ticks the ability increases too.
 */
const previewTaker = ({ read, save, detail }: Awaited<ReturnType<typeof setup>>, known: ReadonlyMap<number, PcCatalogOptionDetail>, increases = false, removed: string[] = []) =>
  async (change: (build: PcBuild) => PcBuild, items: object[], given: Map<PcCatalogOptionDetail, PcFeatureChoice[]>) => {
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewNodes };
    const sheet = await read();
    const base = { build: change(sheet.build), entity: sheet.entity, previous: sheet.build };
    const choices: Record<string, object> = {};
    const ticks: Record<string, boolean> = {};
    const options = new Map(known);
    const preview = () => previewAcquire(base, items, { ticks, choices }, { options, failed: new Set() });
    for (let step = 0; step < 6; step += 1) {
      // The options it asks for are read, as the app reads them.
      const { needed, nodes } = preview();
      const missing = needed.filter(id => !options.has(id));
      const unanswered = nodes.filter(node => given.has(node.option) && !Object.hasOwn(choices, node.id));
      if (!missing.length && !unanswered.length) break;
      for (const id of missing) options.set(id, await detail(id));
      for (const node of unanswered) {
        choices[node.id] = Object.fromEntries(given.get(node.option)!.map(answer => [answer.key, { picks: answer.selections, dirty: true }]));
      }
    }
    if (increases) preview().nodes.flatMap(node => node.lines).filter(({ line }) => line.kind === 'abilityIncrease').forEach(({ id }) => { ticks[id] = true; });
    const final = preview();
    expect([final.loading, final.invalid]).toEqual([false, false]);
    removed.splice(0, removed.length, ...final.nodes.flatMap(node => node.removes ?? []));
    const response = await save({ expectedRevision: sheet.revisions.build, build: base.build, acquire: final.requests });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    const after = await read();
    // What the preview showed is what the save left.
    expect(after.build.features.map(feature => feature.name)).toEqual(final.build.features.map(feature => feature.name));
    return after;
  };

async function featWorld(records = {
  ...pinned, feats: pinned.feats.filter(row => row.name === 'Tough'), backgrounds: pinned.backgrounds.filter(row => row.name === 'Farmer'),
}) {
  const made = await pinnedWorld(records);
  const { create, option } = made;
  const tough = await option('feat', 'Tough');
  const lessons = await option('optionalFeature', 'Lessons of the First Ones');
  const human = await option('species', 'Human');
  const warlock = await create({ kind: 'class', name: 'Warlock', description: 'Keeps a pact.', metadata: { hitDie: { count: 1, faces: 8 } },
    choices: [{ kind: 'optionalFeature', key: 'invocations', label: 'Invocations', count: 1, level: 2, filter: { families: ['EI'] } }] });
  const options = new Map([tough, lessons, human, warlock].map(entry => [entry.id, entry]));
  const target = (key: string, entry: PcCatalogOptionDetail) => picks(key, [`new-${entry.id}`, entry.name, { catalogId: entry.id }]);
  const nestedKey = (entry: PcCatalogOptionDetail) => entry.choices.find(choice => choice.kind === 'variant' || choice.kind === 'feat')!.key;
  const take = previewTaker(made, options);
  /** Warlock 2, whose one invocation is Lessons of the First Ones with this feat. */
  const lessonsWith = (feat: PcCatalogOptionDetail, answers: [PcCatalogOptionDetail, PcFeatureChoice[]][] = []) => take(
    build => ({ ...build, startingClassId: ID, classes: [{ id: ID, origin: pcBuildOrigin(warlock), level: 2, hitDie: 8 }],
      levels: [1, 2].map(level => ({ level, classId: ID, spells: [] })) }),
    [{ optionId: warlock.id, classId: ID }], new Map([[warlock, [target('invocations', lessons)]], [lessons, [target(nestedKey(lessons), feat)]], ...answers]));
  return { ...made, options, human, tough, lessons, warlock, target, nestedKey, take, lessonsWith };
}

async function initiates() {
  const made = await featWorld(pinned);
  const { option, read, command, createSpell, options, take, target, nestedKey, human } = made;
  const spells = new Map<string, number>();
  for (const list of LISTS) {
    for (const [name, level] of [[`${list} Spark`, 0], [`${list} Light`, 0], [`${list} Ward`, 1]] as const) {
      spells.set(name, await createSpell(name, false, level, false, 'XPHB', [list]));
    }
  }
  const initiate = await option('feat', 'Magic Initiate');
  const acolyte = await option('background', 'Acolyte');
  const lists = Object.fromEntries(await Promise.all(LISTS.map(async list => [list, await option('feat', `Magic Initiate – ${list}`)]))) as Record<List, PcCatalogOptionDetail>;
  for (const entry of [initiate, acolyte, ...Object.values(lists)]) options.set(entry.id, entry);
  /** What a player answers to one list's Magic Initiate. */
  const listAnswers = (list: List, ability: [string, string]) => [picks('spellcasting-ability', ability),
    picks('spells-1-known-_-1', ...['Spark', 'Light'].map((name, at) => [`new-${at}`, `${list} ${name}`, { spellId: spells.get(`${list} ${name}`) }] as [string, string, object])),
    picks('spells-1-innate-_-daily-1-1', ['new-0', `${list} Ward`, { spellId: spells.get(`${list} Ward`) }])];
  const source = (sheet: PcSheet, list: List) => sheet.build.spellSources.find(entry => entry.origin.catalogId === lists[list].id);
  const free = (sheet: PcSheet, list: List) => {
    const row = source(sheet, list)?.spells.find(spell => spell.level === 1);
    return sheet.calculated.pools.find(pool => pool.id === row?.freeUsePoolId)?.current;
  };
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const cast = async (list: List) => {
    const sheet = await read();
    const { id: sourceId, spells: rows } = source(sheet, list)!;
    const row = rows.find(spell => spell.level === 1)!;
    await command({ kind: 'cast', spellId: row.id, sourceId, expected: expected(sheet), payment: { kind: 'freeUse', poolId: row.freeUsePoolId } }).expect(200);
    return read();
  };
  const rest = async () => {
    await command({ kind: 'rest', expected: expected(await read()), rest: { kind: 'long', completed: true } }).expect(200);
    return read();
  };
  /** Acolyte's Cleric and a Versatile Human's own Magic Initiate, answered at Origin in one save. */
  const origin = (list: List = 'Druid') => take(
    build => ({ ...build, background: pcBuildOrigin(acolyte), species: pcBuildOrigin(human) }), [{ optionId: acolyte.id }, { optionId: human.id }],
    new Map([
      [human, [target(human.choices.find(choice => choice.kind === 'feat')!.key, initiate)]], [initiate, [target(nestedKey(initiate), lists[list])]],
      [lists.Cleric, listAnswers('Cleric', ['wis', 'Wisdom'])], [lists[list], listAnswers(list, ['int', 'Intelligence'])],
    ]));
  return { ...made, acolyte, initiate, lists, listAnswers, source, free, cast, rest, origin };
}
type PreviewNodes = (...args: Parameters<PreviewAcquire>) => ReturnType<PreviewAcquire> & { invalid: boolean; build: PcBuild; needed: number[]; nodes: { id: string; option: PcCatalogOptionDetail; removes?: string[]; lines: { id: string; line: { kind: string } }[] }[] };
/** Each feature with the name of the one it was picked in. */
const tree = ({ build }: PcSheet) => gainedFeatures(build).map(({ name, from }) => [name, build.features.find(entry => `feature:${entry.id}` === from?.ref)?.name ?? from?.ref]);

describe('Magic Initiate taken twice', () => {
  test('two lists are two features with their own spells, ability and free use, and removing one leaves the other\'s spent use', async () => {
    const { origin, source, free, cast, rest, unchanged, save, initiate, read } = await initiates();
    const taken = await origin();
    expect(tree(taken)).toEqual([['Magic Initiate – Cleric', undefined], ['Magic Initiate', 'species'], ['Magic Initiate – Druid', 'Magic Initiate']]);
    expect((['Cleric', 'Druid'] as const).map(list => [source(taken, list)?.ability, source(taken, list)?.spells.map(spell => spell.name), free(taken, list)])).toEqual([
      ['wis', ['Cleric Spark', 'Cleric Light', 'Cleric Ward'], 1], ['int', ['Druid Spark', 'Druid Light', 'Druid Ward'], 1]]);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);

    expect([free(await cast('Druid'), 'Druid'), free(await read(), 'Cleric')]).toEqual([0, 1]);
    const rested = await rest();
    expect([free(rested, 'Druid'), free(rested, 'Cleric')]).toEqual([1, 1]);
    const spent = await cast('Cleric');
    const without = withoutFeature(spent.build, spent.build.features.find(feature => feature.source.catalogId === initiate.id)!.id);
    await save({ expectedRevision: spent.revisions.build, build: without }).expect(200);
    const left = await read();
    expect(tree(left)).toEqual([['Magic Initiate – Cleric', undefined]]);
    expect([source(left, 'Druid'), free(left, 'Cleric')]).toEqual([undefined, 0]);
  });

  test('a changed list swaps the child, its spells and its free use, and leaves the other copy; an update changes nothing', async () => {
    const { origin, source, free, cast, take, initiate, lists, listAnswers, target, nestedKey, command, read } = await initiates();
    await origin();
    const spent = await cast('Cleric');
    const parent = named(spent.build, 'Magic Initiate')[0];
    const answer = target(nestedKey(initiate), lists.Wizard);
    const changed = await take(build => withAnswer(build, parent.id, [answer]), [{ optionId: initiate.id, featureId: parent.id, editing: true }],
      new Map([[initiate, [answer]], [lists.Wizard, listAnswers('Wizard', ['cha', 'Charisma'])]]));
    expect(tree(changed)).toEqual([['Magic Initiate – Cleric', undefined], ['Magic Initiate', 'species'], ['Magic Initiate – Wizard', 'Magic Initiate']]);
    expect([source(changed, 'Druid'), source(changed, 'Wizard')?.ability, free(changed, 'Wizard'), free(changed, 'Cleric')]).toEqual([undefined, 'cha', 1, 0]);

    for (const feature of changed.build.features) {
      await command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: (await read()).revisions.build } }).expect(200);
    }
    const updated = await read();
    expect(tree(updated)).toEqual(tree(changed));
    expect([updated.build.spellSources, free(updated, 'Cleric')]).toEqual([changed.build.spellSources, 0]);
  });

  // The Human's own pick names the list Acolyte prints. Either origin can be read first, in one save or in two.
  test.each(['in one save', 'in two saves'])('a Human picking Acolyte\'s own feat before the background has a copy of each source, %s, and each goes with its source', async order => {
    const { take, acolyte, human, target, lists, listAnswers, source, unchanged, save, detail, read, command } = await initiates();
    const given = new Map([[human, [target(human.choices.find(choice => choice.kind === 'feat')!.key, lists.Cleric)]],
      [lists.Cleric, listAnswers('Cleric', ['wis', 'Wisdom'])]]);
    const species = (build: PcBuild) => ({ ...build, species: pcBuildOrigin(human) });
    const background = (build: PcBuild) => ({ ...build, background: pcBuildOrigin(acolyte) });
    if (order === 'in two saves') await take(species, [{ optionId: human.id }], given);
    const taken = order === 'in two saves' ? await take(background, [{ optionId: acolyte.id }], given)
      : await take(build => background(species(build)), [{ optionId: human.id }, { optionId: acolyte.id }], given);
    expect(tree(taken)).toEqual([['Magic Initiate – Cleric', 'species'], ['Magic Initiate – Cleric', undefined]]);
    expect(taken.build.spellSources.filter(entry => entry.origin.catalogId === lists.Cleric.id).map(entry => entry.spells.length)).toEqual([3, 3]);
    expect(source(taken, 'Cleric')).toBeDefined();
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
    const known = new Map([acolyte, human, await detail(lists.Cleric.id)].map(entry => [entry.id, entry]));
    for (const [change, left] of [[{ kind: 'background' }, 'species'], [{ kind: 'species' }, undefined]] as const) {
      const sheet = await read();
      const plan = resolveChangePlan(sheet, change, known);
      expect(tree({ ...sheet, build: plan.build })).toEqual([['Magic Initiate – Cleric', left]]);
    }
    // A character saved without the background's copy keeps the one it has on Update, and is offered the missing one.
    let sheet = await read();
    const own = sheet.build.features.find(feature => feature.source.catalogId === lists.Cleric.id && !feature.from)!;
    await save({ expectedRevision: sheet.revisions.build, build: withoutFeature(sheet.build, own.id) }).expect(200);
    await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: (await read()).revisions.build } }).expect(200);
    sheet = await read();
    expect(tree(sheet)).toEqual([['Magic Initiate – Cleric', 'species']]);
    expect(resolveAcquirePlan(acolyte, { build: sheet.build, entity: sheet.entity, characterLevel: 1 }).lines
      .filter(line => line.kind === 'feature' && !line.alreadyPresent).map(line => line.label)).toEqual(['Magic Initiate – Cleric']);
  });

  test.each(['in one save', 'species first', 'background first'])('Tough from a Human and a Farmer is one feat, as it cannot be taken twice, %s', async order => {
    const { take, option, human, tough, target, unchanged, read } = await featWorld();
    const farmer = await option('background', 'Farmer');
    const given = new Map([[human, [target(human.choices.find(choice => choice.kind === 'feat')!.key, tough)]]]);
    const species = (build: PcBuild) => ({ ...build, species: pcBuildOrigin(human) });
    const background = (build: PcBuild) => ({ ...build, background: pcBuildOrigin(farmer) });
    const steps: [(build: PcBuild) => PcBuild, { optionId: number }[]][] = order === 'in one save' ? [[build => background(species(build)), [{ optionId: farmer.id }, { optionId: human.id }]]]
      : [[species, [{ optionId: human.id }]], [background, [{ optionId: farmer.id }]]];
    if (order === 'background first') steps.reverse();
    for (const [change, items] of steps) await take(change, items, given);
    const taken = await read();
    expect(named(taken.build, 'Tough')).toHaveLength(1);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
  });

  // Cover both directions of transfer and removal of a non-owner, plus the custom override.
  test.each([
    ['in one save', 'another background'], ['species first', 'another species'], ['background first', 'another background'],
    ['background first', 'another species'], ['background first', 'Another feat'],
  ] as const)(
    'the one Tough of a Human and a Farmer, taken %s, stays with the origin that still gives it after %s', async (order, leave) => {
      const { take, option, create, human, tough, target, save, read, warlock, levelTo } = await featWorld();
      const farmer = await option('background', 'Farmer');
      const pick = human.choices.find(choice => choice.kind === 'feat')!.key;
      const given = new Map([[human, [target(pick, tough)]]]);
      const blank = await read();
      const levelled = levelTo(blank, warlock, 1);
      await save({ expectedRevision: blank.revisions.build, build: levelled.build }).expect(200);
      const steps: [(build: PcBuild) => PcBuild, { optionId: number }][] = [
        [build => ({ ...build, species: pcBuildOrigin(human) }), { optionId: human.id }], [build => ({ ...build, background: pcBuildOrigin(farmer) }), { optionId: farmer.id }]];
      if (order === 'background first') steps.reverse();
      if (order === 'in one save') await take(build => steps.reduce((next, [change]) => change(next), build), steps.map(([, item]) => item), given);
      else for (const [change, item] of steps) await take(change, [item], given);
      const before = await read();
      const [held] = named(before.build, 'Tough');
      const maximum = before.entity.hp;
      expect(before.build.hpCredit).toBe(2);

      const kind = leave === 'another species' ? 'species' : 'background';
      let shown: unknown[] = [];
      if (leave === 'Another feat') {
        const brave = await create({ kind: 'feat', name: 'Brave', description: 'Stands firm.' });
        const id = 'feature-brave' as PcFeature['id'];
        await save({ expectedRevision: before.revisions.build, build: { ...before.build, background: { ...before.build.background!, custom: { feat: id } },
          features: [...before.build.features, { id, name: 'Brave', source: { name: 'Brave', catalogId: brave.id }, category: 'feat', choices: [], paragraphs: [] }] } }).expect(200);
      } else {
        const to = await create({ kind, name: 'Drifter', description: 'Comes and goes.' });
        const plan = resolveChangePlan(before, { kind, to: { name: to.name, catalogId: to.id } }, new Map([human, farmer, tough, to].map(entry => [entry.id, entry])));
        shown = [named(plan.build, 'Tough').map(feature => feature.id), plan.removes.filter(row => row.label === 'Tough'), plan.keeps.filter(row => row.what === 'feature').map(row => row.label)];
        await save({ expectedRevision: before.revisions.build, build: plan.build, acquire: [{ optionId: to.id, keys: [] }] }).expect(200);
      }
      // The plan names it under Keeps when its own origin goes.
      expect(shown).toEqual(leave === 'Another feat' ? [] : [[held.id], [], (held.from?.ref ?? 'background') === kind ? ['Tough'] : []]);

      const after = await read();
      const species = leave !== 'another species';
      expect(named(after.build, 'Tough')).toEqual([expect.objectContaining({ id: held.id, choices: held.choices, paragraphs: held.paragraphs })]);
      expect(named(after.build, 'Tough')[0].from).toEqual(species ? { ref: 'species', choice: pick } : undefined);
      expect(named(after.build, 'Tough')[0].source.applied?.filter(mark => mark.startsWith('award.')) ?? []).toEqual(species ? [] : ['award.background']);
      expect(after.build.species?.choices?.flatMap(answer => answer.selections.map(entry => entry.catalogId))).toEqual(species ? [tough.id] : []);
      expect([after.entity.hp, after.build.hpCredit]).toEqual([maximum, 2]);
      // The last origin that gives it takes it along.
      const last = resolveChangePlan(after, { kind: species ? 'species' : 'background' }, new Map([human, farmer, tough].map(entry => [entry.id, entry])));
      expect(named(last.build, 'Tough')).toEqual([]);
    });

  test("a Farmer's Tough held for Lessons of the First Ones stays when Undo takes the Warlock levels", async () => {
    const { lessonsWith, take, option, tough, human, warlock, lessons, save, read } = await featWorld();
    const farmer = await option('background', 'Farmer');
    await lessonsWith(tough);
    await take(build => ({ ...build, background: pcBuildOrigin(farmer) }), [{ optionId: farmer.id }], new Map());
    const before = await read();
    const [held] = named(before.build, 'Tough');
    const plan = resolveChangePlan(before, { kind: 'removeLevels', fromLevel: 2 }, new Map([farmer, tough, human, warlock, lessons].map(entry => [entry.id, entry])));
    await save({ expectedRevision: before.revisions.build, build: plan.build }).expect(200);
    const after = await read();
    expect([named(after.build, 'Lessons of the First Ones'), named(after.build, 'Tough').map(({ id, from, source, acquiredAtLevel }) => [id, from, source.applied?.filter(mark => mark.startsWith('award.')), acquiredAtLevel])])
      .toEqual([[], [[held.id, undefined, ['award.background'], undefined]]]);
  });

  // PHB p165: a feat is taken once unless its text says otherwise. The Human and the Lessons each keep their own answer.
  const twoPicks = async (order: 'species first' | 'Lessons first') => {
    const world = await featWorld();
    const { take, lessonsWith, human, tough, target, read } = world;
    const pick = human.choices.find(choice => choice.kind === 'feat')!.key;
    const species = () => take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }], new Map([[human, [target(pick, tough)]]]));
    if (order === 'species first') await species();
    await lessonsWith(tough);
    if (order === 'Lessons first') await species();
    return { ...world, pick, sheet: await read() };
  };
  const answers = (sheet: PcSheet) => [sheet.build.species, ...named(sheet.build, 'Lessons of the First Ones')]
    .flatMap(owner => owner?.choices?.flatMap(answer => answer.selections.map(entry => entry.label)) ?? []);

  test.each(['species first', 'Lessons first'] as const)('Tough picked for a Human and for Lessons of the First Ones is one feat, %s', async order => {
    const { sheet, unchanged, human, lessons, tough } = await twoPicks(order);
    expect([named(sheet.build, 'Tough').length, answers(sheet), sheet.build.hpCredit]).toEqual([1, ['Tough', 'Tough'], 4]);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
    // Neither origin offers it again.
    for (const [owner, held] of [[human, sheet.build.species], [lessons, named(sheet.build, lessons.name)[0]]] as const) {
      expect(resolveAcquirePlan(owner, { build: sheet.build, entity: sheet.entity, characterLevel: 2, selections: held?.choices, options: new Map([[tough.id, tough]]) }).lines
        .filter(line => line.kind === 'feature').map(line => [line.label, line.alreadyPresent])).toContainEqual(['Tough', true]);
    }
  });

  // Keep Undo in both ownership states, and exercise each other way of losing the original grant.
  test.each([
    ['species first', 'another species'], ['species first', 'Undo'], ['Lessons first', 'Undo'],
    ['Lessons first', 'another feat in Lessons'], ['Lessons first', 'Lessons removed'],
  ] as const)(
    'the one Tough of a Human and Lessons of the First Ones, %s, stays with the one that still names it after %s', async (order, leave) => {
      const { sheet: before, pick, take, create, save, read, options, lessons, nestedKey, target, undo } = await twoPicks(order);
      const [held] = named(before.build, 'Tough');
      const parent = named(before.build, 'Lessons of the First Ones')[0];
      const known = new Map(options);
      let removes: string[] = [];
      if (leave === 'another species') {
        const to = await create({ kind: 'species', name: 'Drifter', description: 'Comes and goes.' });
        const plan = resolveChangePlan(before, { kind: 'species', to: { name: to.name, catalogId: to.id } }, known.set(to.id, to));
        removes = plan.removes.map(row => row.label);
        await save({ expectedRevision: before.revisions.build, build: plan.build, acquire: [{ optionId: to.id, keys: [] }] }).expect(200);
      } else if (leave === 'Undo') await undo(2, [...known.values()]);
      else if (leave === 'Lessons removed') {
        await save({ expectedRevision: before.revisions.build, build: withoutFeature(before.build, parent.id, known) }).expect(200);
      } else {
        const alert = await create({ kind: 'feat', name: 'Alert', description: 'Always ready.', families: ['O'] });
        const answer = target(nestedKey(lessons), alert);
        await take(build => withAnswer(build, parent.id, [answer]), [{ optionId: lessons.id, featureId: parent.id, editing: true }], new Map([[lessons, [answer]]]));
      }
      expect(removes).not.toContain('Tough');
      const after = await read();
      expect(named(after.build, 'Tough').map(({ id, from }) => [id, from])).toEqual([[held.id,
        leave === 'another species' ? { ref: `feature:${parent.id}`, choice: nestedKey(lessons) } : { ref: 'species', choice: pick }]]);
      expect(after.build.hpCredit).toBe(leave === 'Undo' ? 2 : 4);
      expect(after.entity.hp).toBe(before.entity.hp - (leave === 'Undo' ? 2 : 0));
    });

  test("Undo of Lessons gives the Farmer no second Tough beside the Human's", async () => {
    const { take, lessonsWith, option, human, tough, target, undo, options } = await featWorld();
    const farmer = await option('background', 'Farmer');
    await lessonsWith(tough);
    await take(build => ({ ...build, background: pcBuildOrigin(farmer) }), [{ optionId: farmer.id }], new Map());
    await take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }],
      new Map([[human, [target(human.choices.find(choice => choice.kind === 'feat')!.key, tough)]]]));
    const undone = await undo(2, [...options.values(), farmer]);
    expect([named(undone.build, 'Tough').length, undone.entity.hp, undone.build.hpCredit]).toEqual([1, 22, 2]);
  });

  // The GM hides an origin the character uses. The player's plan reads their own sheet and only what they may see.
  const hiddenHeir = async (first: 'species' | 'background', backgroundName: 'Farmer' | 'Drifter', hidden: 'species' | 'background') => {
    const world = await featWorld();
    const { take, option, create, detail, human, tough, warlock, target, read, save, levelTo, hide } = world;
    if (backgroundName === 'Drifter') await create({ kind: 'background', name: 'Drifter', description: 'Comes and goes.' });
    const background = await option('background', backgroundName);
    const pick = human.choices.find(choice => choice.kind === 'feat')!.key;
    const blank = await read();
    await save({ expectedRevision: blank.revisions.build, build: levelTo(blank, warlock, 1).build }).expect(200);
    const steps: [(build: PcBuild) => PcBuild, { optionId: number }][] = [
      [build => ({ ...build, species: pcBuildOrigin(human) }), { optionId: human.id }], [build => ({ ...build, background: pcBuildOrigin(background) }), { optionId: background.id }]];
    if (first === 'background') steps.reverse();
    for (const [change, item] of steps) await take(change, [item], new Map([[human, [target(pick, tough)]]]));
    const held = await read();
    await hide((hidden === 'species' ? human : background).id);
    const visible = await Promise.all([hidden === 'species' ? background : human, tough, warlock].map(entry => detail(entry.id)));
    return { ...world, pick, background, held, tough: named(held.build, 'Tough')[0], known: new Map(visible.map(entry => [entry.id, entry])) };
  };
  const rows = (plan: ReturnType<typeof resolveChangePlan>) => [plan.removes, plan.keeps, plan.pending].map(list => list.some(row => row.what === 'feature' && row.label === 'Tough'));
  const ownerOf = ({ from, source }: PcFeature) => from?.ref ?? source.applied?.find(mark => mark.startsWith('award.'));

  test("a player clearing the background keeps Tough for a hidden Human's own visible answer", async () => {
    const { known, tough, pick, read, save, owner } = await hiddenHeir('background', 'Farmer', 'species');
    const sheet = await read();
    expect(sheet.build.species?.catalogId).toBeUndefined();
    const plan = resolveChangePlan(sheet, { kind: 'background' }, known);
    expect(rows(plan)).toEqual([false, true, false]);
    await save({ expectedRevision: sheet.revisions.build, build: plan.build }, owner.token).expect(200);
    const after = await read();
    expect(named(after.build, 'Tough')).toEqual([expect.objectContaining({ id: tough.id, from: { ref: 'species', choice: pick } })]);
    expect([after.entity.hp, after.build.hpCredit]).toEqual([22, 2]);
  });

  test.each([['Farmer', 'stays'], ['Drifter', 'goes']] as const)('a player clearing the Human beside a hidden %s is told that Tough is checked on save, where it %s', async (name, result) => {
    const { known, tough, background, read, save, owner, gm } = await hiddenHeir('species', name, 'background');
    const sheet = await read();
    const plan = resolveChangePlan(sheet, { kind: 'species' }, known);
    expect(rows(plan)).toEqual([false, false, true]);
    const response = await save({ expectedRevision: sheet.revisions.build, build: plan.build }, owner.token).expect(200);
    const after = await read();
    const kept = result === 'stays';
    expect(named(after.build, 'Tough').map(({ id }) => id)).toEqual(kept ? [tough.id] : []);
    expect([after.entity.hp, after.build.hpCredit ?? 0]).toEqual(kept ? [22, 2] : [20, 0]);
    // Only the GM reads which origin gives it now.
    expect(named((await read(gm.token)).build, 'Tough').map(ownerOf)).toEqual(kept ? ['award.background'] : []);
    for (const answer of [response.body, after]) {
      expect(JSON.stringify(answer)).not.toContain('award.background');
      expect(JSON.stringify(answer)).not.toContain(`"catalogId":${background.id},`);
    }
    // Nothing in what the player sends back changes it.
    await save({ expectedRevision: after.revisions.build, build: after.build }, owner.token).expect(200);
    expect(named((await read(gm.token)).build, 'Tough').map(ownerOf)).toEqual(kept ? ['award.background'] : []);
  });

  test('the GM reads the same change as the feat kept for the background', async () => {
    const { known, background, tough, read, save, gm } = await hiddenHeir('species', 'Farmer', 'background');
    const sheet = await read(gm.token);
    const plan = resolveChangePlan(sheet, { kind: 'species' }, known.set(background.id, background));
    expect(rows(plan)).toEqual([false, true, false]);
    await save({ expectedRevision: sheet.revisions.build, build: plan.build }).expect(200);
    expect(named((await read(gm.token)).build, 'Tough')).toEqual([expect.objectContaining({ id: tough.id })]);
  });

  test("a player removing Lessons of the First Ones leaves its Tough for the save to check beside a hidden Farmer", async () => {
    const { lessonsWith, take, option, tough, lessons, warlock, hide, read, save, owner, gm } = await featWorld();
    const farmer = await option('background', 'Farmer');
    await lessonsWith(tough);
    await take(build => ({ ...build, background: pcBuildOrigin(farmer) }), [{ optionId: farmer.id }], new Map());
    await hide(farmer.id);
    const sheet = await read();
    const parent = named(sheet.build, 'Lessons of the First Ones')[0];
    const build = withoutFeature(sheet.build, parent.id, new Map([tough, lessons, warlock].map(entry => [entry.id, entry])), sheet.catalogStates);
    await save({ expectedRevision: sheet.revisions.build, build }, owner.token).expect(200);
    expect(named((await read(gm.token)).build, 'Tough').map(ownerOf)).toEqual(['award.background']);
    expect((await read()).entity.hp).toBe(sheet.entity.hp);
  });

  test.each(['species first', 'Lessons first'] as const)('Tough deleted by hand opens the pick of the Human and of Lessons of the First Ones, taken %s, and does not come back', async order => {
    const { sheet, human, lessons, pick, nestedKey, take, create, save, read, options, unchanged, undo } = await twoPicks(order);
    const [held] = named(sheet.build, 'Tough');
    await save({ expectedRevision: sheet.revisions.build, build: withoutFeature(sheet.build, held.id, options) }).expect(200);
    const after = await read();
    expect([named(after.build, 'Tough'), answers(after), after.build.hpCredit ?? 0]).toEqual([[], [], 0]);
    // Both questions are asked again, with nothing offered beside them.
    for (const [owner, key] of [[human, pick], [lessons, nestedKey(lessons)]] as const) {
      const { lines } = resolveAcquirePlan(owner, { build: after.build, entity: after.entity, characterLevel: 2, options });
      expect(lines.filter(line => !line.alreadyPresent && line.kind === 'feature').map(line => line.key)).toEqual([`${owner.id}:feature:choice.${key}`]);
    }
    const alone = await unchanged();
    expect(alone.after.build).toEqual(alone.before.build);
    await undo(2, [...options.values()]);
    expect(named((await read()).build, 'Tough')).toEqual([]);
    const alert = await create({ kind: 'feat', name: 'Alert', description: 'Always ready.', families: ['O'] });
    const answered = await take(build => build, [{ optionId: human.id }], new Map([[human, [picks(pick, [`new-${alert.id}`, 'Alert', { catalogId: alert.id }])]]]));
    expect(gainedFeatures(answered.build).map(feature => feature.name)).toEqual(['Alert']);
  });

  test('a Human picking a Tough the player added by hand has one, which stays when the Human goes', async () => {
    const { take, human, tough, target, options, read, change, saved } = await featWorld();
    const [own] = named((await saved([{ optionId: tough.id, keys: [`${tough.id}:feature:${tough.id}`] }])).build, 'Tough');
    const key = human.choices.find(choice => choice.kind === 'feat')!.key;
    const picked = await take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }], new Map([[human, [target(key, tough)]]]));
    expect([named(picked.build, 'Tough'), answers(picked)]).toEqual([[own], ['Tough']]);
    await change({ kind: 'species' }, [...options.values()]);
    expect(named((await read()).build, 'Tough')).toEqual([own]);
  });

  test('one of two copies of a feat deleted by hand leaves the pick of the other', async () => {
    const { lists, target, human, take, listAnswers, save, read, acolyte } = await initiates();
    const key = human.choices.find(choice => choice.kind === 'feat')!.key;
    const taken = await take(build => ({ ...build, background: pcBuildOrigin(acolyte), species: pcBuildOrigin(human) }), [{ optionId: acolyte.id }, { optionId: human.id }],
      new Map([[human, [target(key, lists.Cleric)]], [lists.Cleric, listAnswers('Cleric', ['wis', 'Wisdom'])]]));
    const printed = taken.build.features.find(feature => feature.source.catalogId === lists.Cleric.id && !feature.from)!;
    await save({ expectedRevision: taken.revisions.build, build: withoutFeature(taken.build, printed.id) }).expect(200);
    const after = await read();
    expect([tree(after), after.build.species?.choices]).toEqual([[['Magic Initiate – Cleric', 'species']], taken.build.species?.choices]);
  });

  // Eldritch Adept picks Lessons of the First Ones, which picks Tough: the answer changed is two steps above the shared feat.
  const adept = async (viewer: 'GM' | 'player') => {
    const world = await featWorld();
    const { create, detail, options, read, save, owner, gm, saved, lessons, tough, target, nestedKey } = world;
    const feat = await detail((await create({ kind: 'feat', name: 'Eldritch Adept', description: 'You learn one invocation.',
      choices: [{ kind: 'optionalFeature', key: 'invocation', label: 'Invocation', count: 1, filter: { families: ['EI'] } }] })).id);
    const sight = await detail((await create({ kind: 'optionalFeature', name: "Devil's Sight", description: 'You see in darkness.', families: ['EI'] })).id);
    for (const entry of [feat, sight]) options.set(entry.id, entry);
    const token = viewer === 'GM' ? gm.token : owner.token;
    const take = previewTaker({ ...world, read: () => read(token), save: body => save(body, token) }, options);
    const taken = await saved([{ optionId: feat.id, keys: [`${feat.id}:feature:${feat.id}`] }]);
    const parent = named(taken.build, feat.name)[0];
    const withLessons = () => take(build => build, [{ optionId: feat.id, featureId: parent.id }],
      new Map([[feat, [target('invocation', lessons)]], [lessons, [target(nestedKey(lessons), tough)]]]));
    const change = () => {
      const answer = target('invocation', sight);
      return take(build => withAnswer(build, parent.id, [answer]), [{ optionId: feat.id, featureId: parent.id, editing: true }], new Map([[feat, [answer]]]));
    };
    return { ...world, take, withLessons, change };
  };

  // Each role sees both origins and both acquisition orders.
  test.each([
    ['GM', 'Human', 'before'], ['GM', 'Farmer', 'after'], ['player', 'Human', 'after'], ['player', 'Farmer', 'before'],
  ] as const)(
    'a %s changing the pick two steps above Tough leaves it to the %s taken %s it', async (viewer, other, order) => {
      const { take, withLessons, change, option, human, tough, target, read, gm, unchanged } = await adept(viewer);
      const farmer = await option('background', 'Farmer');
      const pick = human.choices.find(choice => choice.kind === 'feat')!.key;
      const origin = () => other === 'Human' ? take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }], new Map([[human, [target(pick, tough)]]]))
        : take(build => ({ ...build, background: pcBuildOrigin(farmer) }), [{ optionId: farmer.id }], new Map());
      for (const step of order === 'before' ? [origin, withLessons] : [withLessons, origin]) await step();
      const before = await read();
      const [held] = named(before.build, 'Tough');
      const after = await change();
      expect(named(after.build, 'Lessons of the First Ones')).toEqual([]);
      expect(named((await read(gm.token)).build, 'Tough').map(feature => [feature.id, ownerOf(feature)])).toEqual([[held.id, other === 'Human' ? 'species' : 'award.background']]);
      expect(after.build.species?.choices).toEqual(before.build.species?.choices);
      expect([after.entity.hp, after.build.hpCredit]).toEqual([before.entity.hp, before.build.hpCredit]);
      const again = await unchanged();
      expect(again.after.build).toEqual(again.before.build);
    });

  test.each(['nothing', 'another feat'] as const)('a player clearing the hidden Farmer that gave Tough reads it as checked on save, and it goes, with %s hidden too', async also => {
    const { take, option, create, detail, tough, lessons, warlock, human, hide, read, save, owner, gm, levelTo } = await featWorld();
    const farmer = await option('background', 'Farmer');
    const blank = await read();
    await save({ expectedRevision: blank.revisions.build, build: levelTo(blank, warlock, 1).build }).expect(200);
    await take(build => ({ ...build, background: pcBuildOrigin(farmer) }), [{ optionId: farmer.id }], new Map());
    const other = await create({ kind: 'feat', name: 'Quiet', description: 'Unheard.' });
    const sheet0 = await read();
    await save({ expectedRevision: sheet0.revisions.build, build: sheet0.build, acquire: [{ optionId: other.id, keys: [`${other.id}:feature:${other.id}`] }] }).expect(200);
    await hide(farmer.id);
    if (also !== 'nothing') await hide(other.id);
    const sheet = await read();
    const known = new Map((await Promise.all([tough, lessons, warlock, human].map(entry => detail(entry.id)))).map(entry => [entry.id, entry]));
    const plan = resolveChangePlan(sheet, { kind: 'background' }, known);
    expect(rows(plan)).toEqual([false, false, true]);
    expect(plan.pending).toContainEqual({ what: 'feature', id: named(sheet.build, 'Tough')[0].id, label: 'Tough' });
    await save({ expectedRevision: sheet.revisions.build, build: plan.build }, owner.token).expect(200);
    const after = await read(gm.token);
    expect([named(after.build, 'Tough'), after.entity.hp, after.build.hpCredit ?? 0]).toEqual([[], 20, 0]);
    expect(named(after.build, 'Quiet')).toHaveLength(1);
  });

  test('a player clearing the hidden Farmer that gave Tough keeps it for the Human whose pick they see', async () => {
    const { known, tough, pick, read, save, owner, gm } = await hiddenHeir('background', 'Farmer', 'background');
    const sheet = await read();
    const plan = resolveChangePlan(sheet, { kind: 'background' }, known);
    expect(rows(plan).slice(0, 1).concat(rows(plan)[2])).toEqual([false, false]);
    await save({ expectedRevision: sheet.revisions.build, build: plan.build }, owner.token).expect(200);
    expect(named((await read(gm.token)).build, 'Tough').map(({ id, from }) => [id, from])).toEqual([[tough.id, { ref: 'species', choice: pick }]]);
  });

  test("a player replacing a hidden Farmer by a background that prints Tough too keeps one, the new background's", async () => {
    const { known, tough, create, detail, read, save, take, owner, gm, option, hide, warlock, levelTo } = { ...await featWorld(), known: new Map<number, PcCatalogOptionDetail>() };
    const farmer = await option('background', 'Farmer');
    const blank = await read();
    await save({ expectedRevision: blank.revisions.build, build: levelTo(blank, warlock, 1).build }).expect(200);
    await take(build => ({ ...build, background: pcBuildOrigin(farmer) }), [{ optionId: farmer.id }], new Map());
    await hide(farmer.id);
    const rancher = await detail((await create({ kind: 'background', name: 'Rancher', description: 'Herds.', references: [{ relation: 'grant', optionId: tough.id }] })).id);
    for (const entry of [tough, warlock, rancher]) known.set(entry.id, entry);
    const sheet = await read();
    const plan = resolveChangePlan(sheet, { kind: 'background', to: { name: rancher.name, catalogId: rancher.id } }, known);
    const { lines } = resolveAcquirePlan(rancher, { build: plan.pending.reduce((build, row) => withoutFeature(build, row.id as PcFeature['id']), plan.build), entity: sheet.entity, characterLevel: 1 });
    await save({ expectedRevision: sheet.revisions.build, build: plan.build,
      acquire: [{ optionId: rancher.id, keys: lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key) }] }, owner.token).expect(200);
    const after = await read(gm.token);
    expect([named(after.build, 'Tough').map(ownerOf), after.entity.hp, after.build.hpCredit]).toEqual([['award.background'], 22, 2]);
  });

  test("clearing the Human whose Tough it was leaves the background's own answer that Another feat stands in for", async () => {
    const { take, create, detail, options, human, tough, target, read, save, change } = await featWorld();
    const chooser = await detail((await create({ kind: 'background', name: 'Wanderer', description: 'Walks.',
      choices: [{ kind: 'feat', key: 'boon', label: 'Boon', count: 1, filter: { families: ['O'] } }] })).id);
    options.set(chooser.id, chooser);
    const brave = await create({ kind: 'feat', name: 'Brave', description: 'Stands firm.' });
    await take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }], new Map([[human, [target(human.choices.find(choice => choice.kind === 'feat')!.key, tough)]]]));
    const both = await take(build => ({ ...build, background: pcBuildOrigin(chooser) }), [{ optionId: chooser.id }], new Map([[chooser, [target('boon', tough)]]]));
    const id = 'feature-brave' as PcFeature['id'];
    await save({ expectedRevision: both.revisions.build, build: { ...both.build, background: { ...both.build.background!, custom: { feat: id } },
      features: [...both.build.features, { id, name: 'Brave', source: { name: 'Brave', catalogId: brave.id }, category: 'feat', choices: [], paragraphs: [] }] } }).expect(200);
    await change({ kind: 'species' }, [...options.values()]);
    const after = await read();
    expect([named(after.build, 'Tough'), after.build.background?.choices]).toEqual([[], both.build.background?.choices]);
  });

  /** The background's Another feat set to Tough, as Origin's Customize sends it. */
  const anotherTough = async ({ read, save, tough }: Awaited<ReturnType<typeof featWorld>>) => {
    const sheet = await read();
    const id = 'feature-another' as PcFeature['id'];
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: { ...sheet.build.background ?? { name: 'Sailor', choices: [] }, custom: { feat: id } },
      features: [...sheet.build.features, { id, name: 'Tough', source: { name: 'Tough', catalogId: tough.id }, category: 'feat', choices: [], paragraphs: [] }] } }).expect(200);
    return read();
  };
  test.each((['Human first', 'Another feat first'] as const).flatMap(order => (['species', 'background'] as const).map(leave => [order, leave] as const)))(
    "Tough as a Human's pick and as Another feat is one feat, %s, and stays when the %s goes", async (order, leave) => {
      const world = await featWorld();
      const { take, human, tough, target, options, read, change, unchanged } = world;
      const pick = human.choices.find(choice => choice.kind === 'feat')!.key;
      const species = () => take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }], new Map([[human, [target(pick, tough)]]]));
      if (order === 'Human first') await species();
      await anotherTough(world);
      if (order === 'Another feat first') await species();
      const both = await read();
      const [held, ...rest] = named(both.build, 'Tough');
      expect([rest, both.build.background?.custom?.feat, answers(both)]).toEqual([[], held.id, ['Tough']]);
      const again = await unchanged();
      expect(again.after.build).toEqual(again.before.build);
      await change({ kind: leave }, [...options.values()]);
      const after = await read();
      expect(named(after.build, 'Tough').map(({ id, from }) => [id, from])).toEqual([[held.id, leave === 'species' ? undefined : { ref: 'species', choice: pick }]]);
      expect(after.build.background?.custom?.feat).toBe(leave === 'species' ? held.id : undefined);
      await change({ kind: leave === 'species' ? 'background' : 'species' }, [...options.values()]);
      expect(named((await read()).build, 'Tough')).toEqual([]);
    });

  test("a class's own pick undone goes to the Human whose answer names it, and then goes with the Human", async () => {
    const { take, create, detail, options, human, tough, target, read, undo, change } = await featWorld();
    const guard = await detail((await create({ kind: 'class', name: 'Guard', description: 'Guards.', metadata: { hitDie: { count: 1, faces: 8 } },
      choices: [{ kind: 'feat', key: 'style', label: 'Style', count: 1, level: 2, filter: { families: ['O'] } }] })).id);
    options.set(guard.id, guard);
    await take(build => ({ ...build, startingClassId: ID, classes: [{ id: ID, origin: pcBuildOrigin(guard), level: 2, hitDie: 8 }],
      levels: [1, 2].map(level => ({ level, classId: ID, spells: [] })) }), [{ optionId: guard.id, classId: ID }], new Map([[guard, [target('style', tough)]]]));
    const pick = human.choices.find(choice => choice.kind === 'feat')!.key;
    const both = await take(build => ({ ...build, species: pcBuildOrigin(human) }), [{ optionId: human.id }], new Map([[human, [target(pick, tough)]]]));
    const undone = await undo(2, [...options.values()]);
    expect(named(undone.build, 'Tough').map(({ id, from }) => [id, from])).toEqual([[named(both.build, 'Tough')[0].id, { ref: 'species', choice: pick }]]);
    await change({ kind: 'species' }, [...options.values()]);
    expect(named((await read()).build, 'Tough')).toEqual([]);
  });

  test('the same list twice is two copies, each with its own answers and free use', async () => {
    const { origin, cast, lists, read } = await initiates();
    const taken = await origin('Cleric');
    const sources = taken.build.spellSources.filter(entry => entry.origin.catalogId === lists.Cleric.id);
    expect(new Set(sources.map(entry => entry.featureId)).size).toBe(2);
    const pools = sources.map(entry => entry.spells.find(spell => spell.level === 1)?.freeUsePoolId);
    await cast('Cleric');
    const after = await read();
    expect(pools.map(id => after.calculated.pools.find(pool => pool.id === id)?.current)).toEqual([0, 1]);
  });

  test('a stale save is refused with the sheet as it is, and the same awards can be taken after it', async () => {
    const { origin, lessonsWith, save, read, initiate, lists, listAnswers, target, nestedKey, undo, options, cast, free, source } = await initiates();
    const first = await origin();
    await save({ expectedRevision: first.revisions.build, build: { ...first.build, training: { ...first.build.training, languages: ['Elvish'] } } }).expect(200);
    const stale = await save({ expectedRevision: first.revisions.build, build: { ...first.build, features: [] } }).expect(409);
    expect(stale.body.sheet).toMatchObject({ build: { features: (await read()).build.features } });
    await cast('Druid');

    // A third copy, three picks deep, comes with the level and goes with it.
    const deep = await lessonsWith(initiate, [[initiate, [target(nestedKey(initiate), lists.Wizard)]], [lists.Wizard, listAnswers('Wizard', ['cha', 'Charisma'])]]);
    expect(tree(deep).slice(3)).toEqual([['Lessons of the First Ones', `class:${ID}`], ['Magic Initiate', 'Lessons of the First Ones'], ['Magic Initiate – Wizard', 'Magic Initiate']]);
    expect([source(deep, 'Wizard')?.ability, free(deep, 'Wizard'), free(deep, 'Druid')]).toEqual(['cha', 1, 0]);
    const undone = await undo(2, [...options.values()]);
    expect(tree(undone)).toEqual(tree(first));
    expect([source(undone, 'Wizard'), free(undone, 'Druid')]).toEqual([undefined, 0]);
  });
});

test('Tough learned from Lessons of the First Ones raises maximum hit points once, and Undo takes it back', async () => {
  const { lessonsWith, tough, unchanged, undo, options, read } = await featWorld();
  const bare = await read();
  const taken = await lessonsWith(tough);
  expect(tree(taken)).toEqual([['Lessons of the First Ones', `class:${ID}`], ['Tough', 'Lessons of the First Ones']]);
  // Two at each of the Warlock's two levels.
  expect(taken.entity.hp - bare.entity.hp).toBe(4);
  const { after } = await unchanged();
  expect([after.entity.hp, after.build]).toEqual([taken.entity.hp, taken.build]);
  const undone = await undo(2, [...options.values()]);
  expect([undone.build.features, undone.entity.hp]).toEqual([[], bare.entity.hp]);
});

describe('a family pick, which its choice does not list', () => {
  const label = (build: PcBuild, lessons: PcCatalogOptionDetail, answers: PcFeatureChoice[]): PcBuild => ({ ...build, features: [...build.features,
    { id: 'feature-lessons' as PcFeature['id'], name: lessons.name, category: 'class', source: { name: lessons.name, catalogId: lessons.id }, choices: answers, paragraphs: [] }] });

  test('stored only as a label it stays one through saves and an update, and becomes a feature when asked', async () => {
    const { lessons, tough, target, nestedKey, read, save, command, unchanged } = await featWorld();
    const bare = await read();
    await save({ expectedRevision: bare.revisions.build, build: label(bare.build, lessons, [target(nestedKey(lessons), tough)]) }).expect(200);
    const { after } = await unchanged();
    await command({ kind: 'refreshOrigin', originRef: 'feature:feature-lessons', expected: { build: after.revisions.build } }).expect(200);
    const kept = await read();
    expect([tree(kept), kept.entity.hp]).toEqual([[['Lessons of the First Ones', undefined]], bare.entity.hp]);
    expect(kept.build.features[0].choices).toEqual(after.build.features[0].choices);

    await save({ expectedRevision: kept.revisions.build, build: kept.build,
      acquire: [{ optionId: lessons.id, featureId: kept.build.features[0].id, keys: [`${lessons.id}:feature:choice.${nestedKey(lessons)}.${tough.id}`] }] }).expect(200);
    expect(tree(await read())).toEqual([['Lessons of the First Ones', undefined], ['Tough', 'Lessons of the First Ones']]);
  });

  test.each(['hidden', 'of another family'])('one that is %s is refused and not named, and one held before stays', async state => {
    const { lessons, tough, target, nestedKey, read, save, stored, hide, edit, owner, unchanged, lessonsWith, gm } = await featWorld();
    const answer = target(nestedKey(lessons), tough);
    const lose = () => state === 'hidden' ? hide(tough.id) : edit(tough.id, { families: ['G'] });
    const held = await lessonsWith(tough);
    await lose();
    await unchanged();
    expect(tree(await read(gm.token))).toEqual(tree(held));

    const before = await stored();
    const sheet = await read();
    const build = label(sheet.build, lessons, []);
    const refused = await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: lessons.id, featureId: 'feature-lessons', keys: [`${lessons.id}:feature:choice.${nestedKey(lessons)}.${tough.id}`],
      selections: [{ ...answer, selections: [{ ...answer.selections[0], label: 'A feat' }] }] }] }, owner.token).expect(400);
    expect(JSON.stringify(refused.body)).not.toContain('Tough');
    expect(await stored()).toEqual(before);
  });
});

// ─── A lineage picked inside a lineage ───────────────────────────────────────

// The pinned records (01b77a4f) with the fields the importer reads: `_versions` make the lineages below.
const color = (name: string, damageType: string) => ({ _variables: { color: name, damageType }, resist: [damageType] });
const descended = {
  races: [
    { name: 'Half-Elf', source: 'PHB', page: 38, size: ['M'], speed: 30, skillProficiencies: [{ any: 2 }], entries: [
      { type: 'entries', name: 'Skill Versatility', entries: ['You gain proficiency in two skills of your choice.'] }] },
    { name: 'Dragonborn', source: 'PHB', page: 32, size: ['M'], speed: 30, resist: [{ choose: { from: ['acid', 'cold', 'fire', 'lightning', 'poison'] } }], entries: [
      { type: 'entries', name: 'Draconic Ancestry', entries: ['You have draconic ancestry.'] },
      { type: 'entries', name: 'Damage Resistance', entries: ['You have resistance to the damage type associated with your draconic ancestry.'] }] },
  ],
  subraces: [
    { source: 'PHB', raceName: 'Half-Elf', raceSource: 'PHB', page: 38 },
    { name: 'Variant; Aquatic Elf Descent', source: 'SCAG', raceName: 'Half-Elf', raceSource: 'PHB', page: 116, speed: 30,
      entries: [{ type: 'inset', name: 'Variant Feature (Choose 1)', entries: ['Skills or swimming.'], data: { overwrite: 'Skill Versatility' } }], _versions: [
        { name: 'Variant; Aquatic Elf Descent; Skill Versatility', source: 'SCAG', skillProficiencies: [{ any: 2 }],
          _mod: { entries: { mode: 'replaceArr', replace: 'Variant Feature (Choose 1)', items: { name: 'Variant Feature; Skill Versatility', type: 'entries', entries: ['You gain proficiency in two skills of your choice.'] } } } },
        { name: 'Variant; Aquatic Elf Descent; Swim Speed', source: 'SCAG', speed: { walk: 30, swim: 30 }, skillProficiencies: null, overwrite: { skillProficiencies: true },
          _mod: { entries: { mode: 'replaceArr', replace: 'Variant Feature (Choose 1)', items: { name: 'Variant Feature; Swim Speed', type: 'entries', entries: ['You gain a swimming speed of 30 ft.'] } } } }] },
    { name: 'Variant; Wood Elf Descent', source: 'SCAG', raceName: 'Half-Elf', raceSource: 'PHB', page: 116, skillProficiencies: [{ any: 2 }], overwrite: { skillProficiencies: true },
      entries: [{ type: 'inset', name: 'Variant Feature (Choose 1)', entries: ['Skills or speed.'], data: { overwrite: 'Skill Versatility' } }], _versions: [
        { name: 'Variant; Wood Elf Descent; Fleet of Foot', source: 'SCAG', speed: 35, skillProficiencies: null,
          _mod: { entries: { mode: 'replaceArr', replace: 'Variant Feature (Choose 1)', items: { name: 'Variant Feature; Fleet of Foot', type: 'entries', entries: ['Your base walking speed increases to 35 feet.'] } } } },
        { name: 'Variant; Wood Elf Descent; Skill Versatility', source: 'SCAG',
          _mod: { entries: { mode: 'replaceArr', replace: 'Variant Feature (Choose 1)', items: { name: 'Variant Feature; Skill Versatility', type: 'entries', entries: ['You gain proficiency in two skills of your choice.'] } } } }] },
    { source: 'PHB', raceName: 'Dragonborn', raceSource: 'PHB', page: 32, _versions: [{
      _abstract: { name: 'Dragonborn ({{color}})', source: 'PHB', _mod: { entries: [{ mode: 'removeArr', names: 'Draconic Ancestry' },
        { mode: 'replaceArr', replace: 'Damage Resistance', items: { type: 'entries', name: 'Damage Resistance', entries: ['You have resistance to {{damageType}} damage.'] } }] } },
      _implementations: [color('Blue', 'lightning'), color('Red', 'fire')] }] },
  ],
};

async function descents() {
  const made = await pinnedWorld(descended);
  const { read, create, owner } = made;
  const lightning = await create({ kind: 'feat', name: 'Storm Ward', description: 'Wards off storms.', metadata: { defenses: [{ category: 'resistances', value: 'lightning' }] } });
  const all = await made.previewOptions();
  const options = new Map(all.map(entry => [entry.id, entry]));
  const find = (kind: string, end: string) => {
    const found = all.filter(entry => entry.kind === kind && entry.name.endsWith(end));
    if (found.length !== 1) throw new Error(`${end}: ${JSON.stringify(all.map(entry => [entry.kind, entry.name]))}`);
    return found[0];
  };
  /** What the last preview said its save removes. */
  const removed: string[] = [];
  const take = previewTaker(made, options, false, removed);
  /** One lineage choice's answer. */
  const answer = (entry: PcCatalogOptionDetail) => picks('lineage', [`new-${entry.id}`, entry.name, { catalogId: entry.id }]);
  /** The species with its lineage and the one picked in that, answered at Origin in one save. */
  const origin = (species: PcCatalogOptionDetail, middle: PcCatalogOptionDetail, leaf?: PcCatalogOptionDetail, own: PcFeatureChoice[] = []) =>
    take(build => ({ ...build, species: pcBuildOrigin(species) }), [{ optionId: species.id }],
      new Map([[species, [answer(middle), ...own]], [middle, leaf ? [answer(leaf)] : []]]));
  /** Another pick on the held lineage, as Features edits it. */
  const change = async (middle: PcCatalogOptionDetail, leaf: PcCatalogOptionDetail) => {
    const parent = (await read()).build.features.find(feature => feature.source.catalogId === middle.id)!;
    const given = answer(leaf);
    return take(build => withAnswer(build, parent.id, [given]), [{ optionId: middle.id, featureId: parent.id, editing: true }], new Map([[middle, [given]]]));
  };
  /** What the species still asks, by the details a player reads. */
  const asked = async (species: PcCatalogOptionDetail) => pcAcquireChoices(species, { build: (await read(owner.token)).build, characterLevel: 1, options }).map(choice => choice.key).sort();
  /** The descent with only the label of the trait, as a character saved before it was a feature has it. */
  const labelled = async (species: PcCatalogOptionDetail, middle: PcCatalogOptionDetail, leaf: PcCatalogOptionDetail) => {
    const { revisions, build } = await origin(species, middle);
    await made.save({ expectedRevision: revisions.build, build: withAnswer(build, build.features[0].id, [answer(leaf)]) }).expect(200);
    return read();
  };
  const saveWith = async (change: (build: PcBuild) => PcBuild, entity?: object) => {
    const { revisions, build } = await read();
    await made.save({ expectedRevision: revisions.build, build: change(build), ...(entity ? { entity } : {}) }).expect(200);
    return read();
  };
  return { ...made, removed, labelled, saveWith, options, find, take, answer, origin, change, asked, lightning: options.get(lightning.id)! };
}
const resisted = (sheet: PcSheet) => (sheet.entity.resistances ?? []).map(entry => entry.damageType);
const DESCENTS = { swim: ['Aquatic Elf Descent', 'Swim Speed', { swim: 30 }], walk: ['Wood Elf Descent', 'Fleet of Foot', { walk: 35 }] } as const;

describe('a half-elf descent', () => {
  test.each(['swim', 'walk'] as const)('its %s speed comes with the trait, goes with another and comes back, and the species asks its skills only without it', async mode => {
    const { find, origin, change, take, asked, unchanged, removed } = await descents();
    const [descent, trait, speeds] = DESCENTS[mode];
    const [elf, middle, leaf, versatile] = [find('species', 'Half-Elf'), find('lineage', descent), find('lineage', trait), find('lineage', `${descent} – Skill Versatility`)];
    const first = await origin(elf, middle, leaf);
    expect(tree(first)).toEqual([[middle.name, 'species'], [leaf.name, middle.name]]);
    expect(named(first.build, leaf.name)[0].paragraphs.length).toBeGreaterThan(0);
    expect([first.entity.speeds, await asked(elf)]).toEqual([{ walk: 30, ...speeds }, ['lineage']]);

    const skilled = await change(middle, versatile);
    expect(tree(skilled)).toEqual([[middle.name, 'species'], [versatile.name, middle.name]]);
    expect([skilled.entity.speeds, await asked(elf)]).toEqual([{ walk: 30 }, ['lineage', 'skill-1']]);
    // The trait's two skills are the species' own, asked and given once.
    const skills = await take(build => build, [{ optionId: elf.id, editing: true }], new Map([[elf, [picks('skill-1', ['arcana', 'Arcana'], ['stealth', 'Stealth'])]]]));
    expect(Object.entries(skills.build.skills).filter(([, skill]) => skill?.rank === 'proficient').map(([key]) => key).sort()).toEqual(['arcana', 'stealth']);
    const given = await unchanged();
    expect([given.after.build, given.after.entity]).toEqual([skills.build, skills.entity]);

    const again = await change(middle, leaf);
    expect([tree(again), again.entity.speeds, await asked(elf)]).toEqual([tree(first), { walk: 30, ...speeds }, ['lineage']]);
    // The preview names the two skills with the trait, and the save takes them (D-b1-3).
    expect([removed, again.build.skills.arcana?.rank, again.build.skills.stealth?.rank]).toEqual([[versatile.name, 'Arcana proficiency', 'Stealth proficiency'], 'none', 'none']);
    expect(again.build.species?.choices?.map(choice => choice.key)).toEqual(['lineage']);
    const reloaded = await unchanged();
    expect([reloaded.after.build, reloaded.after.entity]).toEqual([again.build, again.entity]);
  });

  test.each(['swim', 'walk'] as const)('a %s speed the player typed over it stays when the trait changes', async mode => {
    const { find, origin, change, saveWith } = await descents();
    const [descent, trait] = DESCENTS[mode];
    const middle = find('lineage', descent);
    await origin(find('species', 'Half-Elf'), middle, find('lineage', trait));
    await saveWith(build => build, { speeds: { walk: 30, [mode]: 40 } });
    expect((await change(middle, find('lineage', `${descent} – Skill Versatility`))).entity.speeds).toEqual({ walk: 30, [mode]: 40 });
  });

  test.each([['swim', { walk: 30 }], ['walk', { walk: 35 }]] as const)('Undo of level 1 keeps both lineages; removing the species takes them, with a swim speed (%s)', async (mode, left) => {
    const { find, origin, read, save, options, levelTo, runeguard, undo } = await descents();
    const [descent, trait, speeds] = DESCENTS[mode];
    const bare = await origin(find('species', 'Half-Elf'), find('lineage', descent), find('lineage', trait));
    const { option } = await runeguard();
    await save(levelTo(bare, option, 1)).expect(200);
    const held = await undo(1, [...options.values(), option]);
    expect([tree(held), held.entity.speeds]).toEqual([tree(bare), { walk: 30, ...speeds }]);
    const { build, entity } = resolveChangePlan(held, { kind: 'species' }, options);
    await save({ expectedRevision: held.revisions.build, build, entity }).expect(200);
    const after = await read();
    // The walking speed a species gave has always stayed when it goes: nothing says what it was before.
    expect([after.build.species, after.build.features, after.entity.speeds]).toEqual([undefined, [], left]);
  });

  test('stored only as a label it changes nothing by itself, and becomes one feature when asked', async () => {
    const { find, labelled, unchanged, command, load, read, save, options, asked } = await descents();
    const [elf, middle, leaf] = [find('species', 'Half-Elf'), find('lineage', 'Aquatic Elf Descent'), find('lineage', 'Swim Speed')];
    const label = await labelled(elf, middle, leaf);
    const { after } = await unchanged();
    await load(descended);
    for (const originRef of ['species', `feature:${label.build.features[0].id}`]) {
      await command({ kind: 'refreshOrigin', originRef, expected: { build: (await read()).revisions.build } }).expect(200);
    }
    const kept = await read();
    expect([tree(kept), kept.entity.speeds, await asked(elf)]).toEqual([[[middle.name, 'species']], { walk: 30 }, ['lineage']]);
    expect(kept.build.features[0].choices).toEqual(after.build.features[0].choices);

    // The client offers it, unticked.
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: (...args: Parameters<PreviewAcquire>) => {
      requests: PcAcquireRequest[]; nodes: { lines: { line: { key: string; label: string }; ticked: boolean }[] }[] } };
    const parent = kept.build.features[0];
    const offer = previewAcquire({ build: kept.build, entity: kept.entity, previous: kept.build }, [{ optionId: middle.id, featureId: parent.id }], { ticks: {}, choices: {} }, { options, failed: new Set() });
    expect([offer.requests, offer.nodes[0].lines.map(({ line, ticked }) => [line.label, ticked])]).toEqual([[], [[leaf.name, false]]]);

    const accept = async () => {
      const sheet = await read();
      return save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
        { optionId: middle.id, featureId: parent.id, keys: [offer.nodes[0].lines[0].line.key] },
        { optionId: leaf.id, keys: resolveAcquirePlan(leaf, { build: sheet.build, entity: sheet.entity, characterLevel: 1 }).lines.filter(line => line.kind === 'speed' && !line.alreadyPresent).map(line => line.key) },
      ] }).expect(200);
    };
    await accept();
    const taken = await read();
    expect([tree(taken), taken.entity.speeds]).toEqual([[[middle.name, 'species'], [leaf.name, middle.name]], { walk: 30, swim: 30 }]);
    expect(taken.build.features[0].choices).toEqual(kept.build.features[0].choices);
    await accept();
    expect((await read()).build.features).toEqual(taken.build.features);
  });

  test('a hidden trait gives nothing and is not named; one held before stays', async () => {
    const { find, labelled, hide, read, save, stored, owner, gm, change, unchanged, detail, answer } = await descents();
    const [elf, middle, leaf] = [find('species', 'Half-Elf'), find('lineage', 'Aquatic Elf Descent'), find('lineage', 'Swim Speed')];
    await labelled(elf, middle, leaf);
    await hide(leaf.id);
    const before = await stored();
    const seen = await read(owner.token);
    // The sheet keeps the words the player saved, as for any hidden pick, without the link.
    expect(seen.build.features[0].choices).toMatchObject([{ selections: [{ label: leaf.name }] }]);
    expect(catalogIds(seen)).not.toContain(leaf.id);
    const parent = seen.build.features[0].id;
    expect(resolveAcquirePlan(await detail(middle.id, owner.token), { build: seen.build, characterLevel: 1, featureId: parent }).lines.filter(line => line.apply && !line.alreadyPresent)).toEqual([]);
    const refused = await save({ expectedRevision: seen.revisions.build, build: seen.build,
      acquire: [{ optionId: middle.id, featureId: parent, keys: [`${middle.id}:feature:choice.lineage.${leaf.id}`],
        selections: [{ ...answer(leaf), selections: [{ key: 'pick-1', label: 'A trait', catalogId: leaf.id }] }] }] }, owner.token).expect(400);
    expect(JSON.stringify(refused.body)).not.toContain('Swim Speed');
    expect(await stored()).toEqual(before);

    await hide(leaf.id, false);
    await change(middle, find('lineage', 'Aquatic Elf Descent – Skill Versatility'));
    const held = await change(middle, leaf);
    await hide(leaf.id);
    await unchanged();
    const after = await read(gm.token);
    expect([tree(after), after.entity.speeds]).toEqual([tree(held), { walk: 30, swim: 30 }]);
  });
});

describe('a Dragonborn\'s color', () => {
  test.each(['before the color', 'after it', 'never'] as const)('gives its own resistance, once; a lightning resistance taken from a feat %s stays through every change', async when => {
    const { find, origin, change, saved, asks, read, saveWith, asked, unchanged, lightning } = await descents();
    const [dragonborn, middle, blue, red] = [find('species', 'Dragonborn'), find('lineage', 'Dragonborn'), find('lineage', 'Blue)'), find('lineage', 'Red)')];
    const storm = async () => saved([asks(await read(), lightning)]);
    const kept = when === 'never' ? [] : ['lightning'];
    if (when === 'before the color') await storm();
    await origin(dragonborn, middle, blue);
    if (when === 'after it') await storm();
    const { after: first } = await unchanged();
    expect([resisted(first), await asked(dragonborn)]).toEqual([['lightning'], ['lineage']]);

    const second = await change(middle, red);
    expect([resisted(second).sort(), await asked(dragonborn)]).toEqual([['fire', ...kept], ['lineage']]);
    expect(named(second.build, blue.name)).toEqual([]);
    const parent = second.build.features.find(feature => feature.source.catalogId === middle.id)!.id;
    const third = await saveWith(build => withAnswer(build, parent, []));
    // Without a color the species asks for the color alone: the element is the color's.
    expect([resisted(third), named(third.build, red.name), await asked(dragonborn)]).toEqual([kept, [], ['lineage']]);
    const last = await saveWith(build => withoutFeature(build, parent));
    expect([resisted(last), gainedFeatures(last.build).map(feature => feature.name)]).toEqual([kept, when === 'never' ? [] : ['Storm Ward']]);
  });

  test('is drafted with its species in one save, and the species does not ask its own resistance beside it', async () => {
    const { find, origin, options, answer, read } = await descents();
    const [dragonborn, middle, blue] = [find('species', 'Dragonborn'), find('lineage', 'Dragonborn'), find('lineage', 'Blue)')];
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: (...args: Parameters<PreviewAcquire>) => { nodes: { id: string; choices: { key: string }[] }[] } };
    const sheet = await read();
    const base = { build: { ...sheet.build, species: pcBuildOrigin(dragonborn) }, entity: sheet.entity, previous: sheet.build };
    const draft = (entry: PcCatalogOptionDetail) => ({ lineage: { picks: answer(entry).selections, dirty: true } });
    const nodes = (choices: object) => previewAcquire(base, [{ optionId: dragonborn.id }], { ticks: {}, choices }, { options, failed: new Set() }).nodes;
    const top = { [`${dragonborn.id}`]: draft(middle) };
    const [species, below] = nodes(top);
    expect(species.choices.map(choice => choice.key)).toEqual(['lineage']);
    expect(nodes({ ...top, [below.id]: draft(blue) })[0].choices.map(choice => choice.key)).toEqual(['lineage']);
    const taken = await origin(dragonborn, middle, blue);
    expect([resisted(taken), taken.build.species?.applied?.filter(mark => mark.startsWith('replaced.'))]).toEqual([['lightning'], ['replaced.resist-1']]);
  });
});

// ─── What a lineage takes from its species ────────────────────────────────────

const clearing = (name: string, fields: object) => ({ name, source: 'MPMM', ...fields, _mod: { entries: { mode: 'replaceArr', replace: 'Kobold Legacy',
  items: { name: `Kobold Legacy (${name})`, type: 'entries', entries: ['One legacy.'] } } } });
const drowTrait = (name: string, fields: object) => ({ name: `Variant; Drow Descent; ${name}`, source: 'SCAG', ...fields, _mod: { entries: { mode: 'replaceArr', replace: 'Variant Feature (Choose 1)',
  items: { name: `Variant Feature; ${name}`, type: 'entries', entries: [`${name}.`] } } } });
const devilish = (name: string, fields: object) => ({ name: `Variant; ${name}`, source: 'SCAG', raceName: 'Tiefling', raceSource: 'PHB', page: 118, entries: [{ type: 'entries', name, entries: ['Its own.'] }], ...fields });
const legacy = (rebuke: string) => [{ innate: { 3: { daily: { 1: [rebuke] } }, 5: { daily: { 1: ['darkness'] } } }, ability: 'cha', known: { 1: ['thaumaturgy#c'] } }];
const taking = {
  races: [
    { name: 'Tiefling', source: 'PHB', page: 42, size: ['M'], speed: 30, resist: ['fire'], additionalSpells: legacy('hellish rebuke#2'), entries: [{ type: 'entries', name: 'Infernal Legacy', entries: ['You know a cantrip.'] }] },
    { name: 'Kobold', source: 'MPMM', page: 25, size: ['S'], speed: 30, skillProficiencies: [{ choose: { from: ['arcana', 'investigation', 'medicine', 'sleight of hand', 'survival'] } }],
      additionalSpells: [{ ability: { choose: ['int', 'wis', 'cha'] }, known: { _: [{ choose: 'level=0|class=Sorcerer', count: 1 }] } }], entries: [{ type: 'entries', name: 'Kobold Legacy', entries: ['Choose one.'] }],
      _versions: [clearing('Kobold; Craftiness', { additionalSpells: null }), clearing('Kobold; Draconic Sorcery', { skillProficiencies: null })] },
    { name: 'Half-Elf', source: 'PHB', page: 38, size: ['M'], speed: 30, skillProficiencies: [{ any: 2 }], entries: [{ type: 'entries', name: 'Skill Versatility', entries: ['Two skills.'] }] },
    { name: 'Merfolk', source: 'PSZ', page: 13, size: ['M'], speed: 30, ability: [{ cha: 1 }], entries: [{ type: 'entries', name: 'Amphibious', entries: ['You can breathe air and water.'] }] },
    { name: 'Half-Orc', source: 'PHB', page: 40, size: ['M'], speed: 30, skillProficiencies: [{ intimidation: true }], entries: [
      { type: 'entries', name: 'Menacing', entries: ['You gain proficiency in the Intimidation skill.'] },
      { type: 'entries', name: 'Relentless Endurance', entries: ['When you are reduced to 0 hit points but not killed outright, you can drop to 1 hit point instead. You can\'t use this feature again until you finish a long rest.'] }] },
  ],
  subraces: [
    ...['Tiefling', 'Half-Elf', 'Half-Orc'].map(raceName => ({ source: 'PHB', raceName, raceSource: 'PHB' })),
    devilish('Infernal Legacy', { additionalSpells: legacy('hellish rebuke') }), devilish('Winged', { speed: { walk: 30, fly: 30 }, additionalSpells: null }), devilish('Hellfire', { additionalSpells: legacy('burning hands#2') }),
    { name: 'Variant; Drow Descent', source: 'SCAG', raceName: 'Half-Elf', raceSource: 'PHB', page: 116, skillProficiencies: [{ any: 2 }], overwrite: { skillProficiencies: true },
      additionalSpells: [{ innate: { 3: { daily: { 1: ['faerie fire'] } } }, ability: 'cha', known: { 1: ['dancing lights#c'] } }], entries: [{ type: 'inset', name: 'Variant Feature (Choose 1)', entries: ['Skills or magic.'] }],
      _versions: [drowTrait('Drow Magic', { skillProficiencies: null }), drowTrait('Skill Versatility', { additionalSpells: null })] },
    { name: 'Variant; Mark of Detection', source: 'ERLW', raceName: 'Half-Elf', raceSource: 'PHB', page: 40, skillProficiencies: null, entries: [
      { type: 'entries', name: 'Deductive Intuition', entries: ['Roll a d4.'], data: { overwrite: 'Skill Versatility' } }] },
    ...[['Cosi', { int: 1, cha: 2 }], ['Emeria', { wis: 2 }]].map(([creed, ability]) => ({ name: `Zendikar; ${String(creed)} Creed`, source: 'PSZ', raceName: 'Merfolk', raceSource: 'PSZ', page: 13,
      ability: [ability], entries: [{ type: 'entries', name: 'Creed', entries: ['One creed.'] }] })),
    { name: 'Variant; Mark of Finding', source: 'ERLW', raceName: 'Half-Orc', raceSource: 'PHB', page: 41, skillProficiencies: null, entries: [
      { type: 'entries', name: 'Hunter\'s Intuition', entries: ['Roll a d4.'], data: { overwrite: 'Menacing' } }, { type: 'entries', name: 'Finder\'s Magic', entries: ['Cast.'], data: { overwrite: 'Relentless Endurance' } }] },
  ],
};
type Content = { choices: { key: string }[]; metadata: { replacesParentGrants?: string[] } & Record<string, unknown> };

const lineageSpells = {
  Tiefling: [['Thaumaturgy', 0, 'Cleric'], ['Hellish Rebuke', 1, 'Warlock'], ['Darkness', 2, 'Warlock'], ['Burning Hands', 1, 'Wizard']],
  'Half-Elf': [['Dancing Lights', 0, 'Bard'], ['Faerie Fire', 1, 'Bard']],
  Kobold: [['Fire Bolt', 0, 'Sorcerer']],
  'Half-Orc': [], Merfolk: [], Dragonborn: [],
} as const;

/** A level 5 character in a world of these records. `older`: what an import before this rule gave, by record. */
async function lineages(species: keyof typeof lineageSpells, older?: (contents: ReadonlyMap<string, Content>) => Record<string, object>) {
  const catalog = species === 'Dragonborn' ? descended : taking;
  const records = {
    races: catalog.races.filter(row => row.name === species),
    subraces: catalog.subraces.filter(row => row.raceName === species),
  };
  const plan = buildPcCatalogImportPlan({ classFiles: [], races: { race: records.races, subrace: records.subraces }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] } },
    createSourceFilter({ exclude: [], includeReprinted: true }));
  const made = await pinnedWorld(records, older?.(new Map(plan.rows.map(row => [row.key, row.content as unknown as Content]))));
  const { read, save, levelTo, runeguard, command, createSpell, load } = made;
  const spells: Record<string, number> = {};
  for (const [name, level, list] of lineageSpells[species]) {
    spells[name] = await createSpell(name, false, level, false, 'PHB', [list]);
  }
  const { option: guard } = await runeguard();
  await save(levelTo(await read(), guard, 5)).expect(200);
  const options = new Map<number, PcCatalogOptionDetail>();
  const renew = async () => {
    for (const entry of await made.previewOptions()) options.set(entry.id, entry);
  };
  await renew();
  const find = (kind: string, end: string) => [...options.values()].find(entry => entry.kind === kind && entry.name.endsWith(end))!;
  const take = previewTaker(made, options, true);
  const answer = (entry: PcCatalogOptionDetail) => picks('lineage', [`new-${entry.id}`, entry.name, { catalogId: entry.id }]);
  /** The species (taken now, or held) with this chain of lineages, each option answered as given. */
  const become = async (species: string, chain: string[], given: [string, PcFeatureChoice[]][] = []) => {
    const [folk, ...links] = [find('species', species), ...chain.map(name => find('lineage', name))];
    const own = (entry: PcCatalogOptionDetail) => given.find(([name]) => entry.name.endsWith(name))?.[1] ?? [];
    const held = (await read()).build.species?.catalogId === folk.id;
    return take(build => held ? build : { ...build, species: pcBuildOrigin(folk) }, [{ optionId: folk.id, ...(held ? { editing: true } : {}) }],
      new Map([folk, ...links].map((entry, at) => [entry, [...(links[at] ? [answer(links[at])] : []), ...own(entry)]])));
  };
  /** Other answers on a lineage already held, as Features edits it. */
  const edit = async (name: string, answers: PcFeatureChoice[]) => {
    const target = find('lineage', name);
    const featureId = (await read()).build.features.find(feature => feature.source.catalogId === target.id)!.id;
    return take(build => withAnswer(build, featureId, answers), [{ optionId: target.id, featureId, editing: true }], new Map([[target, answers]]));
  };
  const update = async (ref: string) => {
    const { body } = await command({ kind: 'refreshOrigin', originRef: ref, expected: { build: (await read()).revisions.build } }).expect(200);
    return { issues: ((body as { refreshIssues?: { message: string }[] }).refreshIssues ?? []).map(issue => issue.message), sheet: await read() };
  };
  /** Update on the notice of the lineage, the only one shown when the species' own record is the same. */
  const updateLineage = async (name: string) => update(`feature:${(await read()).build.features.find(feature => feature.source.catalogId === find('lineage', name).id)!.id}`);
  /** The import of today over the older records. */
  const reimport = async () => {
    await load(records);
    await renew();
  };
  const asked = async (name: string) => pcAcquireChoices(find('species', name), { build: (await read()).build, characterLevel: 5, options }).map(choice => choice.key).sort();
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const castDarkness = async () => {
    const sheet = await read();
    const from = sheet.build.spellSources.find(entry => entry.spells.some(spell => spell.name === 'Darkness'))!;
    const row = from.spells.find(spell => spell.name === 'Darkness')!;
    await command({ kind: 'cast', spellId: row.id, sourceId: from.id, expected: expected(sheet), payment: { kind: 'freeUse', poolId: row.freeUsePoolId } }).expect(200);
    return read();
  };
  const rest = async () => command({ kind: 'rest', expected: expected(await read()), rest: { kind: 'long', completed: true } }).expect(200);
  return { ...made, spells, guard, options, find, answer, become, editLineage: edit, update, updateLineage, reimport, asked, castDarkness, rest };
}
const spellNames = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name)).sort();
/** What is left of each free cast. */
const casts = (sheet: PcSheet) => {
  const free = sheet.build.spellSources.flatMap(source => source.spells).filter(spell => spell.freeUsePoolId);
  // Every counter of a free cast belongs to a spell the sheet still has.
  expect(sheet.calculated.pools.filter(pool => pool.id.startsWith('spell-use-')).map(pool => pool.id).sort()).toEqual([...new Set(free.map(spell => spell.freeUsePoolId))].sort());
  return Object.fromEntries(free.map(spell => [spell.name, sheet.calculated.pools.find(pool => pool.id === spell.freeUsePoolId)?.current]));
};
const proficient = (sheet: PcSheet) => Object.entries(sheet.build.skills).filter(([, skill]) => skill?.rank === 'proficient').map(([key]) => key).sort();
const LEGACY = ['Darkness', 'Hellish Rebuke', 'Thaumaturgy'];
/** The content without what these lineages take from the species. */
const untaking = (contents: ReadonlyMap<string, Content>, name: string) => Object.fromEntries([...contents].filter(([key]) => key.includes(name)).map(([key, { metadata }]) => {
  const rest = { ...metadata };
  delete rest.replacesParentGrants;
  return [key, { metadata: rest }];
}));

describe('a tiefling whose lineage has no Infernal Legacy', () => {
  test('loses its spells with their free casts, keeps the cantrip the player added, and gets them back with the use it spent', async () => {
    const { become, castDarkness, rest, read, save, unchanged, spells } = await lineages('Tiefling');
    const first = await become('Tiefling', ['Infernal Legacy']);
    expect([spellNames(first), casts(first)]).toEqual([LEGACY, { Darkness: 1, 'Hellish Rebuke': 1 }]);
    const spent = await castDarkness();
    const mine = { id: 'spell-mine', name: 'Thaumaturgy', level: 0, spellId: spells.Thaumaturgy, availability: 'learned' };
    await save({ expectedRevision: spent.revisions.build, build: { ...spent.build,
      spellSources: spent.build.spellSources.map(entry => entry.spells.some(spell => spell.name === 'Darkness') ? { ...entry, spells: [...entry.spells, mine] } : entry) } }).expect(200);
    expect(casts(await read())).toEqual({ Darkness: 0, 'Hellish Rebuke': 1 });

    const winged = await become('Tiefling', ['Winged']);
    expect([spellNames(winged), casts(winged), winged.build.spellSources.flatMap(entry => entry.spells.map(spell => spell.id))]).toEqual([['Thaumaturgy'], {}, ['spell-mine']]);
    const { before, after } = await unchanged();
    expect([after.build, after.play]).toEqual([before.build, before.play]);

    const back = await become('Tiefling', ['Infernal Legacy']);
    expect([spellNames(back), casts(back)]).toEqual([[...LEGACY, 'Thaumaturgy'], { Darkness: 0, 'Hellish Rebuke': 1 }]);
    expect(back.build.species?.applied?.filter(mark => /^(replaced|resting)/.test(mark))).toEqual([]);

    // A long rest between the two gives the use back.
    await become('Tiefling', ['Winged']);
    await rest();
    expect(casts(await become('Tiefling', ['Infernal Legacy']))).toEqual({ Darkness: 1, 'Hellish Rebuke': 1 });
  });

  test('has the spells of its own lineage once, and those of the species again when a save only takes the lineage off', async () => {
    const { become, castDarkness, read, save, hide, find, owner } = await lineages('Tiefling');
    const hellfire = await become('Tiefling', ['Hellfire']);
    expect([spellNames(hellfire), casts(hellfire)]).toEqual([['Burning Hands', 'Darkness', 'Thaumaturgy'], { 'Burning Hands': 1, Darkness: 1 }]);
    expect(hellfire.calculated.pools.filter(pool => pool.id.startsWith('spell-use-')).map(pool => pool.label.replace(/^.*: /, '')).sort()).toEqual(['Burning Hands', 'Darkness']);
    await castDarkness();
    // The player cannot see the lineage they give up: the server gives the species' spells back without naming it.
    await hide(find('lineage', 'Hellfire').id);
    const seen = await read(owner.token);
    await save({ expectedRevision: seen.revisions.build, build: { ...withoutFeature(seen.build, seen.build.features.find(feature => feature.from?.ref === 'species')!.id), species: { ...seen.build.species!, choices: [] } } }, owner.token).expect(200);
    const plain = await read(owner.token);
    expect([spellNames(plain), casts(plain)]).toEqual([LEGACY, { Darkness: 1, 'Hellish Rebuke': 1 }]);
    expect(JSON.stringify(plain)).not.toContain('Hellfire');
  });

  test.each(['species', 'lineage'])('held from an earlier import, it keeps every spell through saves and the import, and gives them up on an update of the %s, which names them', async from => {
    const { become, castDarkness, unchanged, reimport, update, updateLineage, read } = await lineages('Tiefling', contents => untaking(contents, 'winged'));
    await become('Tiefling', ['Winged']);
    const spent = await castDarkness();
    expect(spellNames(spent)).toEqual(LEGACY);
    await reimport();
    const { after } = await unchanged();
    expect([after.build, after.play, after.entity]).toEqual([spent.build, spent.play, spent.entity]);
    const { sheet, issues } = from === 'species' ? await update('species') : await updateLineage('Winged');
    expect([spellNames(sheet), casts(sheet), issues.sort()]).toEqual([[], {}, LEGACY]);
    expect(casts(await become('Tiefling', ['Infernal Legacy']))).toEqual({ Darkness: 0, 'Hellish Rebuke': 1 });
    expect((await read()).build.features.map(feature => feature.name)).toEqual(expect.arrayContaining([expect.stringContaining('Infernal Legacy')]));
  });
});

describe('a kobold\'s legacy', () => {
  const sorcery = (spells: Record<string, number>): PcFeatureChoice[] => [picks('spellcasting-ability', ['cha', 'Charisma']), picks('spells-1-known-_-1', ['new-0', 'Fire Bolt', { spellId: spells['Fire Bolt'] }])];

  test('is one trait: the skill goes when the cantrip is chosen instead', async () => {
    const { become, asked, unchanged, spells } = await lineages('Kobold');
    const crafty = await become('Kobold', ['Craftiness'], [['Craftiness', [picks('skill-1', ['arcana', 'Arcana'])]]]);
    expect([proficient(crafty), spellNames(crafty), await asked('Kobold')]).toEqual([['arcana'], [], ['lineage']]);
    const draconic = await become('Kobold', ['Draconic Sorcery'], [['Draconic Sorcery', sorcery(spells)]]);
    expect([proficient(draconic), spellNames(draconic)]).toEqual([[], ['Fire Bolt']]);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
  });

  test('saved with both answers on the species, it keeps both until an update, which reports them', async () => {
    const { become, editLineage, unchanged, reimport, update, spells } = await lineages('Kobold', contents => {
      const [kobold, crafty, draconic] = ['species:kobold|mpmm', 'lineage:kobold; craftiness|kobold|mpmm|mpmm', 'lineage:kobold; draconic sorcery|kobold|mpmm|mpmm'].map(key => contents.get(key)!);
      const { spellGroups, ...rest } = draconic.metadata;
      return { 'species:kobold|mpmm': { choices: [...kobold.choices, ...crafty.choices, ...draconic.choices], metadata: { ...kobold.metadata, spellGroups } },
        'lineage:kobold; craftiness|kobold|mpmm|mpmm': { choices: [] }, 'lineage:kobold; draconic sorcery|kobold|mpmm|mpmm': { choices: [], metadata: rest } };
    });
    const both = await become('Kobold', ['Craftiness'], [['Kobold', [picks('skill-1', ['arcana', 'Arcana']), ...sorcery(spells)]]]);
    expect([proficient(both), spellNames(both)]).toEqual([['arcana'], ['Fire Bolt']]);
    await reimport();
    const { after } = await unchanged();
    expect([after.build, after.entity]).toEqual([both.build, both.entity]);
    const { sheet, issues } = await update('species');
    expect([proficient(sheet), spellNames(sheet), issues.length]).toEqual([[], [], 3]);
    const again = await editLineage('Craftiness', [picks('skill-1', ['arcana', 'Arcana'])]);
    expect([proficient(again), spellNames(again)]).toEqual([['arcana'], []]);
  });
});

describe('a half-elf whose lineage takes Skill Versatility', () => {
  const two = [picks('skill-1', ['arcana', 'Arcana'], ['stealth', 'Stealth'])];

  test('Drow Magic gives its spells for the two skills, through a reload and the undo of a level', async () => {
    const { become, editLineage, answer, find, unchanged, undo, options, asked } = await lineages('Half-Elf');
    const skilled = await become('Half-Elf', ['Drow Descent', 'Drow Descent – Skill Versatility'], [['Half-Elf', two]]);
    expect([proficient(skilled), spellNames(skilled)]).toEqual([['arcana', 'stealth'], []]);
    const magic = await editLineage('Drow Descent', [answer(find('lineage', 'Drow Magic'))]);
    expect([proficient(magic), spellNames(magic), await asked('Half-Elf')]).toEqual([[], ['Dancing Lights', 'Faerie Fire'], ['lineage']]);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
    const undone = await undo(3, [...options.values()]);
    expect([undone.build.classes[0].level, proficient(undone), spellNames(undone)]).toEqual([2, [], ['Dancing Lights']]);
  });

  test('a Drow descent saved with the spells beside Skill Versatility keeps both through the import, and an update of the descent takes the spells', async () => {
    const [descent, magic] = ['lineage:variant; drow descent|half-elf|phb|scag', 'lineage:variant; drow descent; drow magic|half-elf|phb|scag'];
    const { become, unchanged, reimport, update } = await lineages('Half-Elf', contents => {
      const { spellGroups, spellSuggestions, ...rest } = contents.get(magic)!.metadata;
      return { [descent]: { metadata: { ...contents.get(descent)!.metadata, spellGroups, spellSuggestions } }, [magic]: { metadata: rest } };
    });
    const both = await become('Half-Elf', ['Drow Descent', 'Drow Descent – Skill Versatility'], [['Half-Elf', two]]);
    expect([proficient(both), spellNames(both)]).toEqual([['arcana', 'stealth'], ['Dancing Lights', 'Faerie Fire']]);
    await reimport();
    const { after } = await unchanged();
    expect([after.build, after.play]).toEqual([both.build, both.play]);
    const { sheet } = await update(`feature:${both.build.features.find(feature => feature.from?.ref === 'species')!.id}`);
    expect([proficient(sheet), spellNames(sheet), sheet.build.features.length]).toEqual([['arcana', 'stealth'], [], both.build.features.length]);
  });

  test.each(['species', 'lineage'])('a Mark of Detection saved with two skills keeps them through saves and the import; an update of the %s takes and names them, not one the player set', async from => {
    const { become, unchanged, reimport, update, updateLineage, read, save } = await lineages('Half-Elf', contents => untaking(contents, 'mark of detection'));
    await become('Half-Elf', ['Mark of Detection'], [['Half-Elf', two]]);
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { ...sheet.build.skills, history: { rank: 'proficient' } } } }).expect(200);
    const held = await read();
    await reimport();
    const { after } = await unchanged();
    expect([after.build, proficient(after)]).toEqual([held.build, ['arcana', 'history', 'stealth']]);
    const { sheet: updated, issues } = from === 'species' ? await update('species') : await updateLineage('Mark of Detection');
    expect([proficient(updated), issues.sort()]).toEqual([['history'], ['Arcana proficiency', 'Stealth proficiency']]);
    // A second update has nothing left to take.
    expect((await updateLineage('Mark of Detection')).issues).toEqual([]);
  });
});

test('a half-orc\'s Mark of Finding takes Relentless Endurance and Intimidation; both come back without it, the use still spent', async () => {
  const { become, command, read, save, unchanged } = await lineages('Half-Orc');
  const relentless = (sheet: PcSheet) => sheet.calculated.pools.filter(pool => pool.label === 'Relentless Endurance').map(pool => pool.current);
  const orc = await become('Half-Orc', []);
  expect([relentless(orc), proficient(orc)]).toEqual([[1], ['intimidation']]);
  const { id } = orc.calculated.pools.find(pool => pool.label === 'Relentless Endurance')!;
  await command({ kind: 'spendPool', poolId: id, amount: 1, expected: { build: orc.revisions.build, play: orc.revisions.play } }).expect(200);
  const marked = await become('Half-Orc', ['Mark of Finding']);
  expect([relentless(marked), proficient(marked)]).toEqual([[], []]);
  await unchanged();
  const seen = await read();
  await save({ expectedRevision: seen.revisions.build, build: { ...withoutFeature(seen.build, seen.build.features.find(feature => feature.from?.ref === 'species')!.id), species: { ...seen.build.species!, choices: [] } } }).expect(200);
  const plain = await read();
  expect([relentless(plain), proficient(plain)]).toEqual([[0], ['intimidation']]);
});

test.each([['takes and names both', false, ['Intimidation proficiency', 'Relentless Endurance']], ['leaves the skill the player had before', true, ['Relentless Endurance']]])(
  'a Mark of Finding saved with Relentless Endurance and Intimidation keeps them until an update of the lineage, which %s', async (_what, own, named) => {
  const { become, reimport, unchanged, updateLineage, read, save } = await lineages('Half-Orc', contents => untaking(contents, 'mark of finding'));
  const first = await read();
  if (own) await save({ expectedRevision: first.revisions.build, build: { ...first.build, skills: { ...first.build.skills, intimidation: { rank: 'proficient' } } } }).expect(200);
  const held = await become('Half-Orc', ['Mark of Finding']);
  expect([held.calculated.pools.map(pool => pool.label), proficient(held)]).toEqual([expect.arrayContaining(['Relentless Endurance']), ['intimidation']]);
  await reimport();
  expect((await unchanged()).after.build).toEqual(held.build);
  const { sheet, issues } = await updateLineage('Mark of Finding');
  expect([sheet.calculated.pools.map(pool => pool.label), proficient(sheet), issues.sort()])
    .toEqual([expect.not.arrayContaining(['Relentless Endurance']), own ? ['intimidation'] : [], named]);
});

test.each(['species', 'lineage'])('a Cosi Creed merfolk has Charisma +2, not +3; one saved with +3 keeps it until an update of the %s, which names the point, and another creed gives the species\' +1 back', async from => {
  const cha = ({ entity: { abilityScores } }: PcSheet) => abilityScores.cha;
  const { read, become, reimport, unchanged, update, updateLineage } = await lineages('Merfolk', contents => untaking(contents, 'cosi creed'));
  const base = cha(await read());
  expect(cha(await become('Merfolk', ['Cosi Creed'])) - base).toBe(3);
  await reimport();
  expect(cha((await unchanged()).after) - base).toBe(3);
  const { sheet, issues } = from === 'species' ? await update('species') : await updateLineage('Cosi Creed');
  expect([cha(sheet) - base, issues]).toEqual([2, ['Charisma −1']]);
  const emeria = await become('Merfolk', ['Emeria Creed']);
  expect(cha(emeria) - base).toBe(1);
  expect(cha(await become('Merfolk', ['Cosi Creed'])) - base).toBe(2);
});

test('a Dragonborn saved with a resistance and no color keeps it through the import and an update, until a color gives its own', async () => {
  const species = 'species:dragonborn|phb';
  const { find, become, editLineage, answer, reimport, unchanged, update, asked, read } = await lineages('Dragonborn', contents => ({ [species]: {
    choices: contents.get(species)!.choices.map(choice => Object.fromEntries(Object.entries(choice).filter(([field]) => field !== 'context'))) } }));
  await become('Dragonborn', ['Dragonborn'], [['Dragonborn', [picks('resist-1', ['resistances:acid', 'Acid'])]]]);
  expect(resisted(await read())).toEqual(['acid']);
  await reimport();
  const { before, after } = await unchanged();
  expect([after.build, after.entity]).toEqual([before.build, before.entity]);
  expect([resisted((await update('species')).sheet), await asked('Dragonborn')]).toEqual([['acid'], ['lineage']]);
  expect(resisted(await editLineage('Dragonborn', [answer(find('lineage', 'Blue)'))]))).toEqual(['lightning']);
});

test('a Dragonborn saved with a resistance beside its color gives it up on an update of the lineage, which names it', async () => {
  const { become, reimport, updateLineage } = await lineages('Dragonborn', contents => ({ ...untaking(contents, 'dragonborn'), 'species:dragonborn|phb': {
    choices: contents.get('species:dragonborn|phb')!.choices.map(choice => Object.fromEntries(Object.entries(choice).filter(([field]) => field !== 'context'))) } }));
  const held = await become('Dragonborn', ['Dragonborn', 'Blue)'], [['Dragonborn', [picks('resist-1', ['resistances:acid', 'Acid'])]]]);
  expect(resisted(held).sort()).toEqual(['acid', 'lightning']);
  await reimport();
  const { sheet, issues } = await updateLineage('Blue)');
  expect([resisted(sheet), issues]).toEqual([['lightning'], ['Acid resistance']]);
});
