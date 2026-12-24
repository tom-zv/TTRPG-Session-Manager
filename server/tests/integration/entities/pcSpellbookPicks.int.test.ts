import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type {
  PcAcquireRequest, PcBuild, PcCastingPayment, PcClass, PcClassId, PcFeatureChoice, PcSheet, PcSpell, PcSpellId, PcSpellSource, PcSpellSourceId, PcSpellView,
} from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld, type PinnedRecords } from '../../support/pinnedPcCatalog.js';

// Spell Mastery and Signature Spells (XPHB p. 167, PHB p. 112; the WoW Mage has the XPHB records) and Book of Ancient Secrets
// (PHB p. 110), from the pinned 5etools files, as the client's own preview sends them. Needs the importer's cache
// (CATALOG_CACHE, or server/.cache/5etools) and is skipped without it.
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type Preview = { loading: boolean; invalid: boolean; requests: PcAcquireRequest[]; build: PcBuild; needed: number[]; nodes: { id: string; option: PcCatalogOptionDetail }[] };
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) => Preview;

const CLERIC = 'cleric' as PcClassId;
type Answers = Record<string, PcFeatureChoice[]>;

/** A catalog of the given records with these spells, and a class levelled as the Level stop does. */
async function world(records: PinnedRecords, className: string, earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld(records, earlier);
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const spells: Record<string, number> = {};
  const add = async (name: string, level: number, { unit = 'action', ritual = false, hidden = false, of = 'Wizard' }: {
    unit?: 'action' | 'bonus action' | 'reaction'; ritual?: boolean; hidden?: boolean; of?: string } = {}) => {
    spells[name] = await made.createSpell(name, hidden, level, ritual, 'TST', [of], unit);
  };
  await add('Magic Missile', 1);
  await add('Shield', 1, { unit: 'reaction' });
  await add('Web', 2);
  await add('Misty Step', 2, { unit: 'bonus action' });
  await add('Fireball', 3);
  await add('Fly', 3);
  await add('Slow', 3);
  const levels: Record<string, number> = { 'Magic Missile': 1, Shield: 1, Web: 2, 'Misty Step': 2, Fireball: 3, Fly: 3, Slow: 3 };
  const pick = (key: string, ...names: string[]) => picks(key, ...names.map((name): [string, string, { spellId: number }] => [String(spells[name]), name, { spellId: spells[name] }]));
  const klass = await made.option('class', className);
  const list = (...names: string[]) => Promise.all(names.map(name => made.onList(spells[name], klass.id)));

  const preview = async (change: (build: PcBuild) => PcBuild, items: object[], given: Answers) => {
    const sheet = await made.read();
    const options = new Map<number, PcCatalogOptionDetail>();
    const base = { build: change(structuredClone(sheet.build)), entity: sheet.entity, previous: sheet.build };
    const choices: Record<string, object> = {};
    const now = async () => {
      for (;;) {
        const shown = previewAcquire(base, items, { ticks: {}, choices }, { options, failed: new Set() });
        const missing = shown.needed.filter(id => !options.has(id));
        if (missing.length === 0) return shown;
        for (const option of await Promise.all(missing.map(id => made.detail(id)))) options.set(option.id, option);
      }
    };
    for (let step = 0; step < 3; step += 1) {
      for (const node of (await now()).nodes) {
        const answers = given[node.option.name];
        if (answers) choices[node.id] = Object.fromEntries(answers.map(answer => [answer.key, { picks: answer.selections, dirty: true }]));
      }
    }
    return { sheet, base, final: await now() };
  };
  const post = ({ sheet, base, final }: Awaited<ReturnType<typeof preview>>) => made.save({
    expectedRevision: sheet.revisions.build, build: base.build, acquire: final.requests.filter(request => request.keys.length > 0 || request.selections),
  });
  let written = 0;
  const book = (names: string[]): PcSpell[] => names.map(name => ({
    id: `book-${spells[name]}-${written += 1}` as PcSpellId, spellId: spells[name], name, level: levels[name], availability: 'preparable', inSpellbook: true }));
  /**
   * Levels the class, writing these spells in its book in the same save: named on the level's record as the Level stop's own
   * picks (`listed`), or beside it as the Spells editor writes them.
   */
  const level = (to: number, given: Answers = {}, written: string[] = [], listed = false) => preview(build => {
    const held = build.classes.find(entry => entry.id === ID);
    const entry: PcClass = { ...held ?? { id: ID, origin: pcBuildOrigin(klass), hitDie: 6 }, level: to } as PcClass;
    const next: PcBuild = { ...build, startingClassId: ID, classes: [entry, ...build.classes.filter(other => other.id !== ID)],
      levels: Array.from({ length: to }, (_, i) => build.levels?.[i] ?? { level: i + 1, classId: ID, spells: [] }) };
    if (listed) next.levels = next.levels!.map(record => record.level === to ? { ...record, spells: written.map(name => spells[name]) } : record);
    if (written.length) {
      const source = next.spellSources.find(row => row.classId === ID);
      if (source) source.spells.push(...book(written));
      else next.spellSources.push({ id: 'class-source' as PcSpellSourceId, classId: ID, origin: { name: className, catalogId: klass.id }, ritualFromSpellbook: true, spells: book(written) });
    }
    return next;
  }, [{ optionId: klass.id, classId: ID, classLevel: to }], given);
  /** Edit choices on a held feature, as the feature's own form sends it. */
  const edit = async (feature: string, ...answers: PcFeatureChoice[]) => {
    const held = (await made.read()).build.features.find(entry => entry.name === feature)!;
    return preview(build => ({ ...build, features: build.features.map(entry => entry.id === held.id
      ? { ...entry, choices: [...entry.choices.filter(old => !answers.some(answer => answer.key === old.key)), ...answers] } : entry) }),
    [{ optionId: held.source.catalogId, classId: ID, featureId: held.id, editing: true }], { [feature]: answers });
  };
  const grants = (build: PcBuild) => build.spellSources.flatMap(source => source.spells).filter(spell => spell.binding)
    .map(({ name, availability, binding }) => `${name} ${availability} ${binding!.kind}`).sort();
  /** Saves what the preview showed, which must be what the locked save gives. */
  const ok = async (shown: Awaited<ReturnType<typeof preview>>) => {
    const response = await post(shown);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    const after = await made.read();
    expect(grants(after.build)).toEqual(grants(shown.final.build));
    return after;
  };
  /** A refused save, which writes nothing. */
  const no = async (shown: Awaited<ReturnType<typeof preview>>) => {
    const before = await made.stored();
    const response = await post(shown);
    expect(response.status).toBe(400);
    expect(await made.stored()).toEqual(before);
    return JSON.stringify(response.body);
  };
  const revisions = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });
  const play = async (body: object) => {
    const response = await made.command({ ...body, expected: revisions(await made.read()) });
    return response.status === 200 ? made.read() : response.status;
  };
  const played = async (body: object) => {
    const after = await play(body);
    if (typeof after === 'number') throw new Error(`Refused: ${after}`);
    return after;
  };
  const cast = ({ sourceId, id }: PcSpellView, payment: PcCastingPayment) => ({ kind: 'cast', sourceId, spellId: id, payment });
  const rest = (kind: 'short' | 'long') => played({ kind: 'rest', rest: { kind, completed: true } });
  const steady = async () => {
    const { before, after } = await made.unchanged();
    expect(after.build).toEqual(before.build);
    expect(after.play).toEqual(before.play);
    return after;
  };
  const hideSpell = (name: string, hidden: boolean) =>
    asToken(made.http.put(`/api/dnd5e/spells/${spells[name]}/visibility`), made.gm.token).send({ scope: 'library', hidden }).expect(200);
  return { ...made, hideSpell, list, add, spells, levels, pick, klass, level, edit, preview, post, ok, no, play, played, cast, rest, steady, grants };
}

