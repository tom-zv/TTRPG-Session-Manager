import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { PcDruidAction } from 'shared/DTO/pcSheets/druid.js';
import type { PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { EncounterHistory } from 'shared/DTO/encounterHistory.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import encounterService from 'src/api/encounters/encounterService.js';
import snapshots from 'src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js';
import { addEntity, damage, encounterRequest } from '../../fixtures/encounters.js';
import { asToken } from '../../support/http.js';
import { scriptedEncounterClient } from '../../support/scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function importedDruid() {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB', 'Moon|XPHB', 'Stars|TCE']) });
  const druid = await app.option('class', 'Druid');
  const moon = await app.option('subclass', 'Circle of the Moon');
  const old = await app.option('subclass', 'Circle of Stars');
  for (const [name, level] of [['Speak with Animals', 1], ['Find Familiar', 1], ['Cure Wounds', 1], ['Moonbeam', 2], ['Starry Wisp', 0]] as const) {
    await app.createSpell(name, false, level, false, 'XPHB', ['Druid']);
  }
  const animal = { source: 'XMM', type: 'beast', hp: { average: 9, formula: '2d8' }, speed: { walk: 40 }, cr: '1/4', dex: 16 };
  const { results } = await import5eToolsEntities([
    { ...animal, name: 'Wolf', action: [{ name: 'Bite', entries: ['Attack.'] }] },
    { ...animal, name: 'Rat', cr: '0' },
    { ...animal, name: 'Flight', cr: '0', speed: { walk: 10, fly: 60 } },
    { ...animal, name: 'Pack', type: { type: 'beast', swarmSize: 'T' } },
    { ...animal, name: 'Wrong type', type: 'monstrosity' },
    { ...animal, name: 'Large', cr: '2' },
  ], {});
  const [wolf, rat, flying] = results.map(row => {
    if (row.entityId === undefined) throw new Error(JSON.stringify(row));
    return row.entityId;
  });
  const hide = (id: number, hidden = true) => asToken(app.http.put(`/api/dnd5e/entities/${id}/visibility?campaignId=${app.campaign.id}`),
    app.gm.token).send({ scope: 'campaign', hidden }).expect(200);
  const send = (sheet: PcSheet, action: PcDruidAction) => app.command({ kind: 'druid', action, expected: sheet.revisions });
  const use = async (sheet: PcSheet, action: PcDruidAction) => {
    const result = await send(sheet, action);
    if (result.status !== 200) throw new Error(JSON.stringify(result.body));
    return result.body as PcSheet;
  };
  const level = async (to: number) => {
    const before = await app.read();
    const body = app.levelTo(before, druid, to);
    const result = await app.save(body);
    if (result.status !== 200) throw new Error(JSON.stringify(result.body));
    return app.read();
  };
  return { ...app, level, moon, old, druid, wolf, rat, flying, hideAnimal: hide, sendAction: send, use };
}

