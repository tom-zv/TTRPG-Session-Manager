import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail, PcCatalogPage } from 'shared/DTO/pcCatalog/types.js';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { stripInlineTags } from 'shared/domain/dnd5e/richText.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import type { TextLinks } from 'src/imports/5etools/convert/text-renderer.js';
import { asToken } from '../../support/http.js';
import { setup } from '../../support/pcAcquireSetup.js';

// The first import that writes links into option text, over a catalog and characters from before it.

const links: TextLinks = {
  rule: (tag, body) => tag === 'action' || tag === 'condition' ? { kind: tag, name: body.split('|')[0]!, source: 'XPHB' } : undefined,
};
const feature = (name: string, level: number, entries: string[]) =>
  ({ name, className: 'Druid', classSource: 'XPHB', source: 'XPHB', level, entries });
const DODGE = 'Take the {@action Dodge} action near a {@condition Prone} foe.';

type Changes = { tricks?: string[]; feats?: object[]; links?: TextLinks };
/** Runs the import; without `links` it writes what an import before them wrote. */
async function load(changes: Changes = {}) {
  const plan = buildPcCatalogImportPlan({
    classFiles: [{ file: 'druid.json', data: {
      class: [{ name: 'Druid', source: 'XPHB', hd: { number: 1, faces: 8 }, classFeatures: ['Tricks|Druid|XPHB|1', 'Stride|Druid|XPHB|2'] }],
      classFeature: [feature('Tricks', 1, changes.tricks ?? [DODGE]), feature('Stride', 2, ['Then {@action Dash}.'])],
    } }],
    races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: changes.feats ?? [] }, optionalFeatures: { optionalfeature: [] },
  } as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter(), changes.links);
  expect(plan.invalid).toEqual([]);
  const result = await import5eToolsPcCatalog(plan, { revision: 'printed', mode: 'upsert', continueOnError: false });
  expect(result.failed).toEqual([]);
  return result;
}
const optionId = async (name: string) => {
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE name = ?', [name]);
  return rows[0]!.id as number;
};
const texts = (option: PcCatalogOptionDetail) => option.sections.map(section => section.text);

describe('a character from before option text had links', () => {
  test('sees no update for them, saves, levels up and undoes, and is told of a real change', async () => {
    const made = await setup();
    await load();
    const druid = async () => made.detail(await optionId('Druid'));
    const sheet = (await made.save(made.levelTo(await made.read(), await druid(), 1)).expect(200)).body as PcSheet;
    const [tricks] = sheet.build.features;
    expect(tricks).toMatchObject({ name: 'Tricks', paragraphs: [stripInlineTags(DODGE)] });
    const ref = `feature:${tricks!.id}` as const;

    expect(await load({ links })).toMatchObject({ inserted: 0, updated: 2 });
    const option = await made.detail(await optionId('Tricks'));
    expect(texts(option)).toEqual(['Take the {@rule Dodge|XPHB|action} action near a {@condition prone|XPHB|Prone} foe.']);
    const linked = await made.read();
    expect(linked.build).toEqual(sheet.build);
    expect(Object.values(linked.catalogStates ?? {})).not.toContain('changed');

    // Saved as it is, by its player, then levelled: the old copy stays and the new feature carries the links.
    await made.save({ expectedRevision: linked.revisions.build, build: linked.build }, made.owner.token).expect(200);
    const second = (await made.save(made.levelTo(await made.read(), await druid(), 2)).expect(200)).body as PcSheet;
    expect(second.build.features).toEqual([
      expect.objectContaining({ id: tricks!.id, paragraphs: tricks!.paragraphs }),
      expect.objectContaining({ name: 'Stride', paragraphs: ['Then {@rule Dash|XPHB|action}.'] }),
    ]);
    expect(second.build.features[0]).not.toHaveProperty('sourceParagraphs');
    // Undo puts the earlier build back.
    const undone = (await made.save({ expectedRevision: second.revisions.build, build: linked.build }).expect(200)).body as PcSheet;
    expect(undone.build.features).toEqual(linked.build.features);

    expect(await load({ links })).toMatchObject({ inserted: 0, updated: 0 });

    expect(await load({ links, tricks: ['Take the {@action Dodge} action twice.'] })).toMatchObject({ updated: 1 });
    expect((await made.detail(option.id)).revision).toBe(option.revision! + 1);
    const noticed = await made.read();
    expect(noticed.catalogStates?.[ref]).toBe('changed');
    await made.command({ kind: 'refreshOrigin', originRef: ref, expected: { build: noticed.revisions.build } }).expect(200);
    const updated = await made.read();
    expect(updated.catalogStates?.[ref]).not.toBe('changed');
    expect(updated.build.features[0]!.paragraphs).toEqual(['Take the {@rule Dodge|XPHB|action} action twice.']);
  });
});

