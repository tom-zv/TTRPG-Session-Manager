import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { guardianPool } from 'shared/domain/encounters/dnd5e/pcDruid/guardian.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { asToken } from '../../support/http.js';
import { reviewed } from '../../fixtures/lifecycle.js';
import { checkLiveForm } from '../../support/checkLiveForm.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';
import { pinnedDruidGear } from '../../support/pinnedDruidGear.js';

async function world(tier: string, level = 5) {
  const app = await pinnedWorld({ classFile: pinnedClasses(['rogue', 'XPHB']) });
  const gear = await pinnedDruidGear(row => row.name.startsWith('Hide of the Feral Guardian (') && row.source === 'EGW');
  expect(gear).toHaveLength(3);
  const hide = gear.find(row => row.name.endsWith(`(${tier})`))!;
  const monsters = ['xmm', 'egw'].flatMap(book => {
    const file = JSON.parse(readFileSync(join(pinnedData, 'bestiary', `bestiary-${book}.json`), 'utf8')) as { monster: { name: string }[] };
    return file.monster.filter(row => ['Giant Owl', 'Polar Bear', 'Guardian Wolf', 'Wolf'].includes(row.name));
  });
  const { results } = await import5eToolsEntities(monsters, {});
  const ids = new Map(results.map(({ entityId }, index) => [monsters[index].name, entityId!]));
  const rogue = await app.option('class', 'Rogue');
  const { build } = await app.read();
  const classId = 'rogue' as PcClassId;
  await app.save({ expectedRevision: 0, build: { ...build, startingClassId: classId,
    classes: [{ id: classId, origin: pcBuildOrigin(rogue), hitDie: 8, level }],
    training: { ...build.training, armor: ['Light'] },
    levels: Array.from({ length: level }, (_, i) => ({ level: i + 1, classId, spells: [] })),
  } }).expect(200);
  await app.replaceInventory([hide]);
  const ready = await app.read();
  const rowId = ready.inventory.items[0].rowId;
  expect(ready.druidBeasts).toBeUndefined();
  await app.command({ kind: 'attune', rowId, completedRest: true, prerequisiteMet: true, expected: ready.revisions }).expect(200);
  const before = await app.read();
  expect(before.build.training.armor).toContain('Light');
  const action = (sheet: PcSheet, name: string) => ({ kind: 'guardian' as const, rowId, beastId: ids.get(name)!, inventoryRevision: sheet.revisions.inventory });
  const cast = (sheet: PcSheet, name: string) => app.command({ kind: 'druid', action: action(sheet, name), expected: sheet.revisions });
  const pool = (sheet: PcSheet) => guardianPool(sheet.inventory.items[0], sheet.play);
  const rest = async (dawn: boolean) => {
    await app.command({ kind: 'rest', rest: { kind: 'long', completed: true, dawn }, expected: (await app.read()).revisions }).expect(200);
    return app.read();
  };
  return { ...app, hideArmor: hide, ids, rowId, before, action, cast, pool, rest };
}

