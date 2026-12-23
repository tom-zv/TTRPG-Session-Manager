import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcEligibilityPage } from 'shared/DTO/pcCatalog/eligibility.js';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcFeature, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { asiFeatId } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';
import { asToken } from '../../support/http.js';

// D2 marks and D4 exchanges on the pinned records (01b77a4f): XPHB p153 Eldritch Invocations, TCE p80 Fighting Initiate.
const pinned = existsSync(join(pinnedData, 'class/class-warlock.json'));

function records(file: string, field: string, ...names: [name: string, source: string][]): object[] {
  const found = (JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as Record<string, { name: string; source: string }[]>)[field]
    .filter(record => names.some(([name, source]) => record.name === name && record.source === source));
  if (found.length !== names.length) throw new Error(`Missing records in ${file}.`);
  return found;
}

async function world() {
  const made = await pinnedWorld({
    classFile: pinnedClasses(['warlock', 'XPHB']),
    optionalFeatures: records('optionalfeatures.json', 'optionalfeature',
      ['Armor of Shadows', 'PHB'], ['Armor of Shadows', 'XPHB'], ['Eldritch Mind', 'XPHB'], ['Mask of Many Faces', 'XPHB'],
      ['Agonizing Blast', 'XPHB'], ['Defense', 'PHB'], ['Dueling', 'PHB']),
    feats: records('feats.json', 'feat', ['Fighting Initiate', 'TCE']),
  });
  const warlock = await made.option('class', 'Warlock');
  const offers = warlock.choices.flatMap(choice => choice.kind === 'optionalFeature' ? [choice] : []);
  const [first, second] = [1, 2].map(level => offers.find(choice => choice.level === level)!);
  const byName = async (name: string, source = 'XPHB') => {
    const found = [];
    for (let id = 1; id < 400 && found.length === 0; id++) {
      const option = await made.detail(id).catch(() => undefined);
      if (option?.name === name && option.source === source) found.push(option);
    }
    return found[0] as PcCatalogOptionDetail;
  };
  const link = (option: PcCatalogOptionDetail): [string, string, { catalogId: number }] => [`new-${option.id}`, option.name, { catalogId: option.id }];
  /** What the player picked, and the feat: not the class's own features. */
  const held = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.from?.choice.startsWith('optionalfeatureProgression') || feature.category === 'feat')
    .map(feature => feature.name).sort();
  /** As the Build page sends a changed answer: the old pick's feature goes in the same save. */
  const without = (sheet: PcSheet, name: string) => withoutFeature(sheet.build, sheet.build.features.find(feature => feature.name === name)!.id);
  const eligible = async (body: object) => (await asToken(made.http.post(`/api/dnd5e/pc-options/eligible?campaignId=${made.campaign.id}`), made.owner.token)
    .send({ classes: [], includeUnmet: true, limit: 100, ...body }).expect(200)).body as PcEligibilityPage;
  return { ...made, warlock, first, second, byName, link, held, without, eligible };
}

describe.skipIf(!pinned)('a saved answer exchanged', () => {
  test('an invocation exchanged at a level saves, reloads and goes once with that level', async () => {
    const { warlock, first, second, byName, link, held, without, levelTo, read, save, saved, asks, undo } = await world();
    const [shadows, mind, mask] = [await byName('Armor of Shadows'), await byName('Eldritch Mind'), await byName('Mask of Many Faces')];
    await save(levelTo(await read(), warlock, 1)).expect(200);
    await saved([{ ...asks(await read(), warlock, [picks(first.key, link(shadows))]) }]);
    await save(levelTo(await read(), warlock, 2)).expect(200);
    const atTwo = await saved([asks(await read(), warlock, [picks(second.key, link(mind), link(mask))])]);
    expect(held(atTwo)).toEqual([shadows.name, mind.name, mask.name].sort());

    // Level 2: the level-1 answer is changed in place (XPHB p153), and Mind, held already, is picked a second time.
    const before = await read();
    const build = without(before, shadows.name);
    await saved([asks({ ...before, build }, warlock, [picks(first.key, link(mind))])], { build });
    const exchanged = await read();
    expect(held(exchanged)).toEqual([mind.name, mind.name, mask.name].sort());

    const undone = await undo(2, [warlock, shadows, mind, mask]);
    expect(held(undone)).toEqual([mind.name]);
    expect(undone.build.classes[0].origin.choices?.filter(answer => answer.key === first.key || answer.key === second.key)
      .map(answer => [answer.key, answer.selections.map(pick => pick.label)])).toEqual([[first.key, [mind.name]]]);
  });

  test('a feat\'s own style is exchanged, reloads and goes once with the level that took the feat', async () => {
    const { warlock, byName, link, levelTo, read, save, saved, asks, undo } = await world();
    const [initiate, defense, dueling] = [await byName('Fighting Initiate', 'TCE'), await byName('Defense', 'PHB'), await byName('Dueling', 'PHB')];
    const style = initiate.choices.find(choice => choice.kind === 'optionalFeature')!;
    await save(levelTo(await read(), warlock, 4)).expect(200);
    const start = await read();
    // Taken as the level 4 feat, as the Level stop adds it.
    const id = asiFeatId(4) as PcFeature['id'];
    const added = { ...start.build, features: [...start.build.features,
      { id, name: initiate.name, source: pcCatalogOrigin(initiate), category: 'feat' as const, acquiredAtLevel: 4, choices: [], paragraphs: [] }] };
    await saved([asks({ ...start, build: added }, initiate, [picks(style.key, link(defense))], id)], { build: added });
    // The style is the feat's saved answer, with no feature of its own.
    const styles = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.source.catalogId === initiate.id)
      .map(feature => feature.choices.flatMap(answer => answer.selections.map(pick => pick.label)));
    expect(styles(await read())).toEqual([[defense.name]]);

    await saved([asks(await read(), initiate, [picks(style.key, link(dueling))], id)]);
    expect(styles(await read())).toEqual([[dueling.name]]);
    expect((await read()).build.features.filter(feature => feature.source.catalogId === defense.id || feature.source.catalogId === dueling.id)).toEqual([]);

    const undone = await undo(4, [warlock, initiate, defense, dueling]);
    expect(styles(undone)).toEqual([]);
    expect(undone.build.features.map(feature => feature.name))
      .toEqual(start.build.features.filter(feature => (feature.level ?? 0) < 4).map(feature => feature.name));
  });
});

test.skipIf(!pinned)('a held option is marked in another printing too, a repeatable one is not, and nothing is left out', async () => {
  const { byName, eligible } = await world();
  const [shadows, older, blast, mind] = [await byName('Armor of Shadows'), await byName('Armor of Shadows', 'PHB'),
    await byName('Agonizing Blast'), await byName('Eldritch Mind')];
  const ids = [shadows.id, older.id, blast.id, mind.id];
  const held = [{ id: shadows.id, name: shadows.name }, { id: blast.id, name: blast.name }];
  const page = await eligible({ ids, held });
  expect(page.rows.map(row => row.id)).toEqual(ids);
  expect(page.takenIds).toEqual([shadows.id, older.id]);
  expect((await eligible({ ids, held: [] })).takenIds).toBeUndefined();
});
