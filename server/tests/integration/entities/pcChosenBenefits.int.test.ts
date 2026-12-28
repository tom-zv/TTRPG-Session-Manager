import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { dnd5ePool } from 'src/db.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// A benefit a feature lets the player choose, as one saved answer with its own effect (C6c-4, pinned 01b77a4f): a
// resistance, a saving throw, a speed, a sense, the Mystic's save swap and a later feature that follows the answer.

vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';

type Preview = {
  loading: boolean; invalid: boolean; requests: PcAcquireRequest[];
  nodes: { id: string; option: PcCatalogOptionDetail; removes: string[] }[];
};
type Answers = [PcCatalogOptionDetail, PcFeatureChoice[]][];
type Item = { option: PcCatalogOptionDetail; featureId?: string };

const records = () => ({ classFile: pinnedClasses(['warlock', 'XPHB', 'Fiend|XPHB'], ['wizard', 'XPHB', 'Transmuter|AU'],
  ['sorcerer', 'PHB', 'Lunar|DSotDQ'], ['mystic', 'UATheMysticClass']) });

async function world(earlier?: Parameters<typeof pinnedWorld>[1], taken: () => ReturnType<typeof records> = records) {
  const made = await pinnedWorld(taken(), earlier);
  /** What the last preview said its save removes. */
  const removed: string[] = [];
  const options = new Map<number, PcCatalogOptionDetail>();
  const readAll = async () => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options');
    for (const { id } of rows as { id: number }[]) options.set(id, await made.detail(id));
  };
  await readAll();
  const held = (sheet: PcSheet) => sheet.build.features.map(feature => feature.name);
  const featureOf = (sheet: PcSheet, name: string) => sheet.build.features.find(feature => feature.name === name)!;
  /** The save of what the client's preview sends for these options, each answered as given. */
  const take = async (items: Item[], answers: Answers = [], build?: (held: PcBuild) => PcBuild, token?: string) => {
    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: (base: object, items: object[], answers: object, catalog: object) => Preview };
    const sheet = await made.read();
    const next = build ? build(sheet.build) : sheet.build;
    const base = { build: next, entity: sheet.entity, previous: sheet.build };
    const given = new Map(answers.map(([option, list]) => [option.id, list]));
    const asked = items.map(({ option, featureId }) => ({ optionId: option.id, classId: ID, editing: true, ...(featureId ? { featureId } : {}) }));
    const choices: Record<string, object> = {};
    const preview = () => previewAcquire(base, asked, { ticks: {}, choices }, { options, failed: new Set() });
    for (let step = 0; step < 8; step += 1) {
      for (const node of preview().nodes) {
        choices[node.id] = Object.fromEntries((given.get(node.option.id) ?? []).map(answer => [answer.key, { picks: answer.selections, dirty: true }]));
      }
    }
    const final = preview();
    expect([final.loading, final.invalid]).toEqual([false, false]);
    removed.splice(0, removed.length, ...new Set(final.nodes.flatMap(node => node.removes)));
    // The test world holds no spells: the subclasses' spell lines are left out.
    const acquire = final.requests.map(request => ({ ...request, keys: request.keys.filter(key => !key.includes(':spell:')) }));
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: next, acquire }, token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Takes a class at a level, with a subclass from its level. */
  const level = async (klass: PcCatalogOptionDetail, to: number, subclass?: PcCatalogOptionDetail, answers: Answers = []) => {
    const sheet = await made.read();
    const request = made.levelTo(sheet, klass, to);
    const classes = request.build.classes.map(entry => subclass && !entry.subclass
      ? { ...entry, subclass: { name: subclass.name, catalogId: subclass.id, choices: [] } } : entry);
    return take([{ option: klass }, ...(subclass ? [{ option: subclass }] : [])], answers, () => ({ ...request.build, classes }));
  };
  const open = (sheet: PcSheet, option: PcCatalogOptionDetail, featureId?: string) =>
    pcAcquireChoices(option, { build: sheet.build, entity: sheet.entity, classId: ID, featureId: featureId as never, characterLevel: sheet.build.classes[0]?.level ?? 1 })
      .map(choice => choice.key);
  const named = async (kind: 'class' | 'subclass' | 'classFeature' | 'subclassFeature', name: string, source: string) => {
    const found = [...options.values()].find(option => option.kind === kind && option.name === name && option.source === source);
    if (!found) throw new Error(`No ${kind} ${name} (${source}).`);
    return found;
  };
  return { ...made, removed, options, readAll, held, featureOf, take, level, open, named };
}

