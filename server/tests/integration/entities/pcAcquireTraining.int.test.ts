import { describe, expect, test } from 'vitest';
import type { PcCatalogOptionDetail, PcCatalogProficiency, PcCatalogValue } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcFeatureChoice, PcFeatureId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcOpenSubstitutes } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcTrainingKey } from 'shared/domain/encounters/dnd5e/pcTraining.js';
import { dnd5ePool } from 'src/db.js';
import { createHttpAgent } from '../../support/http.js';
import { catalogIds, ID, setup } from '../../support/pcAcquireSetup.js';

describe('training by destination (02)', () => {
  /** The keys a client ticks after its preview: every line the plan can apply. */
  const keysOf = (option: PcCatalogOptionDetail, build: PcBuild, entity: PcSheet['entity'], selections: PcFeatureChoice[]) =>
    resolveAcquirePlan(option, { build, entity, characterLevel: 1, selections }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);

  test('Undo of level one releases the first class saves before another class is taken, preserving typed training', async () => {
    const { save, read, create, detail, levelTo } = await setup();
    const first = await detail((await create({ kind: 'class', name: 'Keeper', description: 'Guards.', metadata: { savingThrows: ['con', 'wis'] } })).id);
    const second = await detail((await create({ kind: 'class', name: 'Seer', description: 'Sees.', metadata: { savingThrows: ['int', 'cha'] } })).id);
    await save({ expectedRevision: 0, build: { ...(await read()).build, saves: { wis: { rank: 'proficient' } } } }).expect(200);
    await save(levelTo(await read(), first, 1)).expect(200);
    const one = await read();
    expect(one.build.saves.con?.rank).toBe('proficient');
    const undo = resolveChangePlan(one, { kind: 'removeLevels', fromLevel: 1 }, new Map([[first.id, first]]));
    expect(undo.removes.filter(row => row.what === 'training').map(row => row.label)).toEqual(['CON saving throws']);
    await save({ expectedRevision: one.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const cleared = await read();
    expect(cleared.build.saves.con?.rank ?? 'none').toBe('none');
    expect(cleared.build.saves.wis?.rank).toBe('proficient');
    await save(levelTo(cleared, second, 1)).expect(200);
    const next = await read();
    expect(Object.entries(next.build.saves).flatMap(([key, save]) => save.rank === 'proficient' ? [key] : []).sort()).toEqual(['cha', 'int', 'wis']);
  });

  test('a player saves three picks of one mixed choice and a typed language, each in its destination; a made-up or ineligible pick or an unknown skill is refused', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const typed = (category: 'skill' | 'tool' | 'language', key: string, label: string, extra: Partial<PcCatalogValue> = {}): PcCatalogValue => ({ value: `${category}:${key}`, label, category, ...extra });
    const wanderer = await detail((await create({
      kind: 'background', name: 'Wanderer', description: 'Roams.',
      choices: [
        { key: 'stl-1', label: 'Choose 3 skill, tool or language proficiencies', kind: 'proficiency', count: 3, values: [
          typed('skill', 'arcana', 'Arcana'), typed('tool', 'lute', 'Lute'), typed('language', 'elvish', 'Elvish'),
          typed('skill', 'history', 'History', { eligibility: 'untrained' }),
        ] },
        { key: 'language-other', label: 'Other language', kind: 'manual', text: 'One other language.', training: { kind: 'language', count: 1 } },
        { key: 'skill-other', label: 'A skill', kind: 'manual', text: 'One skill.', training: { kind: 'skill', count: 1 } },
      ],
    })).id);
    const first = await read();
    const build: PcBuild = { ...first.build, background: pcBuildOrigin(wanderer), skills: { history: { rank: 'proficient' } } };
    const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
    const request = (selections: PcFeatureChoice[]) => ({ expectedRevision: 0, build, acquire: [{ optionId: wanderer.id, selections, keys: keysOf(wanderer, build, first.entity, selections) }] });

    const before = await stored();
    for (const [selections, path] of [
      [[pick('stl-1', { key: 'tool:made-up', label: 'Made-up Kit' })], 'acquire.0.selections.0.selections.0.key'],
      [[pick('stl-1', { key: 'skill:history', label: 'History' })], 'acquire.0.selections.0.selections.0.key'],
      [[pick('skill-other', { key: 'juggling', label: 'Juggling' })], 'acquire.0.selections.0.selections.0.label'],
    ] as const) {
      const refused = await save(request([...selections]), owner.token).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path })]);
      expect(await stored()).toEqual(before);
    }

    const selections = [
      pick('stl-1', { key: 'skill:arcana', label: 'Arcana' }, { key: 'tool:lute', label: 'Lute' }, { key: 'language:elvish', label: 'Elvish' }),
      pick('language-other', { key: 'draconic', label: 'Draconic' }),
    ];
    await save(request(selections), owner.token).expect(200);
    const saved = await read();
    expect(saved.build.skills.arcana?.rank).toBe('proficient');
    expect(saved.build.training).toMatchObject({ tools: ['Lute'], languages: ['Elvish', 'Draconic'] });
    expect(saved.build.background?.choices).toEqual(selections);
  });

  test('case I: Perception set by hand stays when the species that also gives it goes; a save cannot write its own ownership mark', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({
      kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [{ kind: 'skill', value: 'perception', label: 'Perception' }] },
    })).id);
    const first = await read();
    const manual = (await save({ expectedRevision: 0, build: { ...first.build, skills: { perception: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    // A forged mark on the request is dropped: only the server records what the character held before.
    const forged = { ...manual.build, species: { ...pcBuildOrigin(astral), applied: ['prior.skill:stealth', 'grant.made-up'] } };
    const taken = (await save({ expectedRevision: manual.revisions.build, build: forged, acquire: [{ optionId: astral.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);

    const removal = resolveChangePlan(taken, { kind: 'species' }, new Map([[astral.id, astral]]));
    await save({ expectedRevision: taken.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200);
    const after = await read();
    expect(after.build.species).toBeUndefined();
    expect(after.build.skills.perception?.rank).toBe('proficient');
  });
});

describe('training ownership on the server (02 fix round 1)', () => {
  const typed = (category: 'skill' | 'tool' | 'language' | 'save', key: string, label: string, extra: Partial<PcCatalogValue> = {}): PcCatalogValue =>
    ({ value: `${category}:${key}`, label, category, ...extra });
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  const fixed = (kind: 'skill' | 'tool', value: string, label: string) => ({ kind, value, label });
  const withoutFeature = (build: PcBuild, name: string): PcBuild => ({ ...build, features: build.features.filter(feature => feature.name !== name) });

  test('02-R1/R2: a species linked without an acquire request records Perception set by hand; a resend without the mark keeps it, and clearing the species after a reload keeps Perception', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({ kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception')] } })).id);
    const first = await read();
    const manual = (await save({ expectedRevision: 0, build: { ...first.build, skills: { perception: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const linked = (await save({ expectedRevision: manual.revisions.build, build: { ...manual.build, species: pcBuildOrigin(astral) } }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);
    // The client drops the mark: the server keeps it, as it is the server's record.
    const resent = (await save({ expectedRevision: linked.revisions.build, build: { ...linked.build, species: { ...linked.build.species!, applied: [] } } }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception']);
    // Kept as stored, the resend changes nothing, so it writes nothing (catalog-vitals 04-F1).
    expect(resent.revisions.build).toBe(linked.revisions.build);

    const reloaded = await read();
    const removal = resolveChangePlan(reloaded, { kind: 'species' }, new Map([[astral.id, astral]]));
    await save({ expectedRevision: reloaded.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200);
    expect((await read()).build.skills.perception?.rank).toBe('proficient');
  });

  test('02-R1: a species line declined at its link, then set by hand, stays when the species goes', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({ kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception')] } })).id);
    const first = await read();
    const declined = (await save({ expectedRevision: 0, build: { ...first.build, species: pcBuildOrigin(astral) }, acquire: [{ optionId: astral.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
    expect(declined.build.skills.perception?.rank ?? 'none').toBe('none');
    expect((await stored())?.build.species?.applied).toEqual(['prior.skill:perception', `declined.${astral.id}:skill:perception`]);
    const manual = (await save({ expectedRevision: declined.revisions.build, build: { ...declined.build, skills: { perception: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const removal = resolveChangePlan(await read(), { kind: 'species' }, new Map([[astral.id, astral]]));
    await save({ expectedRevision: manual.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200);
    expect((await read()).build.skills.perception?.rank).toBe('proficient');
  });

  test('02-R2: a feat taking Perception a species gave owns it too; after the species goes and a reload, removing the feat takes Perception and its other skill', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const astral = await detail((await create({ kind: 'species', name: 'Astral Kin', description: 'Starborn.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception')] } })).id);
    const watchful = await detail((await create({ kind: 'feat', name: 'Watchful', description: 'Watches.', metadata: { proficiencies: [fixed('skill', 'perception', 'Perception'), fixed('skill', 'arcana', 'Arcana')] } })).id);
    const first = await read();
    const ticked = (option: PcCatalogOptionDetail, build: PcBuild) =>
      resolveAcquirePlan(option, { build, entity: first.entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const withSpecies = { ...first.build, species: pcBuildOrigin(astral) };
    const species = (await save({ expectedRevision: 0, build: withSpecies, acquire: [{ optionId: astral.id, keys: ticked(astral, withSpecies) }] }, owner.token).expect(200)).body as PcSheet;
    expect(species.build.skills.perception?.rank).toBe('proficient');
    const feat = (await save({ expectedRevision: species.revisions.build, build: species.build,
      acquire: [{ optionId: watchful.id, keys: [`${watchful.id}:feature:${watchful.id}`, ...ticked(watchful, species.build)] }] }, owner.token).expect(200)).body as PcSheet;
    expect(feat.build.skills.arcana?.rank).toBe('proficient');
    expect((await stored())?.build.features[0].source.applied ?? []).not.toContain('prior.skill:perception');

    const removal = resolveChangePlan(await read(), { kind: 'species' }, new Map([[astral.id, astral], [watchful.id, watchful]]));
    const cleared = (await save({ expectedRevision: feat.revisions.build, build: removal.build, entity: removal.entity }, owner.token).expect(200)).body as PcSheet;
    expect(cleared.build.skills.perception?.rank).toBe('proficient');
    const reloaded = await read();
    expect(reloaded.build.features[0].source.applied ?? []).not.toContain('prior.skill:perception');
    await save({ expectedRevision: reloaded.revisions.build, build: withoutFeature(reloaded.build, 'Watchful') }, owner.token).expect(200);
    const after = await read();
    expect([after.build.skills.perception?.rank ?? 'none', after.build.skills.arcana?.rank ?? 'none']).toEqual(['none', 'none']);
  });

  test('02-R3/R4: a class\'s level-2 tool answer on a Lute held by hand is not its own; Undo keeps the Lute and takes the level-2 save it gave', async () => {
    const { save, read, stored, create, detail } = await setup();
    const minstrel = await detail((await create({ kind: 'class', name: 'Minstrel', description: 'Plays.', choices: [
      { key: 'tool-2', level: 2, label: 'An instrument', kind: 'proficiency', count: 1, values: [typed('tool', 'lute', 'Lute'), typed('tool', 'flute', 'Flute')] },
      { key: 'save-2', level: 2, label: 'A save', kind: 'proficiency', count: 1, values: [typed('save', 'cha', 'Charisma')] },
    ] })).id);
    const first = await read();
    const levelOne: PcBuild = { ...first.build, startingClassId: ID, training: { ...first.build.training, tools: ['Lute'] },
      classes: [{ id: ID, origin: pcBuildOrigin(minstrel), hitDie: 8, level: 1 }], levels: [{ level: 1, classId: ID, spells: [] }] };
    const one = (await save({ expectedRevision: 0, build: levelOne, acquire: [{ optionId: minstrel.id, classId: ID, keys: [] }] }).expect(200)).body as PcSheet;
    const levelTwo: PcBuild = { ...one.build, classes: [{ ...one.build.classes[0], level: 2 }], levels: [...one.build.levels!, { level: 2, classId: ID, spells: [] }] };
    const selections = [pick('tool-2', { key: 'tool:lute', label: 'Lute' }), pick('save-2', { key: 'save:cha', label: 'Charisma' })];
    const keys = resolveAcquirePlan(minstrel, { build: levelTwo, entity: one.entity, classId: ID, characterLevel: 2, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const two = (await save({ expectedRevision: one.revisions.build, build: levelTwo, acquire: [{ optionId: minstrel.id, classId: ID, classLevel: 2, selections, keys }] }).expect(200)).body as PcSheet;
    expect(two.build.saves?.cha?.rank).toBe('proficient');
    expect((await stored())?.build.classes[0].origin.applied).toContain('prior.training:choice.tool-2.tool:lute');

    const reloaded = await read();
    const undo = resolveChangePlan(reloaded, { kind: 'removeLevels', fromLevel: 2 }, new Map([[minstrel.id, minstrel]]));
    await save({ expectedRevision: reloaded.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const after = await read();
    expect(after.build.training.tools).toEqual(['Lute']);
    expect(after.build.saves?.cha?.rank ?? 'none').toBe('none');
    expect(after.build.classes[0].origin.applied ?? []).not.toContain('prior.training:choice.tool-2.tool:lute');
  });

  test('02-R5: a removed feat takes the Lute it gave, a pick changed to Flute releases the Lute, and a refresh dropping the answer releases it and reports it', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const skilled = await detail((await create({ kind: 'feat', name: 'Tuneful', description: 'Plays.', choices: [
      { key: 'tool-1', label: 'An instrument', kind: 'proficiency', count: 1, values: [typed('tool', 'lute', 'Lute'), typed('tool', 'flute', 'Flute')] },
    ] })).id);
    const first = await read();
    const take = (sheet: PcSheet, tool: 'lute' | 'flute', featureId?: string) => {
      const selections = [pick('tool-1', { key: `tool:${tool}`, label: tool === 'lute' ? 'Lute' : 'Flute' })];
      const keys = [...(featureId ? [] : [`${skilled.id}:feature:${skilled.id}`]), `${skilled.id}:training:choice.tool-1.tool:${tool}`];
      return save({ expectedRevision: sheet.revisions.build, build: sheet.build,
        acquire: [{ optionId: skilled.id, ...(featureId ? { featureId } : {}), selections, keys }] } as object, owner.token);
    };
    const taken = (await take(first, 'lute').expect(200)).body as PcSheet;
    expect(taken.build.training.tools).toEqual(['Lute']);

    // Removed straight from Features: no change plan, only the build without the feature.
    const removed = (await save({ expectedRevision: taken.revisions.build, build: withoutFeature(taken.build, 'Tuneful') }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.training.tools ?? []).toEqual([]);

    const again = (await take(removed, 'lute').expect(200)).body as PcSheet;
    const featureId = again.build.features[0].id;
    const changed = (await take(again, 'flute', featureId).expect(200)).body as PcSheet;
    expect(changed.build.training.tools).toEqual(['Flute']);

    await edit(skilled.id, { choices: [{ key: 'tool-1', label: 'An instrument', kind: 'proficiency', count: 1, values: [typed('tool', 'lute', 'Lute')] }] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${featureId}`, expected: { build: changed.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.tool-1' })]);
    expect(refreshed.build.features[0].choices).toEqual([]);
    expect((await read()).build.training.tools ?? []).toEqual([]);
  });

  test('removing the sole Drum proficiency also releases tool Expertise from a separate feature', async () => {
    const { save, read, create, detail, owner } = await setup();
    const practice = await detail((await create({ kind: 'feat', name: 'Practice', description: 'Practice.',
      metadata: { proficiencies: [fixed('tool', 'drum', 'Drum')] } })).id);
    const expert = await detail((await create({ kind: 'feat', name: 'Expert', description: 'Expert.', choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'drum', 'Drum')] },
    ] })).id);
    const first = await read();
    await save({ expectedRevision: 0, build: first.build, acquire: [
      { optionId: practice.id, keys: [`${practice.id}:feature:${practice.id}`, `${practice.id}:training:tool.drum`] },
    ] }, owner.token).expect(200);
    const one = await read();
    await save({ expectedRevision: one.revisions.build, build: one.build, acquire: [
      { optionId: expert.id, selections: [pick('expertise-1', { key: 'tool:drum', label: 'Drum' })],
        keys: [`${expert.id}:feature:${expert.id}`, `${expert.id}:training:choice.expertise-1.tool:drum`] },
    ] }, owner.token).expect(200);
    const both = await read();
    expect(both.build.toolExpertise).toEqual(['Drum']);
    await save({ expectedRevision: both.revisions.build, build: withoutFeature(both.build, 'Practice') }, owner.token).expect(200);
    const last = await read();
    expect(last.build.features.map(feature => feature.source.catalogId)).toEqual([expert.id]);
    expect(last.build.training.tools).toEqual([]);
    expect(last.build.toolExpertise).toBeUndefined();
  });

  test('02-R6: a tool Expertise answer the character cannot take is refused, whether the feature carries it or the request names only the Expertise line', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const sneak = await detail((await create({ kind: 'feat', name: 'Sneak', description: 'Picks locks.', choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'thieves-tools', "Thieves' Tools"), typed('skill', 'stealth', 'Stealth')] },
    ] })).id);
    const burglar = await detail((await create({ kind: 'feat', name: 'Burglar', description: 'Gets tools and Expertise.', metadata: { proficiencies: [fixed('tool', 'thieves-tools', "Thieves' Tools")] }, choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'thieves-tools', "Thieves' Tools")] },
    ] })).id);
    const first = await read();
    const before = await stored();
    const answer = [pick('expertise-1', { key: 'tool:thieves-tools', label: "Thieves' Tools" })];
    // The feature carries its own answer and the request sends no selections (AcquireOptionForm).
    const featureId = 'feature-sneak' as PcFeatureId;
    const source = { ...pcBuildOrigin(sneak) };
    delete source.choices;
    const carried: PcBuild = { ...first.build, features: [{ id: featureId, name: 'Sneak', category: 'feat', paragraphs: [], level: 1, acquiredAtLevel: 1, source, choices: answer }] };
    // The preview has no line for the pick, so the client ticks none.
    const carriedRefused = await save({ expectedRevision: 0, build: carried, acquire: [{ optionId: sneak.id, featureId, keys: [] }] }, owner.token).expect(400);
    expect(carriedRefused.body.details).toEqual([{ path: 'build.features.0.choices.0.selections.0.key', message: 'Choose a tool the character is proficient with.' }]);
    expect(await stored()).toEqual(before);
    // The tool line comes earlier in the plan, but the request ticks only the Expertise.
    const untickedRefused = await save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: burglar.id, selections: answer,
      keys: [`${burglar.id}:feature:${burglar.id}`, `${burglar.id}:training:choice.expertise-1.tool:thieves-tools`] }] }, owner.token).expect(400);
    expect(untickedRefused.body.details).toEqual([expect.objectContaining({ path: 'acquire.0.keys.1', message: 'Choose a tool the character is proficient with.' })]);
    expect(await stored()).toEqual(before);
    // Ticked with its tool line, the same answer is taken.
    const taken = (await save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: burglar.id, selections: answer,
      keys: [`${burglar.id}:feature:${burglar.id}`, `${burglar.id}:training:tool.thieves-tools`, `${burglar.id}:training:choice.expertise-1.tool:thieves-tools`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.toolExpertise).toEqual(["Thieves' Tools"]);
    // A resend keeps the accepted answer without judging it again.
    const resent = (await save({ expectedRevision: taken.revisions.build, build: taken.build }, owner.token).expect(200)).body as PcSheet;
    expect(resent.build.toolExpertise).toEqual(["Thieves' Tools"]);
    // A feature added in the build with an answer it cannot take, and no acquire request at all, is refused too.
    const changed: PcBuild = { ...resent.build, features: [...resent.build.features, { ...carried.features[0], choices: [pick('expertise-1', { key: 'skill:stealth', label: 'Stealth' })] }] };
    const unasked = await save({ expectedRevision: resent.revisions.build, build: changed }, owner.token).expect(400);
    expect(unasked.body.details).toEqual([expect.objectContaining({ message: 'Choose a skill the character is proficient in.' })]);
    expect((await stored())?.build.features).toHaveLength(1);
  });

  test('02-R7: a typed skill choice for Expertise in a proficient skill refuses an untrained pick and raises a trained one', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const scholar = await detail((await create({ kind: 'feat', name: 'Scholar', description: 'Studies.', choices: [
      { key: 'skill-1', label: 'A studied skill', kind: 'skill', count: 1, values: [typed('skill', 'arcana', 'Arcana', { eligibility: 'proficient', rank: 'expertise' })] },
    ] })).id);
    const first = await read();
    const selections = [pick('skill-1', { key: 'skill:arcana', label: 'Arcana' })];
    const keys = [`${scholar.id}:feature:${scholar.id}`, `${scholar.id}:skill:choice.skill-1.skill:arcana.expertise`];
    const before = await stored();
    await save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: scholar.id, selections, keys }] }, owner.token).expect(400);
    expect(await stored()).toEqual(before);
    const trained = (await save({ expectedRevision: 0, build: { ...first.build, skills: { arcana: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const raised = (await save({ expectedRevision: trained.revisions.build, build: trained.build, acquire: [{ optionId: scholar.id, selections, keys }] }, owner.token).expect(200)).body as PcSheet;
    expect(raised.build.skills.arcana?.rank).toBe('expertise');
  });

  test('02-R12: an origin\'s manual answer in its marks is judged like a selection: an unknown skill or a save named "wish" is refused', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const sage = await detail((await create({ kind: 'background', name: 'Hermit Sage', description: 'Reads.', choices: [
      { key: 'skill-other', label: 'A skill', kind: 'manual', text: 'One skill.', training: { kind: 'skill', count: 1 } },
      { key: 'save-other', label: 'A save', kind: 'manual', text: 'One save.', training: { kind: 'save', count: 1 } },
    ] })).id);
    const first = await read();
    const before = await stored();
    for (const mark of ['choice.skill-other.juggling', 'choice.save-other.wish']) {
      const refused = await save({ expectedRevision: 0, build: { ...first.build, background: { ...pcBuildOrigin(sage), applied: [mark] } } }, owner.token).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ path: 'build.background.applied' })]);
      expect(await stored()).toEqual(before);
    }
    await save({ expectedRevision: 0, build: { ...first.build, background: { ...pcBuildOrigin(sage), applied: ['choice.skill-other.history', 'choice.save-other.wisdom'] } } }, owner.token).expect(200);
  });
});

describe('training answers on save and refresh (02 fix round 2)', () => {
  const typed = (category: 'skill' | 'tool', key: string, label: string): PcCatalogValue => ({ value: `${category}:${key}`, label, category });
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  /** The lines a client ticks after its preview, for these answers. */
  const ticked = (option: PcCatalogOptionDetail, sheet: PcSheet, selections: PcFeatureChoice[], featureId?: PcFeatureId) =>
    resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections, ...(featureId ? { featureId } : {}) }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);

  test('02-R14: a feature\'s carried answer is judged whatever the request sends: none, or only another answer; nothing is stored', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const sneak = await detail((await create({ kind: 'feat', name: 'Sneak', description: 'Picks locks.', choices: [
      { key: 'expertise-1', label: 'Expertise', kind: 'expertise', count: 1, values: [typed('tool', 'thieves-tools', "Thieves' Tools")] },
      { key: 'skill-1', label: 'A skill', kind: 'skill', count: 1, values: [typed('skill', 'arcana', 'Arcana')] },
    ] })).id);
    const first = await read();
    const before = await stored();
    const featureId = 'feature-sneak' as PcFeatureId;
    const source = { ...pcBuildOrigin(sneak) };
    delete source.choices;
    const arcana = pick('skill-1', { key: 'skill:arcana', label: 'Arcana' });
    const carrying = (choices: PcFeatureChoice[]): PcBuild => ({ ...first.build,
      features: [{ id: featureId, name: 'Sneak', category: 'feat', paragraphs: [], level: 1, acquiredAtLevel: 1, source, choices }] });
    const carried = carrying([pick('expertise-1', { key: 'tool:thieves-tools', label: "Thieves' Tools" })]);
    const arcanaKeys = ticked(sneak, first, [arcana], featureId).filter(key => key.includes(':choice.'));
    expect(arcanaKeys).toHaveLength(1);
    for (const request of [{ selections: [], keys: [] }, { selections: [arcana], keys: arcanaKeys }]) {
      const refused = await save({ expectedRevision: 0, build: carried, acquire: [{ optionId: sneak.id, featureId, ...request }] }, owner.token).expect(400);
      expect(refused.body.details).toEqual([{ path: 'build.features.0.choices.0.selections.0.key', message: 'Choose a tool the character is proficient with.' }]);
      expect(await stored()).toEqual(before);
    }
    // The same request with a carried answer the character can take is saved.
    const taken = (await save({ expectedRevision: 0, build: carrying([arcana]), acquire: [{ optionId: sneak.id, featureId, selections: [], keys: arcanaKeys }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.skills.arcana?.rank).toBe('proficient');
    expect(taken.build.features[0].choices).toEqual([arcana]);
  });

  /** A feat whose plain skill choice gives History or Arcana. */
  const loreChoice = { key: 'skill-1', label: 'A lore skill', kind: 'skill' as const, count: 1, values: [{ value: 'history', label: 'History' }, { value: 'arcana', label: 'Arcana' }] };
  const history = [pick('skill-1', { key: 'history', label: 'History' })];
  const takeLore = async (save: (body: object, token?: string) => ReturnType<ReturnType<typeof createHttpAgent>['put']>, lore: PcCatalogOptionDetail, sheet: PcSheet, token: string) => {
    const keys = [`${lore.id}:feature:${lore.id}`, ...resolveAcquirePlan(lore, { build: sheet.build, entity: sheet.entity, characterLevel: 1, selections: history }).lines
      .filter(line => line.apply && !line.unticked).map(line => line.key)];
    return (await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: lore.id, selections: history, keys }] }, token).expect(200)).body as PcSheet;
  };

  test('02-R15: a refresh that removes a skill choice releases the History its answer gave', async () => {
    const { save, read, stored, create, detail, edit, command, owner } = await setup();
    const lore = await detail((await create({ kind: 'feat', name: 'Lore', description: 'Knows things.', choices: [loreChoice] })).id);
    const taken = await takeLore(save, lore, await read(), owner.token);
    expect(taken.build.skills.history?.rank).toBe('proficient');
    // The server records where the untyped pick went.
    expect((await stored())?.build.features[0].choices).toEqual([{ ...history[0], category: 'skill' }]);

    await edit(lore.id, { choices: [] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${taken.build.features[0].id}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([{ field: 'choices.skill-1', message: 'A choice no longer fits and was removed: History.' }]);
    expect(refreshed.build.features[0].choices).toEqual([]);
    expect((await read()).build.skills.history?.rank ?? 'none').toBe('none');
  });

  test('02-R15: History set by hand before the pick stays when a refresh removes the skill choice', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const lore = await detail((await create({ kind: 'feat', name: 'Lore', description: 'Knows things.', choices: [loreChoice] })).id);
    const blank = await read();
    const manual = (await save({ expectedRevision: 0, build: { ...blank.build, skills: { history: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    const taken = await takeLore(save, lore, manual, owner.token);
    expect(taken.build.features[0].choices).toEqual([{ ...history[0], category: 'skill' }]);

    await edit(lore.id, { choices: [] });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${taken.build.features[0].id}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([expect.objectContaining({ field: 'choices.skill-1' })]);
    expect((await read()).build.skills.history?.rank).toBe('proficient');
  });

  test('02-R16: a refresh keeps Lute of a two-instrument answer, releases and reports only the Flute the catalog dropped, and reopens one slot', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const instruments = (...values: PcCatalogValue[]) => [{ key: 'tool-2', label: 'Two instruments', kind: 'proficiency' as const, count: 2, values }];
    const lute = typed('tool', 'lute', 'Lute');
    const duet = await detail((await create({ kind: 'feat', name: 'Duet', description: 'Plays two.', choices: instruments(lute, typed('tool', 'flute', 'Flute')) })).id);
    const first = await read();
    const both = [pick('tool-2', { key: 'tool:lute', label: 'Lute' }, { key: 'tool:flute', label: 'Flute' })];
    const taken = (await save({ expectedRevision: 0, build: first.build,
      acquire: [{ optionId: duet.id, selections: both, keys: [`${duet.id}:feature:${duet.id}`, ...ticked(duet, first, both)] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.training.tools).toEqual(['Lute', 'Flute']);

    await edit(duet.id, { choices: instruments(lute, typed('tool', 'drum', 'Drum')) });
    const featureId = taken.build.features[0].id;
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: `feature:${featureId}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([{ field: 'choices.tool-2', message: 'Two instruments no longer fits and was removed: Flute.' }]);
    expect(refreshed.build.features[0].choices).toEqual([pick('tool-2', { key: 'tool:lute', label: 'Lute' })]);
    const after = await read();
    expect(after.build.training.tools).toEqual(['Lute']);

    // The freed slot takes Drum beside the kept Lute.
    const refilled = [pick('tool-2', { key: 'tool:lute', label: 'Lute' }, { key: 'tool:drum', label: 'Drum' })];
    const current = await detail(duet.id);
    const drum = ticked(current, after, refilled, featureId);
    expect(drum).toEqual([`${duet.id}:training:choice.tool-2.tool:drum`]);
    const again = (await save({ expectedRevision: after.revisions.build, build: after.build, acquire: [{ optionId: duet.id, featureId, selections: refilled, keys: drum }] }, owner.token).expect(200)).body as PcSheet;
    expect(again.build.training.tools).toEqual(['Lute', 'Drum']);
  });

  test('02-R17: a resend of the same background with its marks cleared keeps its grant mark; a genuine retake releases the old grant', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const minstrel = await detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
      metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
      choices: [{ key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('tool', 'flute', 'Flute'), eligibility: 'untrained' }] }],
    })).id);
    const first = await read();
    const linked = { ...first.build, background: pcBuildOrigin(minstrel) };
    const taken = (await save({ expectedRevision: 0, build: linked, acquire: [{ optionId: minstrel.id, keys: [`${minstrel.id}:training:tool.lute`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.build.training.tools).toEqual(['Lute']);
    expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);

    // Same link, every mark cleared, no answers or custom parts, unchanged scores in the patch: nothing is released.
    const resent = (await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, background: { ...taken.build.background!, applied: [] } },
      entity: { abilityScores: taken.entity.abilityScores } }, owner.token).expect(200)).body as PcSheet;
    expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
    expect(resent.build.training.tools).toEqual(['Lute']);
    // The option gave the Lute, so its substitute is still not asked.
    const reloaded = await read();
    expect(resolveAcquirePlan(minstrel, { build: reloaded.build, entity: reloaded.entity, characterLevel: 1,
      selections: [pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines.some(line => line.label === 'Flute')).toBe(false);

    // Choosing it again keeps its Lute (C15-2 c). A request that gives the Lute up too takes it anew; declining it leaves it out.
    const again = resolveChangePlan(reloaded, { kind: 'background', to: { name: minstrel.name, catalogId: minstrel.id } }, new Map([[minstrel.id, minstrel]]));
    expect([again.build, again.removes]).toEqual([reloaded.build, []]);
    const retake = { ...reloaded.build, background: { ...reloaded.build.background!, applied: [] }, training: { ...reloaded.build.training, tools: [] } };
    await save({ expectedRevision: reloaded.revisions.build, build: retake, entity: { abilityScores: reloaded.entity.abilityScores }, acquire: [{ optionId: minstrel.id, keys: [] }] }, owner.token).expect(200);
    const after = await read();
    expect(after.build.training.tools).toEqual([]);
    expect((await stored())?.build.background?.applied).toEqual(['prior.training:tool.lute', `declined.${minstrel.id}:training:tool.lute`]);
  });

  test('02-R18: the same resend with an unrelated score edit keeps the background\'s grant mark and its substitute closed', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const minstrel = await detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
      metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
      choices: [{ key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('tool', 'flute', 'Flute'), eligibility: 'untrained' }] }],
    })).id);
    const first = await read();
    const taken = (await save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(minstrel) },
      acquire: [{ optionId: minstrel.id, keys: [`${minstrel.id}:training:tool.lute`] }] }, owner.token).expect(200)).body as PcSheet;
    const { str } = taken.entity.abilityScores;
    // Minstrel gives no ability increase, so raising or lowering STR releases nothing it gave.
    for (const score of [str + 1, str]) {
      const current = await read();
      await save({ expectedRevision: current.revisions.build, build: { ...current.build, background: { ...current.build.background!, applied: [] } },
        entity: { abilityScores: { ...current.entity.abilityScores, str: score } } }, owner.token).expect(200);
      const reloaded = await read();
      expect(reloaded.entity.abilityScores.str).toBe(score);
      expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
      expect(reloaded.build.training.tools).toEqual(['Lute']);
      expect(resolveAcquirePlan(minstrel, { build: reloaded.build, entity: reloaded.entity, characterLevel: 1,
        selections: [pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines.some(line => line.label === 'Flute')).toBe(false);
    }
  });

  test('02-R18: taking a background anew that only increased a score releases that increase', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const athlete = await detail((await create({ kind: 'background', name: 'Athlete', description: 'Trains.', metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }] } })).id);
    const first = await read();
    const taken = (await save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(athlete) },
      acquire: [{ optionId: athlete.id, keys: [`${athlete.id}:abilityIncrease:fixed.str`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.entity.abilityScores.str).toBe(first.entity.abilityScores.str + 2);
    expect((await stored())?.build.background?.applied).toEqual(['fixed.str']);
    // The screens keep the increase when the background is chosen again (C15-2 c). This request gives it up.
    const retake = { ...taken.build, background: { ...taken.build.background!, applied: [] } };
    await save({ expectedRevision: taken.revisions.build, build: retake, entity: { abilityScores: first.entity.abilityScores }, acquire: [{ optionId: athlete.id, keys: [] }] }, owner.token).expect(200);
    expect((await read()).entity.abilityScores.str).toBe(first.entity.abilityScores.str);
    expect((await stored())?.build.background?.applied ?? []).toEqual([]);
  });

  test('02-R19: a save that releases only the background\'s increase keeps the grant mark of the Lute it still holds', async () => {
    const { save, read, stored, create, detail, owner } = await setup();
    const minstrel = await detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
      metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }], proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
      choices: [{ key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('tool', 'flute', 'Flute'), eligibility: 'untrained' }] }],
    })).id);
    const first = await read();
    const { str } = first.entity.abilityScores;
    const taken = (await save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(minstrel) },
      acquire: [{ optionId: minstrel.id, keys: [`${minstrel.id}:abilityIncrease:fixed.str`, `${minstrel.id}:training:tool.lute`] }] }, owner.token).expect(200)).body as PcSheet;
    expect(taken.entity.abilityScores.str).toBe(str + 2);
    expect([...(await stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'grant.lute=tool:lute']);

    // Marks cleared, STR back down, Lute still held: only the increase is released.
    await save({ expectedRevision: taken.revisions.build, build: { ...taken.build, background: { ...taken.build.background!, applied: [] } },
      entity: { abilityScores: { ...taken.entity.abilityScores, str } } }, owner.token).expect(200);
    const reloaded = await read();
    expect(reloaded.entity.abilityScores.str).toBe(str);
    expect((await stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
    expect(reloaded.build.training.tools).toEqual(['Lute']);
    const plan = resolveAcquirePlan(minstrel, { build: reloaded.build, entity: reloaded.entity, characterLevel: 1,
      selections: [pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines;
    expect(plan.some(line => line.label === 'Flute')).toBe(false);
    // The released increase is offered again.
    expect(plan.find(line => line.key === `${minstrel.id}:abilityIncrease:fixed.str`)?.alreadyPresent).toBeFalsy();
  });
});

describe('a partial background retake (Q39)', () => {
  const typed = (key: string, label: string): PcCatalogValue => ({ value: `tool:${key}`, label, category: 'tool' });
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  const [drum, horn] = [{ key: 'tool:drum', label: 'Drum' }, { key: 'tool:horn', label: 'Horn' }];
  /** Minstrel: +2 STR, a fixed Lute with a Flute substitute, and two instruments of the player's choice. */
  const minstrel = async ({ create, detail }: Awaited<ReturnType<typeof setup>>) => detail((await create({ kind: 'background', name: 'Minstrel', description: 'Plays.',
    metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }], proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
    choices: [
      { key: 'lute-substitute', label: 'Another instrument', kind: 'proficiency', count: 1, substituteFor: 'lute', values: [{ ...typed('flute', 'Flute'), eligibility: 'untrained' }] },
      { key: 'instruments', label: 'Two instruments', kind: 'proficiency', count: 2, values: [typed('drum', 'Drum'), typed('horn', 'Horn'), typed('viol', 'Viol')] },
    ],
  })).id);
  /** The background taken with every line: STR, Lute, and Drum and Horn. */
  const taken = async (made: Awaited<ReturnType<typeof setup>>, option: PcCatalogOptionDetail) => {
    const first = await made.read();
    const both = [pick('instruments', drum, horn)];
    const sheet = (await made.save({ expectedRevision: 0, build: { ...first.build, background: pcBuildOrigin(option) }, acquire: [{ optionId: option.id, selections: both,
      keys: [`${option.id}:abilityIncrease:fixed.str`, `${option.id}:training:tool.lute`, `${option.id}:training:choice.instruments.tool:drum`, `${option.id}:training:choice.instruments.tool:horn`] }] }, made.owner.token).expect(200)).body as PcSheet;
    expect(sheet.build.training.tools).toEqual(['Lute', 'Drum', 'Horn']);
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'grant.lute=tool:lute']);
    return { str: first.entity.abilityScores.str, sheet };
  };
  /** A save of the same background with its marks and answers cleared: the scores and tools it keeps. */
  const cleared = (made: Awaited<ReturnType<typeof setup>>, sheet: PcSheet, tools: string[], str = sheet.entity.abilityScores.str) => made.save({
    expectedRevision: sheet.revisions.build,
    build: { ...sheet.build, background: { ...sheet.build.background!, applied: [], choices: [] }, training: { ...sheet.build.training, tools } },
    entity: { abilityScores: { ...sheet.entity.abilityScores, str } },
  }, made.owner.token).expect(200);
  const clear = async (made: Awaited<ReturnType<typeof setup>>, option: PcCatalogOptionDetail) => {
    const sheet = await made.read();
    const removal = resolveChangePlan(sheet, { kind: 'background' }, new Map([[option.id, option]]));
    await made.save({ expectedRevision: sheet.revisions.build, build: removal.build, entity: removal.entity }, made.owner.token).expect(200);
    return made.read();
  };

  test('02-R19 sequence 1: a released Lute is declined; resends keep that, and a Lute set by hand later stays when the background goes', async () => {
    const made = await setup();
    const option = await minstrel(made);
    const { sheet } = await taken(made, option);
    // Scores unchanged, Lute given up: the increase and both picks stay, the Lute is declined.
    await cleared(made, sheet, ['Drum', 'Horn']);
    const released = await made.read();
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual([`declined.${option.id}:training:tool.lute`, 'fixed.str', 'prior.training:tool.lute']);
    expect(released.build.background?.choices).toEqual([pick('instruments', drum, horn)]);
    expect(released.build.training.tools).toEqual(['Drum', 'Horn']);
    const plan = resolveAcquirePlan(option, { build: released.build, entity: released.entity, characterLevel: 1, selections: released.build.background?.choices ?? [] }).lines;
    expect(plan.find(line => line.key === `${option.id}:training:tool.lute`)?.alreadyPresent).toBeFalsy();

    // An unchanged resend and another cleared-marks resend change nothing.
    await made.save({ expectedRevision: released.revisions.build, build: released.build }, made.owner.token).expect(200);
    await cleared(made, await made.read(), ['Drum', 'Horn']);
    const resent = await made.read();
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual([`declined.${option.id}:training:tool.lute`, 'fixed.str', 'prior.training:tool.lute']);
    expect(resent.build.background?.choices).toEqual([pick('instruments', drum, horn)]);

    // Lute by hand, then a reload and the background cleared: the Lute stays, the background's picks go.
    await made.save({ expectedRevision: resent.revisions.build, build: { ...resent.build, training: { ...resent.build.training, tools: ['Drum', 'Horn', 'Lute'] } } }, made.owner.token).expect(200);
    expect((await made.read()).build.training.tools).toEqual(['Drum', 'Horn', 'Lute']);
    const after = await clear(made, option);
    expect(after.build.background).toBeUndefined();
    expect(after.build.training.tools).toEqual(['Lute']);
  });

  test('02-R19 sequence 2: releasing STR and Drum reopens only the Drum pick; Lute keeps its grant and Horn its answer, and a Drum set by hand later stays', async () => {
    const made = await setup();
    const option = await minstrel(made);
    const { str, sheet } = await taken(made, option);
    await cleared(made, sheet, ['Lute', 'Horn'], str);
    const released = await made.read();
    expect(released.entity.abilityScores.str).toBe(str);
    expect((await made.stored())?.build.background?.applied).toEqual(['grant.lute=tool:lute']);
    expect(released.build.background?.choices).toEqual([pick('instruments', horn)]);
    expect(released.build.training.tools).toEqual(['Lute', 'Horn']);
    // One slot is open again, and the substitute stays closed.
    const plan = resolveAcquirePlan(option, { build: released.build, entity: released.entity, characterLevel: 1,
      selections: [pick('instruments', horn, drum), pick('lute-substitute', { key: 'tool:flute', label: 'Flute' })] }).lines;
    expect(plan.filter(line => line.apply && !line.alreadyPresent).map(line => line.key))
      .toEqual([`${option.id}:abilityIncrease:fixed.str`, `${option.id}:training:choice.instruments.tool:drum`]);

    await made.save({ expectedRevision: released.revisions.build, build: { ...released.build, training: { ...released.build.training, tools: ['Lute', 'Horn', 'Drum'] } } }, made.owner.token).expect(200);
    const manual = await made.read();
    expect(manual.build.training.tools).toEqual(['Lute', 'Horn', 'Drum']);
    expect(manual.build.background?.choices).toEqual([pick('instruments', horn)]);
    const after = await clear(made, option);
    expect(after.build.training.tools).toEqual(['Drum']);
  });

  test('02-R19: training released from a background and acquired again is the background\'s again and goes with it', async () => {
    const made = await setup();
    const option = await minstrel(made);
    const { sheet } = await taken(made, option);
    await cleared(made, sheet, ['Horn']);
    const released = await made.read();
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual([`declined.${option.id}:training:tool.lute`, 'fixed.str', 'prior.training:tool.lute']);
    expect(released.build.background?.choices).toEqual([pick('instruments', horn)]);

    const again = [pick('instruments', horn, drum)];
    await made.save({ expectedRevision: released.revisions.build, build: released.build, acquire: [{ optionId: option.id, selections: again,
      keys: [`${option.id}:training:tool.lute`, `${option.id}:training:choice.instruments.tool:drum`] }] }, made.owner.token).expect(200);
    const reacquired = await made.read();
    expect(reacquired.build.training.tools).toEqual(['Horn', 'Lute', 'Drum']);
    expect([...(await made.stored())?.build.background?.applied ?? []].sort()).toEqual(['fixed.str', 'grant.lute=tool:lute']);
    expect(reacquired.build.background?.choices).toEqual(again);
    expect((await clear(made, option)).build.training.tools).toEqual([]);
  });
});

describe('a partial background retake judges each contribution (Q39, 02-R20–R22)', () => {
  const pick = (key: string, ...values: { key: string; label: string }[]): PcFeatureChoice => ({ key, selections: values });
  const [drum, arcana] = [{ key: 'tool:drum', label: 'Drum' }, { key: 'skill:arcana', label: 'Arcana' }];
  const note = 'choice.story.Raised by bards';
  type Made = Awaited<ReturnType<typeof setup>>;
  /** Busker: +2 STR, a fixed Lute, one typed instrument, a Drum or Arcana pick at Expertise, and a free note. */
  const busker = async ({ create, detail }: Made) => detail((await create({ kind: 'background', name: 'Busker', description: 'Plays for coin.',
    metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }], proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'lute' }] },
    choices: [
      { key: 'other', label: 'One instrument', kind: 'manual', text: 'Any instrument.', training: { kind: 'tool', count: 1 } },
      { key: 'expert', label: 'A craft at Expertise', kind: 'proficiency', count: 1, values: [
        { value: 'tool:drum', label: 'Drum', category: 'tool', rank: 'expertise' }, { value: 'skill:arcana', label: 'Arcana', category: 'skill', rank: 'expertise' },
      ] },
      { key: 'story', label: 'Your story', kind: 'manual', text: 'Where you learned.' },
    ],
  })).id);
  /** A second source of Arcana and Drum. */
  const loreborn = async ({ create, detail }: Made) => detail((await create({ kind: 'species', name: 'Loreborn', description: 'Remembers.',
    metadata: { proficiencies: [{ kind: 'skill', value: 'arcana', label: 'Arcana' }, { kind: 'tool', value: 'drum', label: 'Drum' }] } })).id);
  const acquire = async (made: Made, option: PcCatalogOptionDetail, sheet: PcSheet, build: PcBuild, selections: PcFeatureChoice[] = []) => {
    const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, selections }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, selections, keys }] }, made.owner.token).expect(200);
    return made.read();
  };
  /** The background taken with STR, Lute, the note, and either the typed instrument or the `expert` pick. */
  const take = (made: Made, option: PcCatalogOptionDetail, sheet: PcSheet, { typed, expert }: { typed?: string; expert?: { key: string; label: string } }) =>
    acquire(made, option, sheet, { ...sheet.build, background: { ...pcBuildOrigin(option), applied: [note, ...typed ? [`choice.other.${typed}`] : []] } },
      expert ? [pick('expert', expert)] : []);
  /** The same background sent with its marks, answers and tool Expertise cleared, scores unchanged: what it keeps. */
  const cleared = async (made: Made, sheet: PcSheet, kept: Partial<PcBuild>) => {
    const build: PcBuild = { ...sheet.build, background: { ...sheet.build.background!, applied: [], choices: [] }, ...kept };
    if (!('toolExpertise' in kept)) delete build.toolExpertise;
    await made.save({ expectedRevision: sheet.revisions.build, build, entity: { abilityScores: sheet.entity.abilityScores } }, made.owner.token).expect(200);
    return made.read();
  };
  const edit = async (made: Made, sheet: PcSheet, patch: Partial<PcBuild>) => {
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, ...patch } }, made.owner.token).expect(200);
    return made.read();
  };
  const clear = async (made: Made, ref: 'background' | 'species', ...options: PcCatalogOptionDetail[]) => {
    const sheet = await made.read();
    const removal = resolveChangePlan(sheet, { kind: ref }, new Map(options.map(option => [option.id, option])));
    await made.save({ expectedRevision: sheet.revisions.build, build: removal.build, entity: removal.entity }, made.owner.token).expect(200);
    return made.read();
  };
  const marks = async (made: Made) => [...(await made.stored())?.build.background?.applied ?? []].sort();
  const tools = (sheet: PcSheet) => [...sheet.build.training.tools].sort();
  const expertOpen = (option: PcCatalogOptionDetail, sheet: PcSheet) => resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 1 })
    .lines.some(line => line.key === `${option.id}:training:choice.expert` && line.unticked === 'choice');

  test('a background that shared Lute can relinquish it after the first owner leaves, without claiming a later manual Lute', async () => {
    const made = await setup();
    const first = await made.detail((await made.create({ kind: 'species', name: 'Songbird', description: 'Plays.',
      metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute', grantId: 'instrument' }] } })).id);
    const option = await busker(made);
    const blank = await made.read();
    const trained = await acquire(made, first, blank, { ...blank.build, species: pcBuildOrigin(first) });
    const both = await take(made, option, trained, { expert: drum });
    expect(tools(both)).toEqual(['Drum', 'Lute']);
    expect(await marks(made)).toContain('share.lute=tool:lute');
    const last = await clear(made, 'species', first, option);
    expect(tools(last)).toEqual(['Drum', 'Lute']);

    const released = await cleared(made, last, { training: { ...last.build.training, tools: ['Drum'] }, toolExpertise: ['Drum'] });
    expect(await marks(made)).toEqual([note, `declined.${option.id}:training:tool.lute`, 'fixed.str', 'own.training:choice.expert.tool:drum.expertise', 'prior.training:tool.lute']);
    expect(released.build.background?.choices).toEqual(both.build.background?.choices);
    expect(released.build.toolExpertise).toEqual(['Drum']);
    expect(tools(released)).toEqual(['Drum']);
    const manual = await edit(made, released, { training: { ...released.build.training, tools: ['Drum', 'Lute'] } });
    expect(tools(manual)).toEqual(['Drum', 'Lute']);
    const after = await clear(made, 'background', option);
    expect(tools(after)).toEqual(['Lute']);
    expect(after.build.toolExpertise).toBeUndefined();
    expect(after.entity.abilityScores).toEqual(blank.entity.abilityScores);
  });

  test('02-R20: a released typed instrument leaves its answer mark and reopens it, the note stays, and a Drum set by hand later stays', async () => {
    const made = await setup();
    const option = await busker(made);
    const taken = await take(made, option, await made.read(), { typed: 'Drum' });
    expect(tools(taken)).toEqual(['Drum', 'Lute']);
    expect(await marks(made)).toEqual(['choice.other.Drum', note, 'fixed.str', 'grant.lute=tool:lute']);

    const released = await cleared(made, taken, { training: { ...taken.build.training, tools: ['Lute'] } });
    expect(tools(released)).toEqual(['Lute']);
    // No answer and no decline: the typed choice is open again, and the note and the retained grants stay.
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    // Unchanged and cleared-marks resends change nothing.
    await made.save({ expectedRevision: released.revisions.build, build: released.build }, made.owner.token).expect(200);
    const resent = await cleared(made, await made.read(), {});
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);

    const manual = await edit(made, resent, { training: { ...resent.build.training, tools: ['Lute', 'Drum'] } });
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    expect(manual.build.background?.applied ?? []).not.toContain('choice.other.Drum');
    expect(tools(await clear(made, 'background', option))).toEqual(['Drum']);
  });

  test('02-R21: with Drum held before, giving up only the Drum Expertise reopens the pick, and Expertise restored by hand survives removal', async () => {
    const made = await setup();
    const option = await busker(made);
    const blank = await made.read();
    const own = await edit(made, blank, { training: { ...blank.build.training, tools: ['Drum'] } });
    const taken = await take(made, option, own, { expert: drum });
    expect(taken.build.toolExpertise).toEqual(['Drum']);
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute',
      'own.training:choice.expert.tool:drum.expertise', 'prior.training:choice.expert.tool:drum']);

    const released = await cleared(made, taken, {});
    expect(tools(released)).toEqual(['Drum', 'Lute']);
    expect(released.build.toolExpertise).toBeUndefined();
    expect(released.build.background?.choices).toEqual([]);
    // The Drum is the character's own: no decline, no claim.
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute']);
    expect(expertOpen(option, released)).toBe(true);

    const manual = await edit(made, released, { toolExpertise: ['Drum'] });
    expect(manual.build.toolExpertise).toEqual(['Drum']);
    const after = await clear(made, 'background', option);
    expect(tools(after)).toEqual(['Drum']);
    expect(after.build.toolExpertise).toEqual(['Drum']);
  });

  test('02-R21: a Drum the pick gave, kept without its Expertise, stays the background\'s claim and goes with it', async () => {
    const made = await setup();
    const option = await busker(made);
    const taken = await take(made, option, await made.read(), { expert: drum });
    expect(tools(taken)).toEqual(['Drum', 'Lute']);
    const released = await cleared(made, taken, {});
    expect(released.build.background?.choices).toEqual([]);
    expect(await marks(made)).toEqual([note, 'claim.tool:drum', 'fixed.str', 'grant.lute=tool:lute']);
    expect(expertOpen(option, released)).toBe(true);
    expect(tools(await clear(made, 'background', option))).toEqual([]);
  });

  test('02-R22: an Arcana the pick gave, kept at proficient, is released with the background; held before, it stays', async () => {
    for (const before of [false, true]) {
      const made = await setup();
      const option = await busker(made);
      const blank = await made.read();
      const start = before ? await edit(made, blank, { skills: { arcana: { rank: 'proficient' } } }) : blank;
      const taken = await take(made, option, start, { expert: arcana });
      expect(taken.build.skills.arcana?.rank).toBe('expertise');

      const released = await cleared(made, taken, { skills: { ...taken.build.skills, arcana: { rank: 'proficient' } } });
      expect(released.build.skills.arcana?.rank).toBe('proficient');
      expect(released.build.background?.choices).toEqual([]);
      expect(await marks(made)).toEqual([note, ...before ? [] : ['claim.skill:arcana'], 'fixed.str', 'grant.lute=tool:lute']);
      expect(expertOpen(option, released)).toBe(true);
      // An unchanged resend keeps the claim.
      await made.save({ expectedRevision: released.revisions.build, build: released.build }, made.owner.token).expect(200);
      expect(await marks(made)).toEqual([note, ...before ? [] : ['claim.skill:arcana'], 'fixed.str', 'grant.lute=tool:lute']);

      const after = await clear(made, 'background', option);
      expect(after.build.skills.arcana?.rank ?? 'none').toBe(before ? 'proficient' : 'none');
    }
  });

  test('02-R22: a second source keeps the Arcana and Drum the background still claims; each goes with its last owner', async () => {
    const made = await setup();
    const [option, species] = [await busker(made), await loreborn(made)];
    const arcaneTaken = await take(made, option, await made.read(), { expert: arcana });
    const released = await cleared(made, arcaneTaken, { skills: { ...arcaneTaken.build.skills, arcana: { rank: 'proficient' } } });
    expect(await marks(made)).toEqual([note, 'claim.skill:arcana', 'fixed.str', 'grant.lute=tool:lute']);
    // Loreborn adds Drum and finds Arcana claimed by the background: both are its own too.
    const both = await acquire(made, species, released, { ...released.build, species: pcBuildOrigin(species) });
    expect(both.build.species?.applied).toEqual(['own.training:tool.drum', 'own.skill:arcana']);
    expect(tools(both)).toEqual(['Drum', 'Lute']);

    const withoutBackground = await clear(made, 'background', option, species);
    expect(withoutBackground.build.skills.arcana?.rank).toBe('proficient');
    expect(tools(withoutBackground)).toEqual(['Drum']);
    const withoutSpecies = await clear(made, 'species', species);
    expect(withoutSpecies.build.skills.arcana?.rank ?? 'none').toBe('none');
    expect(tools(withoutSpecies)).toEqual([]);
  });

  test('02-R22: the pick taken anew owns its Arcana again, without the claim, and goes with the background', async () => {
    const made = await setup();
    const option = await busker(made);
    const taken = await take(made, option, await made.read(), { expert: arcana });
    const released = await cleared(made, taken, { skills: { ...taken.build.skills, arcana: { rank: 'proficient' } } });
    expect(await marks(made)).toContain('claim.skill:arcana');

    const again = await acquire(made, option, released, released.build, [pick('expert', arcana)]);
    expect(again.build.skills.arcana?.rank).toBe('expertise');
    expect(again.build.background?.choices).toEqual([pick('expert', arcana)]);
    expect(await marks(made)).toEqual([note, 'fixed.str', 'grant.lute=tool:lute', 'own.skill:choice.expert.skill:arcana.expertise']);
    expect((await clear(made, 'background', option)).build.skills.arcana?.rank ?? 'none').toBe('none');
  });
});

