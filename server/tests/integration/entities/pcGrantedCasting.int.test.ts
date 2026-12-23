import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcCastingPayment, PcFeature, PcFeatureChoice, PcOriginRef, PcPoolId, PcSheet, PcSheetCommand, PcSpellId, PcSpellSource, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin, pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { asiFeatId } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import { previewPcSheetCommand } from 'shared/domain/encounters/dnd5e/pcResources.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

// Records shaped like the pinned ones. `old` is what the importer made of them before: the sentence or suffix it did
// not read is absent, so a character can hold a grant and then Update it.
const mental = { choose: ['int', 'wis', 'cha'] };
const increase = [{ choose: { from: ['int', 'wis', 'cha'] } }];
const INCREASED = "The spell's spellcasting ability is the ability increased by this feat.";
const inputs = (old: boolean) => ({
  classFiles: [{ file: 'class/test.json', data: {
    class: [
      { name: 'Warlock', source: 'XPHB', hd: { number: 1, faces: 8 }, casterProgression: 'pact', spellcastingAbility: 'cha',
        preparedSpellsProgression: [2, 3, 4, 5, 6] },
      { name: 'Wizard', source: 'XPHB', hd: { number: 1, faces: 6 }, casterProgression: 'full', spellcastingAbility: 'int',
        preparedSpellsProgression: [4, 5, 6, 7, 9, 10, 11, 12, 14, 15] },
      { name: 'Ranger', source: 'PHB', hd: { number: 1, faces: 10 }, casterProgression: '1/2', spellcastingAbility: 'wis',
        spellsKnownProgression: [0, 2, 3, 3, 4], classFeatures: ['Primal Awareness|Ranger|PHB|3|TCE'] },
    ],
    classFeature: [{ name: 'Primal Awareness', source: 'TCE', className: 'Ranger', classSource: 'PHB', level: 3, entries: ['You learn additional spells.'] }],
    subclass: [{ name: 'Diviner', shortName: 'Diviner', source: 'XPHB', className: 'Wizard', classSource: 'XPHB',
      additionalSpells: [{ innate: { 10: old ? [['see invisibility|xphb']] : ['see invisibility|xphb'] } }] }],
  } }],
  races: { race: [{ name: 'Tiefling', source: 'PHB', additionalSpells: [{ ability: 'cha', known: { 1: ['thaumaturgy#c'] },
    innate: { 3: { daily: { 1: [old ? 'hellish rebuke' : 'hellish rebuke#2'] } } } }] }],
  subrace: [{ name: 'Asmodeus', source: 'MTF', raceName: 'Tiefling', raceSource: 'PHB' }] },
  optionalFeatures: { optionalfeature: [
    { name: 'Armor of Shadows', source: 'XPHB', featureType: ['EI'],
      entries: [old ? 'Old.' : 'You can cast {@spell Mage Armor|XPHB} on yourself without expending a spell slot.'],
      additionalSpells: [{ innate: { _: ['mage armor|xphb'] } }] },
    { name: 'Sculptor', source: 'PHB', featureType: ['EI'], entries: ['You learn {@spell jump}.'], additionalSpells: [{ innate: { _: ['jump'] } }] },
  ] },
  feats: { feat: [
    { name: 'Telekinetic', source: 'XPHB', ability: increase, entries: [old ? 'Old.' : INCREASED],
      additionalSpells: [{ ability: 'inherit', known: { _: ['mage hand|xphb#c'] } }] },
    { name: 'Enclave Magic', source: 'FRHoF', ability: increase, entries: [old ? 'Old.' : INCREASED],
      additionalSpells: [{ ability: mental, innate: { _: { daily: { '1e': ['jump'] } } } }] },
    { name: 'Initiate of High Sorcery', source: 'DSotDQ', entries: ['Moon.'], additionalSpells: [{ ability: mental, known: { _: ['mage hand|xphb#c'] } }] },
    { name: 'Adept of the Red Robes', source: 'DSotDQ', entries: ['As your {@feat Initiate of High Sorcery|DSotDQ} feat.'],
      additionalSpells: [{ ability: mental, innate: { _: { daily: { '1e': ['jump'] } } } }] },
  ] },
  backgrounds: { background: [] },
});

