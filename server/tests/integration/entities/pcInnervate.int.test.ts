import { existsSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import type { PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { INNERVATE_SLOT } from 'shared/domain/encounters/dnd5e/pcDruid/innervate.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

const pool = (sheet: PcSheet) => sheet.calculated.pools.find(row => row.id === INNERVATE_SLOT);

describe.skipIf(!existsSync(pinnedData))('receiving Innervate on another caster’s own sheet', () => {
  test('a Wizard without level 4 slots confirms, spends on a prepared spell, releases and rests', async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(['wizard', 'XPHB']) });
    const wizard = await app.option('class', 'Wizard');
    const { build } = await app.read();
    const classId = 'wizard' as PcClassId;
    const spells = await Promise.all(['Shield', 'Sleep'].map(async (name, index) => ({
      id: name, name, spellId: await app.createSpell(name, false, 1, false, 'XPHB', ['Wizard']),
      source: 'XPHB', level: 1, availability: index ? 'preparable' : 'alwaysPrepared',
    })));
    await app.save({ expectedRevision: 0, acquire: [{ optionId: wizard.id, classId, keys: [`${wizard.id}:classRules:class`] }], build: { ...build, startingClassId: classId,
      classes: [{ id: classId, origin: pcBuildOrigin(wizard), hitDie: 6, level: 5 }],
      levels: Array.from({ length: 5 }, (_, i) => ({ level: i + 1, classId, spells: [] })),
      spellSources: [{ id: classId, classId, origin: { name: 'Wizard' }, ability: 'int', spells }],
    } }).expect(200);
    const initial = await app.read();
    const receive = (sheet: PcSheet) => app.command({ kind: 'druid', expected: sheet.revisions,
      action: { kind: 'receiveInnervate', confirmed: true } });
    const release = (sheet: PcSheet, at: number) => app.command({ kind: 'druid', expected: sheet.revisions,
      action: { kind: 'releaseInnervate', at, confirmed: true } });
    const cast = (sheet: PcSheet, spellId: string) => app.command({ kind: 'cast', sourceId: classId, spellId,
      payment: { kind: 'slot', poolId: INNERVATE_SLOT }, expected: sheet.revisions });
    await app.command({ kind: 'druid', action: { kind: 'receiveInnervate' }, expected: initial.revisions }).expect(400);
    await app.command({ kind: 'druid', action: { kind: 'receiveInnervate', confirmed: true, targetId: 2 },
      expected: initial.revisions }).expect(400);
    await receive(initial).expect(200);
    await receive(initial).expect(409);
    const given = await app.read();
    expect(given.play.druid).toBeUndefined();
    expect(pool(given)).toMatchObject({ current: 1, slotLevel: 4, slotFor: ['Shield'] });
    await cast(given, 'Sleep').expect(409);
    await receive(given).expect(200);
    const twice = await app.read();
    expect(pool(twice)?.current).toBe(2);
    await cast(twice, 'Shield').expect(200);
    const used = await app.read();
    expect(pool(used)).toMatchObject({ current: 1, spent: 1 });
    expect(used.calculated.pools.filter(row => row.kind === 'slot')).toEqual(initial.calculated.pools.filter(row => row.kind === 'slot'));
    await app.command({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: used.revisions }).expect(200);
    const rested = await app.read();
    expect(pool(rested)?.current).toBe(1);
    await release(rested, twice.play.innervate![0].at).expect(409);
    await release(rested, twice.play.innervate![1].at).expect(200);
    const removed = await app.read();
    expect(pool(removed)).toBeUndefined();
    await cast(removed, 'Shield').expect(409);
    await receive(removed).expect(200);
    const again = await app.read();
    expect(pool(again)?.current).toBe(1);
    await app.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: again.revisions }).expect(200);
    const cleared = await app.read();
    expect(pool(cleared)).toBeUndefined();
    expect(cleared.play.innervate).toBeUndefined();
    expect(cleared.play.spent[INNERVATE_SLOT]).toBeUndefined();
  });
});
