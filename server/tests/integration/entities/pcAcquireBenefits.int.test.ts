import { describe, expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogValue } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcFeatureId, PcSheet, PcSheetConflict } from 'shared/DTO/pcSheets/types.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcOpenSubstitutes, pcSubstitutesForReview } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { FEATURE_BENEFITS } from 'src/imports/5etools/convert/featureBenefits.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';

describe('accepted defenses and senses (03)', () => {
  const choice = (...values: string[]) => ({
    kind: 'proficiency' as const, key: 'element', label: 'Energy resistance', count: 2,
    values: values.map(value => ({ category: 'resistances' as const, value: `resistances:${value}`, label: value })),
  });
  const picks = (...values: string[]) => [{ key: 'element', selections: values.map(value => ({ key: `resistances:${value}`, label: 'Forged' })) }];
  const take = (option: PcCatalogOptionDetail, build: PcBuild, selections: PcFeatureChoice[] = [], options?: Map<number, PcCatalogOptionDetail>): PcAcquireRequest => ({
    optionId: option.id, selections,
    keys: resolveAcquirePlan(option, { build, selections, options, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });

  test.each([false, true])('03-R2: Change checks defenses and senses on save when a hidden feature overlaps (%s)', async overlap => {
    const { create, read, save, owner, hide } = await setup();
    const traits = { senses: { darkvision: 60 }, defenses: [{ category: 'resistances' as const, value: 'fire' }] };
    const night = await create({ kind: 'background', name: 'Night watch', description: 'On watch.', metadata: traits });
    const day = await create({ kind: 'background', name: 'Day watch', description: 'On watch.' });
    const gift = await create({ kind: 'feat', name: 'Gift', description: 'Gift.', metadata: overlap ? traits : {} });
    const build = { ...(await read()).build, background: pcBuildOrigin(night) };
    await save({ build, expectedRevision: 0, acquire: [take(night, build), take(gift, build)] }, owner.token).expect(200);
    await hide(gift.id);
    const before = await read();
    expect(before.build.features[0].source).toEqual({ name: 'Gift', book: 'homebrew' });
    expect(before.entity).toMatchObject({ senses: ['darkvision 60 ft.'], resistances: [{ damageType: 'fire' }] });
    const plan = resolveChangePlan(before, { kind: 'background', to: pcBuildOrigin(day) }, new Map([[night.id, night], [day.id, day]]));
    expect(plan.pending.map(row => row.label).sort()).toEqual(['Darkvision 60 ft.', 'Fire resistance', 'Gift']);
    expect([...plan.keeps, ...plan.removes]).toEqual([]);
    await save({ expectedRevision: before.revisions.build, build: plan.build, entity: plan.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.background?.catalogId).toBe(day.id);
    expect(after.build.features[0].source).toEqual(before.build.features[0].source);
    expect(after.entity.senses ?? []).toEqual(overlap ? before.entity.senses : []);
    expect(after.entity.resistances ?? []).toEqual(overlap ? before.entity.resistances : []);
  });

  test.each(['traits only', 'partial', 'full'])('03-R1: Scout keeps its accepted traits once through a same-background retake and reload (%s)', async mode => {
    const { create, read, save, owner } = await setup();
    const perception = { kind: 'skill' as const, value: 'perception', label: 'Perception' };
    const kin = mode === 'partial' ? await create({ kind: 'species', name: 'Watch Kin', description: 'Alert.', metadata: { proficiencies: [perception] } }) : undefined;
    const scout = await create({ kind: 'background', name: 'Scout', description: 'Night watch.', metadata: {
      senses: { darkvision: 60 }, defenses: [{ category: 'resistances', value: 'fire' }], proficiencies: kin ? [perception] : [],
    }, choices: mode === 'traits only' ? [] : [{ kind: 'skill', key: 'training', label: 'Training', count: 1, values: [
      { value: 'skill:stealth', label: 'Stealth', category: 'skill' }, { value: 'skill:arcana', label: 'Arcana', category: 'skill' },
    ] }] });
    const catalog = new Map([[scout.id, scout]]);
    if (kin) catalog.set(kin.id, kin);
    const build = { ...(await read()).build, background: pcBuildOrigin(scout), ...(kin && { species: pcBuildOrigin(kin) }) };
    const selections = mode === 'traits only' ? [] : [{ key: 'training', selections: [{ key: 'skill:stealth', label: 'Stealth' }] }];
    const acquire = [take(scout, build, selections)];
    if (kin) acquire.push(take(kin, build));
    await save({ expectedRevision: 0, build, acquire }, owner.token).expect(200);
    const held = await read();
    const marks = (sheet: PcSheet) => sheet.build.background?.applied?.filter(mark => mark.startsWith('trait.'));
    expect(marks(held)).toHaveLength(2);
    expect(held.build.skills.stealth?.rank ?? 'none').toBe(selections.length ? 'proficient' : 'none');
    const plan = resolveChangePlan(held, { kind: 'background', to: pcBuildOrigin(scout) }, catalog);
    const { keys } = take(scout, plan.build);
    expect(keys).toEqual([`${scout.id}:sense:darkvision.60`, `${scout.id}:defense:resistances.fire.1`]);
    const saved = (await save({ expectedRevision: held.revisions.build, build: plan.build, entity: plan.entity,
      acquire: [{ optionId: scout.id, keys }] }, owner.token).expect(200)).body as PcSheet;
    for (const sheet of [saved, await read()]) {
      expect(marks(sheet)).toEqual(marks(held));
      expect(sheet.build.skills.perception?.rank ?? 'none').toBe(kin ? 'proficient' : 'none');
      expect(sheet.build.skills.stealth?.rank ?? 'none').toBe('none');
      expect(sheet.build.background?.choices).toEqual([]);
      expect(sheet.entity).toMatchObject({ senses: ['darkvision 60 ft.'], resistances: [{ damageType: 'fire', conditionNote: null }] });
    }
  });

  test('a controlling player can replace and refresh two defenses without taking a manual or independent copy', async () => {
    const { create, read, save, owner, command, edit } = await setup();
    const boon = await create({ kind: 'feat', name: 'Boon of Energy Resistance', description: 'Two types.', choices: [choice('cold', 'fire', 'acid')] });
    const background = await create({ kind: 'background', name: 'Firewalker', description: 'Heat.', metadata: { defenses: [{ category: 'resistances', value: 'fire' }] } });
    const build = { ...(await read()).build, background: pcBuildOrigin(background) };
    for (const wrong of [picks('cold', 'cold'), picks('force'), picks('acid', 'cold', 'fire')]) {
      await save({ build, expectedRevision: 0, acquire: [take(boon, build, wrong)] }, owner.token).expect(400);
    }
    const manual = [{ damageType: 'cold', conditionNote: null }, { damageType: 'acid', conditionNote: 'In rain' }];
    await save({ build, expectedRevision: 0, entity: { resistances: [{ damageType: 'cold' }, manual[1]] }, acquire: [
      take(boon, build, picks('fire', 'cold')), take(background, build),
    ] }, owner.token).expect(200);
    const held = await read();
    expect(held.entity.resistances).toEqual([...manual, { damageType: 'fire', conditionNote: null }]);
    expect(held.build.features[0].choices[0].selections.map(pick => pick.label)).toEqual(['fire', 'cold']);
    expect(held.build.training.tools).toEqual([]);
    await save({ build: held.build, expectedRevision: held.revisions.build, acquire: [take(boon, held.build, picks('acid', 'cold'))] }, owner.token).expect(200);
    const changed = await read();
    expect(changed.entity.resistances).toEqual([...manual, { damageType: 'fire', conditionNote: null }, { damageType: 'acid', conditionNote: null }]);
    await edit(boon.id, { choices: [choice('fire', 'cold')] });
    const ref = `feature:${held.build.features[0].id}`;
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: ref, expected: { build: changed.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.element' })]);
    expect(refreshed.build.features[0].choices[0].selections.map(pick => pick.key)).toEqual(['resistances:cold']);
    expect((await read()).entity.resistances).toEqual([...manual, { damageType: 'fire', conditionNote: null }]);
    const release = resolveChangePlan(refreshed, { kind: 'background' }, new Map([[background.id, background], [boon.id, boon]]));
    await save({ expectedRevision: refreshed.revisions.build, build: { ...release.build, features: [] }, entity: release.entity }, owner.token).expect(200);
    expect((await read()).entity.resistances).toEqual(manual);
  });

  test('a lineage takes over the parent element once and replays the acquired copy until explicit refresh', async () => {
    const { create, read, save, command, owner, edit, detail } = await setup();
    const legacy = await create({ kind: 'lineage', name: 'Infernal', description: 'Fire.', metadata: {
      replacesParentGrants: ['element'], defenses: [{ category: 'resistances', value: 'fire' }],
    } });
    const parent = await detail((await create({ kind: 'species', name: 'Tiefling', description: 'Legacy.', choices: [
      { ...choice('poison', 'fire', 'necrotic'), count: 1 }, { kind: 'lineage', key: 'lineage', label: 'Legacy', count: 1, optionIds: [legacy.id] },
    ] })).id);
    const build = { ...(await read()).build, species: pcBuildOrigin(parent) };
    await save({ expectedRevision: 0, build, acquire: [take(parent, build, picks('poison'))] }, owner.token).expect(200);
    const first = await read();
    expect(first.entity.resistances).toEqual([{ damageType: 'poison', conditionNote: null }]);
    const answer = [{ key: 'lineage', selections: [{ key: 'pick-1', label: legacy.name, catalogId: legacy.id }] }];
    const options = new Map([[legacy.id, legacy]]);
    await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [
      take(parent, first.build, answer, options), take(legacy, first.build),
    ] }, owner.token).expect(200);
    const held = await read();
    expect(held.entity.resistances).toEqual([{ damageType: 'fire', conditionNote: null }]);
    expect(held.build.species?.choices?.map(choice => choice.key)).toEqual(['lineage']);
    expect(held.build.species?.applied).toContain('replaced.element');
    await edit(legacy.id, { metadata: { replacesParentGrants: ['element'], defenses: [{ category: 'resistances', value: 'necrotic' }] } });
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [{ optionId: parent.id, selections: answer, keys: [] }] }, owner.token).expect(200);
    const replay = await read();
    expect(replay.entity.resistances).toEqual([{ damageType: 'fire', conditionNote: null }]);
    const current = await detail(legacy.id);
    await command({ kind: 'refreshOrigin', originRef: `feature:${held.build.features[0].id}`, expected: { build: replay.revisions.build },
      keys: take(current, replay.build).keys }).expect(200);
    const refreshed = await read();
    expect(refreshed.entity.resistances).toEqual([{ damageType: 'necrotic', conditionNote: null }]);
    await save({ expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, features: [] } }, owner.token).expect(200);
    const cleared = await read();
    expect(cleared.entity.resistances).toEqual([]);
    expect(cleared.build.species?.choices).toEqual([]);
    expect(cleared.build.species?.applied ?? []).not.toContain('replaced.element');
  });

  test('a held parent restores an accepted fixed defense after a lineage and a refresh, never a declined grant', async () => {
    const { create, read, save, command, owner, edit, detail } = await setup();
    const variant = await create({ kind: 'lineage', name: 'Ixalan', description: 'Variant.', metadata: {
      replacesParentGrants: ['resistances-fire', 'resistances-cold'],
    } });
    const parent = await detail((await create({ kind: 'species', name: 'Goblin', description: 'Parent.', metadata: {
      defenses: [
        { category: 'resistances', value: 'fire', grantId: 'resistances-fire' },
        { category: 'resistances', value: 'cold', grantId: 'resistances-cold' },
      ],
    }, choices: [{ kind: 'lineage', key: 'lineage', label: 'Variant', count: 1, optionIds: [variant.id] }] })).id);
    const build = { ...(await read()).build, species: pcBuildOrigin(parent) };
    await save({ expectedRevision: 0, build, acquire: [{ optionId: parent.id, keys: [`${parent.id}:defense:resistances-fire`] }] }, owner.token).expect(200);
    const first = await read();
    expect(first.entity.resistances?.map(entry => entry.damageType)).toEqual(['fire']);
    const answer = [{ key: 'lineage', selections: [{ key: 'pick-1', label: variant.name, catalogId: variant.id }] }];
    await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [
      take(parent, first.build, answer, new Map([[variant.id, variant]])),
    ] }, owner.token).expect(200);
    const held = await read();
    expect(held.entity.resistances).toEqual([]);
    await edit(parent.id, { description: 'New wording.' });
    await command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: held.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.entity.resistances).toEqual([]);
    await save({ expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, features: [] } }, owner.token).expect(200);
    expect((await read()).entity.resistances?.map(entry => entry.damageType)).toEqual(['fire']);
  });

  test('06-F004: save, reload, clear Dwarf, add Keenness and refresh the other range without double counting', async () => {
    const { create, read, save, command, edit, owner, detail, hide } = await setup();
    const background = await create({ kind: 'background', name: 'Scout', description: 'Night watch.', metadata: { senses: { darkvision: 60 } } });
    const dwarf = await create({ kind: 'species', name: 'Dwarf', description: 'Night vision.', metadata: { senses: { darkvision: 120 } } });
    const keen = await create({ kind: 'feat', name: 'Keenness', description: 'Sight.', metadata: { senseEffects: [{ sense: 'darkvision', mode: 'add', distance: 60 }] } });
    const build = { ...(await read()).build, background: pcBuildOrigin(background) };
    await save({ build, expectedRevision: 0, acquire: [take(background, build)] }, owner.token).expect(200);
    const one = await read();
    expect(one.entity.senses).toEqual(['darkvision 60 ft.']);
    const withDwarf = { ...one.build, species: pcBuildOrigin(dwarf) };
    await save({ build: withDwarf, expectedRevision: one.revisions.build, acquire: [take(dwarf, withDwarf)] }, owner.token).expect(200);
    const both = await read();
    expect(both.entity.senses).toEqual(['darkvision 120 ft.']);
    await hide(background.id);
    const redacted = await read();
    expect(redacted.build.background?.applied).toBeUndefined();
    const change = resolveChangePlan(redacted, { kind: 'species' }, new Map([[dwarf.id, dwarf]]));
    expect(change.entity.senses).toEqual(['darkvision 120 ft.']);
    await save({ build: change.build, entity: change.entity, expectedRevision: both.revisions.build }, owner.token).expect(200);
    await hide(background.id, false);
    const cleared = await read();
    expect(cleared.entity.senses).toEqual(['darkvision 60 ft.']);
    await save({ build: cleared.build, expectedRevision: cleared.revisions.build, acquire: [take(keen, cleared.build)] }, owner.token).expect(200);
    const added = await read();
    expect(added.entity.senses).toEqual(['darkvision 120 ft.']);
    await edit(background.id, { metadata: { senses: { darkvision: 90 } } });
    const forged = { ...added.build.background!, applied: ['trait.invalid'] };
    await save({ build: { ...added.build, background: forged }, expectedRevision: added.revisions.build }, owner.token).expect(200);
    const stored = await read();
    expect(stored.entity.senses).toEqual(['darkvision 120 ft.']);
    await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: stored.revisions.build },
      keys: take(await detail(background.id), stored.build).keys }).expect(200);
    const refreshed = await read();
    expect(refreshed.entity.senses).toEqual(['darkvision 150 ft.']);
    await save({ build: { ...refreshed.build, features: [] }, expectedRevision: refreshed.revisions.build }, owner.token).expect(200);
    expect((await read()).entity.senses).toEqual(['darkvision 90 ft.']);
  });
});