const answer = (group: string, id: string, label = id) => picks(`branch.${group}`, [id, label]);
const resistances = (sheet: PcSheet) => (sheet.entity.resistances ?? []).map(entry => entry.damageType).sort();
const rank = (sheet: PcSheet, ability: 'str' | 'con' | 'wis') => sheet.calculated.saves[ability].rank;

describe.skipIf(!existsSync(join(pinnedData, 'class/class-warlock.json')))('a chosen benefit', () => {
  test('a Fiend resists the chosen type, changes it, and keeps a resistance its species also gives', async () => {
    const { named, level, take, featureOf, save, read, gm, create, unchanged, undo, options } = await world();
    const [warlock, fiend] = [await named('class', 'Warlock', 'XPHB'), await named('subclass', 'Fiend Patron', 'XPHB')];
    const feature = await named('subclassFeature', 'Fiendish Resilience', 'XPHB');
    const kin = await create({ kind: 'species', name: 'Ember Kin', description: 'Warm.', metadata: { defenses: [{ category: 'resistances', value: 'fire' }] } });
    const before = await read();
    await save({ expectedRevision: before.revisions.build, build: before.build, entity: { resistances: [{ damageType: 'fire' }] } }, gm.token).expect(200);
    let sheet = await level(warlock, 10, fiend);
    const owner = featureOf(sheet, 'Fiendish Resilience').id;
    const choose = (type: string) => take([{ option: feature, featureId: owner }], [[feature, [answer('damage-resistance', type)]]]);
    expect([kin.id > 0, resistances(sheet)]).toEqual([true, ['fire']]);
    sheet = await choose('fire');
    expect(resistances(sheet)).toEqual(['fire']);
    sheet = await choose('cold');
    expect(resistances(sheet)).toEqual(['cold', 'fire']);
    sheet = await choose('acid');
    expect(resistances(sheet)).toEqual(['acid', 'fire']);
    expect((await unchanged()).after).toEqual(sheet);
    sheet = await undo(10, [...options.values()]);
    expect(resistances(sheet)).toEqual(['fire']);
  });

  test("a Transmuter's Stone gives its save, speed and Darkvision once, keeps typed values and drops all when not carried", async () => {
    const { named, level, take, featureOf, save, saved, asks, read, gm, create, unchanged } = await world();
    const [wizard, school] = [await named('class', 'Wizard', 'XPHB'), await named('subclass', 'Transmuter', 'AU')];
    const feature = await named('subclassFeature', "Transmuter's Stone", 'AU');
    const before = await read();
    await save({ expectedRevision: before.revisions.build, build: before.build, entity: { senses: ['darkvision 60 ft.'] } }, gm.token).expect(200);
    let sheet = await level(wizard, 10, school);
    const owner = featureOf(sheet, "Transmuter's Stone").id;
    const choose = (first: string, second: string) => take([{ option: feature, featureId: owner }],
      [[feature, [answer('stone-benefit', first), answer('stone-second-benefit', second)]]]);
    const state = (from: PcSheet) => [rank(from, 'con'), from.calculated.speeds.walk, from.entity.speeds.walk, from.entity.senses, resistances(from)];

    sheet = await choose('darkvision', 'speed');
    expect(state(sheet)).toEqual(['proficient', 40, 30, ['darkvision 120 ft.'], []]);
    expect((await unchanged()).after).toEqual(sheet);
    sheet = await choose('cold', 'fire');
    expect(state(sheet)).toEqual(['proficient', 30, 30, ['darkvision 60 ft.'], ['cold', 'fire']]);
    await expect(choose('speed', 'speed')).rejects.toThrow();
    sheet = await choose('not-carried', 'none');
    expect(state(sheet)).toEqual(['none', 30, 30, ['darkvision 60 ft.'], []]);
    // A second source of the save keeps it when the stone lets go.
    const drill = await create({ kind: 'feat', name: 'Iron Gut', description: 'Tough.', metadata: { proficiencies: [{ kind: 'save', value: 'con', label: 'Constitution' }] } });
    sheet = await choose('constitution', 'none');
    sheet = await saved([asks(await read(), drill)]);
    sheet = await choose('not-carried', 'none');
    expect(rank(sheet, 'con')).toBe('proficient');
  });

  test('Strength of Mind moves the Wisdom save to the chosen ability and gives it back', async () => {
    const { named, level, take, featureOf, unchanged } = await world();
    const [mystic, feature] = [await named('class', 'Mystic', 'UATheMysticClass'), await named('classFeature', 'Strength of Mind', 'UATheMysticClass')];
    let sheet = await level(mystic, 4);
    const owner = featureOf(sheet, 'Strength of Mind').id;
    const choose = (to: string) => take([{ option: feature, featureId: owner }], [[feature, [answer('strength-of-mind', to)]]]);
    const saves = (from: PcSheet) => [rank(from, 'wis'), rank(from, 'str'), rank(from, 'con'), from.entity.saves];
    const held = saves(sheet);
    sheet = await choose('strength');
    expect(saves(sheet).slice(0, 3)).toEqual(['none', 'proficient', 'none']);
    expect(sheet.entity.saves).toMatchObject({ str: '+1' });
    expect(sheet.entity.saves?.wis).toBeUndefined();
    expect(sheet.build.saves.wis?.rank).toBe('proficient');
    expect((await unchanged()).after).toEqual(sheet);
    sheet = await choose('constitution');
    expect(saves(sheet).slice(0, 3)).toEqual(['none', 'none', 'proficient']);
    sheet = await choose('none');
    expect(saves(sheet)).toEqual(held);
  });

  test("Lunar Empowerment resists only while Lunar Embodiment's answer is the Crescent Moon", async () => {
    const { named, level, take, featureOf } = await world();
    const [sorcerer, lunar] = [await named('class', 'Sorcerer', 'PHB'), await named('subclass', 'Lunar Sorcery', 'DSotDQ')];
    const embodiment = await named('subclassFeature', 'Lunar Embodiment', 'DSotDQ');
    let sheet = await level(sorcerer, 14, lunar);
    const owner = featureOf(sheet, 'Lunar Embodiment').id;
    const choose = (phase: string) => take([{ option: embodiment, featureId: owner }], [[embodiment, [answer('lunar-phase', phase, phase === 'full-moon' ? 'Full Moon' : 'Crescent Moon')]]]);
    expect(resistances(sheet)).toEqual([]);
    sheet = await choose('crescent-moon');
    expect(resistances(sheet)).toEqual(['necrotic', 'radiant']);
    sheet = await choose('full-moon');
    expect(resistances(sheet)).toEqual([]);
    expect(featureOf(sheet, 'Lunar Empowerment').choices.map(choice => choice.selections[0]?.key)).toEqual(['full-moon']);
  });

  // XPHB p. 85 and TCE p. 73: the resistance follows the answer the subclass holds, from the level the feature prints it.
  test.each([
    ['Druid', 'Land', 'XPHB', ['druid', 'XPHB', 'Land|XPHB'], 10, ['arid-land', 'fire'], ['polar-land', 'cold']],
    ['Warlock', 'Genie', 'PHB', ['warlock', 'PHB', 'Genie|TCE'], 6, ['efreeti', 'fire'], ['marid', 'cold']],
  ] as const)("a %s's %s subclass resists by the chosen package, beside another source, through reload and Undo", async (name, patron, book, taken, at, first, second) => {
    const { named, level, take, save, read, gm, unchanged, undo, options } = await world(undefined, () => ({ classFile: pinnedClasses([...taken]) }));
    const klass = await named('class', name, book);
    const subclass = [...options.values()].find(option => option.kind === 'subclass' && option.name.includes(patron))!;
    const chosen = ([id]: readonly [string, string]) => [[subclass, [answer('spell-package', `spells-named-${id}`)]]] as Answers;
    const before = await read();
    await save({ expectedRevision: before.revisions.build, build: before.build, entity: { resistances: [{ damageType: first[1] }] } }, gm.token).expect(200);
    await level(klass, at - 1, subclass, chosen(second));
    expect(resistances(await read())).toEqual([first[1]]);
    let sheet = await level(klass, at, subclass);
    expect(resistances(sheet)).toEqual([second[1], first[1]].sort());
    expect((await unchanged()).after).toEqual(sheet);
    // The manual resistance is the character's own: the answer that names it too, then another, leaves it.
    sheet = await take([{ option: subclass }], chosen(first));
    expect(resistances(sheet)).toEqual([first[1]]);
    sheet = await take([{ option: subclass }], chosen(second));
    expect(resistances(sheet)).toEqual([second[1], first[1]].sort());
    sheet = await undo(at, [...options.values()]);
    expect(resistances(sheet)).toEqual([first[1]]);
  });

  test.each([
    ['Druid', 'Land', 'XPHB', ['druid', 'XPHB', 'Land|XPHB'], 10, 'arid-land'],
    ['Warlock', 'Genie', 'PHB', ['warlock', 'PHB', 'Genie|TCE'], 6, 'efreeti'],
  ] as const)("a %s's %s resistance goes with Undo and returns with the level, and leaves nothing behind for another owner", async (name, patron, book, taken, at, kind) => {
    const { named, level, read, save, saved, asks, create, hide, owner, undo, options } = await world(undefined, () => ({ classFile: pinnedClasses([...taken]) }));
    const klass = await named('class', name, book);
    const subclass = [...options.values()].find(option => option.kind === 'subclass' && option.name.includes(patron))!;
    await level(klass, at - 1, subclass, [[subclass, [answer('spell-package', `spells-named-${kind}`)]]]);
    expect(resistances(await level(klass, at, subclass))).toEqual(['fire']);
    expect(resistances(await undo(at, [...options.values()]))).toEqual([]);
    expect(resistances(await level(klass, at, subclass))).toEqual(['fire']);

    // The player whose campaign hides the subclass cannot read what it prints: the server lowers it by its own detail.
    await hide(subclass.id);
    const { build, entity, revisions } = await read();
    expect(build.classes[0].subclass?.catalogId).toBeUndefined();
    const plan = resolveChangePlan(await read(), { kind: 'removeLevels', fromLevel: at }, new Map([[klass.id, klass]]));
    expect(resistances({ entity } as PcSheet)).toEqual(['fire']);
    await save({ expectedRevision: revisions.build, build: plan.build, entity: plan.entity }, owner.token).expect(200);
    expect(resistances(await read())).toEqual([]);
    await hide(subclass.id, false);
    expect(resistances(await level(klass, at, subclass))).toEqual(['fire']);

    // A feat that gives the same one keeps it through Undo, and takes it along when it goes.
    const kin = await create({ kind: 'feat', name: 'Ember Kin', description: 'Warm.', metadata: { defenses: [{ category: 'resistances', value: 'fire' }] } });
    await saved([asks(await read(), kin)]);
    let sheet = await undo(at, [...options.values(), kin]);
    expect(resistances(sheet)).toEqual(['fire']);
    const feat = sheet.build.features.find(feature => feature.name === kin.name)!;
    await save({ expectedRevision: sheet.revisions.build, build: withoutFeature(sheet.build, feat.id) }).expect(200);
    sheet = await read();
    expect(resistances(sheet)).toEqual([]);
  });

  test('a Fiend saved before the import is asked after Update and loses nothing', async () => {
    const key = 'subclassFeature:fiendish resilience|warlock|xphb|fiend|xphb|10|xphb';
    const made = await world({ [key]: { choices: [], metadata: {} } });
    const { named, level, take, featureOf, open, read, command, load, readAll, held, save, gm } = made;
    const [warlock, fiend] = [await named('class', 'Warlock', 'XPHB'), await named('subclass', 'Fiend Patron', 'XPHB')];
    const before = await read();
    await save({ expectedRevision: before.revisions.build, build: before.build, entity: { resistances: [{ damageType: 'fire' }] } }, gm.token).expect(200);
    let sheet = await level(warlock, 10, fiend);
    const names = held(sheet);
    const owner = featureOf(sheet, 'Fiendish Resilience').id;
    await load(records());
    await readAll();
    await command({ kind: 'refreshOrigin', originRef: `feature:${owner}`, expected: { build: (await read()).revisions.build } }).expect(200);
    sheet = await read();
    const feature = await named('subclassFeature', 'Fiendish Resilience', 'XPHB');
    expect([held(sheet), resistances(sheet), open(sheet, feature, owner)]).toEqual([names, ['fire'], ['branch.damage-resistance']]);
    sheet = await take([{ option: feature, featureId: owner }], [[feature, [answer('damage-resistance', 'cold')]]]);
    expect(resistances(sheet)).toEqual(['cold', 'fire']);
  });

  test('a Wizard 9 who is also a level 1 Fighter has no second stone benefit, which waits for Wizard 10', async () => {
    const { named, level, take, featureOf, open, read, save, gm } = await world();
    const [wizard, school] = [await named('class', 'Wizard', 'XPHB'), await named('subclass', 'Transmuter', 'AU')];
    const feature = await named('subclassFeature', "Transmuter's Stone", 'AU');
    let sheet = await level(wizard, 9, school);
    const owner = featureOf(sheet, "Transmuter's Stone").id;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      classes: [...sheet.build.classes, { id: 'other' as PcClassId, origin: { name: 'Fighter', choices: [] }, level: 1, hitDie: 10 }],
      levels: [...sheet.build.levels ?? [], { level: 10, classId: 'other' as PcClassId, spells: [] }] } }, gm.token).expect(200);
    sheet = await read();
    expect(open(sheet, feature, owner)).toEqual(['branch.stone-benefit']);
    // The preview sends only what is asked at this level.
    sheet = await take([{ option: feature, featureId: owner }],
      [[feature, [answer('stone-benefit', 'speed'), answer('stone-second-benefit', 'tremorsense')]]]);
    expect([sheet.calculated.speeds.walk, rank(sheet, 'con'), sheet.entity.senses ?? []]).toEqual([40, 'proficient', []]);
    expect(featureOf(sheet, "Transmuter's Stone").choices.map(choice => choice.key)).toEqual(['branch.stone-benefit']);
  });
});

