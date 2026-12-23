import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcChange } from 'shared/DTO/pcSheets/changePlan.js';
import type { PcAcquireRequest, PcBuild, PcFeature, PcFeatureChoice, PcManualPoolId, PcOriginRef, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { asToken } from '../../support/http.js';
import { pinnedWorld } from '../../support/pinnedPcCatalog.js';
import { catalogIds } from '../../support/pcAcquireSetup.js';

// A species' or background's printed text is one entry on the sheet, through the build saves and the client's own preview.
// The records are the pinned 5etools ones (01b77a4f: backgrounds.json, races.json), trimmed to what the importer reads.

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type Preview = (
  base: { build: PcBuild; entity: PcSheet['entity']; previous?: PcBuild; stored?: PcBuild }, items: { optionId: number }[], answers: { ticks: object; choices: object },
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> },
) => { requests: PcAcquireRequest[]; build: PcBuild; loading: boolean; invalid: boolean };

const records = {
  feats: [{ name: 'Tough', source: 'PHB', page: 170, entries: ['Your hit point maximum increases by an amount equal to twice your level.'] }],
  backgrounds: [
    { name: 'Anthropologist', source: 'ToA', page: 191, skillProficiencies: [{ insight: true, religion: true }], languageProficiencies: [{ anyStandard: 2 }], entries: [
      { type: 'entries', name: 'Feature: Adept Linguist', entries: ['You can communicate with humanoids who don\'t speak any language you know.'] },
    ] },
    { name: 'Sage', source: 'PHB', page: 137, skillProficiencies: [{ arcana: true, history: true }], languageProficiencies: [{ anyStandard: 2 }], entries: [
      { type: 'entries', name: 'Feature: Researcher', entries: ['When you attempt to learn or recall a piece of lore, you often know where to obtain it.'] },
    ] },
    { name: 'Wildspacer', source: 'AAG', page: 8, feats: [{ 'tough|phb': true }], skillProficiencies: [{ athletics: true, survival: true }], entries: [
      { type: 'entries', name: 'Feature: Wildspace Adaptation', entries: ['You gain the {@feat Tough} feat.'] },
      { type: 'entries', name: 'Suggested Characteristics', entries: ['You have seen the void.'] },
    ] },
  ],
  races: [
    { name: 'Dwarf', source: 'PHB', page: 18, size: ['M'], speed: 25, ability: [{ con: 2 }], darkvision: 60, entries: [
      { name: 'Dwarven Resilience', type: 'entries', entries: ['You have advantage on saving throws against poison.'] },
    ] },
    { name: 'Elf', source: 'MPMM', size: ['M'], speed: 30, entries: [{ name: 'Fey Ancestry', type: 'entries', entries: ['You have advantage on saves against charm.'] }] },
    { name: 'Triton', source: 'MPMM', size: ['M'], speed: { walk: 30, swim: 30 }, entries: [{ name: 'Amphibious', type: 'entries', entries: ['You can breathe air and water.'] }] },
  ],
  subraces: [
    { name: 'Hill', source: 'PHB', raceName: 'Dwarf', raceSource: 'PHB', ability: [{ wis: 1 }], entries: [{ name: 'Dwarven Toughness', type: 'entries', entries: ['Your hit point maximum increases by 1.'] }] },
    { name: 'Mountain', source: 'PHB', raceName: 'Dwarf', raceSource: 'PHB', ability: [{ str: 2 }], entries: [{ name: 'Dwarven Armor Training', type: 'entries', entries: ['You have proficiency with light and medium armor.'] }] },
  ],
};

