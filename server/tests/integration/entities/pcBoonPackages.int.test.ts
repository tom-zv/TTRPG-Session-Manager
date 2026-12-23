import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcAbilityIssue } from 'shared/domain/encounters/dnd5e/pcAcquire/scores.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

// An Epic Boon that asks a spell package beside its ability: the answer that names the package is one of the boon's own,
// so the increase and the package's spells are taken together, and Undo gives both back once. The boons are the pinned
// 5etools records (01b77a4f): AU p. 33 and EFA p. 45, with the fields the importer reads.

const SCHOOLS = { Abjuration: 'A', Conjuration: 'C', Divination: 'D', Enchantment: 'E', Evocation: 'V', Illusion: 'I', Necromancy: 'N', Transmutation: 'T' };
const MARKS = {
  Handling: 'animal shapes', Storm: 'control weather', Making: 'demiplane', Hospitality: 'heroes\' feast', Warding: 'maze', Sentinel: 'mind blank',
  Passage: 'plane shift', Shadow: 'project image', Healing: 'regenerate', Scribing: 'symbol', Finding: 'teleport', Detection: 'true seeing',
};
const MENTAL = { choose: ['int', 'wis', 'cha'] };
const boons = [
  { name: 'Boon of Magic School Mastery', source: 'AU', page: 33, category: 'EB', repeatable: true, ability: [{ choose: { from: ['int', 'wis', 'cha'] }, max: 30 }],
    additionalSpells: Object.entries(SCHOOLS).map(([name, code]) => ({ name, prepared: { _: {
      will: [{ choose: `level=1|school=${code}` }], daily: { 1: [{ choose: `level=1;2;3;4;5;6;7|school=${code}` }] },
    } } })), entries: ['You gain the following benefits.'] },
  { name: 'Boon of Siberys', source: 'EFA', page: 45, category: 'EB', ability: [{ choose: { from: ['str', 'dex', 'con', 'int', 'wis', 'cha'] }, max: 30 }],
    additionalSpells: [
      ...Object.entries(MARKS).map(([mark, spell]) => ({ name: `Mark of ${mark}`, ability: MENTAL, prepared: { _: { daily: { 1: [`${spell}|xphb`] } } } })),
      { name: 'Sorcerer Spell', ability: MENTAL, prepared: { _: { daily: { 1: [{ choose: 'level=1;2;3;4;5;6;7;8|class=Sorcerer' }] } } } },
    ], entries: ['You gain the following benefits.'] },
];

const picks = (key: string, ...selections: [key: string, label: string, spellId?: number][]): PcFeatureChoice =>
  ({ key, selections: selections.map(([pick, label, spellId]) => ({ key: pick, label, ...(spellId === undefined ? {} : { spellId }) })) });
const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
const spellsOf = ({ build }: PcSheet) => build.spellSources.filter(source => source.featureId).flatMap(source => source.spells);