// AU p19-20, Potent Stone: the second benefit, held only while the stone is carried and the Wizard is 10.
describe.skipIf(!existsSync(join(pinnedData, 'class/class-wizard.json')))("Potent Stone's second benefit", () => {
  async function stone() {
    const made = await world();
    const { named, level, take, featureOf, open, read } = made;
    const [wizard, school] = [await named('class', 'Wizard', 'XPHB'), await named('subclass', 'Transmuter', 'AU')];
    const feature = await named('subclassFeature', "Transmuter's Stone", 'AU');
    const taken = await level(wizard, 10, school);
    const owner = featureOf(taken, "Transmuter's Stone").id;
    const choose = (answers: PcFeatureChoice[]) => take([{ option: feature, featureId: owner }], [[feature, answers]]);
    const carry = (second: string) => choose([answer('stone-benefit', 'darkvision'), answer('stone-second-benefit', second)]);
    /** Speed, Tremorsense and the stored questions of the stone. */
    const state = (from: PcSheet) => [from.calculated.speeds.walk, (from.entity.senses ?? []).includes('tremorsense 30 ft.'),
      featureOf(from, "Transmuter's Stone").choices.map(choice => choice.key.slice('branch.'.length))];
    const asked = async () => open(await read(), feature, owner);
    return { ...made, wizard, feature, owner, choose, carry, state, asked };
  }
  const both = ['stone-benefit', 'stone-second-benefit'];
  const alone = ['stone-benefit'];

  test("Potent Stone spends one choice per benefit, including two advanced benefits, and releases both below Wizard 10", async () => {
    const { choose, state, feature, owner, read, undo, options } = await stone();
    const offered = (sheet: PcSheet) => pcAcquireChoices(feature, {
      build: sheet.build, entity: sheet.entity, classId: ID, featureId: owner, characterLevel: sheet.calculated.level,
    }).flatMap(choice => choice.kind === 'proficiency' ? [choice.values.map(row => row.value)] : []);
    const [first, second] = offered(await read());
    expect(first).toEqual(expect.arrayContaining(['mighty-build', 'tremorsense', 'speed']));
    expect(second).not.toContain('mighty-build-tremorsense');
    const pair = await choose([answer('stone-benefit', 'tremorsense'), answer('stone-second-benefit', 'mighty-build')]);
    expect(state(pair)).toEqual([30, true, both]);
    expect(rank(pair, 'con')).toBe('proficient');
    expect(offered(pair)[1]).not.toContain('tremorsense');
    const below = await undo(10, [...options.values()]);
    expect(state(below)).toEqual([30, false, []]);
    expect(rank(below, 'con')).not.toBe('proficient');
    expect(offered(below)).toHaveLength(1);
    for (const value of ['tremorsense', 'mighty-build', 'constitution']) expect(offered(below)[0]).not.toContain(value);
  });

  test.each([['speed', 40, false], ['tremorsense', 30, true]] as const)('%s goes while the stone is not carried, and is asked again', async (second, walk, senses) => {
    const { choose, carry, state, asked, read, save, gm, undo, options } = await stone();
    expect(state(await carry(second))).toEqual([walk, senses, both]);
    expect(state(await choose([answer('stone-benefit', 'not-carried')]))).toEqual([30, false, alone]);
    expect([state(await read()), await asked()]).toEqual([[30, false, alone], ['branch.stone-benefit']]);
    expect(state(await choose([answer('stone-benefit', 'darkvision')]))).toEqual([30, false, alone]);
    expect(await asked()).toEqual(both.map(id => `branch.${id}`));
    // A save that still sends the second answer drops it too.
    const sheet = await carry(second);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(feature => ({ ...feature,
      choices: feature.choices.map(choice => choice.key === 'branch.stone-benefit' ? answer('stone-benefit', 'not-carried') : choice) })) } }, gm.token).expect(200);
    expect(state(await read())).toEqual([30, false, alone]);
    expect(state(await undo(10, [...options.values()]))).toEqual([30, false, alone]);
  });

  test('Edit choices clears "not carried" and answers the second benefit in one save (C15-1-R4)', async () => {
    const { choose, featureOf, read, save } = await stone();
    await choose([answer('stone-benefit', 'not-carried')]);
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(entry => entry.name !== "Transmuter's Stone" ? entry
      : { ...entry, choices: [answer('stone-second-benefit', 'speed')] }) } }).expect(200);
    expect(featureOf(await read(), "Transmuter's Stone").choices.map(choice => choice.key)).toEqual(['branch.stone-second-benefit']);
  });

  test.each([['speed', 40, false], ['tremorsense', 30, true]] as const)('%s goes with Wizard level 10, by Undo and by a build edit', async (second, walk, senses) => {
    const { named, level, carry, state, asked, read, save, gm, undo, options, feature, wizard } = await stone();
    const lowered = [30, false, alone];
    expect(state(await carry(second))).toEqual([walk, senses, both]);
    // The preview names the benefit, or the feature when it cannot read its questions (C6c-4-R7).
    const plan = resolveChangePlan(await read(), { kind: 'removeLevels', fromLevel: 10 }, options);
    expect(plan.removes.map(row => row.label)).toContain(second === 'speed' ? 'Walk speed +10 ft.' : 'Tremorsense 30 ft.');
    expect(state(await undo(10, [...options.values()]))).toEqual(lowered);
    expect([state(await read()), await asked()]).toEqual([lowered, ['branch.stone-benefit']]);
    await level(wizard, 10);
    expect(await asked()).toEqual(both.map(id => `branch.${id}`));
    // With the feature hidden the plan cannot read its question: the server drops the answer.
    await carry(second);
    expect(state(await undo(10, [...options.values()].filter(option => option.id !== feature.id)))).toEqual(lowered);
    // Beside another class it is the Wizard's level that counts, not the character's.
    await level(await named('class', 'Wizard', 'XPHB'), 10);
    let sheet = await carry(second);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      classes: [...sheet.build.classes, { id: 'other' as PcClassId, origin: { name: 'Fighter', choices: [] }, level: 1, hitDie: 10 }],
      levels: [...sheet.build.levels ?? [], { level: 11, classId: 'other' as PcClassId, spells: [] }] } }, gm.token).expect(200);
    sheet = await read();
    expect(state(sheet)).toEqual([walk, senses, both]);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      classes: sheet.build.classes.map(entry => entry.id === ID ? { ...entry, level: 9 } : entry),
      levels: sheet.build.levels?.filter(record => record.level !== 10).map((record, at) => ({ ...record, level: at + 1 })) } }, gm.token).expect(200);
    expect(state(await read())).toEqual(lowered);
  });
});

