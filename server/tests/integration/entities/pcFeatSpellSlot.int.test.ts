import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcChange, PcChangePlan } from 'shared/DTO/pcSheets/changePlan.js';
import type { PcBuild, PcClass, PcClassId, PcFeature, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { refreshPcOrigin, withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { calculatePcSheet } from 'shared/domain/encounters/dnd5e/pcSheet.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// Potent Dragonmark (EFA p. 45): the mark's table is always prepared, and one extra slot of half the level, rounded up,
// pays only for the mark's spells and comes back on a Short Rest. From the pinned records through the real saves and commands.

const file = join(pinnedData, 'feats.json');
const NAMES = ['Aberrant Dragonmark', 'Mark of Healing', 'Mark of Making', 'Potent Dragonmark'];
const feats = () => (JSON.parse(readFileSync(file, 'utf8')) as { feat: { name: string; source: string }[] }).feat
  .filter(record => NAMES.includes(record.name) && record.source === 'EFA');

// [name, level]: the mark's own two, the nine of its table, and a Sorcerer spell for Aberrant Dragonmark.
const SPELLS: [string, number][] = [
  ['Cure Wounds', 1], ['Lesser Restoration', 2], ['False Life', 1], ['Healing Word', 1], ['Arcane Vigor', 2], ['Prayer of Healing', 2],
  ['Aura of Vitality', 3], ['Mass Healing Word', 3], ['Aura of Life', 4], ['Aura of Purity', 4], ['Greater Restoration', 5],
];
const TABLE = SPELLS.slice(2, 11).map(([name]) => name);
const MARK = picks('spellcasting-ability', ['wis', 'Wisdom']);

async function world(earlier?: Parameters<typeof pinnedWorld>[1]) {
  const made = await pinnedWorld({ feats: feats() }, earlier);
  const { results } = await import5eToolsSpells(SPELLS.map(([name, level]) => ({
    name, source: 'XPHB', level, school: 'A', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
    components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
  })));
  expect(results.map(result => result.status)).toEqual(SPELLS.map(() => 'inserted'));

  const caster = (await made.runeguard()).option;
  const fighter = await made.detail((await made.create({
    kind: 'class', name: 'Brawler', description: 'Hits.', metadata: { hitDie: { count: 1, faces: 10 } },
  })).id);
  const reach = async (level: number, option = caster) => {
    await made.save(made.levelTo(await made.read(), option, level)).expect(200);
    return made.read();
  };
  const run = async (body: object) => (await made.command(body).expect(200)).body as PcSheet;
  const expected = (sheet: PcSheet) => ({ build: sheet.revisions.build, play: sheet.revisions.play });
  /** Takes the feat at the class level the character has, as its Level stop does. */
  const take = async (name: string, selections: ReturnType<typeof picks>[]) => {
    const [option, sheet] = [await made.option('feat', name), await made.read()];
    // The held feats are what Potent Dragonmark reads its ability and table from, as the preview loads them.
    const held = await Promise.all(sheet.build.features.flatMap(entry => entry.source.catalogId ?? []).map(id => made.detail(id)));
    const { lines } = resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: sheet.build.classes[0].level,
      selections, options: new Map(held.map(entry => [entry.id, entry])) });
    const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
    return made.saved([{ optionId: option.id, classId: ID, classLevel: sheet.build.classes[0].level, selections, keys }]);
  };
  const drop = async (name: string) => {
    const sheet = await made.read();
    const feature = sheet.build.features.find(entry => entry.name === name) as PcFeature;
    await made.save({ expectedRevision: sheet.revisions.build, build: withoutFeature(sheet.build, feature.id) }).expect(200);
    return made.read();
  };
  const rest = (sheet: PcSheet, kind: 'short' | 'long') => run({ kind: 'rest', expected: expected(sheet), rest: { kind, completed: true } });
  const castBody = (sheet: PcSheet, sourceName: string, name: string, poolId = slot(sheet)!.id as string, kind = 'slot') => {
    const source = sheet.build.spellSources.find(entry => entry.origin.name === sourceName)!;
    const spell = source.spells.find(entry => entry.name === name)!;
    return { kind: 'cast', sourceId: source.id, spellId: spell.id, expected: expected(sheet), payment: { kind, poolId } };
  };
  /** The import that brought the slot, after what `earlier` gave. */
  const reimport = () => made.load({ feats: feats() });
  return { ...made, caster, fighter, reach, run, take, drop, rest, castBody, reimport };
}

