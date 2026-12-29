import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import type { FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

type Book = 'PHB' | 'XPHB';
async function printing(name: string, book: Book) {
  const raw = JSON.parse(readFileSync(join(pinnedData, `spells/spells-${book.toLowerCase()}.json`), 'utf8')) as { spell: FiveEToolsSpell[] };
  const { results } = await import5eToolsSpells(raw.spell.filter(spell => spell.name === name));
  expect(results).toMatchObject([{ status: 'inserted', source: book }]);
  return results[0].spellId!;
}

async function world(book: Book | 'WoW' = 'XPHB', choice = 'Spores|TCE') {
  const name = ['Spores|TCE', 'Wildfire|TCE'].includes(choice) ? 'druid' : 'paladin';
  const base = book === 'WoW' ? 'XPHB' : book;
  // The revised subclasses are _copy records. Include the original that owns the fixed spell definitions.
  const app = await pinnedWorld({ classFile: pinnedClasses([name, 'PHB', choice], [name, 'XPHB', choice], [name, 'WoW']) });
  const detail = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key.toLowerCase()]);
    return app.detail(rows[0].id as number);
  };
  const parent = await detail(`class:${name}|${book}`);
  const [shortName, source] = choice.split('|');
  const option = await detail(`subclass:${shortName}|${name}|${base}|${source}`);
  const draft = async (level: number) => {
    const sheet = await app.read();
    const next = app.levelTo(sheet, parent, level);
    next.build.classes[0].origin = sheet.build.classes[0]?.origin ?? pcBuildOrigin(parent);
    if (level >= 3) next.build.classes[0].subclass = sheet.build.classes[0]?.subclass ?? pcBuildOrigin(option);
    const fall = choice === 'Oathbreaker|DMG' && level >= 3 && !sheet.build.classes[0]?.subclass;
    if (fall) next.build.story = { ...next.build.story, alignment: 'Neutral Evil' };
    const projected = await app.detail(option.id, app.owner.token);
    const { lines } = resolveAcquirePlan(projected, { build: next.build, classId: ID, characterLevel: level });
    // A GM can see the unredacted option, but the player's campaign determines what they can receive.
    return { labels: lines.filter(line => line.kind === 'spell').map(line => line.label),
      body: { ...next, ...(fall && { paladinOath: { kind: 'fall', approved: true } }), acquire: level < 3 ? next.acquire : [...next.acquire, app.asks({ ...sheet, build: next.build }, option)] } };
  };
  const level = async (n = 3) => {
    const response = await app.save((await draft(n)).body);
    if (response.status !== 200) throw new Error(JSON.stringify(response.body.details ?? response.body));
    return app.read();
  };
  const hidden = (id: number, hide = true) => asToken(app.http.put(`/api/dnd5e/spells/${id}/visibility?campaignId=${app.campaign.id}`), app.gm.token)
    .send({ scope: 'campaign', hidden: hide }).expect(200);
  return { ...app, draft, level, hidden, back: () => app.undo(3, [parent, option]) };
}

const spells = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells);

