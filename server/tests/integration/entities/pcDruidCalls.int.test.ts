import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcLevelRecord, PcSheet, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildSpellListLookup, type FiveEToolsSpell } from 'src/imports/5etools/convert/spell-converter.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function summons() {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB']) });
  const druid = await app.option('class', 'Druid');
  const incoming = ['xphb', 'au'].flatMap(book => {
    type Printing = FiveEToolsSpell & { name: string; level: number; source: string };
    const raw = JSON.parse(readFileSync(join(pinnedData, `spells/spells-${book}.json`), 'utf8')) as { spell: Printing[] };
    return raw.spell.filter(spell => ['Giant Insect', 'Summon Dinosaur', 'Summon Beast',
      'Awaken', 'Augury', 'Speak with Animals', 'Entangle', 'Cure Wounds', 'Plant Growth'].includes(spell.name));
  });
  const listLookup = buildSpellListLookup(JSON.parse(readFileSync(join(pinnedData, 'generated/gendata-spell-source-lookup.json'), 'utf8')));
  const { results } = await import5eToolsSpells(incoming, { listLookup });
  expect(results).toHaveLength(9);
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
  test('the chosen body, HP survive reload, replacement is atomic and a rest ends the spell', async () => {
    const app = await summons();
    const first = await app.read();
    const calls = app.spells.filter(spell => /^(Summon|Giant)/.test(spell.name));
    expect(first.druidCalls?.slice().sort()).toEqual(calls.map(spell => spell.id).sort());
    await app.cast(first, 'Giant Insect', 5, 3).expect(409);
    await app.cast(first, 'Giant Insect', 5, 4).expect(400);
    await app.cast(first, 'Giant Insect', 5, 1).expect(200);
    const spider = await app.read();
    expect(spider.play.druid?.called).toMatchObject({ kind: 'insect', hp: 40, rank: 5, choice: 1 });
    expect(spider.play.spent['slot:5']).toBe(1);
    await app.command({ kind: 'druid', action: { kind: 'calledHp', hp: 32 }, expected: spider.revisions }).expect(200);
    const hurt = await app.read();
    expect(hurt.play.druid?.called?.hp).toBe(32);
    await app.cast(spider, 'Summon Dinosaur', 7, 2).expect(409);
    await app.cast(hurt, 'Summon Dinosaur', 7, 2).expect(200);
    const dinosaur = await app.read();
    expect(dinosaur.play.druid?.called).toMatchObject({ kind: 'dinosaur', hp: 70, rank: 7, choice: 2 });
    await app.command({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: dinosaur.revisions }).expect(200);
    const ended = await app.read();
    expect(ended.play.druid?.called).toBeUndefined();
    expect(ended.play.spent).toMatchObject({ 'slot:5': 1, 'slot:7': 1 });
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
});