// XPHB p156, PHB p107 and XGE p57: the weapon the player marked (`build.pactWeaponId`), pinned invocations and Pact Boon.
describe.skipIf(!existsSync(join(pinnedData, 'optionalfeatures.json')))('the marked pact weapon', () => {
  test('is proficient with Charisma and +1 while marked, equipped and the features are held; the stored attack stays', async () => {
    const all = (JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string; source: string }[] }).optionalfeature;
    const made = await pinnedWorld({ optionalFeatures: all.filter(({ name }) => ['Pact of the Blade', 'Improved Pact Weapon'].includes(name)) });
    const { read, save, saved, asks, option, gm, hide, replaceInventory, http, owner } = made;
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', ['optionalFeature:pact of the blade|xphb']);
    const blade = await made.detail((rows[0] as { id: number }).id);
    const improved = await option('optionalFeature', 'Improved Pact Weapon');
    const first = await read();
    await save({ expectedRevision: first.revisions.build, build: first.build, entity: { abilityScores: { ...first.entity.abilityScores, str: 8, cha: 18 } } }, gm.token).expect(200);
    const { body } = await asToken(http.post('/api/dnd5e/items'), gm.token).send({ source: 'XPHB', rarity: 'none', requiresAttunement: false, aliases: [], name: 'Longsword',
      category: 'melee weapon', details: { weaponCategory: 'martial', damage: { type: 'slashing', dice: '1d8' }, properties: ['Versatile'] }, placement: { campaignIds: null, hidden: false } }).expect(201);
    const carry = (equipped: boolean) => replaceInventory([{ name: 'Longsword', quantity: 1, itemId: (body as { item: { id: number } }).item.id, equipped }]);
    await carry(true);
    let sheet = await read();
    const { id, name, timing, roll, damage, properties } = sheet.calculated.suggestedAttacks[0];
    const attack = { id, name, timing, roll, damage, properties };
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, attacks: [attack] } }, owner.token).expect(200);
    const shown = async () => {
      const [held] = (await read()).calculated.attacks;
      return [held.rollValue, held.damageValues[0].expression, held.roll.kind === 'attack' && held.roll.ability];
    };
    const mark = async (on: boolean) => {
      const { build, revisions } = await read();
      const next = { ...build, pactWeaponId: on ? attack.id : undefined };
      if (!on) delete next.pactWeaponId;
      await save({ expectedRevision: revisions.build, build: next }, owner.token).expect(200);
    };
    const plain = [1, '1d8-1', 'str'];
    expect(await shown()).toEqual(plain);
    await saved([asks(await read(), blade)]);
    expect([await shown(), (await read()).calculated.pactWeapon]).toEqual([plain, {}]);
    await mark(true);
    expect(await shown()).toEqual([6, '1d8+4', 'cha']);
    await saved([asks(await read(), improved)]);
    expect(await shown()).toEqual([7, '1d8+5', 'cha']);
    // The player reads the same numbers when the invocation is hidden from them.
    await hide(blade.id);
    expect(await shown()).toEqual([7, '1d8+5', 'cha']);
    await hide(blade.id, false);
    await carry(false);
    expect(await shown()).toEqual(plain);
    await carry(true);
    await mark(false);
    expect(await shown()).toEqual(plain);
    await mark(true);
    sheet = await read();
    expect(sheet.build.attacks).toEqual([attack]);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [] } }, gm.token).expect(200);
    expect([await shown(), (await read()).calculated.pactWeapon]).toEqual([plain, undefined]);
  });
});