const slot = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.label.startsWith('Potent Dragonmark slot'));
const slotState = (sheet: PcSheet) => [slot(sheet)!.label, slot(sheet)!.slotLevel, slot(sheet)!.current, slot(sheet)!.capacity];
const spellsOf = (sheet: PcSheet, sourceName: string) =>
  sheet.calculated.spells.filter(spell => sheet.build.spellSources.find(source => source.id === spell.sourceId)!.origin.name === sourceName);

const POTENT = 'Potent Dragonmark';
const UNSHOWN_SPELLS = 'Spells given by another feature the GM has not shown';
// The client's preview is loaded at run time, so the server build does not type-check it.
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';

/** Fighter 4 with the mark and the feat, and a level of a caster that brings the feat its table. */
async function casterLevel(made: Awaited<ReturnType<typeof world>>) {
  const { reach, take, option, read, save, saved, create, detail, fighter } = made;
  const caster = await detail((await create({ kind: 'class', name: 'Magus', description: 'Casts.', metadata: { hitDie: { count: 1, faces: 8 },
    spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [2] } } })).id);
  await reach(4, fighter);
  await take('Mark of Healing', [MARK]);
  await take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
  const [potent, mark] = [await option('feat', POTENT), await option('feat', 'Mark of Healing')];
  const held = new Map([potent, mark, caster, fighter].map(entry => [entry.id, entry]));
  /** A level of the caster, then the table the feat now offers, and a spell the player writes into the feat's own list. */
  const learn = async (write = true) => {
    let sheet = await read();
    const level = sheet.build.levels!.length + 1;
    const mage: PcClass = { id: 'mage' as PcClassId, origin: { name: caster.name, catalogId: caster.id, choices: [] }, level: 1, hitDie: 8 };
    const build = { ...sheet.build, classes: [...sheet.build.classes, mage], levels: [...sheet.build.levels!, { level, classId: mage.id, spells: [] }] };
    const keys = resolveAcquirePlan(caster, { build, entity: sheet.entity, classId: mage.id, characterLevel: level }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: caster.id, classId: mage.id, classLevel: 1, keys }] }).expect(200);
    sheet = await read();
    const feature = sheet.build.features.find(entry => entry.name === POTENT)!;
    const { lines } = resolveAcquirePlan(potent, { build: sheet.build, entity: sheet.entity, characterLevel: level, featureId: feature.id,
      selections: feature.choices, options: held });
    sheet = await saved([{ optionId: potent.id, featureId: feature.id, selections: feature.choices,
      keys: lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key) }]);
    expect(spellsOf(sheet, POTENT).map(spell => spell.name)).toEqual(expect.arrayContaining(TABLE));
    if (write && !spellsOf(sheet, POTENT).some(spell => spell.id === 'written')) {
      await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources: sheet.build.spellSources.map(source =>
        source.origin.name === POTENT ? { ...source, spells: [...source.spells, { id: 'written', name: 'Healing Word', level: 1, availability: 'alwaysPrepared' }] } : source) } }).expect(200);
    }
    return read();
  };
  return { held, learn };
}