describe.skipIf(!existsSync(pinnedData))('the fixed spells of older circles and oaths on revised classes', () => {
  test.each([
    ['XPHB', 'Spores|TCE', 'Chill Touch'], ['WoW', 'Wildfire|TCE', 'Burning Hands'],
    ['XPHB', 'Crown|SCAG', 'Command'], ['WoW', 'Crown|SCAG', 'Command'],
    ['XPHB', 'Conquest|XGE', 'Command'], ['XPHB', 'Redemption|XGE', 'Sleep'],
    ['XPHB', 'Watchers|TCE', 'Detect Magic'], ['XPHB', 'Oathbreaker|DMG', 'Inflict Wounds'],
    ['WoW', 'Redemption|XGE', 'Sleep'], ['WoW', 'Watchers|TCE', 'Detect Magic'], ['WoW', 'Oathbreaker|DMG', 'Inflict Wounds'],
  ] as const)('%s with %s uses the revised %s through acquisition, Undo and re-level', async (book, choice, name) => {
    const app = await world(book, choice);
    await printing(name, 'PHB');
    const id = await printing(name, 'XPHB');
    await app.level(2);
    expect((await app.draft(3)).labels).toContain(`${name.toLowerCase()} · XPHB`);
    const learned = await app.level();
    expect(spells(learned)).toMatchObject([{ name, source: 'XPHB', spellId: id }]);
    if (name !== 'Chill Touch') {
      const { sourceId, id: spellId } = learned.calculated.spells.find(row => row.name === name)!;
      await app.command({ kind: 'cast', sourceId, spellId, payment: { kind: 'slot', poolId: 'slot:1' }, expected: learned.revisions }).expect(200);
    }
    expect((await app.read()).calculated.pools.find(pool => pool.id === 'slot:1')?.spent).toBe(name === 'Chill Touch' ? 0 : 1);
    expect(spells(await app.back())).toHaveLength(0);
    expect(spells(await app.level())).toMatchObject([{ spellId: id }]);
  });

  test('a 2014 Druid takes the original cantrip', async () => {
    const app = await world('PHB');
    const original = await printing('Chill Touch', 'PHB');
    await printing('Chill Touch', 'XPHB');
    expect((await app.draft(3)).labels).toEqual(['chill touch']);
    expect(spells(await app.level())).toMatchObject([{ spellId: original, source: 'PHB' }]);
  });

  test('the first grant, including its local ID, survives a later import of the new printing', async () => {
    const app = await world();
    const original = await printing('Chill Touch', 'PHB');
    const [held] = spells(await app.level());
    expect(held).toMatchObject({ spellId: original });
    const replacement = await printing('Chill Touch', 'XPHB');
    const revised = await printing('Animate Dead', 'XPHB');
    expect(spells(await app.level(5))).toMatchObject([held, { spellId: revised }]);
    expect(spells(await app.back())).toHaveLength(0);
    expect(spells(await app.level())).toMatchObject([{ spellId: replacement }]);
  });

  test('a hidden exact printing blocks the fallback while hiding only the revision leaves PHB available', async () => {
    const app = await world();
    await app.level(2);
    const old = await printing('Chill Touch', 'PHB');
    const revised = await printing('Chill Touch', 'XPHB');
    await app.hidden(old);
    expect((await app.draft(3)).labels).toEqual([]);
    const sheet = await app.level();
    expect(spells(sheet)).toEqual([]);
    expect(sheet.catalogStates?.[`subclass:${ID}`]).toBe('current');
    await app.hidden(old, false);
    expect((await app.read()).catalogStates?.[`subclass:${ID}`]).toBe('changed');
    await app.back();
    await app.hidden(revised);
    expect((await app.draft(3)).labels).toEqual(['chill touch']);
    expect(spells(await app.level())).toMatchObject([{ spellId: old }]);
  });

  test('a manual XPHB namesake is never the replacement or the fallback', async () => {
    const app = await world();
    await app.level(2);
    await app.createSpell('Chill Touch', false, 0, false, 'XPHB');
    expect((await app.draft(3)).labels).toEqual([]);
    expect(spells(await app.level())).toEqual([]);
    await app.back();
    const old = await printing('Chill Touch', 'PHB');
    expect(spells(await app.level())).toMatchObject([{ spellId: old }]);
  });
});

const rangerGrants = new Map([
  ['Gloom Stalker|XGE', ['Disguise Self', 'Rope Trick', 'Fear', 'Greater Invisibility', 'Seeming']],
  ['Horizon Walker|XGE', ['Protection from Evil and Good', 'Misty Step', 'Haste', 'Banishment', 'Teleportation Circle']],
  ['Monster Slayer|XGE', ['Protection from Evil and Good', 'Zone of Truth', 'Magic Circle', 'Banishment', 'Hold Monster']],
  ['Swarmkeeper|TCE', ['Mage Hand', 'Faerie Fire', 'Web', 'Gaseous Form', 'Arcane Eye', 'Insect Plague']],
  ['Drakewarden|FTD', ['Thaumaturgy']],
]);

test.skipIf(!existsSync(pinnedData)).each([true, false])(
  'Ranger and Hunter take the revised spells of older subclasses (default sources %s)', async defaultSources => {
    const app = await pinnedWorld({ defaultSources, classFile: pinnedClasses(
      ['ranger', 'PHB', ...rangerGrants.keys()], ['ranger', 'XPHB', ...rangerGrants.keys()], ['hunter', 'WoW'],
    ) });
    const names = new Set([...rangerGrants.values()].flat());
    for (const book of defaultSources ? ['xphb'] : ['phb', 'xphb']) {
      const raw = JSON.parse(readFileSync(join(pinnedData, 'spells/spells-' + book + '.json'), 'utf8')) as { spell: FiveEToolsSpell[] };
      const { results } = await import5eToolsSpells(raw.spell.filter(spell => names.has(spell.name)));
      expect(results.filter(row => row.status === 'inserted')).toHaveLength(names.size);
    }
    const options = await app.previewOptions();
    const empty = await app.read();
    for (const name of ['Ranger', 'Hunter']) {
      const klass = options.find(row => row.kind === 'class' && row.name === name && row.source !== 'PHB')!;
      for (const [key, expected] of rangerGrants) {
        const option = options.find(row => row.kind === 'subclass' && row.parent?.source === 'XPHB' && row.name + '|' + row.source === key)!;
        const projected = await app.detail(option.id, app.owner.token);
        const start = app.levelTo(empty, klass, 2);
        const lower = await app.saved(start.acquire, { build: start.build });
        const { build, acquire } = app.levelTo(lower, klass, 17);
        build.classes[0].subclass = pcBuildOrigin(option);
        const learned = await app.saved([...acquire, app.asks({ ...lower, build }, projected)], { build });
        expect(spells(learned).map(row => row.name + '|' + row.source).sort(), name + '/' + key)
          .toEqual(expected.map(spell => spell + '|XPHB').sort());
        await app.saved([], { build: empty.build });
      }
    }
  }, 60_000,
);
