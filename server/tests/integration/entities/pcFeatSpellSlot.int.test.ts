import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcFeature, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

// Potent Dragonmark (EFA p. 45): the mark's table is always prepared, and one extra slot of half the level, rounded up,
// pays only for the mark's spells and comes back on a Short Rest. From the pinned records through the real saves and commands.

const file = join(pinnedData, 'feats.json');
const NAMES = ['Aberrant Dragonmark', 'Mark of Healing', 'Potent Dragonmark'];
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