const feat = (name: string, entries: string[], rest: object = {}) => ({ name, source: 'XPHB', entries, ...rest });

describe('the import that brings the links', () => {
  test('keeps a repaired text, an edited option and a deleted one, and leaves their revisions', async () => {
    const made = await setup();
    const spell = await made.createSpell('Levitate', false, 2, false, 'XPHB');
    const feats = [
      feat('Riser', ['Cast {@spell Levitate|XPHB}, then {@action Dodge}.', { type: 'entries', name: 'Fall', entries: ['You are {@condition Prone}.'] }] as string[]),
      feat('Edited', ['Then {@action Dodge}.']), feat('Deleted', ['Then {@action Dodge}.']),
    ];
    await load({ feats });
    const stored = (await asToken(made.http.get(`/api/dnd5e/spells/${spell}`), made.gm.token).expect(200)).body as { spell: Record<string, unknown> };
    const input = Object.fromEntries(Object.entries(stored.spell)
      .filter(([key]) => !['id', 'gm', 'origin', 'formerly', 'derivedFromId', 'locallyEdited'].includes(key)));
    await asToken(made.http.put(`/api/dnd5e/spells/${spell}`), made.gm.token).send({ ...input, name: 'Float' }).expect(200);
    const edited = await optionId('Edited');
    await made.edit(edited, { description: 'My own words.' });
    const deleted = await optionId('Deleted');
    await made.remove(deleted).expect(204);
    const [riser, own] = [await made.detail(await optionId('Riser')), await made.detail(edited)];

    await load({ feats, links });
    const after = await made.detail(riser.id);
    expect(texts(after)).toEqual(['Cast {@spell Float|XPHB}, then Dodge.', 'You are {@condition prone|XPHB|Prone}.']);
    expect(after.revision).toBe(riser.revision);
    expect(await made.detail(edited)).toEqual(own);
    const [[gone]] = await dnd5ePool.execute<RowDataPacket[]>('SELECT deleted_at, content FROM dnd5e.pc_catalog_options WHERE id = ?', [deleted]);
    expect(gone!.deleted_at).not.toBeNull();
    expect(JSON.stringify(gone!.content)).not.toContain('{@');
    expect(await load({ feats, links })).toMatchObject({ updated: 0 });
  });

  test('brings new prerequisite rules along, which still raise the revision', async () => {
    const made = await setup();
    const feats = [feat('Stout', ['Then {@action Dodge}.'], { prerequisite: [{ level: 4 }] })];
    await load({ feats });
    const id = await optionId('Stout');
    await dnd5ePool.execute(`UPDATE dnd5e.pc_catalog_options
      SET content = JSON_REMOVE(content, '$.prerequisiteRules'), official = JSON_REMOVE(official, '$.content.prerequisiteRules') WHERE id = ?`, [id]);
    const before = await made.detail(id);
    await load({ feats, links });
    const after = await made.detail(id);
    expect(texts(after)).toEqual(['Then {@rule Dodge|XPHB|action}.']);
    expect(after.revision).toBe(before.revision! + 1);
    const [[row]] = await dnd5ePool.execute<RowDataPacket[]>("SELECT content->'$.prerequisiteRules' AS rules FROM dnd5e.pc_catalog_options WHERE id = ?", [id]);
    expect(row!.rules).toEqual([expect.objectContaining({ clauses: [expect.objectContaining({ minimum: 4 })] })]);
  });

  test('a GM save without changes keeps the text, search reads its words, and a hidden mention hides its section', async () => {
    const made = await setup();
    const option: TextLinks['option'] = (_tag, body) => body === 'Stout|XPHB' ? { key: 'feat:stout|xphb', kind: 'feat', name: 'Stout', source: 'XPHB' } : undefined;
    await load({ links: { ...links, option }, feats: [feat('Riser', ['Take the {@action Dodge} action beside the {@feat Stout|XPHB}.']), feat('Stout', ['Sturdy.'])] });
    const riser = await made.detail(await optionId('Riser'));
    expect(texts(riser)).toEqual(['Take the {@rule Dodge|XPHB|action} action beside the {@option Stout|XPHB|feat}.']);
    await made.edit(riser.id, {});
    expect(texts(await made.detail(riser.id))).toEqual(texts(riser));
    const search = async (q: string) => ((await asToken(made.http.get(`/api/dnd5e/pc-options?campaignId=${made.campaign.id}&q=${encodeURIComponent(q)}`), made.owner.token)
      .expect(200)).body as PcCatalogPage).rows.map(row => row.id);
    expect(await search('dodge action beside the stout.')).toEqual([riser.id]);
    for (const syntax of ['XPHB', '@rule', '|action']) expect(await search(syntax)).toEqual([]);

    await made.hide(await optionId('Stout'));
    expect(texts(await made.detail(riser.id, made.owner.token))).toEqual([]);
    expect(await search('dodge action beside')).toEqual([]);
  });
});
