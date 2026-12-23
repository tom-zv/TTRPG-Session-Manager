import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcAttack, PcBuild, PcFeature, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcHasBranchEffects } from 'shared/domain/encounters/dnd5e/pcAcquire/marks.js';
import { pcBuildOrigin, pcCatalogOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcGrantedEffects } from 'shared/domain/encounters/dnd5e/pcSheet.js';
import { dnd5ePool } from 'src/db.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld, type PinnedRecords } from '../../support/pinnedPcCatalog.js';

// Choices the books state only in a feature's text (Aspect of the Wilds), from the pinned 5etools files: asked, saved,
// applied and changed as the client's own preview sends them. Needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it.
const readData = (file: string) => JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as Record<string, { name: string; source: string }[]>;
const only = (file: string, field: string, ...names: string[]) => readData(file)[field].filter(({ name, source }) => names.includes(`${name}|${source}`));

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
// The preview reads two components' modules for a word each.
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type Preview = { loading: boolean; invalid: boolean; requests: PcAcquireRequest[]; build: PcBuild; needed: number[];
  nodes: { id: string; option: PcCatalogOptionDetail; reached: { key: string }[] }[] };
type PreviewInput = [base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object];
type PreviewAcquire = (...input: [...PreviewInput,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }]) => Preview;

/** The content of these rows before their questions were read from the text. */
const unasked = (...keys: string[]) => Object.fromEntries(keys.map(key => [key, { metadata: {}, choices: [] }]));
const branch = (group: string, id: string, label: string) => picks(`branch.${group}`, [id, label]);

async function world(records: PinnedRecords, earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld(records, earlier);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const byKey = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key]);
    if (!rows[0]) throw new Error(`Missing ${key}`);
    return made.detail((rows[0] as { id: number }).id);
  };
  /** A preview as the client works it out: again with each option it says it needs, read from the catalog as it is now. */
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
  /** Saves what the preview sends for the items, each named option answered as given. */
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
  const send = async (body: object) => {
    const response = await made.save(body);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Levels the character in one class, with its subclass. Spells the case did not create are left out. */
  const level = async (to: number, classKey: string, subclassKey: string, given: Record<string, PcFeatureChoice[]> = {}, withSpells = false) => {
    const [klass, subclass] = [await byKey(classKey), await byKey(subclassKey)];
    const { sheet, base, final } = await preview(build => {
      const held = build.classes.find(entry => entry.id === ID);
      return { ...build, startingClassId: ID, classes: [{ ...held ?? { id: ID, origin: pcBuildOrigin(klass), hitDie: 8 as const }, level: to, subclass: held?.subclass ?? pcBuildOrigin(subclass) }],
        levels: Array.from({ length: to }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
    }, [klass, subclass].map(({ id }) => ({ optionId: id, classId: ID, classLevel: to })), given);
    return send({ expectedRevision: sheet.revisions.build, build: base.build, acquire: final.requests
      .map(request => ({ ...request, keys: request.keys.filter(key => withSpells || !/:spell(?:Source)?:/.test(key)) })).filter(request => request.keys.length > 0 || request.selections) });
  };
  /** Takes a feat or option by itself. */
  const add = async (option: PcCatalogOptionDetail, given: PcFeatureChoice[], nested: Record<string, PcFeatureChoice[]> = {}) => {
    const id = `added-${(await made.read()).build.features.length}` as PcFeature['id'];
    const feature: PcFeature = { id, name: option.name, source: pcCatalogOrigin(option), category: option.kind === 'feat' ? 'feat' : 'other', choices: given, paragraphs: [] };
    const { sheet, base, final } = await preview(build => ({ ...build, features: [...build.features, feature] }), [{ optionId: option.id, featureId: id }], { ...nested, [option.name]: given });
    return send({ expectedRevision: sheet.revisions.build, build: base.build, acquire: final.requests });
  };
  /** Edit choices: the answer replaces the saved one in the feature, and the preview's requests make its grants. */
  const change = async (name: string, answers: PcFeatureChoice[], at = 0) => {
    const { build } = await made.read();
    const feature = build.features.filter(entry => entry.name === name)[at];
    const { sheet, final } = await preview(held => held,
      [{ optionId: feature.source.catalogId, featureId: feature.id, ...(feature.classId ? { classId: feature.classId } : {}), editing: true }], { [name]: answers });
    const keys = new Set(answers.map(answer => answer.key));
    const choices = [...answers, ...feature.choices.filter(answer => !keys.has(answer.key) && !(answers.some(({ key }) => key.startsWith('branch.')) && !answer.key.startsWith('language')))];
    return send({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(entry => entry.id === feature.id ? { ...entry, choices } : entry) },
      acquire: final.requests.filter(request => request.keys.length > 0 || (request.selections && (pcHasBranchEffects(final.nodes[0].option) || answers.some(({ key }) => key === 'invocation-ability')))) });
  };
  /** The keys the feature still asks: a choice with no saved answer. */
  const open = async (name: string) => {
    const { build, entity } = await made.read();
    const feature = build.features.find(entry => entry.name === name)!;
    const { nodes } = await previewer()({ build, entity, previous: build },
      [{ optionId: feature.source.catalogId, featureId: feature.id, ...(feature.classId ? { classId: feature.classId } : {}), editing: true }], { ticks: {}, choices: {} });
    return nodes[0].reached.map(choice => choice.key).filter(key => !feature.choices.some(answer => answer.key === key));
  };
  const steady = async () => {
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    expect(after.entity).toMatchObject({ speeds: before.entity.speeds, senses: before.entity.senses, resistances: before.entity.resistances });
    return after;
  };
  return { ...made, byKey, level, add, change, open, steady };
}
const named = (sheet: PcSheet, name: string): PcFeature => sheet.build.features.find(feature => feature.name === name)!;
const resistances = (sheet: PcSheet) => (sheet.entity.resistances ?? []).map(entry => entry.damageType + (entry.conditionNote ? ` (${entry.conditionNote})` : ''));
const spells = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => `${spell.name} ${source.ability}`));