/** A Wizard 19 with 19 Intelligence and a boon to choose, and the save its preview sends for one. */
async function world() {
  const made = await setup();
  const plan = buildPcCatalogImportPlan({ classFiles: [], races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: boons },
    optionalFeatures: { optionalfeature: [] } }, createSourceFilter({ exclude: [], includeReprinted: true }));
  expect(plan.invalid).toEqual([]);
  expect((await import5eToolsPcCatalog(plan, { revision: 'boons', mode: 'upsert', continueOnError: false })).failed).toEqual([]);
  const option = async (name: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE name = ?', [name]);
    return made.detail((rows[0] as { id: number }).id);
  };
  const [mastery, siberys] = [await option('Boon of Magic School Mastery'), await option('Boon of Siberys')];
  const wizard = await made.detail((await made.create({ kind: 'class', name: 'Mage', description: 'Casts.',
    metadata: { hitDie: { count: 1, faces: 6 }, spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4] } },
    choices: [{ kind: 'feat', key: 'boon', label: 'Epic Boon', count: 1, level: 19, filter: { families: ['EB'] } }] })).id);
  const missile = await made.createSpell('Magic Missile', false, 1, false, 'XPHB');
  const other = await made.createSpell('Other Evocation', false, 1, false, 'XPHB');
  const barrier = await made.createSpell('Blade Barrier', false, 6, false, 'XPHB');
  const shapes = await made.createSpell('Animal Shapes', false, 8, false, 'XPHB');
  await made.onList(missile, wizard.id);
  await made.save(made.levelTo(await made.read(), wizard, 19)).expect(200);
  const before = await made.read();

  const classPick = (boon: PcCatalogOptionDetail) => picks('boon', [`new-${boon.id}`, boon.name]);
  const body = (sheet: PcSheet, boon: PcCatalogOptionDetail, selections: PcFeatureChoice[], drop: (key: string) => boolean = () => false) => {
    const answer = classPick(boon);
    answer.selections[0].catalogId = boon.id;
    const context = { build: sheet.build, entity: sheet.entity, characterLevel: 19, selections };
    const { lines } = resolveAcquirePlan(boon, context);
    const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice' && line.apply.kind !== 'feature' && !drop(line.key)).map(line => line.key);
    const acquire: PcAcquireRequest[] = [
      { optionId: wizard.id, classId: ID, classLevel: 19, selections: [answer], keys: [`${wizard.id}:feature:choice.boon.${boon.id}`] },
      { optionId: boon.id, selections, keys },
    ];
    return { request: { expectedRevision: sheet.revisions.build, build: sheet.build, acquire },
      issue: pcAbilityIssue(boon, selections, lines, new Set(keys), sheet.entity.abilityScores) };
  };
  const take = async (boon: PcCatalogOptionDetail, selections: PcFeatureChoice[]) => {
    const { request, issue } = body(await made.read(), boon, selections);
    expect(issue).toBeUndefined();
    const response = await made.save(request);
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    return made.read();
  };
  const refused = async (boon: PcCatalogOptionDetail, selections: PcFeatureChoice[], drop?: (key: string) => boolean) => {
    const { request } = body(await made.read(), boon, selections, drop);
    const response = await made.save(request);
    expect(response.status).toBe(400);
    expect(await made.read()).toEqual(before);
    return (response.body.details as { path: string; message: string }[]).map(({ message }) => message);
  };
  /** The unchanged save and the Undo of level 19, as the preview makes it, sent twice. */
  const undo = async (boon: PcCatalogOptionDetail) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build }).expect(200);
    expect(await made.read()).toEqual(sheet);
    const preview = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 19 }, new Map([wizard, boon].map(row => [row.id, row])));
    await made.save({ expectedRevision: sheet.revisions.build, build: preview.build, entity: preview.entity }).expect(200);
    const undone = await made.read();
    await made.save({ expectedRevision: undone.revisions.build, build: undone.build }).expect(200);
    return { preview, undone: await made.read() };
  };
  const expectUndone = ({ preview, undone }: Awaited<ReturnType<typeof undo>>) => {
    expect(preview.entity.abilityScores).toEqual(before.entity.abilityScores);
    expect(undone.entity.abilityScores).toEqual(before.entity.abilityScores);
    expect(undone.build).toMatchObject({ features: before.build.features, spellSources: before.build.spellSources, pools: before.build.pools });
  };
  /** Casts the boon's own use, then with a level 9 slot, then rests: what is left of the use after each. */
  const spend = async (spellId: number, rest: 'short' | 'long') => {
    const run = async (command: object) => (await made.command(command).expect(200)).body as PcSheet;
    const left = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === spellsOf(sheet).find(spell => spell.spellId === spellId)!.freeUsePoolId)!.current;
    const cast = (sheet: PcSheet, slot?: string) => {
      const source = sheet.build.spellSources.find(entry => entry.featureId)!;
      const spell = source.spells.find(entry => entry.spellId === spellId)!;
      return { kind: 'cast', sourceId: source.id, spellId: spell.id, expected: expected(sheet),
        payment: slot ? { kind: 'slot', poolId: slot } : { kind: 'freeUse', poolId: spell.freeUsePoolId } };
    };
    const free = await run(cast(await made.read()));
    await made.command(cast(free)).expect(409);
    const slot = await run(cast(free, 'slot:9'));
    const rested = await run({ kind: 'rest', expected: expected(slot), rest: { kind: rest, completed: true } });
    await run(cast(rested));
    return [left(free), left(slot), left(rested)];
  };
  return { ...made, spend, wizard, mastery, siberys, missile, other, barrier, shapes, before, take, refused, undo, expectUndone };
}

