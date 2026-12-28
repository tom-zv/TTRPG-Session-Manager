import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RowDataPacket } from 'mysql2/promise';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { storePcBuild } from 'src/api/pcSheets/pcSheetModel.js';
import { dnd5ePool, withTransaction } from 'src/db.js';
import { asToken } from '../../support/http.js';
import { pinnedWorld } from '../../support/pinnedPcCatalog.js';

// Attacks per Attack action through the real import, the client's own level preview, the build save and the reload, with
// the pinned 5etools classes and invocations (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const data = join(process.env.CATALOG_CACHE || fileURLToPath(new URL('../../../.cache/5etools', import.meta.url)), '01b77a4f43acd1de2822250d1046f1a4d83334ec', 'data');
const readData = (file: string) => JSON.parse(readFileSync(join(data, file), 'utf8')) as Record<string, { name: string; source: string; className?: string; classSource?: string }[]>;

// The preview is the client's own. Its two chooser components (React Query hooks) are not reached by a planned acquisition.
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
interface Preview {
  build: PcBuild; loading: boolean; invalid: boolean; requests: PcAcquireRequest[];
  nodes: { id: string; option: PcCatalogOptionDetail }[];
}
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) => Preview;

const BLADES = ['Pact of the Blade', 'Thirsting Blade', 'Devouring Blade'];
/** The class level each of them asks for. */
const TAKEN_AT: Record<string, number> = { 'Thirsting Blade': 5, 'Devouring Blade': 12 };

type Book = 'PHB' | 'XPHB' | 'WoW';

/** The named classes of one book with all their own features, and the blade invocations. A WoW class refers to 2024 ones. */
function records(book: Book, ...classes: string[]) {
  const files = [...classes, ...book === 'WoW' ? ['Paladin', 'Fighter'] : []].map(name => readData(`class/class-${name.toLowerCase().replace(' ', '')}.json`));
  const books = book === 'WoW' ? ['WoW', 'XPHB'] : [book];
  return {
    classFile: {
      class: files.flatMap(file => file.class.filter(entry => books.includes(entry.source))),
      classFeature: files.flatMap(file => (file.classFeature ?? []).filter(entry => books.includes(entry.classSource!) && books.includes(entry.source))),
      subclass: files.flatMap(file => (file.subclass ?? []).filter(entry => entry.className === 'Death Knight' && entry.source === 'WoW')),
    },
    optionalFeatures: readData('optionalfeatures.json').optionalfeature.filter(entry => entry.source === book && BLADES.includes(entry.name)),
  };
}

const count = ({ calculated: { attacksPerAction, pactWeapon } }: PcSheet) => [attacksPerAction, pactWeapon?.attacks, pactWeapon?.attackId];

