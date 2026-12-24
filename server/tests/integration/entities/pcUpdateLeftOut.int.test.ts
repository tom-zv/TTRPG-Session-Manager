import { describe, expect, test } from 'vitest';
import type { PcBuild, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

// Update of an option whose own record did not change: a target it grants that was hidden from the character's campaign
// when the option was taken or last updated is offered once it is shown. A player is told nothing about it until then.

const CLASS = `class:${ID}` as const;

/** A Runeguard 4 taken by its player while Rune Strike, its level 4 feature, is hidden. */
async function world() {
  const made = await setup();
  const { option, strike } = await made.runeguard();
  await made.hide(strike.id);
  const shown = await made.detail(option.id, made.owner.token);
  const sheet = (await made.save(made.levelTo(await made.read(), shown, 4)).expect(200)).body as PcSheet;
  expect(sheet.build.features.map(feature => feature.name)).not.toContain('Rune Strike');
  const lineKey = `${option.id}:feature:${strike.id}`;
  const update = async (keys?: string[], token = made.owner.token) => (await made.command({
    kind: 'refreshOrigin', originRef: CLASS, ...(keys ? { keys } : {}), expected: { build: (await made.read()).revisions.build },
  }, token).expect(200)).body as PcSheet;
  const state = async (token = made.owner.token) => (await made.read(token)).catalogStates?.[CLASS];
  const has = async () => (await made.read()).build.features.some(feature => feature.name === 'Rune Strike');
  return { ...made, option, strike, sheet, lineKey, update, state, has };
}

/** Neither the hidden option nor anything about it being left out. */
function expectNothingSaid(answer: PcSheet, strikeId: number) {
  const text = JSON.stringify(answer);
  expect(text).not.toContain('Rune Strike');
  expect(text).not.toContain('unavailable.');
  expect(answer.build.classes[0].origin.applied?.some(mark => mark.includes(String(strikeId))) ?? false).toBe(false);
}

describe('Update after a target left out as unavailable is shown', () => {
  test('a player and the GM are told nothing while it is hidden, and are offered Update once it is shown', async () => {
    const made = await world();
    const { strike, hide, read, gm, owner, sheet } = made;
    for (const token of [owner.token, gm.token]) {
      const answer = await read(token);
      expect(answer.catalogStates?.[CLASS]).toBe('current');
      expectNothingSaid(answer, strike.id);
    }
    expectNothingSaid(sheet, strike.id);
    await hide(strike.id, false);
    for (const token of [owner.token, gm.token]) {
      const answer = await read(token);
      expect(answer.catalogStates?.[CLASS]).toBe('changed');
      expect(JSON.stringify(answer.build)).not.toContain('unavailable.');
    }
  });

  test('a save of what the player reads keeps the offer, and Update with the line takes it once', async () => {
    const made = await world();
    const { strike, hide, read, save, owner, lineKey, update, state, has, stored } = made;
    const before = await read(owner.token);
    await save({ expectedRevision: before.revisions.build, build: { ...before.build, story: { ...before.build.story, notes: 'Saved again.' } } }, owner.token).expect(200);
    await hide(strike.id, false);
    expect(await state()).toBe('changed');
    await update([lineKey]);
    expect([await has(), await state()]).toEqual([true, 'current']);
    expect(JSON.stringify((await stored())!.build)).not.toContain('unavailable.');
  });

  test('Update without the line is not offered again', async () => {
    const made = await world();
    const { strike, hide, update, state, has } = made;
    await hide(strike.id, false);
    await update();
    expect([await has(), await state()]).toEqual([false, 'current']);
  });

  test('an Update while it is still hidden keeps the offer for later, and says nothing', async () => {
    const made = await world();
    const { strike, hide, option, edit, update, state } = made;
    await edit(option.id, { description: 'Guards runes well.' });
    const answer = await update();
    expectNothingSaid(answer, strike.id);
    expect(await state()).toBe('current');
    await hide(strike.id, false);
    expect(await state()).toBe('changed');
  });

  test('a level that does not reach the hidden feature offers nothing, and reaching it at a level-up does', async () => {
    const made = await setup();
    const { option, strike } = await made.runeguard();
    await made.hide(strike.id);
    const shown = await made.detail(option.id, made.owner.token);
    const state = async () => (await made.read(made.owner.token)).catalogStates?.[CLASS];
    await made.save(made.levelTo(await made.read(), shown, 3)).expect(200);
    await made.hide(strike.id, false);
    expect(await state()).toBe('current');
    await made.hide(strike.id);
    await made.save(made.levelTo(await made.read(), await made.detail(option.id, made.owner.token), 4)).expect(200);
    await made.hide(strike.id, false);
    expect(await state()).toBe('changed');
  });

  test('a feature deleted by hand is not offered again, shown or hidden between', async () => {
    const made = await setup();
    const { option, strike, sheet } = await made.acquired(4);
    const build: PcBuild = { ...sheet.build, features: sheet.build.features.filter(feature => feature.source.catalogId !== strike.id) };
    await made.save({ expectedRevision: sheet.revisions.build, build }).expect(200);
    const state = async () => (await made.read()).catalogStates?.[CLASS];
    expect(await state()).toBe('current');
    await made.hide(strike.id);
    const again = await made.read();
    await made.save({ expectedRevision: again.revisions.build, build: { ...again.build, story: { ...again.build.story, notes: 'Later.' } } }).expect(200);
    await made.hide(strike.id, false);
    expect(await state()).toBe('current');
    expect(option.id).toBeGreaterThan(0);
  });
});