const PACKAGE = 'branch.spell-package';
const EVOCATION = 'spells-named-evocation';
const evocation = (rote: [string, number], arcanum: [string, number], ability: [string, string] = ['int', 'Intelligence']) => [
  picks(PACKAGE, [EVOCATION, 'Evocation']),
  picks(`${EVOCATION}-prepared-_-will-1`, ['new-1', ...rote]),
  picks(`${EVOCATION}-prepared-_-daily-1-1`, ['new-1', ...arcanum]),
  picks('ability-1', ability),
];
const HANDLING = 'spells-named-mark-of-handling';
const handling = (ability: [string, string]) => [
  picks(PACKAGE, [HANDLING, 'Mark of Handling']), picks(`spellcasting-ability-${HANDLING}`, ['cha', 'Charisma']), picks('ability-1', ability),
];

describe('an Epic Boon with a spell package', () => {
  test('Boon of Magic School Mastery gives +1 and both spells of the school, one with a daily use; Undo gives each back once', async () => {
    const { before, take, spend, undo, expectUndone, mastery, missile, barrier } = await world();
    const sheet = await take(mastery, evocation(['Magic Missile', missile], ['Blade Barrier', barrier]));
    expect(sheet.entity.abilityScores).toEqual({ ...before.entity.abilityScores, int: before.entity.abilityScores.int + 1 });
    expect(spellsOf(sheet)).toMatchObject([
      { spellId: missile, availability: 'alwaysPrepared' }, { spellId: barrier, availability: 'alwaysPrepared' },
    ]);
    const [rote, arcanum] = spellsOf(sheet);
    expect(rote.freeUsePoolId).toBeUndefined();
    expect(sheet.calculated.pools.find(pool => pool.id === arcanum.freeUsePoolId)).toMatchObject({ current: 1, capacity: 1, recovery: [{ on: 'long', kind: 'all' }] });
    // Undone with the use spent: nothing of it is left.
    expect(await spend(barrier, 'long')).toEqual([0, 0, 1]);
    expectUndone(await undo(mastery));
  });

  test('Boon of Siberys gives +1, the mark\'s spell on the chosen ability and its use; Undo gives each back once', async () => {
    const { before, take, spend, undo, expectUndone, siberys, shapes } = await world();
    const sheet = await take(siberys, handling(['str', 'Strength']));
    expect(sheet.entity.abilityScores).toEqual({ ...before.entity.abilityScores, str: before.entity.abilityScores.str + 1 });
    expect(sheet.build.spellSources.find(source => source.featureId)).toMatchObject({ ability: 'cha', spells: [{ spellId: shapes, availability: 'alwaysPrepared' }] });
    const [spell] = spellsOf(sheet);
    expect(sheet.calculated.pools.find(pool => pool.id === spell.freeUsePoolId)).toMatchObject({ current: 1, capacity: 1,
      recovery: [{ on: 'short', kind: 'all' }, { on: 'long', kind: 'all' }] });
    expect(await spend(shapes, 'short')).toEqual([0, 0, 1]);
    expectUndone(await undo(siberys));
  });

  test('refuses an ability or a spell outside the award, half of it, and an answer the boon does not ask', async () => {
    const { refused, mastery, missile, other, barrier, shapes } = await world();
    const legal = evocation(['Magic Missile', missile], ['Blade Barrier', barrier]);
    expect(await refused(mastery, evocation(['Magic Missile', missile], ['Blade Barrier', barrier], ['str', 'Strength']))).toEqual(['Not one of this choice\'s values.']);
    // Off the character's list, and a level too high.
    expect(await refused(mastery, evocation(['Other Evocation', other], ['Blade Barrier', barrier]))).toEqual(['The spell is not available.']);
    expect(await refused(mastery, evocation(['Magic Missile', missile], ['Animal Shapes', shapes]))).toEqual(['The spell is not available.']);
    expect(await refused(mastery, legal, key => key.includes(':abilityIncrease:'))).toEqual(['Take every point of the chosen increase.']);
    expect(await refused(mastery, [...legal, picks('branch.other', [EVOCATION, 'Evocation'])])).toEqual(['Unknown or repeated choice.']);
    // Another school's spell answer beside this package.
    expect(await refused(mastery, [...legal, picks('spells-named-illusion-prepared-_-will-1', ['new-1', 'Magic Missile', missile])])).toHaveLength(1);
  });
});