async function world() {
  const made = await pinnedWorld(records);
  const { option, read, save, owner, gm, stored, command } = made;
  const [anthropologist, sage, dwarf, elf] = [await option('background', 'Anthropologist'), await option('background', 'Sage'), await option('species', 'Dwarf'), await option('species', 'Elf')];
  const triton = await option('species', 'Triton');
  const lineage = dwarf.choices.find(choice => choice.kind === 'lineage');
  if (lineage?.kind !== 'lineage') throw new Error('The Dwarf has no lineage choice.');
  const lineages = await Promise.all(lineage.options.map(target => made.detail(target.id)));
  const [hill, mountain] = ['Hill', 'Mountain'].map(name => lineages.find(target => target.name.includes(name))!);
  const options = new Map([anthropologist, sage, dwarf, elf, triton, ...lineages].map(entry => [entry.id, entry]));
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: Preview };

  const texts = (build: PcBuild) => build.features.map(feature => feature.name);
  const shape = ({ name, category, choices, paragraphs, source }: PcFeature) => ({ name, category, choices, paragraphs, source });
  /** Saves what the client's preview of these items sends, and checks that it showed the features the save left. */
  const previewed = async (build: PcBuild, items: { optionId: number }[], choices: object = {}, entity: object = {}, token = owner.token) => {
    const sheet = await read(token);
    const preview = previewAcquire({ build, entity: { ...sheet.entity, ...entity }, stored: sheet.build }, items, { ticks: {}, choices }, { options, failed: new Set() });
    expect([preview.loading, preview.invalid]).toEqual([false, false]);
    const response = await save({ expectedRevision: sheet.revisions.build, build, acquire: preview.requests, ...(Object.keys(entity).length ? { entity } : {}) }, token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    const after = await read(token);
    expect(after.build.features.map(shape)).toEqual(preview.build.features.map(shape));
    return after;
  };
  /** Takes, swaps or resets (`to` undefined) an origin as the change preview does. */
  const change = async (kind: 'species' | 'background', to?: PcCatalogOptionDetail, token = owner.token) => {
    const sheet = await read(token);
    const plan = resolveChangePlan(sheet, { kind, ...(to ? { to: pcBuildOrigin(to) } : {}) } as PcChange, options);
    const { abilityScores } = plan.entity;
    return { plan, sheet: await previewed(plan.build, to ? [{ optionId: to.id }] : [], {}, { abilityScores }, token) };
  };
  const pickLineage = async (target: PcCatalogOptionDetail) => {
    const picks = [{ key: `${target.id}`, label: target.name, catalogId: target.id }];
    return previewed((await read()).build, [{ optionId: dwarf.id }], { [`${dwarf.id}`]: { [lineage.key]: { picks, dirty: true } } });
  };
  /** A character saved before origins kept their text. */
  const older = async (ids = [anthropologist.id, dwarf.id]) => {
    const sheet = await read();
    const old = new Set(ids);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(({ source }) => !old.has(source.catalogId!)) } }).expect(200);
    return read();
  };
  const update = async (originRef: PcOriginRef, token = owner.token) => {
    const sheet = await read(token);
    return command({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build } }, token);
  };
  const unchanged = async () => {
    const before = await stored();
    for (const token of [owner.token, gm.token]) {
      const sheet = await read(token);
      await save({ expectedRevision: sheet.revisions.build, build: sheet.build }, token).expect(200);
    }
    expect((await stored())?.build).toEqual(before?.build);
  };
  return { ...made, anthropologist, sage, dwarf, elf, triton, hill, mountain, texts, options, previewed, change, pickLineage, older, update, unchanged };
}