async function world(...[book, ...classes]: Parameters<typeof records>) {
  const made = await pinnedWorld(records(book, ...classes));
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options');
  const read = () => Promise.all((rows as { id: number }[]).map(({ id }) => made.detail(id)));
  const options = new Map((await read()).map(detail => [detail.id, detail]));

  /** Takes a class to a level as the client's preview plans it, with the invocations named. Returns the sheet as reloaded. */
  const level = async (name: string, to: number, invocations: string[] = [], previous?: PcSheet) => {
    const option = [...options.values()].find(entry => entry.kind === 'class' && entry.name === name)!;
    const sheet = previous ?? await made.read();
    const classId = name.toLowerCase() as PcClassId;
    const held = sheet.build.classes.find(entry => entry.id === classId);
    const fixed = [...options.values()].find(entry => entry.kind === 'subclass' && entry.parent?.id === option.id && entry.metadata.paladin === 'ebon');
    const taken = sheet.build.levels ?? [];
    const build: PcBuild = { ...sheet.build, startingClassId: sheet.build.startingClassId ?? classId,
      classes: [...sheet.build.classes.filter(entry => entry !== held), held ? { ...held, level: to } : {
        id: classId, origin: pcBuildOrigin(option), level: to, hitDie: 8, ...(fixed && { subclass: pcBuildOrigin(fixed) }),
      }],
      levels: [...taken, ...Array.from({ length: to - (held?.level ?? 0) }, (_, index) => ({ level: taken.length + index + 1, classId, spells: [] }))] };
    /** The invocations, each dealt to the first question asked at a level that may take it. */
    const answer = (node: PcCatalogOptionDetail): PcFeatureChoice[] => {
      const left = invocations.map(name => [...options.values()].find(entry => entry.kind === 'optionalFeature' && entry.name === name)!);
      return node.choices.flatMap(choice => {
        if (choice.kind !== 'optionalFeature' || (choice.level ?? 1) > to) return [];
        const taken = left.filter(entry => (TAKEN_AT[entry.name] ?? 1) <= (choice.level ?? 1) && choice.filter.families.some(family => entry.families?.includes(family))).slice(0, choice.count);
        for (const entry of taken) left.splice(left.indexOf(entry), 1);
        return taken.length ? [{ key: choice.key, selections: taken.map(entry => ({ key: `option:${entry.id}`, label: entry.name, catalogId: entry.id })) }] : [];
      });
    };
    const choices: Record<string, object> = {};
    const now = () => previewAcquire({ build, entity: sheet.entity, previous: sheet.build }, [{ optionId: option.id, classId, classLevel: to }], { ticks: {}, choices }, { options, failed: new Set() });
    // An invocation may reveal another choice. Replan only after supplying a new answer.
    let final = now();
    for (let step = 0; invocations.length && step < 3; step += 1) {
      let changed = false;
      for (const node of final.nodes) {
        if (Object.hasOwn(choices, node.id)) continue;
        const given = answer(node.option);
        if (!given.length) continue;
        choices[node.id] = Object.fromEntries(given.map(({ key, selections }) => [key, { picks: selections, text: key, dirty: true }]));
        changed = true;
      }
      if (!changed) break;
      final = now();
    }
    expect([final.loading, final.invalid]).toEqual([false, false]);
    const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire: final.requests
      .map(request => ({ ...request, keys: request.keys.filter(key => !/:spell(?:Source)?:/.test(key)) })).filter(request => request.keys.length > 0 || request.selections) });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Saves a change of the build as the character's own player, and reads the sheet again. */
  const change = async (sheet: PcSheet, edit: (build: PcBuild) => PcBuild) => {
    const response = await made.save({ expectedRevision: sheet.revisions.build, build: edit(sheet.build) }, made.owner.token);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  /** Equips weapons and adds the attack each suggests, as Gear's Add attack does. */
  const arm = async (...names: string[]) => {
    const items = [];
    for (const name of names) {
      const { body } = await asToken(made.http.post('/api/dnd5e/items'), made.gm.token).send({ name, category: 'melee weapon', source: 'XPHB', rarity: 'none', requiresAttunement: false, aliases: [],
        details: { weaponCategory: 'martial', damage: { type: 'slashing', dice: '1d8' }, properties: [] }, placement: { campaignIds: null, hidden: false } }).expect(201);
      items.push({ name, quantity: 1, itemId: (body as { item: { id: number } }).item.id, equipped: true });
    }
    await made.replaceInventory(items);
    const equipped = await made.read();
    const attacks = equipped.calculated.suggestedAttacks.map(({ rollValue: _roll, damageValues: _damage, rowId: _row, ...attack }) => attack);
    const sheet = await change(equipped, build => ({ ...build, attacks }));
    return { sheet, ids: attacks.map(attack => attack.id) };
  };
  return { ...made, options, level, change, arm };
}