// The shapes `featureBenefits.ts` imports by catalog key, taken in build saves: substitutes, saves, psychic resistance and
// the attunement limit (15). The owner kind does not change these checks, so most are feats here.
describe('keyed feature benefits (15)', () => {
  const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const untrained = (category: 'tool' | 'save', key: string, label: string): PcCatalogValue => ({ category, value: `${category}:${key}`, label, eligibility: 'untrained' });
  const tool = (label: string) => untrained('tool', slug(label), label);
  const fixedTool = (label: string) => ({ kind: 'tool' as const, value: label.toLowerCase(), label, source: 'XPHB', grantId: `tool-${slug(label)}` });
  const instead = (key: string, primary: string, values: PcCatalogValue[]) =>
    ({ kind: 'proficiency' as const, key, label: `Instead of ${primary}`, count: 1, substituteFor: `tool-${slug(primary)}`, values });
  const pick = (key: string, ...values: PcCatalogValue[]): PcFeatureChoice => ({ key, selections: values.map(value => ({ key: value.value, label: value.label })) });
  /** The request a client sends: every line its preview ticks. */
  const take = (option: PcCatalogOptionDetail, sheet: PcSheet, selections: PcFeatureChoice[] = []): PcAcquireRequest => ({
    optionId: option.id, selections,
    keys: resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, selections, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });
  /** The same request with a key the server makes no line for. */
  const forced = (request: PcAcquireRequest, option: PcCatalogOptionDetail, ...keys: string[]): PcAcquireRequest =>
    ({ ...request, keys: [...request.keys, ...keys.map(key => `${option.id}:training:${key}`)] });
  const withTools = (sheet: PcSheet, ...tools: string[]) => ({ ...sheet.build, training: { ...sheet.build.training, tools } });

  const armorerInput = (): PcCatalogCreateInput => ({ kind: 'feat', name: 'Tools of the Trade', description: 'Armorer.', metadata: {
    proficiencies: [{ kind: 'armor', value: 'heavy', label: 'Heavy' }, fixedTool("Smith's Tools")],
  }, choices: [instead('tool-instead', "Smith's Tools", [tool("Tinker's Tools"), tool("Alchemist's Supplies")])] });

  test('case A: without Smith\'s Tools the substitute is refused and the feature gives them; with them held, one other tool and Smith\'s kept on removal', async () => {
    const { create, detail, read, save, stored, owner } = await setup();
    const armorer = await detail((await create(armorerInput())).id);
    const fresh = await read();
    const answered = take(armorer, fresh, [pick('tool-instead', tool("Tinker's Tools"))]);
    // No substitute is open: its answer makes no line, and a forced key is refused with nothing written.
    expect(answered.keys.some(key => key.includes('tool-instead'))).toBe(false);
    expect((await save({ expectedRevision: 0, build: fresh.build, acquire: [forced(answered, armorer, 'choice.tool-instead.tool:tinker-s-tools')] }, owner.token)
      .expect(400)).body.details).toEqual([{ path: 'acquire.0.selections.0.selections.0.key', message: 'The character cannot take this value now.' }]);
    expect((await read()).revisions.build).toBe(0);
    await save({ expectedRevision: 0, build: fresh.build, acquire: [take(armorer, fresh)] }, owner.token).expect(200);
    const given = await read();
    expect([given.build.training.armor, given.build.training.tools]).toEqual([['Heavy'], ["Smith's Tools"]]);
    expect((await stored())?.build.features[0].source.applied).toEqual(['grant.tool-smith-s-tools=tool:smith-s-tools', 'own.training:armor.heavy']);
    await save({ expectedRevision: given.revisions.build, build: { ...given.build, features: [] } }, owner.token).expect(200);
    const left = await read();
    expect([left.build.training.armor, left.build.training.tools]).toEqual([[], []]);

    // Smith's Tools trained by hand first: the substitute is open for one different tool, never two.
    const held = (await save({ expectedRevision: left.revisions.build, build: withTools(left, "Smith's Tools") }, owner.token).expect(200)).body as PcSheet;
    const two = take(armorer, held, [pick('tool-instead', tool("Tinker's Tools"), tool("Alchemist's Supplies"))]);
    expect((await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [two] }, owner.token).expect(400)).body.details)
      .toEqual([{ path: 'acquire.0.selections.0.selections', message: 'Choose at most 1.' }]);
    expect((await read()).revisions.build).toBe(held.revisions.build);
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(armorer, held, [pick('tool-instead', tool("Tinker's Tools"))])] }, owner.token).expect(200);
    const taken = await read();
    expect([taken.build.training.armor, taken.build.training.tools]).toEqual([['Heavy'], ["Smith's Tools", "Tinker's Tools"]]);
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, owner.token).expect(200);
    const after = await read();
    expect([after.build.training.armor, after.build.training.tools]).toEqual([[], ["Smith's Tools"]]);
  });

  test('case B: both base tools held give two substitute picks that cannot share one tool', async () => {
    const { create, detail, read, save, owner } = await setup();
    const artisans = [tool("Smith's Tools"), tool("Tinker's Tools"), tool("Potter's Tools")];
    const alchemist = await detail((await create({ kind: 'feat', name: 'Tools of the Trade', description: 'Alchemist.', metadata: {
      proficiencies: [fixedTool("Alchemist's Supplies"), fixedTool('Herbalism Kit')],
    }, choices: [instead('tool-instead-1', "Alchemist's Supplies", artisans), instead('tool-instead-2', 'Herbalism Kit', [tool("Alchemist's Supplies"), ...artisans])] })).id);
    const first = await read();
    const held = (await save({ expectedRevision: 0, build: withTools(first, "Alchemist's Supplies", 'Herbalism Kit') }, owner.token).expect(200)).body as PcSheet;
    const same = take(alchemist, held, [pick('tool-instead-1', tool("Tinker's Tools")), pick('tool-instead-2', tool("Tinker's Tools"))]);
    // The second slot cannot take the value the first already took.
    expect((await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [same] }, owner.token).expect(400)).body.details)
      .toEqual([{ path: 'acquire.0.selections.1.selections.0.key', message: 'The character cannot take this value now.' }]);
    expect((await read()).build.training.tools).toEqual(["Alchemist's Supplies", 'Herbalism Kit']);
    const distinct = [pick('tool-instead-1', tool("Tinker's Tools")), pick('tool-instead-2', tool("Potter's Tools"))];
    await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(alchemist, held, distinct)] }, owner.token).expect(200);
    const taken = await read();
    expect(taken.build.training.tools).toEqual(["Alchemist's Supplies", 'Herbalism Kit', "Tinker's Tools", "Potter's Tools"]);
    // Reopened with its answers, the feature adds nothing.
    const featureId = taken.build.features[0].id;
    expect(resolveAcquirePlan(alchemist, { build: taken.build, entity: taken.entity, featureId, selections: distinct, characterLevel: 1, answered: true }).lines
      .filter(line => line.apply && !line.alreadyPresent)).toEqual([]);
  });

  test('Iron Mind with Wisdom held: Intelligence instead, and leaving takes only Intelligence', async () => {
    const { create, detail, read, save, owner } = await setup();
    const ironMind = await detail((await create({ kind: 'feat', name: 'Iron Mind', description: 'Mind.', metadata: {
      proficiencies: [{ kind: 'save', value: 'wis', label: 'Wisdom', grantId: 'save-wis' }],
    }, choices: [{ kind: 'proficiency', key: 'save-instead', label: 'Instead of Wisdom', count: 1, substituteFor: 'save-wis',
      values: [untrained('save', 'int', 'Intelligence'), untrained('save', 'cha', 'Charisma')] }] })).id);
    const first = await read();
    const held = (await save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    await save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [take(ironMind, held, [pick('save-instead', untrained('save', 'int', 'Intelligence'))])] }, owner.token).expect(200);
    const taken = await read();
    expect([taken.build.saves.wis?.rank, taken.build.saves.int?.rank]).toEqual(['proficient', 'proficient']);
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, owner.token).expect(200);
    const left = await read();
    expect([left.build.saves.wis?.rank, left.build.saves.int?.rank ?? 'none']).toEqual(['proficient', 'none']);
  });

  test('case D: psychic resistance stays while a second source holds it and goes with the last', async () => {
    const { create, detail, read, save, owner } = await setup();
    const psychic = { category: 'resistances' as const, value: 'psychic', grantId: 'resistances-psychic' };
    const guarded = await detail((await create({ kind: 'feat', name: 'Guarded Mind', description: 'Mind.', metadata: { defenses: [psychic] } })).id);
    const ward = await detail((await create({ kind: 'background', name: 'Mindwarden', description: 'Ward.', metadata: { defenses: [psychic] } })).id);
    const first = await read();
    const build = { ...first.build, background: pcBuildOrigin(ward) };
    await save({ expectedRevision: 0, build, acquire: [take(ward, { ...first, build }), take(guarded, { ...first, build })] }, owner.token).expect(200);
    const both = await read();
    expect(both.entity.resistances).toEqual([{ damageType: 'psychic', conditionNote: null }]);
    expect(both.entity.conditionImmunities ?? []).toEqual([]);
    await save({ expectedRevision: both.revisions.build, build: { ...both.build, features: [] } }, owner.token).expect(200);
    const one = await read();
    expect(one.entity.resistances).toEqual([{ damageType: 'psychic', conditionNote: null }]);
    const clear = resolveChangePlan(one, { kind: 'background' }, new Map([[ward.id, ward]]));
    await save({ expectedRevision: one.revisions.build, build: clear.build, entity: clear.entity }, owner.token).expect(200);
    expect((await read()).entity.resistances ?? []).toEqual([]);
  });

  test('case J and policy 3: a limit of 4 admits a fourth attunement, a forged mark is not kept, and after its owner goes the overage stays and new attunement is refused', async () => {
    const { create, detail, read, save, stored, command, owner, replaceInventory } = await setup();
    // A background owner: its marks pass through the request's origin, where only the server writes an ownership mark.
    const adept = await detail((await create({ kind: 'background', name: 'Item Adept', description: 'Adept.', metadata: { attunementLimit: 4 } })).id);
    await replaceInventory([1, 2, 3, 4, 5].map(n => ({ name: `Charm ${n}`, quantity: 1, requiresAttunement: true })));
    const attune = async (index: number, status = 200) => {
      const sheet = await read();
      return (await command({ kind: 'attune', rowId: sheet.inventory.items[index].rowId, completedRest: true,
        expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } }).expect(status)).body as PcSheet & PcSheetConflict;
    };
    for (const index of [0, 1, 2]) await attune(index);
    expect((await attune(3, 409)).reason).toBe('eligibility');

    const first = await read();
    const linked = { ...first, build: { ...first.build, background: pcBuildOrigin(adept) } };
    await save({ expectedRevision: first.revisions.build, build: linked.build, acquire: [take(adept, linked)] }, owner.token).expect(200);
    const taken = await read();
    expect(taken.calculated.attunement).toEqual({ limit: 4, used: 3, available: 1 });
    expect((await stored())?.build.background?.applied).toEqual(['attunement.4']);
    // A request can neither raise the limit by writing the mark itself nor drop the server's.
    const forged = { ...taken.build, background: { ...taken.build.background!, applied: ['attunement.6'] } };
    await save({ expectedRevision: taken.revisions.build, build: forged }, owner.token).expect(200);
    expect((await stored())?.build.background?.applied).toEqual(['attunement.4']);
    expect((await attune(3)).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
    expect((await attune(4, 409)).reason).toBe('eligibility');

    const full = await read();
    const clear = resolveChangePlan(full, { kind: 'background' }, new Map([[adept.id, adept]]));
    await save({ expectedRevision: full.revisions.build, build: clear.build, entity: clear.entity }, owner.token).expect(200);
    const over = await read();
    expect(over.calculated.attunement).toEqual({ limit: 3, used: 4, available: 0 });
    expect(over.inventory.items.filter(item => item.copy?.attuned)).toHaveLength(4);
    expect((await attune(4, 409)).reason).toBe('eligibility');
  });

  // Fix round 1 (Q56). The requests below are the ones a client's preview sends: a feature a class level grants with no
  // line left to add gets no request of its own (acquireDraft.test.ts proves the preview's side).
  type Made = Awaited<ReturnType<typeof setup>>;
  const save = (key: string, label: string) => untrained('save', key, label);
  const fixedSave = (ability: string, label: string) => ({ kind: 'save' as const, value: ability, label, grantId: `save-${ability}` });
  const items = (made: Made) => made.replaceInventory([1, 2, 3, 4, 5].map(n => ({ name: `Charm ${n}`, quantity: 1, requiresAttunement: true })));
  const attune = async ({ read, command }: Made, index: number, status = 200) => {
    const sheet = await read();
    return (await command({ kind: 'attune', rowId: sheet.inventory.items[index].rowId, completedRest: true,
      expected: { build: sheet.revisions.build, inventory: sheet.revisions.inventory } }).expect(status)).body as PcSheet & PcSheetConflict;
  };
  /** A class whose level 2 grants `granted`; the character starts at level 1 with `start` (training set by hand). */
  const classWith = async (made: Made, granted: PcCatalogCreateInput, start: Partial<PcBuild> = {}) => {
    const feature = await made.detail((await made.create(granted)).id);
    const klass = await made.detail((await made.create({ kind: 'class', name: 'Vanguard', description: 'Leads.',
      references: [{ relation: 'progression', optionId: feature.id, level: 2 }] })).id);
    const first = await made.read();
    const build: PcBuild = { ...first.build, ...start, startingClassId: ID,
      classes: [{ id: ID, origin: pcBuildOrigin(klass), hitDie: 8, level: 1 }], levels: [{ level: 1, classId: ID, spells: [] }] };
    const one = (await made.save({ expectedRevision: first.revisions.build, build, acquire: [{ optionId: klass.id, classId: ID, keys: [] }] }).expect(200)).body as PcSheet;
    return { feature, klass, one, catalog: new Map([[klass.id, klass], [feature.id, feature]]) };
  };
  /** Level 2 with the parent's request, then the requests `children` adds (a granted feature's own lines). */
  const levelTwo = (sheet: PcSheet, klass: PcCatalogOptionDetail, feature: PcCatalogOptionDetail, children: PcAcquireRequest[] = [], before: PcAcquireRequest[] = []) => ({
    expectedRevision: sheet.revisions.build,
    build: { ...sheet.build, classes: [{ ...sheet.build.classes[0], level: 2 }], levels: [...sheet.build.levels!, { level: 2, classId: ID, spells: [] }] },
    acquire: [...before, { optionId: klass.id, classId: ID, classLevel: 2, keys: [`${klass.id}:feature:${feature.id}`] }, ...children],
  });
  const undoTwo = async (made: Made, catalog: ReadonlyMap<number, PcCatalogOptionDetail>) => {
    const sheet = await made.read();
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, catalog);
    await made.save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, made.owner.token).expect(200);
    return made.read();
  };
  const ranks = (sheet: PcSheet, ...abilities: ('wis' | 'cha' | 'int')[]) => abilities.map(ability => sheet.build.saves[ability]?.rank ?? 'none');

  const undoAdept = async (mode: 'visible' | 'hidden' | 'equal source' | 'manual limit' | 'edited text' | 'extra copy' | 'independent copy') => {
    const made = await setup();
    const { create, save, read, detail, owner, command, gm } = made;
    const adept = await create({ kind: 'classFeature', name: 'Magic Item Adept', description: 'Adept.', level: 10, metadata: { attunementLimit: 4 } });
    const artificer = await create({ kind: 'class', name: 'Artificer', description: 'Makes things.',
      references: [{ relation: 'progression', optionId: adept.id, level: 10 }] });
    const nine = made.levelTo(await read(), artificer, 9);
    await save(nine).expect(200);
    await command({ kind: 'grantLevel', level: 10, expected: { play: (await read()).revisions.play } }, gm.token).expect(200);
    const ten = made.levelTo(await read(), artificer, 10);
    expect(ten.acquire).toMatchObject([{ optionId: artificer.id, keys: [`${artificer.id}:feature:${adept.id}`] }]);
    await save(ten, owner.token).expect(200);
    const taken = await read();
    const [award] = taken.build.features;
    expect(award).toMatchObject({ classId: ID, level: 10, acquiredAtLevel: 10, source: { catalogId: adept.id } });
    const manual = { ...award, id: 'independent', source: { name: adept.name } };
    const build = { ...taken.build, features: [award, manual] };
    if (mode === 'edited text') build.features[0] = { ...award, paragraphs: ['My wording.'], sourceParagraphs: award.paragraphs };
    // Direct link to the same option, with the same class and level. Echoing the award's marks cannot confer ownership.
    if (mode === 'independent copy') build.features.unshift({ ...award, id: 'direct' as PcFeatureId });
    if (mode === 'extra copy') build.features.push({ ...award, id: 'extra' as PcFeatureId, extra: true });
    if (mode === 'manual limit') build.attunementLimit = 5;
    if (mode === 'equal source') build.background = pcBuildOrigin(await create({
      kind: 'background', name: 'Collector', description: 'Collects.', metadata: { attunementLimit: 4 },
    }));
    await save({ expectedRevision: taken.revisions.build, build }, owner.token).expect(200);
    if (mode === 'hidden') {
      await items(made);
      for (let index = 0; index < 4; index++) await attune(made, index);
    }
    if (mode !== 'visible') await made.hide(adept.id);
    const sheet = await read();
    const visible = await detail(artificer.id, owner.token);
    const options = new Map([[visible.id, visible]]);
    if (mode === 'visible') options.set(adept.id, adept);
    expect(visible.references.map(row => row.option.id)).toEqual(mode === 'visible' ? [adept.id] : []);
    const projected = sheet.build.features.find(row => row.id === award.id)!;
    expect(projected.source.catalogId).toBe(mode === 'visible' ? adept.id : undefined);
    expect(projected.source.applied).toEqual(mode === 'visible' ? ['attunement.4', 'award.class:rune'] : ['attunement.4']);
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 10 }, options);
    expect(undo.keeps.map(row => row.id)).toContain('independent');
    const outcome = [undo.keeps, undo.removes, undo.pending].map(rows => rows.some(row => row.id === award.id));
    expect(outcome).toEqual([mode === 'edited text', mode === 'visible', mode !== 'visible' && mode !== 'edited text']);
    await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.classes[0].level).toBe(9);
    expect(after.build.features.map(row => row.id)).toEqual([
      ...(mode === 'edited text' ? [award.id] : []), ...(mode === 'independent copy' ? ['direct'] : []),
      'independent', ...(mode === 'extra copy' ? ['extra'] : []),
    ]);
    return { made, after };
  };

  test('09-R7: after the player undoes a hidden Artificer 10 award the four items stay attuned at 4/3 and a fifth is refused', async () => {
    const { made, after } = await undoAdept('hidden');
    expect(after.calculated.attunement).toEqual({ used: 4, limit: 3, available: 0 });
    expect(after.inventory.items.filter(row => row.copy?.attuned)).toHaveLength(4);
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
  });

  test.each([
    ['visible', 3], ['equal source', 4], ['manual limit', 5], ['edited text', 4], ['extra copy', 4], ['independent copy', 4],
  ] as const)('09-R7: Artificer Undo with %s leaves the limit at %i', async (mode, limit) => {
    const { after } = await undoAdept(mode);
    expect(after.calculated.attunement.limit).toBe(limit);
  });

  test('15-R1: a level that grants Magic Item Adept with only the parent request raises the limit; an equal owner linked without a request does not stack; Undo and loss fall back', async () => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Magic Item Adept', description: 'Adept.', level: 2, metadata: { attunementLimit: 4 } });
    await made.save(levelTwo(one, klass, feature)).expect(200);
    expect((await made.stored())?.build.features.map(entry => entry.source.applied)).toEqual([['attunement.4', 'award.class:rune']]);
    await items(made);
    for (const index of [0, 1, 2, 3]) await attune(made, index);
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
    expect((await made.read()).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });

    // A background with the same limit, linked by hand with no request, holds it too: still 4, never 8.
    const adept = await made.detail((await made.create({ kind: 'background', name: 'Collector', description: 'Collects.', metadata: { attunementLimit: 4 } })).id);
    const held = await made.read();
    await made.save({ expectedRevision: held.revisions.build, build: { ...held.build, background: pcBuildOrigin(adept) } }, made.owner.token).expect(200);
    expect((await made.stored())?.build.background?.applied).toEqual(['attunement.4']);
    expect((await made.read()).calculated.attunement.limit).toBe(4);
    // Undo of level 2 takes the feature's limit; the background's stays.
    expect((await undoTwo(made, catalog)).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
    const kept = await made.read();
    const clear = resolveChangePlan(kept, { kind: 'background' }, new Map([[adept.id, adept]]));
    await made.save({ expectedRevision: kept.revisions.build, build: clear.build, entity: clear.entity }, made.owner.token).expect(200);
    expect((await made.read()).calculated.attunement).toEqual({ limit: 3, used: 4, available: 0 });
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
  });

  test('15-R1: a feature added to the build by hand, with no request, holds its limit until it goes', async () => {
    const made = await setup();
    const adept = await made.detail((await made.create({ kind: 'feat', name: 'Collector', description: 'Collects.', metadata: { attunementLimit: 5 } })).id);
    const first = await made.read();
    const added = { ...first.build, features: [{ id: 'feature-collector' as PcFeatureId, category: 'feat' as const, name: adept.name,
      source: { name: adept.name, catalogId: adept.id }, paragraphs: [], choices: [] }] };
    const saved = (await made.save({ expectedRevision: 0, build: added }, made.owner.token).expect(200)).body as PcSheet;
    expect(saved.calculated.attunement.limit).toBe(5);
    expect((await made.stored())?.build.features[0].source.applied).toEqual(['attunement.5']);
    await made.save({ expectedRevision: saved.revisions.build, build: { ...saved.build, features: [] } }, made.owner.token).expect(200);
    expect((await made.read()).calculated.attunement.limit).toBe(3);
  });

  test('15-R2: a granted Slippery Mind on a Wisdom save held by hand, saved with only the parent request, leaves the save on Undo', async () => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made,
      { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2, metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } },
      { saves: { wis: { rank: 'proficient' } } });
    await made.save(levelTwo(one, klass, feature)).expect(200);
    expect((await made.stored())?.build.features[0].source.applied).toEqual(['award.class:rune', 'prior.save:wis']);
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual(['proficient']);
  });

  test('15-R2: a declined Slippery Mind save, set by hand later, stays on Undo; one a feat of the same save gave goes with its last owner', async () => {
    const declined = await setup();
    const one = await classWith(declined, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2, metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } });
    const two = (await declined.save(levelTwo(one.one, one.klass, one.feature)).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis')).toEqual(['none']);
    expect((await declined.stored())?.build.features[0].source.applied).toEqual(['award.class:rune', 'prior.save:wis']);
    await declined.save({ expectedRevision: two.revisions.build, build: { ...two.build, saves: { wis: { rank: 'proficient' } } } }, declined.owner.token).expect(200);
    expect(ranks(await undoTwo(declined, one.catalog), 'wis')).toEqual(['proficient']);

    // A feat earlier in the same save gives Wisdom: the granted feature owns it as a second claim, not as the character's.
    const shared = await setup();
    const made = await classWith(shared, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2, metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } });
    const steady = await shared.detail((await shared.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const feat = { optionId: steady.id, keys: [`${steady.id}:feature:${steady.id}`, `${steady.id}:save:wis`] };
    const both = (await shared.save(levelTwo(made.one, made.klass, made.feature, [], [feat])).expect(200)).body as PcSheet;
    const slippery = (await shared.stored())?.build.features.find(entry => entry.name === 'Slippery Mind');
    expect(slippery?.source.applied ?? []).not.toContain('prior.save:wis');
    await shared.save({ expectedRevision: both.revisions.build, build: { ...both.build, features: both.build.features.filter(entry => entry.name !== 'Steady') } }, shared.owner.token).expect(200);
    expect(ranks(await shared.read(), 'wis')).toEqual(['proficient']);
    expect(ranks(await undoTwo(shared, made.catalog), 'wis')).toEqual(['none']);
  });

  const ironMindInput = (): PcCatalogCreateInput => ({ kind: 'feat', name: 'Iron Mind', description: 'Mind.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] },
    choices: [{ kind: 'proficiency', key: 'save-instead', label: 'Instead of Wisdom', count: 1, substituteFor: 'save-wis', values: [save('int', 'Intelligence'), save('cha', 'Charisma')] }] });

  test('15-R3: a taken substitute stays the owner\'s after its trigger goes: flagged for review, a new pick refused, released with its owner', async () => {
    const made = await setup();
    const ironMind = await made.detail((await made.create(ironMindInput())).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'proficient' } } } }, made.owner.token).expect(200)).body as PcSheet;
    await made.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(ironMind, held, [pick('save-instead', save('int', 'Intelligence'))])] }, made.owner.token).expect(200);
    const taken = await made.read();
    // Wisdom cleared by hand: Intelligence and its answer stay, and the answer is flagged.
    const cleared = (await made.save({ expectedRevision: taken.revisions.build, build: { ...taken.build, saves: { ...taken.build.saves, wis: { rank: 'none' } } } }, made.owner.token).expect(200)).body as PcSheet;
    expect(ranks(cleared, 'wis', 'int')).toEqual(['none', 'proficient']);
    const featureId = cleared.build.features[0].id;
    expect(cleared.build.features[0].choices).toEqual([pick('save-instead', save('int', 'Intelligence'))]);
    expect(pcSubstitutesForReview(ironMind, { build: cleared.build, featureId, characterLevel: 1 })).toEqual(['save-instead']);
    // A new pick needs the trigger: Charisma is refused and nothing is written.
    const charisma = [pick('save-instead', save('cha', 'Charisma'))];
    expect((await made.save({ expectedRevision: cleared.revisions.build, build: cleared.build,
      acquire: [{ optionId: ironMind.id, featureId, selections: charisma, keys: [`${ironMind.id}:save:choice.save-instead.save:cha`] }] }, made.owner.token).expect(400)).body.details)
      .toEqual([{ path: 'acquire.0.selections.0.selections.0.key', message: 'The character cannot take this value now.' }]);
    expect((await made.read()).revisions.build).toBe(cleared.revisions.build);
    await made.save({ expectedRevision: cleared.revisions.build, build: { ...cleared.build, features: [] } }, made.owner.token).expect(200);
    expect(ranks(await made.read(), 'wis', 'int')).toEqual(['none', 'none']);
  });

  test('15-R3: Smith\'s Tools cleared by hand keeps the Armorer\'s substitute tool until the Armorer goes', async () => {
    const made = await setup();
    const armorer = await made.detail((await made.create(armorerInput())).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: withTools(first, "Smith's Tools") }, made.owner.token).expect(200)).body as PcSheet;
    await made.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(armorer, held, [pick('tool-instead', tool("Tinker's Tools"))])] }, made.owner.token).expect(200);
    const taken = await made.read();
    const cleared = (await made.save({ expectedRevision: taken.revisions.build, build: withTools(taken, "Tinker's Tools") }, made.owner.token).expect(200)).body as PcSheet;
    expect([cleared.build.training.armor, cleared.build.training.tools]).toEqual([['Heavy'], ["Tinker's Tools"]]);
    expect(pcSubstitutesForReview(armorer, { build: cleared.build, featureId: cleared.build.features[0].id, characterLevel: 1 })).toEqual(['tool-instead']);
    await made.save({ expectedRevision: cleared.revisions.build, build: { ...cleared.build, features: [] } }, made.owner.token).expect(200);
    const left = await made.read();
    expect([left.build.training.armor, left.build.training.tools]).toEqual([[], []]);
  });

  test('15-R4: a refresh that drops a fixed save releases it with its grant mark; a save another feat claims, or held before, stays', async () => {
    const slippery = (): PcCatalogCreateInput => ({ kind: 'feat', name: 'Slippery Mind', description: 'Slippery.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom'), fixedSave('cha', 'Charisma')] } });
    const refresh = async (made: Made, optionId: number) => {
      await made.edit(optionId, { metadata: { proficiencies: [fixedSave('cha', 'Charisma')] } });
      const sheet = await made.read();
      const feature = sheet.build.features.find(entry => entry.source.catalogId === optionId)!;
      await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } }).expect(200);
      return { sheet: await made.read(), stored: (await made.stored())?.build.features.find(entry => entry.id === feature.id)?.source.applied };
    };
    const sole = await setup();
    const option = await sole.detail((await sole.create(slippery())).id);
    await sole.save({ expectedRevision: 0, build: (await sole.read()).build, acquire: [take(option, await sole.read())] }, sole.owner.token).expect(200);
    expect((await sole.stored())?.build.features[0].source.applied).toEqual(['grant.save-wis=save:wis', 'grant.save-cha=save:cha']);
    const after = await refresh(sole, option.id);
    expect(ranks(after.sheet, 'wis', 'cha')).toEqual(['none', 'proficient']);
    expect(after.stored).toEqual(['grant.save-cha=save:cha']);

    // Wisdom held by hand before the feat (no grant mark), and a second feat's Wisdom: both stay.
    const other = await setup();
    const again = await other.detail((await other.create(slippery())).id);
    const steady = await other.detail((await other.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const start = await other.read();
    await other.save({ expectedRevision: 0, build: start.build, acquire: [take(again, start), take(steady, start)] }, other.owner.token).expect(200);
    expect(ranks((await refresh(other, again.id)).sheet, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
    const manual = await setup();
    const third = await manual.detail((await manual.create(slippery())).id);
    const blank = await manual.read();
    const wise = (await manual.save({ expectedRevision: 0, build: { ...blank.build, saves: { wis: { rank: 'proficient' } } } }, manual.owner.token).expect(200)).body as PcSheet;
    await manual.save({ expectedRevision: wise.revisions.build, build: wise.build, acquire: [take(third, wise)] }, manual.owner.token).expect(200);
    expect(ranks((await refresh(manual, third.id)).sheet, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
  });

  test('15-R5: two requests of one save cannot give one substitute slot two answers; one answer is one grant, released with its feature', async () => {
    const made = await setup();
    const ironMind = await made.detail((await made.create(ironMindInput())).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'proficient' } } } }, made.owner.token).expect(200)).body as PcSheet;
    const open = (await made.save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [{ optionId: ironMind.id, keys: [`${ironMind.id}:feature:${ironMind.id}`] }] }, made.owner.token).expect(200)).body as PcSheet;
    const featureId = open.build.features[0].id;
    const answer = (key: 'int' | 'cha', label: string) => ({ optionId: ironMind.id, featureId, selections: [pick('save-instead', save(key, label))],
      keys: [`${ironMind.id}:save:choice.save-instead.save:${key}`] });
    expect((await made.save({ expectedRevision: open.revisions.build, build: open.build, acquire: [answer('int', 'Intelligence'), answer('cha', 'Charisma')] }, made.owner.token)
      .expect(400)).body.details).toEqual([{ path: 'acquire.1.selections.0.selections', message: 'Give one answer to this choice in a save.' }]);
    const unchanged = await made.read();
    expect([unchanged.revisions.build, ...ranks(unchanged, 'int', 'cha')]).toEqual([open.revisions.build, 'none', 'none']);
    const twice = (await made.save({ expectedRevision: open.revisions.build, build: open.build, acquire: [answer('int', 'Intelligence')] }, made.owner.token)
      .expect(200)).body as PcSheet;
    expect(ranks(twice, 'wis', 'int', 'cha')).toEqual(['proficient', 'proficient', 'none']);
    await made.save({ expectedRevision: twice.revisions.build, build: { ...twice.build, features: [] } }, made.owner.token).expect(200);
    expect(ranks(await made.read(), 'wis', 'int')).toEqual(['proficient', 'none']);
  });

  test.each([
    ['slot 1 changed to the tool slot 2 kept', "Potter's Tools", 'tool-instead-1'],
    ['slot 2 changed to the tool slot 1 kept', "Tinker's Tools", 'tool-instead-2'],
  ])('15-R6: %s is refused without a write', async (_, value, slot) => {
    const made = await setup();
    const artisans = [tool("Tinker's Tools"), tool("Potter's Tools"), tool("Smith's Tools")];
    const alchemist = await made.detail((await made.create({ kind: 'feat', name: 'Tools of the Trade', description: 'Alchemist.', metadata: {
      proficiencies: [fixedTool("Alchemist's Supplies"), fixedTool('Herbalism Kit')],
    }, choices: [instead('tool-instead-1', "Alchemist's Supplies", artisans), instead('tool-instead-2', 'Herbalism Kit', artisans)] })).id);
    const first = await made.read();
    const held = (await made.save({ expectedRevision: 0, build: withTools(first, "Alchemist's Supplies", 'Herbalism Kit') }, made.owner.token).expect(200)).body as PcSheet;
    await made.save({ expectedRevision: held.revisions.build, build: held.build,
      acquire: [take(alchemist, held, [pick('tool-instead-1', tool("Tinker's Tools")), pick('tool-instead-2', tool("Potter's Tools"))])] }, made.owner.token).expect(200);
    const taken = await made.read();
    const tools = taken.build.training.tools.filter(name => name !== value);
    const hand = (await made.save({ expectedRevision: taken.revisions.build, build: { ...taken.build, training: { ...taken.build.training, tools } } }, made.owner.token).expect(200)).body as PcSheet;
    const featureId = hand.build.features[0].id;
    const selections = [pick(slot, tool(value))];
    const keys = [`${alchemist.id}:training:choice.${slot}.tool:${slug(value)}`];
    expect((await made.save({ expectedRevision: hand.revisions.build, build: hand.build, acquire: [{ optionId: alchemist.id, featureId, selections, keys }] }, made.owner.token)
      .expect(400)).body.details).toEqual([{ path: 'acquire.0.selections.0.selections.0.key', message: 'The character cannot take this value now.' }]);
    const after = await made.read();
    expect([after.revisions.build, after.build.training.tools, after.build.features[0].choices]).toEqual([hand.revisions.build, tools, hand.build.features[0].choices]);
  });

  test('15-R7: a player reads the limit a hidden owner holds, keeps it through an unchanged save, and the command guard agrees', async () => {
    const made = await setup();
    const adept = await made.detail((await made.create({ kind: 'feat', name: 'Item Adept', description: 'Adept.', metadata: { attunementLimit: 4 } })).id);
    await items(made);
    for (const index of [0, 1, 2]) await attune(made, index);
    const first = await made.read();
    await made.save({ expectedRevision: first.revisions.build, build: first.build, acquire: [take(adept, first)] }, made.owner.token).expect(200);
    await made.hide(adept.id);
    const player = await made.read();
    expect(player.build.features[0].source).toEqual({ name: 'Item Adept', book: 'homebrew', applied: ['attunement.4'] });
    expect(player.calculated.attunement).toEqual({ limit: 4, used: 3, available: 1 });
    const resent = (await made.save({ expectedRevision: player.revisions.build, build: player.build }, made.owner.token).expect(200)).body as PcSheet;
    expect(resent.calculated.attunement.limit).toBe(4);
    expect((await made.stored())?.build.features[0].source).toMatchObject({ catalogId: adept.id, applied: ['attunement.4'] });
    expect((await attune(made, 3)).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
    expect((await attune(made, 4, 409)).reason).toBe('eligibility');
    expect((await made.read()).calculated.attunement).toEqual({ limit: 4, used: 4, available: 0 });
  });

  test('15-R8: Rogue 15 Undo cannot confirm either save until the hidden fixed grant is checked', async () => {
    const { create, read, save, levelTo, command, owner, gm, hide } = await setup();
    const wisdom = fixedSave('wis', 'Wisdom');
    const steady = await create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [wisdom] } });
    const mind = await create({ kind: 'classFeature', name: 'Slippery Mind', description: 'Mind.', level: 15,
      metadata: { proficiencies: [wisdom, fixedSave('cha', 'Charisma')] } });
    const rogue = await create({ kind: 'class', name: 'Rogue', description: 'Rogue.',
      references: [{ relation: 'progression', optionId: mind.id, level: 15 }] });
    await save(levelTo(await read(), rogue, 14)).expect(200);
    const base = await read();
    await command({ kind: 'grantLevel', level: 15, expected: { play: base.revisions.play } }, gm.token).expect(200);
    await save({ expectedRevision: base.revisions.build, build: base.build, acquire: [take(steady, base)] }, owner.token).expect(200);
    const step = levelTo(await read(), rogue, 15);
    const child = { optionId: mind.id, classId: ID, keys: [`${mind.id}:save:cha`] };
    await save({ ...step, acquire: [...step.acquire, child] }, owner.token).expect(200);
    await hide(steady.id);
    const sheet = await read();
    expect(ranks(sheet, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
    expect(sheet.build.features[0].source).toEqual({ name: 'Steady', book: 'homebrew' });
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 15 }, new Map([[rogue.id, rogue], [mind.id, mind]]));
    // Slippery Mind is a linked class feature that goes, so the unrelated hidden Steady is also Checked on save (08-R8, accepted
    // as conservative): the redaction cannot tell it from a nested award. The locked save keeps it below.
    expect(undo.pending.map(row => row.label).sort()).toEqual(['CHA saving throws', 'Steady', 'WIS saving throws']);
    expect([...undo.keeps, ...undo.removes].filter(row => row.what === 'training' || row.label === 'Steady')).toEqual([]);
    await save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.classes[0].level).toBe(14);
    expect(ranks(after, 'wis', 'cha')).toEqual(['proficient', 'none']);
    expect(after.build.features).toEqual([sheet.build.features[0]]);
  });

  test.each([
    ['a Wisdom answer', { choices: [{ kind: 'proficiency' as const, key: 'save-1', label: 'A save', count: 1, values: [save('wis', 'Wisdom')] }] }, [pick('save-1', save('wis', 'Wisdom'))]],
    ['a fixed Wisdom save', { metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } }, []],
  ])('15-R8: Undo as a player keeps the Wisdom save of a hidden feat (%s) and takes only Charisma', async (_, steadyInput, selections) => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2,
      metadata: { proficiencies: [fixedSave('wis', 'Wisdom'), fixedSave('cha', 'Charisma')] } });
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', ...steadyInput })).id);
    const feat = take(steady, one, selections);
    const withFeat = (await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [feat] }).expect(200)).body as PcSheet;
    expect(ranks(withFeat, 'wis')).toEqual(['proficient']);
    const child = { optionId: feature.id, classId: ID, keys: [`${feature.id}:save:cha`] };
    const two = (await made.save(levelTwo(withFeat, klass, feature, [child])).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis', 'cha')).toEqual(['proficient', 'proficient']);
    await made.hide(steady.id);
    const player = await made.read();
    expect(player.build.features.find(entry => entry.name === 'Steady')?.source.catalogId).toBeUndefined();
    const after = await undoTwo(made, catalog);
    expect(ranks(after, 'wis', 'cha')).toEqual(['proficient', 'none']);
    expect(after.build.features.map(entry => [entry.name, entry.source.catalogId])).toEqual([['Steady', undefined]]);
    expect((await made.stored())?.build.features.map(entry => entry.source.catalogId)).toEqual([steady.id]);
  });

  test('15-R9: a half Wisdom save comes back when the grant goes, by removal or Undo; Expertise set by hand stays', async () => {
    const slippery = { kind: 'feat' as const, name: 'Slippery Mind', description: 'Slippery.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } };
    const plain = await setup();
    const option = await plain.detail((await plain.create(slippery)).id);
    const first = await plain.read();
    const half = (await plain.save({ expectedRevision: 0, build: { ...first.build, saves: { wis: { rank: 'half' } } } }, plain.owner.token).expect(200)).body as PcSheet;
    const taken = (await plain.save({ expectedRevision: half.revisions.build, build: half.build, acquire: [take(option, half)] }, plain.owner.token).expect(200)).body as PcSheet;
    expect(ranks(taken, 'wis')).toEqual(['proficient']);
    expect((await plain.stored())?.build.features[0].source.applied).toEqual(['grant.save-wis=save:wis', 'rank.save:wis=half']);
    const removed = (await plain.save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } }, plain.owner.token).expect(200)).body as PcSheet;
    expect(ranks(removed, 'wis')).toEqual(['half']);
    // Raised to Expertise by hand after the grant: removal keeps it.
    const again = (await plain.save({ expectedRevision: removed.revisions.build, build: removed.build, acquire: [take(option, removed)] }, plain.owner.token).expect(200)).body as PcSheet;
    const expert = (await plain.save({ expectedRevision: again.revisions.build, build: { ...again.build, saves: { wis: { rank: 'expertise' } } } }, plain.owner.token).expect(200)).body as PcSheet;
    await plain.save({ expectedRevision: expert.revisions.build, build: { ...expert.build, features: [] } }, plain.owner.token).expect(200);
    expect(ranks(await plain.read(), 'wis')).toEqual(['expertise']);

    const undo = await setup();
    const { feature, klass, one, catalog } = await classWith(undo, { ...slippery, kind: 'classFeature', level: 2 }, { saves: { wis: { rank: 'half' } } });
    const two = (await undo.save(levelTwo(one, klass, feature, [{ optionId: feature.id, classId: ID, keys: [`${feature.id}:save:wis`] }])).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis')).toEqual(['proficient']);
    const plan = resolveChangePlan(await undo.read(), { kind: 'removeLevels', fromLevel: 2 }, catalog);
    expect(plan.build.saves.wis?.rank).toBe('half');
    expect(ranks(await undoTwo(undo, catalog), 'wis')).toEqual(['half']);
  });

  // Fix round 2 (Q56). Keyed records use the grants `featureBenefits.ts` emits; the Armorer's heavy armor is 02's, named in place.
  type Granted = { kind: 'weapon' | 'armor' | 'skill' | 'tool'; label: string };
  const level = (sheet: PcSheet, { kind, label }: Granted) => kind === 'skill'
    ? sheet.build.skills[label.toLowerCase() as 'insight']?.rank ?? 'none'
    : sheet.build.training[({ weapon: 'weapons', armor: 'armor', tool: 'tools' } as const)[kind]].includes(label) ? 'proficient' : 'none';
  const rankMarks = async (made: Made) => {
    const build = (await made.stored())?.build;
    return (build?.features ?? []).flatMap(entry => (entry.source.applied ?? []).filter(mark => mark.startsWith('rank.')).map(mark => `${entry.name}: ${mark}`));
  };
  const refreshFeature = async (made: Made, optionId: number, change: Partial<PcCatalogCreateInput>) => {
    await made.edit(optionId, change);
    const sheet = await made.read();
    const feature = sheet.build.features.find(entry => entry.source.catalogId === optionId)!;
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build } }).expect(200);
    return made.read();
  };
  const HEAVY = { kind: 'armor' as const, value: 'heavy', label: 'Heavy', grantId: 'armor-heavy' };
  const keyed = (key: string, extra: PcCatalogProficiency[] = []): PcCatalogProficiency[] => [...extra, ...FEATURE_BENEFITS[key].fixed!.map(grant => ({ ...grant }))];

  test.each([
    ['EFA Battle Ready', keyed('subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa'), { kind: 'weapon', label: 'Martial' }, undefined],
    ['EFA Artillerist', keyed('subclassFeature:tools of the trade|artificer|efa|artillerist|efa|3|efa'), { kind: 'weapon', label: 'Hand Crossbow' }, { kind: 'tool', label: "Woodcarver's Tools" }],
    ['XPHB Valor', keyed('subclassFeature:martial training|bard|xphb|valor|xphb|3|xphb'), { kind: 'armor', label: 'Medium' }, { kind: 'armor', label: 'Shield' }],
    ['XPHB Mercy', keyed('subclassFeature:implements of mercy|monk|xphb|mercy|xphb|3|xphb'), { kind: 'skill', label: 'Insight' }, { kind: 'skill', label: 'Medicine' }],
    ['EFA Armorer', keyed('subclassFeature:tools of the trade|artificer|efa|armorer|efa|3|efa', [HEAVY]), { kind: 'armor', label: 'Heavy' }, { kind: 'tool', label: "Smith's Tools" }],
  ] as [string, PcCatalogProficiency[], Granted, Granted | undefined][])('15-R4: %s: a refresh with no dropped answer releases its sole dropped grant and keeps manual or overlapping training', async (name, proficiencies, dropped, kept) => {
    const without = { metadata: { proficiencies: proficiencies.filter(grant => grant.label !== dropped.label) } };
    const markOf = (grant: PcCatalogProficiency) => `grant.${grant.grantId}=`;
    // Sole owner: every fixed grant is marked, and the refresh releases the dropped one with its mark.
    const sole = await setup();
    const option = await sole.detail((await sole.create({ kind: 'feat', name, description: name, metadata: { proficiencies } })).id);
    const fresh = await sole.read();
    await sole.save({ expectedRevision: 0, build: fresh.build, acquire: [take(option, fresh)] }, sole.owner.token).expect(200);
    const marks = (await sole.stored())?.build.features[0].source.applied ?? [];
    expect(proficiencies.filter(grant => !marks.some(mark => mark.startsWith(markOf(grant))))).toEqual([]);
    const after = await refreshFeature(sole, option.id, without);
    expect([level(after, dropped), kept && level(after, kept)]).toEqual(['none', kept && 'proficient']);
    const left = (await sole.stored())?.build.features[0].source.applied ?? [];
    expect(left.filter(mark => mark.startsWith(markOf(proficiencies.find(grant => grant.label === dropped.label)!)))).toEqual([]);
    expect(left).toHaveLength(proficiencies.length - 1);

    // Held by hand before the grant: no grant mark, and it stays.
    const manual = await setup();
    const own = await manual.detail((await manual.create({ kind: 'feat', name, description: name, metadata: { proficiencies } })).id);
    const blank = await manual.read();
    const hand: PcBuild = dropped.kind === 'skill' ? { ...blank.build, skills: { insight: { rank: 'proficient' } } }
      : { ...blank.build, training: { ...blank.build.training, [{ weapon: 'weapons', armor: 'armor', tool: 'tools' }[dropped.kind]]: [dropped.label] } };
    const held = (await manual.save({ expectedRevision: 0, build: hand }, manual.owner.token).expect(200)).body as PcSheet;
    await manual.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(own, held)] }, manual.owner.token).expect(200);
    expect(level(await refreshFeature(manual, own.id, without), dropped)).toBe('proficient');

    // A second feat's overlapping grant keeps it through the refresh; that feat's removal is the final release, and no
    // owner holds a mark for it afterwards.
    const overlap = await setup();
    const first = await overlap.detail((await overlap.create({ kind: 'feat', name, description: name, metadata: { proficiencies } })).id);
    const drill = await overlap.detail((await overlap.create({ kind: 'feat', name: 'Drill', description: 'Drill.', metadata: {
      proficiencies: proficiencies.filter(grant => grant.label === dropped.label) } })).id);
    const start = await overlap.read();
    await overlap.save({ expectedRevision: 0, build: start.build, acquire: [take(first, start)] }, overlap.owner.token).expect(200);
    const one = await overlap.read();
    await overlap.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(drill, one)] }, overlap.owner.token).expect(200);
    const both = await refreshFeature(overlap, first.id, without);
    expect(level(both, dropped)).toBe('proficient');
    await overlap.save({ expectedRevision: both.revisions.build, build: { ...both.build, features: both.build.features.filter(entry => entry.name !== 'Drill') } }, overlap.owner.token).expect(200);
    const gone = await overlap.read();
    expect([level(gone, dropped), kept && level(gone, kept)]).toEqual(['none', kept && 'proficient']);
    const owned = (await overlap.stored())?.build.features.flatMap(entry => entry.source.applied ?? []) ?? [];
    expect(owned.filter(mark => mark.includes(dropped.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')))).toEqual([]);
  });

  // Q57: a second claimant records its accepted fixed grant (`share.`), apart from the `grant.` mark a substitute reads.
  const marksNaming = async (made: Made, identity: string) => ((await made.stored())?.build.features ?? [])
    .flatMap(entry => (entry.source.applied ?? []).filter(mark => mark.endsWith(`=${identity}`) || mark.endsWith(`.${identity}=half`)).map(mark => `${entry.name}: ${mark}`));
  const leave = async (made: Made, name: string, optionId: number, way: 'removal' | 'refresh', without: Partial<PcCatalogCreateInput>) => {
    if (way === 'refresh') return refreshFeature(made, optionId, without);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== name) } }).expect(200);
    return made.read();
  };

  test.each(['removal', 'refresh'] as const)('15-R4 (Q57): Battle Ready leaves by %s; Drill\'s second claim keeps Martial through reload, and its refresh with no dropped pick is the final release', async way => {
    const made = await setup();
    const proficiencies = keyed('subclassFeature:battle ready|artificer|efa|battle smith|efa|3|efa');
    const martial = proficiencies.find(grant => grant.label === 'Martial')!;
    const ready = await made.detail((await made.create({ kind: 'feat', name: 'Battle Ready', description: 'Ready.', metadata: { proficiencies } })).id);
    const drill = await made.detail((await made.create({ kind: 'feat', name: 'Drill', description: 'Drill.', metadata: { proficiencies: [martial] } })).id);
    const start = await made.read();
    await made.save({ expectedRevision: 0, build: start.build, acquire: [take(ready, start)] }).expect(200);
    const one = await made.read();
    // Martial is held: Drill's request applies nothing, so its line earns no grant mark, only the share mark.
    expect(take(drill, one).keys).toEqual([`${drill.id}:feature:${drill.id}`]);
    await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(drill, one)] }).expect(200);
    expect(await marksNaming(made, 'weapon:martial')).toEqual(['Battle Ready: grant.weapon-martial=weapon:martial', 'Drill: share.weapon-martial=weapon:martial']);

    await leave(made, 'Battle Ready', ready.id, way, { metadata: { proficiencies: proficiencies.filter(grant => grant !== martial) } });
    const reloaded = await made.read();
    expect(level(reloaded, { kind: 'weapon', label: 'Martial' })).toBe('proficient');
    expect(await marksNaming(made, 'weapon:martial')).toEqual(['Drill: share.weapon-martial=weapon:martial']);
    // A player's request can neither forge nor drop the mark.
    await made.save({ expectedRevision: reloaded.revisions.build, build: reloaded.build }, made.owner.token).expect(200);
    expect(await marksNaming(made, 'weapon:martial')).toEqual(['Drill: share.weapon-martial=weapon:martial']);

    const after = await refreshFeature(made, drill.id, { metadata: { proficiencies: [] } });
    expect(level(after, { kind: 'weapon', label: 'Martial' })).toBe('none');
    expect(after.build.features.find(entry => entry.name === 'Drill')?.choices).toEqual([]);
    expect(await marksNaming(made, 'weapon:martial')).toEqual([]);
  });

  test.each([
    ['removal', 'none', 'none'], ['refresh', 'none', 'none'], ['removal', 'half', 'half'], ['refresh', 'half', 'half'], ['refresh', 'proficient', 'proficient'],
  ] as const)('15-R4 (Q57): a parent-only Slippery Mind beside a WIS feat that leaves by %s; from %s, its final refresh gives %s with no mark left', async (way, start, result) => {
    const made = await setup();
    const { feature, klass, one } = await classWith(made, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2,
      metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } }, start === 'none' ? {} : { saves: { wis: { rank: start } } });
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const withFeat = (await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(steady, one)] }).expect(200)).body as PcSheet;
    // Only the parent's request: the granted feature is settled as a second claim (or, from a value held by hand, as not its own).
    await made.save(levelTwo(withFeat, klass, feature)).expect(200);
    expect(await marksNaming(made, 'save:wis')).toEqual(start === 'proficient' ? [] : [
      'Steady: grant.save-wis=save:wis', ...start === 'half' ? ['Steady: rank.save:wis=half'] : [], 'Slippery Mind: share.save-wis=save:wis',
    ]);

    await leave(made, 'Steady', steady.id, way, { metadata: { proficiencies: [] } });
    const reloaded = await made.read();
    expect(ranks(reloaded, 'wis')).toEqual(['proficient']);
    expect(await marksNaming(made, 'save:wis')).toEqual(start === 'proficient' ? [] : [
      'Slippery Mind: share.save-wis=save:wis', ...start === 'half' ? ['Slippery Mind: rank.save:wis=half'] : [],
    ]);
    expect(ranks(await refreshFeature(made, feature.id, { metadata: { proficiencies: [] } }), 'wis')).toEqual([result]);
    expect(await marksNaming(made, 'save:wis')).toEqual([]);
  });

  test('15-R4 (Q57): Iron Mind beside a WIS feat keeps its open substitute and answer as ownership changes; the feat\'s exit adds no trigger', async () => {
    const made = await setup();
    const ironMind = await made.detail((await made.create(ironMindInput())).id);
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const first = await made.read();
    await made.save({ expectedRevision: 0, build: first.build, acquire: [take(steady, first)] }).expect(200);
    const held = await made.read();
    const answer = [pick('save-instead', save('int', 'Intelligence'))];
    await made.save({ expectedRevision: held.revisions.build, build: held.build, acquire: [take(ironMind, held, answer)] }).expect(200);
    expect(await marksNaming(made, 'save:wis')).toEqual(['Steady: grant.save-wis=save:wis', 'Iron Mind: share.save-wis=save:wis']);
    const substitutes = (sheet: PcSheet) => {
      const featureId = sheet.build.features.find(entry => entry.name === 'Iron Mind')!.id;
      return [pcOpenSubstitutes(ironMind, { build: sheet.build, featureId, characterLevel: 1 }), pcSubstitutesForReview(ironMind, { build: sheet.build, featureId, characterLevel: 1 })];
    };
    expect(substitutes(await made.read())).toEqual([['save-instead'], []]);

    const after = await leave(made, 'Steady', steady.id, 'removal', {});
    expect(ranks(after, 'wis', 'int')).toEqual(['proficient', 'proficient']);
    expect(substitutes(after)).toEqual([['save-instead'], []]);
    expect(after.build.features.map(entry => [entry.name, entry.choices])).toEqual([['Iron Mind', answer]]);
    // An unchanged refresh keeps the answer and adds no second substitute.
    const refreshed = await refreshFeature(made, ironMind.id, {});
    expect([ranks(refreshed, 'wis', 'int'), refreshed.build.features[0].choices, substitutes(refreshed)]).toEqual([['proficient', 'proficient'], answer, [['save-instead'], []]]);
    expect(await marksNaming(made, 'save:wis')).toEqual(['Iron Mind: share.save-wis=save:wis']);
  });

  /** A half Wisdom save raised by a feat, then Slippery Mind at level 2 with the parent request only (Wisdom held). */
  const overlapping = async () => {
    const made = await setup();
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Slippery Mind', description: 'Slippery.', level: 2,
      metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } }, { saves: { wis: { rank: 'half' } } });
    const steady = await made.detail((await made.create({ kind: 'feat', name: 'Steady', description: 'Steady.', metadata: { proficiencies: [fixedSave('wis', 'Wisdom')] } })).id);
    const withFeat = (await made.save({ expectedRevision: one.revisions.build, build: one.build, acquire: [take(steady, one)] }).expect(200)).body as PcSheet;
    expect(await rankMarks(made)).toEqual(['Steady: rank.save:wis=half']);
    const two = (await made.save(levelTwo(withFeat, klass, feature)).expect(200)).body as PcSheet;
    expect(ranks(two, 'wis')).toEqual(['proficient']);
    const dropFeat = async (token?: string) => {
      const sheet = await made.read(token);
      return (await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Steady') } }, token)
        .expect(200)).body as PcSheet;
    };
    return { made, feature, catalog, steady, dropFeat };
  };

  test.each(['Undo', 'direct removal'])('15-R9: the feat leaves first in its own save; Slippery Mind carries the half baseline through reload, and %s gives it back', async way => {
    const { made, catalog, dropFeat } = await overlapping();
    expect(ranks(await dropFeat(), 'wis')).toEqual(['proficient']);
    expect(await rankMarks(made)).toEqual(['Slippery Mind: rank.save:wis=half']);
    // The client reads the carried baseline on the visible owner; its plan sends half.
    const reloaded = await made.read();
    expect(reloaded.build.features.find(entry => entry.name === 'Slippery Mind')?.source.applied).toContain('rank.save:wis=half');
    const after = way === 'Undo' ? await undoTwo(made, catalog)
      : (await made.save({ expectedRevision: reloaded.revisions.build, build: { ...reloaded.build, features: [] } }).expect(200)).body as PcSheet;
    expect(ranks(after, 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test('15-R9: Slippery Mind leaves first by Undo; the feat keeps its baseline and its later removal gives half back', async () => {
    const { made, catalog, dropFeat } = await overlapping();
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual(['proficient']);
    expect(await rankMarks(made)).toEqual(['Steady: rank.save:wis=half']);
    expect(ranks(await dropFeat(), 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test('15-R9: a refresh that drops the last claim gives half back and clears the carried baseline', async () => {
    const { made, feature, dropFeat } = await overlapping();
    await dropFeat();
    const after = await refreshFeature(made, feature.id, { metadata: { proficiencies: [] } });
    expect(ranks(after, 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test('15-R9: a hidden survivor carries the baseline without disclosing its link; Undo later gives half back', async () => {
    const { made, feature, catalog, dropFeat } = await overlapping();
    await made.hide(feature.id);
    const player = await dropFeat(made.owner.token);
    expect(ranks(player, 'wis')).toEqual(['proficient']);
    const hidden = player.build.features.find(entry => entry.name === 'Slippery Mind')!;
    expect([hidden.source.catalogId, hidden.source.applied]).toEqual([undefined, undefined]);
    expect(JSON.stringify(await made.read())).not.toContain('rank.');
    expect(await rankMarks(made)).toEqual(['Slippery Mind: rank.save:wis=half']);
    await made.hide(feature.id, false);
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual(['half']);
    expect(await rankMarks(made)).toEqual([]);
  });

  test.each([['expertise', 'expertise', ['Slippery Mind: rank.save:wis=half']], ['none', 'none', []]] as const)('15-R9: Wisdom set to %s by hand after the carry stays %s through Undo; the baseline goes when no longer needed', async (rank, result, marks) => {
    const { made, catalog, dropFeat } = await overlapping();
    const carried = await dropFeat();
    await made.save({ expectedRevision: carried.revisions.build, build: { ...carried.build, saves: { ...carried.build.saves, wis: { rank } } } }).expect(200);
    expect(await rankMarks(made)).toEqual(marks);
    expect(ranks(await undoTwo(made, catalog), 'wis')).toEqual([result]);
    expect(await rankMarks(made)).toEqual([]);
  });

  /** Implements of Mercy (its real keyed grants) at level 2, with Insight as `start` sets it; `decline` leaves Insight out. */
  const mercy = async (start: Partial<PcBuild>, decline = false) => {
    const made = await setup();
    const fixed = keyed('subclassFeature:implements of mercy|monk|xphb|mercy|xphb|3|xphb');
    const { feature, klass, one, catalog } = await classWith(made, { kind: 'classFeature', name: 'Implements of Mercy', description: 'Mercy.', level: 2, metadata: { proficiencies: fixed } }, start);
    const keys = resolveAcquirePlan(feature, { build: one.build, entity: one.entity, classId: ID, characterLevel: 2 }).lines
      .filter(line => line.apply && !line.alreadyPresent && line.kind !== 'feature' && !(decline && line.key.endsWith(':skill:insight'))).map(line => line.key);
    const two = (await made.save(levelTwo(one, klass, feature, [{ optionId: feature.id, classId: ID, keys }])).expect(200)).body as PcSheet;
    const insight = async () => (await made.read()).build.skills.insight?.rank ?? 'none';
    return { made, feature, catalog, two, insight };
  };

  test('15-R11: Mercy\'s Insight over Half records the baseline; Undo, direct removal and a later manual Expertise each keep the right rank', async () => {
    const undo = await mercy({ skills: { insight: { rank: 'half' } } });
    expect([undo.two.build.skills.insight?.rank, undo.two.build.skills.medicine?.rank]).toEqual(['proficient', 'proficient']);
    expect(await rankMarks(undo.made)).toEqual(['Implements of Mercy: rank.skill:insight=half']);
    const plan = resolveChangePlan(await undo.made.read(), { kind: 'removeLevels', fromLevel: 2 }, undo.catalog);
    expect([plan.build.skills.insight?.rank, plan.build.skills.medicine?.rank]).toEqual(['half', 'none']);
    const undone = await undoTwo(undo.made, undo.catalog);
    expect([undone.build.skills.insight?.rank, undone.build.skills.medicine?.rank]).toEqual(['half', 'none']);

    const direct = await mercy({ skills: { insight: { rank: 'half' } } });
    await direct.made.save({ expectedRevision: direct.two.revisions.build, build: { ...direct.two.build, features: [] } }).expect(200);
    expect(await direct.insight()).toBe('half');
    expect(await rankMarks(direct.made)).toEqual([]);

    const expert = await mercy({ skills: { insight: { rank: 'half' } } });
    await expert.made.save({ expectedRevision: expert.two.revisions.build, build: { ...expert.two.build, skills: { ...expert.two.build.skills, insight: { rank: 'expertise' } } } }).expect(200);
    expect((await undoTwo(expert.made, expert.catalog)).build.skills.insight?.rank).toBe('expertise');
    expect(await rankMarks(expert.made)).toEqual([]);
  });

  test('15-R11: a separately granted Insight Expertise goes back to proficient, never to the baseline; Mercy\'s own release then gives half', async () => {
    const { made, catalog, insight } = await mercy({ skills: { insight: { rank: 'half' } } });
    const keen = await made.detail((await made.create({ kind: 'feat', name: 'Keen', description: 'Keen.', metadata: {
      proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight', rank: 'expertise' }] } })).id);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(keen, sheet)] }).expect(200);
    expect(await insight()).toBe('expertise');
    const keenHeld = await made.read();
    await made.save({ expectedRevision: keenHeld.revisions.build, build: { ...keenHeld.build, features: keenHeld.build.features.filter(entry => entry.name !== 'Keen') } }).expect(200);
    expect(await insight()).toBe('proficient');
    expect(await rankMarks(made)).toEqual(['Implements of Mercy: rank.skill:insight=half']);
    expect((await undoTwo(made, catalog)).build.skills.insight?.rank).toBe('half');
  });

  /** Mercy over Half Insight, then a feat that also gives Insight (a visible second proficiency), then `insight` set by hand. */
  const mercyAndFeat = async (insight?: 'expertise') => {
    const made = await mercy({ skills: { insight: { rank: 'half' } } });
    const feat = await made.made.detail((await made.made.create({ kind: 'feat', name: 'Insightful', description: 'Insightful.', metadata: {
      proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight', grantId: 'skill-insight' }] } })).id);
    const sheet = await made.made.read();
    await made.made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(feat, sheet)] }).expect(200);
    if (insight) {
      const held = await made.made.read();
      await made.made.save({ expectedRevision: held.revisions.build, build: { ...held.build, skills: { ...held.build.skills, insight: { rank: insight } } } }).expect(200);
    }
    return { ...made, catalog: new Map([...made.catalog, [feat.id, feat]]) };
  };
  const dropMercy = async ({ made }: Awaited<ReturnType<typeof mercy>>) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Implements of Mercy') } }).expect(200);
  };
  const dropInsightful = async ({ made }: Awaited<ReturnType<typeof mercy>>) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Insightful') } }).expect(200);
  };

  test.each(['Undo', 'direct removal'])('15-R11: manual Insight Expertise beside a second visible proficiency stays when Mercy leaves by %s, through reload and the feat\'s later removal', async way => {
    const held = await mercyAndFeat('expertise');
    // The Undo plan, read either way, agrees with the saved result of both paths.
    const plan = resolveChangePlan(await held.made.read(), { kind: 'removeLevels', fromLevel: 2 }, held.catalog);
    expect([plan.build.skills.insight?.rank, plan.build.skills.medicine?.rank]).toEqual(['expertise', 'none']);
    await (way === 'Undo' ? undoTwo(held.made, held.catalog) : dropMercy(held));
    const reloaded = await held.made.read();
    expect([reloaded.build.skills.insight?.rank, reloaded.build.skills.medicine?.rank]).toEqual(['expertise', 'none']);
    // The feat carries the baseline while it claims Insight; its removal leaves the manual Expertise and the baseline goes.
    expect(await rankMarks(held.made)).toEqual(['Insightful: rank.skill:insight=half']);
    await dropInsightful(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['expertise', []]);
  });

  test.each(['Undo', 'direct removal'])('15-R11: without manual Expertise, Mercy leaving by %s keeps Insight proficient on the feat, which carries Half back on its removal', async way => {
    const held = await mercyAndFeat();
    if (way === 'Undo') await undoTwo(held.made, held.catalog);
    else await dropMercy(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['proficient', ['Insightful: rank.skill:insight=half']]);
    await dropInsightful(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['half', []]);
  });

  /** Mercy over `start`, then Keen, whose answer gives Insight Expertise alone (no proficiency of its own). */
  const keenAnswer: PcFeatureChoice = { key: 'expert', selections: [{ key: 'insight', label: 'Insight' }] };
  const mercyAndKeen = async (start: Partial<PcBuild>) => {
    const made = await mercy(start);
    const keen = await made.made.detail((await made.made.create({ kind: 'feat', name: 'Keen', description: 'Keen.', choices: [
      { key: 'expert', label: 'Expertise', kind: 'expertise', count: 1, values: [{ value: 'insight', label: 'Insight' }] }] })).id);
    const sheet = await made.made.read();
    await made.made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(keen, sheet, [keenAnswer])] }).expect(200);
    expect(await made.insight()).toBe('expertise');
    return { ...made, catalog: new Map([...made.catalog, [keen.id, keen]]) };
  };

  test.each(['Undo', 'direct removal'])('Q58: Mercy leaving first by %s takes Keen\'s Expertise with the last proficiency, back to Half, through reload and Keen\'s later removal', async way => {
    const held = await mercyAndKeen({ skills: { insight: { rank: 'half' } } });
    const keenBefore = (await held.made.stored())?.build.features.find(entry => entry.name === 'Keen');
    expect(keenBefore?.choices).toEqual([expect.objectContaining(keenAnswer)]);
    const plan = resolveChangePlan(await held.made.read(), { kind: 'removeLevels', fromLevel: 2 }, held.catalog);
    expect(plan.build.skills.insight?.rank).toBe('half');
    await (way === 'Undo' ? undoTwo(held.made, held.catalog) : dropMercy(held));
    const reloaded = await held.made.read();
    expect([reloaded.build.skills.insight?.rank, reloaded.build.skills.medicine?.rank]).toEqual(['half', 'none']);
    // Keen stays as it was, its answer kept and nothing re-acquired; the baseline went with the last proficiency.
    expect((await held.made.stored())?.build.features.map(entry => [entry.name, entry.source, entry.choices])).toEqual([['Keen', keenBefore?.source, keenBefore?.choices]]);
    expect(await rankMarks(held.made)).toEqual([]);
    const keenHeld = await held.made.read();
    await held.made.save({ expectedRevision: keenHeld.revisions.build, build: { ...keenHeld.build, features: [] } }).expect(200);
    expect(await held.insight()).toBe('half');
  });

  test('Q58: Keen leaving first returns Insight to proficient; Mercy\'s later direct removal gives Half', async () => {
    const held = await mercyAndKeen({ skills: { insight: { rank: 'half' } } });
    const sheet = await held.made.read();
    await held.made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(entry => entry.name !== 'Keen') } }).expect(200);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['proficient', ['Implements of Mercy: rank.skill:insight=half']]);
    await dropMercy(held);
    expect([await held.insight(), await rankMarks(held.made)]).toEqual(['half', []]);
  });

  test('Q58: Insight proficient by hand under Keen stays at Expertise when Mercy leaves directly; Expertise set by hand stays too', async () => {
    const base = await mercyAndKeen({ skills: { insight: { rank: 'proficient' } } });
    await dropMercy(base);
    expect(await base.insight()).toBe('expertise');

    const manual = await mercy({ skills: { insight: { rank: 'half' } } });
    const sheet = await manual.made.read();
    await manual.made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { ...sheet.build.skills, insight: { rank: 'expertise' } } } }).expect(200);
    await dropMercy(manual);
    expect(await manual.insight()).toBe('expertise');
  });

  test('15-R11: Insight held by hand, or declined, records no baseline; Undo keeps the manual value either way', async () => {
    const own = await mercy({ skills: { insight: { rank: 'proficient' } } });
    expect(await rankMarks(own.made)).toEqual([]);
    expect((await undoTwo(own.made, own.catalog)).build.skills.insight?.rank).toBe('proficient');

    const declined = await mercy({ skills: { insight: { rank: 'half' } } }, true);
    expect([await declined.insight(), await rankMarks(declined.made)]).toEqual(['half', []]);
    const sheet = await declined.made.read();
    await declined.made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { ...sheet.build.skills, insight: { rank: 'proficient' } } } }).expect(200);
    const after = await undoTwo(declined.made, declined.catalog);
    expect([after.build.skills.insight?.rank, after.build.skills.medicine?.rank]).toEqual(['proficient', 'none']);
  });
});

describe('initiative and movement from accepted owners through the real save (08)', () => {
  /** The request a client sends: every line its preview ticks, or those `keep` allows. */
  const take = (option: PcCatalogOptionDetail, sheet: PcSheet, build = sheet.build, keep: (key: string) => boolean = () => true): PcAcquireRequest => ({
    optionId: option.id,
    keys: resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key).filter(keep),
  });
  const owlinInput = (patch: Partial<PcCatalogCreateInput['metadata']> = {}): PcCatalogCreateInput => ({
    kind: 'species', name: 'Owlin', description: 'Feathered.', metadata: { speeds: { walk: 30 }, walkingSpeeds: [{ mode: 'fly' }], ...patch },
  });
  const withOwlin = async (made: Awaited<ReturnType<typeof setup>>) => {
    const owlin = await made.detail((await made.create(owlinInput())).id);
    const first = await made.read();
    const build = { ...first.build, species: pcBuildOrigin(owlin) };
    const taken = (await made.save({ expectedRevision: first.revisions.build, build, acquire: [take(owlin, first, build)] }).expect(200)).body as PcSheet;
    return { owlin, taken };
  };

  test('08-R1: a player reads the initiative and flight of hidden owners as the GM does, through an unchanged save, a command and last removal', async () => {
    const made = await setup();
    const alert = await made.detail((await made.create({ kind: 'feat', name: 'Alert', description: 'Ready.', metadata: { initiative: 'proficiency' } })).id);
    const { owlin, taken } = await withOwlin(made);
    await made.save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [take(alert, taken)] }).expect(200);
    const gmBefore = await made.read(made.gm.token);
    // DEX 14 (+2) and proficiency +2: the GM reads 4, and flight equal to the 30-foot walk.
    expect([gmBefore.calculated.initiative.total, gmBefore.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);
    await made.hide(alert.id);
    await made.hide(owlin.id);

    const player = await made.read();
    expect(player.build.features[0].source).toEqual({ name: 'Alert', book: 'homebrew', applied: ['effect.initiative=proficiency'] });
    expect(player.build.species).toMatchObject({ name: 'Owlin', applied: ['effect.walking=fly'] });
    expect(player.build.species).not.toHaveProperty('catalogId');
    expect([player.calculated.initiative.total, player.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);
    const gm = await made.read(made.gm.token);
    expect([gm.calculated.initiative.total, gm.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);

    const resent = (await made.save({ expectedRevision: player.revisions.build, build: player.build }, made.owner.token).expect(200)).body as PcSheet;
    expect([resent.calculated.initiative.total, resent.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);
    const kept = await made.stored();
    expect(kept?.build.features[0].source).toMatchObject({ catalogId: alert.id, applied: ['effect.initiative=proficiency'] });
    expect(kept?.build.species).toMatchObject({ catalogId: owlin.id, applied: ['speed.walk.30', 'effect.walking=fly'] });

    const inspired = (await made.command({ kind: 'setInspiration', inspired: true, expected: { play: resent.revisions.play } }).expect(200)).body as PcSheet;
    expect([inspired.calculated.initiative.total, inspired.calculated.speeds]).toEqual([4, { walk: 30, fly: 30 }]);

    // A typed copy sent with the marks of a hidden owner grants nothing: only the restored stored owner holds them.
    const forged = { ...resent.build, features: [{ ...resent.build.features[0], name: 'Alerted', source: { ...resent.build.features[0].source, name: 'Alerted' } }] };
    const typed = (await made.save({ expectedRevision: resent.revisions.build, build: forged }, made.owner.token).expect(200)).body as PcSheet;
    expect([typed.build.features[0].source, typed.calculated.initiative.total]).toEqual([{ name: 'Alerted', book: 'homebrew' }, 2]);
    const removed = (await made.save({ expectedRevision: typed.revisions.build, build: { ...typed.build, features: [] } }, made.owner.token).expect(200)).body as PcSheet;
    expect(removed.calculated.initiative.total).toBe(2);
    expect((await made.read(made.gm.token)).calculated.initiative.total).toBe(2);
  });

  test('08-R5: taking only a new walk on a held species keeps its accepted flight; the explicit refresh then reconciles revision and marks', async () => {
    const made = await setup();
    const { owlin, taken } = await withOwlin(made);
    expect(taken.build.species).toMatchObject({ catalogRevision: owlin.revision, applied: ['speed.walk.30', 'effect.walking=fly'] });
    // The catalog drops the flight, grants initiative and raises the walk.
    await made.edit(owlin.id, { metadata: { speeds: { walk: 35 }, initiative: 'proficiency' } });
    const revised = await made.detail(owlin.id);
    const walk = take(revised, taken, taken.build, key => key === `${owlin.id}:speed:walk`);
    expect(walk.keys).toEqual([`${owlin.id}:speed:walk`]);
    const walked = (await made.save({ expectedRevision: taken.revisions.build, build: taken.build, acquire: [walk] }).expect(200)).body as PcSheet;
    expect(walked.build.species).toMatchObject({ catalogRevision: owlin.revision, applied: ['effect.walking=fly', 'speed.walk.35'] });
    expect([walked.calculated.speeds, walked.calculated.initiative.total]).toEqual([{ walk: 35, fly: 35 }, 2]);

    const refreshed = (await made.command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: walked.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.build.species).toMatchObject({ catalogRevision: revised.revision, applied: ['speed.walk.35', 'effect.initiative=proficiency'] });
    expect([refreshed.calculated.speeds, refreshed.calculated.initiative.total]).toEqual([{ walk: 35 }, 4]);
  });
});
