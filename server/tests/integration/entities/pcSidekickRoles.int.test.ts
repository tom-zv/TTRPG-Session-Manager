import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcAttack, PcBuild, PcFeatureChoice, PcSheet, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import type { Spell } from 'shared/domain/dnd5e/spell.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcSpellListOwners } from 'shared/domain/encounters/dnd5e/pcSpellLists.js';
import { dnd5ePool } from 'src/db.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { createHttpAgent, asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// TCE p144 and p146: the Spellcaster Sidekick's role (casting ability and spell lists) and school, and the Warrior
// Sidekick's martial role, from the pinned 5etools file, as the client's own preview sends them. Needs the importer's cache
// (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type Preview = { loading: boolean; invalid: boolean; requests: PcAcquireRequest[]; build: PcBuild; needed: number[];
  nodes: { id: string; option: PcCatalogOptionDetail; reached: { key: string }[] }[] };
type PreviewInput = [base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object];
type PreviewAcquire = (...input: [...PreviewInput,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }]) => Preview;

const SPELLCASTER = 'class:spellcaster sidekick|tce';
const branch = (group: string, id: string) => picks(`branch.${group}`, [id, id]);
const role = (id: 'mage' | 'healer' | 'prodigy') => branch('sidekick-role', id);
const classes = () => ({ classFile: pinnedClasses(['sidekick', 'TCE']) });
const BOOK = ['Wizard', 'Cleric', 'Druid', 'Bard', 'Warlock'] as const;

/** The rows as an import before the questions gave them. */
function unreviewed() {
  const { rows } = buildPcCatalogImportPlan({ classFiles: [{ file: 'class/class-pinned.json', data: classes().classFile }], races: { race: [], subrace: [] },
    backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] } }, createSourceFilter({ exclude: [], includeReprinted: true }));
  const caster = rows.find(row => row.key === SPELLCASTER)!.content;
  const metadata = structuredClone(caster.metadata);
  delete metadata.groups;
  delete metadata.spellGroups;
  delete metadata.spellLists;
  delete metadata.spellcasting!.abilityBranches;
  return {
    [SPELLCASTER]: { metadata, choices: caster.choices },
    'classFeature:empowered spells|spellcaster sidekick|tce|14|tce': { metadata: {}, choices: [] },
    'classFeature:martial role|warrior sidekick|tce|1|tce': { metadata: {}, choices: [] },
  };
}