/** The row the feature added for a spell, and the player's own row of it. */
const granted = (sheet: PcSheet, name: string) => sheet.calculated.spells.find(spell => spell.name === name && spell.binding)!;
const own = (sheet: PcSheet, name: string) => sheet.calculated.spells.find(spell => spell.name === name && !spell.binding)!;
const bookNames = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.filter(spell => spell.inSpellbook).map(spell => spell.name));
const count = (sheet: PcSheet) => sheet.calculated.spellPreparation.find(entry => entry.sourceId === sheet.build.spellSources[0].id)!.count;
const wizard = (book: 'XPHB' | 'PHB') => ({ classFile: pinnedClasses(['wizard', book]) });
const BOOK = ['Magic Missile', 'Shield', 'Web', 'Misty Step', 'Fireball', 'Fly'];
const MASTERY = 'Spell Mastery';
const SIGNATURE = 'Signature Spells';

describe.skipIf(!existsSync(join(pinnedData, 'class/class-wizard.json')))('spells picked from the spellbook', () => {
  test('Wren 18 masters action spells of their book, casts them at will, changes one and undoes only what they added', async () => {
    const { level, edit, ok, no, pick, add, cast, played, steady, undo, klass, option, stored, preview, post, spells, grants } = await world(wizard('XPHB'), 'Wizard');
    await add('Hidden Bolt', 1, { hidden: true });
    await ok(await level(17, {}, BOOK));
    const eighteen = await ok(await level(18, { [MASTERY]: [pick('spell-mastery-1', 'Magic Missile')] }));
    expect(grants(eighteen.build)).toEqual(['Magic Missile alwaysPrepared atWill']);

    // XPHB p. 167: "a casting time of an action", from the book, of the choice's own level.
    for (const [key, name] of [['spell-mastery-1', 'Shield'], ['spell-mastery-2', 'Misty Step'], ['spell-mastery-1', 'Web'], ['spell-mastery-1', 'Hidden Bolt']]) {
      const message = await no(await edit(MASTERY, pick(key, name)));
      expect(message).toContain('The spell is not available.');
      expect(message).not.toContain(name);
    }

    const both = await ok(await edit(MASTERY, pick('spell-mastery-2', 'Web')));
    expect(grants(both.build)).toEqual(['Magic Missile alwaysPrepared atWill', 'Web alwaysPrepared atWill']);
    expect([bookNames(both), count(both)]).toEqual([BOOK, 0]);
    await steady();
    const missile = granted(both, 'Magic Missile');
    for (let casts = 0; casts < 3; casts += 1) expect((await played(cast(missile, { kind: 'atWill' }))).play.spent).toEqual({});
    expect((await played(cast(missile, { kind: 'slot', poolId: 'slot:3' }))).play.spent).toEqual({ 'slot:3': 1 });

    const late = await edit(MASTERY, pick('spell-mastery-1', 'Magic Missile'));
    // "Whenever you finish a Long Rest, you can … replace one": the answer is edited.
    await add('Burning Hands', 1);
    const more = await ok(await preview(build => {
      const [source] = build.spellSources;
      source.spells.push({ id: 'hands' as PcSpellId, spellId: spells['Burning Hands'], name: 'Burning Hands', level: 1, availability: 'preparable', inSpellbook: true });
      return build;
    }, [], {}));
    expect(bookNames(more)).toContain('Burning Hands');
    // A form opened before that save is refused, and writes nothing.
    const kept = await stored();
    expect((await post(late)).status).toBe(409);
    expect(await stored()).toEqual(kept);
    const swapped = await ok(await edit(MASTERY, pick('spell-mastery-1', 'Burning Hands')));
    expect(grants(swapped.build)).toEqual(['Burning Hands alwaysPrepared atWill', 'Web alwaysPrepared atWill']);

    const undone = await undo(18, [klass, await option('classFeature', MASTERY)]);
    expect([undone.build.classes[0].level, grants(undone.build), bookNames(undone)]).toEqual([17, [], [...BOOK, 'Burning Hands']]);
    expect(undone.build.features.some(feature => feature.name === MASTERY)).toBe(false);
  });

  test('a spell the same level writes in the book is mastered in that save, and one the save takes out is not', async () => {
    const { level, ok, no, pick, grants } = await world(wizard('XPHB'), 'Wizard');
    await ok(await level(17, {}, ['Web']));
    const outside = { [MASTERY]: [pick('spell-mastery-1', 'Magic Missile'), pick('spell-mastery-2', 'Web')] };
    expect(await no(await level(18, outside))).toContain('The spell is not available.');
    const saved = await ok(await level(18, outside, ['Magic Missile']));
    expect(grants(saved.build)).toEqual(['Magic Missile alwaysPrepared atWill', 'Web alwaysPrepared atWill']);
    expect(bookNames(saved)).toEqual(['Web', 'Magic Missile']);
  });

  test('the Level stop\'s own book picks stay refused where the book or another grant already holds the spell', async () => {
    const { level, ok, no, pick, list, read, save, asks, option } = await world(
      { classFile: pinnedClasses(['wizard', 'XPHB', 'Evoker|XPHB']) }, 'Wizard');
    await list('Magic Missile', 'Web', 'Shield', 'Fly');
    await ok(await level(17, {}, ['Fly', 'Web']));
    const refusal = 'This spell is not available for this class level.';
    const mastered = { [MASTERY]: [pick('spell-mastery-1', 'Magic Missile')] };
    // In the book before, twice in this save, and mastered and in the book before.
    expect(await no(await level(18, {}, ['Fly'], true))).toContain(refusal);
    expect(await no(await level(18, mastered, ['Magic Missile', 'Magic Missile'], true))).not.toBe('');
    expect(await no(await level(18, { [MASTERY]: [pick('spell-mastery-2', 'Web')] }, ['Web'], true))).toContain(refusal);

    // A Savant's free book pick.
    const plain = await read();
    const school = await option('subclass', 'Evoker');
    const build = structuredClone(plain.build);
    build.classes[0].subclass = pcBuildOrigin(school);
    const savant = school.choices.find(choice => choice.kind === 'spell' && choice.destination === 'book')!;
    await save({ expectedRevision: plain.revisions.build, build, acquire: [asks({ ...plain, build }, school, [pick(savant.key, 'Magic Missile', 'Shield')])] }).expect(200);
    const held = await read();
    expect(bookNames(held).sort()).toEqual(['Fly', 'Magic Missile', 'Shield', 'Web']);
    expect(await no(await level(18, mastered, ['Magic Missile'], true))).toContain(refusal);
    await ok(await level(18, mastered));
  });

  test('a spell the class source holds from another grant is still refused as a level\'s own book pick', async () => {
    const { level, ok, no, list, read, save, asks, option, createSpell, spells, levels } = await world(
      { classFile: pinnedClasses(['wizard', 'XPHB', 'Abjurer|XPHB']) }, 'Wizard');
    // XPHB p. 172: Spell Breaker's always prepared spells.
    for (const name of ['Counterspell', 'Dispel Magic']) {
      spells[name] = await createSpell(name, false, 3, false, 'XPHB', ['Wizard'], name === 'Counterspell' ? 'reaction' : 'action');
      levels[name] = 3;
    }
    await list('Counterspell', 'Fly');
    await ok(await level(17, {}, ['Web']));
    const plain = await read();
    const build = structuredClone(plain.build);
    const school = await option('subclass', 'Abjurer');
    build.classes[0].subclass = pcBuildOrigin(school);
    const breaker = await option('subclassFeature', 'Spell Breaker');
    await save({ expectedRevision: plain.revisions.build, build, acquire: [asks({ ...plain, build }, school), asks({ ...plain, build }, breaker)] }).expect(200);
    const held = await read();
    expect(held.build.spellSources[0].spells.filter(spell => spell.name === 'Counterspell')).toMatchObject([{ availability: 'alwaysPrepared' }]);
    expect(await no(await level(18, {}, ['Counterspell'], true))).toContain('This spell is not available for this class level.');
    await ok(await level(18, {}, ['Fly'], true));
  });

  test('a book spell written again after its level goes with the level that wrote it, and stays when the player wrote it (C9-2-N2)', async () => {
    const { level, ok, list, read, save, undo, klass, spells } = await world(wizard('XPHB'), 'Wizard');
    await list('Fly', 'Web');
    await ok(await level(17));
    const byHand = async (change: (rows: PcSpell[]) => PcSpell[]) => {
      const { build, revisions: { build: expectedRevision } } = await read();
      await save({ expectedRevision, build: { ...build, spellSources: build.spellSources.map(source => source.classId === ID ? { ...source, spells: change(source.spells) } : source) } }).expect(200);
      return read();
    };
    const without = (name: string) => (rows: PcSpell[]) => rows.filter(row => row.name !== name);
    await ok(await level(18, {}, ['Fly'], true));
    expect(bookNames(await byHand(without('Fly')))).toEqual([]);
    expect(bookNames(await ok(await level(19, {}, ['Fly'], true)))).toEqual(['Fly']);
    // The older record names it too.
    expect(bookNames(await undo(19, [klass]))).toEqual([]);

    const own: PcSpell = { id: 'by-hand' as PcSpellId, spellId: spells.Fly, name: 'Fly', level: 3, availability: 'preparable', inSpellbook: true };
    expect(bookNames(await byHand(rows => [...rows, own]))).toEqual(['Fly']);
    expect(bookNames(await undo(18, [klass]))).toEqual(['Fly']);
  });

  test('Undo takes the last level\'s book spell only, after an earlier level moved to another class (C15-2-R1)', async () => {
    const { level, ok, list, read, save, change, undo, klass } = await world(wizard('XPHB'), 'Wizard');
    const written = ['Magic Missile', 'Shield', 'Web', 'Misty Step', 'Fly'];
    await list(...written);
    for (const [index, name] of written.entries()) await ok(await level(index + 1, {}, [name], true));
    const { build, revisions: { build: expectedRevision } } = await read();
    await save({ expectedRevision, build: { ...build, classes: [...build.classes, { id: CLERIC, origin: { name: 'Cleric' }, level: 1, hitDie: 8 }],
      levels: [...build.levels!, { level: 6, classId: CLERIC, spells: [] }] } }).expect(200);
    const moved = await change({ kind: 'class', level: 3, toClassId: CLERIC }, [klass]);
    expect([moved.build.classes.map(entry => entry.level), bookNames(moved)]).toEqual([[4, 2], ['Magic Missile', 'Shield', 'Misty Step', 'Fly']]);
    const undone = await undo(5, [klass]);
    expect([undone.build.classes.map(entry => entry.level), bookNames(undone)]).toEqual([[3, 1], ['Magic Missile', 'Shield', 'Misty Step']]);
  });

  test('Change class on a level keeps the book spell the next one wrote, though both levels name it, and Undo of that one takes it', async () => {
    const { level, ok, list, read, save, change, undo, klass } = await world(wizard('XPHB'), 'Wizard');
    await list('Shield');
    await ok(await level(1));
    await ok(await level(2, {}, ['Shield'], true));
    const first = await read();
    // Deleted by hand, and written again at the next level: both records name it.
    await save({ expectedRevision: first.revisions.build, build: { ...first.build, spellSources: first.build.spellSources.map(source => ({ ...source, spells: [] })) } }).expect(200);
    await ok(await level(3, {}, ['Shield'], true));
    const { build, revisions: { build: expectedRevision } } = await read();
    await save({ expectedRevision, build: { ...build, classes: [...build.classes, { id: CLERIC, origin: { name: 'Cleric' }, level: 1, hitDie: 8 }],
      levels: [...build.levels!, { level: 4, classId: CLERIC, spells: [] }] } }).expect(200);
    const moved = await change({ kind: 'class', level: 2, toClassId: CLERIC }, [klass]);
    expect([moved.build.classes.map(entry => entry.level), bookNames(moved)]).toEqual([[2, 2], ['Shield']]);
    expect(bookNames(await undo(3, [klass]))).toEqual([]);
  });

  test('Wren 20 casts each Signature Spell once without a slot between rests, and Undo to 19 takes them back', async () => {
    const { level, edit, ok, pick, cast, play, played, rest, steady, undo, klass, option, read, grants } = await world(wizard('XPHB'), 'Wizard');
    await ok(await level(19, {}, BOOK));
    await ok(await level(20));
    const sheet = await ok(await edit(SIGNATURE, pick('signature-spells', 'Fireball', 'Fly')));
    expect(grants(sheet.build)).toEqual(['Fireball alwaysPrepared limited', 'Fly alwaysPrepared limited']);
    expect([bookNames(sheet), count(sheet)]).toEqual([BOOK, 0]);
    const fireball = granted(sheet, 'Fireball');
    const fly = granted(sheet, 'Fly');
    const free = (spell: PcSpellView) => cast(spell, { kind: 'freeUse', poolId: spell.freeUsePoolId! });
    expect(fly.freeUsePoolId).not.toBe(fireball.freeUsePoolId);
    for (const kind of ['short', 'long'] as const) {
      expect((await played(free(fireball))).play.spent).toEqual({ [fireball.freeUsePoolId!]: 1 });
      expect(await play(free(fireball))).toBeTypeOf('number');
      // An unrelated save keeps the spent use.
      expect((await steady()).play.spent).toEqual({ [fireball.freeUsePoolId!]: 1 });
      await played(free(fly));
      expect((await rest(kind)).play.spent).toEqual({});
    }
    expect((await played(cast(fireball, { kind: 'slot', poolId: 'slot:4' }))).play.spent).toEqual({ 'slot:4': 1 });

    const undone = await undo(20, [klass, await option('classFeature', SIGNATURE)]);
    expect([undone.build.classes[0].level, grants(undone.build), bookNames(undone)]).toEqual([19, [], BOOK]);
    expect(undone.build.pools.filter(pool => pool.id === fireball.freeUsePoolId || pool.id === fly.freeUsePoolId)).toEqual([]);
    expect((await read()).build.features.some(feature => feature.name === MASTERY)).toBe(true);
  });

  test('Mirel 18 (2014) masters any casting time, at will only while the spell is prepared, and a Signature Spell is always prepared', async () => {
    const { level, edit, ok, pick, cast, play, played, steady, undo, klass, option, read, hideSpell, grants } = await world(wizard('PHB'), 'Wizard');
    await ok(await level(17, {}, BOOK));
    const sheet = await ok(await level(18, { [MASTERY]: [pick('spell-mastery-1', 'Shield'), pick('spell-mastery-2', 'Misty Step')] }));
    expect(grants(sheet.build)).toEqual(['Misty Step preparable atWill', 'Shield preparable atWill']);
    const shield = granted(sheet, 'Shield');
    const prepare = (prepared: boolean) => played({ kind: 'setPrepared', sourceId: shield.sourceId, spellId: own(sheet, 'Shield').id, prepared });
    expect(shield.prepared).toBe(false);
    expect(await play(cast(shield, { kind: 'atWill' }))).toBeTypeOf('number');

    const ready = await prepare(true);
    expect([granted(ready, 'Shield').prepared, granted(ready, 'Misty Step').prepared, count(ready)]).toEqual([true, false, 1]);
    for (let casts = 0; casts < 2; casts += 1) expect((await played(cast(shield, { kind: 'atWill' }))).play.spent).toEqual({});
    // The book's own prepared entry takes a slot for a higher level.
    expect((await played(cast(own(ready, 'Shield'), { kind: 'slot', poolId: 'slot:2' }))).play.spent).toEqual({ 'slot:2': 1 });
    await steady();
    // The GM hides the spell: the player's own sheet keeps the cast, without a link to it.
    await hideSpell('Shield', true);
    const hidden = await read();
    expect(granted(hidden, 'Shield')).toMatchObject({ prepared: true, eligible: true });
    expect(granted(hidden, 'Shield')).not.toHaveProperty('spellId');
    await hideSpell('Shield', false);
    expect(granted(await prepare(false), 'Shield').prepared).toBe(false);
    expect(await play(cast(shield, { kind: 'atWill' }))).toBeTypeOf('number');

    await ok(await level(20));
    const twenty = await ok(await edit(SIGNATURE, pick('signature-spells', 'Fireball', 'Fly')));
    expect([granted(twenty, 'Fireball').prepared, count(twenty)]).toEqual([true, 0]);
    const nineteen = await undo(20, [klass, await option('classFeature', SIGNATURE)]);
    expect(grants(nineteen.build)).toEqual(['Misty Step preparable atWill', 'Shield preparable atWill']);
    const seventeen = await undo(18, [klass, await option('classFeature', MASTERY)]);
    expect([grants(seventeen.build), bookNames(seventeen)]).toEqual([[], BOOK]);
  });

  test('a mastered 2014 spell follows the copy in a second Wizard source, and the right printing when one of two is hidden', async () => {
    const { level, ok, pick, cast, play, played, read, save, createSpell, hideSpell, gm } = await world(wizard('PHB'), 'Wizard');
    await ok(await level(17, {}, ['Shield', 'Web']));
    const start = await read();
    const other = await createSpell('Shield', false, 1, false, 'OTH', ['Wizard'], 'reaction');
    const [source] = start.build.spellSources;
    const shield = source.spells.find(spell => spell.name === 'Shield')!;
    // Shield (TST) in a second book, and another printing of it in the first.
    const spellSources: PcSpellSource[] = [
      { ...source, spells: [...source.spells.filter(spell => spell !== shield), { ...shield, id: 'other' as PcSpellId, spellId: other, source: 'OTH' }] },
      { id: 'grimoire' as PcSpellSourceId, classId: ID, origin: { name: 'Grimoire' }, ability: 'int', ritualFromSpellbook: true, spells: [shield] },
    ];
    await save({ expectedRevision: start.revisions.build, build: { ...start.build, spellSources } }).expect(200);
    const sheet = await ok(await level(18, { [MASTERY]: [pick('spell-mastery-1', 'Shield')] }));
    const row = () => read().then(now => now.calculated.spells.find(spell => spell.binding)!);
    const mastered = await row();
    const prepare = (spellId: string, prepared: boolean) => {
      const at = sheet.build.spellSources.find(entry => entry.spells.some(spell => spell.id === spellId))!;
      return played({ kind: 'setPrepared', sourceId: at.id, spellId, prepared });
    };
    // The other printing alone does not do it, for the GM, the player, or the player once the mastered one is hidden.
    await prepare('other', true);
    expect((await row()).prepared).toBe(false);
    await hideSpell('Shield', true);
    expect(await row()).toMatchObject({ prepared: false, eligible: true });
    expect(await row()).not.toHaveProperty('spellId');
    expect((await read(gm.token)).calculated.spells.find(spell => spell.binding)?.prepared).toBe(false);
    expect(await play(cast(mastered, { kind: 'atWill' }))).toBeTypeOf('number');

    await prepare('other', false);
    await prepare(shield.id, true);
    expect(await row()).toMatchObject({ prepared: true });
    expect((await played(cast(mastered, { kind: 'atWill' }))).play.spent).toEqual({});
    await hideSpell('Shield', false);
    expect(await row()).toMatchObject({ prepared: true });
  });

  test('a Wizard and Cleric masters only what the Wizard book holds', async () => {
    const { level, edit, ok, no, pick, add, spells, read, save, grants } = await world(wizard('XPHB'), 'Wizard');
    await add('Bless', 1, { of: 'Cleric' });
    await ok(await level(18, {}, ['Magic Missile']));
    const { build, revisions } = await read();
    const cleric: PcSpellSource = { id: 'cleric-source' as PcSpellSourceId, classId: CLERIC, origin: { name: 'Cleric' },
      spells: [{ id: 'bless' as PcSpellId, spellId: spells.Bless, name: 'Bless', level: 1, availability: 'preparable', inSpellbook: true }] };
    await save({ expectedRevision: revisions.build, build: { ...build,
      classes: [...build.classes, { id: CLERIC, origin: { name: 'Cleric', choices: [] }, level: 1, hitDie: 8, spellcasting: 'full' }],
      levels: [...build.levels!, { level: 19, classId: CLERIC, spells: [] }], spellSources: [...build.spellSources, cleric] } }).expect(200);
    await no(await edit(MASTERY, pick('spell-mastery-1', 'Bless')));
    const saved = await ok(await edit(MASTERY, pick('spell-mastery-1', 'Magic Missile')));
    expect(grants(saved.build)).toEqual(['Magic Missile alwaysPrepared atWill']);
    expect(saved.build.spellSources.find(source => source.classId === CLERIC)?.spells).toEqual(cleric.spells);
  });

  test('a level 18 Wizard from before the choices keeps everything on Update and can then answer them', async () => {
    const key = 'classFeature:spell mastery|wizard|xphb|18|xphb';
    const { level, edit, ok, pick, load, command, read, grants } = await world(wizard('XPHB'), 'Wizard', { [key]: { choices: [], metadata: {} } });
    const old = await ok(await level(18, {}, BOOK));
    await load(wizard('XPHB'));
    const feature = old.build.features.find(entry => entry.name === MASTERY)!;
    await command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: old.revisions.build } }).expect(200);
    const updated = await read();
    expect(updated.build.spellSources).toEqual(old.build.spellSources);
    expect(updated.build.features.find(entry => entry.id === feature.id)?.choices).toEqual([]);
    expect(updated.build.features).toHaveLength(old.build.features.length);
    expect(grants((await ok(await edit(MASTERY, pick('spell-mastery-1', 'Magic Missile')))).build)).toEqual(['Magic Missile alwaysPrepared atWill']);
  });

  test('a mastered spell taken out of the book by hand stays answered and castable, and removing the feature takes only its own rows', async () => {
    const { level, ok, pick, cast, played, steady, read, save, grants } = await world(wizard('XPHB'), 'Wizard');
    const held = await ok(await level(18, { [MASTERY]: [pick('spell-mastery-1', 'Magic Missile'), pick('spell-mastery-2', 'Web')] }, BOOK));
    const without = held.build.spellSources.map(source => ({ ...source, spells: source.spells.filter(spell => spell.name !== 'Magic Missile' || !spell.inSpellbook) }));
    await save({ expectedRevision: held.revisions.build, build: { ...held.build, spellSources: without } }).expect(200);
    const left = await steady();
    expect(grants(left.build)).toEqual(['Magic Missile alwaysPrepared atWill', 'Web alwaysPrepared atWill']);
    await played(cast(granted(left, 'Magic Missile'), { kind: 'atWill' }));

    const now = await read();
    await save({ expectedRevision: now.revisions.build, build: withoutFeature(now.build, now.build.features.find(feature => feature.name === MASTERY)!.id) }).expect(200);
    const after = await read();
    expect([grants(after.build), bookNames(after)]).toEqual([[], BOOK.filter(name => name !== 'Magic Missile')]);
  });
});

