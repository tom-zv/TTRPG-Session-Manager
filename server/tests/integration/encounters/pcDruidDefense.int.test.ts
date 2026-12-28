import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { EncounterHistory } from 'shared/DTO/encounterHistory.js';
import type { PcDruidAction } from 'shared/DTO/pcSheets/druid.js';
import type { DamagePreview } from 'shared/domain/encounters/dnd5e/combat/damagePreview.js';
import type { DamageRequest } from 'shared/domain/encounters/dnd5e/combat/damageRequest.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import campaignService from 'src/api/campaigns/campaignService.js';
import { getCombatProfiles } from 'src/api/compendium/entities/dnd5e/dnd5eEntityModel.js';
import snapshotModel from 'src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js';
import encounterService from 'src/api/encounters/encounterService.js';
import actionModel from 'src/api/encounters/history/actionModel.js';
import { readPcSheetRow } from 'src/api/pcSheets/pcSheetModel.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { addEntity, damage, encounterRequest, turnRequest } from '../../fixtures/encounters.js';
import { reviewed } from '../../fixtures/lifecycle.js';
import { asToken } from '../../support/http.js';
import { formHistory } from '../../support/checkLiveForm.js';
import { scriptedEncounterClient } from '../../support/scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function fight(name: 'Sea' | 'Spores', opening?: 'cube' | 'other' | 'halo') {
  const sea = name === 'Sea';
  const classFile = sea ? pinnedClasses(['druid', 'XPHB', 'Sea|XPHB'])
    : pinnedClasses(['druid', 'XPHB', 'Spores|TCE'], ['druid', 'PHB', 'Spores|TCE']);
  const app = await pinnedWorld({ classFile });
  const druid = await app.option('class', 'Druid');
  const circle = await app.option('subclass', sea ? 'Circle of the Sea' : 'Circle of Spores');
  const sheet = await app.read();
  const next = app.levelTo(sheet, druid, sea || opening === 'halo' ? 10 : 14);
  next.build.classes[0].origin = pcBuildOrigin(druid);
  next.build.classes[0].subclass = pcBuildOrigin(circle);
  await app.saved([...next.acquire, app.asks({ ...sheet, build: next.build }, circle)], { build: next.build });
  const act = async (action: PcDruidAction) => app.command({ kind: 'druid', action, expected: (await app.read()).revisions }).expect(200);
  if (opening === 'cube') {
    await act({ kind: 'symbiosis' });
    await act({ kind: 'spread' });
  } else if (opening === 'halo') {
    const { results } = await import5eToolsEntities([{ name: 'Wolf', source: 'XMM', type: 'beast', hp: { average: 9, formula: '2d8' },
      speed: { walk: 40 }, cr: '1/4', dex: 16 }], {});
    await act({ kind: 'learn', beastId: results[0].entityId! });
    await act({ kind: 'symbiosis' });
  } else if (opening === 'other') {
    await app.command({ kind: 'setTempHp', hp: 56, expected: (await app.read()).revisions }).expect(200);
  }
  const server = await startSocketServer();
  const encounterId = await encounterService.insertEncounter('dnd5e', {
    system_id: await encounterService.getSystemId('dnd5e'), campaign_id: app.campaign.id, name: 'Tide', gm_notes: [],
  }, app.gm.user);
  const gm = await scriptedEncounterClient(await server.connect('/encounter', app.gm.token), encounterId, app.gm.user.username);
  await gm.send([addEntity(app.id), addEntity(app.id), { type: 'startCombat', values: {} }]);
  const player = await scriptedEncounterClient(await server.connect('/encounter', app.owner.token), encounterId, app.owner.user.username);
  const preview = async () => (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/damage-preview`), app.owner.token)
    .query({ campaignId: app.campaign.id, sourceId: 'none', targetIds: '0,1' }).expect(200)).body as DamagePreview;
  const strike = ({ recipients, runId }: DamagePreview, index = 0) => {
    const { recipient, facts } = recipients[index];
    if (facts.status !== 'known') throw new Error('The authorized player needs a defense preview.');
    const values: DamageRequest = {
      encounterId, runId, source: null, actionSource: { kind: 'unknown' }, mode: 'rolled',
      portions: [{ damageType: 'lightning', amount: 9 }], expression: '9', recipients: [{ recipient, share: 'full', facts }],
    };
    return emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'reviewDamage', values }], { encounterId }));
  };
  const hp = async () => (await app.read()).vitals.currentHp;
  const reverse = async () => {
    const history = (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/history`), app.gm.token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    expect(JSON.stringify(history)).not.toMatch(/symbiosis|druidChanges|spentAt|poolId|countedRound/);
    const correction = history.entries.find(row => row.reversal === null)!.correction;
    if (!correction?.ok) throw new Error(JSON.stringify(correction));
    await gm.send({ type: 'history', values: correction.preview }, correction.preview.version);
  };
  const [{ controllerUserIds, controllerRevision }] = await getCombatProfiles([app.id]);
  const advance = async () => {
    await gm.waitForVersion((await snapshotModel.getSnapshot(encounterId))!.version);
    const run = await actionModel.currentRun(encounterId, dnd5ePool);
    await gm.send(turnRequest(gm.state, run!.runId, [{ controllerUserIds, controllerRevision }]));
  };
  return { ...app, server, encounterId, gmBoard: gm, preview, strike, act, hp, reverse, advance };
}

