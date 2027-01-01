import { expect, test } from 'vitest';
import type { PcBuild, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { formHistory, startFormCombat } from '../../support/checkLiveForm.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function battleMaster() {
  const owner = { className: 'Fighter', classSource: 'XPHB', source: 'XPHB' };
  const master = { ...owner, subclassShortName: 'Battle Master', subclassSource: 'XPHB' };
  const records = { classFile: {
    class: [{ name: 'Fighter', source: 'XPHB', hd: { number: 1, faces: 10 } }],
    subclass: [{ ...owner, name: 'Battle Master', shortName: 'Battle Master', subclassFeatures: [
      'Combat Superiority|Fighter|XPHB|Battle Master|XPHB|3', 'Know Your Enemy|Fighter|XPHB|Battle Master|XPHB|7',
    ] }],
    subclassFeature: [
      { ...master, level: 3, name: 'Combat Superiority', entries: ['You learn maneuvers.'] },
      { ...master, level: 7, name: 'Know Your Enemy', entries: ["Once you use this feature, you can't use it again until you finish a Long Rest."] },
    ],
  } };
  const made = await pinnedWorld(records, {
    'subclassFeature:know your enemy|fighter|xphb|battle master|xphb|7|xphb': { metadata: { resources: [
      { key: 'know-your-enemy', label: 'Know Your Enemy', capacity: { kind: 'fixed', amount: 1 }, recovery: [{ on: 'long', kind: 'all' }] },
    ] } },
  });
  const start = await made.read();
  const subclass = await made.option('subclass', 'Battle Master');
  const build: PcBuild = { ...start.build, startingClassId: ID, classes: [
    { id: ID, level: 7, hitDie: 10, origin: pcBuildOrigin(await made.option('class', 'Fighter')), subclass: pcBuildOrigin(subclass) },
  ], levels: Array.from({ length: 7 }, (_, i) => ({ level: i + 1, classId: ID, spells: [] })) };
  const requests = [subclass, await made.option('subclassFeature', 'Combat Superiority'), await made.option('subclassFeature', 'Know Your Enemy')]
    .map(option => made.asks({ ...start, build }, option));
  const old = await made.saved(requests, { build });
  const feature = old.build.features.find(row => row.name === 'Know Your Enemy')!;
  const ref = `feature:${feature.id}` as const;
  const poolId = feature.poolIds![0];
  const payerId = old.build.pools.find(row => row.resourceKey === 'superiority-dice')!.id;
  const exchange = (sheet: PcSheet) => made.command({ kind: 'exchangePool', poolId, payerId, expected: sheet.revisions });
  const spend = async (id: string, amount: number) => made.command({ kind: 'spendPool', poolId: id, amount, expected: (await made.read()).revisions }).expect(200);
  return { made, old, feature, ref, poolId, payerId, exchange, spend, records };
}

test('Know Your Enemy gains its exchange only on Update and a repeated payment cannot spend twice', async () => {
  const { made, old, feature, ref, poolId, payerId, exchange, spend, records } = await battleMaster();
  await spend(poolId, 1);
  await spend(payerId, 4);
  const forged = structuredClone(old.build);
  forged.features.find(row => row.id === feature.id)!.source.applied = ['effect.fighterUse=enemy'];
  await made.save({ expectedRevision: old.revisions.build, build: forged }, made.owner.token).expect(200);
  await made.load(records);
  const held = await made.read();
  expect(held.catalogStates?.[ref]).toBe('changed');
  await exchange(held).expect(409);
  await made.command({ kind: 'refreshOrigin', originRef: ref, expected: { build: held.revisions.build } }).expect(200);
  const updated = await made.read();
  expect(updated.build.features.find(row => row.id === feature.id)).toMatchObject({ ...feature, source: { catalogId: feature.source.catalogId } });
  expect(updated.play.spent).toEqual({ [poolId]: 1, [payerId]: 4 });
  await exchange(held).expect(409);
  await exchange(updated).expect(200);
  await exchange(updated).expect(409);
  const paid = await made.read();
  expect(paid.revisions).toEqual({ ...updated.revisions, play: updated.revisions.play + 1 });
  expect(paid.play.spent).toEqual({ [payerId]: 5 });
  await spend(poolId, 1);
  await exchange(await made.read()).expect(409);
  expect((await made.read()).play.spent).toEqual({ [payerId]: 5, [poolId]: 1 });
  await made.command({ kind: 'restorePool', poolId, amount: 1, expected: (await made.read()).revisions }).expect(200);
  await made.command({ kind: 'restorePool', poolId: payerId, amount: 1, expected: (await made.read()).revisions }).expect(200);
  await exchange(await made.read()).expect(409);
  expect((await made.read()).play.spent).toEqual({ [payerId]: 4 });
});

test('a trade in a fight is undone, redone and rewound with the board actions, and one on the sheet alone stays', async () => {
  const { made, ref, poolId, payerId, exchange, spend, records } = await battleMaster();
  await made.load(records);
  await made.command({ kind: 'refreshOrigin', originRef: ref, expected: { build: (await made.read()).revisions.build } }).expect(200);
  const { board, encounterId, owner } = await startFormCombat(made);
  const history = formHistory(made, board, encounterId);
  await board.send({ type: 'setCurrentHp', values: { targetId: 0, hp: 14 } });
  const hit = await history.latest();
  await spend(poolId, 1);
  const { build, play } = (await made.read()).revisions;
  await owner.waitForVersion(board.state.version);
  await owner.send({ type: 'useTrade', values: { targetId: 0, command: { kind: 'exchangePool', poolId, payerId, expected: { build, play } }, spends: null } }, owner.state.version);
  const trade = await history.latest();
  const spent = async () => (await made.read()).play.spent;
  expect(trade).not.toBe(hit);
  expect(await spent()).toEqual({ [payerId]: 1 });
  for (const kind of ['undo', 'redo'] as const) {
    await board.waitForVersion(owner.state.version);
    await history.reverse(trade, kind);
    expect(await spent()).toEqual(kind === 'undo' ? { [poolId]: 1 } : { [payerId]: 1 });
  }
  await history.reverse(hit, 'rewind');
  expect([await spent(), board.state.entityStates[0].currentHp === 14]).toEqual([{ [poolId]: 1 }, false]);
  await history.reverse(hit, 'redo');
  expect([await spent(), board.state.entityStates[0].currentHp]).toEqual([{ [payerId]: 1 }, 14]);

  // Without the board it is the sheet's own, and a Rewind goes back past it.
  await spend(poolId, 1);
  await exchange(await made.read()).expect(200);
  expect(await history.latest()).toBe(trade);
  for (const kind of ['rewind', 'redo', 'undo', 'redo'] as const) {
    await history.reverse(hit, kind);
    expect(await spent()).toEqual({ [payerId]: 2 });
  }
});
