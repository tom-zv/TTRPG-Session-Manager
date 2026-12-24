import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcChange } from 'shared/DTO/pcSheets/changePlan.js';
import type { PcBuild, PcOriginRef, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { ID, classRules, setup } from '../../support/pcAcquireSetup.js';

// Where a left-out mark may not go and when one no longer counts: the background's text entry, a level reached again,
// a feature an Update added itself, and a printed feat a custom one stands for.

type Made = Awaited<ReturnType<typeof setup>>;

/** The origins the sheet offers Update for. */
const changed = async (made: Made) =>
  Object.entries((await made.read(made.owner.token)).catalogStates ?? {}).flatMap(([ref, state]) => state === 'changed' ? [ref] : []);
const update = async (made: Made, originRef: PcOriginRef, keys?: string[]) => (await made.command({
  kind: 'refreshOrigin', originRef, ...(keys ? { keys } : {}), expected: { build: (await made.read()).revisions.build },
}).expect(200)).body as PcSheet;
const takenKeys = (option: PcCatalogOptionDetail, build: PcBuild, sheet: PcSheet) =>
  resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, taking: true }).lines
    .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);

/** The background Envoy, which grants a feat, taken by its player while the feat is hidden. */
async function background() {
  const made = await setup();
  const feat = await made.create({ kind: 'feat', name: 'Silver Tongue', description: 'Persuades.' });
  await made.hide(feat.id);
  const envoy = await made.create({ kind: 'background', name: 'Envoy', description: 'Speaks for others.',
    metadata: { proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight' }, { kind: 'tool', value: 'lute', label: 'Lute' }] },
    references: [{ relation: 'grant', optionId: feat.id }] });
  const option = await made.detail(envoy.id, made.owner.token);
  const sheet = await made.read();
  const build = { ...sheet.build, background: pcBuildOrigin(option) };
  await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: envoy.id, keys: takenKeys(option, build, sheet) }] }, made.owner.token).expect(200);
  const text = async () => (await made.read(made.owner.token)).build.features.filter(feature => feature.source.catalogId === envoy.id);
  return { ...made, envoy, feat, text };
}

describe('a left-out link of a background', () => {
  test('leaves the entry with its text alone: one Update, one offer, and both go with the background', async () => {
    const made = await background();
    expect(await made.text()).toHaveLength(1);
    await made.edit(made.envoy.id, { description: 'Speaks for kings.' });
    expect(await changed(made)).toEqual(['background']);
    await update(made, 'background');
    expect(JSON.stringify(await made.text())).toContain('Speaks for kings.');
    expect(await changed(made)).toEqual([]);
    expect((await made.stored())!.build.features.map(feature => feature.source.applied)).toEqual([undefined]);

    await made.hide(made.feat.id, false);
    expect(await changed(made)).toEqual(['background']);

    const hermit = await made.create({ kind: 'background', name: 'Hermit', description: 'Lives alone.' });
    const ids = [made.envoy.id, hermit.id];
    const details = new Map(await Promise.all(ids.map(async id => [id, await made.detail(id, made.owner.token)] as const)));
    const sheet = await made.read(made.owner.token);
    const plan = resolveChangePlan(sheet, { kind: 'background', to: pcBuildOrigin(details.get(hermit.id)!) } as PcChange, details);
    expect(plan.removes.map(row => row.label)).toEqual(expect.arrayContaining(['Envoy', 'Insight', 'Lute']));
    await made.save({ expectedRevision: sheet.revisions.build, build: plan.build,
      acquire: [{ optionId: hermit.id, keys: takenKeys(details.get(hermit.id)!, plan.build, sheet) }] }, made.owner.token).expect(200);
    const after = await made.read(made.owner.token);
    expect([after.build.features.map(feature => feature.name), after.build.skills.insight?.rank, after.build.training.tools])
      .toEqual([['Hermit'], 'none', []]);
  });

  test('to its printed feat is not offered while a custom feat stands for it', async () => {
    const made = await background();
    const other = await made.create({ kind: 'feat', name: 'Alert', description: 'Watches.' });
    const sheet = await made.read();
    const own = { id: 'feature-other', name: 'Alert', category: 'feat' as const, paragraphs: [], source: { name: 'Alert', catalogId: other.id }, choices: [] };
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      background: { ...sheet.build.background!, custom: { feat: own.id } }, features: [...sheet.build.features, own] } }).expect(200);
    await made.hide(made.feat.id, false);
    expect(await changed(made)).toEqual([]);
  });
});

