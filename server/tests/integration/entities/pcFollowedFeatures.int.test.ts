import { existsSync } from 'node:fs';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcSpellPlaces } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { catalogIds, ID } from '../../support/pcAcquireSetup.js';
import { classWorld, type Preview } from '../../support/pcClassPreview.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// Class features picked inside another, from their pinned records (01b77a4f): what the pick gives comes and goes with it.

const caster = (name: string, cantrips: number[], features: string[]) => ({ name, source: 'XPHB', edition: 'one', hd: { number: 1, faces: 8 }, proficiency: ['wis', 'cha'],
  spellcastingAbility: 'wis', casterProgression: 'full', cantripProgression: cantrips, preparedSpellsProgression: Array(20).fill(4), preparedSpellsChange: 'restLong', classFeatures: features });
const steps = (first: number) => Array.from({ length: 20 }, (_, index) => first + (index >= 3 ? 1 : 0) + (index >= 9 ? 1 : 0));
const role = (className: string, name: string, text: string) => ({ name, source: 'XPHB', className, classSource: 'XPHB', level: 1, entries: [text] });
const order = (className: string, name: string, roles: string[]) => ({ name, source: 'XPHB', className, classSource: 'XPHB', level: 1, entries: ['You have dedicated yourself to one of the following sacred roles of your choice.',
  { type: 'entries', entries: [{ type: 'options', count: 1, entries: roles.map(entry => ({ type: 'refClassFeature', classFeature: `${entry}|${className}|XPHB|1|XPHB` })) }] }] });
const extra = (list: string, skill: string) => `You know one extra cantrip from the {@filter ${list} spell list|spells|class=${list}}. In addition, you get a bonus to your Intelligence ({@skill Arcana|XPHB} or {@skill ${skill}|XPHB}) checks.`;
const trained = (armor: string) => `Trained for battle, you gain proficiency with Martial weapons and training with ${armor} armor.`;

const ORDERS = [
  { className: 'Cleric', parent: 'Divine Order', scholar: 'Thaumaturge', fighter: 'Protector', armor: 'Heavy', skill: 'Religion', cantrips: 3 },
  { className: 'Druid', parent: 'Primal Order', scholar: 'Magician', fighter: 'Warden', armor: 'Medium', skill: 'Nature', cantrips: 2 },
];

const resisted = ({ entity }: PcSheet) => (entity.resistances ?? []).map(entry => entry.damageType);