// 09-R2: a feature's typed training fallback of two tools, saved the way the client sends it (one selection per real value under
// its own stable key, every new value as a training line), applied by the real server and read back after a reload.
describe('a feature\'s typed training answer through the real save (09-R2)', () => {
  const field = async () => {
    const world = await setup();
    const kit = await world.detail((await world.create({
      kind: 'feat', name: 'Field Kit', description: 'Two tools.',
      choices: [
        { key: 'tools', label: 'Field tools', kind: 'manual', text: 'Name two tools.', training: { kind: 'tool', count: 2 } },
        { key: 'motto', label: 'Motto', kind: 'manual', text: 'Your motto.' },
      ],
    })).id);
    const pick = (...values: [string, string][]): PcFeatureChoice => ({ key: 'tools', selections: values.map(([key, label]) => ({ key, label })) });
    const keysOf = (build: PcBuild, entity: PcSheet['entity'], selections: PcFeatureChoice[], featureId?: PcFeatureId) =>
      resolveAcquirePlan(kit, { build, entity, characterLevel: 1, selections, ...(featureId ? { featureId } : {}) }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    /** The first save: the feature itself with its answers. */
    const add = async (selections: PcFeatureChoice[]) => {
      const first = await world.read();
      const keys = keysOf({ ...first.build, features: [] }, first.entity, selections);
      return world.save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{ optionId: kit.id, selections, keys }] }, world.owner.token);
    };
    /** Edit choices / Edit feature: the build with the new answers and the acquire request `trainingAcquire` makes: only the new picks' lines. */
    const edit = async (selections: PcFeatureChoice[], kept: string[]) => {
      const sheet = await world.read();
      const feature = sheet.build.features[0];
      const keys = keysOf(sheet.build, sheet.entity, selections, feature.id).filter(key => !kept.some(value => key.endsWith(`.${value}`)));
      const build = { ...sheet.build, features: [{ ...feature, choices: selections }] };
      return world.save({ expectedRevision: sheet.revisions.build, build, acquire: keys.length === 0 ? [] : [{ optionId: kit.id, featureId: feature.id, selections, keys }] }, world.owner.token);
    };
    return { ...world, kit, pick, add, edit };
  };

  test('Horn and Viol typed on a new feature are two selections with their own keys, both applied and kept after a reload; the old shared key is refused', async () => {
    const { add, pick, read, kit, owner, save } = await field();
    const first = await read();
    const refused = await save({ expectedRevision: first.revisions.build, build: first.build, acquire: [{
      optionId: kit.id, selections: [{ key: 'tools', selections: [{ key: 'manual', label: 'Horn' }, { key: 'manual', label: 'Viol' }] }],
      keys: [`${kit.id}:feature:${kit.id}`],
    }] }, owner.token);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toMatch(/repeated/);

    await add([pick(['horn', 'Horn'], ['viol', 'Viol'])]).then(response => expect(response.status).toBe(200));
    const saved = await read();
    expect(saved.build.training.tools).toEqual(['Horn', 'Viol']);
    expect(saved.build.features[0].choices).toEqual([pick(['horn', 'Horn'], ['viol', 'Viol'])]);
  });

  test('Edit choices with Horn kept and Viol replacing Lute applies Viol and releases Lute; only-Viol releases Horn too; a changed note alone acquires nothing', async () => {
    const { add, edit, pick, read } = await field();
    expect((await add([pick(['horn', 'Horn'], ['lute', 'Lute'])])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['Horn', 'Lute']);

    expect((await edit([pick(['horn', 'Horn'], ['viol', 'Viol'])], ['horn'])).status).toBe(200);
    const swapped = await read();
    expect(swapped.build.training.tools).toEqual(['Horn', 'Viol']);
    expect(swapped.build.features[0].choices).toEqual([pick(['horn', 'Horn'], ['viol', 'Viol'])]);

    expect((await edit([pick(['viol', 'Viol'])], ['viol'])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['Viol']);

    const withNote: PcFeatureChoice[] = [pick(['viol', 'Viol']), { key: 'motto', selections: [{ key: 'manual', label: 'Steady' }] }];
    expect((await edit(withNote, ['viol'])).status).toBe(200);
    const noted = await read();
    expect(noted.build.training.tools).toEqual(['Viol']);
    expect(noted.build.features[0].choices).toEqual(withNote);
  });

  test('09-R8: Hebrew, mixed-script and long common-prefix names each save under their own bounded key, reload, are replaced and are removed', async () => {
    const { add, edit, pick, read, save, owner } = await field();
    const prefix = 'Ensemble '.repeat(30);
    const keyOf = (name: string) => pcTrainingKey(name);
    const hebrew = pick([keyOf('חליל'), 'חליל'], [keyOf('תוף'), 'תוף']);
    expect(hebrew.selections.map(entry => entry.key)).toEqual(['חליל', 'תוף']);
    expect((await add([hebrew])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['חליל', 'תוף']);
    expect((await read()).build.features[0].choices).toEqual([hebrew]);

    // Replace one with a mixed-script name, then the pair with two long names that share a long prefix.
    const mixed = pick([keyOf('חליל'), 'חליל'], [keyOf('Horn חליל'), 'Horn חליל']);
    expect((await edit([mixed], ['חליל'])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['חליל', 'Horn חליל']);

    const long = pick([keyOf(`${prefix}one`), `${prefix}one`], [keyOf(`${prefix}two`), `${prefix}two`]);
    expect(new Set(long.selections.map(entry => entry.key)).size).toBe(2);
    expect(long.selections.every(entry => entry.key.length <= 64)).toBe(true);
    expect((await edit([long], [])).status).toBe(200);
    const reloaded = await read();
    expect(reloaded.build.training.tools).toEqual([`${prefix}one`, `${prefix}two`]);
    expect(reloaded.build.features[0].choices).toEqual([long]);

    // The same names again change nothing, and ordinary Horn/horn/Viol still work beside them.
    expect((await edit([long], long.selections.map(entry => entry.key))).status).toBe(200);
    expect((await edit([pick(['horn', 'Horn'], ['viol', 'Viol'])], [])).status).toBe(200);
    expect((await read()).build.training.tools).toEqual(['Horn', 'Viol']);

    // Names without letters or numbers, and a long name ending in digits, each keep a hash key through save, reload, replacement and removal.
    const odd = ['🎵', '🎹'];
    const oddPick = pick([keyOf(odd[0]), odd[0]], [keyOf(odd[1]), odd[1]]);
    expect(oddPick.selections.every(entry => /^#[0-9a-z]{11}$/.test(entry.key))).toBe(true);
    expect((await edit([oddPick], [])).status).toBe(200);
    expect((await read()).build.features[0].choices).toEqual([oddPick]);
    expect((await read()).build.training.tools).toEqual(expect.arrayContaining(odd));
    const digits = `${'a'.repeat(200)}32531`;
    const swapped = pick([keyOf('!!!'), '!!!'], [keyOf(digits), digits]);
    expect((await edit([swapped], oddPick.selections.map(entry => entry.key))).status).toBe(200);
    expect((await read()).build.features[0].choices).toEqual([swapped]);
    expect((await read()).build.training.tools).toEqual(expect.arrayContaining(['!!!', digits]));
    expect((await read()).build.training.tools).not.toContain('🎵');

    // Removing the feature releases what its answer gave.
    expect((await edit([hebrew], [])).status).toBe(200);
    const sheet = await read();
    expect(sheet.build.training.tools).toEqual(['חליל', 'תוף']);
    expect((await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [] } }, owner.token)).status).toBe(200);
    expect((await read()).build.training.tools).toEqual([]);
  });

  test('a value that is no destination value, or three tools for two places, is refused and nothing is stored', async () => {
    const { add, pick, stored } = await field();
    const before = await stored();
    expect((await add([pick(['horn', 'Horn'], ['viol', 'Viol'], ['lute', 'Lute'])])).status).toBe(400);
    expect(await stored()).toEqual(before);
  });
});

describe('a value typed by hand that a later record also gives (C13d)', () => {
  type Made = Awaited<ReturnType<typeof setup>>;
  const MEDIUM: PcCatalogProficiency = { kind: 'armor', value: 'medium', label: 'Medium' };
  const HEAVY: PcCatalogProficiency = { kind: 'armor', value: 'heavy', label: 'Heavy' };
  const armor = (sheet: PcSheet) => sheet.build.training.armor;
  const marksOf = async (made: Made, name: string) =>
    (await made.stored())?.build.features.find(feature => feature.name === name)?.source.applied ?? [];
  const giving = (made: Made, name: string, ...proficiencies: PcCatalogProficiency[]) =>
    made.create({ kind: 'feat', name, description: `${name}.`, metadata: { proficiencies } });
  const reissue = (made: Made, optionId: number, ...proficiencies: PcCatalogProficiency[]) => made.edit(optionId, { metadata: { proficiencies } });
  /** The feat with every line its preview ticks. */
  const take = async (made: Made, optionId: number) => {
    const [option, sheet] = [await made.detail(optionId), await made.read()];
    const keys = resolveAcquirePlan(option, { build: sheet.build, entity: sheet.entity, characterLevel: 1 }).lines
      .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId, keys }] }, made.owner.token).expect(200);
  };
  const type = async (made: Made, change: (build: PcBuild) => Partial<PcBuild>) => {
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, ...change(sheet.build) } }, made.owner.token).expect(200);
  };
  const typeArmor = (made: Made, ...values: string[]) =>
    type(made, build => ({ training: { ...build.training, armor: [...build.training.armor, ...values] } }));
  /** Update in Features, with the added lines the player ticks. */
  const update = async (made: Made, optionId: number, ...ticked: string[]) => {
    const sheet = await made.read();
    const feature = sheet.build.features.find(entry => entry.source.catalogId === optionId)!;
    await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: sheet.revisions.build },
      ...(ticked.length ? { keys: ticked.map(key => `${optionId}:${key}`) } : {}) }).expect(200);
  };
  const remove = async (made: Made, name: string) => {
    await type(made, build => ({ features: build.features.filter(feature => feature.name !== name) }));
    return made.read();
  };

  test.each([['Update, then removal', true], ['removal without Update', false]])('Medium armor typed before the record gave it stays: %s', async (_, updated) => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled');
    await take(made, id);
    await typeArmor(made, 'Medium');
    await reissue(made, id, MEDIUM);
    if (updated) await update(made, id);
    expect(armor(await remove(made, 'Drilled'))).toEqual(['Medium']);
  });

  test.each([['with', true], ['without', false]])('Undo of the level that gave the feature keeps the typed Medium armor, %s Update', async (_, updated) => {
    const made = await setup();
    const drill = await made.create({ kind: 'classFeature', name: 'Drill', description: 'Drill.', level: 2 });
    const vanguard = await made.create({ kind: 'class', name: 'Vanguard', description: 'Leads.', metadata: { hitDie: { count: 1, faces: 10 } },
      references: [{ relation: 'progression', optionId: drill.id, level: 2 }] });
    await made.save(made.levelTo(await made.read(), await made.detail(vanguard.id), 2)).expect(200);
    await typeArmor(made, 'Medium');
    await reissue(made, drill.id, MEDIUM);
    if (updated) await update(made, drill.id);
    const sheet = await made.read();
    const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 },
      new Map([[drill.id, await made.detail(drill.id)], [vanguard.id, await made.detail(vanguard.id)]]));
    expect(undo.build.features).toEqual([]);
    expect(undo.build.training.armor).toEqual(['Medium']);
    expect(undo.removes.filter(row => row.what === 'training')).toEqual([]);
    await made.save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    expect(armor(await made.read())).toEqual(['Medium']);
  });

  describe('a feature Update adds to its class', () => {
    /** A level 2 class whose later record grants a feature that gives Medium armor, added with Update after `before`. */
    const drilled = async (made: Made, before: () => Promise<unknown>) => {
      const vanguard = await made.create({ kind: 'class', name: 'Vanguard', description: 'Leads.', metadata: { hitDie: { count: 1, faces: 10 } } });
      await made.save(made.levelTo(await made.read(), await made.detail(vanguard.id), 2)).expect(200);
      await before();
      const drill = await made.create({ kind: 'classFeature', name: 'Drill', description: 'Drill.', level: 2, metadata: { proficiencies: [MEDIUM] } });
      await made.edit(vanguard.id, { references: [{ relation: 'progression', optionId: drill.id, level: 2 }] });
      const sheet = await made.read();
      await made.command({ kind: 'refreshOrigin', originRef: `class:${sheet.build.classes[0].id}`, expected: { build: sheet.revisions.build },
        keys: [`${vanguard.id}:feature:${drill.id}`] }).expect(200);
      expect((await made.read()).build.features.map(feature => feature.name)).toContain('Drill');
      return { drill, vanguard };
    };

    test('leaves typed Medium armor in place when it is removed', async () => {
      const made = await setup();
      await drilled(made, () => typeArmor(made, 'Medium'));
      expect(await marksOf(made, 'Drill')).toContain('prior.training:armor.medium');
      expect(armor(await remove(made, 'Drill'))).toEqual(['Medium']);
    });

    test('leaves Medium armor typed after Update in place when it is removed', async () => {
      const made = await setup();
      await drilled(made, async () => {});
      await typeArmor(made, 'Medium');
      expect(armor(await remove(made, 'Drill'))).toEqual(['Medium']);
    });

    test('leaves typed Medium armor in place when its level is undone', async () => {
      const made = await setup();
      const { drill, vanguard } = await drilled(made, () => typeArmor(made, 'Medium'));
      const sheet = await made.read();
      const undo = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 },
        new Map([[drill.id, await made.detail(drill.id)], [vanguard.id, await made.detail(vanguard.id)]]));
      expect(undo.build.features).toEqual([]);
      await made.save({ expectedRevision: sheet.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
      expect(armor(await made.read())).toEqual(['Medium']);
    });

    test('shares Medium armor another feature gave, which goes with the last of them', async () => {
      const made = await setup();
      const { drill } = await drilled(made, async () => take(made, (await giving(made, 'Trained', MEDIUM)).id));
      await made.edit(drill.id, { description: 'Reworded.' });
      expect(armor(await remove(made, 'Trained'))).toEqual(['Medium']);
      expect(armor(await remove(made, 'Drill'))).toEqual([]);
    });
  });

  test('Medium armor the player ticked at Update goes with the feature, also after the record changes again', async () => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled', HEAVY);
    await take(made, id);
    await reissue(made, id, HEAVY, MEDIUM);
    await update(made, id, 'training:armor.medium');
    expect(armor(await made.read())).toEqual(['Heavy', 'Medium']);
    expect(await marksOf(made, 'Drilled')).toEqual(['own.training:armor.heavy', 'own.training:armor.medium']);
    await made.edit(id, { description: 'Reworded.' });
    expect(armor(await remove(made, 'Drilled'))).toEqual([]);
  });

  test('Medium armor left out at Update and typed afterwards stays', async () => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled');
    await take(made, id);
    await reissue(made, id, MEDIUM);
    await update(made, id);
    expect(await marksOf(made, 'Drilled')).toEqual(['prior.training:armor.medium', `declined.${id}:training:armor.medium`]);
    await typeArmor(made, 'Medium');
    expect(armor(await remove(made, 'Drilled'))).toEqual(['Medium']);
  });

  test.each([
    ['Drilled', 'Trained', true], ['Trained', 'Drilled', true], ['Drilled', 'Trained', false], ['Trained', 'Drilled', false],
  ])('typed Medium armor stays when two features that give it go, %s before %s (Update: %s)', async (first, second, updated) => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled');
    await take(made, id);
    await typeArmor(made, 'Medium');
    await reissue(made, id, MEDIUM);
    await take(made, (await giving(made, 'Trained', MEDIUM)).id);
    if (updated) await update(made, id);
    expect(armor(await remove(made, first))).toEqual(['Medium']);
    expect(armor(await remove(made, second))).toEqual(['Medium']);
  });

  test.each([['named', { ...MEDIUM, grantId: 'armor-medium' }], ['unnamed', MEDIUM]])('Medium armor a second feature gave (%s grant) is claimed by the updated one and goes with the last', async (_, grant) => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled');
    await take(made, id);
    await take(made, (await giving(made, 'Trained', grant)).id);
    await reissue(made, id, grant);
    await update(made, id);
    expect(armor(await remove(made, 'Trained'))).toEqual(['Medium']);
    expect(armor(await remove(made, 'Drilled'))).toEqual([]);
  });

  test('a grant whose ID the record renames stays the owner\'s through Update and a later change', async () => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled', { ...MEDIUM, grantId: 'armor-medium' });
    await take(made, id);
    await reissue(made, id, { ...MEDIUM, grantId: 'medium' });
    await update(made, id);
    expect(armor(await made.read())).toEqual(['Medium']);
    await made.edit(id, { description: 'Reworded.' });
    expect(armor(await remove(made, 'Drilled'))).toEqual([]);
  });

  test('a fixed grant that replaces the pick which gave the training is the owner\'s', async () => {
    const made = await setup();
    const lute = { key: 'tool-1', selections: [{ key: 'tool:lute', label: 'Lute' }] };
    const { id } = await made.create({ kind: 'feat', name: 'Tuneful', description: 'Plays.', choices: [
      { key: 'tool-1', label: 'An instrument', kind: 'proficiency', count: 1, values: [{ value: 'tool:lute', label: 'Lute', category: 'tool' }] },
    ] });
    const first = await made.read();
    await made.save({ expectedRevision: 0, build: first.build, acquire: [
      { optionId: id, selections: [lute], keys: [`${id}:feature:${id}`, `${id}:training:choice.tool-1.tool:lute`] },
    ] }, made.owner.token).expect(200);
    await made.edit(id, { choices: [], metadata: { proficiencies: [{ kind: 'tool', value: 'lute', label: 'Lute' }] } });
    await update(made, id);
    expect((await made.read()).build.training.tools).toEqual(['Lute']);
    expect((await remove(made, 'Tuneful')).build.training.tools).toEqual([]);
  });

  test('a Half rank the ticked line raised comes back after the record changes again', async () => {
    const made = await setup();
    const insight: PcCatalogProficiency = { kind: 'skill', value: 'insight', label: 'Insight' };
    const { id } = await giving(made, 'Attentive');
    await take(made, id);
    await type(made, () => ({ skills: { insight: { rank: 'half' } } }));
    await reissue(made, id, insight);
    await update(made, id, 'skill:insight');
    expect((await made.read()).build.skills.insight?.rank).toBe('proficient');
    await made.edit(id, { description: 'Reworded.' });
    expect((await remove(made, 'Attentive')).build.skills.insight?.rank).toBe('half');
  });

  test.each([true, false])('typed Expertise the record gives later stays, on a fixed skill and on a pick (Update: %s)', async updated => {
    const made = await setup();
    const choice = (rank?: 'expertise') => [{ key: 'skill-1', label: 'A skill', kind: 'proficiency' as const, count: 1,
      values: [{ value: 'skill:arcana', label: 'Arcana', category: 'skill' as const, ...(rank ? { rank } : {}) }] }];
    const { id } = await made.create({ kind: 'feat', name: 'Quiet', description: 'Quiet.', choices: choice(),
      metadata: { proficiencies: [{ kind: 'skill', value: 'stealth', label: 'Stealth' }] } });
    const first = await made.read();
    await made.save({ expectedRevision: 0, build: first.build, acquire: [{ optionId: id,
      selections: [{ key: 'skill-1', selections: [{ key: 'skill:arcana', label: 'Arcana' }] }],
      keys: [`${id}:feature:${id}`, `${id}:skill:stealth`, `${id}:skill:choice.skill-1.skill:arcana`] }] }, made.owner.token).expect(200);
    await type(made, () => ({ skills: { stealth: { rank: 'expertise' }, arcana: { rank: 'expertise' } } }));
    await made.edit(id, { choices: choice('expertise'), metadata: { proficiencies: [{ kind: 'skill', value: 'stealth', label: 'Stealth', rank: 'expertise' }] } });
    if (updated) await update(made, id);
    const { skills } = (await remove(made, 'Quiet')).build;
    expect([skills.stealth?.rank, skills.arcana?.rank]).toEqual(['expertise', 'expertise']);
  });

  test('a new choice answered with a skill the player typed leaves the skill the player\'s', async () => {
    const made = await setup();
    const { id } = await giving(made, 'Attentive');
    await take(made, id);
    await type(made, () => ({ skills: { insight: { rank: 'proficient' } } }));
    await made.edit(id, { choices: [{ key: 'skill-1', label: 'A skill', kind: 'skill', count: 1, values: [{ value: 'insight', label: 'Insight' }] }] });
    await update(made, id);
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: id, featureId: sheet.build.features[0].id,
      selections: [{ key: 'skill-1', selections: [{ key: 'insight', label: 'Insight' }] }], keys: [] }] }, made.owner.token).expect(200);
    expect((await made.read()).build.features[0].choices).toHaveLength(1);
    expect((await remove(made, 'Attentive')).build.skills.insight?.rank).toBe('proficient');
  });

  test('a hidden feature that changed keeps the typed Medium armor at its removal and tells the player nothing', async () => {
    const made = await setup();
    const { id } = await giving(made, 'Drilled');
    await take(made, id);
    await typeArmor(made, 'Medium');
    await reissue(made, id, MEDIUM);
    await made.hide(id);
    const seen = await made.read();
    expect(seen.build.features[0].source).toEqual({ name: 'Drilled', book: 'homebrew' });
    expect(seen.catalogStates?.[`feature:${seen.build.features[0].id}`]).toBe('current');
    const left = await remove(made, 'Drilled');
    expect(armor(left)).toEqual(['Medium']);
    expect(catalogIds(left)).toEqual([]);
  });

  test.each([true, false])('a typed language and fire resistance stay when the background that gives them later goes, as the preview says (Update: %s)', async updated => {
    const made = await setup();
    const elvish: PcCatalogProficiency = { kind: 'language', value: 'elvish', label: 'Elvish' };
    const giant: PcCatalogProficiency = { kind: 'language', value: 'giant', label: 'Giant' };
    const { id } = await made.create({ kind: 'background', name: 'Emberborn', description: 'Ember.', metadata: { proficiencies: [giant] } });
    const first = await made.read();
    const linked = { ...first.build, background: pcBuildOrigin(await made.detail(id)), training: { ...first.build.training, languages: ['Elvish'] } };
    await made.save({ expectedRevision: 0, build: linked, entity: { resistances: [{ damageType: 'fire' }] },
      acquire: [{ optionId: id, keys: [`${id}:training:language.giant`] }] }, made.owner.token).expect(200);
    await made.edit(id, { metadata: { proficiencies: [giant, elvish], defenses: [{ category: 'resistances', value: 'fire', grantId: 'resistances-fire' }] } });
    if (updated) {
      const { revisions } = await made.read();
      await made.command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: revisions.build }, keys: [`${id}:defense:resistances-fire`] }).expect(200);
    }
    const sheet = await made.read();
    const plan = resolveChangePlan(sheet, { kind: 'background' }, new Map([[id, await made.detail(id)]]));
    expect(plan.removes.filter(row => row.what === 'training').map(row => row.label)).toEqual(['Giant']);
    await made.save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity }, made.owner.token).expect(200);
    const after = await made.read();
    expect(after.build.training.languages).toEqual(['Elvish']);
    expect(after.build.training).toEqual(plan.build.training);
    expect(after.entity.resistances).toEqual([{ damageType: 'fire', conditionNote: null }]);
  });
});

