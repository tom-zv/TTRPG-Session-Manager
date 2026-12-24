import { describe, expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcOriginRef, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { isPcMissingLine, pcReviewLines, pcUntickedLines } from 'shared/domain/encounters/dnd5e/pcAcquire/turnedDown.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { asToken } from '../../support/http.js';
import { classRules, ID, setup } from '../../support/pcAcquireSetup.js';

// Round 4, T2: the lines an Update can still add start ticked, except the ones the player turned down (`PcSheet.turnedDownLines`)
// and the ones that would replace a value the player typed.
// `due` and `down` are the review's rows as CatalogDriftNotice ticks them, `unread` presses Update without reading it.

const CLASS = `class:${ID}` as const;

async function table() {
  const made = await setup();
  const { read, save, command, detail, gm, owner, http, campaign } = made;
  const veilId = await made.createSpell('Rune Veil');
  const spellShown = (on: boolean) => asToken(http.put(`/api/dnd5e/spells/${veilId}/visibility?campaignId=${campaign.id}`), gm.token)
    .send({ scope: 'campaign', hidden: !on }).expect(200);
  const originOf = ({ build }: PcSheet, ref: PcOriginRef) => ref === 'species' || ref === 'background' ? build[ref]! : ref === CLASS ? build.classes[0].origin : build.features.find(feature => `feature:${feature.id}` === ref)!.source;
  const review = async (ref: PcOriginRef = CLASS, token = owner.token) => {
    const sheet = await read(token);
    const option = await detail(originOf(sheet, ref).catalogId!, token);
    const missing = pcReviewLines(option, ref, { build: sheet.build, entity: sheet.entity }).filter(line => isPcMissingLine(option, line));
    const down = pcUntickedLines(sheet, ref, option, missing);
    const label = (on: boolean) => missing.filter(line => down.has(line.key) === on).map(line => line.label).sort();
    return { state: sheet.catalogStates?.[ref], due: label(false), down: label(true), keys: missing.filter(line => !down.has(line.key)).map(line => line.key) };
  };
  const update = async (keys: string[], ref: PcOriginRef = CLASS, token = owner.token) =>
    (await command({ kind: 'refreshOrigin', originRef: ref, keys, expected: { build: (await read()).revisions.build } }, token).expect(200)).body as PcSheet;
  const unread = async (ref: PcOriginRef = CLASS) => update((await review(ref)).keys, ref);
  const change = async (edit: (build: PcBuild) => PcBuild) => {
    const { build, revisions } = await read();
    return (await save({ expectedRevision: revisions.build, build: edit(build) }).expect(200)).body as PcSheet;
  };
  const resave = () => change(build => ({ ...build, story: { ...build.story, notes: `${build.story.notes ?? ''}.` } }));
  const levelTo = async (option: PcCatalogOptionDetail, level: number, leaveOut = '-') => {
    const request = made.levelTo(await read(), await detail(option.id, owner.token), level);
    return (await save({ ...request, acquire: request.acquire.map(entry => ({ ...entry, keys: entry.keys.filter(key => !key.includes(leaveOut)) })) }).expect(200)).body as PcSheet;
  };
  const marks = async () => JSON.stringify((await made.stored())!.build).match(/declined\.[^"]+/g) ?? [];
  const names = async () => {
    const { build } = await read();
    return [...build.features, ...build.pools.map(pool => ({ name: pool.label })), ...build.spellSources.flatMap(source => source.spells)].map(entry => entry.name).sort();
  };
  /** A Runeguard that also knows Rune Veil from its first level. */
  const runeguard = async () => {
    const world = await made.runeguard();
    await made.edit(world.option.id, { metadata: { ...classRules, spellSuggestions: [{ name: 'Rune Veil', source: 'ironvale', mode: 'known' }] } });
    return { ...world, option: await detail(world.option.id) };
  };
  return { ...made, spellShown, review, update, unread, change, resave, levelTo, marks, names, runeguard };
}

const without = (build: PcBuild): PcBuild => ({
  ...build, features: build.features.filter(feature => feature.name !== 'Rune Charge'), pools: [],
  spellSources: build.spellSources.map(source => ({ ...source, spells: [] })),
});
const GIVEN = ['Rune Charge', 'Rune Charges', 'Rune Veil'];

describe('an Update pressed without reading it gives what the character is due', () => {
  test('a granted spell hidden when the feat was taken, and shown since', async () => {
    const made = await table();
    await made.spellShown(false);
    const feat = await made.create({ kind: 'feat', name: 'Runic Gift', description: 'A gift.', metadata: { spellSuggestions: [{ name: 'Rune Veil', source: 'ironvale', mode: 'known' }] } });
    const { build, revisions } = await made.read();
    const taken = (await made.save({ expectedRevision: revisions.build, build, acquire: [{ optionId: feat.id, keys: [`${feat.id}:feature:${feat.id}`] }] }, made.owner.token).expect(200)).body as PcSheet;
    const ref = `feature:${taken.build.features[0].id}` as const;
    await made.resave();
    await made.spellShown(true);
    expect((await made.review(ref)).due).toContain('Rune Veil');
    await made.unread(ref);
    expect(await made.names()).toContain('Rune Veil');
    expect((await made.review(ref)).state).toBe('current');
  });

  test('a granted feature hidden at the level-up, also after another save and another level', async () => {
    const made = await table();
    const { option, strike } = await made.runeguard();
    await made.hide(strike.id);
    await made.levelTo(option, 4);
    await made.hide(strike.id, false);
    await made.resave();
    await made.levelTo(option, 5, `:feature:${strike.id}`);
    expect(await made.review()).toMatchObject({ state: 'changed', due: ['Rune Strike'], down: [] });
    await made.unread();
    expect(await made.names()).toEqual([...GIVEN, 'Rune Strike'].sort());
  });

  test('a counter and a feature an import adds to a held class', async () => {
    const made = await table();
    const { option, charge, strike } = await made.runeguard();
    await made.levelTo(option, 3);
    const ward = await made.create({ kind: 'classFeature', name: 'Rune Ward', description: 'Ward.', level: 2 });
    const { metadata } = await made.detail(option.id);
    await made.edit(option.id, {
      metadata: { ...metadata, resources: [...classRules.resources, { ...classRules.resources[0], key: 'wards', label: 'Wards' }] },
      references: [[charge.id, 1], [ward.id, 2], [strike.id, 4]].map(([optionId, level]) => ({ relation: 'progression' as const, optionId, level })),
    });
    await made.resave();
    expect(await made.review()).toMatchObject({ state: 'changed', due: ['Rune Ward', 'Wards'], down: [] });
    await made.unread();
    expect(await made.names()).toEqual([...GIVEN, 'Rune Ward', 'Wards'].sort());
  });
});

describe('a line the player turned down', () => {
  test('a feature, spell and counter deleted by hand stay off through every unread Update, and are named to nobody while nothing changed', async () => {
    const made = await table();
    const { option } = await made.runeguard();
    await made.levelTo(option, 3);
    const deleted = await made.change(without);
    expect(deleted.turnedDownLines).toBeUndefined();
    expect(JSON.stringify(deleted)).not.toContain('declined.');
    expect(await made.names()).toEqual([]);
    for (const description of ['One.', 'Two.', 'Three.']) {
      await made.edit(option.id, { description });
      expect(await made.review()).toMatchObject({ state: 'changed', due: [], down: GIVEN });
      expect(JSON.stringify((await made.read()).build)).not.toContain('declined.');
      await made.unread();
      expect(await made.names()).toEqual([]);
    }
  });

  test('a due line unticked in the review closes the notice and starts unticked at the next change; added later, its mark goes', async () => {
    const made = await table();
    const { option, strike } = await made.runeguard();
    await made.hide(strike.id);
    await made.levelTo(option, 4);
    await made.hide(strike.id, false);
    await made.update([]);
    expect(await made.review()).toMatchObject({ state: 'current', due: ['Rune Strike'] });
    await made.edit(option.id, { description: 'Changed.' });
    expect(await made.review()).toMatchObject({ state: 'changed', due: [], down: ['Rune Strike'] });
    const line = `${option.id}:feature:${strike.id}`;
    expect(await made.marks()).toEqual([`declined.${line}`]);
    await made.update([line]);
    expect([await made.marks(), await made.names()]).toEqual([[], [...GIVEN, 'Rune Strike'].sort()]);
  });

  test('left out at the level that gives it, it starts unticked', async () => {
    const made = await table();
    const { option, strike } = await made.runeguard();
    await made.levelTo(option, 4, `:feature:${strike.id}`);
    await made.edit(option.id, { description: 'Changed.' });
    expect(await made.review()).toMatchObject({ due: [], down: ['Rune Strike'] });
  });

  test('hidden since, no player reads its key, and it is still turned down once shown', async () => {
    const made = await table();
    const { option, strike } = await made.runeguard();
    await made.levelTo(option, 4, `:feature:${strike.id}`);
    await made.edit(option.id, { description: 'Changed.' });
    await made.hide(strike.id);
    expect((await made.read()).turnedDownLines).toBeUndefined();
    await made.resave();
    await made.hide(strike.id, false);
    expect(await made.review()).toMatchObject({ due: [], down: ['Rune Strike'] });
  });

  test('a request can neither add nor clear the mark', async () => {
    const made = await table();
    const { option, charge } = await made.runeguard();
    await made.levelTo(option, 3);
    const marked = (build: PcBuild, applied: string[]) => ({ ...build, classes: build.classes.map(entry => ({ ...entry, origin: { ...entry.origin, applied } })) });
    await made.change(build => marked(build, [`declined.${option.id}:feature:${charge.id}`]));
    expect(await made.marks()).toEqual([]);
    await made.change(without);
    const held = await made.marks();
    expect(held).toHaveLength(3);
    await made.change(build => marked(build, []));
    expect(await made.marks()).toEqual(held);
  });
});

describe('a line lost without being turned down', () => {
  test('Undo of a level marks nothing, and the level taken again gives the feature', async () => {
    const made = await table();
    const { option, strike } = await made.runeguard();
    await made.levelTo(option, 4);
    await made.change(build => ({ ...build, features: build.features.filter(feature => feature.source.catalogId !== strike.id),
      classes: build.classes.map(entry => ({ ...entry, level: 3 })), levels: build.levels?.slice(0, 3) }));
    expect(await made.marks()).toEqual([]);
    await made.levelTo(option, 4);
    expect(await made.names()).toContain('Rune Strike');
  });

  test('a counter that went in the save that drops another owner is due', async () => {
    const made = await table();
    const { option } = await made.runeguard();
    await made.levelTo(option, 3);
    const feat = await made.create({ kind: 'feat', name: 'Lucky', description: 'Luck.' });
    const { build, revisions } = await made.read();
    await made.save({ expectedRevision: revisions.build, build, acquire: [{ optionId: feat.id, keys: [`${feat.id}:feature:${feat.id}`] }] }).expect(200);
    await made.change(held => ({ ...held, pools: [],
      features: held.features.filter(feature => feature.name !== 'Lucky').map(feature => ({ ...feature, poolIds: [] })) }));
    expect(await made.marks()).toEqual([]);
    await made.edit(option.id, { description: 'Changed.' });
    expect(await made.review()).toMatchObject({ due: ['Rune Charges'], down: [] });
  });
});

test('the GM\'s review of a feature still hidden: Update marks it unavailable, not turned down, and it is due once shown', async () => {
  const made = await table();
  const { option, strike } = await made.runeguard();
  await made.hide(strike.id);
  await made.levelTo(option, 4);
  await made.edit(option.id, { description: 'Changed.' });
  await made.update([], CLASS, made.gm.token);
  expect(await made.marks()).toEqual([]);
  await made.hide(strike.id, false);
  expect(await made.review()).toMatchObject({ state: 'changed', due: ['Rune Strike'], down: [] });
});

test('a feat two owners give, deleted by hand, stays off for the background that grants it too', async () => {
  const made = await table();
  const tough = await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', families: ['O'] });
  const human = await made.detail((await made.create({ kind: 'species', name: 'Human', description: 'Versatile.',
    choices: [{ kind: 'feat', key: 'feat', label: 'Feat', count: 1, filter: { families: ['O'] } }] })).id);
  const farmer = await made.detail((await made.create({ kind: 'background', name: 'Farmer', description: 'Farms.', references: [{ relation: 'grant', optionId: tough.id }] })).id);
  const { build, revisions } = await made.read();
  const response = await made.save({ expectedRevision: revisions.build, build: { ...build, species: pcBuildOrigin(human), background: pcBuildOrigin(farmer) }, acquire: [{
    optionId: human.id, selections: [{ key: 'feat', selections: [{ key: `new-${tough.id}`, label: 'Tough', catalogId: tough.id }] }], keys: [`${human.id}:feature:choice.feat.${tough.id}`],
  }] });
  expect([response.status, response.body.details]).toEqual([200, undefined]);
  expect((await made.names()).filter(name => name === 'Tough')).toEqual(['Tough']);
  await made.change(held => ({ ...held, species: { ...held.species!, choices: [] }, features: held.features.filter(feature => feature.name !== 'Tough') }));
  await made.edit(farmer.id, { description: 'Farms more.' });
  expect(await made.review('background')).toMatchObject({ state: 'changed', due: [], down: ['Tough'] });
  await made.unread('background');
  expect(await made.names()).not.toContain('Tough');
});

describe('a line that would replace a value on the sheet', () => {
  /** The species as `before` taken in full, `typed` on the sheet, then the species as `after`. */
  async function updated(before: PcCatalogCreateInput['metadata'], typed: Partial<PcSheet['entity']>, after: PcCatalogCreateInput['metadata']) {
    const made = await table();
    const species = await made.detail((await made.create({ kind: 'species', name: 'Strider', description: 'Strides.', metadata: before })).id);
    const { build, entity, revisions } = await made.read();
    const linked = { ...build, species: pcBuildOrigin(species) };
    const keys = pcReviewLines(species, 'species', { build: linked, entity }).filter(line => isPcMissingLine(species, line)).map(line => line.key);
    const taken = (await made.save({ expectedRevision: revisions.build, build: linked, acquire: [{ optionId: species.id, keys }] }).expect(200)).body as PcSheet;
    if (Object.keys(typed).length) await made.save({ expectedRevision: taken.revisions.build, build: taken.build, entity: typed }).expect(200);
    await made.edit(species.id, { metadata: after });
    const review = await made.review('species');
    const sheet = await made.unread('species');
    return { due: review.due, down: review.down, entity: sheet.entity, build: sheet.build };
  }

  test.each([
    ['a walking speed typed as 40', { speeds: { walk: 30 } }, { speeds: { walk: 40 } }, { speeds: { walk: 35 } }, 'Walk speed 35 ft.'],
    ['a climbing speed typed lower', { speeds: { climb: 20 } }, { speeds: { walk: 30, climb: 15 } }, { speeds: { climb: 30 } }, 'Climb speed 30 ft.'],
    ['a climbing speed taken off', { speeds: { climb: 20 } }, { speeds: { walk: 30, climb: 0 } }, { speeds: { climb: 30 } }, 'Climb speed 30 ft.'],
    ['a darkvision typed as 90', { senses: { darkvision: 60 } }, { senses: ['Darkvision 90 ft.'] }, { senses: { darkvision: 120 } }, 'Darkvision 120 ft.'],
  ])('%s starts unticked and stays through an unread Update', async (_, before, typed, after, label) => {
    const { due, down, entity } = await updated(before, typed, after);
    expect([due, down]).toEqual([[], [label]]);
    expect(entity).toMatchObject(typed);
  });

  test.each([
    ['a walking speed', { speeds: { walk: 30 } }, { speeds: { walk: 35 } }, 'Walk speed 35 ft.', { speeds: { walk: 35 } }],
    ['the default walking speed under a first one', {}, { speeds: { walk: 35 } }, 'Walk speed 35 ft.', { speeds: { walk: 35 } }],
    ['a climbing speed', { speeds: { climb: 20 } }, { speeds: { climb: 30 } }, 'Climb speed 30 ft.', { speeds: { climb: 30 } }],
    ['a first climbing speed', {}, { speeds: { climb: 30 } }, 'Climb speed 30 ft.', { speeds: { climb: 30 } }],
    ['a darkvision', { senses: { darkvision: 60 } }, { senses: { darkvision: 120 } }, 'Darkvision 120 ft.', { senses: ['darkvision 120 ft.'] }],
  ])('%s still as the species gave it starts ticked and follows', async (_, before, after, label, entity) => {
    expect(await updated(before, {}, after)).toMatchObject({ due: [label], down: [], entity });
  });

  test('a feat that raises a typed darkvision by more than before starts ticked, and an unread Update keeps the typed base', async () => {
    const made = await table();
    const senseEffects = (distance: number) => ({ senseEffects: [{ sense: 'darkvision' as const, mode: 'add' as const, distance, grantId: 'sight' }] });
    const feat = await made.detail((await made.create({ kind: 'feat', name: 'Keen Sight', description: 'Sees far.', metadata: senseEffects(30) })).id);
    const { build, revisions } = await made.read();
    const typed = (await made.save({ expectedRevision: revisions.build, build, entity: { senses: ['Darkvision 60 ft.'] } }).expect(200)).body as PcSheet;
    const taken = (await made.save({ expectedRevision: typed.revisions.build, build: typed.build, acquire: [{ optionId: feat.id, keys: [`${feat.id}:feature:${feat.id}`, `${feat.id}:sense:sight.30`] }] }).expect(200)).body as PcSheet;
    expect(taken.entity.senses).toEqual(['Darkvision 90 ft.']);
    const ref = `feature:${taken.build.features.find(feature => feature.source.catalogId === feat.id)!.id}` as const;
    await made.edit(feat.id, { metadata: senseEffects(60) });
    expect(await made.review(ref)).toMatchObject({ due: ['Darkvision +60 ft.'], down: [] });
    expect((await made.unread(ref)).entity.senses).toEqual(['Darkvision 120 ft.']);
  });

  test('a half proficiency typed on the sheet stays half', async () => {
    const made = await table();
    const species = await made.detail((await made.create({ kind: 'species', name: 'Strider', description: 'Strides.' })).id);
    await made.change(build => ({ ...build, species: pcBuildOrigin(species), skills: { ...build.skills, stealth: { rank: 'half' } } }));
    await made.edit(species.id, { metadata: { proficiencies: [
      { kind: 'skill', value: 'stealth', label: 'Stealth', grantId: 'stealth' }, { kind: 'skill', value: 'arcana', label: 'Arcana', grantId: 'arcana' }] } });
    expect(await made.review('species')).toMatchObject({ due: ['Arcana'], down: ['Stealth'] });
    expect((await made.unread('species')).build.skills).toMatchObject({ stealth: { rank: 'half' }, arcana: { rank: 'proficient' } });
  });
});