const picked = (key: string, value: string): PcFeatureChoice => ({ key, selections: [{ key: value, label: { int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' }[value]! }] });
const ROBES = 'feat:adept of the red robes|dsotdq';

async function world() {
  const made = await setup();
  const load = async (old: boolean) => {
    const plan = buildPcCatalogImportPlan(inputs(old) as Parameters<typeof buildPcCatalogImportPlan>[0], createSourceFilter({ exclude: [], includeReprinted: true }));
    expect(plan.invalid).toEqual([]);
    // Before, the Robes asked their own ability instead of the followed feat's.
    if (old) {
      const { content } = plan.rows.find(row => row.key === ROBES)!;
      content.metadata.spellGroups![0].abilityChoiceKey = 'spellcasting-ability';
      content.choices = content.choices.map(choice => choice.key === 'initiate-ability' ? { ...choice, key: 'spellcasting-ability' } : choice);
      // Upstream has no spell list for Primal Awareness.
      const { metadata } = plan.rows.find(row => row.key === 'classFeature:primal awareness|ranger|phb|3|tce')!.content;
      delete metadata.spellGroups;
      delete metadata.spellSuggestions;
    }
    const { failed } = await import5eToolsPcCatalog(plan, { revision: old ? 'old' : 'printed', mode: 'upsert', continueOnError: false });
    expect(failed).toEqual([]);
  };
  await load(true);
  const option = async (name: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE name = ? ORDER BY id DESC', [name]);
    return made.detail(rows[0].id as number);
  };
  const { results } = await import5eToolsSpells(([
    ['Mage Armor', 1, 'XPHB'], ['Mage Hand', 0, 'XPHB'], ['Jump', 1, 'PHB'], ['Thaumaturgy', 0, 'PHB'], ['Hellish Rebuke', 1, 'PHB'], ['See Invisibility', 2, 'XPHB'],
    ['Speak with Animals', 1, 'PHB'], ['Beast Sense', 2, 'PHB'],
  ] as const).map(([name, level, source]) => ({
    name, source, level, school: 'V', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  })));
  expect(results.map(result => result.status)).toEqual(results.map(() => 'inserted'));

  const saved = async (body: object) => {
    const sheet = await made.read();
    return (await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, ...body }).expect(200)).body as PcSheet;
  };
  const keys = (target: PcCatalogOptionDetail, sheet: Pick<PcSheet, 'build' | 'entity'>, extra: { featureId?: PcSheet['build']['features'][number]['id']; selections?: PcFeatureChoice[] } = {}) =>
    resolveAcquirePlan(target, { build: sheet.build, entity: sheet.entity, characterLevel: Math.max(1, sheet.build.levels?.length ?? 1), ...extra }).lines
      .filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
  /** Takes a feat or invocation, or changes a held one's answers. */
  const take = async (target: PcCatalogOptionDetail, selections: PcFeatureChoice[] = [], slot?: PcFeature) => {
    const sheet = await made.read();
    if (slot) sheet.build.features.push(slot);
    const featureId = sheet.build.features.find(row => row.source.catalogId === target.id)?.id;
    const sent = { ...(featureId ? { featureId } : {}), ...(selections.length ? { selections } : {}) };
    return saved({ build: sheet.build, acquire: [{ optionId: target.id, ...sent, keys: keys(target, sheet, sent) }] });
  };
  const level = async (name: string, to: number) => saved(made.levelTo(await made.read(), await option(name), to));
  const spell = (sheet: PcSheet, name: string) => sheet.calculated.spells.find(row => row.name === name && row.id !== 'my-copy')!;
  const cast = (sheet: PcSheet, row: { id: PcSpellId; sourceId: PcSpellSourceId }, payment: PcCastingPayment): PcSheetCommand =>
    ({ kind: 'cast', sourceId: row.sourceId, spellId: row.id, payment, expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
  const run = async (body: PcSheetCommand) => (await made.command(body).expect(200)).body as PcSheet;
  const update = (sheet: PcSheet, originRef: PcOriginRef) =>
    run({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build } });
  const ref = (sheet: PcSheet, target: PcCatalogOptionDetail) => `feature:${sheet.build.features.find(row => row.source.catalogId === target.id)!.id}` as const;
  /** The build saved back as read, which must change nothing. */
  const resaved = async (sheet: PcSheet) => {
    const next = await saved({ build: sheet.build });
    expect(next.build).toEqual(sheet.build);
    expect(next.play.spent).toEqual(sheet.play.spent);
    return next;
  };
  /** Everything a held row must keep through Update: its place, its uses and what stands beside it. */
  const row = (sheet: PcSheet, name: string) => {
    const { id, sourceId, freeUsePoolId } = spell(sheet, name);
    return { id, sourceId, freeUsePoolId, spent: sheet.play.spent, copy: sheet.build.spellSources.find(source => source.id === 'mine') };
  };
  return { ...made, load, option, saved, keys, take, levelUp: level, spell, cast, run, update, ref, resaved, row };
}

const withOwnCopy = (build: PcBuild, name: string, level: number): PcBuild => ({ ...build, spellSources: [...build.spellSources,
  { id: 'mine', origin: { name: 'Notes' }, spells: [{ id: 'my-copy', name, level, availability: 'alwaysPrepared' }] } as PcSpellSource] });
const AT_WILL = { kind: 'atWill' } as const;

describe('a granted spell is cast as its record prints', () => {
  test('a Warlock 2 casts Mage Armor at will after Update, spending nothing, and only through the grant', async () => {
    const { load, option, levelUp, take, saved, save, command, spell, cast, run, update, ref, resaved, row, read } = await world();
    await levelUp('Warlock', 2);
    const [shadows, sculptor] = [await option('Armor of Shadows'), await option('Sculptor')];
    await take(shadows);
    await take(sculptor);
    let sheet = await saved({ build: withOwnCopy((await read()).build, 'Mage Armor', 1) });
    await command(cast(sheet, spell(sheet, 'Mage Armor'), AT_WILL)).expect(409);
    const held = sheet;

    await load(false);
    sheet = await update(await resaved(held), ref(held, shadows));
    expect(row(sheet, 'Mage Armor')).toEqual(row(held, 'Mage Armor'));
    const pools = sheet.calculated.pools.map(pool => [pool.id, pool.current]);
    for (let casts = 0; casts < 3; casts += 1) sheet = await run(cast(sheet, spell(sheet, 'Mage Armor'), AT_WILL));
    expect(sheet.calculated.pools.map(pool => [pool.id, pool.current])).toEqual(pools);
    expect(sheet.play).toEqual(held.play);
    const pact = sheet.calculated.pools.find(pool => pool.kind === 'pact')!;
    await command(cast(sheet, spell(sheet, 'Mage Armor'), { kind: 'slot', poolId: pact.id })).expect(409);

    // A copy the player added and a grant whose text prints no such cast have no right to it, and none can be claimed.
    await command(cast(sheet, { id: 'my-copy' as PcSpellId, sourceId: 'mine' as PcSpellSourceId }, AT_WILL)).expect(409);
    await command(cast(sheet, spell(sheet, 'Jump'), AT_WILL)).expect(409);
    for (const claim of [{ binding: { kind: 'atWill', withSlot: true } }, { castLevel: 9 }]) {
      const build = { ...sheet.build, spellSources: sheet.build.spellSources.map(source => source.id === 'mine'
        ? { ...source, spells: source.spells.map(entry => ({ ...entry, ...claim })) } : source) };
      await save({ expectedRevision: sheet.revisions.build, build }).expect(400);
    }

    const without = { ...sheet.build, features: sheet.build.features.filter(feature => feature.source.catalogId !== shadows.id) };
    sheet = await saved({ build: without });
    expect(spell(sheet, 'Mage Armor')).toBeUndefined();
    expect(sheet.build.spellSources.find(source => source.id === 'mine')?.spells).toHaveLength(1);
  });

  test('an Asmodeus Tiefling 3 casts Hellish Rebuke at level 2, once per Long Rest', async () => {
    const { load, option, levelUp, saved, keys, command, spell, cast, run, update, resaved, row } = await world();
    let sheet = await levelUp('Wizard', 3);
    const [tiefling, asmodeus] = [await option('Tiefling'), await option('Asmodeus')];
    const build = { ...sheet.build, species: pcBuildOrigin(tiefling) };
    const selections = [{ key: 'lineage', selections: [{ key: `new-${asmodeus.id}`, label: asmodeus.name, catalogId: asmodeus.id }] }];
    sheet = await saved({ build, acquire: [{ optionId: tiefling.id, selections, keys: keys(tiefling, { build, entity: sheet.entity }, { selections }) }] });
    expect(sheet.calculated.spells.filter(entry => entry.name === 'Hellish Rebuke')).toHaveLength(1);
    const free = (from: PcSheet) => cast(from, spell(from, 'Hellish Rebuke'), { kind: 'freeUse', poolId: spell(from, 'Hellish Rebuke').freeUsePoolId! });
    const castLevel = (from: PcSheet) => {
      const result = previewPcSheetCommand(from, free(from));
      return result.ok && result.cast?.castLevel;
    };
    expect(castLevel(sheet)).toBe(1);
    sheet = await run(free(sheet));
    const held = sheet;

    await load(false);
    sheet = await update(await resaved(held), 'species');
    expect(row(sheet, 'Hellish Rebuke')).toEqual(row(held, 'Hellish Rebuke'));
    expect(spell(sheet, 'Hellish Rebuke')).toMatchObject({ level: 1, castLevel: 2, dc: 10, attack: 2 });
    await command(free(sheet)).expect(409);
    sheet = await run({ kind: 'rest', expected: { build: sheet.revisions.build, play: sheet.revisions.play }, rest: { kind: 'long', completed: true } });
    expect(castLevel(sheet)).toBe(2);
    sheet = await run(free(sheet));
    await command(free(sheet)).expect(409);
  });

  test("Telekinetic casts with the ability it raised, follows a changed increase and leaves with Undo", async () => {
    const { load, option, levelUp, take, saved, spell, update, ref, resaved, row, read, save } = await world();
    await levelUp('Wizard', 4);
    const before = await read();
    await saved({ entity: { abilityScores: { ...before.entity.abilityScores, int: 15 } } });
    const telekinetic = await option('Telekinetic');
    // The feat of level 4, so undoing that level takes it.
    const slot: PcFeature = { id: asiFeatId(4) as PcFeature['id'], name: telekinetic.name, category: 'feat', source: pcCatalogOrigin(telekinetic), choices: [], paragraphs: [] };
    const held = await take(telekinetic, [picked('ability-1', 'int')], slot);
    expect(held.entity.abilityScores.int).toBe(16);
    expect(spell(held, 'Mage Hand').dc).toBeUndefined();

    await load(false);
    let sheet = await update(await resaved(held), ref(held, telekinetic));
    expect(row(sheet, 'Mage Hand')).toEqual(row(held, 'Mage Hand'));
    // 8 + 2 + 3, and + 5.
    expect(spell(sheet, 'Mage Hand')).toMatchObject({ dc: 13, attack: 5 });
    expect(sheet.entity.abilityScores).toEqual(held.entity.abilityScores);

    // The points move with the answer, and the numbers follow the new ability.
    sheet = await take(await option('Telekinetic'), [picked('ability-1', 'cha')]);
    expect(sheet.entity.abilityScores).toMatchObject({ int: 15, cha: 11 });
    expect(spell(sheet, 'Mage Hand')).toMatchObject({ id: spell(held, 'Mage Hand').id, dc: 10, attack: 2 });

    const plan = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 4 }, new Map([[telekinetic.id, await option('Telekinetic')]]));
    sheet = (await save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity }).expect(200)).body as PcSheet;
    expect(spell(sheet, 'Mage Hand')).toBeUndefined();
    expect(sheet.entity.abilityScores).toMatchObject({ int: 15, cha: 10 });
  });

  test('Update drops the ability question a feat no longer asks, and its old answer decides nothing', async () => {
    const { load, option, levelUp, take, spell, cast, run, update, ref, resaved, row } = await world();
    await levelUp('Wizard', 4);
    const [enclave, initiate, robes] = [await option('Enclave Magic'), await option('Initiate of High Sorcery'), await option('Adept of the Red Robes')];
    let sheet = await take(enclave, [picked('ability-1', 'wis'), picked('spellcasting-ability', 'cha')]);
    expect(spell(sheet, 'Jump')).toMatchObject({ attack: 2 });
    sheet = await run(cast(sheet, spell(sheet, 'Jump'), { kind: 'freeUse', poolId: spell(sheet, 'Jump').freeUsePoolId! }));
    let held = sheet;
    await load(false);
    sheet = await update(await resaved(held), ref(held, enclave));
    expect(row(sheet, 'Jump')).toEqual(row(held, 'Jump'));
    // Wisdom 17, +3 and proficiency 2.
    expect(spell(sheet, 'Jump')).toMatchObject({ dc: 13, attack: 5 });
    expect(sheet.build.features[0].choices).toEqual([picked('ability-1', 'wis')]);

    await load(true);
    await take(initiate, [picked('spellcasting-ability', 'wis')]);
    held = await take(robes, [picked('spellcasting-ability', 'cha')]);
    const jump = (from: PcSheet) => from.calculated.spells.find(entry => entry.name === 'Jump' && entry.id !== spell(sheet, 'Jump').id)!;
    expect(jump(held).attack).toBe(2);
    await load(false);
    const next = await update(await resaved(held), ref(held, robes));
    expect(jump(next)).toMatchObject({ id: jump(held).id, freeUsePoolId: jump(held).freeUsePoolId, dc: 13, attack: 5 });
    expect(next.build.features.find(feature => feature.source.catalogId === robes.id)!.choices).toEqual([picked('initiate-ability', 'wis')]);

    // The followed feat's answer changes: Update of the follower follows it, over the answer it held.
    const changed = await take(initiate, [picked('spellcasting-ability', 'cha')]);
    const again = await update(await resaved(changed), ref(changed, robes));
    expect(jump(again)).toMatchObject({ id: jump(held).id, freeUsePoolId: jump(held).freeUsePoolId, attack: 2 });
    expect(again.build.features.find(feature => feature.source.catalogId === robes.id)!.choices).toEqual([picked('initiate-ability', 'cha')]);
  });

  test('Update keeps the ability a follower gave while the feat it follows is not on the sheet', async () => {
    const { load, option, levelUp, take, spell, update, resaved, ref } = await world();
    await levelUp('Wizard', 4);
    const robes = await option('Adept of the Red Robes');
    const held = await take(robes, [picked('spellcasting-ability', 'wis')]);
    const before = spell(held, 'Jump');
    expect(before.dc).toBeDefined();
    await load(false);
    const next = await update(await resaved(held), ref(held, robes));
    expect(spell(next, 'Jump')).toMatchObject({ id: before.id, ability: 'wis', dc: before.dc, attack: before.attack });
  });
});