describe.skipIf(!existsSync(join(pinnedData, 'feats.json')))('choices the books state only in their text', () => {
  const WILD = ['class:barbarian|xphb', 'subclass:wild heart|barbarian|xphb|xphb'] as const;
  const ASPECT = 'subclassFeature:aspect of the wilds|barbarian|xphb|wild heart|xphb|6|xphb';
  const aspect = (id: string) => branch('aspect-of-the-wilds', id, id);
  const barbarian = () => ({ classFile: pinnedClasses(['barbarian', 'XPHB', 'Wild Heart|XPHB']) });
  const senses = (sheet: PcSheet) => sheet.entity.senses ?? [];

  test('Aspect of the Wilds is taken at 6, changed with its benefit, and leaves with the level', async () => {
    const { level, change, steady, undo, byKey } = await world(barbarian());
    const five = await level(5, ...WILD);
    const walk = five.calculated.speeds.walk;
    const owl = await level(6, ...WILD, { 'Aspect of the Wilds': [aspect('owl')] });
    expect(named(owl, 'Aspect of the Wilds').choices).toMatchObject([{ key: 'branch.aspect-of-the-wilds', selections: [{ key: 'owl' }] }]);
    expect([senses(owl), owl.calculated.speeds]).toEqual([['darkvision 60 ft.'], { walk }]);
    await steady();
    const panther = await change('Aspect of the Wilds', [aspect('panther')]);
    expect([senses(panther), panther.calculated.speeds]).toEqual([[], { walk, climb: walk }]);
    await steady();
    const salmon = await change('Aspect of the Wilds', [aspect('salmon')]);
    expect([senses(salmon), salmon.calculated.speeds]).toEqual([[], { walk, swim: walk }]);
    const back = await change('Aspect of the Wilds', [aspect('owl')]);
    expect([senses(back), back.calculated.speeds]).toEqual([['darkvision 60 ft.'], { walk }]);

    const undone = await undo(6, [await byKey(WILD[0]), await byKey(WILD[1]), await byKey(ASPECT)]);
    expect(undone.build.features.map(feature => feature.name)).toEqual(five.build.features.map(feature => feature.name));
    expect([senses(undone), undone.calculated.speeds]).toEqual([senses(five), five.calculated.speeds]);
  });

  test('a Barbarian from before the import keeps everything, sees the question open, and gains only the answer', async () => {
    const { level, change, open, steady, load, save, read } = await world(barbarian(), unasked(ASPECT));
    await level(6, ...WILD);
    // A Darkvision the player typed.
    const typed = await read();
    await save({ expectedRevision: typed.revisions.build, build: typed.build, entity: { senses: ['darkvision 60 ft.'] } }).expect(200);
    const held = await read();
    await load(barbarian());
    const after = await steady();
    expect([after.build, senses(after)]).toEqual([held.build, senses(held)]);
    expect(await open('Aspect of the Wilds')).toEqual(['branch.aspect-of-the-wilds']);
    expect(senses(await change('Aspect of the Wilds', [aspect('owl')]))).toEqual(['darkvision 120 ft.']);
    const panther = await change('Aspect of the Wilds', [aspect('panther')]);
    expect([senses(panther), panther.calculated.speeds.climb]).toEqual([['darkvision 60 ft.'], panther.calculated.speeds.walk]);
    expect(panther.build.features.map(feature => feature.name)).toEqual(held.build.features.map(feature => feature.name));
  });

  test('Bestial Soul swims, climbs or only jumps', async () => {
    const { level, change, steady } = await world({ classFile: pinnedClasses(['barbarian', 'PHB', 'Beast|TCE']) });
    const soul = (id: string) => branch('bestial-soul', id, id);
    const BEAST = ['class:barbarian|phb', 'subclass:beast|barbarian|phb|tce'] as const;
    const swimming = await level(6, ...BEAST, { 'Bestial Soul': [soul('swimming-speed')] });
    const { walk } = swimming.calculated.speeds;
    expect(swimming.calculated.speeds).toEqual({ walk, swim: walk });
    expect((await change('Bestial Soul', [soul('climbing-speed')])).calculated.speeds).toEqual({ walk, climb: walk });
    const jumping = await change('Bestial Soul', [soul('extended-jump')]);
    expect([jumping.calculated.speeds, named(jumping, 'Bestial Soul').choices[0].selections[0].key]).toEqual([{ walk }, 'extended-jump']);
    await steady();
  });

  // The subclass asks for the cantrip, as before; Dread Allegiance asks the god, which gives the resistance.
  describe('Dread Allegiance', () => {
    const SCION = ['class:rogue|xphb', 'subclass:scion of the three|rogue|xphb|frhof'] as const;
    const FEATURE = 'subclassFeature:dread allegiance|rogue|xphb|scion of the three|frhof|3|frhof';
    const rogue = () => ({ classFile: pinnedClasses(['rogue', 'XPHB', 'Scion of the Three|FRHoF']) });
    const GODS = { bane: ['bane-minor-illusion', 'Bane (Minor Illusion)'], myrkul: ['myrkul-chill-touch', 'Myrkul (Chill Touch)'] } as const;
    const god = (name: keyof typeof GODS) => branch('dread-allegiance', GODS[name][0], GODS[name][1]);

    /** A Scion 3 with Chill Touch, an attack rolled with it and a note on it, from before the import of the question, then imported. */
    async function heldScion() {
      const made = await world(rogue(), unasked(FEATURE));
      const id = await made.createSpell('Chill Touch', false, 0, false, 'XPHB');
      const picked = await made.level(3, ...SCION, { 'Scion of the Three': [picks('spells-1-innate-3-1', ['new-1', 'Chill Touch', { spellId: id }])] }, true);
      const [source] = picked.build.spellSources;
      const attack = { id: 'attack-1' as PcAttack['id'], name: 'Chill Touch', timing: 'action', roll: { kind: 'spell', sourceId: source.id, spellId: source.spells[0].id, roll: 'attack' },
        damage: [{ type: 'necrotic', dice: { count: 1, sides: 10 } }], notes: 'Cold hand' } satisfies PcAttack;
      await made.save({ expectedRevision: picked.revisions.build, build: { ...picked.build, attacks: [attack] } }).expect(200);
      const held = await made.read();
      await made.load(rogue());
      const update = async () => {
        const { body } = await made.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: (await made.read()).revisions.build } }).expect(200);
        const { refreshIssues } = body as PcSheet;
        const { build } = await made.read();
        // What the subclass gave: the same copy of the cantrip, its answer, and the attack and note that use it.
        expect([refreshIssues ?? [], build.spellSources, build.attacks, build.classes[0].subclass?.choices]).toEqual([[], held.build.spellSources, held.build.attacks, held.build.classes[0].subclass?.choices]);
        return made.read();
      };
      return { ...made, held, update };
    }

    test('updated before a god is chosen, the held cantrip stays as it is, also at a second Update', async () => {
      const { held, update, open, change, steady, undo, byKey } = await heldScion();
      expect(spells(held)).toEqual(['Chill Touch int']);
      expect((await steady()).build).toEqual(held.build);
      const once = await update();
      expect(resistances(once)).toEqual([]);
      expect(await open('Dread Allegiance')).toEqual(['branch.dread-allegiance']);
      expect((await update()).build).toEqual(once.build);
      const myrkul = await change('Dread Allegiance', [god('myrkul')]);
      expect([resistances(myrkul), spells(myrkul), myrkul.build.attacks]).toEqual([['necrotic'], ['Chill Touch int'], held.build.attacks]);
      await steady();
      const undone = await undo(3, await Promise.all([...SCION, FEATURE].map(byKey)));
      expect([resistances(undone), spells(undone), undone.build.features.some(feature => feature.name === 'Dread Allegiance')]).toEqual([[], [], false]);
      expect(undone.build.attacks).toMatchObject([{ name: 'Chill Touch', notes: 'Cold hand', roll: { kind: 'manual' } }]);
    });

    test('a god chosen before the Update gives its resistance alone, also one that does not match the cantrip', async () => {
      const { update, change } = await heldScion();
      for (const [name, type] of [['myrkul', 'necrotic'], ['bane', 'psychic']] as const) {
        const chosen = await change('Dread Allegiance', [god(name)]);
        expect([resistances(chosen), spells(chosen)]).toEqual([[type], ['Chill Touch int']]);
        expect(resistances(await update())).toEqual([type]);
      }
    });

    test('without Dread Allegiance on the sheet, Update leaves the cantrip and adds no god', async () => {
      const { update, read, save } = await heldScion();
      const { build, revisions } = await read();
      await save({ expectedRevision: revisions.build, build: { ...build, features: build.features.filter(feature => feature.name !== 'Dread Allegiance') } }).expect(200);
      const updated = await update();
      expect([updated.build.features.some(feature => feature.name === 'Dread Allegiance'), resistances(updated)]).toEqual([false, []]);
    });
  });

  test('a resistance of an aura or an infused armor carries its note, and Planar Wanderer\'s changes alone', async () => {
    const { add, change, steady, option } = await world({ feats: only('feats.json', 'feat', 'Planar Wanderer|SatO'), optionalFeatures: only('optionalfeatures.json', 'optionalfeature', 'Resistant Armor|TCE') });
    const NOTE = 'While wearing the infused armor and attuned to it';
    await add(await option('optionalFeature', 'Resistant Armor'), [branch('resistant-armor', 'fire', 'Fire')]);
    const both = await add(await option('feat', 'Planar Wanderer'), [picks('resistance-1', ['resistances:fire', 'Fire'])]);
    expect(resistances(both)).toEqual([`fire (${NOTE})`, 'fire']);
    expect(resistances(await change('Planar Wanderer', [picks('resistance-1', ['resistances:cold', 'Cold'])]))).toEqual([`fire (${NOTE})`, 'cold']);
    expect(resistances(await change('Resistant Armor', [branch('resistant-armor', 'force', 'Force')]))).toEqual(['cold', `force (${NOTE})`]);
    await steady();
  });

  test('Zhentarim Tactics moves its Expertise and Whispers of the Dead its proficiency', async () => {
    const { add, change, steady, option, read, save, level } = await world({
      feats: only('feats.json', 'feat', 'Zhentarim Tactics|FRHoF'), classFile: pinnedClasses(['rogue', 'XPHB', 'Phantom|RHW']) });
    const start = await read();
    await save({ expectedRevision: start.revisions.build, build: { ...start.build, skills: { ...start.build.skills, stealth: { rank: 'proficient' }, insight: { rank: 'proficient' } } } }).expect(200);
    const rank = (sheet: PcSheet, ...skills: ('stealth' | 'insight' | 'arcana' | 'history')[]) => skills.map(skill => sheet.build.skills[skill]?.rank);
    const tactics = (skill: string) => picks('expertise-1', [skill, skill]);
    const stealth = await add(await option('feat', 'Zhentarim Tactics'), [tactics('stealth'), picks('ability-1', ['dex', 'Dexterity'])]);
    expect(rank(stealth, 'stealth', 'insight')).toEqual(['expertise', 'proficient']);
    expect(rank(await change('Zhentarim Tactics', [tactics('insight')]), 'stealth', 'insight')).toEqual(['proficient', 'expertise']);
    await steady();

    const whispers = (value: string) => picks('whispers-1', [value, value.slice(value.indexOf(':') + 1)]);
    const phantom = await level(3, 'class:rogue|xphb', 'subclass:phantom|rogue|xphb|rhw', { 'Whispers of the Dead': [whispers('skill:arcana')] });
    expect(rank(phantom, 'arcana', 'stealth')).toEqual(['proficient', 'proficient']);
    const history = await change('Whispers of the Dead', [whispers('skill:history')]);
    expect(rank(history, 'arcana', 'history', 'insight')).toEqual(['none', 'proficient', 'expertise']);
    await steady();
  });

  test('a favored enemy, terrain and damage type is saved by name, with a typed pair of races, and may be repeated', async () => {
    const { add, change, steady, option, level, undo, byKey, save } = await world({ feats: only('feats.json', 'feat', 'Elemental Adept|XPHB'), classFile: pinnedClasses(['ranger', 'PHB', 'Hunter|PHB']) });
    const HUNTER = ['class:ranger|phb', 'subclass:hunter|ranger|phb|phb'] as const;
    // TCE prints a replacement for each, so the class asks which of the two the character has.
    const KEPT = [branch('replaces-favored-enemy', 'printed', 'Favored Enemy'), branch('replaces-natural-explorer', 'printed', 'Natural Explorer')];
    const five = await level(5, ...HUNTER, { Ranger: KEPT, 'Favored Enemy': [branch('favored-enemy', 'dragons', 'Dragons')], 'Natural Explorer': [branch('favored-terrain', 'coast', 'Coast')] });
    expect([named(five, 'Favored Enemy').choices, named(five, 'Natural Explorer').choices])
      .toEqual([[branch('favored-enemy', 'dragons', 'Dragons')], [branch('favored-terrain', 'coast', 'Coast')]]);
    const RACES = { key: 'favored-enemy-two-humanoid-races', selections: [{ key: 'gnolls-and-orcs', label: 'Gnolls and orcs' }] };
    const paired = await change('Favored Enemy', [branch('favored-enemy', 'two-humanoid-races', 'Two humanoid races'), RACES]);
    expect(named(paired, 'Favored Enemy').choices).toEqual([branch('favored-enemy', 'two-humanoid-races', 'Two humanoid races'), RACES]);
    // The same terrain again at 6: marked by the client, never refused.
    const IMPROVED = 'Favored Enemy and Natural Explorer improvements';
    const six = await level(6, ...HUNTER, { [IMPROVED]: [branch('favored-terrain', 'coast', 'Coast'), branch('favored-enemy', 'undead', 'Undead'), picks('language-1', ['language:elvish', 'Elvish'])] });
    expect(named(six, IMPROVED).choices.map(answer => answer.selections[0].label).sort()).toEqual(['Coast', 'Elvish', 'Undead']);
    expect(six.build.training.languages).toContain('Elvish');
    const undone = await undo(6, [await byKey(HUNTER[0]), await byKey(HUNTER[1])]);
    expect(undone.build.training.languages).toEqual(paired.build.training.languages);

    const adept = await option('feat', 'Elemental Adept');
    for (const ability of [['int', 'Intelligence'], ['wis', 'Wisdom']] as const) await add(adept, [branch('elemental-adept', 'fire', 'Fire'), picks('ability-1', [...ability])]);
    const twice = await change('Elemental Adept', [branch('elemental-adept', 'cold', 'Cold')], 1);
    expect(twice.build.features.filter(feature => feature.name === 'Elemental Adept').map(feature => feature.choices.find(answer => answer.key === 'branch.elemental-adept')?.selections[0].label))
      .toEqual(['Fire', 'Cold']);
    // Removing the later one takes its increase and leaves the earlier answer.
    const later = twice.build.features.filter(feature => feature.name === 'Elemental Adept')[1];
    const removed = await save({ expectedRevision: twice.revisions.build, build: { ...twice.build, features: twice.build.features.filter(feature => feature !== later) } }).expect(200);
    const { build, entity } = removed.body as PcSheet;
    expect(build.features.filter(feature => feature.name === 'Elemental Adept').map(feature => feature.choices.map(answer => answer.selections[0].label).sort())).toEqual([['Fire', 'Intelligence']]);
    expect([entity.abilityScores.int, entity.abilityScores.wis]).toEqual([undone.entity.abilityScores.int + 1, undone.entity.abilityScores.wis]);
    await steady();
  });

  // TCE p79: "Your spellcasting ability for the invocation is Intelligence, Wisdom, or Charisma".
  describe("Eldritch Adept's invocation", () => {
    const INVOCATIONS = ['Armor of Shadows|XPHB', 'Pact of the Chain|XPHB', 'Eldritch Mind|XPHB'];
    const invocations = () => ({ feats: only('feats.json', 'feat', 'Eldritch Adept|TCE'), optionalFeatures: only('optionalfeatures.json', 'optionalfeature', ...INVOCATIONS) });
    const casts = (id: string, label: string) => picks('invocation-ability', [id, label]);
    const shownAbility = (sheet: PcSheet) => sheet.build.spellSources.map(source => [source.origin.name, source.ability]);
    async function adeptWorld(earlier?: Parameters<typeof pinnedWorld>[1]) {
      const made = await world(invocations(), earlier);
      await Promise.all(['Mage Armor', 'Find Familiar'].map(name => made.createSpell(name, false, 1, false, 'XPHB')));
      const feat = await made.byKey('feat:eldritch adept|tce');
      const question = feat.choices.find(choice => choice.kind === 'optionalFeature')!;
      const take = async (name: string, given: Record<string, PcFeatureChoice[]> = {}) => {
        const target = await made.byKey(`optionalFeature:${name.toLowerCase()}|xphb`);
        return made.add(feat, [picks(question.key, [`option:${target.id}`, target.name, { catalogId: target.id }])], given);
      };
      return { ...made, take };
    }

    test('asks its casting ability, saves it and changes it', async () => {
      const { take, change, open, steady } = await adeptWorld();
      const taken = await take('Armor of Shadows', { 'Armor of Shadows': [casts('int', 'Intelligence')] });
      expect([named(taken, 'Armor of Shadows').choices, shownAbility(taken)]).toMatchObject([[{ key: 'invocation-ability', selections: [{ key: 'int' }] }], [['Armor of Shadows', 'int']]]);
      expect(await open('Armor of Shadows')).toEqual([]);
      await steady();
      expect(shownAbility(await change('Armor of Shadows', [casts('wis', 'Wisdom')]))).toEqual([['Armor of Shadows', 'wis']]);
      await steady();
    });

    test('asks nothing for one that casts nothing', async () => {
      const { take, open } = await adeptWorld();
      const taken = await take('Eldritch Mind');
      expect([await open('Eldritch Mind'), taken.build.spellSources]).toEqual([[], []]);
    });

    test('one held from before the question keeps its Charisma, also through Update, until it is answered', async () => {
      const key = 'optionalFeature:pact of the chain|xphb';
      const { take, change, open, load, command, read } = await adeptWorld({ [key]: { choices: [], metadata: { spellcastingAbility: 'cha', spellGroups: [{ id: 'spells-1', label: 'Spell package 1', ability: 'cha' }],
        spellSuggestions: [{ name: 'find familiar', source: 'XPHB', mode: 'innate', spellGrant: { groupId: 'spells-1', terms: { kind: 'atWill' } } }] } } });
      expect(shownAbility(await take('Pact of the Chain'))).toEqual([['Pact of the Chain', 'cha']]);
      await load(invocations());
      expect(await open('Pact of the Chain')).toEqual(['invocation-ability']);
      const held = (await command({ kind: 'refreshOrigin', originRef: `feature:${named(await read(), 'Pact of the Chain').id}`, expected: { build: (await read()).revisions.build } }).expect(200)).body as PcSheet;
      expect(shownAbility(held)).toEqual([['Pact of the Chain', 'cha']]);
      expect(await open('Pact of the Chain')).toEqual(['invocation-ability']);
      expect(shownAbility(await change('Pact of the Chain', [casts('int', 'Intelligence')]))).toEqual([['Pact of the Chain', 'int']]);
    });
  });

  // Its Draconic Sorcery refers to the 2024 Sorcerer's Elemental Affinity, which asks the resistance.
  test('a World of Warcraft Evoker chooses the resistance of Elemental Affinity', async () => {
    const { level, change } = await world({ classFile: pinnedClasses(['evoker', 'WoW', 'Draconic|WoW'], ['sorcerer', 'XPHB', 'Draconic|XPHB']) });
    const affinity = (type: string) => picks('resistance-1', [`resistances:${type}`, type]);
    const sheet = await level(6, 'class:evoker|wow', 'subclass:draconic|evoker|wow|wow', { 'Elemental Affinity': [affinity('fire')] });
    expect(resistances(sheet)).toEqual(['fire']);
    expect(resistances(await change('Elemental Affinity', [affinity('cold')]))).toEqual(['cold']);
  });
});

