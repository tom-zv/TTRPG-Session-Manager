import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcFeatureChoice, PcSheet } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcBackgroundGrantCounts } from 'shared/domain/encounters/dnd5e/pcAcquire/branches.js';
import { pcFeatureChoiceAnswered } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcSpellMarks } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { pcTrainingKey } from 'shared/domain/encounters/dnd5e/pcTraining.js';
import { dnd5ePool } from 'src/db.js';
import { masteryAwards, masteryKinds } from 'src/imports/5etools/convert/catalogAwards.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { gainedFeatures } from '../../support/pcAcquireSetup.js';
import { setup, packages, XPHB_DEFAULT, EVERY_SOURCE, ok, feats, refresh, tools } from '../../support/pcStoredAnswersSetup.js';

describe('Other proficiencies follow the house the save selects (14b-R5, fix round 2)', () => {
  test('Cannith drafted with Other proficiencies before the first save asks two tools, keeps the house through reload; Lyrandar asks three', async () => {
    const { read, put, request, detail, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const first = await read();
    const custom = { tools: ["Thieves' Tools", 'Forgery Kit'] };
    const build: PcBuild = { ...first.build, background: { ...pcBuildOrigin(agent), custom } };
    // The house question stays asked while Other proficiencies stands in for its tools.
    expect(pcAcquireChoices(agent, { build, characterLevel: 1 }).filter(choice => !(choice.kind === 'proficiency' && choice.substituteFor)).map(choice => choice.key)).toEqual(['branch.house']);
    const lyrandar = await put({ expectedRevision: first.revisions.build, build, acquire: [request(agent, first, build, [pick('branch.house', 'lyrandar')])] });
    expect(lyrandar.status).toBe(400);
    expect(lyrandar.body.details).toEqual([expect.objectContaining({ path: 'build.background.custom.tools', message: expect.stringContaining('Choose 3 tools') })]);
    expect((await read()).revisions.build).toBe(first.revisions.build);

    const cannith = ok(await put({ expectedRevision: first.revisions.build, build, acquire: [request(agent, first, build, [pick('branch.house', 'cannith')])] }));
    expect(tools(cannith)).toEqual(['Forgery Kit', "Thieves' Tools"]);
    const reloaded = await read();
    expect(reloaded.build.background?.choices).toEqual([{ key: 'branch.house', selections: [{ key: 'cannith', label: 'Cannith' }] }]);
    expect(pcBackgroundGrantCounts(agent, reloaded.build.background?.choices)).toEqual({ skills: 2, tools: 2 });
    // An unrelated save keeps the custom tools as they are.
    const again = ok(await put({ expectedRevision: reloaded.revisions.build, build: { ...reloaded.build, story: { notes: 'Cannith.' } } }));
    expect(tools(again)).toEqual(['Forgery Kit', "Thieves' Tools"]);
  });

  test('Tinker\'s Tools held before Cannith stay the character\'s when Other proficiencies replaces Cannith\'s tools', async () => {
    const { read, save, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const first = await read();
    const own = await save({ expectedRevision: first.revisions.build, build: { ...first.build, training: { ...first.build.training, tools: ["Tinker's Tools"] } } });
    const cannith = ok(await takeBackground(agent, [pick('branch.house', 'cannith')], own));
    expect(tools(cannith)).toEqual(["Alchemist's Supplies", "Tinker's Tools"]);
    const custom = await save({ expectedRevision: cannith.revisions.build, build: { ...cannith.build, background: { ...cannith.build.background!, custom: { tools: ["Thieves' Tools", 'Forgery Kit'] } } } });
    expect(tools(custom)).toEqual(['Forgery Kit', "Thieves' Tools", "Tinker's Tools"]);
  });

  test('Phiarlan with its instrument unanswered: a Lute learned apart stays when Other proficiencies replaces the house\'s tools', async () => {
    const { save, detail, takeBackground, pick } = await packages(EVERY_SOURCE());
    const agent = await detail('background', 'House Agent');
    const phiarlan = ok(await takeBackground(agent, [pick('branch.house', 'phiarlan')]));
    expect(tools(phiarlan)).toEqual(['Disguise Kit']);
    const lute = await save({ expectedRevision: phiarlan.revisions.build, build: { ...phiarlan.build, training: { ...phiarlan.build.training, tools: [...phiarlan.build.training.tools, 'Lute'] } } });
    const custom = await save({ expectedRevision: lute.revisions.build, build: { ...lute.build, background: { ...lute.build.background!, custom: { tools: ["Thieves' Tools", 'Forgery Kit'] } } } });
    expect(tools(custom)).toEqual(['Forgery Kit', 'Lute', "Thieves' Tools"]);
  });
});

describe('a held species and its lineage (14b-R7, R9, fix round 2)', () => {
  test('R7: a held Dragonborn that declined both increases takes Draconblood with CHA +1 later; removing it gives no STR back', async () => {
    const { read, save, detail, request, linked } = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await detail('species', 'Dragonborn'), await detail('lineage', 'Draconblood')];
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const plain = request(dragonborn, first, build, []);
    const declined = await save({ expectedRevision: first.revisions.build, build, acquire: [{ ...plain, keys: plain.keys.filter(key => !key.includes('abilityIncrease')) }] });
    expect(declined.entity.abilityScores).toMatchObject({ str: 8, cha: 10 });
    const lineaged = await save({ expectedRevision: declined.revisions.build, build: declined.build, acquire: [
      request(dragonborn, declined, declined.build, [linked('lineage', draconblood)], [draconblood]), request(draconblood, declined, declined.build, []),
    ] });
    expect(lineaged.entity.abilityScores).toMatchObject({ str: 8, int: 17, cha: 11 });
    expect(lineaged.build.species?.applied).toEqual(expect.arrayContaining(['fixed.cha', 'replaced.ability-str=0']));
    const removed = await save({ expectedRevision: lineaged.revisions.build, build: { ...lineaged.build, features: lineaged.build.features.filter(feature => feature.source.catalogId !== draconblood.id) } });
    expect(removed.entity.abilityScores).toMatchObject({ str: 8, cha: 11 });
    expect(removed.build.species?.applied).not.toContain('fixed.str');
  });

  /** Dragonborn taken with Draconblood and STR +2 ticked; `replacing`: whether the catalog's Draconblood replaces STR +2 then. */
  async function dragonbornWith(replacing: boolean) {
    const world = await packages(EVERY_SOURCE());
    const [dragonborn, draconblood] = [await world.detail('species', 'Dragonborn'), await world.detail('lineage', 'Draconblood')];
    const setReplacement = (on: boolean) => dnd5ePool.execute(on
      ? `UPDATE dnd5e.pc_catalog_options SET content = JSON_SET(content, '$.metadata.replacesParentGrants', JSON_ARRAY('ability-str')), revision = revision + 1 WHERE id = ?`
      : `UPDATE dnd5e.pc_catalog_options SET content = JSON_REMOVE(content, '$.metadata.replacesParentGrants'), revision = revision + 1 WHERE id = ?`, [draconblood.id]);
    if (!replacing) await setReplacement(false);
    const lineage = await world.detail('lineage', 'Draconblood');
    const first = await world.read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(dragonborn) };
    const taken = await world.save({ expectedRevision: first.revisions.build, build, acquire: [
      world.request(dragonborn, first, build, [world.linked('lineage', lineage)], [lineage]), world.request(lineage, first, build, []),
    ] });
    // The GM's catalog then flips the replacement (a stored edit, as a reimport or the editor would leave it).
    await setReplacement(!replacing);
    /** The held lineage answer replayed in a species acquisition with no new keys. */
    const replay = (sheet: PcSheet) => world.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      { optionId: dragonborn.id, selections: sheet.build.species!.choices!.filter(choice => choice.key === 'lineage'), keys: [] },
    ] });
    return { ...world, taken, replay, draconblood };
  }

  test('R9: replaying the held Draconblood answer after the catalog stops replacing STR +2 keeps STR as acquired until an explicit refresh', async () => {
    const { taken, replay, command } = await dragonbornWith(true);
    expect(taken.entity.abilityScores.str).toBe(8);
    const replayed = await replay(taken);
    expect(replayed.entity.abilityScores.str).toBe(8);
    expect(replayed.build.species?.applied).toContain('replaced.ability-str');
    const refreshed = (await command(refresh('species', replayed)).expect(200)).body as PcSheet;
    expect(refreshed.entity.abilityScores.str).toBe(10);
  });

  test('R9: replaying it after the catalog starts replacing STR +2 keeps STR as acquired until an explicit refresh', async () => {
    const { taken, replay, command } = await dragonbornWith(false);
    expect(taken.entity.abilityScores.str).toBe(10);
    const replayed = await replay(taken);
    expect(replayed.entity.abilityScores.str).toBe(10);
    expect(replayed.build.species?.applied?.some(mark => mark.startsWith('replaced.'))).toBe(false);
    const refreshed = (await command(refresh('species', replayed)).expect(200)).body as PcSheet;
    expect(refreshed.entity.abilityScores.str).toBe(8);
    expect(refreshed.build.species?.applied).toContain('replaced.ability-str=2');
  });

  test('R9: a refresh that drops a nested lineage pick gives the species back the choice it replaced', async () => {
    const { read, save, create, replace, request, linked, command } = await packages(XPHB_DEFAULT());
    const leaf = await create({ kind: 'lineage', name: 'Synthetic Leaf', description: 'A leaf.' });
    const twig = await create({ kind: 'lineage', name: 'Synthetic Twig', description: 'A twig.', metadata: { replacesParentGrants: ['skill-1'] } });
    const branchInput = (target: number) => ({ kind: 'lineage', name: 'Synthetic Branch', description: 'A branch.',
      choices: [{ kind: 'lineage', key: 'lineage', label: 'Variant', count: 1, optionIds: [target] }] });
    const branch = await create(branchInput(twig.id));
    const kin = await create({ kind: 'species', name: 'Synthetic Kin', description: 'Kin.', choices: [
      { kind: 'skill', key: 'skill-1', label: 'Skill Versatility', count: 1, values: [{ value: 'arcana', label: 'Arcana' }, { value: 'stealth', label: 'Stealth' }] },
      { kind: 'lineage', key: 'lineage', label: 'Lineage', count: 1, optionIds: [branch.id] },
    ] });
    const first = await read();
    const build: PcBuild = { ...first.build, species: pcBuildOrigin(kin) };
    const held = await save({ expectedRevision: first.revisions.build, build, acquire: [
      request(kin, first, build, [{ key: 'skill-1', selections: [{ key: 'arcana', label: 'Arcana' }] }, linked('lineage', branch)], [branch]),
    ] });
    expect(held.build.skills.arcana?.rank).toBe('proficient');
    const nested = await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [request(branch, held, held.build, [linked('lineage', twig)], [twig])] });
    expect(nested.build.species?.applied).toContain('replaced.skill-1');
    expect(nested.build.skills.arcana?.rank ?? 'none').toBe('none');

    await replace(branch.id, branchInput(leaf.id));
    const feature = nested.build.features.find(entry => entry.source.catalogId === branch.id)!;
    const refreshed = (await command(refresh(`feature:${feature.id}`, nested)).expect(200)).body as PcSheet & { refreshIssues?: { field: string }[] };
    expect(refreshed.refreshIssues?.map(entry => entry.field)).toEqual(['choices.lineage']);
    expect(refreshed.build.species?.applied ?? []).not.toContain('replaced.skill-1');
    expect(pcAcquireChoices(kin, { build: refreshed.build, characterLevel: 1 }).map(choice => choice.key)).toContain('skill-1');
  });
});