const mageRecords = () => {
  const taught = pinnedClasses(['wizard', 'XPHB']);
  return { classFile: Object.fromEntries(Object.entries(pinnedClasses(['mage', 'WoW'])).map(([field, rows]) => [field, [...rows, ...taught[field]]])) };
};

describe.skipIf(!existsSync(join(pinnedData, 'class/class-mage.json'))).each([
  ['Wizard', () => wizard('XPHB')], ['Mage', mageRecords],
] as const)('a %s who writes and picks the spell at one Level stop', (className, records) => {
  test('saves both at 18 and at 20, and Undo to 17 takes the rows, their uses and those book entries, not the older ones', async () => {
    const { level, ok, pick, list, cast, played, undo, steady, klass, option, grants } = await world(records(), className);
    await list('Magic Missile', 'Web', 'Fireball', 'Slow');
    await ok(await level(17, {}, ['Fly']));
    const eighteen = await ok(await level(18, { [MASTERY]: [pick('spell-mastery-1', 'Magic Missile'), pick('spell-mastery-2', 'Web')] }, ['Magic Missile', 'Web'], true));
    expect([bookNames(eighteen), grants(eighteen.build)]).toEqual([['Fly', 'Magic Missile', 'Web'], ['Magic Missile alwaysPrepared atWill', 'Web alwaysPrepared atWill']]);
    await ok(await level(19));
    const twenty = await ok(await level(20, { [SIGNATURE]: [pick('signature-spells', 'Fireball', 'Slow')] }, ['Fireball', 'Slow'], true));
    expect(bookNames(twenty)).toEqual(['Fly', 'Magic Missile', 'Web', 'Fireball', 'Slow']);
    expect(twenty.build.levels!.slice(17).map(record => record.spells.length)).toEqual([2, 0, 2]);
    await steady();
    const fireball = granted(twenty, 'Fireball');
    expect((await played(cast(fireball, { kind: 'freeUse', poolId: fireball.freeUsePoolId! }))).play.spent).toEqual({ [fireball.freeUsePoolId!]: 1 });

    const undone = await undo(18, [klass, await option('classFeature', MASTERY), await option('classFeature', SIGNATURE)]);
    expect([undone.build.classes[0].level, grants(undone.build), bookNames(undone)]).toEqual([17, [], ['Fly']]);
    expect(undone.build.pools.filter(pool => pool.id.startsWith('spell-use-'))).toEqual([]);
    expect(undone.play.spent).toEqual({});
  });
});