describe('a skill pick that upgrades, and Expertise a fixed grant gave (C14-3)', () => {
  const skills = ['arcana', 'history'].map(value => ({ value, label: value }));
  const pick = (key: string, value: string): PcFeatureChoice => ({ key, selections: [{ key: value, label: value }] });

  test('a proficient pick gets Expertise and keeps it through a resave, and removal gives the prior rank back', async () => {
    const { save, read, create, detail, owner } = await setup();
    const keen = await detail((await create({
      kind: 'feat', name: 'Keen Mind', description: 'Sharp.',
      choices: [{ kind: 'skill', key: 'lore', label: 'Lore', count: 1, upgrade: true, values: skills }],
    })).id);
    const sage = await detail((await create({
      kind: 'feat', name: 'Sage', description: 'Wise.', metadata: { proficiencies: [{ kind: 'skill', value: 'history', label: 'History', rank: 'expertise' }] },
    })).id);
    const studied = await detail((await create({
      kind: 'feat', name: 'Studied', description: 'Read.', choices: [{ kind: 'expertise', key: 'raise', label: 'Expertise', count: 1, values: skills }],
    })).id);
    const first = await read();
    let sheet = (await save({ expectedRevision: 0, build: { ...first.build, skills: { arcana: { rank: 'proficient' }, history: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;

    const take = async (option: PcCatalogOptionDetail, selections: PcFeatureChoice[], status = 200) => {
      const featureId = `${option.id}-held` as PcFeatureId;
      const build: PcBuild = { ...sheet.build, features: [...sheet.build.features,
        { id: featureId, name: option.name, category: 'feat', paragraphs: [], source: pcBuildOrigin(option), choices: selections }] };
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, featureId, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      const response = await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId, selections, keys }] }, owner.token).expect(status);
      if (status === 200) sheet = response.body as PcSheet;
    };
    const held = (name: string) => sheet.build.features.find(feature => feature.name === name);

    await take(keen, [pick('lore', 'arcana')]);
    expect(sheet.build.skills.arcana?.rank).toBe('expertise');
    expect(held('Keen Mind')?.choices).toMatchObject([{ key: 'lore', rank: 'expertise' }]);
    sheet = (await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, skills: { ...sheet.build.skills, stealth: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    expect(held('Keen Mind')?.choices).toMatchObject([{ key: 'lore', rank: 'expertise' }]);

    // History is doubled by Sage's fixed grant, so an Expertise choice does not take it again.
    await take(sage, []);
    expect(sheet.build.skills.history?.rank).toBe('expertise');
    await take(studied, [pick('raise', 'history')], 400);

    const gone = { ...sheet.build, features: sheet.build.features.filter(feature => feature.name !== 'Keen Mind') };
    const removed = (await save({ expectedRevision: sheet.revisions.build, build: gone }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.skills.arcana?.rank).toBe('proficient');
  });

  test('an upgraded skill stays proficient when its other source goes, and the preview says so (C14-3-R2)', async () => {
    const { save, read, create, detail, edit, owner } = await setup();
    const arcana = [{ kind: 'skill' as const, value: 'arcana', label: 'Arcana' }];
    const background = async (name: string, proficiencies: PcCatalogProficiency[]) =>
      detail((await create({ kind: 'background', name, description: name, metadata: { proficiencies } })).id);
    const [sage, soldier] = [await background('Sage', arcana), await background('Soldier', [])];
    const old = await detail((await create({ kind: 'feat', name: 'Keen Mind', description: 'Sharp.', choices: [{ kind: 'skill', key: 'lore', label: 'Lore', count: 1, values: skills }] })).id);
    const first = await read();
    const start: PcBuild = { ...first.build, background: pcBuildOrigin(sage) };
    const taken = (await save({ expectedRevision: 0, build: start, acquire: [{ optionId: sage.id,
      keys: resolveAcquirePlan(sage, { build: start, entity: first.entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key) }] }, owner.token).expect(200)).body as PcSheet;

    // The new import makes the pick upgrade.
    await edit(old.id, { choices: [{ kind: 'skill', key: 'lore', label: 'Lore', count: 1, upgrade: true, values: skills }] });
    const keen = await detail(old.id);
    const featureId = 'keen' as PcFeatureId;
    const selections = [pick('lore', 'arcana')];
    const build: PcBuild = { ...taken.build, features: [{ id: featureId, name: keen.name, category: 'feat', paragraphs: [], source: pcBuildOrigin(keen), choices: selections }] };
    const keys = resolveAcquirePlan(keen, { build, entity: taken.entity, characterLevel: 1, featureId, selections }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const upgraded = (await save({ expectedRevision: taken.revisions.build, build, acquire: [{ optionId: keen.id, featureId, selections, keys }] }, owner.token).expect(200)).body as PcSheet;
    expect(upgraded.build.skills.arcana?.rank).toBe('expertise');

    const change = async (sheet: PcSheet, to: PcCatalogOptionDetail) => {
      const options = new Map([sage, soldier, keen].map(option => [option.id, option] as const));
      const plan = resolveChangePlan(sheet, { kind: 'background', to: { name: to.name, catalogId: to.id } }, options);
      const acquire = [{ optionId: to.id, keys: resolveAcquirePlan(to, { build: plan.build, entity: plan.entity, characterLevel: 1 }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key) }];
      const saved = (await save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity, acquire }, owner.token).expect(200)).body as PcSheet;
      return { plan, saved };
    };
    const left = await change(upgraded, soldier);
    expect(left.plan.build.skills.arcana?.rank).toBe('proficient');
    expect(left.plan.keeps.map(entry => entry.label)).toContain('Arcana');
    expect(left.saved.build.skills.arcana?.rank).toBe('proficient');
    expect(left.saved.build.features[0].choices[0]).not.toHaveProperty('rank');
    // The training coming back leaves it as the feat gives it now.
    expect((await change(left.saved, sage)).saved.build.skills.arcana?.rank).toBe('proficient');

    // Without a change plan, as a client that only replaces the background sends it, the save settles the same way.
    const again = (await save({ expectedRevision: (await read()).revisions.build, build: (await read()).build }, owner.token).expect(200)).body as PcSheet;
    expect(again.build.skills.arcana?.rank).toBe('proficient');
  });

  test('a tool category kept under an older ID goes with the Update that names it and with a change of background (C14-3-R3)', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const old = { value: 'tool:anyartisanstool', label: 'Any Artisans Tool', category: 'tool' as const };
    const tools = (value: PcCatalogValue) => [{ kind: 'proficiency' as const, key: 'tool-1', label: 'A tool', count: 1, values: [value] }];
    const background = async (name: string) => detail((await create({ kind: 'background', name, description: name, choices: tools(old) })).id);
    const [merchant, student] = [await background('Merchant'), await background('Student')];
    const soldier = await detail((await create({ kind: 'background', name: 'Soldier', description: 'Marches.' })).id);
    const first = await read();
    const answers = [{ key: 'tool-1', selections: [{ key: old.value, label: old.label }] }];
    const take = async (option: PcCatalogOptionDetail, sheet: PcSheet) => {
      const build: PcBuild = { ...sheet.build, background: pcBuildOrigin(option) };
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, selections: answers }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return (await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, selections: answers, keys }] }, owner.token).expect(200)).body as PcSheet;
    };
    const taken = await take(merchant, first);
    expect(taken.build.training.tools).toEqual(['Any Artisans Tool']);
    const replaced = { value: 'tool:smith-s-tools', label: "Smith's Tools", category: 'tool' as const };
    await edit(merchant.id, { choices: tools(replaced) });
    await edit(student.id, { choices: tools(replaced) });
    const refreshed = (await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.refreshIssues).toEqual([{ field: 'choices.tool-1', message: 'A tool no longer fits and was removed: Any Artisans Tool.' }]);
    expect(refreshed.build.training.tools).toEqual([]);

    // Without an Update: the change of background releases it, and the preview says so.
    await edit(student.id, { choices: tools(old) });
    const again = await take(await detail(student.id), await read());
    await edit(student.id, { choices: tools(replaced) });
    const options = new Map([[student.id, await detail(student.id)], [soldier.id, soldier]]);
    const plan = resolveChangePlan(again, { kind: 'background', to: { name: soldier.name, catalogId: soldier.id } }, options);
    expect(plan.build.training.tools).toEqual([]);
    const left = (await save({ expectedRevision: again.revisions.build, build: plan.build, entity: plan.entity, acquire: [{ optionId: soldier.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
    expect(left.build.training.tools).toEqual([]);
  });
});

describe('a substitute added to a row a character already took (C14-3-R1)', () => {
  const draconic = { kind: 'language' as const, value: 'draconic', label: 'Draconic' };
  const language = (key: string, label: string, extra: Partial<PcCatalogValue> = {}): PcCatalogValue => ({ value: `language:${key}`, label, category: 'language', ...extra });
  const instead = (grantId: string) => ({ kind: 'proficiency' as const, key: 'language-instead', label: 'A language instead', count: 1, substituteFor: grantId,
    values: [language('orc', 'Orc', { eligibility: 'untrained' })] });
  const extra = { kind: 'proficiency' as const, key: 'extra', label: 'A language', count: 1, values: [language('elvish', 'Elvish')] };

  test('the option that gave the language itself asks nothing before or after Update, and one taken knowing it asks', async () => {
    const { save, read, create, detail, edit, command, owner } = await setup();
    const cult = await detail((await create({ kind: 'feat', name: 'Initiate', description: 'Sworn.', metadata: { proficiencies: [draconic] }, choices: [extra] })).id);
    const first = await read();
    const featureId = 'initiate' as PcFeatureId;
    const elvish = [{ key: 'extra', selections: [{ key: 'language:elvish', label: 'Elvish' }] }];
    const take = (option: PcCatalogOptionDetail, sheet: PcSheet, selections: PcFeatureChoice[]) => {
      const build: PcBuild = { ...sheet.build, features: [...sheet.build.features,
        { id: featureId, name: option.name, category: 'feat', paragraphs: [], source: pcBuildOrigin(option), choices: selections }] };
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1, featureId, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId, selections, keys }] }, owner.token);
    };
    const taken = (await take(cult, first, elvish).expect(200)).body as PcSheet;
    expect(taken.build.training.languages).toEqual(['Draconic', 'Elvish']);

    await edit(cult.id, { metadata: { proficiencies: [{ ...draconic, grantId: 'cult-draconic' }] }, choices: [extra, instead('cult-draconic')] });
    const current = await detail(cult.id);
    const open = (sheet: PcSheet) => pcOpenSubstitutes(current, { build: sheet.build, characterLevel: 1, featureId });
    const answered = [...elvish, { key: 'language-instead', selections: [{ key: 'language:orc', label: 'Orc' }] }];
    const answer = (sheet: PcSheet) => save({ expectedRevision: sheet.revisions.build, build: sheet.build,
      acquire: [{ optionId: cult.id, featureId, selections: answered, keys: [`${cult.id}:training:choice.language-instead.language:orc`] }] }, owner.token);
    expect(open(await read())).toEqual([]);
    await answer(await read()).expect(400);

    const updated = (await command({ kind: 'refreshOrigin', originRef: `feature:${featureId}`, expected: { build: taken.revisions.build } }).expect(200)).body as PcSheet;
    expect(updated.build.training.languages).toEqual(['Draconic', 'Elvish']);
    expect(open(await read())).toEqual([]);
    await answer(await read()).expect(400);

    // A character who knew Draconic first takes the same row now: it is asked, answered, and stays open to change.
    const second = await setup();
    const fresh = await second.read();
    const known = (await second.save({ expectedRevision: 0, build: { ...fresh.build, training: { ...fresh.build.training, languages: ['Draconic'] } } }, second.owner.token).expect(200)).body as PcSheet;
    const build: PcBuild = { ...known.build, features: [{ id: featureId, name: current.name, category: 'feat', paragraphs: [], source: pcBuildOrigin(current), choices: answered }] };
    const keys = resolveAcquirePlan(current, { build, entity: known.entity, characterLevel: 1, featureId, selections: answered, taking: true }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const asked = (await second.save({ expectedRevision: known.revisions.build, build, acquire: [{ optionId: current.id, featureId, selections: answered, keys }] }, second.owner.token).expect(200)).body as PcSheet;
    expect(asked.build.training.languages).toEqual(['Draconic', 'Elvish', 'Orc']);
    expect(open(asked)).toEqual(['language-instead']);
  });

  /** The stored character as one saved before `own.` marks existed (22 December 2026). */
  const withoutOwnMarks = async (id: number, build: PcBuild) => {
    const strip = (_: string, value: unknown) => Array.isArray(value) ? value.filter(entry => typeof entry !== 'string' || !entry.startsWith('own.')) : value;
    const older = JSON.stringify(build, strip);
    expect(older).not.toBe(JSON.stringify(build));
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?', [older, id]);
  };

  test.each([
    { known: 'nothing', before: false, other: false, asked: false, mark: 'own.training:language.dwarvish' },
    { known: 'the language before', before: true, other: false, asked: true, mark: 'prior.training:language.dwarvish' },
    { known: 'the language from another owner', before: false, other: true, asked: true, mark: 'share.crafter-dwarvish=language:dwarvish' },
  ])('an owner saved before its own marks existed, whose character knew $known: Update asks $asked', async ({ before, other, asked, mark }) => {
    const { id, save, read, create, detail, edit, command, owner } = await setup();
    const dwarvish = { kind: 'language' as const, value: 'dwarvish', label: 'Dwarvish' };
    const crafter = await detail((await create({ kind: 'background', name: 'Crafter', description: 'Of a clan.', metadata: { proficiencies: [dwarvish] } })).id);
    const soldier = await detail((await create({ kind: 'background', name: 'Soldier', description: 'Marches.' })).id);
    const dwarf = await detail((await create({ kind: 'species', name: 'Dwarf', description: 'Stout.', metadata: { proficiencies: [dwarvish] } })).id);
    const take = async (sheet: PcSheet, option: PcCatalogOptionDetail, kind: 'species' | 'background') => {
      const build: PcBuild = { ...sheet.build, [kind]: pcBuildOrigin(option) };
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return (await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, keys }] }, owner.token).expect(200)).body as PcSheet;
    };
    let sheet = await read();
    if (before) sheet = (await save({ expectedRevision: 0, build: { ...sheet.build, training: { ...sheet.build.training, languages: ['Dwarvish'] } } }, owner.token).expect(200)).body as PcSheet;
    if (other) sheet = await take(sheet, dwarf, 'species');
    sheet = await take(sheet, crafter, 'background');
    if (!before) await withoutOwnMarks(id, sheet.build);

    await edit(crafter.id, { metadata: { proficiencies: [{ ...dwarvish, grantId: 'crafter-dwarvish' }] }, choices: [instead('crafter-dwarvish')] });
    const current = await detail(crafter.id);
    const open = (held: PcSheet) => pcOpenSubstitutes(current, { build: held.build, characterLevel: 1 });
    await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: (await read()).revisions.build } }).expect(200);
    const updated = await read();
    expect(updated.build.training.languages).toEqual(['Dwarvish']);
    expect(updated.build.background?.applied).toEqual([mark]);
    expect(open(updated)).toEqual(asked ? ['language-instead'] : []);

    // The language goes with the background only where nothing else gave it.
    const plan = resolveChangePlan(updated, { kind: 'background', to: { name: soldier.name, catalogId: soldier.id } }, new Map([crafter, current, soldier, dwarf].map(option => [option.id, option])));
    const left = (await save({ expectedRevision: updated.revisions.build, build: plan.build, entity: plan.entity, acquire: [{ optionId: soldier.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
    expect(left.build.training.languages).toEqual(asked ? ['Dwarvish'] : []);
  });

  test.each([['the species first', ['species', 'background']], ['the background first', ['background', 'species']]] as const)(
    'two older owners of one language, updated with %s: it stays with the species and the substitute is asked (C14-3-R12)', async (_, order) => {
      const { id, save, read, create, detail, edit, command, owner } = await setup();
      const dwarvish = { kind: 'language' as const, value: 'dwarvish', label: 'Dwarvish' };
      const crafter = await detail((await create({ kind: 'background', name: 'Crafter', description: 'Of a clan.', metadata: { proficiencies: [dwarvish] } })).id);
      const soldier = await detail((await create({ kind: 'background', name: 'Soldier', description: 'Marches.' })).id);
      const dwarf = await detail((await create({ kind: 'species', name: 'Dwarf', description: 'Stout.', metadata: { proficiencies: [dwarvish] } })).id);
      let sheet = await read();
      for (const [kind, option] of [['species', dwarf], ['background', crafter]] as const) {
        const build: PcBuild = { ...sheet.build, [kind]: pcBuildOrigin(option) };
        const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
        sheet = (await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, keys }] }, owner.token).expect(200)).body as PcSheet;
      }
      await withoutOwnMarks(id, sheet.build);
      await edit(dwarf.id, { description: 'Stout and stubborn.' });
      await edit(crafter.id, { metadata: { proficiencies: [{ ...dwarvish, grantId: 'crafter-dwarvish' }] }, choices: [instead('crafter-dwarvish')] });
      for (const originRef of order) await command({ kind: 'refreshOrigin', originRef, expected: { build: (await read()).revisions.build } }).expect(200);
      const updated = await read();
      const current = await detail(crafter.id);
      expect(pcOpenSubstitutes(current, { build: updated.build, characterLevel: 1 })).toEqual(['language-instead']);

      const options = new Map([current, soldier, await detail(dwarf.id)].map(option => [option.id, option] as const));
      const plan = resolveChangePlan(updated, { kind: 'background', to: { name: soldier.name, catalogId: soldier.id } }, options);
      const left = (await save({ expectedRevision: updated.revisions.build, build: plan.build, entity: plan.entity, acquire: [{ optionId: soldier.id, keys: [] }] }, owner.token).expect(200)).body as PcSheet;
      expect(left.build.training.languages).toEqual(['Dwarvish']);
    });
});

