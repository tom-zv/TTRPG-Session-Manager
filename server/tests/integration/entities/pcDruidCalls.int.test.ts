import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { EncounterHistory, RewindPreview } from 'shared/DTO/encounterHistory.js';
import type { PcLevelRecord, PcSheet, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildSpellListLookup, type FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { asToken } from '../../support/http.js';
import { formHistory, startFormCombat } from '../../support/checkLiveForm.js';
import { addEntity, damage, encounterRequest } from '../../fixtures/encounters.js';
import { emitWithAck } from '../../support/socket.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function summons() {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB']) });
  const druid = await app.option('class', 'Druid');
  const incoming = ['xphb', 'au'].flatMap(book => {
    type Printing = FiveEToolsSpell & { name: string; level: number; source: string };
    const raw = JSON.parse(readFileSync(join(pinnedData, `spells/spells-${book}.json`), 'utf8')) as { spell: Printing[] };
    return raw.spell.filter(spell => ['Giant Insect', 'Conjure Minor Elementals', 'Summon Dinosaur', 'Summon Beast',
      'Awaken', 'Augury', 'Speak with Animals', 'Entangle', 'Cure Wounds', 'Plant Growth'].includes(spell.name));
  });
  const listLookup = buildSpellListLookup(JSON.parse(readFileSync(join(pinnedData, 'generated/gendata-spell-source-lookup.json'), 'utf8')));
  const { results } = await import5eToolsSpells(incoming, { listLookup });
  expect(results).toHaveLength(10);
  const next = app.levelTo(await app.read(), druid, 13);
  next.build.classes[0].origin = pcBuildOrigin(druid);
  const sourceId = 'druid' as PcSpellSourceId;
  const level: PcLevelRecord = next.build.levels[12];
  const spells = incoming.filter(spell => spell.name !== 'Speak with Animals').map((spell, i) => {
    const spellId = results.find(row => row.name === spell.name)?.spellId;
    if (!spellId) throw new Error(JSON.stringify(results));
    level.spells.push(spellId);
    return { id: `copy-${i}` as PcSpellId, spellId, level: spell.level, name: spell.name, source: spell.source,
      availability: 'preparable' as const };
  });
  next.build.spellSources.push({ id: sourceId, classId: ID, origin: { name: 'Druid', catalogId: druid.id }, ability: 'wis', spells });
  await app.saved(next.acquire, { build: next.build });
  for (const spell of spells) {
    await app.command({ kind: 'setPrepared', sourceId, spellId: spell.id, prepared: true, expected: (await app.read()).revisions }).expect(200);
  }
  const copy = (name: string) => spells.find(spell => spell.name === name)!;
  const cast = (sheet: PcSheet, name: string, rank: number | 'ritual', druidChoice?: number) => {
    const spell = sheet.calculated.spells.find(row => row.name === name)!;
    return app.command({ kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, expected: sheet.revisions, druidChoice,
      payment: rank === 'ritual' ? { kind: 'ritual' } : { kind: 'slot', poolId: `slot:${rank}` } });
  };
  const hide = (name: string) => asToken(app.http.put(`/api/dnd5e/spells/${copy(name).spellId}/visibility?campaignId=${app.campaign.id}`), app.gm.token)
    .send({ scope: 'campaign', hidden: true }).expect(200);
  return { ...app, spells, cast, hideSpell: hide, copy };
}