describe('the text of a background', () => {
  test('comes once with the background, gives nothing, goes with a swap, and Reset leaves none', async () => {
    const { change, read, anthropologist, sage, texts, unchanged } = await world();
    const before = await read();
    const taken = (await change('background', anthropologist)).sheet;
    expect(taken.build.features).toEqual([expect.objectContaining({
      name: 'Anthropologist', category: 'background', choices: [], source: { name: 'Anthropologist', book: 'ToA', page: 191, catalogId: anthropologist.id, catalogRevision: anthropologist.revision },
      paragraphs: [expect.stringContaining('Adept Linguist')],
    })]);
    expect(taken.build.features[0]).not.toHaveProperty('acquiredAtLevel');
    expect([taken.entity.abilityScores, taken.entity.hp]).toEqual([before.entity.abilityScores, before.entity.hp]);
    await unchanged();

    const swap = await change('background', sage);
    expect(swap.plan.removes.filter(row => row.what === 'feature').map(row => row.label)).toEqual(['Anthropologist']);
    expect(texts(swap.sheet.build)).toEqual(['Sage']);
    expect([swap.sheet.build.skills.insight?.rank, swap.sheet.build.skills.arcana?.rank]).toEqual(['none', 'proficient']);
    await unchanged();

    const reset = (await change('background')).sheet;
    expect([reset.build.background, reset.build.features, reset.build.skills.arcana?.rank]).toEqual([undefined, [], 'none']);
  });

  test.each([
    ['none of its skills', {}, true], ['one of its skills', { arcana: { rank: 'proficient' } }, true], ['both of its skills', { arcana: { rank: 'proficient' }, history: { rank: 'proficient' } }, true],
    ['none of its skills, before its text was kept', {}, false],
  ] as const)('stays as it is when the held background is taken again, with %s held before', async (_, skills, kept) => {
    const { change, read, save, owner, sage, older } = await world();
    const start = await read();
    await save({ expectedRevision: start.revisions.build, build: { ...start.build, skills } }, owner.token).expect(200);
    const first = (await change('background', sage)).sheet;
    expect(first.build.features).toEqual([expect.objectContaining({ name: 'Sage' })]);
    const held = kept ? first.build.features : (await older([sage.id])).build.features;
    for (let again = 0; again < 2; again++) {
      const { plan, sheet } = await change('background', sage);
      expect(plan.removes.filter(row => row.what === 'feature')).toEqual([]);
      expect(sheet.build.features).toEqual(held);
    }
    if (!kept) return;
    const mine = [{ ...held[0], paragraphs: ['Mine.'], sourceParagraphs: held[0].paragraphs }];
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: mine } }, owner.token).expect(200);
    expect((await change('background', sage)).sheet.build.features).toEqual(mine);
  });

  test.each([true, false])('stays as it is when a background with a custom part is taken anew as a whole, with its text held: %s', async kept => {
    const { change, read, save, owner, sage, older } = await world();
    await change('background', sage);
    if (!kept) await older([sage.id]);
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: { ...sheet.build.background!, custom: { skills: ['insight', 'medicine'] } } } }, owner.token).expect(200);
    const { features } = (await read()).build;
    expect(features).toHaveLength(kept ? 1 : 0);
    const { plan, sheet: retaken } = await change('background', sage);
    expect(plan.removes.filter(row => row.what === 'feature')).toEqual([]);
    expect([retaken.build.background?.custom, retaken.build.features]).toEqual([undefined, features]);
  });

  test('goes on the server too when a save drops the background without the client\'s plan', async () => {
    const { change, read, save, owner, anthropologist, sage, texts } = await world();
    const taken = (await change('background', anthropologist)).sheet;
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, background: pcBuildOrigin(sage) } }, owner.token).expect(200);
    const swapped = await read();
    expect([texts(swapped.build), swapped.build.skills.insight?.rank]).toEqual([['Sage'], 'none']);
  });

  test('is untouched by a level gained and undone', async () => {
    const { change, read, save, create, detail, levelTo, undo, anthropologist } = await world();
    const taken = (await change('background', anthropologist)).sheet;
    const fighter = await detail((await create({ kind: 'class', name: 'Warden', description: 'Guards.', metadata: { hitDie: { count: 1, faces: 10 } } })).id);
    await save(levelTo(await read(), fighter, 2)).expect(200);
    expect((await read()).build.features).toEqual(taken.build.features);
    expect((await undo(1, [fighter, anthropologist])).build.features).toEqual(taken.build.features);
  });

  test('stays as the player\'s own when they changed it, and one typed by hand stands for it', async () => {
    const { change, read, save, owner, anthropologist, sage } = await world();
    const taken = (await change('background', anthropologist)).sheet;
    const [entry] = taken.build.features;
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [{ ...entry, paragraphs: ['Mine.'], sourceParagraphs: entry.paragraphs }] } }, owner.token).expect(200);

    const swap = await change('background', sage);
    expect(swap.plan.keeps).toEqual([expect.objectContaining({ what: 'feature', label: 'Anthropologist', kept: 'customText' })]);
    const kept = swap.sheet.build.features.find(feature => feature.id === entry.id)!;
    expect([kept.paragraphs, kept.source, kept.sourceParagraphs]).toEqual([['Mine.'], { name: 'Anthropologist', book: 'ToA', page: 191 }, undefined]);

    // Taken again, their own text of that name is the copy.
    const back = (await change('background', anthropologist)).sheet;
    expect(back.build.features.map(feature => [feature.name, feature.paragraphs])).toEqual([['Anthropologist', ['Mine.']]]);
    expect((await read()).build.features).toHaveLength(1);
  });

  test('reaches a character held from before only by an explicit Update, once', async () => {
    const { change, older, update, edit, unchanged, read, anthropologist, texts } = await world();
    await change('background', anthropologist);
    const old = await older();
    expect(old.build.features).toEqual([]);
    await unchanged();
    expect(old.catalogStates).toEqual({ background: 'current' });

    await edit(anthropologist.id, { description: 'You studied cultures.' });
    expect((await read()).catalogStates).toEqual({ background: 'changed' });
    await update('background').then(response => expect(response.status).toBe(200));
    const updated = await read();
    expect(updated.build.features.map(feature => [feature.name, feature.paragraphs.join(' ')])).toEqual([['Anthropologist', expect.stringContaining('You studied cultures.')]]);
    await unchanged();

    // A later change is one notice, the background's, and its Update moves the held entry on.
    await edit(anthropologist.id, { description: 'You studied peoples.' });
    const [entry] = updated.build.features;
    expect((await read()).catalogStates).toEqual({ background: 'changed', [`feature:${entry.id}`]: 'current' });
    await update('background');
    const again = await read();
    expect([texts(again.build), again.build.features[0].id, again.build.features[0].paragraphs.join(' ')]).toEqual([['Anthropologist'], entry.id, expect.stringContaining('You studied peoples.')]);
    expect(again.build.skills).toEqual(old.build.skills);
  });

  test.each(['owner', 'gm'] as const)('leaves out a printed part that names a feat hidden in the campaign, taken by the %s', async who => {
    const { option, hide, read, save, [who]: { token } } = await world();
    const wildspacer = await option('background', 'Wildspacer');
    const tough = await option('feat', 'Tough');
    await hide(tough.id);
    const sheet = await read(token);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: pcBuildOrigin(wildspacer) } }, token).expect(200);
    const seen = await read();
    expect(seen.build.features).toEqual([expect.objectContaining({ name: 'Wildspacer', paragraphs: ['Suggested Characteristics. You have seen the void.'] })]);
    expect(JSON.stringify(seen)).not.toContain('Tough');
  });

  test('of a background hidden since is the copy the player keeps, without its link, and a swap still takes it', async () => {
    const { change, hide, read, save, owner, gm, anthropologist, sage, texts, unchanged, update } = await world();
    await change('background', anthropologist);
    await hide(anthropologist.id);
    const seen = await read(owner.token);
    expect([seen.build.features[0].paragraphs.length, seen.build.features[0].source, catalogIds(seen.build)]).toEqual([1, { name: 'Anthropologist', book: 'ToA', page: 191 }, []]);
    expect(catalogIds((await read(gm.token)).build)).toEqual([anthropologist.id, anthropologist.id]);
    await unchanged();
    await update('background');
    expect(texts((await read()).build)).toEqual(['Anthropologist']);

    // The player's client cannot tell this copy from a typed one, so its preview still shows it; the save knows the link.
    const held = await read(owner.token);
    await save({ expectedRevision: held.revisions.build, build: { ...held.build, background: pcBuildOrigin(sage) } }, owner.token).expect(200);
    expect(texts((await read()).build)).toEqual(['Sage']);
  });
});

