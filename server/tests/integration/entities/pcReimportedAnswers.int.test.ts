import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld, type PinnedRecords } from '../../support/pinnedPcCatalog.js';

// An answer saved on a character outlives an import that offers the choice differently. Against the pinned 5etools
// records (CATALOG_CACHE, or server/.cache/5etools), skipped without them.

type Record5e = { name: string; source: string; featureType?: string[] };
const read = (file: string) => JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as Record<string, Record5e[]>;

// The 2024 Bard's College of Swords is a copy of the 2014 Bard's, and grants the features printed for that one.
const bard = () => {
  const classFile = pinnedClasses(['bard', 'XPHB', 'Swords|XGE']);
  const file = JSON.parse(readFileSync(join(pinnedData, 'class/class-bard.json'), 'utf8')) as Record<string, { classSource: string; shortName?: string; subclassShortName?: string }[]>;
  classFile.subclass.push(...file.subclass.filter(entry => entry.classSource === 'PHB' && entry.shortName === 'Swords'));
  classFile.subclassFeature.push(...file.subclassFeature.filter(entry => entry.classSource === 'PHB' && entry.subclassShortName === 'Swords'));
  return classFile;
};

const named = (file: string, key: string, source: string[], names: string[]) =>
  read(file)[key].filter(entry => source.includes(entry.source) && names.includes(entry.name));
const STYLES = ['Dueling', 'Two-Weapon Fighting'];
const FEATS = ['Lucky', 'Magic Initiate', 'Skilled', 'Alert', 'Tough'];

const backgrounds = (): PinnedRecords => ({
  backgrounds: named('backgrounds.json', 'background', ['BMT'], ['Rewarded', 'Ruined']),
  feats: named('feats.json', 'feat', ['PHB', 'XPHB'], FEATS),
});

const NORMAL = createSourceFilter({});
const WIDER = createSourceFilter({ exclude: [], includeReprinted: true });

const records = (): PinnedRecords => ({
  classFile: bard(), throughLevel: 3,
  feats: named('feats.json', 'feat', ['XPHB'], STYLES),
  optionalFeatures: read('optionalfeatures.json').optionalfeature.filter(entry => entry.featureType?.includes('FS:B')),
});

describe.skipIf(!existsSync(pinnedData))('an answer saved before a re-import', () => {
  test.each([
    ['the wider import, then the normal one', WIDER, NORMAL, 'optionalFeature', 'Dueling', 'catalog'],
    ['the normal import, then the wider one', NORMAL, WIDER, 'feat', 'Two-Weapon Fighting', 'optionalFeature'],
  ] as const)('a College of Swords style and the subclass answer stay through %s and Update', async (_, first, then, kind, name, offeredThen) => {
    const app = await pinnedWorld({});
    await app.load(records(), {}, first);
    const bard = await app.option('class', 'Bard');
    const swords = await app.option('subclass', 'College of Swords');
    const picked = await app.option(kind, name);
    const style = swords.choices.find(choice => choice.kind === 'catalog' || choice.kind === 'optionalFeature')!;
    await app.save(app.levelTo(await app.read(), bard, 3)).expect(200);
    const sheet = await app.read();
    const build = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(swords) })) };
    await app.saved([app.asks({ ...sheet, build }, swords, [picks(style.key, [`new-${picked.id}`, picked.name, { catalogId: picked.id }])])], { build });
    const held = await app.read();
    const answered = (from: PcSheet) => from.build.features.filter(feature => feature.source.catalogId === picked.id).map(feature => feature.name);
    const answer = (from: PcSheet) => from.build.classes[0].subclass?.choices?.flatMap(choice => choice.selections.map(pick => pick.catalogId));
    expect([answered(held), answer(held)]).toEqual([[name], [picked.id]]);

    await app.load(records(), {}, then);
    expect((await app.detail(swords.id)).choices.map(choice => choice.kind)).toEqual([offeredThen]);
    await app.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: held.revisions.build } }).expect(200);
    const updated = await app.read();
    expect(updated.build.features).toEqual(held.build.features);
    expect(answer(updated)).toEqual([picked.id]);
    expect(updated.play).toEqual(held.play);

    const undone = await app.undo(3, [bard, await app.detail(swords.id), await app.detail(picked.id)]);
    expect(answered(undone)).toEqual([]);
  });

  test.each([
    ['Rewarded', 'Lucky', 'the wider import, then the normal one', WIDER, NORMAL],
    ['Rewarded', 'Lucky', 'the normal import, then the wider one', NORMAL, WIDER],
    ['Ruined', 'Alert', 'the wider import, then the normal one', WIDER, NORMAL],
    ['Ruined', 'Alert', 'the normal import, then the wider one', NORMAL, WIDER],
  ] as const)('a %s character keeps %s through %s and Update', async (background, feat, _, first, then) => {
    const app = await pinnedWorld({});
    await app.load(backgrounds(), {}, first);
    const option = await app.option('background', background);
    const sheet = await app.read();
    const build = { ...sheet.build, background: pcBuildOrigin(option) };
    await app.saved([app.asks({ ...sheet, build }, option, [picks('branch.feats', ['feats-1', feat])])], { build });
    const held = await app.read();
    const feats = (from: PcSheet) => from.build.features.filter(feature => feature.category === 'feat').map(feature => [feature.name, feature.source.catalogId]);
    expect(feats(held)).toEqual([[feat, expect.any(Number)]]);

    await app.load(backgrounds(), {}, then);
    await app.command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: held.revisions.build } }).expect(200);
    const updated = await app.read();
    expect(feats(updated)).toEqual(feats(held));
    expect(updated.build.background?.choices).toEqual(held.build.background?.choices);
    // The printing the background offers now counts as held: nothing is left to take.
    const offered = await app.detail(option.id);
    const { lines } = resolveAcquirePlan(offered, { build: updated.build, entity: updated.entity, characterLevel: 1 });
    expect(lines.filter(line => line.apply?.kind === 'feature' && !line.alreadyPresent)).toEqual([]);
  });

  test('only records the import names as one another count as the same: no homebrew namesake, no record the GM edited', async () => {
    const app = await pinnedWorld({});
    await app.load(backgrounds(), {}, WIDER);
    await app.load(backgrounds(), {}, NORMAL);
    const [rewarded, lucky] = [await app.option('background', 'Rewarded'), await app.option('feat', 'Lucky')];
    const homebrew = await app.create({ kind: 'feat', name: 'Lucky', description: 'Homebrew.' });
    const printings = async () => (await app.detail(rewarded.id)).choices.flatMap(choice => 'options' in choice
      ? choice.options.filter(target => target.name === 'Lucky').map(target => target.printings ?? []) : []);
    const [paired] = await printings();
    expect(paired).toHaveLength(1);
    expect(paired).not.toContain(homebrew.id);

    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET locally_edited = 1 WHERE id = ?', [paired[0]]);
    expect(await printings()).toEqual([[]]);
    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET locally_edited = 0 WHERE id = ?', [paired[0]]);
    await dnd5ePool.execute('UPDATE dnd5e.pc_catalog_options SET locally_edited = 1 WHERE id = ?', [lucky.id]);
    expect(await printings()).toEqual([[]]);
  });
});
