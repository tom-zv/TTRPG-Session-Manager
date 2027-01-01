import { existsSync } from 'node:fs';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcDruidLand } from 'shared/DTO/pcSheets/druid.js';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { dnd5ePool } from 'src/db.js';
import { ID, previewClassRules } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld, picks } from '../../support/pinnedPcCatalog.js';

async function world(book: 'XPHB' | 'WoW', base: 'XPHB' | 'WoW', level = 10) {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB', 'Land|XPHB'], ['druid', 'WoW', 'Land|WoW']) });
  const detail = async (key: string) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT id FROM dnd5e.pc_catalog_options WHERE import_key = ?', [key.toLowerCase()]);
    return app.detail(rows[0].id as number);
  };
  const druid = await detail(`class:druid|${book}`);
  const land = await detail(`subclass:land|druid|${base}|${base}`);
  for (const [name, rank] of [['Burning Hands', 1], ['Fireball', 3], ['Fog Cloud', 1], ['Ray of Frost', 0], ['Sleet Storm', 3],
    ['Cone of Cold', 5], ['Lightning Bolt', 3], ['Web', 2], ['Hold Person', 2]] as const) {
    await app.createSpell(name, name === 'Hold Person', rank, false, 'XPHB', ['Druid']);
  }
  const sheet = await app.read();
  const body = app.levelTo(sheet, druid, level);
  body.build.classes[0].origin = pcBuildOrigin(druid);
  body.build.classes[0].subclass = pcBuildOrigin(land);
  const select = picks('branch.spell-package', ['spells-named-arid-land', 'Arid Land']);
  const request = app.asks({ ...sheet, build: previewClassRules(body.build, druid) }, land, [select]);
  await app.save({ ...body, acquire: [...body.acquire, request] }).expect(200);
  const rest = (before: PcSheet, druidLand: PcDruidLand) =>
    app.command({ kind: 'rest', expected: before.revisions, rest: { kind: 'long', completed: true, druidLand } });
  const switchLand = async (before: PcSheet, name: PcDruidLand) => {
    const result = await rest(before, name);
    if (result.status !== 200) throw new Error(JSON.stringify(result.body.details ?? result.body));
    return app.read();
  };
  return { ...app, druid, land, rest, switchLand };
}

const spells = (sheet: PcSheet) => sheet.calculated.spells.filter(spell => spell.druidGrant === 'circle').map(spell => spell.name).sort();
const ward = (sheet: PcSheet) => sheet.calculated.defenses.resist.map(entry => entry.value);

describe.skipIf(!existsSync(pinnedData))('Circle of the Land on a completed Long Rest', () => {
  test.each([['XPHB', 'XPHB'], ['WoW', 'WoW'], ['WoW', 'XPHB']] as const)(
    '%s changes its %s land, replacing only the linked grants and resistance', async (book, base) => {
      const app = await world(book, base);
      let sheet = await app.read();
      expect(spells(sheet)).toEqual(['Burning Hands', 'Fireball']);
      expect(ward(sheet)).toEqual(['fire']);
      const source = sheet.build.spellSources.find(row => row.classId === ID)!;
      source.spells.push({ id: 'other-fog' as typeof source.spells[number]['id'], name: 'Fog Cloud', level: 1, availability: 'preparable' });
      await app.save({ build: sheet.build, expectedRevision: sheet.revisions.build }).expect(200);
      await app.command({ kind: 'setPrepared', sourceId: source.id, spellId: 'other-fog', prepared: true, expected: (await app.read()).revisions }).expect(200);
      const before = await app.read();
      sheet = await app.switchLand(before, 'Polar');
      expect(sheet.revisions.build).toBe(before.revisions.build + 1);
      expect(sheet.revisions.play).toBe(before.revisions.play + 1);
      expect(sheet.build.classes[0].subclass?.choices).toContainEqual(picks('branch.spell-package', ['spells-named-polar-land', 'Polar Land']));
      expect(spells(sheet)).toEqual(['Cone of Cold', 'Fog Cloud', 'Ray of Frost', 'Sleet Storm']);
      expect(ward(sheet)).toEqual(['cold']);
      expect(sheet.entity.resistances).toMatchObject([{ damageType: 'cold' }]);
      expect(sheet.calculated.spells.filter(spell => spell.name === 'Fog Cloud' && spell.prepared)).toHaveLength(2);
      await app.rest(before, 'Temperate').expect(409);
      sheet = await app.switchLand(sheet, 'Temperate');
      expect(spells(sheet)).toEqual(['Lightning Bolt']);
      expect(ward(sheet)).toEqual(['lightning']);
      expect(sheet.calculated.spells.filter(spell => spell.name === 'Fog Cloud')).toMatchObject([{ id: 'other-fog', prepared: true }]);
      sheet = await app.switchLand(sheet, 'Tropical');
      expect(spells(sheet)).toEqual(['Web']);
      expect(ward(sheet)).toEqual(['poison']);
      sheet = await app.switchLand(sheet, 'Arid');
      expect(spells(sheet)).toEqual(['Burning Hands', 'Fireball']);
      expect(ward(sheet)).toEqual(['fire']);
      const back = await app.undo(3, [app.druid, app.land]);
      expect(spells(back)).toEqual([]);
      expect(ward(back)).toEqual([]);
      await app.rest(back, 'Arid').expect(409);
    });

  test('rejects an unavailable land without completing the rest or disclosing hidden spells', async () => {
    const app = await world('XPHB', 'XPHB', 3);
    const sheet = await app.read();
    const spell = sheet.calculated.spells.find(row => row.name === 'Burning Hands')!;
    await app.command({ kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, payment: { kind: 'slot', poolId: 'slot:1' }, expected: sheet.revisions }).expect(200);
    const spent = await app.read();
    await app.hide(app.land.id);
    await app.rest(spent, 'Polar').expect(400);
    expect((await app.read()).revisions).toEqual(spent.revisions);
    expect((await app.read()).play.spent).toEqual(spent.play.spent);
    await app.hide(app.land.id, false);
    await app.command({ kind: 'rest', expected: spent.revisions, rest: { kind: 'long', completed: false, druidLand: 'Polar' } }).expect(400);
    const polar = await app.switchLand(spent, 'Polar');
    expect(spells(polar)).toEqual(['Fog Cloud', 'Ray of Frost']);
    expect(ward(polar)).toEqual([]);
    expect(polar.play.spent).toEqual({});
  });
});
