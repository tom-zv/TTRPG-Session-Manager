import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { hardyShifting } from 'shared/domain/encounters/dnd5e/pcDruid/shapechanger.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { import5eToolsEntities } from 'src/imports/5etools/5eToolsEntityImportService.js';
import { checkLiveForm } from '../../support/checkLiveForm.js';
import { asToken } from '../../support/http.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

const file = join(pinnedData, 'feats.json');
function fluidFeat() {
  const all: { feat: { source: string; name: string }[] } = JSON.parse(readFileSync(file, 'utf8'));
  return all.feat.filter(item => item.name === 'Boon of Fluid Forms' && item.source === 'FRHoF');
}

async function caster() {
  const app = await pinnedWorld({ feats: fluidFeat(), classFile: pinnedClasses(['wizard', 'XPHB']) });
  const wizard = await app.option('class', 'Wizard');
  const boon = await app.option('feat', 'Boon of Fluid Forms');
  const monster = { source: 'XMM', name: 'Sphinx', type: 'monstrosity', cr: '10', hp: { average: 60, formula: '8d10 + 16' },
    dex: 16, speed: { walk: 30, fly: 60 }, action: [{ name: 'Claw', entries: ['Strike.'] }] };
  const { results } = await import5eToolsEntities([
    monster, { ...monster, type: 'humanoid', name: 'Veteran' }, { ...monster, type: 'aberration', name: 'Mind' },
    { ...monster, type: 'beast', name: 'Colossus', cr: '11' }, { ...monster, type: 'beast', name: 'Boar', cr: '1/4' },
  ], {});
  const beastId = results[0].entityId!;
  const action = { kind: 'fluidForm', beastId } as const;
  await app.save(app.levelTo(await app.read(), wizard, 19)).expect(200);
  const sheet = await app.read();
  await app.command({ kind: 'druid', action, expected: sheet.revisions }).expect(409);
  const awarded = await takeBoon(app, wizard, boon);
  expect(awarded.druidBeasts?.map(row => row.name)).toEqual(['Boar', 'Sphinx', 'Veteran']);
  const command = { kind: 'druid', action, expected: awarded.revisions } as const;
  return { ...app, wizard, boon, beastId, shift: command };
}

async function takeBoon(app: Awaited<ReturnType<typeof pinnedWorld>>, owner: PcCatalogOptionDetail, boon: PcCatalogOptionDetail) {
  const sheet = await app.read();
  const selections = [picks('ability-1', ['wis', 'Wisdom'])];
  const { lines } = resolveAcquirePlan(boon, { build: sheet.build, entity: sheet.entity, characterLevel: 19, selections });
  const keys = lines.filter(row => row.apply && !row.alreadyPresent && row.unticked !== 'choice' && row.apply.kind !== 'feature').map(row => row.key);
  const answer = picks('featProgression-1-19', [`new-${boon.id}`, boon.name, { catalogId: boon.id }]);
  return app.saved([
    { optionId: owner.id, classId: ID, classLevel: 19, selections: [answer], keys: [`${owner.id}:feature:choice.featProgression-1-19.${boon.id}`] },
    { optionId: boon.id, selections, keys },
  ]);
}