describe.each(ORDERS)('$parent', ({ className, parent, scholar, fighter, armor, skill, cantrips }) => {
  async function world() {
    const made = await pinnedWorld({ classFile: {
      class: [caster(className, steps(cantrips), [`${parent}|${className}|XPHB|1`])],
      classFeature: [order(className, parent, [scholar, fighter]), role(className, scholar, extra(className, skill)), role(className, fighter, trained(armor))],
    } });
    const klass = await made.option('class', className);
    const [chosen, sage, warrior] = [await made.option('classFeature', parent), await made.option('classFeature', scholar), await made.option('classFeature', fighter)];
    const cantrip = async (name: string, list = className) => ({ name, spellId: await made.createSpell(name, false, 0, false, 'XPHB', [list]) });
    const [light, foreign] = [await cantrip('Sacred Light'), await cantrip('Foreign Spark', 'Wizard')];
    await made.save(made.levelTo(await made.read(), klass, 1)).expect(200);
    const parentId = (await made.read()).build.features.find(feature => feature.source.catalogId === chosen.id)!.id;
    const choice = chosen.choices[0].key;
    /** The parent's answer and the picked role's own lines, as the preview sends them. */
    const take = async (target: PcCatalogOptionDetail, selections?: PcFeatureChoice[]) => {
      const sheet = await made.read();
      const child = made.asks({ ...sheet, build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.from?.choice !== choice),
        training: { ...sheet.build.training, weapons: [], armor: [] } } }, target, selections);
      const requests: PcAcquireRequest[] = [
        { optionId: chosen.id, classId: ID, featureId: parentId, selections: [picks(choice, ['new-1', target.name, { catalogId: target.id }])], keys: [`${chosen.id}:feature:choice.${choice}.${target.id}`] },
        { ...child, keys: child.keys.filter(key => key !== `${target.id}:feature:${target.id}`) },
      ];
      return requests;
    };
    const extraCantrip = (spell: { name: string; spellId: number }) => [picks('extra-cantrip', ['new-1', spell.name, { spellId: spell.spellId }])];
    return { ...made, klass, chosen, sage, warrior, light, foreign, take, extraCantrip };
  }
  const roleOf = ({ build }: PcSheet) => build.features.filter(feature => feature.from).map(feature => feature.name);
  const spells = ({ build }: PcSheet) => build.spellSources.flatMap(source => source.spells.map(spell => spell.name));

  test('the scholar knows one more cantrip of the class list outside the table\'s number, which goes when the other role is picked', async () => {
    const { klass, chosen, sage, warrior, light, foreign, take, extraCantrip, saved, refused, unchanged, read, levelTo, save, undo } = await world();
    expect(await refused(await take(sage, extraCantrip(foreign)))).toEqual(['The spell is not available.']);
    const sheet = await saved(await take(sage, extraCantrip(light)));
    expect([roleOf(sheet), spells(sheet)]).toEqual([[scholar], ['Sacred Light']]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);

    for (const [level, limit] of [[1, cantrips], [4, cantrips + 1], [10, cantrips + 2]]) {
      if (level > 1) await save(levelTo(await read(), klass, level)).expect(200);
      const { build, calculated } = await read();
      expect(calculated.spellPreparation[0]).toMatchObject({ cantripLimit: limit });
      const place = pcSpellPlaces(build, build.classes[0]);
      expect(build.spellSources.flatMap(source => source.spells).map(place)).toEqual([undefined]);
    }
    const undone = await undo(4, [klass, chosen, sage, warrior]);
    expect([roleOf(undone), spells(undone)]).toEqual([[scholar], ['Sacred Light']]);

    const swapped = await saved(await take(warrior));
    expect([roleOf(swapped), spells(swapped)]).toEqual([[fighter], []]);
  });

  test('the fighter holds its weapons and armor once and loses both with the pick, the other role or the level', async () => {
    const { klass, chosen, sage, warrior, light, take, extraCantrip, saved, unchanged, undo } = await world();
    const sheet = await saved(await take(warrior));
    expect([roleOf(sheet), sheet.build.training.weapons, sheet.build.training.armor]).toEqual([[fighter], ['Martial'], [armor]]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);

    const swapped = await saved(await take(sage, extraCantrip(light)));
    expect([roleOf(swapped), swapped.build.training.weapons, swapped.build.training.armor]).toEqual([[scholar], [], []]);
    await saved(await take(warrior));
    const undone = await undo(1, [klass, chosen, sage, warrior]);
    expect([undone.build.features, undone.build.training.weapons, undone.build.training.armor]).toEqual([[], [], []]);
  });
});

