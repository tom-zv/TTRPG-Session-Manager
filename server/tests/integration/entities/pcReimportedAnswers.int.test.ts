import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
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

const records = (): PinnedRecords => ({
  classFile: bard(), throughLevel: 3,
  feats: read('feats.json').feat.filter(entry => entry.source === 'XPHB' && ['Dueling', 'Two-Weapon Fighting'].includes(entry.name)),
  optionalFeatures: read('optionalfeatures.json').optionalfeature.filter(entry => entry.featureType?.includes('FS:B')),
});

describe.skipIf(!existsSync(pinnedData))('an answer saved before a re-import', () => {
  test('a College of Swords style taken from the 2014 options stays through the normal import and Update', async () => {
    const app = await pinnedWorld(records());
    const bard = await app.option('class', 'Bard');
    const swords = await app.option('subclass', 'College of Swords');
    const dueling = await app.option('optionalFeature', 'Dueling');
    const style = swords.choices.find(choice => choice.kind === 'optionalFeature')!;
    await app.save(app.levelTo(await app.read(), bard, 3)).expect(200);
    const sheet = await app.read();
    const build = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(swords) })) };
    await app.saved([app.asks({ ...sheet, build }, swords, [picks(style.key, [`new-${dueling.id}`, dueling.name, { catalogId: dueling.id }])])], { build });
    const held = await app.read();
    const answered = (from: PcSheet) => from.build.features.filter(feature => feature.source.catalogId === dueling.id).map(feature => feature.name);
    expect(answered(held)).toEqual(['Dueling']);

    await app.load(records(), {}, createSourceFilter({}));
    const offered = await app.detail(swords.id);
    expect(offered.choices.map(choice => choice.kind)).toEqual(['catalog']);
    await app.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: held.revisions.build } }).expect(200);
    const updated = await app.read();
    expect(answered(updated)).toEqual(['Dueling']);
    expect(updated.build.features).toEqual(held.build.features);
    expect(updated.play).toEqual(held.play);
  });
});