describe.skipIf(!existsSync(join(data, 'optionalfeatures.json')))('attacks per Attack action', () => {
  test.each([
    ['XPHB', [['Fighter', 5], ['Paladin', 5]], [2, 2]], ['PHB', [['Fighter', 5], ['Paladin', 5]], [2, 2]],
    ['XPHB', [['Fighter', 11], ['Barbarian', 5]], [3, 3]], ['XPHB', [['Fighter', 2], ['Barbarian', 3]], [1, 1]],
    ['XPHB', [['Fighter', 19], ['Fighter', 20]], [3, 4]], ['PHB', [['Fighter', 10], ['Fighter', 11], ['Fighter', 20]], [2, 3, 4]],
  ] as const)('%s %j: %j', async (book, steps, expected) => {
    const { level } = await world(book, ...new Set(steps.map(([name]) => name)));
    const seen = [];
    for (const [name, to] of steps) seen.push(count(await level(name, to))[0]);
    expect(seen).toEqual(expected);
  });

  test('a class of World of Warcraft counts its own level: Death Knight 5 is 2, Warrior 11 is 3', async () => {
    const { level } = await world('WoW', 'Death Knight', 'Warrior');
    expect([count(await level('Death Knight', 4))[0], count(await level('Death Knight', 5))[0], count(await level('Warrior', 11))[0]]).toEqual([1, 2, 3]);
  });

  test('Update gives a Fighter from before the count its 2 attacks; until then an old sheet saves unchanged', async () => {
    const pinned = records('XPHB', 'Fighter');
    const made = await world('XPHB', 'Fighter');
    await made.load(pinned, { 'classFeature:extra attack|fighter|xphb|5|xphb': { metadata: {} } });
    await made.level('Fighter', 5);
    const { before, after } = await made.unchanged();
    expect([after.build, count(after)]).toEqual([before.build, [1, undefined, undefined]]);
    await made.load(pinned);
    const held = await made.read();
    const feature = held.build.features.find(entry => entry.name === 'Extra Attack')!;
    expect([count(held)[0], held.catalogStates?.[`feature:${feature.id}`]]).toEqual([1, 'changed']);
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: held.revisions.build } }).expect(200);
    expect(count(await made.read())[0]).toBe(2);
  });

  // Added from the Compendium with "Its own class" before the import that brought the count, it names no class.
  test.each([['the one class that holds it', false, 2], ['no class where two hold it', true, 1]] as const)(
    'Update links an Extra Attack added by hand to %s', async (_whose, second, attacks) => {
      const made = await world('XPHB', 'Fighter');
      const pinned = records('XPHB', 'Fighter');
      await made.load(pinned, { 'classFeature:extra attack|fighter|xphb|5|xphb': { metadata: {} } });
      await made.level('Fighter', 5);
      const extra = [...made.options.values()].find(option => option.name === 'Extra Attack')!;
      // A second Fighter is refused now: the pair is stored as one saved before that rule.
      const edit = (build: PcBuild): PcBuild => {
        const [fighter] = build.classes;
        const other = { ...fighter, id: 'second' as PcClassId };
        const levels = build.levels!;
        return { ...build, features: build.features.filter(feature => feature.source.catalogId !== extra.id), ...(second ? { classes: [fighter, other],
          levels: [...levels, ...levels.map((_entry, index) => ({ level: levels.length + index + 1, classId: other.id, spells: [] }))] } : {}) };
      };
      const fighter = await made.read();
      if (second) await withTransaction(dnd5ePool, db => storePcBuild(db, made.id, edit(fighter.build), fighter.revisions.build + 1));
      else await made.save({ expectedRevision: fighter.revisions.build, build: edit(fighter.build) }).expect(200);
      const five = await made.read();
      const plain = await made.detail(extra.id);
      const keys = resolveAcquirePlan(plain, { build: five.build, characterLevel: 5 }).lines.filter(line => line.apply).map(line => line.key);
      await made.save({ expectedRevision: five.revisions.build, build: five.build, acquire: [{ optionId: extra.id, keys }] }).expect(200);
      const held = await made.read();
      const feature = held.build.features.find(entry => entry.source.catalogId === extra.id)!;
      expect(feature).not.toHaveProperty('classId');

      await made.load(pinned);
      await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: held.revisions.build } }).expect(200);
      const updated = await made.read();
      expect(updated.build.features.find(entry => entry.id === feature.id)?.classId).toBe(second ? undefined : 'fighter');
      expect(count(updated)[0]).toBe(attacks);
    });

  describe('Paladin 5 / Warlock 12', () => {
    let made: Awaited<ReturnType<typeof world>>;
    let paladin: PcSheet;

    beforeEach(async () => {
      made = await world('XPHB', 'Paladin', 'Warlock');
      paladin = await made.level('Paladin', 5);
    });

    test('2 attacks, 3 with the marked weapon, through reload, another mark, unequipping, a dropped invocation and Undo', async () => {
      const { level, change, read, undo, hide, options, owner, gm } = made;
      const pact = await level('Warlock', 4, ['Pact of the Blade'], paladin);
      expect(count(pact)).toEqual([2, undefined, undefined]);
      const thirsting = await level('Warlock', 11, ['Pact of the Blade', 'Thirsting Blade'], pact);
      expect(count(thirsting)).toEqual([2, 2, undefined]);
      expect(count(await level('Warlock', 12, BLADES, thirsting))).toEqual([2, 3, undefined]);

      // Two carried weapons, each attack added from Gear: a copy under the item's own ID.
      const { sheet, ids: [sword, axe] } = await made.arm('Longsword', 'Battleaxe');
      const marked = await change(sheet, build => ({ ...build, pactWeaponId: sword }));
      expect([count(marked), count(await read(gm.token))]).toEqual([[2, 3, sword], [2, 3, sword]]);
      const after = await change(marked, build => build);
      expect(after.build).toEqual(marked.build);
      const switched = await change(after, build => ({ ...build, pactWeaponId: axe }));
      expect(count(switched)).toEqual([2, 3, axe]);

      const equip = async ({ inventory }: PcSheet, equipped: boolean) => {
        await made.replaceInventory(inventory.items.map(({ rowId, name, quantity, itemId }) => ({ rowId, name, quantity, itemId, equipped })));
        return read();
      };
      const away = await equip(switched, false);
      expect([count(away), away.build.pactWeaponId]).toEqual([[2, 3, undefined], axe]);
      expect(count(await equip(away, true))).toEqual([2, 3, axe]);

      // The player still reads the numbers of invocations the GM has hidden, and no link to them.
      const blades = [...options.values()].filter(option => BLADES.includes(option.name));
      for (const { id } of blades) await hide(id);
      const seen = await read(owner.token);
      expect(count(seen)).toEqual([2, 3, axe]);
      expect(seen.build.features.filter(feature => BLADES.includes(feature.name)).map(feature => feature.source.catalogId)).toEqual([undefined, undefined, undefined]);
      for (const { id } of blades) await hide(id, false);

      const eleven = await undo(17, [...options.values()]);
      expect([count(eleven), eleven.build.pactWeaponId]).toEqual([[2, 2, axe], axe]);
      const dropped = await change(eleven, build => ({ ...build, features: build.features.filter(feature => feature.name !== 'Thirsting Blade') }));
      // Pact of the Blade still names the marked weapon, with no number of its own.
      expect([count(dropped), dropped.build.pactWeaponId]).toEqual([[2, undefined, axe], axe]);
      const removed = await change(dropped, build => ({ ...build, attacks: [] }));
      expect(removed.build.pactWeaponId).toBe(axe);
    });
  });

  test.each(['XPHB', 'PHB'] as const)('%s Warlock 10 with Thirsting Blade: nothing in general, 2 with the pact weapon', async book => {
    const { level, arm, change } = await world(book, 'Warlock');
    await level('Warlock', 10, ['Pact of the Blade', 'Thirsting Blade']);
    const { sheet, ids: [sword] } = await arm('Longsword');
    expect(count(await change(sheet, build => ({ ...build, pactWeaponId: sword })))).toEqual([1, 2, sword]);
  });
});