const CLASS = `class:${ID}` as const;

/** A Runeguard 4 taken while Rune Strike is hidden, lowered to 3, and the feature shown. */
async function levelAgain() {
  const made = await setup();
  const { option, strike } = await made.runeguard();
  await made.hide(strike.id);
  await made.save(made.levelTo(await made.read(), await made.detail(option.id, made.owner.token), 4)).expect(200);
  await made.save(made.levelTo(await made.read(), option, 3)).expect(200);
  await made.hide(strike.id, false);
  const line = `${option.id}:feature:${strike.id}`;
  const level4 = async (take: boolean) => {
    const request = made.levelTo(await made.read(), option, 4);
    await made.save({ ...request, acquire: [{ ...request.acquire[0], keys: request.acquire[0].keys.filter(key => take || key !== line) }] }).expect(200);
  };
  return { ...made, level4 };
}

describe('a mark of a level the character reaches again', () => {
  test('does not offer a feature declined there', async () => {
    const made = await levelAgain();
    await made.level4(false);
    expect(await changed(made)).toEqual([]);
  });

  test('does not offer a feature taken there and deleted by hand', async () => {
    const made = await levelAgain();
    await made.level4(true);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.name !== 'Rune Strike') } }).expect(200);
    expect(await changed(made)).toEqual([]);
  });

  test.each(['declined', 'deleted'] as const)('does not offer a granted spell %s there', async fate => {
    const made = await setup();
    const spell = await made.createSpell('Hidden Rune', true);
    const show = (on: boolean) => made.http.put(`/api/dnd5e/spells/${spell}/visibility?campaignId=${made.campaign.id}`)
      .set('Authorization', `Bearer ${made.gm.token}`).send({ scope: 'campaign', hidden: !on }).expect(200);
    await show(false);
    const option = await made.create({ kind: 'class', name: 'Runeguard', description: 'Guards runes.',
      metadata: { ...classRules, spellSuggestions: [{ name: 'Hidden Rune', source: 'ironvale', mode: 'known', level: 3 }] } });
    const level = async (to: number, take: boolean) => {
      const request = made.levelTo(await made.read(), option, to);
      await made.save({ ...request, acquire: [{ ...request.acquire[0],
        keys: request.acquire[0].keys.filter(key => take || !key.includes(':spell:')) }] }).expect(200);
    };
    await level(3, false);
    await level(2, false);
    await show(true);
    await level(3, fate === 'deleted');
    expect((await made.read()).build.spellSources.flatMap(source => source.spells.map(entry => entry.name))).toEqual(fate === 'deleted' ? ['Hidden Rune'] : []);
    if (fate === 'deleted') {
      const sheet = await made.read();
      await made.save({ expectedRevision: sheet.revisions.build,
        build: { ...sheet.build, spellSources: sheet.build.spellSources.map(source => ({ ...source, spells: source.spells.filter(entry => entry.name !== 'Hidden Rune') })) } }).expect(200);
    }
    expect(await changed(made)).toEqual([]);
  });
});

test('what a feature added by Update leaves out itself is offered on that feature', async () => {
  const made = await setup();
  const inner = await made.create({ kind: 'classFeature', name: 'Inner Rune', description: 'Within.', level: 1 });
  const outer = await made.create({ kind: 'classFeature', name: 'Outer Rune', description: 'Without.', level: 1,
    references: [{ relation: 'grant', optionId: inner.id }] });
  const option = await made.create({ kind: 'class', name: 'Runeguard', description: 'Guards runes.', metadata: classRules,
    references: [{ relation: 'progression', optionId: outer.id, level: 1 }] });
  await made.hide(outer.id);
  await made.hide(inner.id);
  await made.save(made.levelTo(await made.read(), await made.detail(option.id, made.owner.token), 1)).expect(200);
  await made.hide(outer.id, false);
  await update(made, CLASS, [`${option.id}:feature:${outer.id}`]);
  const added = (await made.read()).build.features.find(feature => feature.name === 'Outer Rune')!;
  expect(await changed(made)).toEqual([]);
  expect(JSON.stringify(await made.read(made.owner.token))).not.toContain('unavailable.');
  await made.hide(inner.id, false);
  expect(await changed(made)).toEqual([`feature:${added.id}`]);
});
