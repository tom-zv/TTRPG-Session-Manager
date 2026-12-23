import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { outsideFeatureId, resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { dnd5ePool } from 'src/db.js';
import { catalogIds, ID, setup } from '../../support/pcAcquireSetup.js';
import { picks, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// A class feature picked inside another class feature (Divine Order's Protector) is a feature of its own: saved once with
// its text and training, and gone with its pick, its parent or its level.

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
  backgrounds: [{ name: 'Acolyte', source: 'XPHB', page: 178, edition: 'one', feats: [{ 'magic initiate; cleric|xphb': true }], entries: ['Serves a temple.'] }],
  races: [{ name: 'Human', source: 'XPHB', page: 194, edition: 'one', size: ['M'], speed: 30, feats: [{ anyFromCategory: { category: ['O'], count: 1 } }], entries: ['Versatile.'] }],
  optionalFeatures: [{ name: 'Lessons of the First Ones', source: 'XPHB', page: 156, featureType: ['EI'],
    featProgression: [{ name: 'Origin Feat', category: ['O'], progression: { '*': 1 } }], entries: ['You gain one Origin feat of your choice.'] }],
};

/**
 * Saves what the client's own preview sends for these items, each option answered as given: the preview is read again
 * after each answer, as a pick brings the option it names.
 */
const previewTaker = ({ read, save }: Awaited<ReturnType<typeof setup>>, options: ReadonlyMap<number, PcCatalogOptionDetail>) =>
  async (change: (build: PcBuild) => PcBuild, items: object[], given: Map<PcCatalogOptionDetail, PcFeatureChoice[]>) => {
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewNodes };
    const sheet = await read();
    const base = { build: change(sheet.build), entity: sheet.entity, previous: sheet.build };
    const choices: Record<string, object> = {};
    const preview = () => previewAcquire(base, items, { ticks: {}, choices }, { options, failed: new Set() });
    for (let step = 0; step < 6; step += 1) {
      for (const node of preview().nodes) {
        choices[node.id] = Object.fromEntries((given.get(node.option) ?? []).map(answer => [answer.key, { picks: answer.selections, dirty: true }]));
      }
    }
    const final = preview();
    expect([final.loading, final.invalid]).toEqual([false, false]);
    const response = await save({ expectedRevision: sheet.revisions.build, build: base.build, acquire: final.requests });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    const after = await read();
    // What the preview showed is what the save left.
    expect(after.build.features.map(feature => feature.name)).toEqual(final.build.features.map(feature => feature.name));
    return after;
  };