describe('the text of a species', () => {
  test('is there without a lineage and gives nothing twice; its own effects stay the species\'', async () => {
    const { change, elf, dwarf, texts, unchanged, read } = await world();
    const taken = (await change('species', elf)).sheet;
    expect(taken.build.features).toEqual([expect.objectContaining({ name: 'Elf', category: 'species', paragraphs: expect.arrayContaining([expect.stringContaining('Fey Ancestry')]) })]);
    await unchanged();
    expect(texts((await change('species', dwarf)).sheet.build)).toEqual(['Dwarf']);
    expect((await read()).build.features[0].source).not.toHaveProperty('applied');
  });

  test('linked again by hand gives nothing a second time and leaves with the species', async () => {
    const { change, read, save, owner, triton, texts, unchanged } = await world();
    const taken = (await change('species', triton)).sheet;
    expect(taken.build.species?.applied).toContainEqual(expect.stringContaining('fixedSpeed'));
    const [entry] = taken.build.features;
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, owner.token).expect(200);
    const without = await read();
    expect(without.build.features).toEqual([]);
    await save({ expectedRevision: without.revisions.build, build: { ...without.build, features: [entry] } }, owner.token).expect(200);
    const again = await read();
    expect([again.build.features, again.entity]).toEqual([[entry], taken.entity]);
    await unchanged();
    expect(texts((await change('species')).sheet.build)).toEqual([]);
  });

  test('is one copy when the lineage is picked later, changed and removed', async () => {
    const { change, pickLineage, read, save, owner, dwarf, hill, mountain, texts, unchanged } = await world();
    expect(texts((await change('species', dwarf)).sheet.build)).toEqual(['Dwarf']);
    const copies = (build: PcBuild) => build.features.filter(feature => feature.paragraphs.some(text => text.includes('Dwarven Resilience'))).length;

    const picked = await pickLineage(hill);
    expect([texts(picked.build), copies(picked.build)]).toEqual([[hill.name], 1]);
    await unchanged();
    const changed = await pickLineage(mountain);
    expect([texts(changed.build), copies(changed.build)]).toEqual([[mountain.name], 1]);
    await unchanged();

    await save({ expectedRevision: changed.revisions.build, build: { ...changed.build, features: [] } }, owner.token).expect(200);
    const removed = await read();
    expect([texts(removed.build), copies(removed.build)]).toEqual([['Dwarf'], 1]);
    await unchanged();
    expect((await change('species')).sheet.build.features).toEqual([]);
  });

  test('an Update of a species whose lineage is held, hidden or not, adds no second copy', async () => {
    const { change, pickLineage, edit, update, hide, read, dwarf, hill, mountain, texts } = await world();
    await change('species', dwarf);
    await pickLineage(hill);
    for (const hidden of [[], [hill.id, mountain.id]]) {
      for (const id of hidden) await hide(id);
      await edit(dwarf.id, { description: `Bold and hardy. ${hidden.length}` });
      expect((await update('species')).status).toBe(200);
      expect(texts((await read()).build)).toEqual([hill.name]);
    }
  });

  test('beside a lineage stays through an unchanged save with the player\'s name, pin and counter, and is added there by hand', async () => {
    const { change, pickLineage, previewed, read, save, owner, stored, dwarf, hill, texts, unchanged } = await world();
    const [entry] = (await change('species', dwarf)).sheet.build.features;
    const picked = await pickLineage(hill);
    expect(texts(picked.build)).toEqual([hill.name]);
    // Features > Add of the species' text: the dialog says it adds the text only.
    const byHand = { ...entry, id: 'by-hand' as PcFeature['id'], acquiredAtLevel: 1 };
    await previewed({ ...picked.build, features: [...picked.build.features, byHand] }, []);
    expect(texts((await read()).build)).toEqual([hill.name, 'Dwarf']);

    const sheet = await read();
    const pool = { id: 'manual-stone' as PcManualPoolId, label: 'Stonecunning', capacity: 3, source: { name: 'Dwarf' }, recovery: [] };
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, pools: [...sheet.build.pools, pool],
      features: sheet.build.features.map(feature => feature.id === byHand.id ? { ...feature, name: 'My dwarf notes', pinned: true, poolIds: [pool.id] } : feature) } }, owner.token).expect(200);
    const before = await stored();
    await unchanged();
    expect((await stored())?.build_revision).toBe(before?.build_revision);
    expect((await read()).build.pools).toContainEqual(expect.objectContaining({ id: pool.id, capacity: 3 }));
  });

  test('with a counter of the player\'s stays when the lineage is taken later', async () => {
    const { change, pickLineage, save, owner, dwarf, hill, texts } = await world();
    const taken = (await change('species', dwarf)).sheet;
    const pool = { id: 'manual-stone' as PcManualPoolId, label: 'Stonecunning', capacity: 3, source: { name: 'Dwarf' }, recovery: [] };
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, pools: [pool], features: [{ ...taken.build.features[0], poolIds: [pool.id] }] } }, owner.token).expect(200);
    const picked = await pickLineage(hill);
    expect([texts(picked.build), picked.build.pools.map(row => row.id)]).toEqual([['Dwarf', hill.name], [pool.id]]);
  });

  test('stays beside a homebrew lineage, which prints only its own, taken later or in the same save', async () => {
    const { create, detail, change, previewed, read, options, texts, unchanged } = await world();
    const deep = await detail((await create({ kind: 'lineage', name: 'Deep Stoneborn', description: 'You see in the dark.' })).id);
    const stoneborn = await detail((await create({ kind: 'species', name: 'Stoneborn', description: 'You can meld with stone.',
      choices: [{ kind: 'lineage', key: 'lineage', label: 'Lineage', count: 1, optionIds: [deep.id] }] })).id);
    for (const entry of [deep, stoneborn]) options.set(entry.id, entry);
    const answer = { [`${stoneborn.id}`]: { lineage: { picks: [{ key: `${deep.id}`, label: deep.name, catalogId: deep.id }], dirty: true } } };
    await change('species', stoneborn);
    const later = await previewed((await read()).build, [{ optionId: stoneborn.id }], answer);
    expect(texts(later.build)).toEqual(['Stoneborn', 'Deep Stoneborn']);
    await unchanged();

    expect((await change('species')).sheet.build.features).toEqual([]);
    const together = await previewed({ ...(await read()).build, species: pcBuildOrigin(stoneborn) }, [{ optionId: stoneborn.id }], answer);
    expect(texts(together.build).sort()).toEqual(['Deep Stoneborn', 'Stoneborn']);
  });

  test('taken with its lineage in one save leaves the lineage\'s copy alone', async () => {
    const { read, save, owner, asks, dwarf, hill, texts } = await world();
    const sheet = await read();
    const build = { ...sheet.build, species: pcBuildOrigin(dwarf) };
    const lineage: PcFeatureChoice = { key: 'lineage', selections: [{ key: 'pick-1', label: hill.name, catalogId: hill.id }] };
    await asToken(save({ expectedRevision: sheet.revisions.build, build, acquire: [asks({ build, entity: sheet.entity }, dwarf, [lineage])] }), owner.token).expect(200);
    expect(texts((await read()).build)).toEqual([hill.name]);
  });
});