describe.skipIf(!existsSync(pinnedData))('Druid defenses from a running encounter', () => {
  test('a private Spread cannot keep Symbiotic Entity active when Rewind removes its last temporary HP', async () => {
    const app = await fight('Spores');
    const { gmBoard, encounterId } = app;
    const history = formHistory(app, gmBoard, encounterId);
    const before = await app.read();
    await gmBoard.send({ type: 'useDruid', values: { targetId: 0, command: {
      kind: 'druid', action: { kind: 'symbiosis' }, expected: before.revisions,
    } } });
    const activation = await history.latest();
    const active = await app.read();
    await app.act({ kind: 'spread' });
    expect((await app.read()).play.druid?.symbiosis).toBe('cube');
    await history.reverse(activation, 'rewind');
    const restored = await app.read();
    expect(restored.vitals.tempHp).toBe(0);
    expect(restored.play.druid?.symbiosis).toBeUndefined();
    expect(restored.play.druid?.clocks).toBeUndefined();
    expect(restored.play.spent).toEqual(before.play.spent);
    await history.reverse(activation, 'redo');
    const redone = await app.read();
    expect(redone.vitals.tempHp).toBe(active.vitals.tempHp);
    expect(redone.play.spent).toEqual(active.play.spent);
    expect(redone.play.druid?.symbiosis).toBe('halo');
    expect(redone.play.druid?.clocks).toEqual(active.play.druid?.clocks);
  });

  test('a later Wild Shape spend keeps the charges without keeping Symbiotic Entity at zero temporary HP', async () => {
    const app = await fight('Spores');
    const { gmBoard, encounterId } = app;
    const history = formHistory(app, gmBoard, encounterId);
    await gmBoard.send({ type: 'useDruid', values: { targetId: 0, command: {
      kind: 'druid', action: { kind: 'symbiosis' }, expected: (await app.read()).revisions,
    } } });
    const activation = await history.latest();
    const active = await app.read();
    const poolId = active.calculated.pools.find(row => row.label === 'Wild Shape')!.id;
    await app.command({ kind: 'spendPool', poolId, amount: 1, expected: active.revisions }).expect(200);
    const spent = (await app.read()).play.spent;
    expect((await history.reverse(activation, 'rewind')).kept).toHaveLength(1);
    const restored = await app.read();
    expect(restored.vitals.tempHp).toBe(0);
    expect(restored.play.druid?.symbiosis).toBeUndefined();
    expect(restored.play.druid?.clocks).toBeUndefined();
    expect(restored.play.spent).toEqual(spent);
  });

  test('a buried owner keeps the old initiative through Undo and Redo and loses the cube after a minute', async () => {
    const app = await fight('Spores', 'cube');
    const { gmBoard: board, encounterId } = app;
    const before = await app.read();
    await board.send({ type: 'moveToGrave', values: { targetId: 0 } });
    const buried = (await app.read()).play;
    expect(buried.druid?.buried).toMatchObject([{ instanceId: 0 }]);
    await app.advance();
    const elapsed = (await app.read()).play;
    expect(elapsed.druid?.clocks).toMatchObject([{ rounds: 99 }, { rounds: 9 }]);
    await app.reverse();
    expect((await app.read()).play).toEqual(buried);
    await app.reverse();
    expect((await app.read()).play).toEqual(elapsed);
    for (let i = 0; i < 9; i++) await app.advance();
    expect((await app.read()).play.druid?.symbiosis).toBe('halo');
    await board.send(await reviewed(encounterId, 'resetEncounter'));
    const released = await app.read();
    expect(released.play.druid?.buried).toBeUndefined();
    expect(released.play.druid?.clocks).toEqual([{ effect: 'spores', rounds: 90 }]);
    expect(released.play.spent).toEqual(before.play.spent);
  });

  test('an active cube ticks once per real owner round, reverses with the turn and forgets the old round at release', async () => {
    const app = await fight('Spores', 'cube');
    const { gmBoard: board, encounterId, advance: next } = app;
    const times = async () => (await app.read()).play.druid?.clocks?.map(row => [row.rounds, row.countedRound]);
    expect(await times()).toEqual([[100, 1], [10, 1]]);
    await app.command({ kind: 'druid', action: { kind: 'passTime', rounds: 10 }, expected: (await app.read()).revisions }).expect(409);
    await next();
    expect(await times()).toEqual([[100, 1], [10, 1]]);
    await next();
    expect(await times()).toEqual([[99, 2], [9, 2]]);
    await app.reverse();
    expect(await times()).toEqual([[100, 1], [10, 1]]);
    await app.reverse();
    expect(await times()).toEqual([[99, 2], [9, 2]]);
    await board.send(await reviewed(encounterId, 'resetEncounter'));
    expect(await times()).toEqual([[99, undefined], [9, undefined]]);
    await board.send({ type: 'startCombat', values: {} });
    expect(await times()).toEqual([[99, 1], [9, 1]]);
    await next();
    await next();
    expect(await times()).toEqual([[98, 2], [8, 2]]);
    await board.send(await reviewed(encounterId, 'endCombat'));
    expect(await times()).toEqual([[98, undefined], [8, undefined]]);
  });

  test.each(['keep', 'end then keep', 'take', 'undo', 'redo'] as const)('Wild Shape ends the precombat spores after reverting and resetting · %s', async decision => {
    const app = await fight('Spores', 'halo');
    const { encounterId, gmBoard: board } = app;
    const check = async (hp: number, spent: number, spores: boolean) => {
      const sheet = await app.read();
      await board.waitForVersion((await snapshotModel.getSnapshot(encounterId))!.version);
      expect(JSON.stringify(sheet)).not.toContain('symbiosisOnReset');
      expect([sheet.vitals.tempHp, sheet.calculated.pools.find(pool => pool.label === 'Wild Shape')?.spent,
        sheet.play.druid?.symbiosis]).toEqual([hp, spent, spores ? 'halo' : undefined]);
    };
    await check(40, 1, true);
    if (decision === 'keep' || decision === 'end then keep') {
      if (decision === 'end then keep') await app.act({ kind: 'endSpores' });
      await app.act({ kind: 'shape', form: 0, keepTemp: true });
      await check(40, 2, false);
    } else {
      await board.send({ type: 'useDruid', values: { targetId: 0,
        command: { kind: 'druid', action: { kind: 'shape', form: 0 }, expected: (await app.read()).revisions } } });
      await check(10, 2, false);
      if (decision !== 'take') {
        await app.reverse();
        await check(40, 1, true);
      }
      if (decision === 'redo') {
        await app.reverse();
        await check(10, 2, false);
      }
    }
    if (decision !== 'undo') await app.act({ kind: 'leave' });
    await board.send(await reviewed(encounterId, 'resetEncounter'));
    await check(40, decision === 'undo' ? 1 : 2, decision === 'undo');
  });

  test('ending the spores on the sheet does not let Reset restore the effect with the original HP', async () => {
    const app = await fight('Spores', 'cube');
    await app.act({ kind: 'stopSpread' });
    expect((await readPcSheetRow(dnd5ePool, app.id)).symbiosisOnReset).toBe('halo');
    await app.act({ kind: 'endSpores' });
    await app.gmBoard.send(await reviewed(app.encounterId, 'resetEncounter'));
    const sheet = await app.read();
    expect(sheet.vitals.tempHp).toBe(56);
    expect(sheet.play.druid?.symbiosis).toBeUndefined();
  });

  test.each(['resetEncounter', 'endCombat'] as const)('%s chooses the matching source after an equal temporary HP replacement', async finish => {
    const app = await fight('Spores', 'cube');
    const original = await readPcSheetRow(dnd5ePool, app.id);
    expect(original.symbiosisOnReset).toBe('cube');
    expect(JSON.stringify(await app.read())).not.toMatch(/symbiosisOnReset|sporeClocksOnReset/);
    await app.gmBoard.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 56 } });
    const replaced = await app.read();
    expect(replaced.play.druid?.symbiosis).toBeUndefined();
    await app.command({ kind: 'spendPool', poolId: 'slot:1', amount: 1, expected: replaced.revisions }).expect(200);
    await app.gmBoard.send(await reviewed(app.encounterId, finish));
    const returned = await app.read();
    expect(returned.vitals.tempHp).toBe(56);
    expect(returned.play.druid?.symbiosis).toBe(finish === 'resetEncounter' ? 'cube' : undefined);
    expect(returned.play.druid?.clocks).toEqual(finish === 'resetEncounter'
      ? [{ effect: 'spores', rounds: 100 }, { effect: 'cube', rounds: 10 }] : undefined);
    expect(returned.play.spent).toEqual({ ...original.play?.spent, 'slot:1': 1 });
    const row = await readPcSheetRow(dnd5ePool, app.id);
    expect(row.symbiosisOnReset).toBeUndefined();
    expect(row.carryRevision).toBe(original.carryRevision);
  });

  test.each(['resetEncounter', 'endCombat'] as const)('%s never gives unrelated stored HP the benefit of newly awakened spores', async finish => {
    const app = await fight('Spores', 'other');
    const { encounterId, gmBoard: board } = app;
    const original = await app.read();
    const state = async () => {
      const { vitals, play, calculated } = await app.read();
      const snapshot = (await snapshotModel.getSnapshot(encounterId))!;
      await board.waitForVersion(snapshot.version);
      return [vitals.tempHp, play.druid?.symbiosis, calculated.pools.find(p => p.label === 'Wild Shape')?.spent];
    };
    expect(await state()).toEqual([56, undefined, 0]);
    const command = { kind: 'druid', action: { kind: 'symbiosis' }, expected: original.revisions } as const;
    await app.command(command).expect(409);
    await board.send({ type: 'useDruid', values: { targetId: 0, command } });
    expect(await state()).toEqual([56, 'halo', 1]);
    await app.reverse();
    expect(await state()).toEqual([56, undefined, 0]);
    await app.reverse();
    expect(await state()).toEqual([56, 'halo', 1]);
    await board.send(await reviewed(encounterId, finish));
    expect(await state()).toEqual([56, finish === 'endCombat' ? 'halo' : undefined, 1]);
  });

  test('a second copy takes full damage without borrowing or breaking the bound aura', async () => {
    const app = await fight('Sea');
    await app.act({ kind: 'sea', target: 'self' });
    const members = async () => (await snapshotModel.getSnapshot(app.encounterId))!.entityStates;
    const before = (await members()).map(member => member.currentHp);
    const active = await app.preview();
    expect(active.recipients[1].facts).toEqual({ targetId: 1, status: 'known', defenses: [] });
    await app.gmBoard.send({ type: 'setConditions', values: { targetId: 1, exhaustion: 0,
      conditions: [{ name: 'Stunned', duration: 1, startedOnRound: null }] } });
    const stunned = await app.preview();
    expect(stunned.recipients.map(r => r.facts)).toEqual(active.recipients.map(r => r.facts));
    expect(await app.strike(stunned, 1)).toEqual({ success: true });
    expect((await members()).map(member => member.currentHp)).toEqual([before[0], before[1] - 9]);
    expect((await app.read()).play.druid?.sea).toBe('self');
  });

  test('the play record never transfers to a secondary encounter, including during legacy resolution', async () => {
    const app = await fight('Sea');
    await app.act({ kind: 'sea', target: 'self' });
    const campaignId = app.elsewhere.id;
    await campaignService.addPartyMember(campaignId, app.id);
    const awayId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaignId, name: 'Away', gm_notes: [],
    }, app.gm.user);
    const away = await scriptedEncounterClient(await app.server.connect('/encounter', app.gm.token), awayId, app.gm.user.username);
    await away.send([addEntity(app.id), { type: 'startCombat', values: {} }]);
    expect((await snapshotModel.getSnapshot(awayId))!.secondaryPcIds).toContain(app.id);
    const awayPreview = async () => (await asToken(app.http.get(`/api/dnd5e/encounters/${awayId}/damage-preview`), app.gm.token)
      .query({ campaignId, sourceId: 'none', targetIds: '0' }).expect(200)).body as DamagePreview;
    const normal = { targetId: 0, status: 'known', defenses: [] };
    expect((await awayPreview()).recipients[0].facts).toEqual(normal);
    const binding = { encounterId: app.encounterId, instanceId: 0 };
    const saved = () => readPcSheetRow(dnd5ePool, app.id);
    expect((await saved()).binding).toEqual(binding);
    const hp = await app.hp();
    // A deliberately released binding differs from a row predating authority initialization.
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET bound_encounter_id = NULL, bound_instance_id = NULL WHERE entity_id = ?', [app.id]);
    expect((await app.preview()).recipients[0].facts).toEqual(normal);
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET authority_initialized_at = NULL WHERE entity_id = ?', [app.id]);
    expect((await awayPreview()).recipients[0].facts).toEqual(normal);
    const legacy = await app.preview();
    expect(legacy.recipients[0].facts).toMatchObject({ defenses: expect.arrayContaining([{ damageType: 'lightning', kind: 'resistance' }]) });
    expect(legacy.recipients[1].facts).toEqual({ ...normal, targetId: 1 });
    expect((await saved()).binding).toBeNull();
    expect(await app.strike(legacy)).toEqual({ success: true });
    expect(await app.hp()).toBe(hp - 4);
    expect((await saved()).binding).toEqual(binding);
  });

  test('a sheet-only change of Sea aura invalidates a stale hit and the reviewed defenses govern actual damage', async () => {
    const app = await fight('Sea');
    const before = await app.preview();
    expect(before.recipients[0].facts).toEqual({ targetId: 0, status: 'known', defenses: [] });
    const hp = await app.hp();
    await app.act({ kind: 'sea', target: 'self' });
    const active = await app.preview();
    expect(active.version).toBe(before.version);
    expect(active.recipients[0].facts).toEqual({ targetId: 0, status: 'known',
      defenses: ['cold', 'lightning', 'thunder'].map(damageType => ({ damageType, kind: 'resistance' })) });
    expect(await app.strike(before)).toMatchObject({ success: false, error: 'The hit changed. Review it and try again.' });
    expect(await app.hp()).toBe(hp);
    expect(await app.strike(active)).toEqual({ success: true });
    expect(await app.hp()).toBe(hp - 4);
    const last = await app.preview();
    await app.act({ kind: 'endSea' });
    expect(await app.strike(last)).toMatchObject({ success: false });
    const normal = await app.preview();
    expect(normal.recipients[0].facts).toEqual(before.recipients[0].facts);
    expect(await app.strike(normal)).toEqual({ success: true });
    expect(await app.hp()).toBe(hp - 13);
  });

  test('Symbiotic Entity survives damage and positive corrections, ends on an equal new grant or a correction to zero', async () => {
    const app = await fight('Spores');
    const board = app.gmBoard;
    const status = async () => {
      const { play, vitals } = await app.read();
      await board.waitForVersion((await snapshotModel.getSnapshot(app.encounterId))!.version);
      return [vitals.tempHp, play.druid?.symbiosis];
    };
    const activate = async () => board.send({ type: 'useDruid', values: { targetId: 0,
      command: { kind: 'druid', action: { kind: 'symbiosis' }, expected: (await app.read()).revisions } } });
    await activate();
    expect(await status()).toEqual([56, 'halo']);
    await board.send(damage(0, 2));
    expect(await status()).toEqual([54, 'halo']);
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 52, correction: true } });
    expect(await status()).toEqual([52, 'halo']);
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 52 } });
    expect(await status()).toEqual([52, undefined]);
    await activate();
    expect(await status()).toEqual([56, 'halo']);
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 0, correction: true } });
    expect(await status()).toEqual([0, undefined]);
  });

  test('Fungal Body uses each copy’s active conditions and leaves a typed amount alone', async () => {
    const app = await fight('Spores');
    const hp = await app.hp();
    const active = await app.preview();
    const protectedTarget = { targetId: 0, status: 'known', defenses: [], criticalProtection: 'fungalBody' };
    expect(active.recipients[0].facts).toEqual(protectedTarget);
    await app.gmBoard.send({ type: 'setConditions', values: { targetId: 0, exhaustion: 0,
      conditions: [{ name: 'Stunned', duration: 1, startedOnRound: null }] } });
    const stunned = await app.preview();
    expect(stunned.recipients.map(row => row.facts)).toEqual([
      { targetId: 0, status: 'known', defenses: [] }, { ...protectedTarget, targetId: 1 },
    ]);
    expect(await app.strike(active)).toMatchObject({ success: false });
    await app.gmBoard.send({ type: 'setConditions', values: { targetId: 0, exhaustion: 0, conditions: [] } });
    const restored = await app.preview();
    expect(restored.recipients[0].facts).toEqual(protectedTarget);
    expect(await app.strike(restored)).toEqual({ success: true });
    expect(await app.hp()).toBe(hp - 9);
  });
});