async function world(throughLevel: number, earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld({ ...classes(), throughLevel }, earlier);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const byKey = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key]);
    return made.detail((rows[0] as { id: number }).id);
  };
  // The printed lists: a class for each, and a spell of its own on each, so a list shows which classes it unions.
  const spells: Record<string, number> = {};
  for (const name of BOOK) {
    const list = await made.create({ kind: 'class', name, description: 'Caster.' });
    for (const [spell, level] of [[`${name} Cantrip`, 0], [`${name} Spell`, 1]] as const) {
      spells[spell] = await made.createSpell(spell, false, level, false, 'TST', [name]);
      await made.onList(spells[spell], list.id);
    }
  }
  spells.Hidden = await made.createSpell('Hidden Wizard Spell', true, 1, false, 'TST', ['Wizard']);
  await made.onList(spells.Hidden, (await made.option('class', 'Wizard')).id);
  const caster = () => byKey(SPELLCASTER);
  /** What the player's spell picker reads for the held class, as names. */
  const listed = async () => {
    const { build } = await made.read();
    const entry = build.classes[0];
    const response = await asToken(createHttpAgent().get(`/api/dnd5e/spells?campaignId=${made.campaign.id}`), made.owner.token)
      .query({ listOptionId: entry.origin.catalogId, listOwners: JSON.stringify(pcSpellListOwners(build, entry)) }).expect(200);
    return (response.body as { spells: Spell[] }).spells.map(spell => spell.name).sort();
  };
  const scores = async (change: object) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, entity: { abilityScores: { ...sheet.entity.abilityScores, ...change } } }).expect(200);
  };
  const previewer = () => {
    const options = new Map<number, PcCatalogOptionDetail>();
    return async (...input: PreviewInput): Promise<Preview> => {
      for (;;) {
        const shown = previewAcquire(...input, { options, failed: new Set() });
        const missing = shown.needed.filter(id => !options.has(id));
        if (missing.length === 0) return shown;
        for (const option of await Promise.all(missing.map(id => made.detail(id)))) options.set(option.id, option);
      }
    };
  };
  const preview = async (change: (build: PcBuild) => PcBuild, items: object[], given: Record<string, PcFeatureChoice[]>) => {
    const sheet = await made.read();
    const show = previewer();
    const base = { build: change(sheet.build), entity: sheet.entity, previous: sheet.build };
    const choices: Record<string, object> = {};
    const now = () => show(base, items, { ticks: {}, choices });
    for (let step = 0; step < 4; step += 1) {
      for (const node of (await now()).nodes) {
        choices[node.id] = Object.fromEntries((given[node.option.name] ?? []).map(answer => [answer.key, { picks: answer.selections, text: answer.selections[0].label, dirty: true }]));
      }
    }
    const final = await now();
    expect([final.loading, final.invalid]).toEqual([false, false]);
    return { sheet, base, final };
  };
  /** The roles the last level's preview gives the Level stop's spell picker, before anything is saved. */
  let drafted: string[] = [];
  /** Levels the one class, with the spells the level stop picks at this level. */
  const level = async (to: number, name: 'Spellcaster Sidekick' | 'Warrior Sidekick', given: Record<string, PcFeatureChoice[]> = {}, chosen: string[] = []) => {
    if (to > throughLevel) throw new Error(`Missing class features above level ${throughLevel}.`);
    const klass = await made.option('class', name);
    const { sheet, base, final } = await preview(build => {
      const held = build.classes[0];
      const levels = Array.from({ length: to }, (_, i) => build.levels?.[i] ?? { level: i + 1, classId: ID, spells: [] as number[] });
      return { ...build, startingClassId: ID, armor: { ...build.armor, manual: null }, levels,
        classes: [{ ...held ?? { id: ID, origin: pcBuildOrigin(klass), hitDie: 8 as const }, level: to }] };
    }, [{ optionId: klass.id, classId: ID, classLevel: to }], given);
    drafted = final.build.classes.flatMap(entry => pcSpellListOwners(final.build, entry).flatMap(owner => owner.branches?.map(pick => pick.alternativeId) ?? []));
    let build = base.build;
    if (chosen.length) {
      build = structuredClone(build);
      build.levels![to - 1].spells.push(...chosen.map(spell => spells[spell]));
      let source = build.spellSources.find(row => row.classId === ID);
      if (!source) build.spellSources.push(source = { id: 'source-1' as PcSpellSourceId, classId: ID, origin: { name, catalogId: klass.id }, spells: [] });
      source.spells.push(...chosen.map(spell => ({ id: `pick-${spells[spell]}` as PcSpellId, spellId: spells[spell], name: spell,
        level: spell.endsWith('Cantrip') ? 0 : 1, availability: 'learned' as const })));
    }
    const acquire = final.requests.map(request => ({ ...request, keys: request.keys.filter(key => !/:spell(?:Source)?:/.test(key)) }))
      .filter(request => request.keys.length > 0 || request.selections);
    return made.save({ expectedRevision: sheet.revisions.build, build, acquire });
  };
  const ok = async (...args: Parameters<typeof level>) => {
    const response = await level(...args);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** A changed answer, as the client sends it: the finished level's row for the class, Edit choices for a feature. */
  const change = async (answer: PcFeatureChoice, feature?: string) => {
    const { build } = await made.read();
    const held = feature ? build.features.find(entry => entry.name === feature)! : undefined;
    const origin = held?.source ?? build.classes[0].origin;
    const name = feature ?? build.classes[0].origin.name;
    const choices = [answer, ...(held?.choices ?? []).filter(entry => entry.key !== answer.key)];
    const { sheet, final } = await preview(current => current, [{ optionId: origin.catalogId, classId: ID, ...(held ? { featureId: held.id, editing: true } : {}) }], { [name]: [answer] });
    const next = held ? { ...sheet.build, features: sheet.build.features.map(entry => entry.id === held.id ? { ...entry, choices } : entry) } : sheet.build;
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: next,
      acquire: final.requests.filter(request => request.keys.length > 0 || request.selections) });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  const steady = async () => {
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    return after;
  };
  const answers = (sheet: PcSheet) => (sheet.build.classes[0].origin.choices ?? []).map(({ key, selections }) => `${key}=${selections[0].key}`);
  return { ...made, byKey, caster, listed, scores, level, ok, change, steady, answers, spells, drafted: () => drafted };
}