// Features offers a character from before the text was kept what is missing: a save that asks for it (`originTexts`).
describe('asking for the missing text', () => {
  const ask = async ({ read, save }: Awaited<ReturnType<typeof world>>, token: string, revision?: number) => {
    const sheet = await read(token);
    return save({ expectedRevision: revision ?? sheet.revisions.build, build: sheet.build, originTexts: true }, token);
  };

  test.each(['owner', 'gm'] as const)('adds what a character held from before lacks, once, asked by the %s', async who => {
    const made = await world();
    const { change, older, read, anthropologist, dwarf, texts, unchanged } = made;
    await change('background', anthropologist);
    await change('species', dwarf);
    const old = await older();
    expect(old.build.features).toEqual([]);
    await unchanged();

    const { token } = made[who];
    expect((await ask(made, token)).status).toBe(200);
    const added = await read();
    expect(texts(added.build)).toEqual(['Dwarf', 'Anthropologist']);
    expect(added.build.features.map(feature => feature.paragraphs.length > 0)).toEqual([true, true]);
    expect((await ask(made, token)).status).toBe(200);
    expect((await read()).build.features).toEqual(added.build.features);
    expect((await ask(made, token, old.revisions.build)).status).toBe(409);

    // Deleted, it is missing again: only that one comes back.
    const sheet = await read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.slice(1) } }, made.owner.token).expect(200);
    expect(texts((await read()).build)).toEqual(['Anthropologist']);
    expect((await ask(made, token)).status).toBe(200);
    expect(texts((await read()).build)).toEqual(['Anthropologist', 'Dwarf']);
  });

  test('gives no text of a hidden origin, nor of a species whose lineage is held', async () => {
    const made = await world();
    const { change, pickLineage, older, hide, read, anthropologist, dwarf, hill, texts } = made;
    await change('background', anthropologist);
    await change('species', dwarf);
    await pickLineage(hill);
    await older([anthropologist.id]);
    await hide(anthropologist.id);
    for (const token of [made.gm.token, made.owner.token]) {
      expect((await ask(made, token)).status).toBe(200);
      expect(texts((await read()).build)).toEqual([hill.name]);
      expect(JSON.stringify((await read()).build.features)).not.toContain('Adept Linguist');
    }
  });
});
