import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcSheet, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { calculatePcSheet } from 'shared/domain/encounters/dnd5e/pcSheet.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedData, pinnedWorld, picks } from '../../support/pinnedPcCatalog.js';

// Genie Magic (FRHoF p39) through the real import, the save, Update and the cast, with the pinned feat and the pinned
// XPHB Sorcerer list (CATALOG_CACHE, or server/.cache/5etools). Skipped without them.

const readData = <T>(file: string) => JSON.parse(readFileSync(join(pinnedData, file), 'utf8')) as T;

/** Every level 1 spell of the XPHB Sorcerer list with a casting time of an action, by the pinned records. */
function sorcererActionSpells(): string[] {
  const classes = readData<{ xphb: Record<string, { class?: { XPHB?: Record<string, unknown> } }> }>('generated/gendata-spell-source-lookup.json').xphb;
  return readData<{ spell: { name: string; level: number; time: { unit: string }[] }[] }>('spells/spells-xphb.json').spell
    .filter(spell => spell.level === 1 && spell.time[0].unit === 'action' && classes[spell.name.toLowerCase()]?.class?.XPHB?.Sorcerer !== undefined)
    .map(spell => spell.name).sort();
}

const feat = () => readData<{ feat: { name: string; source: string }[] }>('feats.json').feat.filter(entry => entry.name === 'Genie Magic');

const RITUALS = ['Comprehend Languages', 'Detect Magic'];