// PHB p. 102 and XPHB p. 148: the draconic sorcerer's dragon and damage type.
describe('the draconic sorcerer', () => {
  const sorcerer = (source: 'PHB' | 'XPHB', feature: string, level: number, entries: string[]) => {
    const path = { className: 'Sorcerer', classSource: source, subclassShortName: 'Draconic', subclassSource: source, source };
    return {
      class: [{ name: 'Sorcerer', source, edition: source === 'PHB' ? 'classic' : 'one', hd: { number: 1, faces: 6 },
        classFeatures: [{ classFeature: `Sorcerous Origin|Sorcerer|${source}|${level}`, gainSubclassFeature: true }] }],
      classFeature: [{ name: 'Sorcerous Origin', source, className: 'Sorcerer', classSource: source, level, entries: ['Choose an origin.'] }],
      subclass: [{ name: 'Draconic Sorcery', shortName: 'Draconic', source, className: 'Sorcerer', classSource: source, subclassFeatures: [`${feature}|Sorcerer|${source}|Draconic|${source}|${level}`] }],
      subclassFeature: [{ name: feature, ...path, level, entries }],
    };
  };
  async function world(classFile: Record<string, object[]>, featureName: string, level: number, earlier?: Parameters<typeof pinnedWorld>[1]) {
    const made = await pinnedWorld({ classFile }, earlier);
    const [klass, subclass, feature] = [await made.option('class', 'Sorcerer'), await made.option('subclass', 'Draconic Sorcery'), await made.option('subclassFeature', featureName)];
    const request = made.levelTo(await made.read(), klass, level);
    const build = { ...request.build, classes: request.build.classes.map(entry => ({ ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } })) };
    const sheet = await made.read();
    await made.saved([...request.acquire, made.asks({ ...sheet, build }, subclass)], { build });
    const featureId = (await made.read()).build.features.find(entry => entry.source.catalogId === feature.id)!.id;
    const own = made.asks(await made.read(), feature, undefined, featureId);
    if (own.keys.length) await made.saved([own]);
    const answer = async (given: PcFeatureChoice, option = feature) => [made.asks(await made.read(), option, [given], featureId)];
    return { ...made, klass, subclass, feature, featureId, answer };
  }

  test('Elemental Affinity asks one of five damage types and gives that resistance, which follows the answer', async () => {
    const { klass, subclass, feature, answer, saved, refused, unchanged, undo } = await world(
      sorcerer('XPHB', 'Elemental Affinity', 6, ['Your draconic magic has an affinity with a damage type. Choose one of those types: Acid, Cold, Fire, Lightning, or Poison. You have Resistance to that damage type.']), 'Elemental Affinity', 6);
    const type = (name: string) => picks('resistance-1', [`resistances:${name.toLowerCase()}`, name]);
    expect(await refused(await answer(type('Thunder')))).toHaveLength(1);
    expect(resisted(await saved(await answer(type('Cold'))))).toEqual(['cold']);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    expect(resisted(await saved(await answer(type('Fire'))))).toEqual(['fire']);
    const undone = await undo(6, [klass, subclass, feature]);
    expect([undone.build.features, resisted(undone)]).toEqual([[], []]);
  });

  test('Dragon Ancestor saves one of ten dragons and keeps Draconic whatever the answer, also for a character from before', async () => {
    const DRAGON = 'subclassFeature:dragon ancestor|sorcerer|phb|draconic|phb|1|phb';
    const classFile = sorcerer('PHB', 'Dragon Ancestor', 1, ['At 1st level, you choose one type of dragon as your ancestor.', 'You can speak, read, and write Draconic.']);
    const { klass, subclass, option, featureId, answer, saved, refused, unchanged, undo, load, read, command } = await world(classFile, 'Dragon Ancestor', 1,
      { [DRAGON]: { metadata: { proficiencies: [{ kind: 'language', value: 'draconic', label: 'Draconic', grantId: 'language-draconic' }] } } });
    const dragon = (id: string, label: string) => picks('branch.dragon-ancestor', [id, label]);
    expect((await read()).build.training.languages).toEqual(['Draconic']);
    await load({ classFile });
    const old = await unchanged();
    expect(old.after).toEqual(old.before);
    await command({ kind: 'refreshOrigin', originRef: `feature:${featureId}`, expected: { build: old.after.revisions.build } }).expect(200);
    expect((await read()).build.training.languages).toEqual(['Draconic']);

    const now = await option('subclassFeature', 'Dragon Ancestor');
    const held = async () => {
      const { build } = await read();
      return [build.features.find(entry => entry.id === featureId)?.choices.flatMap(choice => choice.selections.map(pick => pick.label)), build.training.languages];
    };
    expect(await refused(await answer(dragon('amethyst-force', 'Amethyst (force)'), now))).toHaveLength(1);
    await saved(await answer(dragon('silver-cold', 'Silver (cold)'), now));
    expect(await held()).toEqual([['Silver (cold)'], ['Draconic']]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    await saved(await answer(dragon('red-fire', 'Red (fire)'), now));
    expect(await held()).toEqual([['Red (fire)'], ['Draconic']]);
    await undo(1, [klass, subclass, now]);
    expect(await held()).toEqual([undefined, []]);
  });
});

