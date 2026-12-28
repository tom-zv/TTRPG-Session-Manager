import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcLevelRecord, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildSpellListLookup, type FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { startFormCombat } from '../../support/checkLiveForm.js';
import { damage, encounterRequest } from '../../fixtures/encounters.js';
import { emitWithAck } from '../../support/socket.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function warcraft() {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB'], ['druid', 'WoW']) });
  const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', ['class:druid|wow']);
  const druid = await app.detail(rows[0].id as number);
  type Printing = FiveEToolsSpell & { name: string; level: number; source: string };
  const imported = ['wow', 'xphb'].flatMap(book => {
    const raw = JSON.parse(readFileSync(join(pinnedData, `spells/spells-${book}.json`), 'utf8')) as { spell: Printing[] };
    return raw.spell.filter(spell => book === 'xphb' ? spell.name === 'Speak with Animals'
      : ['Wrath', 'Moonfire', 'Regrowth', 'Starfall', 'Tranquility', 'Tree of Life'].includes(spell.name));
  });
  const listLookup = buildSpellListLookup(JSON.parse(readFileSync(join(pinnedData, 'generated/gendata-spell-source-lookup.json'), 'utf8')));
  const { results } = await import5eToolsSpells(imported, { listLookup });
  expect(results).toHaveLength(7);
  const body = app.levelTo(await app.read(), druid, 17);
  body.build.classes[0].origin = pcBuildOrigin(druid);
  const sourceId = 'druid' as PcSpellSourceId;
  const level: PcLevelRecord = body.build.levels[16];
  const spells = imported.filter(spell => spell.source === 'WoW').map(({ name, source, level: rank }, index): PcSpell => {
    const spellId = results.find(row => row.name === name)?.spellId;
    if (!spellId) throw new Error(JSON.stringify(results));
    level.spells.push(spellId);
    return { id: `copy-${index}` as PcSpellId, spellId, level: rank, name, source, availability: rank ? 'preparable' : 'learned' };
  });
  body.build.spellSources.push({ id: sourceId, classId: ID, origin: { name: 'Druid', catalogId: druid.id }, ability: 'wis', spells });
  await app.saved(body.acquire, { build: body.build });
  for (const spell of spells) if (spell.level) {
    await app.command({ kind: 'setPrepared', sourceId, spellId: spell.id, prepared: true, expected: (await app.read()).revisions }).expect(200);
  }
  const cast = (sheet: PcSheet, name: string, rank: number, druidChoice?: number) => {
    const spell = sheet.calculated.spells.find(row => row.name === name)!;
    return app.command({ kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, expected: sheet.revisions, druidChoice,
      payment: rank === 0 ? { kind: 'atWill' } : { kind: 'slot', poolId: `slot:${rank}` } });
  };
  return { ...app, cast };
}

describe.skipIf(!existsSync(pinnedData))('World of Warcraft Druid spell choices', () => {
  test('the latest Wrath, Moonfire and Starfall use their own cast data and preserve Tranquility', async () => {
    const app = await warcraft();
    await app.cast(await app.read(), 'Tranquility', 6, 1).expect(200);
    const current = await app.read();
    await app.cast(current, 'Wrath', 0).expect(200);
    await app.cast(await app.read(), 'Moonfire', 4).expect(200);
    await app.cast(await app.read(), 'Starfall', 5).expect(200);
    const bound = await app.read();
    expect(bound.play.druid?.call).toEqual(current.play.druid?.call);
    expect(bound.play.druid?.strikes).toEqual({
      wrath: { attack: 9, dice: 4, damage: 0, range: 60 }, moonfire: { dc: 17, rank: 4 }, starfall: { dc: 17, level: 17 },
    });
    await app.command({ kind: 'druid', action: { kind: 'newTurn' }, expected: bound.revisions }).expect(200);
    const next = await app.read();
    expect(next.play.druid?.strikes?.wrath?.lastTurn).toBe(true);
    expect(next.play.druid?.strikes?.starfall).toBeUndefined();
    expect(next.play.druid?.strikes?.moonfire?.rank).toBe(4);
    await app.command({ kind: 'druid', action: { kind: 'finishStrike', spell: 'moonfire' }, expected: next.revisions }).expect(200);
    expect((await app.read()).play.druid?.strikes?.moonfire).toBeUndefined();
  });

  test('Regrowth restores only missing HP on the board and Undo restores the unused roll', async () => {
    const app = await warcraft();
    const { board, owner, version, correct, encounterId } = await startFormCombat(app);
    await board.send(damage(0, 7));
    await app.cast(await app.read(), 'Regrowth', 3, 1).expect(200);
    const active = await app.read();
    expect(active.play.druid?.call).toMatchObject({ kind: 'regrowth', choice: 1, rank: 3 });
    const command = { kind: 'druid' as const, expected: active.revisions, action: { kind: 'regrowth' as const, healing: 18 } };
    await app.command(command).expect(409);
    expect(await emitWithAck(owner.socket, 'encounter:request', encounterRequest([
      { type: 'useDruid', values: { targetId: 0, command } },
    ], { encounterId, baseVersion: await version() }))).toEqual({ success: true });
    const healed = await app.read();
    expect(healed.vitals.currentHp).toBe(active.vitals.maxHp);
    expect(healed.play.druid?.call).toMatchObject({ kind: 'regrowth', restored: 7, healedThisTurn: true });
    await correct();
    const back = await app.read();
    expect(back.play.druid?.call).toEqual(active.play.druid?.call);
    expect(back.vitals.currentHp).toBe(active.vitals.currentHp);
    expect(back.play.spent['slot:3']).toBe(1);
  });

  test('only choosing the caster grants the physical resistances, until concentration changes', async () => {
    const app = await warcraft();
    const defenses = async () => (await app.read()).calculated.defenses.resist.map(row => row.value);
    await app.cast(await app.read(), 'Tranquility', 6, 0).expect(200);
    expect(await defenses()).toEqual([]);
    await app.cast(await app.read(), 'Tranquility', 8, 1).expect(200);
    expect(await defenses()).toEqual(expect.arrayContaining(['bludgeoning', 'piercing', 'slashing']));
    const active = await app.read();
    expect(active.play.druid?.call?.rank).toBe(8);
    await app.cast(active, 'Regrowth', 3, 0).expect(200);
    expect(await defenses()).toEqual([]);
  });
});