describe.skipIf(!existsSync(pinnedData))('Hide of the Feral Guardian on a non-Druid', () => {
  test('the live armor use and Polymorph undo together without sharing the stat block', async () => {
    const app = await world('Exalted');
    await checkLiveForm(app, app.action(app.before, 'Guardian Wolf'), 'Guardian Wolf', 66, 'Feral Guardian · Polymorph');
    expect((await app.read()).play.druid?.shape?.form).toBe('guardian');
  });

  test('Reset restores zero stored HP, reverts the live Polymorph and retains the price', async () => {
    const app = await world('Exalted');
    const { board, status, encounterId, version } = await checkLiveForm(
      app, app.action(app.before, 'Guardian Wolf'), 'Guardian Wolf', 66, 'Feral Guardian · Polymorph');
    await board.waitForVersion(await version());
    await board.send(await reviewed(encounterId, 'resetEncounter'));
    expect(await status()).toEqual([undefined, 0, 0]);
  });

  test.each([
    ['Dormant', 1, ['Giant Owl'], 'Giant Owl', 19, 15],
    ['Awakened', 2, ['Giant Owl', 'Polar Bear'], 'Cave Bear', 42, 16],
    ['Exalted', 3, ['Giant Owl', 'Guardian Wolf', 'Polar Bear'], 'Guardian Wolf', 66, 17],
  ] as const)('%s has only its named forms and one shared price through dawn', async (tier, rank, forms, name, hp, ac) => {
    const app = await world(tier);
    const { before, pool } = app;
    expect(before.inventory.items[0].rules?.feralGuardian).toBe(rank);
    expect(before.druidBeasts?.map(row => row.name)).toEqual(forms);
    expect(before.calculated.itemSpells).toEqual([]);
    expect(pool(before).current).toBe(1);
    await app.cast(before, 'Wolf').expect(409);
    await app.command({ kind: 'spendPool', amount: 1, poolId: pool(before).id, expected: before.revisions }).expect(409);
    await app.cast(before, name === 'Cave Bear' ? 'Polar Bear' : name).expect(200);
    const shape = await app.read();
    expect(shape.calculated.druidForm?.name).toBe(name);
    expect(shape.vitals).toMatchObject({ currentHp: before.vitals.currentHp, fullHp: before.vitals.fullHp, tempHp: hp });
    expect(shape.calculated.ac.total).toBe(ac);
    expect(shape.calculated.proficiency).toBe(2);
    expect(shape.calculated.skills.perception.total).toBe(7);
    expect(shape.calculated.passivePerception.total).toBe(17);
    expect(shape.calculated.attacks).toEqual([]);
    expect(shape.play.druid?.guardian?.beast.actions?.length).toBeGreaterThan(0);
    for (const ability of ['int', 'wis', 'cha'] as const) {
      expect(shape.calculated.abilities[ability].score).toBe(before.calculated.abilities[ability].score);
    }
    expect(pool(shape).current).toBe(0);
    await app.command({ kind: 'damage', amount: hp, expected: shape.revisions }).expect(200);
    const normal = await app.read();
    expect(normal.calculated.druidForm).toBeUndefined();
    expect(normal.vitals).toEqual(before.vitals);
    await app.cast(normal, 'Giant Owl').expect(409);
    expect(pool(await app.rest(false)).current).toBe(0);
    await app.replaceInventory([{ ...app.hideArmor, equipped: false }]);
    await app.rest(true);
    await app.replaceInventory([app.hideArmor]);
    const ready = await app.read();
    expect(pool(ready).current).toBe(1);
    await app.cast(ready, 'Giant Owl').expect(200);
  });

  test('level, visibility, equipment and inventory revision are checked again before payment', async () => {
    const app = await world('Exalted', 1);
    const { before, cast } = app;
    expect(before.druidBeasts?.map(row => row.name)).toEqual(['Giant Owl']);
    await cast(before, 'Guardian Wolf').expect(409);
    await cast(before, 'Polar Bear').expect(409);
    await app.replaceInventory([{ ...app.hideArmor, equipped: false }]);
    expect((await app.read()).druidBeasts).toBeUndefined();
    await cast(before, 'Giant Owl').expect(409);
    await app.replaceInventory([app.hideArmor]);
    await cast(before, 'Giant Owl').expect(409);
    const current = await app.read();
    await asToken(app.http.put(`/api/dnd5e/entities/${app.ids.get('Giant Owl')}/visibility?campaignId=${app.campaign.id}`),
      app.gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
    await cast(current, 'Giant Owl').expect(409);
    expect(app.pool(await app.read()).current).toBe(1);
    await asToken(app.http.put(`/api/dnd5e/items/${app.hideArmor.itemId}/visibility`), app.gm.token).send({ scope: 'library', hidden: true }).expect(200);
    const redacted = await app.read();
    expect(redacted.druidBeasts).toBeUndefined();
    expect(redacted.inventory.items[0].rules).toBeUndefined();
    expect(redacted.calculated.pools.some(entry => entry.id === app.pool(current).id)).toBe(false);
  });
});