async function initiates() {
  const made = await pinnedWorld(pinned);
  const { create, detail, option, read, command, createSpell } = made;
  const spells = new Map<string, number>();
  for (const list of LISTS) {
    for (const [name, level] of [[`${list} Spark`, 0], [`${list} Light`, 0], [`${list} Ward`, 1]] as const) {
      spells.set(name, await createSpell(name, false, level, false, 'XPHB', [list]));
    }
  }
  const [initiate, tough, lessons, acolyte, human] = [await option('feat', 'Magic Initiate'), await option('feat', 'Tough'),
    await option('optionalFeature', 'Lessons of the First Ones'), await option('background', 'Acolyte'), await option('species', 'Human')];
  const lists = Object.fromEntries(await Promise.all(LISTS.map(async list => [list, await option('feat', `Magic Initiate – ${list}`)]))) as Record<List, PcCatalogOptionDetail>;
  const warlock = await detail((await create({ kind: 'class', name: 'Warlock', description: 'Keeps a pact.', metadata: { hitDie: { count: 1, faces: 8 } },
    choices: [{ kind: 'optionalFeature', key: 'invocations', label: 'Invocations', count: 1, level: 2, filter: { families: ['EI'] } }] })).id);
  const options = new Map([initiate, tough, lessons, acolyte, human, warlock, ...Object.values(lists)].map(entry => [entry.id, entry]));

  const target = (key: string, entry: PcCatalogOptionDetail) => picks(key, [`new-${entry.id}`, entry.name, { catalogId: entry.id }]);
  const nestedKey = (entry: PcCatalogOptionDetail) => entry.choices.find(choice => choice.kind === 'variant' || choice.kind === 'feat')!.key;
  /** What a player answers to one list's Magic Initiate. */
  const listAnswers = (list: List, ability: [string, string]) => [picks('spellcasting-ability', ability),
    picks('spells-1-known-_-1', ...['Spark', 'Light'].map((name, at) => [`new-${at}`, `${list} ${name}`, { spellId: spells.get(`${list} ${name}`) }] as [string, string, object])),
    picks('spells-1-innate-_-daily-1-1', ['new-0', `${list} Ward`, { spellId: spells.get(`${list} Ward`) }])];
  const take = previewTaker(made, options);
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
  /** Warlock 2, whose one invocation is Lessons of the First Ones with this feat. */
  const lessonsWith = (feat: PcCatalogOptionDetail, answers: [PcCatalogOptionDetail, PcFeatureChoice[]][] = []) => take(
    build => ({ ...build, startingClassId: ID, classes: [{ id: ID, origin: pcBuildOrigin(warlock), level: 2, hitDie: 8 }],
      levels: [1, 2].map(level => ({ level, classId: ID, spells: [] })) }),
    [{ optionId: warlock.id, classId: ID }], new Map([[warlock, [target('invocations', lessons)]], [lessons, [target(nestedKey(lessons), feat)]], ...answers]));
  return { ...made, options, initiate, tough, lessons, lists, warlock, listAnswers, target, nestedKey, source, free, cast, rest, take, origin, lessonsWith };
}
type PreviewNodes = (...args: Parameters<PreviewAcquire>) => ReturnType<PreviewAcquire> & { invalid: boolean; build: PcBuild; nodes: { id: string; option: PcCatalogOptionDetail }[] };
/** Each feature with the name of the one it was picked in. */
const tree = ({ build }: PcSheet) => build.features.map(({ name, from }) => [name, build.features.find(entry => `feature:${entry.id}` === from?.ref)?.name ?? from?.ref]);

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
  const { lessonsWith, tough, unchanged, undo, options, read } = await initiates();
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
    const { lessons, tough, target, nestedKey, read, save, command, unchanged } = await initiates();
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
    const { lessons, tough, target, nestedKey, read, save, stored, hide, edit, owner, unchanged, lessonsWith, gm } = await initiates();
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
  const { read, create, detail, owner } = made;
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.pc_catalog_options WHERE kind IN ('species', 'lineage')");
  const lightning = await create({ kind: 'feat', name: 'Storm Ward', description: 'Wards off storms.', metadata: { defenses: [{ category: 'resistances', value: 'lightning' }] } });
  const all = await Promise.all([...rows.map(row => row.id as number), lightning.id].map(id => detail(id)));
  const options = new Map(all.map(entry => [entry.id, entry]));
  const find = (kind: string, end: string) => {
    const found = all.filter(entry => entry.kind === kind && entry.name.endsWith(end));
    if (found.length !== 1) throw new Error(`${end}: ${JSON.stringify(all.map(entry => [entry.kind, entry.name]))}`);
    return found[0];
  };
  const take = previewTaker(made, options);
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
  return { ...made, labelled, saveWith, options, find, take, answer, origin, change, asked, lightning: options.get(lightning.id)! };
}
const resisted = (sheet: PcSheet) => (sheet.entity.resistances ?? []).map(entry => entry.damageType);
const DESCENTS = { swim: ['Aquatic Elf Descent', 'Swim Speed', { swim: 30 }], walk: ['Wood Elf Descent', 'Fleet of Foot', { walk: 35 }] } as const;

describe('a half-elf descent', () => {
  test.each(['swim', 'walk'] as const)('its %s speed comes with the trait, goes with another and comes back, and the species asks its skills only without it', async mode => {
    const { find, origin, change, take, asked, unchanged } = await descents();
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
    // Without a color the species' own pick of one resistance is open again (C13).
    expect([resisted(third), named(third.build, red.name), await asked(dragonborn)]).toEqual([kept, [], ['lineage', 'resist-1']]);
    const last = await saveWith(build => withoutFeature(build, parent));
    expect([resisted(last), last.build.features.map(feature => feature.name)]).toEqual([kept, when === 'never' ? [] : ['Storm Ward']]);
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
    expect(species.choices.map(choice => choice.key).sort()).toEqual(['lineage', 'resist-1']);
    expect(nodes({ ...top, [below.id]: draft(blue) })[0].choices.map(choice => choice.key)).toEqual(['lineage']);
    const taken = await origin(dragonborn, middle, blue);
    expect([resisted(taken), taken.build.species?.applied?.filter(mark => mark.startsWith('replaced.'))]).toEqual([['lightning'], ['replaced.resist-1']]);
  });
});
