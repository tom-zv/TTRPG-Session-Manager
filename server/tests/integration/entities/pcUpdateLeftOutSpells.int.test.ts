import { describe, expect, test } from 'vitest';
import type { PcCatalogCreateInput, PcCatalogKind, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcFeatureChoice, PcFeatureId, PcOriginRef, PcSheet, PcSpellId } from 'shared/DTO/pcSheets/types.js';
import { pcSiblingNamedSpells } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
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
    const key = resolveAcquirePlan(await made.detail(option.id, made.owner.token), { build: sheet.build, entity: sheet.entity, classId: ID, characterLevel: 3 }).lines.find(line => line.kind === 'spell')!.key;
    await made.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, keys: [key], expected: { build: sheet.revisions.build } }).expect(200);
    expect([await made.names(), await state()]).toEqual([[HIDDEN], 'current']);
  });
});

// A player's record leaves the hidden spell out, so their save does not send its line. The GM's record is complete, and so
// is one a player's open page read before the spell was hidden: those saves send it like any other (Q220).
describe('a save of an option with a fixed spell the campaign cannot use', () => {
  type Kept = 'hidden' | 'elsewhere' | 'nowhere';
  const VISIBLE = 'Rune Veil';
  const FEAT = 'feature-gift' as PcFeatureId;
  const CLASS = `class:${ID}` as const;

  async function table(kept: Kept = 'hidden', record: 'player' | 'GM' = 'player') {
    const made = await setup();
    const { http, gm, owner, campaign, elsewhere } = made;
    await made.createSpell(VISIBLE);
    const visibility = async (id: number, hidden: boolean) => {
      await asToken(http.put(`/api/dnd5e/spells/${id}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden }).expect(200);
    };
    const placed = (id: number, campaignIds: number[]) =>
      asToken(http.put(`/api/dnd5e/spells/${id}/campaigns?campaignId=${elsewhere.id}`), gm.token).send({ campaignIds }).expect(200);
    let spellId = kept === 'nowhere' ? undefined : await made.createSpell(HIDDEN);
    const shown = async (on: boolean) => {
      if (spellId === undefined) spellId = await made.createSpell(HIDDEN);
      else if (kept === 'elsewhere') await placed(spellId, on ? [elsewhere.id, campaign.id] : [elsewhere.id]);
      else await visibility(spellId, !on);
    };
    if (kept !== 'nowhere') await shown(false);
    const option = async (kind: PcCatalogKind, input: Partial<PcCatalogCreateInput> = {}) =>
      made.detail((await made.create({ kind, name: `Rune ${kind}`, description: 'Runes.', ...input } as PcCatalogCreateInput)).id, (record === 'GM' ? gm : owner).token);
    /** Every ticked line of an option not held yet, as the client sends them. */
    const asks = (target: PcCatalogOptionDetail, build: PcBuild, level: number, selections?: PcFeatureChoice[]): PcAcquireRequest => {
      const classId = ['class', 'subclass', 'classFeature', 'subclassFeature'].includes(target.kind) ? ID : undefined;
      // The class's own request comes first, so its spell list is there by now.
      const casting = classId ? { ...build, classes: build.classes.map(entry => ({ ...entry, rules: { spellcasting: classRules.spellcasting } })) } : build;
      const keys = resolveAcquirePlan(target, { build: casting, characterLevel: level, classId, selections, taking: true }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
      return { optionId: target.id, classId, selections, keys };
    };
    const names = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name)).sort();
    const states = async () => Promise.all([owner.token, gm.token].map(async token =>
      Object.entries((await made.read(token)).catalogStates ?? {}).flatMap(([ref, state]) => state === 'changed' ? [ref] : [])));
    const lineOf = (target: PcCatalogOptionDetail) => `${target.id}:spell:hidden rune|ironvale`;
    const update = async (originRef: PcOriginRef, keys: string[], token = owner.token) => (await made.command({
      kind: 'refreshOrigin', originRef, keys, expected: { build: (await made.read()).revisions.build },
    }, token).expect(200)).body as PcSheet;
    /** The client's open rows of a held option: the lines its plan would still add, by the record this reader gets now. */
    const openRows = async (target: PcCatalogOptionDetail, ref: PcOriginRef, token = owner.token) => {
      const { build, entity } = await made.read(token);
      const [kind, id] = ref.split(':');
      return resolveAcquirePlan(await made.detail(target.id, token), { build, entity, characterLevel: build.classes[0]?.level ?? 1,
        ...(kind === 'feature' ? { featureId: id as PcFeatureId } : kind === 'class' || kind === 'subclass' ? { classId: ID } : {}) }).lines
        .filter(line => line.kind === 'spell' && line.apply && !line.alreadyPresent).map(line => line.key);
    };
    const quiet = async () => { for (const token of [owner.token, gm.token]) expectNothingSaid(await made.read(token)); };
    return { ...made, shown, option, asks, names, states, lineOf, update, openRows, quiet };
  }
  type Table = Awaited<ReturnType<typeof table>>;

  const GRANTS = { spellSuggestions: lines([VISIBLE], [HIDDEN]), proficiencies: [{ kind: 'skill' as const, value: 'arcana', label: 'Arcana' }] };

  /** Each way to take an option: the save the client sends, and the origin that granted the spells. */
  const WAYS: Record<string, (made: Table) => Promise<{ target: PcCatalogOptionDetail; body: object; ref: (build: PcBuild) => PcOriginRef }>> = {
    feat: async made => {
      const target = await made.option('feat', { metadata: GRANTS });
      const { build, revisions } = await made.read();
      return { target, body: { build, expectedRevision: revisions.build, acquire: [made.asks(target, build, 1)] }, ref: next => `feature:${next.features[0].id}` };
    },
    species: made => origin(made, 'species'),
    background: made => origin(made, 'background'),
    class: async made => {
      const target = await made.option('class', { metadata: { ...classRules, ...GRANTS, proficiencies: undefined, startingProficiencies: GRANTS.proficiencies } });
      return { target, body: made.levelTo(await made.read(), target, 1), ref: () => CLASS };
    },
    subclass: async made => {
      const parent = await made.option('class', { metadata: classRules });
      const target = await made.option('subclass', { parentId: parent.id, metadata: GRANTS });
      const request = made.levelTo(await made.read(), parent, 1);
      request.build.classes[0].subclass = pcBuildOrigin(target);
      return { target, body: { ...request, acquire: [...request.acquire, made.asks(target, request.build, 1)] }, ref: () => `subclass:${ID}` };
    },
    'class feature': async made => {
      const parent = await made.option('class', { metadata: classRules });
      const target = await made.option('classFeature', { parentId: parent.id, level: 1, metadata: GRANTS });
      const request = made.levelTo(await made.read(), parent, 1);
      return { target, body: { ...request, acquire: [...request.acquire, made.asks(target, request.build, 1)] },
        ref: next => `feature:${next.features.find(feature => feature.source.catalogId === target.id)!.id}` };
    },
    'nested feature': async made => {
      const target = await made.option('classFeature', { name: 'Inner Rune', level: 1, metadata: GRANTS });
      const outer = await made.option('classFeature', { name: 'Outer Rune', level: 1, references: [{ relation: 'grant', optionId: target.id }] });
      const parent = await made.option('class', { metadata: classRules, references: [{ relation: 'progression', optionId: outer.id, level: 1 }] });
      const request = made.levelTo(await made.read(), parent, 1);
      return { target, body: { ...request, acquire: [...request.acquire, made.asks(outer, request.build, 1), made.asks(target, request.build, 1)] },
        ref: next => `feature:${next.features.find(feature => feature.source.catalogId === target.id)!.id}` };
    },
  };
  async function origin(made: Table, kind: 'species' | 'background') {
    const target = await made.option(kind, { metadata: GRANTS });
    const sheet = await made.read();
    const build = { ...sheet.build, [kind]: pcBuildOrigin(target) };
    return { target, body: { build, expectedRevision: sheet.revisions.build, acquire: [made.asks(target, build, 1)] }, ref: () => kind };
  }

  test.each(Object.keys(WAYS).flatMap(way => (['player', 'GM'] as const).map(by => [way, by] as const)))(
    'a %s taken by the %s gives the rest, says nothing, and Update brings the spell once shown', async (way, by) => {
      const made = await table('hidden', by);
      const token = by === 'GM' ? made.gm.token : made.owner.token;
      const { target, body, ref } = await WAYS[way](made);
      expect(JSON.stringify(body).includes(made.lineOf(target))).toBe(by === 'GM');
      expect(JSON.stringify(await made.detail(target.id, made.owner.token)).toLowerCase()).not.toContain('hidden rune');
      expect((await made.detail(target.id)).metadata.spellSuggestions?.map(spell => spell.name)).toEqual([VISIBLE, HIDDEN]);
      const saved = (await made.save(body, token).expect(200)).body as PcSheet;
      expectNothingSaid(saved);
      expect([made.names(saved), saved.build.skills.arcana?.rank]).toEqual([[VISIBLE], 'proficient']);
      await made.quiet();
      expect(await made.states()).toEqual([[], []]);
      const owner = ref(saved.build);
      // Nothing is left to ask the player. The GM's sheet keeps a row for the spell.
      expect(await made.openRows(target, owner)).toEqual([]);
      expect(await made.openRows(target, owner, made.gm.token)).toEqual([made.lineOf(target)]);

      await made.shown(true);
      expect(await made.states()).toEqual([[owner], [owner]]);
      const updated = await made.update(owner, [made.lineOf(target)], token);
      expect(made.names(updated)).toEqual([HIDDEN, VISIBLE]);
      expect(await made.states()).toEqual([[], []]);
      expect(await made.openRows(target, owner)).toEqual([]);
      await made.shown(false);
      await made.shown(true);
      expect(await made.states()).toEqual([[], []]);
    });

  test.each(['hidden', 'elsewhere', 'nowhere'] as const)('the answer has the same shape for a spell %s', async kept => {
    const made = await table(kept);
    const { body } = await WAYS.feat(made);
    for (const token of [made.owner.token, made.gm.token]) {
      const saved = token === made.gm.token ? await made.read(token) : (await made.save(body, token).expect(200)).body as PcSheet;
      expectNothingSaid(saved);
      expect(saved).not.toHaveProperty('refreshIssues');
      expect([made.names(saved), saved.build.spellSources.length, Object.values(saved.catalogStates ?? {})]).toEqual([[VISIBLE], 1, ['current', 'current']]);
      // The one spell mark is the visible spell's.
      expect(saved.build.features[0].source.applied?.filter(mark => mark.startsWith('spell.'))).toHaveLength(1);
    }
    await made.shown(true);
    const owner = `feature:${(await made.read()).build.features[0].id}`;
    expect(await made.states()).toEqual([[owner], [owner]]);
  });

  test.each([['their own record', 'player'], ['a record read before it was hidden', 'GM']] as const)('a player\'s level-up to the level that grants it goes through with %s', async (_case, record) => {
    const made = await table('hidden', record);
    const target = await made.option('class', { metadata: { ...classRules, spellSuggestions: lines([VISIBLE, 2], [HIDDEN, 2]) } });
    await made.save(made.levelTo(await made.read(), target, 1), made.owner.token).expect(200);
    await made.command({ kind: 'grantLevel', level: 2, expected: { play: (await made.read()).revisions.play } }, made.gm.token).expect(200);
    const request = made.levelTo(await made.read(made.owner.token), target, 2);
    expect(request.acquire[0].keys.includes(made.lineOf(target))).toBe(record === 'GM');
    const saved = (await made.save(request, made.owner.token).expect(200)).body as PcSheet;
    expectNothingSaid(saved);
    expect([saved.build.classes[0].level, made.names(saved)]).toEqual([2, [VISIBLE]]);
    expect(await made.openRows(target, CLASS)).toEqual([]);
    await made.shown(true);
    expect(await made.states()).toEqual([[CLASS], [CLASS]]);
    expect(made.names(await made.update(CLASS, await made.openRows(target, CLASS)))).toEqual([HIDDEN, VISIBLE]);
    expect(await made.states()).toEqual([[], []]);
  });

  test('a line ticked under "Also add" on an option already held, in a save and in an Update', async () => {
    const made = await table();
    const { target, body, ref } = await WAYS.feat(made);
    await made.shown(true);
    const [request] = (body as { acquire: PcAcquireRequest[] }).acquire;
    const line = made.lineOf(target);
    const held = (await made.save({ ...body, acquire: [{ ...request, keys: request.keys.filter(key => key !== line) }] }, made.owner.token).expect(200)).body as PcSheet;
    const owner = ref(held.build);
    // Declined while it could be taken: not offered.
    expect(await made.states()).toEqual([[], []]);
    await made.shown(false);
    const again = { optionId: target.id, featureId: held.build.features[0].id, keys: [line] };
    expectNothingSaid((await made.save({ build: held.build, expectedRevision: held.revisions.build, acquire: [again] }, made.owner.token).expect(200)).body as PcSheet);
    await made.shown(true);
    expect(await made.states()).toEqual([[owner], [owner]]);
    await made.shown(false);
    const updated = await made.update(owner, [line]);
    expectNothingSaid(updated);
    expect(made.names(updated)).toEqual([VISIBLE]);
    await made.shown(true);
    expect(await made.states()).toEqual([[owner], [owner]]);
    expect(made.names(await made.update(owner, [line]))).toEqual([HIDDEN, VISIBLE]);
  });

  test.each([['player', []], ['GM', [{ ability: 'wis', spells: [] }]]] as const)('its only spell with its own free use, by the %s\'s record: no counter; all comes with Update and casts', async (record, lists) => {
    const made = await table('hidden', record);
    const daily = { uses: 1, per: 'group', recovery: 'long' } as const;
    const target = await made.option('feat', { metadata: { spellGroups: [{ id: 'spells-1', label: 'Magic', ability: 'wis' }],
      spellSuggestions: [{ name: HIDDEN, source: 'ironvale', mode: 'innate', spellGrant: { groupId: 'spells-1', withSlot: false, daily } }] } });
    const { build, revisions } = await made.read();
    const saved = (await made.save({ build, expectedRevision: revisions.build, acquire: [made.asks(target, build, 1)] }, made.owner.token).expect(200)).body as PcSheet;
    expectNothingSaid(saved);
    expect(saved.build.spellSources).toHaveLength(lists.length);
    expect(saved.build.spellSources).toMatchObject(lists);
    expect([saved.build.pools, saved.calculated.pools, saved.calculated.spells]).toEqual([[], [], []]);
    // The sheet saves and rests without it.
    const same = (await made.save({ build: saved.build, expectedRevision: saved.revisions.build }, made.owner.token).expect(200)).body as PcSheet;
    await made.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: same.revisions.build, play: same.revisions.play } }).expect(200);

    await made.shown(true);
    const owner = `feature:${saved.build.features[0].id}` as const;
    expect(await made.states()).toEqual([[owner], [owner]]);
    const now = await made.read();
    const keys = resolveAcquirePlan(await made.detail(target.id, made.owner.token), { build: now.build, characterLevel: 1, featureId: now.build.features[0].id }).lines
      .filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    const updated = await made.update(owner, keys);
    expect(updated.build.spellSources).toMatchObject([{ ability: 'wis', spells: [{ name: HIDDEN }] }]);
    expect(updated.build.spellSources).toHaveLength(1);
    const [spell] = updated.calculated.spells;
    const cast = (await made.command({ kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, payment: { kind: 'freeUse', poolId: spell.freeUsePoolId! },
      expected: { build: updated.revisions.build, play: updated.revisions.play } }).expect(200)).body as PcSheet;
    expect(cast.calculated.pools.map(pool => pool.current)).toEqual([0]);
  });

  test.each(['player', 'GM'] as const)('a package switched to one whose spell is hidden, by the %s\'s record, gives up the old spell and its use, and Update brings the new one', async record => {
    const made = await table('hidden', record);
    const daily = { uses: 1, per: 'group', recovery: 'long' } as const;
    const packages = [{ id: 'veil', label: 'Veil', spell: VISIBLE }, { id: 'deep', label: 'Deep', spell: HIDDEN }];
    const target = await made.option('feat', { metadata: {
      groups: [{ id: 'spell-package', label: 'Package', alternatives: packages.map(({ id, label }) => ({ id, label })) }],
      spellGroups: packages.map(({ id, label }) => ({ id, label, ability: 'wis' as const, branch: { groupId: 'spell-package', alternativeId: id } })),
      spellSuggestions: packages.map(({ id, spell }) => ({ name: spell, source: 'ironvale', mode: 'innate' as const, spellGrant: { groupId: id, withSlot: false, daily } })),
    } });
    const branch = (id: string): PcFeatureChoice => ({ key: 'branch.spell-package', selections: [{ key: id, label: id }] });
    const ask = (build: PcBuild, id: string) => ({ optionId: target.id, featureId: FEAT, selections: [branch(id)],
      keys: resolveAcquirePlan(target, { build, characterLevel: 1, featureId: FEAT, selections: [branch(id)] }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) });
    const { build, revisions } = await made.read();
    const feature = { id: FEAT, category: 'feat' as const, source: { name: target.name, catalogId: target.id }, name: target.name, choices: [branch('veil')], paragraphs: [] };
    const first = { ...build, features: [feature] };
    const held = (await made.save({ build: first, expectedRevision: revisions.build, acquire: [ask(first, 'veil')] }, made.owner.token).expect(200)).body as PcSheet;
    expect([made.names(held), held.build.pools.length]).toEqual([[VISIBLE], 1]);
    const next = { ...held.build, features: held.build.features.map(entry => ({ ...entry, choices: [branch('deep')] })) };
    const request = ask(next, 'deep');
    expect(request.keys).toHaveLength(record === 'GM' ? 1 : 0);
    const switched = (await made.save({ build: next, expectedRevision: held.revisions.build, acquire: [request] }, made.owner.token).expect(200)).body as PcSheet;
    expectNothingSaid(switched);
    expect([made.names(switched), switched.build.pools]).toEqual([[], []]);
    await made.shown(true);
    expect(await made.states()).toEqual([[`feature:${FEAT}`], [`feature:${FEAT}`]]);
    const updated = await made.update(`feature:${FEAT}`, await made.openRows(target, `feature:${FEAT}`));
    expect([made.names(updated), updated.build.pools.length, await made.states()]).toEqual([[HIDDEN], 1, [[], []]]);
  });

  test('a line that waits for a hand-made package question, ticked by hand, is offered once shown, also after an Update between', async () => {
    const made = await table();
    const target = await made.option('feat', { metadata: { spellSuggestions: lines([VISIBLE], [HIDDEN]) },
      choices: [{ kind: 'manual', key: 'spell-package', label: 'Package', text: 'Choose one package.' }] });
    const { build, revisions } = await made.read();
    const own = `${target.id}:feature:${target.id}`;
    const saved = (await made.save({ build, expectedRevision: revisions.build, acquire: [{ optionId: target.id,
      keys: [own, `${target.id}:spellSource:own`, made.lineOf(target)] }] }, made.owner.token).expect(200)).body as PcSheet;
    expectNothingSaid(saved);
    const owner = `feature:${saved.build.features[0].id}` as const;
    await made.edit(target.id, { description: 'Greater runes.' });
    await made.update(owner, []);
    await made.quiet();
    await made.shown(true);
    // The spell of the package not ticked is never offered.
    expect(await made.states()).toEqual([[owner], [owner]]);
    expect(made.names(await made.update(owner, [made.lineOf(target)]))).toEqual([HIDDEN]);
    expect(await made.states()).toEqual([[], []]);
  });

  test.each(['player', 'GM'] as const)('a spell the %s picks is still refused, and nothing is saved', async by => {
    const made = await table();
    const [hidden] = (await asToken(made.http.get(`/api/dnd5e/spells?campaignId=${made.campaign.id}`), made.gm.token).expect(200)).body.spells
      .filter((spell: { name: string }) => spell.name === HIDDEN) as { id: number }[];
    const target = await made.option('feat', { metadata: GRANTS, choices: [{ kind: 'spell', key: 'pick', label: 'Spell', count: 1, filter: { levels: [1] } }] });
    const { build, revisions } = await made.read();
    const selections = [{ key: 'pick', selections: [{ key: 'pick', label: 'A rune', spellId: hidden.id }] }];
    const refused = await made.save({ build, expectedRevision: revisions.build, acquire: [made.asks(target, build, 1, selections)] },
      by === 'GM' ? made.gm.token : made.owner.token).expect(400);
    expect(refused.body.details).toMatchObject([{ path: 'acquire.0.selections.0.selections.0.spellId' }]);
    expect(JSON.stringify(refused.body)).not.toContain(HIDDEN);
    expect((await made.read()).revisions).toEqual(revisions);
  });

  test('a held spell hidden later stays through a save, an Update and a level-up, and nothing asks about it', async () => {
    const made = await table();
    await made.shown(true);
    const target = await made.option('class', { metadata: { ...classRules, spellSuggestions: lines([VISIBLE], [HIDDEN]) } });
    await made.save(made.levelTo(await made.read(), target, 1), made.owner.token).expect(200);
    await made.shown(false);
    const own = await made.detail(target.id, made.owner.token);
    expect(JSON.stringify(own).toLowerCase()).not.toContain('hidden rune');
    const holds = async () => {
      expect(made.names(await made.read())).toEqual([HIDDEN, VISIBLE]);
      expect([await made.openRows(target, CLASS), await made.states()]).toEqual([[], [[], []]]);
    };
    await holds();
    const sheet = await made.read();
    await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, story: { ...sheet.build.story, notes: 'Later' } } }, made.owner.token).expect(200);
    await holds();
    await made.edit(target.id, { description: 'Greater runes.' });
    const updated = await made.update(CLASS, []);
    expect(updated).not.toHaveProperty('refreshIssues');
    await holds();
    await made.command({ kind: 'grantLevel', level: 2, expected: { play: (await made.read()).revisions.play } }, made.gm.token).expect(200);
    await made.save(made.levelTo(await made.read(), await made.detail(target.id, made.owner.token), 2), made.owner.token).expect(200);
    expect((await made.read()).build.classes[0].level).toBe(2);
    await holds();
  });

  test('a class feature whose only class-bound spell is hidden still records its class, and Update brings the spell', async () => {
    const made = await table();
    const parent = await made.option('class', { metadata: classRules });
    await made.save(made.levelTo(await made.read(), parent, 1), made.owner.token).expect(200);
    const target = await made.option('classFeature', { parentId: parent.id, level: 1, metadata: {
      spellGroups: [{ id: 'spells-1', label: 'Magic', ability: 'wis' }],
      spellSuggestions: [{ name: HIDDEN, source: 'ironvale', mode: 'innate', level: 1,
        spellGrant: { groupId: 'spells-1', withSlot: false, levelBasis: 'classLevel', daily: { uses: 1, per: 'group', recovery: 'long' } } }],
    } });
    expect(target.metadata.spellSuggestions).toEqual([]);
    const { build, revisions } = await made.read();
    // The player's record holds nothing bound to a class, so the request names none.
    const saved = (await made.save({ build, expectedRevision: revisions.build,
      acquire: [{ optionId: target.id, keys: [`${target.id}:feature:${target.id}`] }] }, made.owner.token).expect(200)).body as PcSheet;
    expectNothingSaid(saved);
    const feature = saved.build.features.find(entry => entry.source.catalogId === target.id)!;
    expect(feature.classId).toBe(ID);
    const owner = `feature:${feature.id}` as const;
    expect(await made.openRows(target, owner)).toEqual([]);
    await made.shown(true);
    expect(await made.states()).toEqual([[owner], [owner]]);
    expect(made.names(await made.update(owner, await made.openRows(target, owner)))).toEqual([HIDDEN]);
    expect(await made.states()).toEqual([[], []]);
  });

  test('two grants of one spell keep their own lines in a player\'s record', async () => {
    const made = await table();
    const grant = (level: number) => ({ name: VISIBLE, source: 'ironvale', mode: 'innate' as const, level, spellGrant: { groupId: 'spells-1', withSlot: false, levelBasis: 'characterLevel' as const } });
    const target = await made.option('feat', { metadata: { spellGroups: [{ id: 'spells-1', label: 'Magic', ability: 'wis' }],
      spellSuggestions: [{ ...grant(1), name: HIDDEN }, grant(1), { ...grant(3), name: HIDDEN }, grant(3)] } });
    const keys = (option: PcCatalogOptionDetail, build: PcBuild) => resolveAcquirePlan(option, { build, characterLevel: 3 }).lines
      .filter(line => line.kind === 'spell' && line.label === VISIBLE).map(line => line.key);
    const { build } = await made.read();
    const own = keys(target, build);
    expect(own).toHaveLength(2);
    expect(new Set(own).size).toBe(2);
    expect(own).toEqual(keys(await made.detail(target.id), build));
  });

  describe('a grant that gives a different spell when its own is known', () => {
    const NEUTRAL = 'The spell this option names';
    const KEY = 'branch.granted-rune';
    const ASKED = 'other-known';
    /** The shape of Illusionist and Light Bringer: the package that names the spell is labelled with it. */
    const pair = {
      metadata: {
        groups: [{ id: 'granted-rune', label: `${HIDDEN}, or another rune if you know it`, alternatives: [{ id: 'named', label: HIDDEN }, { id: 'other', label: 'A different rune' }] }],
        spellGroups: [{ id: 'named', label: HIDDEN, branch: { groupId: 'granted-rune', alternativeId: 'named' } },
          { id: 'other', label: 'A different rune', branch: { groupId: 'granted-rune', alternativeId: 'other' } }],
        spellSuggestions: [{ name: HIDDEN.toLowerCase(), source: 'ironvale', group: HIDDEN, mode: 'known' as const, spellGrant: { groupId: 'named' } }, ...lines(['Lost Rune'], [VISIBLE])],
      },
      choices: [{ kind: 'spell' as const, key: ASKED, label: `Choose a rune other than ${HIDDEN}`, count: 1, mode: 'known' as const, filter: { levels: [1] },
        branch: { groupId: 'granted-rune', alternativeId: 'other' }, spellGrant: { groupId: 'other' } }],
    };
    const branch = (id: string): PcFeatureChoice => ({ key: KEY, selections: [{ key: id, label: id }] });
    const pick = (spellId: number): PcFeatureChoice => ({ key: ASKED, selections: [{ key: 'pick', label: 'A rune', spellId }] });
    type Taken = { target: PcCatalogOptionDetail; ref: PcOriginRef; answers: (sheet: PcSheet) => PcFeatureChoice[]; send: (selections: PcFeatureChoice[], token?: string) => Promise<Awaited<ReturnType<Table['save']>>> };

    /** Takes the option, or answers it again once held, as the client sends it. */
    const TAKEN: Record<string, (made: Table) => Promise<Taken>> = {
      feat: async made => {
        const target = await made.option('feat', pair);
        const answers = (sheet: PcSheet) => sheet.build.features.find(feature => feature.id === FEAT)?.choices ?? [];
        const send = async (selections: PcFeatureChoice[], token = made.owner.token) => {
          const { build, revisions } = await made.read(token);
          const feature = { id: FEAT, category: 'feat' as const, source: { name: target.name, catalogId: target.id }, name: target.name, choices: selections, paragraphs: [] };
          const held = build.features.some(entry => entry.id === FEAT);
          const next: PcBuild = { ...build, features: held ? build.features.map(entry => entry.id === FEAT ? { ...entry, choices: selections } : entry) : [feature] };
          return made.save({ build: next, expectedRevision: revisions.build, acquire: [{ ...made.asks(target, next, 1, selections), featureId: FEAT,
            keys: resolveAcquirePlan(target, { build: next, characterLevel: 1, featureId: FEAT, selections }).lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) }] }, token);
        };
        return { target, ref: `feature:${FEAT}`, answers, send };
      },
      subclass: async made => {
        const parent = await made.option('class', { metadata: classRules });
        const target = await made.option('subclass', { parentId: parent.id, ...pair });
        await made.save(made.levelTo(await made.read(), parent, 1)).expect(200);
        const answers = (sheet: PcSheet) => sheet.build.classes[0].subclass?.choices ?? [];
        const send = async (selections: PcFeatureChoice[], token = made.owner.token) => {
          const { build, revisions } = await made.read(token);
          const [entry] = build.classes;
          const next: PcBuild = { ...build, classes: [{ ...entry, subclass: entry.subclass ?? pcBuildOrigin(target) }] };
          return made.save({ build: next, expectedRevision: revisions.build, acquire: [{ ...made.asks(target, next, 1, selections) }] }, token);
        };
        return { target, ref: `subclass:${ID}`, answers, send };
      },
    };
    const quietly = (value: unknown) => expect(JSON.stringify(value).toLowerCase()).not.toContain(HIDDEN.toLowerCase());

    test('a player\'s record names it nowhere while hidden and keeps both packages; the GM\'s is complete', async () => {
      const made = await table();
      const target = await made.option('feat', pair);
      quietly(target);
      const { metadata, choices } = target;
      expect(metadata.groups).toEqual([{ id: 'granted-rune', label: `${NEUTRAL}, or another rune if you know it`,
        alternatives: [{ id: 'named', label: NEUTRAL }, { id: 'other', label: 'A different rune' }] }]);
      expect(metadata.spellGroups?.map(({ id, label }) => [id, label])).toEqual([['named', NEUTRAL], ['other', 'A different rune']]);
      expect(metadata.spellSuggestions?.map(spell => spell.name)).toEqual([VISIBLE]);
      expect(choices.map(({ key, label }) => [key, label])).toEqual([[ASKED, 'Choose a rune other than the spell this option names']]);
      const full = await made.detail(target.id);
      expect([full.metadata.groups, full.metadata.spellGroups, full.choices]).toEqual([pair.metadata.groups, pair.metadata.spellGroups, pair.choices]);
      expect(full.metadata.spellSuggestions).toEqual(pair.metadata.spellSuggestions);
      // Shown, a player reads what the GM does. What the record says of the pair is the same either way.
      await made.shown(true);
      const shown = await made.detail(target.id, made.owner.token);
      expect([shown.metadata.groups, shown.choices]).toEqual([pair.metadata.groups, pair.choices]);
      expect(Object.keys(shown).sort()).toEqual(Object.keys(target).sort());
      expect(shown.spellPairs).toEqual(target.spellPairs);
    });

    test('a neutral label stays, and the option\'s printed prose too', async () => {
      const made = await table();
      const label = 'Spell package 1';
      const target = await made.option('feat', { ...pair, description: `You learn ${HIDDEN}.`, metadata: { ...pair.metadata,
        groups: [{ id: 'granted-rune', label: 'Spell package', alternatives: [{ id: 'named', label }, { id: 'other', label: 'Spell package 2' }] }],
        spellGroups: pair.metadata.spellGroups.map(group => group.id === 'named' ? { ...group, label } : group) } });
      expect(target.metadata.groups).toEqual([{ id: 'granted-rune', label: 'Spell package', alternatives: [{ id: 'named', label }, { id: 'other', label: 'Spell package 2' }] }]);
      expect(target.sections[0].text).toBe(`You learn ${HIDDEN}.`);
      quietly({ ...target, sections: [] });
    });

    test.each(Object.keys(TAKEN).flatMap(way => (['player', 'GM'] as const).map(by => [way, by] as const)))(
      'a %s taken by the %s on the named package: nothing says the name until shown, then Update brings the spell and the label', async (way, by) => {
        const made = await table('hidden', by);
        const token = by === 'GM' ? made.gm.token : made.owner.token;
        const { target, ref, answers, send } = await TAKEN[way](made);
        const saved = (await send([branch('named')], token)).body as PcSheet;
        quietly(saved);
        expect(answers(saved)).toEqual([{ key: KEY, selections: [{ key: 'named', label: NEUTRAL }] }]);
        await made.quiet();
        expect([made.names(saved), await made.openRows(target, ref), await made.states()]).toEqual([[VISIBLE], [], [[], []]]);
        await made.shown(true);
        expect(await made.states()).toEqual([[ref], [ref]]);
        const updated = await made.update(ref, await made.openRows(target, ref), token);
        expect(made.names(updated)).toEqual([HIDDEN, VISIBLE]);
        expect([answers(updated)[0].selections[0].label, await made.states()]).toEqual([HIDDEN, [[], []]]);
      });

    test('the player can switch to a different spell, and Update offers nothing then', async () => {
      const made = await table();
      const { answers, send } = await TAKEN.feat(made);
      const lone = await made.createSpell('Lone Rune');
      expect((await send([branch('named')])).status).toBe(200);
      const switched = await send([branch('other'), pick(lone)]);
      expect([switched.status, made.names(switched.body as PcSheet)]).toEqual([200, ['Lone Rune', VISIBLE]]);
      quietly(switched.body);
      expect(answers(switched.body as PcSheet).map(answer => answer.selections[0].label)).toEqual(['A different rune', 'Lone Rune']);
      await made.shown(true);
      expect(await made.states()).toEqual([[], []]);
    });

    test.each(['player', 'GM'] as const)('the hidden spell sent by the %s as the different one is refused as any other hidden spell', async by => {
      const made = await table();
      const token = by === 'GM' ? made.gm.token : made.owner.token;
      const { send } = await TAKEN.feat(made);
      const hidden = ((await asToken(made.http.get(`/api/dnd5e/spells?campaignId=${made.campaign.id}`), made.gm.token).expect(200)).body.spells as { id: number; name: string }[])
        .find(spell => spell.name === HIDDEN)!;
      const secret = await made.createSpell('Other Secret', true);
      const [named, any] = [await send([branch('other'), pick(hidden.id)], token), await send([branch('other'), pick(secret)], token)];
      expect([named.status, any.status]).toEqual([400, 400]);
      expect(named.body).toEqual(any.body);
      quietly(named.body);
    });

    // To refuse a spell the player can see would say that it is the one named.
    test('a printing the player can see of the hidden spell is taken as any other, and refused by name once the named one is shown', async () => {
      const made = await table();
      const { send } = await TAKEN.feat(made);
      const reprint = await made.createSpell(HIDDEN, false, 1, false, 'REPRINT');
      await made.shown(true);
      const refused = await send([branch('other'), pick(reprint)]);
      expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining(`grants ${HIDDEN} in its other package`)]);
      await made.shown(false);
      const taken = await send([branch('other'), pick(reprint)]);
      expect([taken.status, made.names(taken.body as PcSheet)]).toEqual([200, [HIDDEN, VISIBLE]]);
    });

    test('an answer Update drops while hidden does not name it', async () => {
      const made = await table();
      const { target, ref, send } = await TAKEN.feat(made);
      const lone = await made.createSpell('Lone Rune');
      expect((await send([branch('other'), pick(lone)])).status).toBe(200);
      await made.edit(target.id, { choices: [{ ...pair.choices[0], filter: { levels: [2] } }] });
      const updated = await made.update(ref, []);
      expect(updated.refreshIssues?.map(issue => issue.message)).toEqual([expect.stringMatching(/^Choose a rune other than the spell this option names no longer fits/)]);
      quietly(updated);
    });

    test('a name the sheet held before the spell was hidden stays', async () => {
      const made = await table('hidden', 'GM');
      const { answers, send } = await TAKEN.feat(made);
      await made.shown(true);
      expect((await send([branch('named')])).status).toBe(200);
      await made.shown(false);
      const sheet = await made.read(made.owner.token);
      const saved = (await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, story: { ...sheet.build.story, notes: 'Later' } } }, made.owner.token).expect(200)).body as PcSheet;
      expect([made.names(saved), answers(saved)[0].selections[0].label]).toEqual([[HIDDEN, VISIBLE], HIDDEN]);
    });

    test('two packages that only look like such a pair without their hidden spells are none', async () => {
      const made = await table();
      const { metadata, choices } = pair;
      const target = await made.option('feat', { metadata: { ...metadata,
        spellSuggestions: [{ ...metadata.spellSuggestions[0], name: VISIBLE }, { ...metadata.spellSuggestions[0], spellGrant: { groupId: 'other' } }] }, choices });
      expect(target.metadata.spellSuggestions?.map(spell => spell.name)).toEqual([VISIBLE]);
      expect(target.spellPairs).toEqual([]);
      expect(pcSiblingNamedSpells(target, target.choices[0]).size).toBe(0);
    });
  });
});