// The effects no printed record of this group gives yet: a fixed speed, an Armor Class bonus and a natural attack.
describe('a homebrew feature whose answers give a speed, an armor bonus or a natural attack', () => {
  const of = (alternativeId: string) => ({ groupId: 'form', alternativeId });
  const form = (id: string) => branch('form', id, id);
  async function homebrew() {
    const made = await world({});
    const { id } = await made.create({ kind: 'classFeature', name: 'Forms', description: 'Take a form.', level: 2, metadata: {
      groups: [{ id: 'form', label: 'Choose a form', alternatives: [{ id: 'eagle', label: 'Eagle' }, { id: 'shell', label: 'Shell' }, { id: 'claw', label: 'Claw' }, { id: 'wits', label: 'Wits', textOnly: true }] }],
      speeds: { fly: 40 }, speedBranches: { fly: of('eagle') }, armorBonus: { when: 'always', amount: 1, branch: of('shell') },
      unarmedRules: ['bite6'], unarmedBranches: { bite6: of('claw') },
    } });
    const shaper = await made.detail((await made.create({ kind: 'class', name: 'Shaper', description: 'Shapes.', metadata: { hitDie: { count: 1, faces: 8 } }, references: [{ relation: 'progression', optionId: id, level: 2 }] })).id);
    await made.save(made.levelTo(await made.read(), shaper, 2)).expect(200);
    // The character's typed Armor Class covers a bonus, so the bonus itself is read.
    const shown = (sheet: PcSheet) => ({ fly: sheet.calculated.speeds.fly, ac: (pcGrantedEffects(sheet.build).armorBonus ?? []).reduce((sum, bonus) => sum + bonus.amount, 0), bites: sheet.calculated.attacks.filter(attack => attack.id === 'unarmed:bite6').length });
    return { ...made, forms: await made.detail(id), shaper, shown };
  }

  test('each is given with its answer alone, through an unchanged save, Update and Undo', async () => {
    const { change, read, steady, shown, command, undo, forms, shaper } = await homebrew();
    const none = shown(await read());
    expect(none).toEqual({ fly: undefined, ac: 0, bites: 0 });
    const given = { eagle: { ...none, fly: 40 }, shell: { ...none, ac: 1 }, claw: { ...none, bites: 1 }, wits: none };
    for (const id of ['shell', 'claw', 'eagle', 'wits', 'claw', 'shell', 'eagle'] as const) {
      expect([id, shown(await change('Forms', [form(id)]))]).toEqual([id, given[id]]);
      const sheet = await steady();
      expect([id, shown((await command({ kind: 'refreshOrigin', originRef: `feature:${named(sheet, 'Forms').id}`, expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet)]).toEqual([id, given[id]]);
    }
    expect(resolveChangePlan(await read(), { kind: 'removeLevels', fromLevel: 2 }, new Map([[forms.id, forms], [shaper.id, shaper]])).removes)
      .toContainEqual(expect.objectContaining({ what: 'speed', id: 'fly', label: 'Fly speed 40 ft.' }));
    expect(shown(await undo(2, [forms, shaper]))).toEqual(none);
  });

  // The answer itself still reaches the player, as every answer of a hidden feature does; the effect's stored mark does not repeat it.
  test('hidden from the player, the effect stays and its mark names neither the group nor the answer', async () => {
    const { change, read, owner, hide, forms, shown } = await homebrew();
    await change('Forms', [form('shell')]);
    const open = await read();
    expect(named(open, 'Forms').source.applied).toContain('effect.armorBonus=always:1|form:shell');
    const before = shown(open);
    await hide(forms.id);
    const seen = await read(owner.token);
    expect(shown(seen)).toEqual(before);
    const hidden = named(seen, 'Forms');
    expect([hidden.source.applied, hidden.choices]).toEqual([['effect.armorBonus=always:1'], [branch('form', 'shell', 'Shell')]]);
  });
});
