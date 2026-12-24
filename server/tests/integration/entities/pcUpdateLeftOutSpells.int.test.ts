import { describe, expect, test } from 'vitest';
import type { PcBuild, PcSheet, PcSpellId } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { classRules, ID, setup } from '../../support/pcAcquireSetup.js';
import { asToken } from '../../support/http.js';

// Update of an option whose own record did not change: a fixed spell it grants that the campaign could not use when the
// option was taken or last updated is offered once it can. A player is told nothing about it until then.

const HIDDEN = 'Hidden Rune';
const lines = (...spells: [string, number?][]) => spells.map(([name, level]) => ({ name, source: 'ironvale', mode: 'known' as const, ...(level ? { level } : {}) }));

async function world(keptFrom: 'hidden' | 'elsewhere' = 'hidden') {
  const made = await setup();
  const { http, gm, campaign, elsewhere } = made;
  await made.createSpell('Rune Veil');
  const spellId = await made.createSpell(HIDDEN);
  const path = `/api/dnd5e/spells/${spellId}`;
  const shown = (on: boolean) => keptFrom === 'hidden'
    ? asToken(http.put(`${path}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: !on }).expect(200)
    : asToken(http.put(`${path}/campaigns?campaignId=${elsewhere.id}`), gm.token).send({ campaignIds: on ? [elsewhere.id, campaign.id] : [elsewhere.id] }).expect(200);
  const gift = await made.detail((await made.create({ kind: 'feat', name: 'Runic Gift', description: 'A gift.', metadata: { spellSuggestions: lines(['Rune Veil'], [HIDDEN]) } })).id);
  const ref = () => made.read().then(sheet => `feature:${sheet.build.features[0].id}` as const);
  const veil = `${gift.id}:spell:rune veil|ironvale`;
  const rune = `${gift.id}:spell:hidden rune|ironvale`;
  /** The player takes the feat, with the lines of the spells given. */
  const take = async (...keys: string[]) => {
    const { build, revisions } = await made.read();
    return (await made.save({ expectedRevision: revisions.build, build, acquire: [{ optionId: gift.id, keys: [`${gift.id}:feature:${gift.id}`, ...keys] }] }, made.owner.token).expect(200)).body as PcSheet;
  };
  const state = async (token = made.owner.token) => (await made.read(token)).catalogStates?.[await ref()];
  const update = async (keys?: string[]) => (await made.command({
    kind: 'refreshOrigin', originRef: await ref(), ...(keys ? { keys } : {}), expected: { build: (await made.read()).revisions.build },
  }).expect(200)).body as PcSheet;
  const names = async () => (await made.read()).build.spellSources.flatMap(source => source.spells.map(spell => spell.name)).sort();
  const resave = async (build?: (build: PcBuild) => PcBuild) => {
    const sheet = await made.read(made.owner.token);
    const next = build?.(sheet.build) ?? { ...sheet.build, story: { ...sheet.build.story, notes: `${sheet.revisions.build}` } };
    await made.save({ expectedRevision: sheet.revisions.build, build: next }, made.owner.token).expect(200);
  };
  return { ...made, gift, shown, veil, rune, take, state, update, names, resave };
}

function expectNothingSaid(sheet: PcSheet) {
  const text = JSON.stringify(sheet);
  expect(text.toLowerCase()).not.toContain(HIDDEN.toLowerCase());
  expect(text).not.toContain('unavailable.');
}

describe('Update after a fixed spell left out as unavailable can be used', () => {
  test.each(['hidden', 'elsewhere'] as const)('a spell %s is not named to anyone, is offered once shown, and Update adds it once', async kept => {
    const made = await world(kept);
    await made.shown(false);
    expectNothingSaid(await made.take(made.veil));
    for (const token of [made.owner.token, made.gm.token]) {
      const sheet = await made.read(token);
      expect(await made.state(token)).toBe('current');
      expectNothingSaid(sheet);
    }
    await made.resave();
    await made.shown(true);
    for (const token of [made.owner.token, made.gm.token]) {
      expect(await made.state(token)).toBe('changed');
      expect(JSON.stringify((await made.read(token)).build)).not.toContain('unavailable.');
    }
    await made.update([made.rune]);
    expect([await made.names(), await made.state()]).toEqual([[HIDDEN, 'Rune Veil'], 'current']);
    expect(JSON.stringify((await made.stored())!.build)).not.toContain('unavailable.');
  });

  test('Update without the line is not offered again', async () => {
    const made = await world();
    await made.shown(false);
    await made.take(made.veil);
    await made.shown(true);
    await made.update();
    expect([await made.names(), await made.state()]).toEqual([['Rune Veil'], 'current']);
  });

  test('an Update while it is still hidden keeps the offer for later', async () => {
    const made = await world();
    await made.shown(false);
    await made.take(made.veil);
    await made.edit(made.gift.id, { description: 'A greater gift.' });
    expectNothingSaid(await made.update());
    expect(await made.state()).toBe('current');
    await made.shown(true);
    expect(await made.state()).toBe('changed');
  });

  test('a spell deleted by hand is not offered again, through a save or an Update', async () => {
    const made = await world();
    await made.take(made.veil, made.rune);
    await made.resave(build => ({ ...build, spellSources: build.spellSources.map(source => ({ ...source, spells: source.spells.filter(spell => spell.name !== HIDDEN) })) }));
    expect(await made.state()).toBe('current');
    await made.edit(made.gift.id, { description: 'A greater gift.' });
    await made.update();
    await made.shown(false);
    await made.resave();
    await made.shown(true);
    expect([await made.names(), await made.state()]).toEqual([['Rune Veil'], 'current']);
  });

  test('a spell the option\'s list already holds by hand is not offered', async () => {
    const made = await world();
    await made.shown(false);
    await made.take(made.veil);
    await made.resave(build => ({ ...build, spellSources: build.spellSources.map(source => ({ ...source,
      spells: [...source.spells, { id: 'own' as PcSpellId, name: HIDDEN, level: 1, availability: 'alwaysPrepared' as const }] })) }));
    await made.shown(true);
    expect(await made.state()).toBe('current');
  });

  test('a class spell of a later level is offered only after the level that grants it is reached', async () => {
    const made = await world();
    await made.shown(false);
    const option = await made.detail((await made.create({ kind: 'class', name: 'Runeguard', description: 'Guards runes.',
      metadata: { ...classRules, spellSuggestions: lines([HIDDEN, 3]) } })).id, made.owner.token);
    const levelTo = async (level: number) => {
      const request = made.levelTo(await made.read(), option, level);
      const acquire = request.acquire.map(entry => ({ ...entry, keys: entry.keys.filter(key => !key.includes(':spell:')) }));
      await made.save({ ...request, acquire }).expect(200);
    };
    const state = async () => (await made.read(made.owner.token)).catalogStates?.[`class:${ID}`];
    await levelTo(2);
    await made.shown(true);
    expect(await state()).toBe('current');
    await made.shown(false);
    await levelTo(3);
    expectNothingSaid(await made.read(made.owner.token));
    await made.shown(true);
    expect(await state()).toBe('changed');
    const sheet = await made.read();
    const key = resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, classId: ID, characterLevel: 3 }).lines.find(line => line.kind === 'spell')!.key;
    await made.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, keys: [key], expected: { build: sheet.revisions.build } }).expect(200);
    expect([await made.names(), await state()]).toEqual([[HIDDEN], 'current']);
  });
});