test.skipIf(!existsSync(file))('an Eberron Shifter’s own action uses Hardy once without paying Wild Shape or Shapechanger', async () => {
  const list: { race: { source: string; name: string }[] } = JSON.parse(readFileSync(join(pinnedData, 'races.json'), 'utf8'));
  const races = list.race.filter(item => item.name === 'Shifter' && item.source === 'EFA');
  const app = await pinnedWorld({ feats: fluidFeat(), races, classFile: pinnedClasses(['druid', 'XPHB']) });
  const druid = await app.option('class', 'Druid');
  const species = await app.option('species', 'Shifter');
  const lineage = await app.option('lineage', 'Shifter – Beasthide');
  const first = await app.read();
  const build = { ...first.build, species: pcBuildOrigin(species) };
  const choices = [picks('lineage', [`option:${lineage.id}`, lineage.name, { catalogId: lineage.id }])];
  const options = new Map([species, lineage].map(item => [item.id, item]));
  const { lines } = resolveAcquirePlan(species, { build, entity: first.entity, characterLevel: 1, selections: choices, options });
  const keys = lines.filter(row => row.apply && !row.alreadyPresent && !row.unticked).map(row => row.key);
  const shifter = await app.saved([{ optionId: species.id, selections: choices, keys }], { build });
  await app.save(app.levelTo(shifter, druid, 19)).expect(200);
  const awarded = await takeBoon(app, druid, await app.option('feat', 'Boon of Fluid Forms'));
  const pools = awarded.build.pools.filter(row => row.resourceKey === 'shifting');
  expect(pools).toHaveLength(1);
  expect(awarded.build.features.find(row => row.from?.ref === 'species')?.source).toMatchObject({ name: lineage.name });
  const action = { kind: 'shifting', beasthide: 4 } as const;
  await app.command({ kind: 'druid', action: { ...action, beasthide: 7 }, expected: awarded.revisions }).expect(400);
  await app.command({ kind: 'druid', action: { kind: 'shifting' }, expected: awarded.revisions }).expect(409);
  await app.command({ kind: 'druid', action, expected: awarded.revisions }).expect(200);
  const reread = await app.read();
  expect(reread.vitals.tempHp).toBe(36);
  expect(reread.play.spent).toEqual({ [pools[0].id]: 1 });
  await app.hide(lineage.id);
  await app.hide(species.id);
  await app.hide(awarded.build.features.find(row => row.source.name === 'Boon of Fluid Forms')!.source.catalogId!);
  const hidden = await app.read();
  expect(hidden.build.species?.catalogId).toBeUndefined();
  expect(hardyShifting(hidden.build)).toEqual({ id: pools[0].id, beasthide: true });
  await app.command({ kind: 'druid', action: { ...action, beasthide: 1, keepTemp: true }, expected: hidden.revisions }).expect(200);
  const kept = await app.read();
  expect(kept.vitals.tempHp).toBe(36);
  expect(kept.play.spent).toEqual({ [pools[0].id]: 2 });
  await app.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: kept.revisions }).expect(200);
  const rested = await app.read();
  expect(rested.vitals.tempHp).toBe(0);
  expect(rested.play.spent[pools[0].id]).toBeUndefined();
  await app.command({ kind: 'correctPool', poolId: pools[0].id, amount: 5, expected: rested.revisions }).expect(200);
  const corrected = await app.read();
  expect(corrected.vitals.tempHp).toBe(0);
  expect(corrected.play.spent).toEqual({ [pools[0].id]: 1 });
});

describe.skipIf(!existsSync(file))('a Wizard with Boon of Fluid Forms', () => {
  test('filters the live catalog, retains a private snapshot, and loses its form when the level award is removed', async () => {
    const app = await caster();
    const hide = (hidden: boolean) => asToken(app.http.put(`/api/dnd5e/entities/${app.beastId}/visibility?campaignId=${app.campaign.id}`),
      app.gm.token).send({ scope: 'campaign', hidden }).expect(200);
    await hide(true);
    await app.command(app.shift).expect(409);
    await hide(false);
    await app.command(app.shift).expect(200);
    await hide(true);
    const read = await app.read();
    expect(read.vitals.tempHp).toBe(80);
    expect(read.calculated.druidForm?.name).toBe('Sphinx');
    expect(read.calculated.speeds.fly).toBe(60);
    expect(read.play.druid?.fluid?.beast).not.toHaveProperty('id');
    expect(read.play.druid?.fluid?.beast.actions?.[0].name).toBe('Claw');
    const undone = await app.undo(19, [app.wizard, app.boon]);
    expect(undone.druidBeasts).toBeUndefined();
    expect(undone.calculated.druidForm).toBeUndefined();
    expect(undone.play.druid).toBeUndefined();
  });

  test('the live payment, form and temporary HP undo and redo together and a hit taking the last temporary HP reverts the form', async () => {
    const app = await caster();
    await checkLiveForm(app, app.shift.action, 'Sphinx', 80, 'Shapechanger');
    expect((await app.read()).play.druid?.shape?.form).toBe('fluid');
  });
});