describe('a retake that gives up the package\'s feat reopens the package (14b-R11, Q53)', () => {
  /** Synthetic Patron with History and its Skilled package. */
  async function patronSkilled() {
    const world = await packages(EVERY_SOURCE());
    const patron = await world.detail('background', 'Synthetic Patron');
    const taken = ok(await world.takeBackground(patron, [world.pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Skilled', { ref: 'background', choice: 'feats-2' }]]);
    expect(taken.build.skills.history?.rank).toBe('proficient');
    return { ...world, patron, taken };
  }

  test('a partial retake keeps History and gives up Skilled: the package is asked again, Mighty Boon is taken, and a reload agrees', async () => {
    const { read, save, takeBackground, pick, patron, taken } = await patronSkilled();
    const retake = await save({ expectedRevision: taken.revisions.build, entity: { abilityScores: taken.entity.abilityScores },
      build: { ...taken.build, background: { ...taken.build.background!, applied: [], choices: [] }, features: [] } });
    expect(feats(retake)).toEqual([]);
    expect(retake.build.skills.history?.rank).toBe('proficient');
    expect(retake.build.background?.choices ?? []).toEqual([]);
    expect(pcAcquireChoices(patron, { build: retake.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats']);
    const boon = ok(await takeBackground(patron, [pick('branch.feats', 'feats-1')], retake));
    expect(feats(boon)).toEqual([['Mighty Boon', { ref: 'background', choice: 'feats-1' }]]);
    const reloaded = await read();
    expect(feats(reloaded)).toEqual([['Mighty Boon', { ref: 'background', choice: 'feats-1' }]]);
    expect(reloaded.build.skills.history?.rank).toBe('proficient');
  });

  test('removing the package\'s Skilled outright reopens the package too, and keeps History', async () => {
    const { save, patron, taken } = await patronSkilled();
    const removed = await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: [] } });
    expect(removed.build.background?.choices ?? []).toEqual([]);
    expect(removed.build.skills.history?.rank).toBe('proficient');
    expect(pcAcquireChoices(patron, { build: removed.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats']);
  });

  test('a complete retake that gives up History and Skilled starts the background fresh', async () => {
    const { save, patron, taken } = await patronSkilled();
    const retake = await save({ expectedRevision: taken.revisions.build, entity: { abilityScores: taken.entity.abilityScores },
      build: { ...taken.build, skills: { ...taken.build.skills, history: { rank: 'none' } }, background: { ...taken.build.background!, applied: [], choices: [] }, features: [] } });
    expect(feats(retake)).toEqual([]);
    expect(retake.build.background?.choices ?? []).toEqual([]);
    expect(retake.build.skills.history?.rank ?? 'none').toBe('none');
    expect(pcAcquireChoices(patron, { build: retake.build, characterLevel: 1 }).map(choice => choice.key)).toEqual(['branch.feats']);
  });
});

describe('a hidden package feat still gives back its points (14b-R12)', () => {
  /** Synthetic Patron's Mighty Boon with its STR +2 applied (STR 10), an independent copy beside it, then hidden. */
  async function boonHidden() {
    const world = await packages(EVERY_SOURCE());
    const patron = await world.detail('background', 'Synthetic Patron');
    const mighty = await world.detail('feat', 'Mighty Boon');
    const boon = ok(await world.takeBackground(patron, [world.pick('branch.feats', 'feats-1')]));
    const feature = boon.build.features.find(entry => entry.name === 'Mighty Boon')!;
    const key = resolveAcquirePlan(mighty, { build: boon.build, entity: boon.entity, characterLevel: 1, featureId: feature.id }).lines
      .find(line => line.apply?.kind === 'abilityIncrease')!.key;
    const strong = ok(await world.put({ expectedRevision: boon.revisions.build, build: boon.build, acquire: [{ optionId: mighty.id, featureId: feature.id, keys: [key] }] }));
    expect(strong.entity.abilityScores.str).toBe(10);
    const copy = { id: 'feature-own-boon', name: 'Mighty Boon', category: 'feat' as const, paragraphs: ['Mine.'], source: { name: 'Mighty Boon', catalogId: mighty.id }, choices: [] };
    await world.save({ expectedRevision: strong.revisions.build, build: { ...strong.build, features: [...strong.build.features, copy] } });
    await world.hide('feat', 'Mighty Boon');
    return { ...world, patron, sheet: await world.read() };
  }
  const switchTo = (world: Awaited<ReturnType<typeof boonHidden>>, entity?: object) => world.put({
    expectedRevision: world.sheet.revisions.build, build: world.sheet.build, ...(entity ? { entity } : {}),
    acquire: [world.request(world.patron, world.sheet, world.sheet.build, [world.pick('branch.feats', 'feats-2')])],
  });

  test('switching to Skilled with no score sent takes the hidden feat and its STR +2; the independent copy stays, also once it is shown', async () => {
    const world = await boonHidden();
    const switched = ok(await switchTo(world));
    expect(switched.entity.abilityScores.str).toBe(8);
    expect(switched.build.features.filter(feature => feature.from?.ref === 'background').map(feature => feature.name)).toEqual(['Skilled']);
    expect(switched.build.features.some(feature => feature.id === 'feature-own-boon')).toBe(true);
    await world.show('feat', 'Mighty Boon');
    const shown = await world.read();
    expect(shown.entity.abilityScores.str).toBe(8);
    expect(feats(shown).map(([name]) => name).sort()).toEqual(['Mighty Boon', 'Skilled']);
  });

  test('switching with STR sent one lower takes the rest only once: 10 sent as 9 saves 8', async () => {
    const world = await boonHidden();
    const switched = ok(await switchTo(world, { abilityScores: { ...world.sheet.entity.abilityScores, str: 9 } }));
    expect(switched.entity.abilityScores.str).toBe(8);
  });

  // 14b-R13: removing the hidden package feat directly, with no acquisition, gives back its points the same way.
  for (const [label, str, saved] of [['no score sent', undefined, 8], ['STR sent one lower', 9, 8]] as const) {
    test(`removing the hidden Mighty Boon directly with ${label} saves STR ${saved}; the independent copy stays, also once it is shown`, async () => {
      const world = await boonHidden();
      const { sheet } = world;
      const removed = ok(await world.put({
        expectedRevision: sheet.revisions.build,
        build: { ...sheet.build, features: sheet.build.features.filter(feature => feature.from?.ref !== 'background') },
        ...(str === undefined ? {} : { entity: { abilityScores: { ...sheet.entity.abilityScores, str } } }),
      }));
      expect(removed.entity.abilityScores.str).toBe(saved);
      expect(removed.build.features.map(feature => feature.id)).toEqual(['feature-own-boon']);
      await world.show('feat', 'Mighty Boon');
      const shown = await world.read();
      expect(shown.entity.abilityScores.str).toBe(saved);
      expect(shown.build.features.map(feature => feature.id)).toEqual(['feature-own-boon']);
    });
  }
});

// 13-F003: turning Another feat off, or Reset to standard, gives the package its own feat back on the server, from the
// stored answer, even while the campaign hides that feat: the client's restore line is built from what the player can see.
describe('a reset restores the package\'s feat the campaign hides (13-F003)', () => {
  const own = (id: string, option: PcCatalogOptionDetail) => ({ id, name: option.name, category: 'feat' as const, paragraphs: [], source: { name: option.name, catalogId: option.id }, choices: [] });
  const packageFeats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.from?.ref === 'background');

  /** The background taken with `alternative`, its feat then swapped for Another feat (with `extra` custom parts) and hidden. */
  async function swappedHidden(name: string, alternative: string, other: string, extra: object = {}, hidden = true) {
    const world = await packages(EVERY_SOURCE());
    const background = await world.detail('background', name);
    const taken = ok(await world.takeBackground(background, [world.pick('branch.feats', alternative)]));
    const [held] = packageFeats(taken);
    const heldId = held.source.catalogId!;
    const replacement = await world.detail('feat', other);
    const custom = await world.save({ expectedRevision: taken.revisions.build, build: { ...taken.build,
      background: { ...taken.build.background!, custom: { feat: 'feature-other', ...extra } }, features: [...taken.build.features, own('feature-other', replacement)] } });
    expect(packageFeats(custom)).toEqual([]);
    // The server keeps the slot and target Another feat set aside (17-R1–R3); a player who cannot read the target sees no mark.
    const mark = `aside.${held.from!.choice}=${heldId}`;
    expect((await world.gmRead()).build.background?.applied).toContain(mark);
    if (hidden) await world.setHidden(heldId, true);
    const sheet = await world.read();
    expect(JSON.stringify(sheet.build.background).includes(mark)).toBe(!hidden);
    expect((await world.gmRead()).build.background?.applied).toContain(mark);
    return { ...world, background, taken, held, heldId, sheet };
  }

  /** The player's save with no restore line (the hidden feat is not in the player's catalog) and what it sends back. */
  async function checkRestored(world: Awaited<ReturnType<typeof swappedHidden>>, response: { status: number; body: unknown }) {
    const saved = ok(response);
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([[world.held.name, world.held.from]]);
    expect(saved.build.background?.choices).toEqual(world.taken.build.background?.choices);
    expect(saved.build.features.some(feature => feature.id === 'feature-other')).toBe(false);
    // The player reads the restored feat as the saved sheet shows it, with no link to the hidden option.
    expect(saved).toEqual(await world.read());
    expect(JSON.stringify(saved)).not.toContain(`"catalogId":${world.heldId}`);
    // The GM reads the stored link, and showing the feat again adds no second copy.
    expect(packageFeats(await world.gmRead()).map(feature => feature.source.catalogId)).toEqual([world.heldId]);
    await world.setHidden(world.heldId, false);
    expect(packageFeats(await world.read()).map(feature => [feature.name, feature.source.catalogId])).toEqual([[world.held.name, world.heldId]]);
  }

  test('Rewarded Lucky → Alert, Lucky hidden: turning Another feat off keeps the custom skills and restores one Lucky', async () => {
    const world = await swappedHidden('Rewarded', 'feats-1', 'Alert', { skills: ['arcana', 'history'] });
    const { sheet } = world;
    expect(sheet.build.skills.arcana?.rank).toBe('proficient');
    const custom = { ...sheet.build.background!.custom! };
    delete custom.feat;
    const response = await world.put({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, background: { ...sheet.build.background!, custom }, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') } });
    await checkRestored(world, response);
    const after = await world.read();
    expect(after.build.background?.custom).toEqual({ skills: ['arcana', 'history'] });
    expect(after.build.skills.arcana?.rank).toBe('proficient');
  });

  test('Ruined Alert → Lucky, Alert hidden: Reset to standard restores one Alert', async () => {
    const world = await swappedHidden('Ruined', 'feats-1', 'Lucky');
    const { sheet } = world;
    const background = { ...sheet.build.background! };
    delete background.custom;
    const response = await world.put({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, background, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') } });
    await checkRestored(world, response);
    expect((await world.read()).build.background?.custom).toBeUndefined();
  });

  test('the visible control: Reset to standard with the client\'s restore line saves exactly one Alert', async () => {
    const world = await swappedHidden('Ruined', 'feats-1', 'Lucky', {}, false);
    const { sheet, background: ruined } = world;
    const background = { ...sheet.build.background! };
    delete background.custom;
    const build = { ...sheet.build, background, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') };
    const restore = world.request(ruined, sheet, build, []);
    expect(restore.keys).toEqual([`${ruined.id}:feature:choice.feats-1.${world.heldId}`]);
    const saved = ok(await world.put({ expectedRevision: sheet.revisions.build, build, acquire: [restore] }));
    expect(packageFeats(saved).map(feature => [feature.name, feature.source.catalogId])).toEqual([['Alert', world.heldId]]);
    expect(packageFeats(await world.read())).toHaveLength(1);
  });

  test('a save that keeps Another feat restores nothing', async () => {
    const world = await swappedHidden('Ruined', 'feats-1', 'Lucky');
    const { sheet } = world;
    const saved = await world.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, progressionNotes: 'Still Lucky.' } });
    expect(packageFeats(saved)).toEqual([]);
    expect(saved.build.features.some(feature => feature.id === 'feature-other')).toBe(true);
  });
});

// 17-R1–R3: a reset restores only the pick Another feat set aside, by the server's own record of its slot and target: never
// a fixed grant, a slot the GM retargeted or a forged record, and an explicit pick with its answer.
describe('a reset restores exactly the package pick Another feat set aside (17-R1–R3)', () => {
  const own = (id: string, option: PcCatalogOptionDetail) => ({ id, name: option.name, category: 'feat' as const, paragraphs: [], source: { name: option.name, catalogId: option.id }, choices: [] });
  const packageFeats = (sheet: PcSheet) => sheet.build.features.filter(feature => feature.from?.ref === 'background');
  type World = Awaited<ReturnType<typeof packages>>;
  /** The player's Reset to standard: no custom parts, Another feat's feature gone, and the client's restore request if any. */
  const reset = (world: World, sheet: PcSheet, acquire?: (build: PcBuild) => PcAcquireRequest[], applied?: string[]) => {
    const background = { ...sheet.build.background! };
    delete background.custom;
    if (applied) background.applied = applied;
    const build = { ...sheet.build, background, features: sheet.build.features.filter(feature => feature.id !== 'feature-other') };
    return world.put({ expectedRevision: sheet.revisions.build, build, ...(acquire ? { acquire: acquire(build) } : {}) });
  };
  /** Another feat (Alert) turned on over the held package pick. */
  const swap = async (world: World, sheet: PcSheet) => world.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
    background: { ...sheet.build.background!, custom: { feat: 'feature-other' } }, features: [...sheet.build.features, own('feature-other', await world.detail('feat', 'Alert'))] } });
  /** The background newly taken with Another feat (Alert) from the start, with these answers. */
  const takeCustom = async (world: World, background: PcCatalogOptionDetail, selections: PcFeatureChoice[]) => {
    const first = await world.read();
    const build = { ...first.build, background: { ...pcBuildOrigin(background), custom: { feat: 'feature-other' } },
      features: [...first.build.features, own('feature-other', await world.detail('feat', 'Alert'))] } as PcBuild;
    return ok(await world.put({ expectedRevision: first.revisions.build, build, acquire: [world.request(background, first, build, selections)] }));
  };

  test('R1: a visible background taken with Another feat over its already hidden fixed feat grant restores nothing on reset', async () => {
    const world = await packages(EVERY_SOURCE());
    const boon = await world.create({ kind: 'feat', name: 'Hidden Boon', description: 'Secret rules.' });
    const grant = await world.create({ kind: 'background', name: 'Synthetic Grant', description: 'A grant.', references: [{ relation: 'grant', optionId: boon.id }] });
    await world.setHidden(boon.id, true);
    const taken = await takeCustom(world, await world.detailOf(grant.id), []);
    expect(feats(taken)).toEqual([['Alert', undefined]]);
    const saved = ok(await reset(world, taken));
    expect(gainedFeatures(saved.build)).toEqual([]);
    expect(JSON.stringify(saved)).not.toContain('Hidden Boon');
    expect(JSON.stringify(saved)).not.toContain('Secret rules');
    expect(saved).toEqual(await world.read());
    expect(gainedFeatures((await world.gmRead()).build)).toEqual([]);
  });

  test('R1, forged: a package never held under Another feat restores nothing, even with a sent aside mark', async () => {
    const world = await packages(EVERY_SOURCE());
    const rewarded = await world.detail('background', 'Rewarded');
    const target = rewarded.choices.find(choice => choice.key === 'feats-1');
    const luckyId = target && 'options' in target ? target.options[0].id : 0;
    const taken = await takeCustom(world, rewarded, [world.pick('branch.feats', 'feats-1')]);
    expect(packageFeats(taken)).toEqual([]);
    expect(taken.build.background?.choices?.map(choice => choice.key)).toEqual(['branch.feats']);
    await world.setHidden(luckyId, true);
    const saved = ok(await reset(world, await world.read(), undefined, [`aside.feats-1=${luckyId}`]));
    expect(packageFeats(saved)).toEqual([]);
    const gm = await world.gmRead();
    expect(packageFeats(gm)).toEqual([]);
    expect(gm.build.background?.applied ?? []).not.toContain(`aside.feats-1=${luckyId}`);
  });

  /** Synthetic Charter with Bright Boon taken in its Other package, then Another feat over it. */
  async function charterSwapped() {
    const world = await packages(XPHB_DEFAULT());
    const feat = (name: string) => world.create({ kind: 'feat', name, description: `${name} rules.` });
    const [keen, bright, dim] = [await feat('Keen Boon'), await feat('Bright Boon'), await feat('Dim Boon')];
    const input = (second: number) => ({
      kind: 'background', name: 'Synthetic Charter', description: 'A charter.',
      metadata: { groups: [{ id: 'feats', label: 'Feat', alternatives: [{ id: 'feats-1', label: 'Keen' }, { id: 'feats-2', label: 'Other' }] }] },
      choices: [
        { kind: 'catalog', key: 'feats-1', label: 'Feat', count: 1, optionIds: [keen.id], branch: { groupId: 'feats', alternativeId: 'feats-1' } },
        { kind: 'catalog', key: 'feats-2', label: 'Feat', count: 1, optionIds: [second], branch: { groupId: 'feats', alternativeId: 'feats-2' } },
      ],
    });
    const background = await world.create(input(bright.id));
    const taken = ok(await world.takeBackground(background, [world.pick('branch.feats', 'feats-2')]));
    expect(feats(taken)).toEqual([['Bright Boon', { ref: 'background', choice: 'feats-2' }]]);
    expect(packageFeats(await swap(world, taken))).toEqual([]);
    return { world, background, input, bright, dim, taken };
  }

  test('R2: the GM retargets the set-aside slot to a new hidden feat; a reset restores neither the old nor the new target', async () => {
    const { world, background, input, dim } = await charterSwapped();
    await world.replace(background.id, input(dim.id));
    await world.setHidden(dim.id, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved)).toEqual([]);
    expect(JSON.stringify(saved)).not.toContain('Dim Boon');
    const gm = await world.gmRead();
    expect(packageFeats(gm)).toEqual([]);
    expect(gm.build.background?.applied ?? []).toEqual([]);
  });

  test('R2 control: the unchanged slot whose target is merely hidden restores Bright Boon once, also once it is shown', async () => {
    const { world, bright, taken } = await charterSwapped();
    await world.setHidden(bright.id, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([['Bright Boon', { ref: 'background', choice: 'feats-2' }]]);
    expect(JSON.stringify(saved)).not.toContain(`"catalogId":${bright.id}`);
    expect(saved).toEqual(await world.read());
    expect(saved.build.background?.choices).toEqual(taken.build.background?.choices);
    await world.setHidden(bright.id, false);
    expect(packageFeats(await world.read()).map(feature => feature.source.catalogId)).toEqual([bright.id]);
  });

  /** Haunted One's Dark Gift package with Gift of the Depths picked, then Another feat over it. */
  async function giftSwapped() {
    const world = await packages(EVERY_SOURCE());
    const haunted = await world.detail('background', 'Haunted One');
    const depths = await world.detail('feat', 'Gift of the Depths');
    const taken = ok(await world.takeBackground(haunted, [world.pick('branch.feats', 'feats-2'), world.linked('feats-2', depths)]));
    expect(feats(taken)).toEqual([['Gift of the Depths', { ref: 'background', choice: 'feats-2' }]]);
    expect(packageFeats(await swap(world, taken))).toEqual([]);
    return { world, haunted, depths, taken };
  }
  const gift = [['Gift of the Depths', { ref: 'background', choice: 'feats-2' }]];

  test('R3: the explicit Gift of the Depths, hidden, comes back once on reset with its answer, through a reload', async () => {
    const { world, depths, taken } = await giftSwapped();
    await world.setHidden(depths.id, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual(gift);
    expect(JSON.stringify(saved)).not.toContain(`"catalogId":${depths.id}`);
    expect(saved).toEqual(await world.read());
    const gm = await world.gmRead();
    expect(packageFeats(gm).map(feature => feature.source.catalogId)).toEqual([depths.id]);
    expect(gm.build.background?.choices?.find(choice => choice.key === 'feats-2')?.selections.map(pick => pick.catalogId)).toEqual([depths.id]);
    expect(saved.build.background?.choices?.map(choice => choice.key)).toEqual(taken.build.background?.choices?.map(choice => choice.key));
  });

  test('R3 visible: the client\'s reset (no answers, no line for the pick) keeps exactly one Gift of the Depths through a reload', async () => {
    const { world, haunted } = await giftSwapped();
    const sheet = await world.read();
    const saved = ok(await reset(world, sheet, build => [world.request(haunted, sheet, build, [])]));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual(gift);
    expect(packageFeats(await world.read()).map(feature => [feature.name, feature.from])).toEqual(gift);
  });

  test('R3: a Dark Gift answered anew in the reset (Ether) replaces the set-aside Depths: only Ether is held', async () => {
    const { world, haunted, depths } = await giftSwapped();
    const ether = await world.detail('feat', 'Gift of the Ether');
    await world.setHidden(depths.id, true);
    const sheet = await world.read();
    const saved = ok(await reset(world, sheet, build => [world.request(haunted, sheet, build, [world.linked('feats-2', ether)])]));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([['Gift of the Ether', { ref: 'background', choice: 'feats-2' }]]);
    expect(packageFeats(await world.gmRead()).map(feature => feature.source.catalogId)).toEqual([ether.id]);
  });

  // 17-R5: a package feat the player removes in the very save that turns Another feat on was released, not set aside.
  test('R5: Rewarded\'s Lucky omitted as Another feat goes on is released, reopening the package, and a hidden reset restores nothing', async () => {
    const world = await packages(EVERY_SOURCE());
    const rewarded = await world.detail('background', 'Rewarded');
    const taken = ok(await world.takeBackground(rewarded, [world.pick('branch.feats', 'feats-1')]));
    const [lucky] = packageFeats(taken);
    expect([lucky.name, lucky.from]).toEqual(['Lucky', { ref: 'background', choice: 'feats-1' }]);
    const luckyId = lucky.source.catalogId!;
    const before = await world.gmRead();
    const saved = await world.save({ expectedRevision: taken.revisions.build, build: { ...taken.build,
      background: { ...taken.build.background!, custom: { feat: 'feature-other', skills: ['arcana', 'history'] } },
      features: [own('feature-other', await world.detail('feat', 'Alert'))] } });
    expect(feats(saved)).toEqual([['Alert', undefined]]);
    expect(saved).toEqual(await world.read());
    // The package answer goes; the custom parts, the fixed skills and the background's other marks stay.
    const released = await world.gmRead();
    expect(released.build.background?.choices ?? []).toEqual([]);
    expect(released.build.background?.custom).toEqual({ feat: 'feature-other', skills: ['arcana', 'history'] });
    expect(released.build.background?.applied ?? []).toEqual(before.build.background?.applied ?? []);
    expect(released.build.skills.arcana?.rank).toBe('proficient');
    await world.setHidden(luckyId, true);
    const reset = ok(await world.put({ expectedRevision: saved.revisions.build, build: { ...saved.build,
      background: { ...saved.build.background!, custom: { skills: ['arcana', 'history'] } }, features: [] } }));
    expect(packageFeats(reset)).toEqual([]);
    expect(reset).toEqual(await world.read());
    const gm = await world.gmRead();
    expect(packageFeats(gm)).toEqual([]);
    expect(gm.build.background?.choices ?? []).toEqual([]);
    expect(pcAcquireChoices(rewarded, { build: gm.build, characterLevel: 1 }).map(choice => choice.key)).toContain('branch.feats');
    expect(gm.build.background?.applied ?? []).toEqual(before.build.background?.applied ?? []);
    expect(gm.build.skills.arcana?.rank).toBe('proficient');
  });

  test('R5 control: the standard swap (Lucky sent) keeps the package and sets Lucky aside, which a hidden reset restores once', async () => {
    const world = await packages(EVERY_SOURCE());
    const rewarded = await world.detail('background', 'Rewarded');
    const taken = ok(await world.takeBackground(rewarded, [world.pick('branch.feats', 'feats-1')]));
    const luckyId = packageFeats(taken)[0].source.catalogId!;
    const swapped = await swap(world, taken);
    expect(feats(swapped)).toEqual([['Alert', undefined]]);
    const gm = await world.gmRead();
    expect(gm.build.background?.choices).toEqual(taken.build.background?.choices);
    expect(gm.build.background?.applied).toContain(`aside.feats-1=${luckyId}`);
    await world.setHidden(luckyId, true);
    const saved = ok(await reset(world, await world.read()));
    expect(packageFeats(saved).map(feature => [feature.name, feature.from])).toEqual([['Lucky', { ref: 'background', choice: 'feats-1' }]]);
    expect(saved).toEqual(await world.read());
    expect(packageFeats(await world.gmRead()).map(feature => feature.source.catalogId)).toEqual([luckyId]);
  });
});

// 09-R6: a held feature's typed training question (the real XPHB Musician: three instruments) is closed only by its count of real
// values: a stored partial answer reloads open, completing it closes it, and no tool named after a tick is ever stored.
describe('a held feature\'s typed training answer after a reload (09-R6)', () => {
  test('one of three instruments reloads open with its tool held; the full answer closes it; nothing named Done is stored', async () => {
    const { read, save, stored, detail, request } = await setup();
    const musician = await detail('feat', 'Musician');
    const tools = musician.choices.find(choice => choice.kind === 'manual' && choice.training?.kind === 'tool');
    if (tools?.kind !== 'manual' || !tools.training) throw new Error('Musician has no typed instrument choice');
    const answer = (...names: string[]): PcFeatureChoice => ({ key: tools.key, selections: names.map(name => ({ key: name.toLowerCase(), label: name })) });
    const answered = async () => {
      const sheet = await read();
      const feature = sheet.build.features.find(entry => entry.source.catalogId === musician.id)!;
      return pcFeatureChoiceAnswered(sheet.build, musician, feature, tools);
    };

    const first = await read();
    const partial = [answer('Lute')];
    const keys = request(musician, first, first.build, partial).keys;
    await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{ optionId: musician.id, selections: partial, keys }] });
    expect((await stored()).training.tools).toEqual(['Lute']);
    expect(await answered()).toBe(false);

    const sheet = await read();
    const feature = sheet.build.features.find(entry => entry.source.catalogId === musician.id)!;
    const whole = [answer('Lute', 'Drum', 'Horn')];
    const added = request(musician, sheet, sheet.build, whole, feature.id).keys;
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.map(entry => entry.id === feature.id ? { ...entry, choices: whole } : entry) },
      acquire: [{ optionId: musician.id, featureId: feature.id, selections: whole, keys: added }] });
    expect((await stored()).training.tools).toEqual(['Lute', 'Drum', 'Horn']);
    expect(await answered()).toBe(true);
    expect((await stored()).training.tools).not.toContain('Done');
  });
});

