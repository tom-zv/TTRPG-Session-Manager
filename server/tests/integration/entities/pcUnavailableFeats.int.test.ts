import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import { describe, expect, test } from 'vitest';
import type { PcAcquireRequest, PcFeature, PcFeatureId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { pcUnavailableFeat } from 'shared/domain/encounters/dnd5e/pcAcquire/branches.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pinnedWorld } from '../../support/pinnedPcCatalog.js';

// A background whose printed feat the import leaves out, or the campaign hides, says so and names nothing. The records are
// the pinned 5etools ones (01b77a4f: backgrounds.json, feats.json), trimmed to what the importer reads.

const NOTICE = 'Choose a feat: none of its options is available here';
const phb = { name: 'Tough', source: 'PHB', page: 170, entries: ['Your hit point maximum increases by an amount equal to twice your level when you gain this feat.'] };
const xphb = { name: 'Tough', source: 'XPHB', page: 202, category: 'O', entries: ['Your Hit Point maximum increases by an amount equal to twice your character level when you gain this feat.'] };
const wildspacer = { name: 'Wildspacer', source: 'AAG', page: 8, feats: [{ 'tough|phb': true }], skillProficiencies: [{ athletics: true, survival: true }], entries: [
  { type: 'entries', name: 'Feature: Wildspace Adaptation', entries: ['You gain the {@feat Tough} feat.'] },
] };
const hermit = { name: 'Hermit', source: 'PHB', page: 134, skillProficiencies: [{ medicine: true, religion: true }], entries: [{ type: 'entries', name: 'Feature: Discovery', entries: ['A unique discovery.'] }] };

async function world(feats: object[]) {
  const made = await pinnedWorld({ backgrounds: [wildspacer, hermit], feats });
  const { option, read, save, runeguard, levelTo, owner, gm, detail } = made;
  const background = await option('background', 'Wildspacer');
  const tokens = { player: owner.token, gm: gm.token };
  /** What each viewer's Origin says of the held background's feat. */
  const said = async () => Object.fromEntries(await Promise.all(Object.entries(tokens).map(async ([who, token]) => {
    const [sheet, seen] = [await read(token), await detail(background.id, token)];
    return [who, pcUnavailableFeat(seen, { held: sheet.featureCatalog?.[background.id]?.grantedFeatsHeld })];
  })));
  /** A level-5 character with 39 maximum HP takes the background with everything its plan offers the player. */
  const take = async (): Promise<PcSheet> => {
    const { option: warden } = await runeguard();
    await save(levelTo(await read(), warden, 5)).expect(200);
    const levelled = await read();
    await save({ expectedRevision: levelled.revisions.build, build: levelled.build, entity: { hp: 39 } }).expect(200);
    const sheet = await read();
    const seen = await detail(background.id, owner.token);
    const build = { ...sheet.build, background: pcBuildOrigin(seen) };
    const granted = seen.references.filter(({ relation, option: target }) => relation === 'grant' && target.kind === 'feat').map(({ option: target }) => target.id);
    const acquire: PcAcquireRequest[] = [made.asks({ build, entity: sheet.entity }, seen)];
    for (const id of granted) acquire.push(made.asks({ build, entity: sheet.entity }, await detail(id, owner.token)));
    await save({ expectedRevision: sheet.revisions.build, build, acquire }, owner.token).expect(200);
    return read();
  };
  const withFeature = async (feature: PcFeature) => {
    const sheet = await read(gm.token);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [...sheet.build.features, feature] } }, gm.token).expect(200);
  };
  return { ...made, background, tokens, said, take, withFeature };
}
const feat = (source: PcFeature['source']): PcFeature =>
  ({ id: `own-${source.catalogId ?? 'typed'}` as PcFeatureId, name: 'Tough', source, category: 'feat', choices: [], paragraphs: ['Hardy.'] });

/** A choice of the background's own: not the 2014 substitute for one of its fixed skills or tools (C14-6). */
const notSubstitute = (choice: PcCatalogOptionDetail['choices'][number]) => !(choice.kind === 'proficiency' && choice.substituteFor);