describe.skipIf(!existsSync(pinnedData))('a Druid casts imported summons through the ordinary spell command', () => {
  test('the chosen body, HP and concentration survive reload, replacement is atomic and a rest ends the spell', async () => {
    const app = await summons();
    const first = await app.read();
    const calls = app.spells.filter(spell => /^(Summon|Conjure|Giant)/.test(spell.name));
    expect(first.druidCalls?.slice().sort()).toEqual(calls.map(spell => spell.id).sort());
    await app.cast(first, 'Giant Insect', 5, 3).expect(409);
    await app.cast(first, 'Giant Insect', 5, 4).expect(400);
    await app.cast(first, 'Giant Insect', 5, 1).expect(200);
    const spider = await app.read();
    expect(spider.play.druid?.call).toMatchObject({ kind: 'insect', hp: 40, rank: 5, choice: 1 });
    expect(spider.play.spent['slot:5']).toBe(1);
    await app.command({ kind: 'druid', action: { kind: 'callHp', hp: 32 }, expected: spider.revisions }).expect(200);
    const hurt = await app.read();
    expect(hurt.play.druid?.call?.hp).toBe(32);
    await app.cast(spider, 'Summon Dinosaur', 7, 2).expect(409);
    await app.cast(hurt, 'Summon Dinosaur', 7, 2).expect(200);
    const dinosaur = await app.read();
    expect(dinosaur.play.druid?.call).toMatchObject({ kind: 'dinosaur', hp: 70, rank: 7, choice: 2 });
    expect(dinosaur.play.druid?.clocks).toEqual([{ effect: 'call', rounds: 600 }]);
    await app.cast(dinosaur, 'Conjure Minor Elementals', 6).expect(200);
    const next = await app.read();
    expect(next.play.druid?.call).toMatchObject({ kind: 'minor', rank: 6 });
    expect(next.play.druid?.call?.hp).toBeUndefined();
    await app.command({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: next.revisions }).expect(200);
    const ended = await app.read();
    expect(ended.play.druid?.call).toBeUndefined();
    expect(ended.play.spent).toMatchObject({ 'slot:5': 1, 'slot:6': 1, 'slot:7': 1 });
  });

  test('a form from a stale menu for a now-hidden spell cannot spend a slot', async () => {
    const app = await summons();
    const first = await app.read();
    expect(first.druidCalls).toContain(app.copy('Giant Insect').id);
    await app.hideSpell('Giant Insect');
    await app.cast(first, 'Giant Insect', 5, 0).expect(409);
    const saved = await app.read();
    expect(saved.druidCalls).not.toContain(app.copy('Giant Insect').id);
    expect(saved.play).toEqual(first.play);
  });

  test.each([false, true])('Ritual, minute and hour casts replace a summon, including while bound = %s', async live => {
    const app = await summons();
    if (live) await startFormCombat(app);
    const cast = async (name: string, rank: number | 'ritual', choice?: number) => {
      await app.cast(await app.read(), name, rank, choice).expect(200);
      return app.read();
    };
    const first = await cast('Summon Beast', 2, 1);
    expect(first.context.authority.kind).toBe(live ? 'live' : 'persistent');
    const held = first.play.druid?.call;
    expect(held?.kind).toBe('beast');
    for (const [name, rank] of [['Speak with Animals', 1], ['Cure Wounds', 1], ['Plant Growth', 3]] as const) {
      const quick = await cast(name, rank);
      expect(quick.play.druid?.call).toEqual(held);
      expect(quick.play.druid?.clocks).toMatchObject([{ effect: 'call', rounds: 600 }]);
    }
    const ritual = await cast('Speak with Animals', 'ritual');
    expect(ritual.play.druid?.call).toBeUndefined();
    expect(ritual.play.druid?.clocks).toBeUndefined();
    expect(ritual.play.spent['slot:1']).toBe(2);
    await cast('Summon Beast', 2, 2);
    expect((await cast('Awaken', 5)).play.druid?.call).toBeUndefined();
    await cast('Giant Insect', 4, 0);
    expect((await cast('Augury', 2)).play.druid?.call).toBeUndefined();
    await cast('Giant Insect', 4, 1);
    expect((await cast('Entangle', 1)).play.druid?.call).toBeUndefined();
  });

  test.each(['undo', 'rewind'] as const)('%s keeps an answered save and Redo leaves that queue alone', async kind => {
    const app = await summons();
    const { board, encounterId, correct } = await startFormCombat(app);
    await app.cast(await app.read(), 'Summon Beast', 2, 1).expect(200);
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 40 } });
    const maintain = async () => app.command({ kind: 'druid', action: { kind: 'maintain' }, expected: (await app.read()).revisions }).expect(200);
    await board.send(damage(0, 4));
    const url = `/api/dnd5e/encounters/${encounterId}/history`;
    const history = (await asToken(app.http.get(url), app.gm.token).expect(200)).body as EncounterHistory;
    const id = history.entries[0].operationId;
    if (kind === 'rewind') await maintain(); // Older mismatch after the newest step fits.
    await board.send(damage(0, kind === 'rewind' ? 24 : 4));
    if (kind === 'undo') await maintain(); // Remaining [10] now matches the old starting queue.
    await app.command({ kind: 'druid', action: { kind: 'callHp', hp: 20 }, expected: (await app.read()).revisions }).expect(200);
    const group = async (direction: 'rewind' | 'redo') => {
      const result = await asToken(app.http.get(`${url}/${id}/rewind-preview`), app.gm.token).query({ kind: direction }).expect(200);
      expect(result.text).not.toMatch(/keptFields|callHp|concentrationSaves|guardianAt|druid:/);
      const review = result.body as RewindPreview;
      if (!review.ok) throw new Error(JSON.stringify(review));
      await board.send({ type: 'history', values: review.preview });
    };
    const check = async (temp: number) => {
      const sheet = await app.read();
      expect(sheet.vitals.tempHp).toBe(temp);
      expect(sheet.play.druid?.call).toMatchObject({ concentrationSaves: [kind === 'rewind' ? 12 : 10], hp: 20 });
    };
    await check(kind === 'rewind' ? 12 : 32);
    if (kind === 'rewind') await group('rewind');
    else await correct(true);
    await check(kind === 'rewind' ? 40 : 36);
    if (kind === 'rewind') await group('redo');
    else await correct(true);
    await check(kind === 'rewind' ? 12 : 32);
  });

  test('changing a summon’s own HP leaves an unanswered save reversible in both directions', async () => {
    const app = await summons();
    const { board, correct } = await startFormCombat(app);
    await app.cast(await app.read(), 'Summon Beast', 2, 1).expect(200);
    await board.send(damage(0, 1));
    await app.command({ kind: 'druid', action: { kind: 'callHp', hp: 12 }, expected: (await app.read()).revisions }).expect(200);
    await correct(true);
    const restored = (await app.read()).play.druid?.call;
    expect(restored?.hp).toBe(12);
    expect(restored?.concentrationSaves).toBeUndefined();
    await correct(true);
    expect((await app.read()).play.druid?.call).toMatchObject({ hp: 12, concentrationSaves: [10] });
  });

  test('a private check per hit, including temporary HP, follows only the bound character and reverses with damage', async () => {
    const app = await summons();
    const { board, correct, version } = await startFormCombat(app);
    await app.cast(await app.read(), 'Summon Beast', 2, 1).expect(200);
    const pending = async () => (await app.read()).play.druid?.call?.concentrationSaves;
    await board.send(addEntity(app.id));
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 40 } });
    await board.send(damage(1, 1));
    expect(await pending()).toBeUndefined();
    await board.send(damage(0, 25));
    expect(await pending()).toEqual([12]);
    expect((await app.read()).vitals.tempHp).toBe(15);
    await correct(true);
    expect(await pending()).toBeUndefined();
    expect((await app.read()).vitals.tempHp).toBe(40);
    await correct(true);
    await board.waitForVersion(await version());
    expect(await pending()).toEqual([12]);
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 14, correction: true } });
    const earlier = (await app.read()).revisions;
    await board.send(damage(0, 16));
    expect(await pending()).toEqual([12, 10]);
    const maintain = async (expected: PcSheet['revisions'], status: number) => {
      await app.command({ kind: 'druid', action: { kind: 'maintain' }, expected }).expect(status);
    };
    await maintain(earlier, 409);
    await maintain((await app.read()).revisions, 200);
    expect(await pending()).toEqual([10]);
    await maintain((await app.read()).revisions, 200);
    expect(await pending()).toBeUndefined();
    await board.send({ type: 'updateEncounterSettings', values: { patch: { automation: { concentrationChecks: false } } } });
    await board.send(damage(0, 1));
    expect(await pending()).toBeUndefined();
    expect((await app.read()).play.druid?.call?.hp).toBe(30);
  });

  test('recasting the same summon breaks its association with an older board link', async () => {
    const app = await summons();
    const { board } = await startFormCombat(app);
    const cast = async () => app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    const link = () => board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Spirit', concentration: true } } });
    const remove = () => {
      const [{ id, revision }] = board.state.effects!.applications;
      return board.send({ type: 'effect', values: { type: 'remove', applicationId: id, revision } });
    };
    await cast();
    await link();
    await cast();
    await board.send(damage(0, 1));
    await remove();
    expect((await app.read()).play.druid?.call).toMatchObject({ hp: 30, concentrationSaves: [10] });
    await link();
    await remove();
    expect((await app.read()).play.druid?.call).toBeUndefined();
  });

  test.each(['undo', 'rewind'] as const)('%s removes an adopted link without losing the edited HP of the same summon', async kind => {
    const app = await summons();
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    await app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    const cast = await app.read();
    await history.link();
    const anchor = await history.latest();
    const linked = (await app.read()).play.druid!.call!;
    expect(linked.boardLink).toBeDefined();
    await app.command({ kind: 'druid', action: { kind: 'callHp', hp: 12 }, expected: (await app.read()).revisions }).expect(200);
    for (const direction of [kind, 'redo'] as const) {
      await history.reverse(anchor, direction);
      const saved = await app.read();
      const body = direction === 'redo' ? linked : cast.play.druid!.call!;
      expect(saved.play.druid?.call).toEqual({ ...body, hp: 12 });
      expect(saved.play.druid?.clocks).toEqual(cast.play.druid?.clocks);
      expect(saved.play.spent['slot:4']).toBe(1);
      expect(board.state.effects?.applications ?? []).toHaveLength(direction === 'redo' ? 1 : 0);
    }
    await history.remove();
    expect((await app.read()).play.druid?.call).toBeUndefined();
  });

  test.each(['adoption', 'hit'])('rewinding an earlier summon only removes the later summon’s %s', async kind => {
    const app = await summons();
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    const cast = async () => app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    await cast();
    await history.link();
    const anchor = await history.latest();
    await history.remove();
    await cast();
    const newer = (await app.read()).play.druid!;
    if (kind === 'adoption') await history.link();
    else await board.send(damage(0, 1));
    await app.command({ kind: 'druid', action: { kind: 'callHp', hp: 12 }, expected: (await app.read()).revisions }).expect(200);
    const played = (await app.read()).play.druid!;
    expect(kind === 'adoption' ? played.call?.boardLink : played.call?.concentrationSaves).toEqual(
      kind === 'adoption' ? board.state.effects!.applications[0].id : [10]);
    for (const direction of ['rewind', 'redo', 'rewind'] as const) {
      await history.reverse(anchor, direction);
      const saved = await app.read();
      expect(saved.play.druid?.call).toEqual({ ...(direction === 'redo' ? played.call : newer.call), hp: 12 });
      expect(saved.play.druid?.clocks).toEqual(newer.clocks);
      expect(saved.play.spent['slot:4']).toBe(2);
      expect(board.state.effects?.applications ?? []).toHaveLength(direction === 'redo' && kind === 'adoption' ? 1 : 0);
    }
  });

  test.each(['cast', 'hit', 'removal'] as const)('Redo restores Entangle after the adopting summon ends · %s', async later => {
    const app = await summons();
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    await board.send(addEntity(app.id));
    await app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    await board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 1 }],
      preset: { name: 'Entangle', concentration: true, conditions: [{ name: 'restrained' }] } } });
    const link = await history.latest();
    const applied = structuredClone(board.state.effects!.applications);
    const linked = await app.read();
    expect(linked.play.druid?.call?.boardLink).toBe(applied[0].id);
    if (later === 'cast') await app.cast(linked, 'Entangle', 1).expect(200);
    if (later === 'hit') await app.command({ kind: 'druid', action: { kind: 'endCall' }, expected: linked.revisions }).expect(200);
    if (later === 'removal') await app.cast(linked, 'Giant Insect', 4, 1).expect(200);
    const before = await app.read();
    expect(before.play.druid?.call?.boardLink).toBeUndefined();
    expect(board.state.effects!.applications).toEqual(applied);
    if (later === 'hit') await board.send(damage(0, 4));
    if (later === 'removal') await history.remove();
    const follow = later === 'cast' ? undefined : await history.latest();
    const expected = structuredClone(board.state.effects);
    if (follow) await history.reverse(follow, 'undo');
    await history.reverse(link, 'undo');
    expect(board.state.effects!.applications).toHaveLength(0);
    await history.reverse(link, 'redo');
    const restored = structuredClone(board.state);
    if (follow) await history.reverse(follow, 'redo');
    expect(board.state.effects).toEqual(expected);
    expect(restored.effects!.applications).toEqual(applied);
    expect(restored.entityStates[0].isConcentrating).toBe(true);
    expect(restored.entityStates[1].conditions).toMatchObject([{ name: 'restrained' }]);
    const saved = await app.read();
    expect(saved.play.druid).toEqual(before.play.druid);
    expect(saved.play.spent).toEqual(before.play.spent);
  });

  test('undoing the answer cannot restore a prompt without its repaired link', async () => {
    const app = await summons();
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    const cast = async () => app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    await cast();
    await history.link();
    const link = await history.latest();
    await board.send(damage(0, 4));
    const hit = await history.latest();
    const [due] = board.state.effects!.pending;
    await board.send({ type: 'effect', values: { type: 'resolve', resolutions: [
      { pendingId: due.id, revision: due.revision, outcome: 'success' },
    ] } });
    const answer = await history.latest();
    await history.remove();
    const removal = await history.latest();
    await cast();
    const current = (await app.read()).play.druid!;
    const check = async () => {
      expect(board.state.effects!.applications).toHaveLength(0);
      expect(board.state.effects!.pending).toHaveLength(0);
      const saved = await app.read();
      expect(saved.play.druid).toEqual(current);
      expect(saved.play.spent['slot:4']).toBe(2);
    };
    for (const id of [removal, answer]) {
      await history.reverse(id, 'undo');
      await check();
    }
    // The answer wrote the pending checks that removal read.
    await history.blockedBy(removal, 'redo', answer);
    for (const id of [hit, link]) {
      await history.reverse(id, 'undo');
      await check();
    }
    for (const id of [link, hit, answer, removal]) {
      await history.reverse(id, 'redo');
      await check();
    }
    await history.reverse(answer, 'rewind');
    await check();
  });

  test.each(['undo', 'rewind'] as const)('a repaired summon link still permits %s of its earlier writer and the exact Redo', async kind => {
    const app = await summons();
    const { board, encounterId } = await startFormCombat(app);
    const history = formHistory(app, board, encounterId);
    const cast = async () => app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    await cast();
    await board.send({ type: 'setTempHp', values: { targetId: 0, tempHp: 24 } });
    const start = await history.latest();
    await history.link();
    const applied = await history.latest();
    await history.remove();
    const removed = await history.latest();
    await cast();
    const newer = (await app.read()).play.druid!.call;
    expect((await history.reverse(removed, 'undo')).boardReview).toBeDefined();
    const check = async (hp: number, hit = false) => {
      const saved = await app.read();
      expect(saved.vitals.tempHp).toBe(hp);
      expect(saved.play.druid?.call).toEqual(hit ? { ...newer, concentrationSaves: [10] } : newer);
      expect(saved.play.spent['slot:4']).toBe(2);
      expect(board.state.effects?.applications ?? []).toHaveLength(0);
    };
    await check(24);
    if (kind === 'rewind') {
      await board.send(damage(0, 1));
      await history.blockedBy(applied, 'undo', await history.latest());
    } else {
      // The earlier grant never touched the link and must not expose it.
      await history.reverse(start, 'undo');
      await check(0);
      await history.reverse(start, 'redo');
      await check(24);
    }
    const anchor = kind === 'rewind' ? start : applied;
    await history.reverse(anchor, kind);
    await check(kind === 'rewind' ? 0 : 24);
    if (kind === 'undo') {
      await history.blockedBy(removed, 'redo', applied);
      await history.reverse(start, 'undo');
      await check(0);
      await history.reverse(start, 'redo');
    }
    await history.reverse(anchor, 'redo');
    await check(kind === 'rewind' ? 23 : 24, kind === 'rewind');
    await history.reverse(anchor, kind);
    await check(kind === 'rewind' ? 0 : 24);
    await history.reverse(anchor, 'redo');
    await check(kind === 'rewind' ? 23 : 24, kind === 'rewind');
    if (kind === 'undo') {
      await history.reverse(removed, 'redo');
      await check(24);
    }
  });

  test('Undo of a lost board link cannot attach it to a later unlinked casting of the same spell', async () => {
    const app = await summons();
    const { board, correct, encounterId } = await startFormCombat(app);
    const cast = async () => app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    await cast();
    await board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Spirit', concentration: true } } });
    const [{ id, revision }] = board.state.effects!.applications;
    await board.send({ type: 'effect', values: { type: 'remove', applicationId: id, revision } });
    const history = (await asToken(app.http.get(`/api/dnd5e/encounters/${encounterId}/history`), app.gm.token).expect(200)).body as EncounterHistory;
    const proposal = history.entries[0].correction;
    if (!proposal?.ok) throw new Error(JSON.stringify(proposal));
    expect(proposal.preview).not.toHaveProperty('boardReview');
    await cast();
    expect(board.state.version).toBe(proposal.preview.version);
    expect(await emitWithAck(board.socket, 'encounter:request', encounterRequest([{ type: 'history', values: proposal.preview }],
      { encounterId, baseVersion: proposal.preview.version }))).toMatchObject({ success: false });
    const current = (await app.read()).play.druid?.call;
    expect(current?.hp).toBe(30);
    expect(current?.boardLink).toBeUndefined();
    for (let i = 0; i < 3; i++) {
      await correct(true);
      expect(board.state.effects!.applications).toHaveLength(0);
      expect((await app.read()).play.druid?.call).toEqual(current);
    }
  });

  test('a linked board check is not duplicated, and loss, Undo and Redo change the summon once', async () => {
    const app = await summons();
    const { board, correct } = await startFormCombat(app);
    await app.cast(await app.read(), 'Giant Insect', 4, 1).expect(200);
    await board.send({ type: 'effect', values: { type: 'apply', source: 0, targets: [{ instanceId: 0 }],
      preset: { name: 'Summoned spirit', concentration: true } } });
    await board.send(damage(0, 2));
    expect(board.state.effects?.pending).toHaveLength(1);
    const [check] = board.state.effects!.pending;
    const before = (await app.read()).play.druid?.call;
    expect(before?.hp).toBe(30);
    expect(before?.concentrationSaves).toBeUndefined();
    await board.send({ type: 'effect', values: { type: 'resolve', resolutions: [
      { pendingId: check.id, revision: check.revision, outcome: 'failure' },
    ] } });
    expect((await app.read()).play.druid?.call).toBeUndefined();
    await correct(true);
    expect((await app.read()).play.druid?.call).toEqual(before);
    await correct(true);
    expect((await app.read()).play.druid?.call).toBeUndefined();
  });
});