// catalog-effects-gaps 06: a weapon mastery pick is a saved answer on its class, subclass or feat, never training. The
// classes and the XPHB feat carry the importer's own awards (`masteryAwards` over `masteryKinds`); Field Master is the
// GM's editor-authored feat, whose typed kinds are stored as the same `weapon:` values.
describe('weapon mastery answers (catalog-effects-gaps 06)', () => {
  const weaponNames = ['Battleaxe', 'Glaive', 'Greataxe', 'Greatsword', 'Handaxe', 'Javelin', 'Longbow', 'Longsword', 'Maul', 'Musket'];
  const kinds = masteryKinds({ baseitem: weaponNames.map(name => ({ name, source: 'XPHB', weaponCategory: 'martial', mastery: ['Topple|XPHB'] })) });
  const FIGHTER = 'fighter' as PcClassId;
  const BARBARIAN = 'barbarian' as PcClassId;
  const PALADIN = 'paladin' as PcClassId;
  const pick = (key: string, ...labels: string[]): PcFeatureChoice =>
    ({ key, selections: labels.map(label => ({ key: `weapon:${pcTrainingKey(label)}`, label })) });

  async function masterySetup() {
    const http = createHttpAgent();
    const [gm, player] = await Promise.all([createGm(), createPlayer()]);
    const campaign = await createCampaign(gm.user, { members: [player.user] });
    const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), player.token).send({
      name: 'Brakka', size: 'medium', ac: 12, hp: 12, speed: 30, imageUrl: null, abilityScores: { str: 15, dex: 12, con: 14, int: 8, wis: 10, cha: 12 },
    }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
    const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
    const read = async () => (await asToken(http.get(url()), gm.token).expect(200)).body as PcSheet;
    // The GM saves: these cases level the character beyond what a player may take without a grant.
    const put = (body: object) => asToken(http.put(url('/build')), gm.token).send(body);
    const stored = async () => {
      const [rows] = await dnd5ePool.execute<RowDataPacket[]>('SELECT build, build_revision FROM dnd5e.pc_sheets WHERE entity_id = ?', [id]);
      return rows[0] as { build: PcBuild; build_revision: number } | undefined;
    };
    const create = async (input: PcCatalogCreateInput) => {
      const { id: optionId } = (await asToken(http.post('/api/dnd5e/pc-options'), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
      return (await asToken(http.get(`/api/dnd5e/pc-options/${optionId}?campaignId=${campaign.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
    };
    const awards = (key: string, totals?: Record<number, number>) => {
      const { choices, diagnostic } = masteryAwards(key, totals ? { itemMasteriesProgression: totals } : {}, kinds);
      expect(diagnostic).toBeUndefined();
      return choices;
    };
    const fighter = await create({ kind: 'class', name: 'Fighter', description: 'Fights.', choices: awards('class:fighter|xphb', { 1: 3, 4: 4, 10: 5, 16: 6 }) });
    const barbarian = await create({ kind: 'class', name: 'Barbarian', description: 'Rages.', choices: awards('class:barbarian|xphb', { 1: 2, 4: 3, 10: 4 }) });
    const paladin = await create({ kind: 'class', name: 'Paladin', description: 'Swears.', choices: awards('class:paladin|xphb', { 1: 2 }) });
    const weaponMaster = await create({ kind: 'feat', name: 'Weapon Master', description: 'Masters a weapon.', choices: [
      { kind: 'ability', key: 'ability-1', label: 'Ability increase', count: 1, amount: 1, values: [{ value: 'str', label: 'Strength' }, { value: 'dex', label: 'Dexterity' }] },
      ...awards('feat:weapon master|xphb'),
    ] });
    // As the option editor stores a typed kind: `weapon:` + its training key, no category (D7, step 10).
    const fieldMaster = await create({ kind: 'feat', name: 'Field Master', description: 'Masters the field.', choices: [
      { kind: 'proficiency', mastery: true, key: 'mastery-1', label: 'Weapon mastery', count: 1, values: ['Longsword', 'Javelin', 'Maul'].map(label => ({ label, value: `weapon:${pcTrainingKey(label)}` })) },
    ] });
    const catalog = new Map([fighter, barbarian, paladin, weaponMaster, fieldMaster].map(option => [option.id, option]));
    /** A character of these classes (level records in order) with Longsword held as weapon training by hand. */
    const start = async (classes: [PcClassId, PcCatalogOptionDetail, number][]) => {
      const first = await read();
      const build: PcBuild = {
        ...first.build, startingClassId: classes[0][0], training: { ...first.build.training, weapons: ['Longsword'] },
        classes: classes.map(([classId, option, level]) => ({ id: classId, origin: pcBuildOrigin(option), hitDie: 10, level })),
        levels: classes.flatMap(([classId, , level]) => Array.from({ length: level }, () => classId)).map((classId, i) => ({ level: i + 1, classId, spells: [] })),
      };
      const response = await put({ expectedRevision: first.revisions.build, build });
      expect(response.body.details ?? []).toEqual([]);
      return response.body as PcSheet;
    };
    const classAnswer = (option: PcCatalogOptionDetail, classId: PcClassId, selections: PcFeatureChoice[]): PcAcquireRequest =>
      ({ optionId: option.id, classId, selections, keys: [] });
    /** A save that must be refused at `path`, writing nothing: the stored build and its revision stay. */
    const refused = async (body: object, path: string, message: unknown = expect.any(String)) => {
      const before = await stored();
      const response = await put(body);
      expect(response.status).toBe(400);
      expect(response.body.details).toEqual([{ path, message }]);
      expect(await stored()).toEqual(before);
    };
    const replace = (option: PcCatalogOptionDetail, choices: PcCatalogCreateInput['choices']) =>
      asToken(http.put(`/api/dnd5e/pc-options/${option.id}`), gm.token).send({ kind: option.kind, name: option.name, description: `${option.name}.`, choices }).expect(200);
    const hide = (option: PcCatalogOptionDetail) => asToken(http.put(`/api/dnd5e/pc-options/${option.id}/visibility`), gm.token).send({ hidden: true }).expect(200);
    const refresh = async (originRef: string) => {
      const { revisions } = await read();
      return (await asToken(http.post(url('/commands')), gm.token).send({ kind: 'refreshOrigin', originRef, expected: { build: revisions.build } }).expect(200)).body as PcSheet;
    };
    const asPlayer = {
      read: async () => (await asToken(http.get(url()), player.token).expect(200)).body as PcSheet,
      put: (body: object) => asToken(http.put(url('/build')), player.token).send(body),
    };
    /** A feat taken with these answers: its feature line ticked. */
    const featTaken = (option: PcCatalogOptionDetail, selections: PcFeatureChoice[]): PcAcquireRequest => ({ optionId: option.id, selections, keys: [`${option.id}:feature:${option.id}`] });
    /** A build lowered to `level` by hand, every answer as stored: what a client that cannot trim sends. */
    const lowered = (build: PcBuild, classId: PcClassId, level: number): PcBuild => ({
      ...build, classes: build.classes.map(entry => entry.id === classId ? { ...entry, level } : entry), levels: build.levels?.slice(0, level),
    });
    return {
      read, put, stored, create, fighter, barbarian, paladin, weaponMaster, fieldMaster, catalog, start, classAnswer, refused, replace, hide, refresh, asPlayer, featTaken, lowered,
    };
  }

  test('Brakka saves partial, then whole, Fighter picks on the class by award key; training never changes; unchanged GET → PUT keeps them', async () => {
    const { read, put, stored, fighter, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 1]]);
    const partial = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin')])] }).expect(200)).body as PcSheet;
    expect(partial.build.classes[0].origin.choices).toEqual([pick('weapon-mastery-1', 'Longsword', 'Javelin')]);
    expect(partial.build.training).toEqual(sheet.build.training);
    // The award stays one open row with its stable key while it holds two of three.
    const openRows = (from: PcSheet) => resolveAcquirePlan(fighter, { build: from.build, characterLevel: 1, classId: FIGHTER, selections: from.build.classes[0].origin.choices })
      .lines.filter(line => line.unticked === 'choice');
    const open = openRows(partial);
    expect(open.map(line => line.key)).toEqual([`${fighter.id}:training:choice.weapon-mastery-1`]);

    // A repeat in one answer, an unknown kind and a premature award are refused and write nothing.
    await refused({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Javelin')])] }, 'acquire.0.selections.0.selections');
    await refused({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [{ key: 'weapon-mastery-1', selections: [{ key: 'weapon:spoon', label: 'Spoon' }] }])] }, 'acquire.0.selections.0.selections.0.key');
    await refused({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-4', 'Longbow')])] }, 'acquire.0.selections.0.selections.0.key', 'The character has not reached this award.');

    const whole = (await put({ expectedRevision: partial.revisions.build, build: partial.build,
      acquire: [classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')])] }).expect(200)).body as PcSheet;
    expect((await stored())!.build.classes[0].origin.choices).toEqual([pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]);
    expect(whole.build.training).toEqual(sheet.build.training);
    expect(openRows(whole)).toEqual([]);

    const reread = await read();
    await put({ expectedRevision: reread.revisions.build, build: reread.build }).expect(200);
    expect((await read()).build).toEqual(reread.build);
  });

  test('a kind once across awards and classes: Fighter 1 + Barbarian 1 cannot repeat Longsword, in one save or two; Longbow is fine; Barbarian 4 is gated by its own level', async () => {
    const { put, stored, fighter, barbarian, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 3], [BARBARIAN, barbarian, 1]]);
    const fighterPicks = classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]);
    // Simultaneous: the second request of one save takes the kind the first took.
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [fighterPicks, classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Greataxe', 'Longsword')])] }, 'acquire.1.selections.0.selections.1.key');
    // Character level 4, Barbarian 1: the Barbarian's level 4 award is not reached.
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-4', 'Battleaxe')])] }, 'acquire.0.selections.0.selections.0.key', 'The character has not reached this award.');

    const first = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [fighterPicks] }).expect(200)).body as PcSheet;
    await refused({ expectedRevision: first.revisions.build, build: first.build,
      acquire: [classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Longsword', 'Greataxe')])] }, 'acquire.0.selections.0.selections.0.key');
    // The printed melee limit is not checked: a Barbarian may master the Longbow.
    const both = (await put({ expectedRevision: first.revisions.build, build: first.build,
      acquire: [classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Longbow', 'Greataxe')])] }).expect(200)).body as PcSheet;
    expect((await stored())!.build.classes.map(entry => entry.origin.choices)).toEqual([[fighterPicks.selections![0]], [pick('weapon-mastery-1', 'Longbow', 'Greataxe')]]);
    expect(both.build.training).toEqual(sheet.build.training);
  });

  test('Undo Fighter 4 loses only Longbow, and a later Undo below 1 of nothing else; training stays', async () => {
    const { put, read, fighter, catalog, start, classAnswer } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 4]]);
    const answers = [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword'), pick('weapon-mastery-4', 'Longbow')];
    const four = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [classAnswer(fighter, FIGHTER, answers)] }).expect(200)).body as PcSheet;
    expect(four.build.classes[0].origin.choices).toEqual(answers);
    const undo = resolveChangePlan(four, { kind: 'removeLevels', fromLevel: 4 }, catalog);
    expect(undo.build.classes[0].origin.choices).toEqual(answers.slice(0, 1));
    await put({ expectedRevision: four.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const after = await read();
    expect(after.build.classes[0]).toMatchObject({ level: 3, origin: { choices: answers.slice(0, 1) } });
    expect(after.build.training).toEqual(sheet.build.training);
  });

  test('the Weapon Master feat on a Paladin 4 with Longsword and Javelin: neither repeats, Glaive saves on the feat, and losing the feat takes Glaive and STR +1 only', async () => {
    const { put, read, stored, paladin, weaponMaster, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[PALADIN, paladin, 4]]);
    const held = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(paladin, PALADIN, [pick('weapon-mastery-1', 'Longsword', 'Javelin')])] }).expect(200)).body as PcSheet;
    const feat = (mastery: string): PcAcquireRequest => {
      const selections = [{ key: 'ability-1', selections: [{ key: 'str', label: 'Strength' }] }, pick('weapon-mastery', mastery)];
      const keys = resolveAcquirePlan(weaponMaster, { build: held.build, entity: held.entity, characterLevel: 4, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return { optionId: weaponMaster.id, selections, keys };
    };
    expect(feat('Glaive').keys).toEqual([`${weaponMaster.id}:feature:${weaponMaster.id}`, `${weaponMaster.id}:abilityIncrease:choice.ability-1.str`]);
    await refused({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Longsword')] }, 'acquire.0.selections.1.selections.0.key');
    await refused({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Javelin')] }, 'acquire.0.selections.1.selections.0.key');
    const taken = (await put({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Glaive')] }).expect(200)).body as PcSheet;
    const owned = taken.build.features.find(feature => feature.source.catalogId === weaponMaster.id)!;
    expect(owned.choices).toEqual([{ key: 'ability-1', selections: [{ key: 'str', label: 'Strength' }] }, pick('weapon-mastery', 'Glaive')]);
    expect(taken.entity.abilityScores.str).toBe(16);
    expect(taken.build.training).toEqual(sheet.build.training);

    // A direct change of the feat's answer to a held kind is judged as well, and writes nothing.
    const at = taken.build.features.indexOf(owned);
    const direct = { ...taken.build, features: taken.build.features.map(feature => feature === owned ? { ...feature, choices: [owned.choices[0], pick('weapon-mastery', 'Javelin')] } : feature) };
    await refused({ expectedRevision: taken.revisions.build, build: direct }, `build.features.${at}.choices.1.selections.0.key`);
    // The same feat answered Maul directly is a new pick of a free kind: it saves without an acquisition.
    const maul = { ...taken.build, features: taken.build.features.map(feature => feature === owned ? { ...feature, choices: [owned.choices[0], pick('weapon-mastery', 'Maul')] } : feature) };
    const swapped = (await put({ expectedRevision: taken.revisions.build, build: maul }).expect(200)).body as PcSheet;
    expect(swapped.build.features[at].choices[1]).toEqual(pick('weapon-mastery', 'Maul'));

    // Removing the feat (Features tab) takes its pick and its increase; the class's picks and the training stay.
    const removed = (await put({ expectedRevision: swapped.revisions.build, build: { ...swapped.build, features: swapped.build.features.filter(feature => feature.id !== owned.id) } })
      .expect(200)).body as PcSheet;
    expect(removed.entity.abilityScores.str).toBe(15);
    expect((await stored())!.build.classes[0].origin.choices).toEqual([pick('weapon-mastery-1', 'Longsword', 'Javelin')]);
    expect((await read()).build.training).toEqual(sheet.build.training);
  });

  test('the GM\'s typed Longsword and the imported Longsword are one kind: Field Master cannot repeat it; Maul saves and adds no training', async () => {
    const { put, paladin, fieldMaster, start, classAnswer, refused } = await masterySetup();
    const sheet = await start([[PALADIN, paladin, 4]]);
    const held = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [classAnswer(paladin, PALADIN, [pick('weapon-mastery-1', 'Longsword', 'Javelin')])] }).expect(200)).body as PcSheet;
    const feat = (mastery: string): PcAcquireRequest => ({ optionId: fieldMaster.id, selections: [pick('mastery-1', mastery)], keys: [`${fieldMaster.id}:feature:${fieldMaster.id}`] });
    await refused({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Longsword')] }, 'acquire.0.selections.0.selections.0.key');
    const taken = (await put({ expectedRevision: held.revisions.build, build: held.build, acquire: [feat('Maul')] }).expect(200)).body as PcSheet;
    expect(taken.build.features.find(feature => feature.source.catalogId === fieldMaster.id)?.choices).toEqual([pick('mastery-1', 'Maul')]);
    expect(taken.build.training).toEqual(sheet.build.training);
  });

  test('06-R1: a refresh after the GM deletes a mastery choice keeps Longsword training held by hand, for an imported and an editor key; a typed proficiency still goes', async () => {
    const { put, read, stored, create, fighter, fieldMaster, start, classAnswer, replace, refresh, featTaken } = await masterySetup();
    const armsTraining = await create({ kind: 'feat', name: 'Arms Training', description: 'Trains.', choices: [
      { kind: 'proficiency', key: 'weapon-1', label: 'Choose a weapon', count: 1, values: [{ label: 'Maul', value: 'weapon:maul', category: 'weapon' }] },
    ] });
    const sheet = await start([[FIGHTER, fighter, 1]]);
    const maul = [{ key: 'weapon-1', selections: [{ key: 'weapon:maul', label: 'Maul' }] }];
    await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]),
      { ...featTaken(armsTraining, maul), keys: resolveAcquirePlan(armsTraining, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections: maul }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key) },
    ] }).expect(200);
    expect((await read()).build.training.weapons.slice().sort()).toEqual(['Longsword', 'Maul']);
    // The server marks each held mastery answer as one.
    expect((await stored())!.build.classes[0].origin.applied).toContain('mastery.weapon-mastery-1');

    // The imported key: the Fighter's award is deleted and the class refreshed.
    // The imported awards are proficiency choices, which the editor input takes as they are.
    await replace(fighter, fighter.choices.filter(choice => choice.key !== 'weapon-mastery-1') as PcCatalogCreateInput['choices']);
    await refresh(`class:${FIGHTER}`);
    expect((await stored())!.build.classes[0].origin.choices).toEqual([]);
    expect((await read()).build.training.weapons.slice().sort()).toEqual(['Longsword', 'Maul']);

    // The editor's key: Field Master's Longsword, then its choice deleted and the feat refreshed.
    const free = await read();
    await put({ expectedRevision: free.revisions.build, build: free.build, acquire: [featTaken(fieldMaster, [pick('mastery-1', 'Longsword')])] }).expect(200);
    const field = (await read()).build.features.find(feature => feature.source.catalogId === fieldMaster.id)!;
    expect(field.source.applied).toContain('mastery.mastery-1');
    await replace(fieldMaster, []);
    await refresh(`feature:${field.id}`);
    expect((await stored())!.build.features.find(feature => feature.id === field.id)?.choices).toEqual([]);
    expect((await read()).build.training.weapons.slice().sort()).toEqual(['Longsword', 'Maul']);

    // The control: an ordinary typed weapon proficiency removed from its feat gives its training back.
    await replace(armsTraining, []);
    const arms = (await read()).build.features.find(feature => feature.source.catalogId === armsTraining.id)!;
    await refresh(`feature:${arms.id}`);
    expect((await read()).build.training.weapons).toEqual(['Longsword']);
  });

  test('06-R2: two new picks of one kind in one save are refused whatever the request order: Barbarian before Fighter, and a feat before a class', async () => {
    const { stored, fighter, barbarian, fieldMaster, start, classAnswer, refused, featTaken } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 3], [BARBARIAN, barbarian, 1]]);
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      classAnswer(barbarian, BARBARIAN, [pick('weapon-mastery-1', 'Greataxe', 'Longsword')]),
      classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword')]),
    ] }, 'acquire.1.selections.0.selections.0.key', "The character already has this weapon's mastery: choose another.");
    await refused({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [
      featTaken(fieldMaster, [pick('mastery-1', 'Longsword')]),
      classAnswer(fighter, FIGHTER, [pick('weapon-mastery-1', 'Javelin', 'Longsword', 'Greatsword')]),
    ] }, 'acquire.1.selections.0.selections.1.key', "The character already has this weapon's mastery: choose another.");
    expect((await stored())!.build.classes.map(entry => entry.origin.choices)).toEqual([[], []]);
  });

  test('06-R3: lowering Fighter 4 to 3 and sending its level 4 Longbow back in the same save is refused; the plain Undo saves', async () => {
    const { put, stored, fighter, start, classAnswer, refused, lowered } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 4]]);
    const answers = [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword'), pick('weapon-mastery-4', 'Longbow')];
    const four = (await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [classAnswer(fighter, FIGHTER, answers)] }).expect(200)).body as PcSheet;
    await refused({ expectedRevision: four.revisions.build, build: lowered(four.build, FIGHTER, 3), acquire: [classAnswer(fighter, FIGHTER, [answers[1]])] },
      'acquire.0.selections.0.selections.0.key', 'The character has not reached this award.');
    await put({ expectedRevision: four.revisions.build, build: lowered(four.build, FIGHTER, 3) }).expect(200);
    expect((await stored())!.build.classes[0].origin.choices).toEqual(answers.slice(0, 1));
  });

  test('06-R4: a Barbarian award posted as a new feature at Fighter 3 / Barbarian 1 is refused at its build path', async () => {
    const { read, stored, fighter, barbarian, start, refused } = await masterySetup();
    await start([[FIGHTER, fighter, 3], [BARBARIAN, barbarian, 1]]);
    const sheet = await read();
    const posed = { id: 'feature-posed', name: 'Barbarian', category: 'feat', source: { name: 'Barbarian', catalogId: barbarian.id }, choices: [pick('weapon-mastery-4', 'Battleaxe')], paragraphs: [] };
    const features = [...sheet.build.features, posed];
    await refused({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features } },
      `build.features.${features.length - 1}.choices.0.selections.0.key`, "This award is not this owner's to give.");
    expect((await stored())!.build.features.map(feature => feature.id)).not.toContain('feature-posed');
  });

  test('06-R5: a hidden Fighter 4 Undone to 3 by its player loses Longbow and its mark and keeps its level 1 picks; an unrelated redacted save keeps all', async () => {
    const { put, stored, fighter, start, classAnswer, hide, asPlayer } = await masterySetup();
    const sheet = await start([[FIGHTER, fighter, 4]]);
    const answers = [pick('weapon-mastery-1', 'Longsword', 'Javelin', 'Greatsword'), pick('weapon-mastery-4', 'Longbow')];
    await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [classAnswer(fighter, FIGHTER, answers)] }).expect(200);
    await hide(fighter);
    // An unrelated save of the player's redacted read keeps everything stored.
    const before = (await stored())!.build;
    const seen = await asPlayer.read();
    expect(seen.build.classes[0].origin).not.toHaveProperty('catalogId');
    expect((await asPlayer.put({ expectedRevision: seen.revisions.build, build: { ...seen.build, story: { ...seen.build.story, notes: 'Grim.' } } })).status).toBe(200);
    expect((await stored())!.build.classes).toEqual(before.classes);

    const again = await asPlayer.read();
    const undo = resolveChangePlan(again, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    const response = await asPlayer.put({ expectedRevision: again.revisions.build, build: undo.build, entity: undo.entity });
    expect(response.body.details ?? []).toEqual([]);
    expect(response.status).toBe(200);
    const after = (await stored())!.build.classes[0];
    expect(after).toMatchObject({ level: 3, origin: { catalogId: fighter.id, choices: answers.slice(0, 1) } });
    expect(after.origin.applied).toContain('mastery.weapon-mastery-1');
    expect(after.origin.applied).not.toContain('mastery.weapon-mastery-4');
    expect((await stored())!.build.training).toEqual(sheet.build.training);
  });

  test('06-R6: Undo to 4 keeps an editor-authored feat taken at 4 and its Glaive; its award at 5 loses Maul, in the preview and on a save that sends it back', async () => {
    const { put, read, stored, create, fighter, catalog, start, featTaken, lowered } = await masterySetup();
    const drillMaster = await create({ kind: 'feat', name: 'Drill Master', description: 'Drills.', choices: [
      { kind: 'proficiency', mastery: true, key: 'mastery-1', label: 'Weapon mastery', count: 1, values: ['Glaive', 'Maul'].map(label => ({ label, value: `weapon:${pcTrainingKey(label)}` })) },
      { kind: 'proficiency', mastery: true, key: 'mastery-2', level: 5, label: 'Weapon mastery', count: 1, values: ['Glaive', 'Maul'].map(label => ({ label, value: `weapon:${pcTrainingKey(label)}` })) },
    ] });
    const sheet = await start([[FIGHTER, fighter, 4]]);
    await put({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [featTaken(drillMaster, [pick('mastery-1', 'Glaive')])] }).expect(200);
    const four = await read();
    const five = (await put({ expectedRevision: four.revisions.build, build: {
      ...four.build, classes: [{ ...four.build.classes[0], level: 5 }], levels: [...four.build.levels!, { level: 5, classId: FIGHTER, spells: [] }],
    } }).expect(200)).body as PcSheet;
    const feat = five.build.features.find(feature => feature.source.catalogId === drillMaster.id)!;
    const answered = (await put({ expectedRevision: five.revisions.build, build: five.build, acquire: [
      { optionId: drillMaster.id, featureId: feat.id, selections: [pick('mastery-2', 'Maul')], keys: [] },
    ] }).expect(200)).body as PcSheet;
    const held = answered.build.features.find(feature => feature.id === feat.id)!;
    expect(held.choices).toEqual([pick('mastery-1', 'Glaive'), pick('mastery-2', 'Maul')]);

    // The preview: the feat stays (taken at 4) with Glaive only.
    const undo = resolveChangePlan(answered, { kind: 'removeLevels', fromLevel: 5 }, new Map(catalog).set(drillMaster.id, drillMaster));
    expect(undo.build.features.find(feature => feature.id === feat.id)?.choices).toEqual([pick('mastery-1', 'Glaive')]);
    // A save that sends the feat back as stored: the server drops Maul itself.
    await put({ expectedRevision: answered.revisions.build, build: lowered(answered.build, FIGHTER, 4) }).expect(200);
    const after = (await stored())!.build.features.find(feature => feature.id === feat.id)!;
    expect(after.choices).toEqual([pick('mastery-1', 'Glaive')]);
    expect(after.source.applied).toContain('mastery.mastery-1');
    expect(after.source.applied).not.toContain('mastery.mastery-2');
    expect((await read()).build.training).toEqual(sheet.build.training);
  });
});

describe('Divination Savant adds only the chosen spells to the Wizard book', () => {
  const classId = 'wizard' as PcClassId;
  const answer = (level: number, ...ids: number[]): PcFeatureChoice => ({
    key: `savant-${level}`, selections: ids.map((spellId, i) => ({ key: `new-${i}`, label: 'Client label', spellId })),
  });
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

  async function jonas() {
    const world = await setup('Jonas');
    const { gm, http, read, save, url, command } = world;
    const create = async (input: PcCatalogCreateInput) =>
      (await asToken(http.post('/api/dnd5e/pc-options'), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
    const wizard = await create({ kind: 'class', name: 'Wizard', description: 'Spellbook.', metadata: {
      subclassEntryLevel: 3, spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5, 6, 7, 9],
        bookByLevel: [6, 2, 2, 2, 2], allowLowerBookLevels: true },
    } });
    const diviner = await create({ kind: 'subclass', name: 'Diviner', description: 'Divination Savant.', parentId: wizard.id,
      choices: [3, 5].map(level => ({
        kind: 'spell', destination: 'book', key: `savant-${level}`, label: 'Divination Savant', level, count: level === 3 ? 2 : 1,
        filter: { levels: level === 3 ? [1, 2] : [1, 2, 3], schools: ['divination'], classes: ['Wizard'] },
      })),
    });
    const spell = async (name: string, level: number, { school = 'divination', listed = true, hidden = false, ritual = false } = {}) => {
      const { id } = ((await asToken(http.post('/api/dnd5e/spells'), gm.token).send({
        name, source: 'homebrew', level, school, ritual, concentration: false, castingTime: '1 action', castingUnit: 'action',
        range: '60 feet', rangeFeet: 60, components: { v: true, s: true, m: false }, materialConsumed: false, duration: 'Instantaneous',
        description: `${name} rules.`, classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
      }).expect(201)).body as { spell: { id: number } }).spell;
      if (listed) await asToken(http.put(`/api/dnd5e/spells/${id}/lists`), gm.token).send({ optionIds: [wizard.id] }).expect(200);
      return id;
    };
    const comprehend = await spell('Comprehend Languages', 1, { ritual: true });
    const detect = await spell('Detect Thoughts', 2);
    const clairvoyance = await spell('Clairvoyance', 3);
    const start = async (level: number, ordinary: number[] = []) => {
      const first = await read();
      const build: PcBuild = {
        ...first.build, startingClassId: classId, classes: [{ id: classId, level, hitDie: 6, origin: pcBuildOrigin(wizard), subclass: pcBuildOrigin(diviner) }],
        levels: Array.from({ length: level }, (_, i) => ({
          level: i + 1, classId, spells: i === 0 ? ordinary.slice(0, 6) : ordinary.slice(4 + 2 * i, 6 + 2 * i),
        })),
        spellSources: ordinary.length ? [{ id: 'book' as PcBuild['spellSources'][number]['id'], classId, origin: { name: wizard.name, catalogId: wizard.id },
          spells: ordinary.map(spellId => ({ id: `ordinary-${spellId}` as PcBuild['spellSources'][number]['spells'][number]['id'],
            spellId, level: 1, name: 'Client label', availability: 'preparable' })) }] : [],
      };
      return { expectedRevision: first.revisions.build, build, acquire: [{ optionId: wizard.id, classId, keys: [`${wizard.id}:classRules:class`] }] };
    };
    const take = (build: PcBuild, ...selections: PcFeatureChoice[]): PcAcquireRequest => {
      const { lines } = resolveAcquirePlan(diviner, { build, classId, characterLevel: build.classes[0].level, selections });
      return { optionId: diviner.id, classId, selections, keys: lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key) };
    };
    const submit = (sheet: PcSheet, ...choices: PcFeatureChoice[]) =>
      save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [take(sheet.build, ...choices)] });
    const refuse = async (body: object, status = 400) => {
      const before = await read();
      await asToken(http.put(url('/build')), gm.token).send(body).expect(status);
      const after = await read();
      expect(after.revisions).toEqual(before.revisions);
      expect(after.build).toEqual(before.build);
      expect(after.play).toEqual(before.play);
    };
    const refresh = async (sheet: PcSheet) => (await command({
      kind: 'refreshOrigin', originRef: `subclass:${classId}`, expected: { build: sheet.revisions.build },
    }).expect(200)).body as PcSheet;
    return { ...world, create, start, take, submit, refuse, refresh, wizard, diviner, spell, comprehend, detect, clairvoyance };
  }

  test('Jonas keeps all twelve ordinary picks at four, his copy and his rituals through Undo and subclass loss', async () => {
    const { start, take, save, read, submit, command, wizard, diviner, spell, comprehend, detect, clairvoyance } = await jonas();
    const ordinary: number[] = [];
    for (let i = 1; i <= 14; i++) ordinary.push(await spell(`Ordinary ${i}`, 1, { ritual: i === 1 }));
    const first = await start(3, ordinary.slice(0, 10));
    const partial = await save({ ...first, acquire: [...first.acquire, take(first.build, answer(3, comprehend))] });
    const book = (sheet: PcSheet) => sheet.build.spellSources[0];
    const bonus = (sheet: PcSheet) => pcSpellMarks(sheet.build.classes[0].subclass).map(mark => mark.id);
    const languages = book(partial).spells.find(row => row.spellId === comprehend)!;
    expect(languages).toMatchObject({ name: 'Comprehend Languages', level: 1, ritual: true, availability: 'preparable', inSpellbook: true });
    expect(bonus(partial)).toEqual([languages.id]);
    const full = await submit(await read(), answer(3, comprehend, detect));
    const thoughts = book(full).spells.find(row => row.spellId === detect)!;
    expect(bonus(full)).toEqual([languages.id, thoughts.id]);
    expect(full.build.classes[0].subclass?.choices).toMatchObject([{ key: 'savant-3', selections: [
      { label: 'Comprehend Languages', spellId: comprehend }, { label: 'Detect Thoughts', spellId: detect },
    ] }]);
    expect(full.play.preparedSpellIds).toEqual([]);
    expect(full.calculated.spells.filter(row => bonus(full).includes(row.id))).toMatchObject([
      { prepared: false, canPrepare: true }, { prepared: false, canPrepare: true },
    ]);
    const again = await submit(full, ...full.build.classes[0].subclass!.choices!);
    expect(again.revisions).toEqual(full.revisions);
    expect(again.build).toEqual(full.build);
    await command({ kind: 'cast', sourceId: book(full).id, spellId: languages.id, payment: { kind: 'ritual' }, expected: expected(again) }).expect(200);
    const advance = async (sheet: PcSheet, level: number, ...choices: PcFeatureChoice[]) => {
      const source = book(sheet);
      const spells = ordinary.slice((level - 4) * 2 + 10, (level - 4) * 2 + 12);
      const build: PcBuild = {
        ...sheet.build, classes: [{ ...sheet.build.classes[0], level }], levels: [...sheet.build.levels!, { classId, level, spells }],
        spellSources: [{ ...source, spells: [...source.spells, ...spells.map(spellId => ({
          ...source.spells[0], id: `ordinary-${spellId}` as typeof languages.id, spellId,
        }))] }],
      };
      return save({ expectedRevision: sheet.revisions.build, build, acquire: [take(build, ...choices)] });
    };
    const four = await advance(await read(), 4);
    expect(four.build.spellSources).toHaveLength(1);
    expect(book(four).spells).toHaveLength(14);
    expect(four.build.levels?.flatMap(row => row.spells)).toEqual(ordinary.slice(0, 12));
    const copied = { ...languages, id: 'independent-copy' as typeof languages.id };
    const withCopy = await save({ expectedRevision: four.revisions.build, build: {
      ...four.build, spellSources: [{ ...book(four), spells: [...book(four).spells, copied] }],
    } });
    const five = await advance(withCopy, 5, answer(5, clairvoyance));
    expect(book(five).spells).toHaveLength(18);
    const sight = book(five).spells.find(row => row.spellId === clairvoyance)!;
    expect(bonus(five)).toEqual([languages.id, thoughts.id, sight.id]);
    expect(five.build.levels?.flatMap(row => row.spells)).toEqual(ordinary);
    let prepared = five;
    for (const spellId of [copied.id, thoughts.id, sight.id]) {
      prepared = (await command({ kind: 'setPrepared', sourceId: book(five).id, spellId, prepared: true, expected: expected(prepared) }).expect(200)).body as PcSheet;
    }
    const options = new Map([wizard, diviner].map(option => [option.id, option]));
    const undo = resolveChangePlan(prepared, { kind: 'removeLevels', fromLevel: 5 }, options);
    expect(undo.drops.preparedSpellIds).toEqual([sight.id]);
    expect(undo.build.spellSources).toEqual(withCopy.build.spellSources);
    await save({ expectedRevision: prepared.revisions.build, build: undo.build });
    const back = await read();
    expect(back.build.spellSources).toEqual(withCopy.build.spellSources);
    expect(bonus(back)).toEqual([languages.id, thoughts.id]);
    expect(back.play.preparedSpellIds).toEqual([copied.id, thoughts.id]);
    const remove = resolveChangePlan(back, { kind: 'subclass', classId }, options);
    expect(remove.drops.preparedSpellIds).toEqual([thoughts.id]);
    await save({ expectedRevision: back.revisions.build, build: remove.build });
    const left = await read();
    expect(book(left).spells).toEqual([...book(four).spells.filter(row => !bonus(four).includes(row.id)), copied]);
    expect(left.play.preparedSpellIds).toEqual([copied.id]);
    await command({ kind: 'cast', sourceId: book(left).id, spellId: copied.id, payment: { kind: 'ritual' }, expected: expected(left) }).expect(200);
  });

  test('a refused award leaves both revisions and the held book unchanged, including collisions with the same save', async () => {
    const { start, take, save, refuse, spell, comprehend, detect, clairvoyance, diviner } = await jonas();
    const copied = await spell('Copied', 1);
    const first = await start(4);
    const held = await save({ ...first, acquire: [...first.acquire, take(first.build, answer(3, comprehend))] });
    const source = held.build.spellSources[0];
    const copy = { ...source.spells[0], id: 'copy' as typeof source.spells[number]['id'], spellId: copied, name: 'Copied' };
    const sheet = await save({ expectedRevision: held.revisions.build, build: {
      ...held.build, spellSources: [{ ...source, spells: [...source.spells, copy] }],
    } });
    const { build, revisions } = sheet;
    const attempt = (...choices: PcFeatureChoice[]) => ({ expectedRevision: revisions.build, build, acquire: [take(build, ...choices)] });
    for (const id of [
      await spell('Other school', 1, { school: 'evocation' }), await spell('Off list', 1, { listed: false }),
      await spell('Secret', 1, { hidden: true }), await spell('Cantrip', 0), clairvoyance, copied, comprehend,
    ]) await refuse(attempt(answer(3, comprehend, id)));
    await refuse(attempt(answer(3, comprehend, detect, copied)));
    await refuse(attempt(answer(5, detect)));
    await refuse({ ...attempt(answer(3, comprehend, detect)), expectedRevision: held.revisions.build }, 409);
    const valid = attempt(answer(3, comprehend, detect));
    await refuse({ ...valid, acquire: [{ ...valid.acquire[0], keys: [] }] });
    const [book] = build.spellSources;
    await refuse({ ...valid, build: { ...build, spellSources: [book, { ...book, id: 'second', spells: [] }] } });
    await refuse({ ...valid, build: { ...build, spellSources: [{ ...book, origin: pcBuildOrigin(diviner) }] } });
    const five: PcBuild = { ...build, classes: [{ ...build.classes[0], level: 5 }],
      levels: [...build.levels!, { level: 5, classId, spells: [] }] };
    const later = take(five, answer(5, detect));
    await refuse({ ...valid, build: five, acquire: [...valid.acquire, later] });
    await refuse({ ...valid, build: five, acquire: [later, ...valid.acquire] });
    await refuse({ ...valid, build: five, acquire: [take(five, answer(3, comprehend, detect), answer(5, detect))] });
    const ordinary = { ...copy, id: 'ordinary' as typeof copy.id, spellId: detect, level: 2 };
    await refuse({ ...valid, build: { ...five, levels: [...build.levels!, { level: 5, classId, spells: [detect] }],
      spellSources: [{ ...book, spells: [...book.spells, ordinary] }] } });
    const retry = await save(valid);
    expect(retry.build.spellSources[0].spells.map(row => row.spellId)).toEqual([comprehend, copied, detect]);
  });

  test('a hidden subclass still releases only its lost award on a direct level decrease, even with the old book posted', async () => {
    const { start, take, save, read, player, hide, diviner, comprehend, clairvoyance } = await jonas();
    const first = await start(5);
    const full = await save({ ...first, acquire: [...first.acquire, take(first.build, answer(3, comprehend), answer(5, clairvoyance))] });
    await hide(diviner);
    const seen = await read(player.token);
    expect(seen.build.classes[0].subclass?.catalogId).toBeUndefined();
    expect(seen.build.classes[0].subclass?.applied).toBeUndefined();
    await save({ expectedRevision: seen.revisions.build, build: {
      ...seen.build, classes: [{ ...seen.build.classes[0], level: 4 }], levels: seen.build.levels!.slice(0, 4),
    } }, player.token);
    const lowered = await read();
    expect(lowered.build.spellSources[0].spells).toEqual([full.build.spellSources[0].spells[0]]);
    expect(lowered.build.classes[0].subclass?.choices).toMatchObject([{ key: 'savant-3' }]);
    expect(pcSpellMarks(lowered.build.classes[0].subclass).map(mark => mark.level)).toEqual([3]);
  });

  test('replacing and refreshing one answer preserves an independent grant and a hidden pick through a player save', async () => {
    const { http, gm, player, start, take, save, read, stored, submit, create, request, refresh, spell, comprehend, detect, wizard } = await jonas();
    const gift = await create({ kind: 'feat', name: 'Mind Reader', description: 'Granted separately.',
      choices: [{ kind: 'spell', key: 'gift', label: 'Spell', count: 1, filter: { levels: [2] } }] });
    const first = await start(3);
    const independent = request(gift, await read(), first.build, [{ ...answer(3, detect), key: 'gift' }]);
    const taken = await save({ ...first, acquire: [...first.acquire, independent, take(first.build, answer(3, comprehend, detect))] });
    const [feat, book] = taken.build.spellSources;
    expect(feat.featureId).toBe(taken.build.features[0].id);
    expect(feat.spells).toMatchObject([{ spellId: detect, availability: 'alwaysPrepared' }]);
    expect(book).toMatchObject({ classId, origin: { catalogId: wizard.id }, ritualFromSpellbook: true });
    expect(book.featureId).toBeUndefined();
    const replacement = await spell('Other Divination', 2);
    const swapped = await submit(taken, answer(3, comprehend, replacement));
    expect(swapped.build.spellSources[0]).toEqual(feat);
    expect(swapped.build.spellSources[1].spells).toEqual([book.spells[0], expect.objectContaining({ spellId: replacement })]);
    await asToken(http.put(`/api/dnd5e/spells/${comprehend}/visibility`), gm.token).send({ scope: 'library', hidden: true }).expect(200);
    const seen = await read(player.token);
    expect(seen.build.classes[0].subclass?.choices?.[0].selections[0].spellId).toBeUndefined();
    expect(seen.build.spellSources[1].spells[0].spellId).toBeUndefined();
    expect(seen.calculated.spells.find(row => row.id === book.spells[0].id)?.spellId).toBeUndefined();
    await save({ expectedRevision: seen.revisions.build, build: seen.build }, player.token);
    expect((await read()).revisions).toEqual(swapped.revisions);
    expect(await stored()).toEqual(swapped.build);
    await asToken(http.put(`/api/dnd5e/spells/${replacement}/lists`), gm.token).send({ optionIds: [] }).expect(200);
    const changed = await refresh(swapped);
    expect(changed.refreshIssues).toHaveLength(1);
    expect(changed.build.spellSources).toEqual([feat, { ...book, spells: [book.spells[0]] }]);
    expect(changed.build.classes[0].subclass?.choices).toMatchObject([{ key: 'savant-3', selections: [{ spellId: comprehend }] }]);
    expect(pcSpellMarks(changed.build.classes[0].subclass).map(mark => mark.id)).toEqual([book.spells[0].id]);
  });
});