describe('a pick of a value the character knew counts as a source (C14-3-R14)', () => {
  test('Update asks the substitute, and the language stays when the updated owner goes', async () => {
    const { id, save, read, create, detail, edit, command, owner } = await setup();
    const giant = { kind: 'language' as const, value: 'giant', label: 'Giant' };
    const value = (key: string, label: string): PcCatalogValue => ({ value: `language:${key}`, label, category: 'language' });
    const human = await detail((await create({ kind: 'species', name: 'Human', description: 'Versatile.',
      choices: [{ kind: 'proficiency', key: 'tongue', label: 'A language', count: 1, values: [value('giant', 'Giant'), value('orc', 'Orc')] }] })).id);
    const kin = await detail((await create({ kind: 'background', name: 'Giant Kin', description: 'Of the hills.', metadata: { proficiencies: [giant] } })).id);
    const first = await read();
    let sheet = (await save({ expectedRevision: 0, build: { ...first.build, training: { ...first.build.training, languages: ['Giant'] } } }, owner.token).expect(200)).body as PcSheet;
    const selections = [{ key: 'tongue', selections: [{ key: 'language:giant', label: 'Giant' }] }];
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, species: pcBuildOrigin(human) }, acquire: [{ optionId: human.id, selections, keys: [] }] }, owner.token).expect(200);
    sheet = await read();
    expect(sheet.build.species).toMatchObject({ choices: selections, applied: ['prior.training:choice.tongue.language:giant'] });
    // Taken before the marks existed.
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: pcBuildOrigin(kin) } }, owner.token).expect(200);
    sheet = await read();
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?',
      [JSON.stringify({ ...sheet.build, background: { ...sheet.build.background!, applied: undefined } }), id]);

    await edit(kin.id, { metadata: { proficiencies: [{ ...giant, grantId: 'kin-giant' }] }, choices: [{ kind: 'proficiency', key: 'instead', label: 'A language instead', count: 1,
      substituteFor: 'kin-giant', values: [{ ...value('orc', 'Orc'), eligibility: 'untrained' }] }] });
    await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: sheet.revisions.build } }).expect(200);
    sheet = await read();
    const current = await detail(kin.id);
    expect(pcOpenSubstitutes(current, { build: sheet.build, characterLevel: 1 })).toEqual(['instead']);
    const plan = resolveChangePlan(sheet, { kind: 'background' }, new Map([human, current].map(option => [option.id, option])));
    await save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity }, owner.token).expect(200);
    expect((await read()).build.training.languages).toEqual(['Giant']);
  });
});

