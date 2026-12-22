import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeature, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { outsideFeatureId, resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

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