describe('Update reconciles what a record grants', () => {
  test('a Diviner 10 loses the See Invisibility that is only an option of The Third Eye', async () => {
    const { load, option, levelUp, saved, keys, spell, update, resaved } = await world();
    let sheet = await levelUp('Wizard', 10);
    const diviner = await option('Diviner');
    const build = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, subclass: pcBuildOrigin(diviner) })) };
    const lines = resolveAcquirePlan(diviner, { build, entity: sheet.entity, classId: ID, characterLevel: 10 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    expect(lines).toEqual(expect.arrayContaining(keys(diviner, { build, entity: sheet.entity })));
    sheet = await saved({ build, acquire: [{ optionId: diviner.id, classId: ID, keys: lines }] });
    expect(spell(sheet, 'See Invisibility')).toBeDefined();
    const held = await saved({ build: withOwnCopy(sheet.build, 'See Invisibility', 2) });
    await load(false);
    sheet = await update(await resaved(held), `subclass:${ID}`);
    expect(spell(sheet, 'See Invisibility')).toBeUndefined();
    expect(sheet.build.spellSources.find(source => source.id === 'mine')?.spells).toHaveLength(1);
  });

  test('a Ranger 5 who holds Primal Awareness is offered its spells by Update, each free once and with slots', async () => {
    const { load, option, levelUp, command, spell, cast, run, ref, resaved } = await world();
    const held = await levelUp('Ranger', 5);
    expect(spell(held, 'Speak with Animals')).toBeUndefined();
    await load(false);
    await resaved(held);
    const primal = await option('Primal Awareness');
    const featureId = held.build.features.find(feature => feature.source.catalogId === primal.id)!.id;
    const offered = resolveAcquirePlan(primal, { build: held.build, entity: held.entity, classId: ID, featureId, characterLevel: 5 }).lines
      .filter(line => line.apply?.kind === 'spell' && !line.alreadyPresent);
    // The spells of 9, 13 and 17 wait for their level.
    expect(offered.map(line => line.label)).toEqual([expect.stringMatching(/speak with animals/i), expect.stringMatching(/beast sense/i)]);
    let sheet = await run({ kind: 'refreshOrigin', originRef: ref(held, primal), expected: { build: held.revisions.build }, keys: offered.map(line => line.key) });
    const free = (from: PcSheet, name: string) => cast(from, spell(from, name), { kind: 'freeUse', poolId: spell(from, name).freeUsePoolId! });
    sheet = await run(free(sheet, 'Speak with Animals'));
    await command(free(sheet, 'Speak with Animals')).expect(409);
    sheet = await run(free(sheet, 'Beast Sense'));
    sheet = await run(cast(sheet, spell(sheet, 'Speak with Animals'), { kind: 'slot', poolId: 'slot:1' as PcPoolId }));
    expect(sheet.play.spent['slot:1' as PcPoolId]).toBe(1);
    // They sit on the Ranger's own list with its ability.
    expect(spell(sheet, 'Beast Sense')).toMatchObject({ dc: 14, availability: 'alwaysPrepared' });
  });
});
