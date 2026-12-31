import { reactionMark, reactionSpent } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcDruidAction } from 'shared/DTO/pcSheets/druid.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { startFormCombat } from '../../support/checkLiveForm.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

async function world() {
  const app = await pinnedWorld({ classFile: pinnedClasses(['druid', 'XPHB']) });
  const druid = await app.option('class', 'Druid');
  await app.createSpell('Find Familiar', false, 1, true, 'XPHB', ['Wizard']);
  const file = JSON.parse(readFileSync(join(pinnedData, 'bestiary/bestiary-xmm.json'), 'utf8')) as { monster: { name: string }[] };
  const { results } = await import5eToolsEntities(file.monster.filter(row => ['Octopus', 'Seahorse', 'Giant Spider'].includes(row.name)), {});
  expect(results).toHaveLength(3);
  const next = app.levelTo(await app.read(), druid, 8);
  next.build.classes[0].origin = pcBuildOrigin(druid);
  const saved = await app.saved(next.acquire, { build: next.build });
  const id = (name: string) => saved.druidBeasts!.find(beast => beast.name === name)!.id;
  const ask = async (action: PcDruidAction) => ({ kind: 'druid' as const, action, expected: (await app.read()).revisions });
  const use = async (action: PcDruidAction, status = 200) => {
    await app.command(await ask(action)).expect(status);
    return app.read();
  };
  return { ...app, idOf: id, ask, use };
}

const shape = { kind: 'shape', form: 0 } as const;

describe.skipIf(!existsSync(pinnedData))('the printed actions of a Wild Shape and its companion', () => {
  test('the two Octopuses have independent Ink Clouds, and only the character’s uses the live reaction', async () => {
    const app = await world();
    const beastId = app.idOf('Octopus');
    await app.use({ kind: 'learn', beastId });
    await app.use({ kind: 'companion', beastId, slot: 'slot:1' });
    const shifted = await app.use(shape);
    const actions = shifted.play.druid!.familiar!.beast.actions!;
    const index = actions.findIndex(action => action.name === 'Ink Cloud (1/Day)');
    expect(index).toBeGreaterThanOrEqual(0);
    const companion = { kind: 'beastUse', actor: 'familiar', part: 'action', index } as const;
    const self = { ...companion, actor: 'form' } as const;
    const { owner, board, correct, version } = await startFormCombat(app);
    await app.use({ ...companion, index: actions.findIndex(row => row.name === 'Tentacles') }, 409);
    await app.use(companion);
    await app.use(companion, 409);
    expect(reactionSpent(board.state, 0)).toBeFalsy();
    await app.use(self, 409);
    // It is recorded as well when the reaction went already.
    await board.send(reactionMark(board.state, 0, true));
    await owner.send({ type: 'useDruid', values: { targetId: 0, command: await app.ask(self) } });
    await board.waitForVersion(await version());
    expect(Object.values(board.state.spends ?? {})).toEqual([{}, { on: 'Beast form' }]);
    const uses = async () => (await app.read()).play.druid?.beastUses?.map(row => row.actor);
    expect(await uses()).toEqual(['familiar', 'form']);
    await correct();
    expect(await uses()).toEqual(['familiar']);
    await board.waitForVersion(await version());
    expect(Object.values(board.state.spends ?? {})).toEqual([{}]);
    await correct();
    expect(await uses()).toEqual(['familiar', 'form']);
  });

  test('a recharge or the next Short Rest restores the imported Web', async () => {
    const app = await world();
    await app.use({ kind: 'learn', beastId: app.idOf('Giant Spider') });
    const shifted = await app.use(shape);
    const index = shifted.play.druid!.known[0].actions!.findIndex(action => action.name.startsWith('Web (Recharge 5'));
    expect(index).toBeGreaterThanOrEqual(0);
    // What the action leaves stays on the creature it was copied from.
    expect(JSON.stringify(shifted)).not.toContain('"use":');
    const web = { kind: 'beastUse', actor: 'form', part: 'action', index } as const;
    await app.use(web);
    await app.use(web, 409);
    await app.use({ ...web, recharge: true });
    await app.use({ ...web, recharge: true }, 409);
    const spent = await app.use(web);
    await app.command({ kind: 'rest', rest: { kind: 'short', completed: true }, expected: spent.revisions }).expect(200);
    expect((await app.read()).play.druid?.beastUses).toBeUndefined();
    await app.use(web);
  });
});