describe.skipIf(!existsSync(join(pinnedData, 'class/class-mage.json')))('the WoW Mage', () => {
  test('picks both features’ spells from the Mage’s own book', async () => {
    const { level, ok, pick, cast, played, rest, undo, klass, option, grants } = await world(mageRecords(), 'Mage');
    await ok(await level(17, {}, BOOK));
    await ok(await level(18, { [MASTERY]: [pick('spell-mastery-1', 'Magic Missile'), pick('spell-mastery-2', 'Web')] }));
    const twenty = await ok(await level(20, { [SIGNATURE]: [pick('signature-spells', 'Fireball', 'Fly')] }));
    expect(grants(twenty.build)).toEqual(['Fireball alwaysPrepared limited', 'Fly alwaysPrepared limited', 'Magic Missile alwaysPrepared atWill', 'Web alwaysPrepared atWill']);
    const fireball = granted(twenty, 'Fireball');
    expect((await played(cast(fireball, { kind: 'freeUse', poolId: fireball.freeUsePoolId! }))).play.spent).toEqual({ [fireball.freeUsePoolId!]: 1 });
    expect((await rest('short')).play.spent).toEqual({});
    const undone = await undo(18, [klass, await option('classFeature', MASTERY), await option('classFeature', SIGNATURE)]);
    expect([grants(undone.build), bookNames(undone)]).toEqual([[], BOOK]);
  });
});