describe.skipIf(!existsSync(file))('the Potent Dragonmark slot and table', () => {
  test('a caster: the table is prepared, the slot pays only the mark, returns on a Short Rest, follows the level and leaves with Undo', async () => {
    const made = await world();
    const { reach, take, drop, rest, castBody, run, command, read, save, unchanged, undo, caster } = made;
    await reach(3);
    await take('Mark of Healing', [MARK]);
    await reach(4);
    let sheet = await take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
    const table = spellsOf(sheet, POTENT);
    expect(table.map(spell => spell.name)).toEqual(TABLE);
    expect(table.every(spell => spell.prepared && spell.availability === 'alwaysPrepared' && spell.ability === 'wis')).toBe(true);
    expect(slotState(sheet)).toEqual(['Potent Dragonmark slot (level 2)', 2, 1, 1]);
    // A copy the class or the player has of a table spell is not the mark's.
    const source = sheet.build.spellSources.find(entry => entry.origin.name === POTENT)!;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources: [...sheet.build.spellSources,
      { id: 'mine', origin: { name: 'Notes' }, spells: [{ id: 'my-copy', name: 'Healing Word', level: 1, availability: 'alwaysPrepared', withSlot: true }] },
    ] } }).expect(200);
    sheet = await read();
    await command(castBody(sheet, 'Notes', 'Healing Word')).expect(409);
    // Above the slot's level.
    await command(castBody(sheet, POTENT, 'Aura of Vitality')).expect(409);
    expect(source.featureId).toBeDefined();

    const cast = (await command(castBody(sheet, POTENT, 'Healing Word')).expect(200)).body as PcSheet;
    expect(slot(cast)!.current).toBe(0);
    await command(castBody(cast, 'Mark of Healing', 'Cure Wounds')).expect(409);
    // The mark's own free cast is untouched by the slot.
    const free = cast.build.spellSources.find(entry => entry.origin.name === 'Mark of Healing')!.spells.find(spell => spell.name === 'Cure Wounds')!;
    sheet = await run(castBody(cast, 'Mark of Healing', 'Cure Wounds', free.freeUsePoolId!, 'freeUse'));
    sheet = await rest(sheet, 'short');
    expect(slot(sheet)!.current).toBe(1);
    sheet = await run(castBody(sheet, 'Mark of Healing', 'Cure Wounds'));
    expect(slot(sheet)!.current).toBe(0);
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
    sheet = await rest(after, 'long');
    expect(slot(sheet)!.current).toBe(1);

    for (const [level, rank, name] of [[5, 3, 'Aura of Vitality'], [7, 4, 'Aura of Life'], [9, 5, 'Greater Restoration']] as const) {
      sheet = await reach(level);
      expect(slot(sheet)!.label).toBe(`Potent Dragonmark slot (level ${rank})`);
      sheet = await run(castBody(sheet, POTENT, name));
      expect(slot(sheet)!.current).toBe(0);
      sheet = await rest(sheet, 'short');
    }

    // Removing the mark takes its own spells; the slot still pays for the list the feat keeps.
    sheet = await drop('Mark of Healing');
    expect(spellsOf(sheet, POTENT).map(spell => spell.name)).toEqual(TABLE);
    await run(castBody(sheet, POTENT, 'Healing Word'));

    sheet = await undo(4, [caster, await made.option('feat', POTENT)]);
    expect(slot(sheet)).toBeUndefined();
    expect(spellsOf(sheet, POTENT)).toEqual([]);
    expect(sheet.build.features.map(entry => entry.name)).not.toContain(POTENT);
  });

  test('the table goes with the Spellcasting that brought it, named in the preview; the slot and what the player wrote stay (D-b3-4)', async () => {
    const made = await world();
    const { read, save } = made;
    const { held, learn } = await casterLevel(made);
    // With nothing written into it, the feat's list goes with its table and leaves no empty section.
    const sections = (sheet: PcSheet) => sheet.build.spellSources.filter(source => source.origin.name === POTENT).length;
    expect(sections(await read())).toBe(0);
    const bare = await learn(false);
    const undone = resolveChangePlan(bare, { kind: 'removeLevels', fromLevel: 5 }, held);
    await save({ expectedRevision: bare.revisions.build, build: undone.build, entity: undone.entity }).expect(200);
    expect(sections(await read())).toBe(0);
    for (const change of [{ kind: 'removeLevels', fromLevel: 5 }, { kind: 'class', level: 5, toClassId: ID }] satisfies PcChange[]) {
      const sheet = await learn();
      const plan = resolveChangePlan(sheet, change, held);
      expect(plan.removes.filter(entry => entry.what === 'spell').map(entry => entry.label)).toEqual(TABLE);
      await save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity }).expect(200);
      const after = await read();
      expect(after.build.spellSources).toEqual(plan.build.spellSources);
      expect(spellsOf(after, POTENT).map(spell => spell.id)).toEqual(['written']);
      expect(spellsOf(after, 'Mark of Healing').map(spell => spell.name).sort()).toEqual(['Cure Wounds', 'Lesser Restoration']);
      expect(slot(after)!.capacity).toBe(1);
    }
    // The save alone does the same, for a client that sends the class gone and nothing else.
    const sheet = await learn();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, classes: sheet.build.classes.slice(0, 1), levels: sheet.build.levels!.slice(0, -1) } }).expect(200);
    expect(spellsOf(await read(), POTENT).map(spell => spell.id)).toEqual(['written']);
  });

  test('with the feat hidden, the player\'s Undo says spells go without naming them, and the GM\'s names them', async () => {
    const { pcWithHiddenTableRows } = await import(/* @vite-ignore */ `${CLIENT}/build/hiddenLosses.js`) as {
      pcWithHiddenTableRows: (before: PcBuild, plan: PcChangePlan, after: PcBuild) => PcChangePlan & { pending?: { label: string }[] } };
    const made = await world();
    const { read, save, hide, owner, gm } = made;
    const { held, learn } = await casterLevel(made);
    const sheet = await learn(false);
    const potent = [...held.values()].find(option => option.name === POTENT)!;
    await hide(potent.id);
    const undoing = (seen: PcSheet, options: typeof held) => {
      const plan = resolveChangePlan(seen, { kind: 'removeLevels', fromLevel: 5 }, options);
      const shown = pcWithHiddenTableRows(seen.build, plan, plan.build);
      return { plan, removes: shown.removes.filter(row => row.what === 'spell').map(row => row.label), pending: (shown.pending ?? []).map(row => row.label) };
    };

    expect(undoing(await read(gm.token), held)).toMatchObject({ removes: TABLE, pending: [] });
    const seen = await read(owner.token);
    const player = undoing(seen, new Map([...held].filter(([id]) => id !== potent.id)));
    expect(player).toMatchObject({ removes: [], pending: [UNSHOWN_SPELLS] });
    await save({ expectedRevision: sheet.revisions.build, build: player.plan.build, entity: player.plan.entity }, owner.token).expect(200);
    expect(spellsOf(await read(), POTENT)).toEqual([]);
  });

  test('a mark or feat hidden after it was taken: the player\'s sheet offers the slot as before, by no hidden ID (C14-4-R3)', async () => {
    const { reach, take, run, castBody, option, read, hide, owner, stored, save } = await world();
    await reach(4);
    await take('Mark of Healing', [MARK]);
    const taken = await take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
    const [mark, potent] = [await option('feat', 'Mark of Healing'), await option('feat', POTENT)];
    for (const [hidden, shown] of [[mark, true], [potent, false]] as const) {
      await hide(hidden.id);
      const seen = await read(owner.token);
      expect([slotState(seen), slot(seen)!.slotFor]).toEqual([slotState(taken), slot(taken)!.slotFor]);
      expect(calculatePcSheet(seen.entity, seen.build, seen.play, seen.inventory.items).pools).toEqual(seen.calculated.pools);
      expect(seen.build.features.find(entry => entry.name === POTENT)!.source.catalogId).toBe(shown ? potent.id : undefined);
      expect(seen.build.features.flatMap(entry => entry.source.applied ?? []).filter(entry => entry.startsWith('effect.featSpellSlot='))).toEqual([]);
      const before = await stored();
      await save({ expectedRevision: seen.revisions.build, build: seen.build }, owner.token).expect(200);
      expect((await stored())!.build).toEqual(before!.build);
    }
    expect(slot(await run(castBody(await read(owner.token), 'Mark of Healing', 'Cure Wounds')))!.current).toBe(0);
  });

  test('a mark taken after the feat is paid for at once, and takes the table of the one that went but not a spell the player wrote (C14-4-R2)', async () => {
    const { reach, take, drop, run, castBody, option, read, save, unchanged, createSpell } = await world();
    await reach(4);
    await take('Mark of Healing', [MARK]);
    await take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
    const lost = await drop('Mark of Healing');
    // Without another mark the table stays.
    expect(spellsOf(lost, POTENT).map(spell => spell.name)).toEqual(TABLE);
    await save({ expectedRevision: lost.revisions.build, build: { ...lost.build, spellSources: lost.build.spellSources.map(source =>
      source.origin.name === POTENT ? { ...source, spells: [...source.spells, { id: 'written', name: 'Healing Word', level: 1, availability: 'alwaysPrepared' }] } : source) } }).expect(200);
    const mark = await option('feat', 'Aberrant Dragonmark');
    const picked = await Promise.all(([['Light', 0], ['Chaos Bolt', 1]] as const).map(async ([name, level]) => {
      const id = await createSpell(name, false, level, false, 'XPHB', ['Sorcerer']);
      return picks(mark.choices.find(choice => choice.kind === 'spell' && choice.filter.levels?.[0] === level)!.key, [String(id), name, { spellId: id }]);
    }));
    let sheet = await take('Aberrant Dragonmark', picked);
    const bolt = spellsOf(sheet, 'Aberrant Dragonmark').find(spell => spell.name === 'Chaos Bolt')!;
    expect(slot(sheet)!.slotFor).toContain(bolt.id);
    expect(spellsOf(sheet, POTENT).map(spell => spell.id)).toEqual(['written']);
    expect(slot(sheet)!.slotFor).toEqual(spellsOf(sheet, 'Aberrant Dragonmark').map(spell => spell.id));
    const { before, after } = await unchanged();
    expect(after.build).toEqual(before.build);
    sheet = after;

    const feature = sheet.build.features.find(entry => entry.name === POTENT)!;
    const potent = await option('feat', POTENT);
    const shown = refreshPcOrigin(sheet.build, `feature:${feature.id}`, potent, undefined, new Map([[mark.id, mark]]))!;
    await run({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } });
    sheet = await read();
    expect(sheet.build.spellSources).toEqual(shown.spellSources);
    expect([spellsOf(sheet, POTENT).map(spell => spell.id), slot(sheet)!.slotFor]).toEqual([['written'], spellsOf(sheet, 'Aberrant Dragonmark').map(spell => spell.id)]);
    expect(slot(await run(castBody(sheet, 'Aberrant Dragonmark', 'Chaos Bolt')))!.current).toBe(0);
  });

  // EFA: Mark of Making adds these to a class list. The campaign has all but the last.
  const MAKING: [string, number][] = [['Identify', 1], ["Tenser's Floating Disk", 1], ['Continual Flame', 2], ['Spiritual Weapon', 2], ['Conjure Barrage', 3],
    ['Elemental Weapon', 3], ['Fabricate', 4], ['Stone Shape', 4], ['Creation', 5]];
  const FOUND = MAKING.slice(0, -1).map(([name]) => name);
  async function making(made: Awaited<ReturnType<typeof world>>) {
    for (const [name, level] of MAKING.slice(0, -1)) await made.createSpell(name, false, level, false, 'XPHB');
    await made.createSpell('Mending', false, 0, false, 'XPHB');
    await made.createSpell('Magic Weapon', false, 2, false, 'XPHB');
    await made.reach(4);
    await made.take('Mark of Healing', [MARK]);
    return made.take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
  }
  /** The new mark in place of the old one in one save, as its level or Origin sends it. */
  async function replacing(made: Awaited<ReturnType<typeof world>>, sheet: PcSheet) {
    const mark = await made.option('feat', 'Mark of Making');
    const selections = [picks('spellcasting-ability', ['int', 'Intelligence'])];
    const without = withoutFeature(sheet.build, sheet.build.features.find(entry => entry.name === 'Mark of Healing')!.id);
    const lines = resolveAcquirePlan(mark, { build: without, entity: sheet.entity, characterLevel: 4, selections }).lines;
    return { mark, build: without, acquire: [{ optionId: mark.id, selections, keys: lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key) }] };
  }

  test('a mark replaced in one save brings its own table, always prepared with its ability, and takes the old one', async () => {
    const made = await world();
    const sheet = await making(made);
    expect(spellsOf(sheet, POTENT).map(spell => spell.name)).toEqual(TABLE);
    const { build, acquire } = await replacing(made, sheet);
    const after = await made.saved(acquire, { build });
    const table = spellsOf(after, POTENT);
    expect(table.map(spell => spell.name)).toEqual(FOUND);
    expect(table.every(spell => spell.prepared && spell.availability === 'alwaysPrepared' && spell.ability === 'int')).toBe(true);
    expect(slot(after)!.slotFor).toEqual(expect.arrayContaining(table.map(spell => spell.id)));
    // A spell the campaign does not have is left out, and no response says so by a mark.
    const potent = (from: PcSheet) => from.build.features.find(entry => entry.name === POTENT)!.source.applied ?? [];
    expect((await made.stored())!.build.features.find(entry => entry.name === POTENT)!.source.applied?.filter(mark => mark.startsWith('unavailable.'))).toHaveLength(1);
    for (const token of [made.gm.token, made.owner.token]) expect(potent(await made.read(token)).filter(mark => mark.startsWith('unavailable.'))).toEqual([]);
    const { before, after: again } = await made.unchanged();
    expect(again.build).toEqual(before.build);
    await made.run(made.castBody(again, POTENT, 'Identify'));
  });

  test('a mark dropped first and another taken in a later save brings the new table, and one the player deleted from stays so with the same mark', async () => {
    const made = await world();
    const sheet = await making(made);
    // One table spell deleted by hand, then the mark away and back: nothing is added again.
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, spellSources: sheet.build.spellSources.map(source =>
      ({ ...source, spells: source.spells.filter(spell => spell.name !== 'Healing Word') })) } }).expect(200);
    await made.drop('Mark of Healing');
    const same = await made.take('Mark of Healing', [MARK]);
    expect(spellsOf(same, POTENT).map(spell => spell.name)).toEqual(TABLE.filter(name => name !== 'Healing Word'));
    await made.drop('Mark of Healing');
    const other = await made.take('Mark of Making', [picks('spellcasting-ability', ['int', 'Intelligence'])]);
    expect(spellsOf(other, POTENT).map(spell => [spell.name, spell.ability])).toEqual(FOUND.map(name => [name, 'int']));
  });

  test('Aberrant Dragonmark gets the slot for its spell and no list', async () => {
    const { reach, take, run, rest, castBody, option, read, createSpell } = await world();
    await reach(4);
    const mark = await option('feat', 'Aberrant Dragonmark');
    const picked = await Promise.all(([['Light', 0], ['Chaos Bolt', 1]] as const).map(async ([name, level]) => {
      const key = mark.choices.find(choice => choice.kind === 'spell' && choice.filter.levels?.[0] === level)!.key;
      const id = await createSpell(name, false, level, false, 'XPHB', ['Sorcerer']);
      return picks(key, [String(id), name, { spellId: id }]);
    }));
    await take('Aberrant Dragonmark', picked);
    let sheet = await take(POTENT, [picks('dragonmark-ability', ['con', 'Constitution'])]);
    expect(slotState(sheet)).toEqual(['Potent Dragonmark slot (level 2)', 2, 1, 1]);
    expect(spellsOf(sheet, POTENT)).toEqual([]);
    sheet = await run(castBody(sheet, 'Aberrant Dragonmark', 'Chaos Bolt'));
    expect(slot(sheet)!.current).toBe(0);
    sheet = await rest(sheet, 'short');
    expect(slot(sheet)!.current).toBe(1);
    expect((await read()).entity.abilityScores.con).toBe(13);
  });

  test('a character without Spellcasting gets the slot and the own spells, the level 3 one too when it arrives, and no table', async () => {
    const made = await world();
    const { reach, take, run, castBody, option, read, asks, saved, fighter } = made;
    // Taken early, as a GM may: the mark's second spell arrives after the feat.
    await reach(2, fighter);
    await take('Mark of Healing', [MARK]);
    let sheet = await take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
    expect(slotState(sheet)).toEqual(['Potent Dragonmark slot (level 1)', 1, 1, 1]);
    expect(spellsOf(sheet, POTENT)).toEqual([]);
    sheet = await reach(3, fighter);
    const feature = sheet.build.features.find(entry => entry.name === 'Mark of Healing')!;
    sheet = await saved([asks(await read(), await option('feat', 'Mark of Healing'), feature.choices, feature.id)]);
    expect(spellsOf(sheet, 'Mark of Healing').map(spell => spell.name)).toEqual(['Cure Wounds', 'Lesser Restoration']);
    expect(slot(sheet)!.slotLevel).toBe(2);
    sheet = await run(castBody(sheet, 'Mark of Healing', 'Lesser Restoration'));
    expect(slot(sheet)!.current).toBe(0);
  });

  test('a character who holds the feat from before the import gets the counter and the table with Update and Also add', async () => {
    const made = await world({ 'feat:potent dragonmark|efa': { metadata: {} } });
    const { reach, take, run, castBody, option, read, reimport } = made;
    await reach(4);
    await take('Mark of Healing', [MARK]);
    let sheet = await take(POTENT, [picks('dragonmark-ability', ['wis', 'Wisdom'])]);
    expect([slot(sheet), spellsOf(sheet, POTENT)]).toEqual([undefined, []]);
    await reimport();
    const [potent, mark] = [await option('feat', POTENT), await option('feat', 'Mark of Healing')];
    const feature = sheet.build.features.find(entry => entry.name === POTENT)!;
    const keys = resolveAcquirePlan(potent, { build: sheet.build, entity: sheet.entity, characterLevel: 4, featureId: feature.id,
      options: new Map([[mark.id, mark]]) }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked && line.apply.kind !== 'feature').map(line => line.key);
    await run({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, keys, expected: { build: sheet.revisions.build } });
    sheet = await read();
    expect(spellsOf(sheet, POTENT).map(spell => [spell.name, spell.ability])).toEqual(TABLE.map(name => [name, 'wis']));
    expect(slotState(sheet)).toEqual(['Potent Dragonmark slot (level 2)', 2, 1, 1]);
    // A later Update reads the feat alone: the table, its ability and what the slot pays for stay as they are.
    const held = sheet;
    await run({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } });
    sheet = await read();
    expect(spellsOf(sheet, POTENT)).toEqual(spellsOf(held, POTENT));
    expect(slot(sheet)!.slotFor).toEqual(slot(held)!.slotFor);
    expect(slot(sheet)!.slotFor).toHaveLength(TABLE.length + 2);
    sheet = await run(castBody(sheet, 'Mark of Healing', 'Cure Wounds'));
    expect(slot(sheet)!.current).toBe(0);
  });
});