describe('a background whose printed feat is not available', () => {
  test('left out by the import: the notice at 39 HP, and the other printing is never offered or counted as it', async () => {
    const { take, said, background, option, detail, tokens, withFeature } = await world([xphb]);
    const other = await option('feat', 'Tough');
    const held = await take();
    expect([held.vitals.fullHp, await said()]).toEqual([39, { player: NOTICE, gm: NOTICE }]);
    for (const token of Object.values(tokens)) {
      const { references, choices, unavailableFeat } = await detail(background.id, token);
      expect([references, choices.filter(notSubstitute), unavailableFeat]).toEqual([[], [], true]);
    }
    expect(JSON.stringify(await detail(background.id, tokens.player))).not.toContain('feat:tough');
    // The XPHB feat taken by hand is another feat, and a typed one has no link.
    await withFeature(feat({ name: 'Tough', book: 'XPHB', catalogId: other.id }));
    await withFeature(feat({ name: 'Tough' }));
    expect(await said()).toEqual({ player: NOTICE, gm: NOTICE });
  });

  test('hidden in the campaign: the player reads the notice and nothing of the feat; shown again it is given at 49 HP', async () => {
    const { hide, option, take, said, background, detail, tokens, read, save } = await world([phb]);
    const tough = await option('feat', 'Tough');
    await hide(tough.id);
    const held = await take();
    expect([held.vitals.fullHp, await said()]).toEqual([39, { player: NOTICE, gm: NOTICE }]);
    const player = [await detail(background.id, tokens.player), await read(tokens.player)];
    expect(JSON.stringify(player)).not.toMatch(/Tough/);
    expect(player[0]).toMatchObject({ unavailableFeat: true, references: [] });
    expect((player[0] as PcCatalogOptionDetail).choices.filter(notSubstitute)).toEqual([]);

    // Asked for by ID, it is refused without its name.
    const sheet = await read();
    const refused = await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: background.id, keys: [`${background.id}:feature:${tough.id}`] }] }, tokens.player);
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).not.toContain('Tough');

    await hide(tough.id, false);
    expect(await said()).toEqual({ player: undefined, gm: undefined });
  });

  test('available: 49 HP and no notice, also once it is hidden after it was given', async () => {
    const { take, said, hide, option, read, tokens } = await world([phb]);
    const held = await take();
    expect([held.vitals.fullHp, await said()]).toEqual([49, { player: undefined, gm: undefined }]);
    const tough = await option('feat', 'Tough');
    await hide(tough.id);
    expect(await said()).toEqual({ player: undefined, gm: undefined });
    const player = await read(tokens.player);
    expect([player.vitals.fullHp, player.featureCatalog?.[tough.id]]).toEqual([49, undefined]);
  });

  test('hidden: goes once the linked feat is on the character and comes back when it is taken off; a typed one does not count', async () => {
    const { take, said, hide, option, withFeature, read, save, gm } = await world([phb]);
    const tough = await option('feat', 'Tough');
    await hide(tough.id);
    await take();
    await withFeature(feat({ name: 'Tough' }));
    expect(await said()).toEqual({ player: NOTICE, gm: NOTICE });
    await hide(tough.id, false);
    await withFeature(feat({ name: 'Tough', book: 'PHB', catalogId: tough.id }));
    await hide(tough.id);
    expect(await said()).toEqual({ player: undefined, gm: undefined });
    const sheet = await read(gm.token);
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: sheet.build.features.filter(({ source }) => source.catalogId !== tough.id) } }, gm.token).expect(200);
    expect(await said()).toEqual({ player: NOTICE, gm: NOTICE });
  });

  test('beside a feat choice: only the feat granted outright is said to be missing, and holding it is enough', async () => {
    const { create, detail, hide, option, read, save, withFeature, tokens } = await world([phb]);
    const tough = await option('feat', 'Tough');
    const other = await create({ kind: 'feat', name: 'Lucky', description: 'Luck.' });
    const both = await detail((await create({ kind: 'background', name: 'Drifter', description: 'Adrift.',
      references: [tough, other].map(({ id }) => ({ relation: 'grant' as const, optionId: id })),
      choices: [{ kind: 'catalog', key: 'feat', label: 'Feat', count: 1, optionIds: [other.id] }] })).id);
    const sheet = await read();
    await save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, background: pcBuildOrigin(both) } }).expect(200);
    const held = async () => (await read(tokens.player)).featureCatalog?.[both.id]?.grantedFeatsHeld;
    expect(await held()).toBeUndefined();
    await withFeature(feat({ name: 'Tough', book: 'PHB', catalogId: tough.id }));
    await hide(tough.id);
    expect([(await detail(both.id, tokens.player)).unavailableFeat, await held()]).toEqual([true, true]);
  });

  test('a background that prints no feat says nothing', async () => {
    const { option, detail, tokens } = await world([]);
    expect(await detail((await option('background', 'Hermit')).id, tokens.player)).not.toHaveProperty('unavailableFeat');
  });
});