describe('a substitute added to fixed 2014 grants, for a character saved before the import (C14-6)', () => {
  const skill = { kind: 'skill' as const, value: 'intimidation', label: 'Intimidation' };
  const instead = { kind: 'proficiency' as const, key: 'skill-instead', label: 'A skill instead', count: 1, substituteFor: 'soldier-intimidation',
    values: [{ value: 'skill:arcana', label: 'Arcana', category: 'skill' as const, eligibility: 'untrained' as const }] };

  test.each([
    { saved: 'gave the skill itself', marks: ['own.skill:intimidation'], asked: false },
    { saved: 'had the skill set by hand', marks: ['prior.skill:intimidation'], asked: true },
    { saved: 'shares the skill with the species', marks: ['share.soldier-intimidation=skill:intimidation'], asked: true },
    { saved: 'is older than the marks', marks: [], asked: false },
  ])('the owner $saved: nothing is asked and no save refused until Update, then asked $asked', async ({ marks, asked }) => {
    const { id, save, read, create, detail, edit, command, owner, runeguard, levelTo } = await setup();
    const shared = marks[0]?.startsWith('share.');
    const granted = shared ? { ...skill, grantId: 'soldier-intimidation' } : skill;
    const orc = await detail((await create({ kind: 'species', name: 'Half-Orc', description: 'Fierce.', metadata: { proficiencies: [skill] } })).id);
    const soldier = await detail((await create({ kind: 'background', name: 'Soldier', description: 'Marches.', metadata: { proficiencies: [granted] } })).id);
    const take = async (sheet: PcSheet, option: PcCatalogOptionDetail, kind: 'species' | 'background') => {
      const build: PcBuild = { ...sheet.build, [kind]: pcBuildOrigin(option) };
      const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 1 }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return (await save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, keys }] }, owner.token).expect(200)).body as PcSheet;
    };
    let sheet = await read();
    if (marks[0]?.startsWith('prior.')) sheet = (await save({ expectedRevision: 0, build: { ...sheet.build, skills: { intimidation: { rank: 'proficient' } } } }, owner.token).expect(200)).body as PcSheet;
    if (shared) sheet = await take(sheet, orc, 'species');
    sheet = await take(sheet, soldier, 'background');
    if (!marks.length) {
      const older = { ...sheet.build, background: { ...sheet.build.background!, applied: undefined } };
      await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = ? WHERE entity_id = ?', [JSON.stringify(older), id]);
    }
    expect((await read()).build.background?.applied ?? []).toEqual(marks);

    await edit(soldier.id, { metadata: { proficiencies: [{ ...skill, grantId: 'soldier-intimidation' }] }, choices: [instead] });
    const current = await detail(soldier.id);
    const open = async () => {
      const { build } = await read();
      return pcOpenSubstitutes(current, { build, characterLevel: Math.max(1, build.classes[0]?.level ?? 1) });
    };
    expect(await open()).toEqual([]);
    const now = await read();
    await save({ expectedRevision: now.revisions.build, build: { ...now.build, training: { ...now.build.training, languages: ['Orc'] } } }, owner.token).expect(200);
    expect(await open()).toEqual([]);
    const { option } = await runeguard();
    await save(levelTo(await read(), option, 1)).expect(200);
    await save(levelTo(await read(), option, 2)).expect(200);
    expect(await open()).toEqual([]);
    const two = await read();
    const undo = resolveChangePlan(two, { kind: 'removeLevels', fromLevel: 2 }, new Map([[option.id, option], [current.id, current], [orc.id, orc]]));
    await save({ expectedRevision: two.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    expect(await open()).toEqual([]);

    await command({ kind: 'refreshOrigin', originRef: 'background', expected: { build: (await read()).revisions.build } }).expect(200);
    expect(await open()).toEqual(asked ? ['skill-instead'] : []);
  });
});
