import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcLevelRecord, PcSheet, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildSpellListLookup, type FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { asToken } from '../../support/http.js';
import { startFormCombat } from '../../support/checkLiveForm.js';
import { addEntity, damage } from '../../fixtures/encounters.js';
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
