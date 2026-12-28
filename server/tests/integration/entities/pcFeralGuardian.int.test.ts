import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { EncounterHistory, RewindPreview } from 'shared/DTO/encounterHistory.js';
import { guardianPool } from 'shared/domain/encounters/dnd5e/pcDruid/guardian.js';
import { heldConcentration } from 'shared/domain/encounters/dnd5e/combat/applications.js';
import { rosterState } from 'shared/domain/encounters/dnd5e/combat/rosterReplay.js';
import { DnD5eEventProcessor } from 'shared/domain/encounters/dnd5e/events/EventProcessor.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import { PcEncounterAuthority } from 'src/services/encounters/dnd5e/pcEncounterAuthority.js';
import { dnd5ePool, withTransaction } from 'src/db.js';
import { readPcSheetRow, storePcPlay } from 'src/api/pcSheets/pcSheetModel.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { asToken } from '../../support/http.js';
import { addEntity, damage } from '../../fixtures/encounters.js';
import { reviewed } from '../../fixtures/lifecycle.js';
import snapshots from 'src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js';
import { checkLiveForm, formHistory, startFormCombat } from '../../support/checkLiveForm.js';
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
  test('setting an equal amount of temporary HP persists a new grant even when the visible total stays the same', async () => {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const shape = await app.read();
    expect(shape.play.druid?.shape?.guardianTemp).toBe(true);
    await app.command({ kind: 'setTempHp', hp: 66, expected: shape.revisions }).expect(200);
    const tie = await app.read();
    expect(tie.play.druid?.shape?.guardianTemp).toBeUndefined();
    expect(tie.vitals.tempHp).toBe(66);
    await app.command({ kind: 'druid', action: { kind: 'leave' }, expected: tie.revisions }).expect(200);
    expect((await app.read()).vitals.tempHp).toBe(66);
  });

  test('the live armor use and Polymorph undo together without sharing the stat block', async () => {
    const app = await world('Exalted');
    await checkLiveForm(app, app.action(app.before, 'Guardian Wolf'), 'Guardian Wolf', 66, 'Feral Guardian · Polymorph');
    expect((await app.read()).play.druid?.shape?.form).toBe('guardian');
  });

  test('concentration ends on the bound copy, reverses with its HP and preserves equal replacement HP', async () => {
    const app = await world('Exalted');
    const { board, correct, send, status, version, encounterId } = await checkLiveForm(
      app, app.action(app.before, 'Guardian Wolf'), 'Guardian Wolf', 66, 'Feral Guardian · Polymorph');
    const ready = async () => board.waitForVersion(await version());
    const stun = (targetId: number) => board.send({ type: 'setConditions', values: { targetId, exhaustion: 0,
      conditions: [{ name: 'Stunned', duration: 1, startedOnRound: null }] } });
    const hp = async () => (await snapshots.getSnapshot(encounterId))!.entityStates.map(member => member.tempHp);
    await ready();
    await board.send(addEntity(app.id));
    await board.send({ type: 'setTempHp', values: { targetId: 1, tempHp: 12 } });
    await stun(1);
    expect(await status()).toEqual(['Guardian Wolf', 66, 0]);
    await board.send(damage(0, 5));
    expect((await app.read()).play.druid?.shape?.concentrationSaves).toEqual([10]);
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 60, correction: true } });
    expect((await app.read()).play.druid?.shape?.guardianTemp).toBe(true);
    await stun(0);
    expect(await status()).toEqual([undefined, 0, 0]);
    expect(await hp()).toEqual([0, 12]);
    await correct(true);
    expect(await status()).toEqual(['Guardian Wolf', 60, 0]);
    expect((await app.read()).play.druid?.shape?.concentrationSaves).toEqual([10]);
    expect(await hp()).toEqual([60, 12]);
    await correct(true);
    expect(await hp()).toEqual([0, 12]);
    await correct(true);
    const leave = { kind: 'druid', action: { kind: 'leave' }, expected: (await app.read()).revisions } as const;
    await app.command(leave).expect(409);
    expect(await send({ type: 'useDruid', values: { targetId: 0, command: leave } })).toEqual({ success: true });
    expect(await status()).toEqual([undefined, 0, 0]);
    await correct();
    expect(await status()).toEqual(['Guardian Wolf', 60, 0]);
    await ready();
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 60 } });
    expect((await app.read()).play.druid?.shape?.guardianTemp).toBeUndefined();
    await stun(0);
    expect(await status()).toEqual([undefined, 60, 0]);
    expect(await hp()).toEqual([60, 12]);
  });

  test('Reset cannot bring back the balance of an opening Polymorph that has since ended', async () => {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const { board, encounterId } = await startFormCombat(app);
    await board.send(damage(0, 66));
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 7 } });
    await board.send(await reviewed(encounterId, 'resetEncounter'));
    const sheet = await app.read();
    expect(sheet.calculated.druidForm).toBeUndefined();
    expect(sheet.vitals.tempHp).toBe(0);
    expect(board.state.entityStates[0].tempHp).toBe(0);
    expect(app.pool(sheet).current).toBe(0);
  });

  test('one authority pass can replace the grant and end its source, then discard that journal at Reset', async () => {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const { board, encounterId } = await startFormCombat(app);
    const before = rosterState(board.state);
    const after = structuredClone(before);
    const batch: DnD5eEncounterEvent[] = [
      { type: 'setTempHp', values: { targetId: 0, tempHp: 66 } },
      { type: 'setConditions', values: { targetId: 0, exhaustion: 0,
        conditions: [{ name: 'Stunned', duration: 1, startedOnRound: null }] } },
    ];
    for (const event of batch) DnD5eEventProcessor.applyEvent(after, event);
    await withTransaction(dnd5ePool, async db => {
      const authority = await PcEncounterAuthority.open(db, app.campaign.id, { active: true, selected: encounterId }, before, [], false);
      expect.soft(authority.updateDruids(after, batch, before)).toEqual([]);
      expect(authority.druidChanges).toHaveLength(1);
      expect(authority.druidChanges[0].after.shape).toBeUndefined();
      authority.before(after, { type: 'resetEncounter', values: {} });
      expect(authority.druidChanges).toEqual([]);
    });
  });

  test('Reset restores zero stored HP, reverts the live Polymorph and retains the price', async () => {
    const app = await world('Exalted');
    const { board, status, encounterId, version } = await checkLiveForm(
      app, app.action(app.before, 'Guardian Wolf'), 'Guardian Wolf', 66, 'Feral Guardian · Polymorph');
    await board.waitForVersion(await version());
    await board.send(await reviewed(encounterId, 'resetEncounter'));
    expect(await status()).toEqual([undefined, 0, 0]);
  });

  test('replacing an older board link leaves a newer Polymorph intact until its own link ends', async () => {
    const app = await world('Exalted');
    const { board } = await startFormCombat(app);
    await board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Earlier spell', concentration: true } } });
    const sheet = await app.read();
    await board.send({ type: 'useDruid', values: { targetId: 0, command: {
      kind: 'druid', action: app.action(sheet, 'Guardian Wolf'), expected: sheet.revisions,
    } } });
    const replace = (name: string) => board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name, concentration: true }, concentration: 'replace', replaces: heldConcentration(board.state.effects!, 0) } });
    await replace('Polymorph');
    expect((await app.read()).calculated.druidForm?.name).toBe('Guardian Wolf');
    expect(board.state.entityStates[0].tempHp).toBe(66);
    await replace('Other spell');
    expect((await app.read()).calculated.druidForm).toBeUndefined();
    expect(board.state.entityStates[0].tempHp).toBe(0);
  });

  test.each(['undo', 'rewind'] as const)('%s of an adopted link preserves the earlier Polymorph, grant ownership and clock', async kind => {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    await board.send(damage(0, 5));
    const original = (await app.read()).play.druid!;
    await history.link();
    const link = await history.latest();
    const id = (await app.read()).play.druid!.shape!.boardLink;
    expect(id).toBeDefined();
    await app.command({ kind: 'druid', action: { kind: 'maintain' }, expected: (await app.read()).revisions }).expect(200);
    // A later replacement belongs to another source, even on an equal balance.
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 61 } });
    for (const direction of [kind, 'redo'] as const) {
      await history.reverse(link, direction);
      const current = await app.read();
      expect(current.calculated.druidForm?.name).toBe('Guardian Wolf');
      expect(current.vitals.tempHp).toBe(61);
      expect(app.pool(current).current).toBe(0);
      expect(current.play.druid!.clocks).toEqual(original.clocks);
      expect(current.play.druid!.shape?.boardLink).toBe(direction === 'redo' ? id : undefined);
      expect(current.play.druid!.shape?.guardianTemp).toBe(direction === 'rewind' ? true : undefined);
      expect(current.play.druid!.shape?.concentrationSaves).toBeUndefined();
    }
    await history.remove();
    expect((await app.read()).vitals.tempHp).toBe(61);
  });

  test.each(['undo', 'rewind'] as const)('answering a save does not hold the Polymorph charge through %s of the casting', async kind => {
    const app = await world('Exalted');
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    const sheet = await app.read();
    await board.send({ type: 'useDruid', values: { targetId: 0, command: {
      kind: 'druid', action: app.action(sheet, 'Guardian Wolf'), expected: sheet.revisions,
    } } });
    const cast = await history.latest();
    const original = (await app.read()).play.druid!;
    await board.send(damage(0, 4));
    const first = await history.latest();
    await board.send(damage(0, 24));
    const second = await history.latest();
    await app.command({ kind: 'druid', action: { kind: 'maintain' }, expected: (await app.read()).revisions }).expect(200);
    expect((await app.read()).play.druid!.shape!.concentrationSaves).toEqual([12]);
    if (kind === 'undo') {
      await history.reverse(second, 'undo');
      await history.reverse(first, 'undo');
    }
    for (const direction of [kind, 'redo', kind] as const) {
      const preview = await history.reverse(cast, direction);
      expect(preview.kept).toBeUndefined();
      const saved = await app.read();
      const active = direction === 'redo';
      expect(app.pool(saved).current).toBe(active ? 0 : 1);
      expect(saved.vitals.tempHp).toBe(active ? (kind === 'undo' ? 66 : 38) : 0);
      expect(saved.play.druid?.shape).toEqual(active ? original.shape : undefined);
      expect(saved.play.druid?.clocks).toEqual(active ? original.clocks : undefined);
    }
  });

  async function guardianHistory() {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    const adjust = (tempHp: number) => board.send({ type: 'setTempHp', values: { targetId: 0, tempHp, correction: true } });
    const check = async (tempHp = 0) => {
      const saved = await app.read();
      expect(saved.play.druid?.shape).toBeUndefined();
      expect(saved.vitals.tempHp).toBe(tempHp);
      expect(board.state.effects?.applications ?? []).toHaveLength(0);
      expect(board.state.effects?.pending ?? []).toHaveLength(0);
    };
    const repair = async () => {
      const end = await history.latest();
      // Supply another charge, overwrite the stored Beast, then take the new casting back.
      const row = await readPcSheetRow(dnd5ePool, app.id);
      delete row.play!.spent[app.pool(await app.read()).id];
      await storePcPlay(dnd5ePool, app.id, row.play, { play: row.playRevision + 1, carry: row.carryRevision });
      const ready = await app.read();
      await board.send({ type: 'useDruid', values: { targetId: 0, command: {
        kind: 'druid', action: app.action(ready, 'Giant Owl'), expected: ready.revisions,
      } } });
      await history.reverse(await history.latest(), 'undo');
      expect((await history.reverse(end, 'undo')).boardReview).toBeDefined();
      await check();
      return end;
    };
    return { app, board, history, adjust, repair, check };
  }

  test('the end of a linked Beast depends on its effect and precedes a separate removal', async () => {
    const { app, board, history, adjust } = await guardianHistory();
    await history.link();
    const linked = await app.read();
    const link = await history.latest();
    await adjust(0);
    const zero = await history.latest();
    await history.blockedBy(link, 'undo', zero);
    await history.remove();
    const removal = await history.latest();
    await history.blockedBy(zero, 'undo', removal);
    await history.reverse(removal, 'undo');
    await history.reverse(zero, 'undo');
    await history.blockedBy(removal, 'redo', zero);
    expect(board.state.entityStates[0].tempHp).toBe(66);
    expect((await app.read()).play.druid).toEqual(linked.play.druid);
    await history.reverse(link, 'undo');
    expect(board.state.entityStates[0].tempHp).toBe(66);
    expect((await app.read()).play.druid?.shape?.boardLink).toBeUndefined();
    for (const id of [link, zero, removal]) await history.reverse(id, 'redo');
    expect(board.state.entityStates[0].tempHp).toBe(0);
    expect(board.state.effects!.applications).toHaveLength(0);
    expect((await app.read()).play.druid?.shape).toBeUndefined();
  });

  test('an effect removed after Undo of the last HP can be redone on its own', async () => {
    const { board, history, adjust, check } = await guardianHistory();
    await history.link();
    await adjust(0);
    await history.reverse(await history.latest(), 'undo');
    await history.remove();
    const removal = await history.latest();
    await check();
    await history.reverse(removal, 'undo');
    expect(board.state.entityStates[0].tempHp).toBe(66);
    await history.reverse(removal, 'redo');
    await check();
  });

  test('the reviewed repair of a live effect commits after the stored Beast changes', async () => {
    const { board, history, adjust, repair, check } = await guardianHistory();
    await history.link();
    const linked = board.state.effects?.applications;
    await adjust(0);
    expect(board.state.effects?.applications).toHaveLength(1);
    const end = await repair();
    await history.reverse(end, 'redo');
    expect(board.state.effects?.applications).toEqual(linked);
    await history.reverse(end, 'undo');
    await check();
  });

  test.each(['grant first', 'effect first', 'grant between', 'only the edit'])('Redo respects a suspended live effect repair · %s', async order => {
    const { board, history, adjust, repair, check } = await guardianHistory();
    await history.link();
    const link = await history.latest();
    const [{ id, revision }] = board.state.effects!.applications;
    await board.send({ type: 'effect', values: { type: 'edit', applicationId: id, revision, overrides: { reference: 'Shape' } } });
    const edit = await history.latest();
    await adjust(0);
    const before = structuredClone(board.state.effects?.applications);
    const end = await repair();
    await history.reverse(edit, 'undo');
    if (order !== 'only the edit') await history.reverse(link, 'undo');
    await check();
    const redo = order === 'grant first' ? [end, link, edit] : order === 'effect first' ? [link, edit, end]
      : order === 'grant between' ? [link, end, edit] : [end, edit];
    for (const original of redo.slice(0, -1)) {
      await history.reverse(original, 'redo');
      await check();
      expect(board.state.entityStates[0].isConcentrating).toBe(false);
    }
    await history.reverse(redo.at(-1)!, 'redo');
    expect(board.state.effects?.applications).toEqual(before);
    expect(board.state.entityStates[0].isConcentrating).toBe(true);
    await history.reverse(link, 'rewind');
    await check();
  });

  test.each(['damage', 'correction'] as const)('a repaired Polymorph balance permits earlier %s to be undone and redone', async kind => {
    const { board, history, adjust, repair, check } = await guardianHistory();
    if (kind === 'damage') await board.send(damage(0, 1));
    else await adjust(65);
    const start = await history.latest();
    if (kind === 'damage') await board.send(damage(0, 4));
    else await adjust(61);
    const hit = await history.latest();
    expect(board.state.entityStates[0].tempHp).toBe(61);
    await adjust(0);
    const end = await repair();
    await history.reverse(hit, 'undo');
    await check();
    await history.blockedBy(end, 'redo', hit);
    await history.reverse(start, 'undo');
    await check();
    for (const id of [start, hit, end]) {
      await history.reverse(id, 'redo');
      await check();
    }
  });

  test('a repaired Polymorph grant permits Rewind through the earlier hits and preserves a later grant at Redo', async () => {
    const { board, history, adjust, repair, check } = await guardianHistory();
    await board.send(damage(0, 1));
    const start = await history.latest();
    await board.send(damage(0, 4));
    const hit = await history.latest();
    await adjust(0);
    const end = await repair();
    await adjust(8);
    const later = await history.latest();
    await history.blockedBy(hit, 'undo', later);
    const rewind = await history.reverse(start, 'rewind');
    expect(rewind.targets.map(row => row.operationId)).toEqual([start, hit, later]);
    await check();
    await history.reverse(start, 'redo');
    await check(8);
    await history.reverse(later, 'undo');
    await check();
    await history.reverse(end, 'redo');
    await check();
  });

  test.each(['correction', 'pending check'])('a repaired link and grant can be unwound across an effect edit and a %s', async kind => {
    const { board, history, adjust, repair, check } = await guardianHistory();
    await history.link();
    const link = await history.latest();
    const [{ id, revision }] = board.state.effects!.applications;
    await board.send({ type: 'effect', values: { type: 'edit', applicationId: id, revision, overrides: { reference: 'Shape' } } });
    const edit = await history.latest();
    if (kind === 'correction') await adjust(61);
    else await board.send(damage(0, 5));
    const change = await history.latest();
    expect(board.state.effects?.pending).toHaveLength(kind === 'correction' ? 0 : 1);
    await history.remove();
    const end = await repair();
    for (const writer of [change, edit, link]) {
      await history.reverse(writer, 'undo');
      await check();
    }
    for (const writer of [link, edit, change, end]) {
      await history.reverse(writer, 'redo');
      await check();
    }
  });

  test.each(['damaged', 'corrected', 'replaced', 'kept'] as const)('rewinding through two Beasts drops a lost casting and only its own HP (%s)', async grant => {
    const app = await world('Exalted');
    if (grant === 'kept') await app.command({ kind: 'setTempHp', hp: 8, expected: app.before.revisions }).expect(200);
    const ready = await app.read();
    await app.command({ kind: 'druid', expected: ready.revisions,
      action: { ...app.action(ready, 'Guardian Wolf'), ...(grant === 'kept' && { keepTemp: true as const }) } }).expect(200);
    const { board, encounterId } = await startFormCombat(app);
    const link = () => board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Armor spell', concentration: true } } });
    await link();
    if (grant === 'damaged') await board.send(damage(0, 4));
    if (grant === 'corrected') await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 13, correction: true } });
    if (grant === 'replaced') await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 66 } });
    const expected = grant === 'kept' ? 8 : grant === 'replaced' ? 66 : 0;
    const [{ id, revision }] = board.state.effects!.applications;
    await board.send({ type: 'effect', values: { type: 'remove', applicationId: id, revision } });
    expect((await app.read()).vitals.tempHp).toBe(expected);
    const url = `/api/dnd5e/encounters/${encounterId}/history`;
    const history = (await asToken(app.http.get(url), app.gm.token).expect(200)).body as EncounterHistory;
    const anchor = history.entries[0].operationId;
    // Give this fixture a second charge without closing combat. The next casting replaces the one stored Beast.
    const pool = app.pool(await app.read()).id;
    const row = await readPcSheetRow(dnd5ePool, app.id);
    delete row.play!.spent[pool];
    await storePcPlay(dnd5ePool, app.id, row.play, { play: row.playRevision + 1, carry: row.carryRevision });
    const sheet = await app.read();
    await board.send({ type: 'useDruid', values: { targetId: 0, command: {
      kind: 'druid', action: app.action(sheet, 'Giant Owl'), expected: sheet.revisions,
    } } });
    await link();
    expect((await app.read()).calculated.druidForm?.name).toBe('Giant Owl');
    for (const kind of ['rewind', 'redo', 'rewind'] as const) {
      const response = await asToken(app.http.get(`${url}/${anchor}/rewind-preview`), app.gm.token).query({ kind }).expect(200);
      expect(response.text).not.toMatch(/keptFields|guardianAt|guardianTemp|boardLink|Giant Owl|Guardian Wolf/);
      const review = response.body as RewindPreview;
      if (!review.ok) throw new Error(JSON.stringify(review));
      await board.send({ type: 'history', values: review.preview });
      const restored = await app.read();
      expect(board.state.entityStates[0].isConcentrating).toBe(false);
      expect(board.state.effects!.applications).toHaveLength(0);
      expect(board.state.effects!.pending).toHaveLength(0);
      expect(restored.play.druid?.shape).toBeUndefined();
      expect(restored.play.druid?.clocks).toBeUndefined();
      expect(restored.play.spent[pool]).toBe(1);
      expect(restored.vitals.tempHp).toBe(kind === 'redo' ? 0 : expected);
    }
  });

  test('replacing the linked concentration ends Polymorph, even when the board still says concentrating', async () => {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const { board, correct } = await startFormCombat(app);
    await board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Armor spell', concentration: true } } });
    await board.send(damage(0, 4));
    const before = await app.read();
    expect(before.vitals.tempHp).toBe(62);
    expect(before.play.druid?.shape?.concentrationSaves).toBeUndefined();
    await board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Other spell', concentration: true }, concentration: 'replace',
      replaces: heldConcentration(board.state.effects!, 0) } });
    expect(board.state.entityStates[0].isConcentrating).toBe(true);
    const ended = await app.read();
    expect(ended.play.druid?.shape).toBeUndefined();
    expect(ended.vitals.tempHp).toBe(0);
    await correct(true);
    const restored = await app.read();
    expect(restored.play.druid?.shape).toEqual(before.play.druid?.shape);
    expect(restored.vitals.tempHp).toBe(62);
  });

  test.each(['resetEncounter', 'endCombat'] as const)('%s carries the source of the returning temporary HP', async finish => {
    const app = await world('Exalted');
    await app.cast(app.before, 'Guardian Wolf').expect(200);
    const { board, encounterId } = await startFormCombat(app);
    expect(JSON.stringify(await app.read())).not.toContain('guardianOnReset');
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 66 } });
    const replaced = await app.read();
    expect(replaced.play.druid?.shape?.guardianTemp).toBeUndefined();
    await app.command({ kind: 'setInspiration', inspired: true, expected: replaced.revisions }).expect(200);
    await board.send(await reviewed(encounterId, finish));
    const released = await app.read();
    expect(released.vitals.tempHp).toBe(66);
    expect(released.play.druid?.shape?.guardianTemp).toBe(finish === 'resetEncounter' ? true : undefined);
    await app.command({ kind: 'druid', action: { kind: 'leave' }, expected: released.revisions }).expect(200);
    const back = await app.read();
    expect(back.vitals.tempHp).toBe(finish === 'resetEncounter' ? 0 : 66);
    expect(app.pool(back).current).toBe(0);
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
    expect(shape.vitals).toMatchObject({ currentHp: before.vitals.currentHp, maxHp: before.vitals.maxHp, tempHp: hp });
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