describe.skipIf(!existsSync(pinnedData))('Druid acquired from the pinned class file', () => {
  test('a stowed Star Map suppresses just its spell copies and preserves the expended free cast until rest', async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB', 'Stars|XPHB']) });
    const druid = await app.option('class', 'Druid');
    const stars = await app.option('subclass', 'Circle of the Stars');
    for (const [name, level] of [['Guidance', 0], ['Guiding Bolt', 1]] as const) {
      await app.createSpell(name, false, level, false, 'XPHB', ['Druid']);
    }
    const before = await app.read();
    const next = app.levelTo(before, druid, 6);
    next.build.classes[0].origin = pcBuildOrigin(druid);
    next.build.classes[0].subclass = pcBuildOrigin(stars);
    const held = await app.saved([...next.acquire, app.asks({ ...before, build: next.build }, stars)], { build: next.build });
    const grants = (sheet: PcSheet) => sheet.calculated.spells.filter(row => row.druidGrant === 'circle');
    expect(grants(held).map(entry => entry.name).sort()).toEqual(['Guidance', 'Guiding Bolt']);
    const bolt = grants(held).find(row => row.level === 1)!;
    const poolId = bolt.rights!.poolId!;
    const left = (sheet: PcSheet) => sheet.calculated.pools.find(pool => pool.id === poolId)!.current;
    const cast = (sheet: PcSheet) => app.command({ kind: 'cast', expected: sheet.revisions, sourceId: bolt.sourceId,
      spellId: bolt.id, payment: { kind: 'freeUse', poolId } });
    const hold = async (held: boolean) => {
      await app.command({ kind: 'druid', expected: (await app.read()).revisions, action: { kind: 'starMap', form: 5, held } }).expect(200);
      return app.read();
    };
    await cast(held).expect(200);
    await app.hide(stars.id);
    const stowed = await hold(false);
    expect(grants(stowed)).toHaveLength(2);
    expect(grants(stowed).every(row => row.starMapStowed && !row.prepared && !row.eligible)).toBe(true);
    await cast(stowed).expect(409);
    await app.command({ kind: 'spendPool', expected: stowed.revisions, poolId, amount: 1 }).expect(409);
    const again = await hold(true);
    expect(grants(again).every(row => !row.starMapStowed && row.prepared && row.eligible)).toBe(true);
    expect(left(again)).toBe(left(held) - 1);
    await app.command({ kind: 'rest', expected: (await hold(false)).revisions, rest: { kind: 'long', completed: true } }).expect(200);
    expect(left(await hold(true))).toBe(left(held));
  });

  test('a live shape charges once on the bound copy, reverses with HP, and ends when incapacitated', async () => {
    const app = await importedDruid();
    await app.use(await app.level(2), { kind: 'learn', beastId: app.wolf });
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: app.campaign.id, name: 'Moonrise', gm_notes: [],
    }, app.gm.user);
    const board = await scriptedEncounterClient(await server.connect('/encounter', app.gm.token), encounterId, app.gm.user.username);
    await board.send([addEntity(app.id), addEntity(app.id)]);
    await board.send({ type: 'startCombat', values: {} });
    const player = await scriptedEncounterClient(await server.connect('/encounter', app.owner.token), encounterId, app.owner.user.username);
    const version = async () => (await snapshots.getSnapshot(encounterId))!.version;
    const before = await app.read();
    const baseVersion = await version();
    const action = { kind: 'shape', form: 0 } as const;
    const shape = (targetId: number): DnD5eEncounterEvent => ({ type: 'useDruid', values: {
      targetId, command: { kind: 'druid', action, expected: before.revisions },
    } });
    const send = (request: ReturnType<typeof encounterRequest>) => emitWithAck(player.socket, 'encounter:request', request);
    const status = async () => {
      const { play, vitals } = await app.read();
      return [play.druid?.shape?.form ?? null, vitals.currentHp, vitals.tempHp, Object.values(play.spent)];
    };
    await app.sendAction(before, action).expect(409);
    expect(await send(encounterRequest([shape(1)], { encounterId, baseVersion }))).toMatchObject({ success: false });
    expect(await send(encounterRequest([shape(0)], { encounterId, baseVersion: baseVersion - 1 }))).toMatchObject({ success: false });
    expect(await status()).toEqual([null, 20, 0, []]);
    const request = encounterRequest([shape(0)], { encounterId, baseVersion });
    expect(await send(request)).toEqual({ success: true });
    expect(await send(request)).toEqual({ success: true });
    expect(await status()).toEqual([0, 20, 2, [1]]);

    const history = async (token = app.owner.token) => (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/history`), token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    const correct = async (gm = false) => {
      const rows = await history(gm ? app.gm.token : app.owner.token);
      expect(JSON.stringify(rows)).not.toMatch(/Wolf|spentAt|poolId|druidChanges/);
      const correction = rows.entries.find(entry => entry.reversal === null)!.correction;
      if (!correction?.ok) throw new Error(JSON.stringify(correction));
      expect(await emitWithAck(gm ? board.socket : player.socket, 'encounter:request', encounterRequest([{ type: 'history', values: correction.preview }],
        { encounterId, baseVersion: correction.preview.version }))).toEqual({ success: true });
    };
    await correct();
    expect(await status()).toEqual([null, 20, 0, []]);
    await correct();
    expect(await status()).toEqual([0, 20, 2, [1]]);
    await board.waitForVersion(await version());
    await board.send(damage(0, 22));
    expect(await status()).toEqual([null, 0, 0, [1]]);
    await correct(true);
    expect(await status()).toEqual([0, 20, 2, [1]]);
    await app.use(await app.read(), { kind: 'leave' });
    const hit = (await history(app.gm.token)).entries.find(row => row.reversal === null)!;
    expect(hit.correction).toEqual({ ok: false, reason: 'resource' });
    expect(await status()).toEqual([null, 20, 2, [1]]);
  });

  test('a hidden link cannot teach a form, and an owned snapshot, shape, HP, and Wild Companion survive reload without the link', async () => {
    const app = await importedDruid();
    const initial = await app.level(2);
    expect(initial.druidBeasts?.map(row => row.name)).toEqual(['Flight', 'Rat', 'Wolf']);
    expect(initial.calculated.spells.find(spell => spell.druidGrant === 'companion')).toBeDefined();
    await app.sendAction(initial, { kind: 'learn', beastId: app.flying, dmApproved: true }).expect(409);
    await app.hideAnimal(app.wolf);
    expect((await app.read(app.gm.token)).druidBeasts?.some(row => row.id === app.wolf)).toBe(false);
    await app.sendAction(initial, { kind: 'learn', beastId: app.wolf }).expect(409);
    await app.hideAnimal(app.wolf, false);
    const learned = await app.use(initial, { kind: 'learn', beastId: app.wolf });
    await app.hideAnimal(app.wolf);
    await app.sendAction(initial, { kind: 'learn', beastId: app.rat }).expect(409);
    const companion = await app.use(learned, { kind: 'companion', beastId: app.flying, slot: 'slot:1' });
    const shifted = await app.use(companion, { kind: 'shape', form: 0 });
    expect(shifted.play.druid?.known[0]).not.toHaveProperty('id');
    expect(shifted.play.druid?.known[0].actions?.[0].name).toBe('Bite');
    expect(shifted.calculated.abilities.dex.score).toBe(16);
    expect(shifted.vitals).toMatchObject({ currentHp: 20, tempHp: 2 });
    const read = await app.read();
    expect(read.play).toEqual(shifted.play);
    expect(read.calculated.druidForm?.name).toBe('Wolf');
    expect(read.entity.abilityScores.dex).toBe(14);
    expect(read.play.druid?.familiar?.beast.name).toBe('Flight');
    expect((await app.unchanged()).after.play).toEqual(read.play);
    const reverted = await app.use(read, { kind: 'leave' });
    expect(reverted.calculated.abilities.dex.score).toBe(14);
    const undone = await app.undo(2, [app.druid]);
    expect(undone.druidBeasts).toBeUndefined();
    expect(undone.play.druid).toBeUndefined();
  });

  test('the current Druid chooses a compatible circle at 3, keeps hidden owner benefits and pays Moon spell costs on a reread', async () => {
    const app = await importedDruid();
    const place = (sheet: PcSheet, option: typeof app.moon) =>
      ({ ...sheet.build, classes: [{ ...sheet.build.classes[0], subclass: pcBuildOrigin(option) }] });
    const start = await app.level(2);
    await app.save({ expectedRevision: start.revisions.build, build: place(start, app.moon) }).expect(400);
    const leveled = await app.level(3);
    await app.save({ expectedRevision: leveled.revisions.build, build: place(leveled, app.old) }).expect(400);
    const build = place(leveled, app.moon);
    const saved = await app.saved([app.asks({ ...leveled, build }, app.moon)], { build });
    await app.hide(app.moon.id);
    const learned = await app.use(saved, { kind: 'learn', beastId: app.wolf });
    const shifted = await app.use(learned, { kind: 'shape', form: 0 });
    expect(shifted.build.classes[0].subclass?.catalogId).toBeUndefined();
    expect(shifted.vitals.tempHp).toBe(9);
    expect(shifted.calculated.ac.total).toBe(16);
    const circle = shifted.calculated.spells.find(spell => spell.druidGrant === 'circle' && spell.level === 1)!;
    await app.command({ kind: 'cast', sourceId: circle.sourceId, spellId: circle.id, expected: shifted.revisions, payment: { kind: 'slot', poolId: 'slot:1' } }).expect(200);
    expect((await app.read()).play.spent['slot:1']).toBe(1);
  });
});
