import type { RowDataPacket } from 'mysql2/promise';
import { expect, test } from 'vitest';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { asToken } from '../../support/http.js';
import { setup } from '../../support/pcAcquireSetup.js';

// The first import that writes a class table's printed columns, over a catalog and characters from before it.

const levels = (cell: (level: number) => unknown) => Array.from({ length: 20 }, (_, at) => cell(at + 1));
const MASTERY = { label: 'Weapon Mastery', cells: levels(level => level < 4 ? '3' : '4') };

/** `columns: false` leaves out what an import before the columns did not write. */
async function load({ columns = true, uses = 2 }: { columns?: boolean; uses?: number } = {}) {
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: 'fighter.json', data: {
      class: ['Fighter', 'Edited', 'Renamed'].map(name => ({
        name, source: 'XPHB', hd: { number: 1, faces: 10 }, classFeatures: ['Second Wind|Fighter|XPHB|1', 'Action Surge|Fighter|XPHB|2'],
        startingEquipment: { entries: ['A {@item Chain Mail|XPHB}.'] },
        classTableGroups: [{ colLabels: ['Second Wind', 'Weapon Mastery'], rows: levels(level => [uses, level < 4 ? 3 : 4]) }],
      })),
      classFeature: [['Second Wind', 1], ['Action Surge', 2]].map(([name, level]) =>
        ({ name, className: 'Fighter', classSource: 'XPHB', source: 'XPHB', level, entries: [`${name} rules.`] })),
    } }],
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter());
  expect(plan.invalid).toEqual([]);
  if (!columns) for (const row of plan.rows) delete row.content.metadata.tableColumns;
  const result = await import5eToolsPcCatalog(plan, { revision: 'printed', mode: 'upsert', continueOnError: false });
  expect(result.failed).toEqual([]);
  return result;
}
const optionId = async (name: string) => {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.pc_catalog_options WHERE kind = 'class' AND name = ?", [name]);
  return rows[0]!.id as number;
};

test('columns reach a class without a notice on its sheets, which save, level up and hear of a real change', async () => {
  const made = await setup();
  await load({ columns: false });
  const fighter = async () => made.detail(await optionId('Fighter'));
  const before = await fighter();
  expect(before.metadata.tableColumns).toBeUndefined();
  const sheet = (await made.save(made.levelTo(await made.read(), before, 1)).expect(200)).body as PcSheet;

  expect(await load()).toMatchObject({ inserted: 0, updated: 3 });
  const after = await fighter();
  expect(after.metadata.tableColumns).toEqual([MASTERY]);
  expect(after.revision).toBe(before.revision);
  const seen = await made.read();
  expect(seen.build).toEqual(sheet.build);
  expect(Object.values(seen.catalogStates ?? {})).not.toContain('changed');

  await made.save({ expectedRevision: seen.revisions.build, build: seen.build }, made.owner.token).expect(200);
  const second = (await made.save(made.levelTo(await made.read(), after, 2)).expect(200)).body as PcSheet;
  expect(second.build.features.map(feature => feature.name)).toEqual(['Second Wind', 'Action Surge']);
  expect(JSON.stringify(second)).not.toContain('Weapon Mastery');

  expect(await load()).toMatchObject({ inserted: 0, updated: 0 });

  // The columns go away and a number changes in one import: the number is a rules change.
  expect(await load({ columns: false, uses: 3 })).toMatchObject({ updated: 3 });
  expect((await fighter()).revision).toBe(before.revision! + 1);
  expect(Object.values((await made.read()).catalogStates ?? {})).toContain('changed');
});

test('an edited class gets its columns by reset, a repaired one keeps its repair, and a GM save or copy keeps them', async () => {
  const made = await setup();
  await load({ columns: false });
  const [edited, renamed] = [await optionId('Edited'), await optionId('Renamed')];
  await made.edit(edited, { level: 7 });
  // As a rename repair leaves it: live suggestions that are not the official ones, on an option that is not edited.
  await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options
    SET content = JSON_SET(content, '$.metadata.equipmentSuggestions', CAST('[{"name":"Mail of Chains","source":"XPHB"}]' AS JSON)) WHERE id = ?`, [renamed]);
  const own = await made.detail(edited);
  await load();
  expect(await made.detail(edited)).toEqual(own);
  const repaired = await made.detail(renamed);
  expect(repaired.metadata).toMatchObject({ tableColumns: [MASTERY], equipmentSuggestions: [{ name: 'Mail of Chains', source: 'XPHB' }] });

  const reset = await asToken(made.http.post(`/api/dnd5e/pc-options/${edited}/reset`), made.gm.token).expect(200);
  expect(reset.body).toMatchObject({ metadata: { tableColumns: [MASTERY] }, origin: 'imported' });

  const fighter = await made.detail(await optionId('Fighter'));
  await made.edit(fighter.id, {});
  expect(await made.detail(fighter.id)).toEqual(fighter);
  await made.edit(fighter.id, { edition: '2014' });
  expect((await made.detail(fighter.id)).metadata).toEqual(fighter.metadata);
  const copy = await asToken(made.http.post(`/api/dnd5e/pc-options/${fighter.id}/duplicate`), made.gm.token).send({}).expect(201);
  expect(copy.body).toMatchObject({ metadata: { tableColumns: [MASTERY] }, origin: 'homebrew' });
});