describe.skipIf(!existsSync(join(pinnedData, 'optionalfeatures.json')))('Book of Ancient Secrets', () => {
  test('writes two level 1 rituals of any class list, cast as rituals only, and goes with the invocation', async () => {
    const { optionalfeature } = JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string; source: string }[] };
    const secrets = optionalfeature.filter(entry => entry.name === 'Book of Ancient Secrets' && entry.source === 'PHB');
    const { level, add, ok, pick, asks, send, saved, option, read, save, play, played, cast, steady, grants } = await world(
      { classFile: pinnedClasses(['warlock', 'PHB']), optionalFeatures: secrets }, 'Warlock');
    await add('Alarm', 1, { ritual: true });
    await add('Ceremony', 1, { ritual: true, of: 'Cleric' });
    await ok(await level(3));
    const invocation = await option('optionalFeature', 'Book of Ancient Secrets');
    const key = invocation.choices.find(choice => choice.kind === 'spell')!.key;
    const bare = await read();
    expect((await send([asks(bare, invocation, [pick(key, 'Alarm', 'Magic Missile')])])).status).toBe(400);
    const sheet = await saved([asks(bare, invocation, [pick(key, 'Alarm', 'Ceremony')])]);
    expect(grants(sheet.build)).toEqual(['Alarm alwaysPrepared ritual', 'Ceremony alwaysPrepared ritual']);
    expect(sheet.calculated.spellPreparation.reduce((sum, entry) => sum + entry.count, 0)).toBe(0);
    const alarm = granted(sheet, 'Alarm');
    expect(alarm.rights).toEqual({ withSlot: false, ritual: true, atWill: false });
    expect((await played(cast(alarm, { kind: 'ritual' }))).play.spent).toEqual({});
    expect(await play(cast(alarm, { kind: 'slot', poolId: `pact:${ID}` }))).toBeTypeOf('number');
    await steady();
    const now = await read();
    await save({ expectedRevision: now.revisions.build, build: withoutFeature(now.build, now.build.features.find(feature => feature.source.catalogId === invocation.id)!.id) }).expect(200);
    expect(grants((await read()).build)).toEqual([]);
  });
});