// XGE p. 10: Storm Soul is "based on the environment you chose for your Storm Aura".
describe('the Storm Herald', () => {
  const ENVIRONMENTS = ['Desert', 'Sea', 'Tundra'];
  const path = { source: 'XGE', className: 'Barbarian', classSource: 'PHB', subclassShortName: 'Storm Herald', subclassSource: 'XGE' };
  const environment = (name: string, level: number, text: string) => ({ name, ...path, level, entries: [text] });
  const parent = (name: string, level: number, text: string) => ({ name, ...path, level, entries: [text,
    { type: 'options', count: 1, entries: ENVIRONMENTS.map(entry => ({ type: 'refSubclassFeature', subclassFeature: `${entry}|Barbarian|PHB|Storm Herald|XGE|${level}` })) }] });
  const classFile = {
    class: [{ name: 'Barbarian', source: 'PHB', edition: 'classic', hd: { number: 1, faces: 12 }, classFeatures: [{ classFeature: 'Primal Path|Barbarian||3', gainSubclassFeature: true }] }],
    classFeature: [{ name: 'Primal Path', source: 'PHB', className: 'Barbarian', classSource: 'PHB', level: 3, entries: ['Choose a path.'] }],
    subclass: [{ name: 'Path of the Storm Herald', shortName: 'Storm Herald', source: 'XGE', className: 'Barbarian', classSource: 'PHB',
      subclassFeatures: ['Storm Aura|Barbarian||Storm Herald|XGE|3', 'Storm Soul|Barbarian||Storm Herald|XGE|6'] }],
    subclassFeature: [
      parent('Storm Aura', 3, 'Choose desert, sea, or tundra. You can change your environment choice whenever you gain a level in this class.'),
      parent('Storm Soul', 6, 'The benefits are based on the environment you chose for your Storm Aura.'),
      ...ENVIRONMENTS.map(name => environment(name, 3, `The ${name} aura.`)),
      environment('Desert', 6, 'You gain resistance to fire damage.'),
      environment('Sea', 6, 'You gain resistance to lightning damage, and you can breathe underwater. You also gain a swimming speed of 30 feet.'),
      environment('Tundra', 6, 'You gain resistance to cold damage.'),
    ],
  };

  async function world() {
    const made = await pinnedWorld({ classFile });
    const [klass, subclass] = [await made.option('class', 'Barbarian'), await made.option('subclass', 'Path of the Storm Herald')];
    const [aura, soul] = [await made.option('subclassFeature', 'Storm Aura'), await made.option('subclassFeature', 'Storm Soul')];
    const held = [klass, subclass, aura, soul, await made.option('classFeature', 'Primal Path')];
    const targets = await Promise.all([aura, soul].flatMap(({ level }) => ENVIRONMENTS.map(name => made.option('subclassFeature', name, level))));
    const request = made.levelTo(await made.read(), klass, 6);
    const build = { ...request.build, classes: request.build.classes.map(entry => ({ ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } })) };
    await made.saved([...request.acquire, made.asks({ ...await made.read(), build }, subclass)], { build });
    /** One feature's environment and the picked record's own lines, as the preview sends them. */
    const pick = async (from: PcCatalogOptionDetail, name: string): Promise<PcAcquireRequest[]> => {
      const { build: held, entity } = await made.read();
      const target = targets.find(entry => entry.name === name && entry.level === from.level)!;
      const own = made.asks({ build: { ...held, features: held.features.filter(feature => !feature.from) }, entity: { ...entity, speeds: { walk: 30 }, resistances: [] } }, target);
      const keys = own.keys.filter(key => key !== `${target.id}:feature:${target.id}`);
      const { key } = from.choices[0];
      return [
        { optionId: from.id, classId: ID, featureId: held.features.find(feature => feature.source.catalogId === from.id)!.id,
          selections: [picks(key, ['new-1', name, { catalogId: target.id }])], keys: [`${from.id}:feature:choice.${key}.${target.id}`] },
        ...(keys.length ? [{ ...own, keys }] : []),
      ];
    };
    const both = async (name: string) => [...await pick(aura, name), ...await pick(soul, name)];
    return { ...made, aura, soul, targets, options: [...held, ...targets], pick, both };
  }
  const state = (sheet: PcSheet) => [sheet.build.features.filter(feature => feature.from).map(feature => `${feature.name} ${feature.level}`).sort(), resisted(sheet), sheet.entity.speeds];

  test('Storm Soul takes the environment saved in Storm Aura, and both change together', async () => {
    const { soul, options, pick, both, saved, refused, unchanged, undo } = await world();
    expect(state(await saved(await both('Desert')))).toEqual([['Desert 3', 'Desert 6'], ['fire'], { walk: 30 }]);
    expect(await refused(await pick(soul, 'Tundra'))).toEqual(["Not one of this choice's values."]);
    expect(state(await saved(await both('Tundra')))).toEqual([['Tundra 3', 'Tundra 6'], ['cold'], { walk: 30 }]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    const undone = await undo(6, options);
    expect(state(undone)).toEqual([['Tundra 3'], [], { walk: 30 }]);
  });

  test('Sea gives a swimming speed, which goes with the answer or the level, but not one the player set', async () => {
    const { options, both, read, saved, undo } = await world();
    expect(state(await saved(await both('Sea')))).toEqual([['Sea 3', 'Sea 6'], ['lightning'], { walk: 30, swim: 30 }]);
    expect(state(await saved(await both('Desert')))).toEqual([['Desert 3', 'Desert 6'], ['fire'], { walk: 30 }]);
    await saved(await both('Sea'));
    expect(state(await undo(6, options))).toEqual([['Sea 3'], [], { walk: 30 }]);

    const other = await world();
    const { abilityScores } = (await read()).entity;
    await other.saved([], { entity: { abilityScores, speeds: { walk: 30, swim: 40 } } });
    await other.saved(await other.both('Sea'));
    expect(state(await other.saved(await other.both('Tundra')))[2]).toEqual({ walk: 30, swim: 40 });
  });

  test('Sea\'s swimming speed goes with a pick edited or a feature removed in the build itself, but not a speed changed since', async () => {
    const swim = async (change: (made: Awaited<ReturnType<typeof world>>, sheet: PcSheet) => Promise<PcSheet>, speeds?: Record<string, number>) => {
      const made = await world();
      let sheet = await made.saved(await made.pick(made.soul, 'Sea'));
      if (speeds) sheet = await made.saved([], { entity: { speeds } });
      const { entity } = await change(made, sheet);
      return [resisted({ ...sheet, entity }), entity.speeds];
    };
    const isSoul = (made: Awaited<ReturnType<typeof world>>) => (feature: PcSheet['build']['features'][number]) => feature.source.catalogId === made.soul.id;
    const cleared = (made: Awaited<ReturnType<typeof world>>, { build }: PcSheet) =>
      made.saved([], { build: { ...build, features: build.features.map(feature => isSoul(made)(feature) ? { ...feature, choices: [] } : feature) } });
    expect(await swim(cleared)).toEqual([[], { walk: 30 }]);
    expect(await swim(cleared, { walk: 30, swim: 40 })).toEqual([[], { walk: 30, swim: 40 }]);
    // Edit choices sends the new answer in the build and asks for what it gives.
    expect(await swim(async (made, { build }) => {
      const requests = await made.pick(made.soul, 'Desert');
      return made.saved(requests, { build: { ...build, features: build.features.map(feature => isSoul(made)(feature) ? { ...feature, choices: requests[0].selections! } : feature) } });
    })).toEqual([['fire'], { walk: 30 }]);
    // Remove feature takes the picked one along.
    expect(await swim((made, { build }) => made.saved([], { build: { ...build, features: build.features.filter(feature => !feature.from && !isSoul(made)(feature)) } }))).toEqual([[], { walk: 30 }]);
    expect(await swim((made, { build }) => made.saved([], { build: { ...build, features: build.features.filter(feature => !feature.from) } }))).toEqual([[], { walk: 30 }]);
  });

  test('a swimming speed typed before the pick stays when its level is undone', async () => {
    const { options, both, saved, undo } = await world();
    await saved([], { entity: { speeds: { walk: 30, swim: 30 } } });
    await saved(await both('Sea'));
    expect(state(await undo(6, options))).toEqual([['Sea 3'], [], { walk: 30, swim: 30 }]);
  });

  test('it stays when the pick changes, and when the feature that picked it is removed', async () => {
    const { soul, both, saved } = await world();
    await saved([], { entity: { speeds: { walk: 30, swim: 30 } } });
    await saved(await both('Sea'));
    expect(state(await saved(await both('Tundra')))[2]).toEqual({ walk: 30, swim: 30 });
    const { build } = await saved(await both('Sea'));
    const removed = build.features.find(feature => feature.source.catalogId === soul.id)!;
    const left = build.features.filter(feature => feature !== removed && feature.from?.ref !== `feature:${removed.id}`);
    expect(state(await saved([], { build: { ...build, features: left } }))[2]).toEqual({ walk: 30, swim: 30 });
  });

  test('a hidden Storm Soul keeps its environment when Storm Aura changes, and a player is told nothing of it', async () => {
    const { aura, soul, targets, pick, both, saved, save, hide, detail, read, gm, owner } = await world();
    await saved(await both('Desert'));
    await hide(soul.id);
    await hide(targets.find(target => target.name === 'Desert' && target.level === 6)!.id);
    const mentions = async (token: string) => (await detail(aura.id, token)).references.filter(({ relation }) => relation === 'mention').map(({ option: target }) => [target.name, target.hidden]);
    expect([await mentions(gm.token), await mentions(owner.token)]).toEqual([[['Storm Soul', true]], []]);
    // The GM's sheet and the player's own, which leaves out the hidden links.
    for (const [token, name] of [[gm.token, 'Tundra'], [owner.token, 'Sea']]) {
      const acquire = await pick(aura, name);
      const sheet = await read(token);
      await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire }, token).expect(200);
      expect(state(await read(gm.token)).slice(0, 2)).toEqual([['Desert 6', `${name} 3`], ['fire']]);
    }
    const seen = catalogIds(await read());
    expect(seen).not.toContain(soul.id);
    expect(seen).not.toContain(targets.find(target => target.name === 'Desert' && target.level === 6)!.id);
  });

  test('an environment chosen on its own before stays through an unchanged save, and joins the next change', async () => {
    const { aura, soul, pick, both, saved, unchanged } = await world();
    await saved(await pick(soul, 'Desert'));
    expect(state(await saved(await pick(aura, 'Sea')))).toEqual([['Desert 6', 'Sea 3'], ['fire'], { walk: 30 }]);
    const { before, after } = await unchanged();
    expect(after).toEqual(before);
    const { build } = after;
    const cleared = await saved([], { build: { ...build, features: build.features.map(feature =>
      feature.source.catalogId === aura.id ? { ...feature, choices: [] } : feature) } });
    expect(state(cleared)).toEqual([['Desert 6'], ['fire'], { walk: 30 }]);
    expect(state(await saved(await both('Tundra')))).toEqual([['Tundra 3', 'Tundra 6'], ['cold'], { walk: 30 }]);
  });
});

vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));

describe.skipIf(!existsSync(pinnedData))('Storm Herald and its borrowed path', () => {
  test.each([['Barbarian', 'XPHB', 6], ['Shaman', 'WoW', 14]] as const)('%s reopens the matching benefits until Storm Aura is answered again', async (name, book, to) => {
    const { named, options, level, levelTo, featureOf, take, saved } = await classWorld(() => pinnedClasses(
      ['barbarian', 'PHB', 'Storm Herald|XGE'], ['barbarian', 'XPHB', 'Storm Herald|XGE'], ['shaman', 'WoW']));
    const parent = await named('class', 'Barbarian', 'XPHB');
    const path = [...options.values()].find(option => option.kind === 'subclass' && option.parent?.id === parent.id && option.source === 'XGE')!;
    const klass = await named('class', name, book);
    const sheet = await level(klass, to - 1, path);
    const owner = featureOf(sheet, 'Storm Aura');
    const aura = options.get(owner.source.catalogId!)!;
    const choice = aura.choices[0];
    const answer = (label?: string) => {
      const target = 'options' in choice && choice.options.find(entry => entry.name === label);
      return target ? [picks(choice.key, ['new-1', target.name, { catalogId: target.id }])] : [];
    };
    const edit = (label?: string) => take([{ option: aura, featureId: owner.id, editChoices: true }], [[aura, answer(label)]]);
    const benefits = (saved: PcSheet) => [
      ['Storm Soul', ...to === 14 ? ['Raging Storm'] : []].flatMap(feature => featureOf(saved, feature).choices.flatMap(answer => answer.selections.map(pick => pick.label))),
      resisted(saved), saved.entity.speeds.swim,
    ];
    const gained = await take([{ option: klass }, { option: path }, { option: aura, featureId: owner.id }],
      [[aura, answer('Sea')]], () => levelTo(sheet, klass, to).build);
    expect(benefits(gained)).toEqual([to === 14 ? ['Sea', 'Sea'] : ['Sea'], ['lightning'], 30]);
    expect(benefits(await edit())).toEqual([[], [], undefined]);
    const { build } = await edit('Sea');
    const removed = await saved([], { build: { ...build, features: build.features.filter(feature => feature.from?.ref !== `feature:${owner.id}`) } });
    expect(featureOf(removed, 'Storm Aura').choices).toEqual([]);
    expect(benefits(removed)).toEqual([[], [], undefined]);
    expect(benefits(await edit('Tundra'))).toEqual([to === 14 ? ['Tundra', 'Tundra'] : ['Tundra'], ['cold'], undefined]);

    // Level up with both questions open, Soul first in the list and answered before Aura.
    const open = await edit();
    const soul = featureOf(open, 'Storm Soul');
    const previous = { ...open.build, features: [soul, ...open.build.features.filter(entry => entry.id !== soul.id)] };
    const next = levelTo({ ...open, build: previous }, klass, to + 1).build;
    const client = '../../../../client/src/pages/Compendium/components/pcSheet/features/acquireDraft.js';
    const { changedAcquisitions, acquireItemId, previewAcquire } = await import(/* @vite-ignore */ client) as {
      changedAcquisitions(before: PcSheet['build'], after: PcSheet['build']): { optionId: number; featureId?: string }[];
      acquireItemId(item: object): string;
      previewAcquire(base: object, items: object[], answers: object, catalog: object): Preview;
    };
    const items = changedAcquisitions(previous, next);
    const draft = (featureId: string, label: string) => {
      const item = items.find(entry => entry.featureId === featureId)!;
      const question = options.get(item.optionId)!.choices[0];
      if (!('options' in question)) throw new Error('Missing environment choice');
      const target = question.options.find(entry => entry.name === label)!;
      return { [acquireItemId(item)]: { [question.key]: { dirty: true, picks: [{ key: 'new-1', label, catalogId: target.id }] } } };
    };
    const choices = { ...draft(soul.id, 'Desert'), ...draft(owner.id, 'Tundra') };
    const preview = previewAcquire({ build: next, previous, entity: open.entity }, items, { choices, ticks: {} }, { options, failed: new Set() });
    expect([preview.loading, preview.invalid]).toEqual([false, false]);
    const advanced = await saved(preview.requests, { build: next });
    expect(benefits(advanced)).toEqual([to === 14 ? ['Tundra', 'Tundra'] : ['Tundra'], ['cold'], undefined]);
    expect(preview.requests.filter(request => request.featureId === soul.id)).toHaveLength(1);
  });
});
