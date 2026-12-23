import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan, type PcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { buildReplacementLookup, replaceOptionReferences } from 'src/imports/5etools/convert/replacements.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { setup } from '../../support/pcAcquireSetup.js';

// A character who holds a feature before the import moves its link: the update notice, then Update,
// changes the link in the kept text and nothing else.

const TRICKS = 'classFeature:tricks|druid|xphb|1|xphb';
const printed = (): PcCatalogImportPlan => {
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: 'druid.json', data: {
      class: [{ name: 'Druid', source: 'XPHB', hd: { number: 1, faces: 8 }, classFeatures: ['Tricks|Druid|XPHB|1'] }],
      classFeature: [{ name: 'Tricks', className: 'Druid', classSource: 'XPHB', level: 1, source: 'XPHB',
        entries: ['Carry an {@item ink pen|phb} for your tricks.'] }],
    } }],
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  }, createSourceFilter());
  return { ...plan, rows: plan.rows.map(row => row.key !== TRICKS ? row : { ...row, content: { ...row.content,
    choices: [{ kind: 'proficiency' as const, key: 'tongue', label: 'Language', count: 1, values: [{ value: 'language:elvish', label: 'Elvish' }] }],
    metadata: { resources: [{ key: 'tricks', label: 'Tricks', capacity: { kind: 'fixed' as const, amount: 2 }, recovery: [{ on: 'long' as const, kind: 'all' as const }] }] },
  } }) };
};
const item = (name: string, source: string, reprintedAs?: string[]) => ({ name, source, ...(reprintedAs ? { reprintedAs } : {}) });
const moved = () => replaceOptionReferences(printed(), {
  item: buildReplacementLookup('item', [item('Ink Pen', 'PHB', ['Ink Pen|XPHB']), item('Ink Pen', 'XPHB')], createSourceFilter()),
});

async function load(plan: PcCatalogImportPlan, revision: string) {
  const result = await import5eToolsPcCatalog(plan, { revision, mode: 'upsert', continueOnError: false });
  expect(result.failed).toEqual([]);
  return result;
}

describe('an option whose link the import moved, held by a character', () => {
  test('keeps picks, uses and text through the notice, and Update changes only the link', async () => {
    const made = await setup();
    await load(printed(), 'first');
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [TRICKS]);
    const option = await made.detail((rows[0] as { id: number }).id);
    const sheet = await made.read();
    const selections = [{ key: 'tongue', selections: [{ key: 'language:elvish', label: 'Elvish' }] }];
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{
      optionId: option.id, selections,
      keys: resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, selections, characterLevel: 1 }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
    }] }, made.owner.token).expect(200);
    let held: PcSheet = await made.read();
    const [pool] = held.calculated.pools;
    await made.command({ kind: 'spendPool', expected: { build: held.revisions.build, play: held.revisions.play }, poolId: pool!.id, amount: 1 }).expect(200);
    held = await made.read();
    expect(held.build.features[0]?.paragraphs).toEqual(['Carry an {@item ink pen|phb} for your tricks.']);
    const ref = `feature:${held.build.features[0]!.id}` as const;
    expect(held.catalogStates?.[ref]).not.toBe('changed');

    expect((await load(moved(), 'second')).updated).toBe(1);
    const noticed = await made.read();
    expect(noticed.catalogStates?.[ref]).toBe('changed');
    expect(noticed.build).toEqual(held.build);

    await made.command({ kind: 'refreshOrigin', originRef: ref, expected: { build: held.revisions.build } }).expect(200);
    const updated = await made.read();
    // The link, and the option revision the character now records: that is what clears the notice.
    const seen = <T extends { source?: object }>(entry: T): T => ({ ...entry, source: { ...entry.source, catalogRevision: 2 } });
    const [feature] = held.build.features;
    expect(updated.build).toEqual({
      ...held.build,
      features: [{ ...seen(feature!), paragraphs: ['Carry an {@item Ink Pen|XPHB|ink pen} for your tricks.'] }],
      pools: held.build.pools.map(seen),
    });
    expect(updated.play).toEqual(held.play);
    expect(updated.catalogStates?.[ref]).not.toBe('changed');
    expect((await load(moved(), 'second')).updated).toBe(0);
  });
});