async function world(earlier = false) {
  const made = await pinnedWorld({ feats: feat() }, earlier ? { 'feat:genie magic|frhof': {
    // The row as an import before the list gave it.
    metadata: { resources: [{ key: 'wish-magic', label: 'Wish Magic', capacity: { kind: 'fixed', amount: 1 }, recovery: [{ on: 'long', kind: 'all' }] }] },
  } } : undefined);
  let witchBolt = 0;
  for (const name of sorcererActionSpells()) {
    const id = await made.createSpell(name, name === 'Witch Bolt', 1, RITUALS.includes(name), 'XPHB', ['Sorcerer']);
    if (name === 'Witch Bolt') witchBolt = id;
  }
  /** Shows the hidden spell to the campaign's players. */
  const show = () => asToken(made.http.put(`/api/dnd5e/spells/${witchBolt}/visibility?campaignId=${made.campaign.id}`), made.gm.token).send({ scope: 'campaign', hidden: false }).expect(200);
  const option = () => made.option('feat', 'Genie Magic');
  const take = async () => {
    const sheet = await made.read();
    const target = await option();
    return made.saved([made.asks(sheet, target, [picks('ability-1', ['cha', 'Charisma'])])]);
  };
  const names = (sheet: PcSheet) => sheet.calculated.spells.map(spell => spell.name).sort();
  const spell = (sheet: PcSheet, name: string) => sheet.calculated.spells.find(entry => entry.name === name)!;
  const pool = (sheet: PcSheet) => sheet.calculated.pools.find(entry => entry.label === 'Wish Magic')!;
  const cast = async (name: string, kind: 'freeUse' | 'slot' = 'freeUse') => {
    const sheet = await made.read();
    const { sourceId, id, freeUsePoolId } = spell(sheet, name);
    return made.command({ kind: 'cast', sourceId, spellId: id, payment: { kind, poolId: freeUsePoolId! }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
  };
  return { ...made, take, option, names, spell, pool, cast, show };
}

describe.skipIf(!existsSync(pinnedData))('Genie Magic lists its spells', () => {
  const EXPECTED = ['Burning Hands', 'Charm Person', 'Chromatic Orb', 'Color Spray', 'Comprehend Languages', 'Detect Magic', 'Disguise Self', 'False Life',
    'Fog Cloud', 'Grease', 'Ice Knife', 'Mage Armor', 'Magic Missile', 'Ray of Sickness', 'Silent Image', 'Sleep', 'Thunderwave', 'Witch Bolt'];

  test('the 18 names are the pinned Sorcerer list\'s', async () => {
    expect(sorcererActionSpells()).toEqual(EXPECTED);
    const made = await pinnedWorld({ feats: feat() });
    const { metadata } = await made.option('feat', 'Genie Magic');
    expect(metadata.spellSuggestions!.map(entry => [entry.name.toLowerCase(), entry.source])).toEqual(EXPECTED.map(name => [name.toLowerCase(), 'xphb']));
  });

  test('each is cast with the one use, at the feat\'s level, never from a slot; a removed line stays away', async () => {
    const made = await world();
    const taken = await made.take();
    // The hidden spell is left out and not named to the player.
    expect(made.names(taken)).toEqual(EXPECTED.slice(0, -1));
    expect(JSON.stringify(await made.read(made.owner.token))).not.toContain('Witch Bolt');
    const { id } = await made.option();
    const listed = async (token: string) => (await made.detail(id, token)).metadata.spellSuggestions!.length;
    expect([await listed(made.owner.token), await listed(made.gm.token)]).toEqual([17, 18]);
    expect([made.pool(taken).capacity, taken.calculated.pools.length]).toEqual([1, 1]);
    const grease = made.spell(taken, 'Grease');
    expect([grease.freeUsePoolId, grease.castLevel, grease.prepared, grease.ability, grease.dc]).toEqual([made.pool(taken).id, 1, true, 'cha', 10]);
    expect(taken.calculated.spellPreparation.map(entry => entry.count)).toEqual([0]);
    expect((await made.cast('Grease', 'slot')).status).not.toBe(200);
    expect((await made.cast('Grease')).status).toBe(200);
    const spent = await made.read();
    expect(made.pool(spent).current).toBe(0);
    expect((await made.cast('Sleep')).status).not.toBe(200);

    const source = spent.build.spellSources[0];
    await made.save({ expectedRevision: spent.revisions.build, build: { ...spent.build, spellSources: [{ ...source, spells: source.spells.filter(entry => entry.name !== 'Sleep') }] } }, made.owner.token).expect(200);
    const { after } = await made.unchanged();
    expect(made.names(after)).not.toContain('Sleep');
    expect(made.names(after)).toHaveLength(16);
  });

  test('a hidden spell left out of the list is offered by Update once shown, to the player and the GM', async () => {
    const made = await world();
    await made.take();
    const state = async (token: string) => {
      const sheet = await made.read(token);
      return sheet.catalogStates?.[`feature:${sheet.build.features.find(entry => entry.name === 'Genie Magic')!.id}`];
    };
    for (const token of [made.owner.token, made.gm.token]) expect(await state(token)).toBe('current');
    await made.show();
    for (const token of [made.owner.token, made.gm.token]) expect(await state(token)).toBe('changed');
    const sheet = await made.read();
    const feature = sheet.build.features.find(entry => entry.name === 'Genie Magic')!;
    const { keys } = made.asks(sheet, await made.option(), feature.choices, feature.id);
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, keys, expected: { build: sheet.revisions.build } }).expect(200);
    expect(made.names(await made.read())).toEqual(EXPECTED);
    expect(await state(made.owner.token)).toBe('current');
  });

  test('hidden after it was taken, the player\'s sheet still offers the use the server accepts, and names nothing hidden (C6c-8-R3)', async () => {
    const made = await world();
    const taken = await made.take();
    const { id } = await made.option();
    await made.hide(id);
    const seen = await made.read(made.owner.token);
    expect(JSON.stringify(seen)).not.toContain(`"catalogId":${id}`);
    const paid = (sheet: PcSheet) => { const { freeUsePoolId, castLevel, withSlot, prepared } = made.spell(sheet, 'Grease'); return { freeUsePoolId, castLevel, withSlot, prepared }; };
    expect(paid(seen)).toEqual(paid(taken));
    // What the client works out itself from the sheet it was given.
    expect(calculatePcSheet(seen.entity, seen.build, seen.play, seen.inventory.items).spells).toEqual(seen.calculated.spells);
    // Sent back unchanged, the stored owner keeps its own marks.
    const stored = await made.stored();
    await made.save({ expectedRevision: seen.revisions.build, build: seen.build }, made.owner.token).expect(200);
    expect((await made.stored())!.build).toEqual(stored!.build);
    expect((await made.cast('Grease')).status).toBe(200);
  });

  test('the feat\'s copy has no Ritual casting, a Wizard\'s own copy keeps it', async () => {
    const made = await world();
    const taken = await made.take();
    const build = { ...taken.build,
      startingClassId: ID,
      classes: [{ id: ID, origin: { name: 'Wizard' }, level: 1, hitDie: 6 as const, rulesClass: 'wizard' as const }],
      levels: [{ level: 1, classId: ID, spells: [] }],
      spellSources: [...taken.build.spellSources, { id: 'book' as const, classId: ID, origin: { name: 'Wizard' }, ritualFromSpellbook: true,
        spells: [{ id: 'own-detect' as const, name: 'Detect Magic', level: 1, ritual: true, availability: 'preparable' as const, inSpellbook: true }] }],
    };
    const stored = await made.save({ expectedRevision: taken.revisions.build, build }, made.gm.token);
    expect([stored.status, stored.body.details]).toEqual([200, undefined]);
    const ritual = async (sourceId: string, spellId: string) => {
      const sheet = await made.read();
      return made.command({ kind: 'cast', sourceId: sourceId as PcSpellSourceId, spellId: spellId as PcSpellId, payment: { kind: 'ritual' },
        expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
    };
    expect((await made.cast('Grease')).status).toBe(200);
    const spent = await made.read();
    for (const name of RITUALS) {
      const copy = spent.calculated.spells.find(entry => entry.name === name && entry.sourceId !== 'book')!;
      expect([copy.ritual, (await ritual(copy.sourceId, copy.id)).status]).toEqual([false, 409]);
    }
    expect((await ritual('book', 'own-detect')).status).toBe(200);
    // Nothing stored changes: the calculation alone leaves the Ritual out.
    expect((await made.read()).build.spellSources[0].spells.find(entry => entry.name === 'Detect Magic')!.ritual).toBe(true);
  });

  test('a held feat gets the lines with Update, keeps its spent use, and nothing before', async () => {
    const made = await world(true);
    const held = await made.take();
    expect(made.names(held)).toEqual([]);
    await made.command({ kind: 'spendPool', poolId: made.pool(held).id, amount: 1, expected: { build: held.revisions.build, play: held.revisions.play } }).expect(200);

    await made.load({ feats: feat() });
    const before = await made.read();
    const feature = before.build.features.find(entry => entry.name === 'Genie Magic')!;
    expect([made.names(before), before.catalogStates?.[`feature:${feature.id}`]]).toEqual([[], 'changed']);
    const target = await made.option();
    const { keys } = made.asks(before, target, feature.choices, feature.id);
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, keys, expected: { build: before.revisions.build } }).expect(200);
    const updated = await made.read();
    expect(made.names(updated)).toEqual(EXPECTED.slice(0, -1));
    expect([made.pool(updated).current, made.pool(updated).id, updated.calculated.pools.length]).toEqual([0, made.pool(held).id, 1]);
    expect(made.spell(updated, 'Grease').freeUsePoolId).toBe(made.pool(held).id);
  });

  test('Undo of the level that gave the feat takes the lines, the mark and the counter', async () => {
    const made = await world();
    const caster = (await made.runeguard()).option;
    await made.save(made.levelTo(await made.read(), caster, 4)).expect(200);
    const [sheet, target] = [await made.read(), await made.option()];
    const selections = [picks('ability-1', ['cha', 'Charisma'])];
    const { keys } = made.asks(sheet, target, selections);
    const taken = await made.saved([{ optionId: target.id, classId: ID, classLevel: 4, selections, keys }]);
    const marked = (read: PcSheet) => read.build.features.flatMap(entry => entry.source.applied ?? []).filter(mark => mark.startsWith('effect.spellUse='));
    expect([made.names(taken), marked(taken), made.pool(taken).capacity]).toEqual([EXPECTED.slice(0, -1), ['effect.spellUse=wish-magic:1,11,17'], 1]);

    const undone = await made.undo(4, [caster, target]);
    expect([made.names(undone), marked(undone), made.pool(undone)]).toEqual([[], [], undefined]);
    expect(undone.build.features.map(entry => entry.name)).not.toContain('Genie Magic');
  });
});
