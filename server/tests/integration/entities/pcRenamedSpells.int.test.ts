import type { RowDataPacket } from 'mysql2/promise';
import { expect, test } from 'vitest';
import type { PcBuild, PcClassId, PcSheet, PcSpellId } from 'shared/DTO/pcSheets/types.js';
import type { Spell } from 'shared/domain/dnd5e/spell.js';
import { pcCastingListIds } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcSpellListOwners } from 'shared/domain/encounters/dnd5e/pcSpellLists.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { buildReplacementLookup, replaceOptionReferences } from 'src/imports/5etools/convert/replacements.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { setup } from '../../support/pcAcquireSetup.js';
import { asToken } from '../../support/http.js';

// Records shaped like the pinned ones: the 2014 spell is left out, and the 2024 book renames its reprint.
const SPELLS = [{ name: 'Branding Smite', source: 'PHB', reprintedAs: ['Shining Smite|XPHB'] }, { name: 'Shining Smite', source: 'XPHB' }];
const inputs = {
  classFiles: [{ file: 'class/test.json', data: {
    class: [
      { name: 'Warlock', source: 'XPHB', hd: { number: 1, faces: 8 }, casterProgression: 'pact', spellcastingAbility: 'cha',
        preparedSpellsProgression: [2, 3, 4, 5, 6] },
      { name: 'Artificer', source: 'TCE', hd: { number: 1, faces: 8 }, casterProgression: 'artificer', spellcastingAbility: 'int',
        preparedSpellsProgression: [2, 3, 4, 5, 6] },
    ],
    subclass: [
      { name: 'The Hexblade', shortName: 'Hexblade', source: 'XGE', className: 'Warlock', classSource: 'XPHB',
        additionalSpells: [{ expanded: { s2: ['branding smite'] } }] },
      { name: 'Battle Smith', shortName: 'Battle Smith', source: 'TCE', className: 'Artificer', classSource: 'TCE',
        additionalSpells: [{ prepared: { 5: ['branding smite'] } }] },
    ],
  } }],
  races: { race: [], subrace: [] }, optionalFeatures: { optionalfeature: [] }, feats: { feat: [] }, backgrounds: { background: [] },
};

async function world() {
  const made = await setup();
  const filter = createSourceFilter();
  const plan = replaceOptionReferences(buildPcCatalogImportPlan(inputs as Parameters<typeof buildPcCatalogImportPlan>[0], filter),
    { spell: buildReplacementLookup('spell', SPELLS, filter) });
  expect(plan.invalid).toEqual([]);
  expect((await import5eToolsPcCatalog(plan, { revision: 'printed', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
  const { results } = await import5eToolsSpells([{
    name: 'Shining Smite', source: 'XPHB', level: 2, school: 'T', time: [{ number: 1, unit: 'bonus' }],
    range: { type: 'point', distance: { type: 'self' } }, components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  }]);
  expect(results.map(result => result.status)).toEqual(['inserted']);
  const [spells] = await dnd5ePool.execute<RowDataPacket[]>("SELECT id FROM dnd5e.spells WHERE name = 'Shining Smite'");
  const smite = spells[0].id as number;
  const option = async (name: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE name = ?', [name]);
    return made.detail(rows[0].id as number);
  };
  /** A class with its subclass at `level`, with every line the client would tick. */
  const become = async (className: string, subclassName: string, level: number) => {
    const [cls, subclass, sheet] = [await option(className), await option(subclassName), await made.read()];
    const id = 'held' as PcClassId;
    const build: PcBuild = { ...sheet.build, startingClassId: id,
      classes: [{ id, level, origin: pcBuildOrigin(cls), hitDie: 8, subclass: pcBuildOrigin(subclass) }],
      levels: Array.from({ length: level }, (_, index) => ({ level: index + 1, classId: id, spells: [] })) };
    // The class casts, so its subclass's spells join the class's source: the client resolves no source of their own.
    const acquire = [cls, subclass].map(target => ({ optionId: target.id, classId: id,
      keys: resolveAcquirePlan(target, { build, entity: sheet.entity, classId: id, characterLevel: level }).lines
        .filter(line => !line.alreadyPresent && !line.unticked && line.key !== `${subclass.id}:spellSource:own`).map(line => line.key) }));
    return (await made.save({ expectedRevision: sheet.revisions.build, build, acquire }).expect(200)).body as PcSheet;
  };
  return { ...made, smite, option, become };
}

test('a Hexblade is offered Shining Smite on its expanded list and can save it', async () => {
  const { http, owner, campaign, smite, become, save, read } = await world();
  const sheet = await become('Warlock', 'The Hexblade', 3);
  const [entry] = sheet.build.classes;
  const [listOptionId] = pcCastingListIds({ classes: [entry] });
  const { body } = await asToken(http.get(`/api/dnd5e/spells?campaignId=${campaign.id}`), owner.token)
    .query({ listOptionId, listOwners: JSON.stringify(pcSpellListOwners(sheet.build, entry)) }).expect(200);
  expect((body as { spells: Spell[] }).spells.map(spell => spell.id)).toEqual([smite]);

  // The pick is made at the next level: a saved level takes no new spell.
  const build = structuredClone(sheet.build);
  build.classes[0].level = 4;
  build.levels!.push({ level: 4, classId: entry.id, spells: [smite] });
  build.spellSources.find(row => row.classId === entry.id)!.spells
    .push({ id: 'picked' as PcSpellId, spellId: smite, name: 'Shining Smite', level: 2, availability: 'learned' });
  await save({ expectedRevision: sheet.revisions.build, build }).expect(200);
  expect((await read()).calculated.spells.find(spell => spell.id === 'picked')).toMatchObject({ spellId: smite, name: 'Shining Smite' });
});

test('a Battle Smith 5 always has Shining Smite prepared', async () => {
  const { smite, become, read } = await world();
  await become('Artificer', 'Battle Smith', 5);
  const smites = (await read()).calculated.spells.filter(spell => spell.name === 'Shining Smite');
  expect(smites).toMatchObject([{ spellId: smite, source: 'XPHB', availability: 'alwaysPrepared' }]);
});