/** Every spell of the sheet with the ability, DC and attack it is cast with. */
const cast = (sheet: PcSheet) => sheet.calculated.spells.map(spell => `${spell.name} ${spell.ability} ${spell.dc}/${spell.attack}`).sort();
const spellNames = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name)).sort();

describe.skipIf(!existsSync(join(pinnedData, 'class/class-sidekick.json')))('sidekick role choices', () => {
  test('Mage, Healer and Prodigy each cast from their own lists and ability, and keep the spells picked before', async () => {
    const { ok, level, scores, change, steady, listed, answers, undo, caster, drafted } = await world(6);
    await scores({ int: 15, wis: 12, cha: 8 });
    const PICKS = ['Wizard Cantrip', 'Wizard Spell'];
    const one = await ok(1, 'Spellcaster Sidekick', { 'Spellcaster Sidekick': [role('mage')] }, PICKS);
    expect([drafted(), answers(one)]).toEqual([['mage'], ['branch.sidekick-role=mage']]);
    expect(cast(one)).toEqual(['Wizard Cantrip int 12/4', 'Wizard Spell int 12/4']);
    // Reloaded and saved back.
    expect(cast(await steady())).toEqual(cast(one));
    expect(await listed()).toEqual(['Wizard Cantrip', 'Wizard Spell']);
    expect((await level(2, 'Spellcaster Sidekick', {}, ['Cleric Spell'])).status).toBe(400);

    await scores({ int: 16 });
    expect(cast(await ok(4, 'Spellcaster Sidekick'))).toEqual(['Wizard Cantrip int 13/5', 'Wizard Spell int 13/5']);
    expect(cast(await ok(5, 'Spellcaster Sidekick'))).toEqual(['Wizard Cantrip int 14/6', 'Wizard Spell int 14/6']);

    const healer = await change(role('healer'));
    expect([cast(healer), spellNames(healer)]).toEqual([['Wizard Cantrip wis 12/4', 'Wizard Spell wis 12/4'], PICKS]);
    expect(await listed()).toEqual(['Cleric Cantrip', 'Cleric Spell', 'Druid Cantrip', 'Druid Spell']);
    expect((await level(6, 'Spellcaster Sidekick', {}, ['Warlock Spell'])).status).toBe(400);
    const six = await ok(6, 'Spellcaster Sidekick', {}, ['Druid Spell']);
    expect(spellNames(six)).toEqual(['Druid Spell', ...PICKS].sort());

    const prodigy = await change(role('prodigy'));
    expect([spellNames(prodigy), prodigy.calculated.spells.map(spell => `${spell.ability} ${spell.dc}`)]).toEqual([
      ['Druid Spell', ...PICKS].sort(), ['cha 10', 'cha 10', 'cha 10']]);
    expect(await listed()).toEqual(['Bard Cantrip', 'Bard Spell', 'Warlock Cantrip', 'Warlock Spell']);
    await steady();

    const undone = await undo(2, [await caster()]);
    expect([undone.build.classes[0].level, answers(undone), spellNames(undone)]).toEqual([1, ['branch.sidekick-role=prodigy'], PICKS]);
    expect(undone.calculated.spells[0]).toMatchObject({ ability: 'cha', dc: 9, attack: 1 });
  });

  test('a Spellcaster from before the questions keeps its spells, is asked after Update and loses nothing', async () => {
    const { ok, scores, change, steady, listed, read, load, save, command, caster, spells } = await world(3, unreviewed());
    await scores({ int: 15 });
    await ok(3, 'Spellcaster Sidekick');
    // A spell added by hand, as the only way an empty list allowed.
    const bare = await read();
    const source = { id: 'source-1' as PcSpellSourceId, classId: ID, origin: { name: 'Spellcaster Sidekick', catalogId: (await caster()).id },
      spells: [{ id: 'hand' as PcSpellId, spellId: spells['Cleric Spell'], name: 'Cleric Spell', level: 1, availability: 'learned' as const }] };
    await save({ expectedRevision: bare.revisions.build, build: { ...bare.build, spellSources: [source] } }).expect(200);
    const held = await read();
    expect([held.calculated.spells[0].dc, await listed()]).toEqual([undefined, []]);

    await load({ ...classes(), throughLevel: 3 });
    const after = await steady();
    expect(after.build).toEqual(held.build);
    const updated = (await command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: after.revisions.build } }).expect(200)).body as PcSheet;
    expect([spellNames(updated), updated.calculated.spells[0].dc, updated.build.classes[0].origin.choices ?? []]).toEqual([['Cleric Spell'], undefined, []]);
    const mage = await change(role('mage'));
    expect(cast(mage)).toEqual(['Cleric Spell int 12/4']);
    expect(mage.build.features).toEqual(updated.build.features);
    expect(await listed()).toEqual(['Wizard Cantrip', 'Wizard Spell']);
  });

  test('Empowered Spells saves one school at 14', async () => {
    const { ok, change, steady, undo, byKey, caster } = await world(14);
    await ok(13, 'Spellcaster Sidekick', { 'Spellcaster Sidekick': [role('mage')] });
    const school = (name: string) => branch('empowered-school', name);
    const held = await ok(14, 'Spellcaster Sidekick', { 'Empowered Spells': [school('evocation')] });
    const chosen = (sheet: PcSheet) => sheet.build.features.find(feature => feature.name === 'Empowered Spells')?.choices.map(answer => answer.selections[0].key);
    expect(chosen(held)).toEqual(['evocation']);
    expect(chosen(await change(school('necromancy'), 'Empowered Spells'))).toEqual(['necromancy']);
    await steady();
    const feature = 'classFeature:empowered spells|spellcaster sidekick|tce|14|tce';
    expect(chosen(await undo(14, [await caster(), await byKey(feature)]))).toBeUndefined();
  });

  test('an Attacker adds 2 to every attack roll, a Defender nothing', async () => {
    const { ok, change, steady, scores, save, read, undo, byKey, load } = await world(1, unreviewed());
    await scores({ str: 16, int: 14 });
    await ok(1, 'Warrior Sidekick');
    const bare = await read();
    const longsword = { id: 'sword' as PcAttack['id'], name: 'Longsword', timing: 'action', roll: { kind: 'attack', ability: 'str', proficient: true },
      damage: [{ type: 'slashing', dice: { count: 1, sides: 8 }, ability: 'str' }] } satisfies PcAttack;
    const spell = { id: 'spell' as PcAttack['id'], name: 'Fire Bolt', timing: 'action', roll: { kind: 'spell', sourceId: 'own' as PcSpellSourceId, spellId: 'bolt' as PcSpellId, roll: 'attack' },
      damage: [{ type: 'fire', dice: { count: 1, sides: 10 } }] } satisfies PcAttack;
    const own = { id: 'own' as PcSpellSourceId, origin: { name: 'Innate' }, ability: 'int' as const,
      spells: [{ id: 'bolt' as PcSpellId, name: 'Fire Bolt', level: 0, availability: 'learned' as const }] };
    await save({ expectedRevision: bare.revisions.build, build: { ...bare.build, attacks: [longsword, spell], spellSources: [own] } }).expect(200);
    const rolls = (sheet: PcSheet) => sheet.calculated.attacks.filter(attack => ['Longsword', 'Fire Bolt'].includes(attack.name)).map(attack => `${attack.name} ${attack.rollValue}`);
    expect(rolls(await read())).toEqual(['Longsword 5', 'Fire Bolt 4']);

    const held = await read();
    await load({ ...classes(), throughLevel: 1 });
    const after = await steady();
    expect(after.build).toEqual(held.build);
    expect(after.build.features.find(entry => entry.name === 'Martial Role')!.choices).toEqual([]);
    const attacker = await change(branch('martial-role', 'attacker'), 'Martial Role');
    expect([rolls(attacker), attacker.calculated.spells.map(entry => [entry.attack, entry.dc])]).toEqual([['Longsword 7', 'Fire Bolt 6'], [[6, 12]]]);
    expect(rolls(await steady())).toEqual(['Longsword 7', 'Fire Bolt 6']);
    expect(rolls(await change(branch('martial-role', 'defender'), 'Martial Role'))).toEqual(['Longsword 5', 'Fire Bolt 4']);
    await change(branch('martial-role', 'attacker'), 'Martial Role');
    const role = 'classFeature:martial role|warrior sidekick|tce|1|tce';
    const gone = await undo(1, [await byKey('class:warrior sidekick|tce'), await byKey(role)]);
    expect([gone.build.classes, rolls(gone)]).toEqual([[], ['Longsword 5', 'Fire Bolt 4']]);
  });
});
