import { existsSync } from 'node:fs';
import type { RowDataPacket } from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import type { SpellCreateRequest, Spell } from 'shared/domain/dnd5e/spell.js';
import type { PcCatalogCreateInput, PcCatalogOptionDetail, PcCatalogSuggestion } from 'shared/DTO/pcCatalog/types.js';
import type { PcChangeEntity } from 'shared/DTO/pcSheets/changePlan.js';
import type { PcAcquireRequest, PcAttack, PcBuild, PcClassId, PcFeatureChoice, PcFeatureId, PcManualPoolId, PcSheet, PcSheetConflict, PcSpell, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import { pcAcquiredTrim, pcPlanUnprepared, resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { pcAcquireChoices } from 'shared/domain/encounters/dnd5e/pcAcquire/choices.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { isPcMissingLine, pcReviewLines, pcUntickedLines } from 'shared/domain/encounters/dnd5e/pcAcquire/turnedDown.js';
import { refreshPcOrigin, withoutFeature } from 'shared/domain/encounters/dnd5e/pcAcquire/refresh.js';
import { pcSpellMarks } from 'shared/domain/encounters/dnd5e/pcSpellGrants.js';
import { calculatePcSheetPreview, previewPcSheetCommand } from 'shared/domain/encounters/dnd5e/pcResources.js';
import { dnd5ePool } from 'src/db.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';
import { ID, classRules, previewClassRules, setup } from '../../support/pcAcquireSetup.js';

// The finished level's own draft and status, without its choosers' components or Origin's rows.
const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/build/BackgroundCustom.js', () => ({ owedParts: () => ({ owed: [] }) }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/build/originRows.js', () => ({ openOriginRows: () => [] }));
type Catalog = { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> };
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object, catalog: Catalog) => { requests: PcAcquireRequest[]; nodes: { removes?: string[] }[] };
type OpenDecisions = (build: PcBuild, entity: PcSheet['entity'], catalog: Catalog) => {
  decisions: { choice?: { key: string } }[];
  answered: { stop: string; optionId?: number; featureId?: PcFeatureId; classId?: PcClassId; values: string[] }[];
};
/** What the stop of a later level offers under "You can also replace", drawn by the client's own component. */
async function laterLevel(answered: object[], sheet: PcSheet, level: number): Promise<string> {
  const client = createRequire(new URL('../../../../client/package.json', import.meta.url));
  const { createElement } = client('react') as typeof import('../../../../client/node_modules/@types/react/index.js');
  const { renderToStaticMarkup } = client('react-dom/server') as { renderToStaticMarkup: (node: unknown) => string };
  const { BuildPicksContext, StopPicksContext, ClassPicks } = await import(/* @vite-ignore */ `${CLIENT}/build/heldPicks.js`);
  const { PcSheetAdapterContext } = await import(/* @vite-ignore */ `${CLIENT}/adapter.js`);
  return renderToStaticMarkup(createElement(PcSheetAdapterContext.Provider, { value: { sheet } },
    createElement(BuildPicksContext.Provider, { value: { answered, go: () => {} } },
      createElement(StopPicksContext.Provider, { value: { level, classId: ID } }, createElement(ClassPicks)))));
}

describe.skipIf(!existsSync(pinnedData))('Dread Allegiance', () => {
  const oldPick = 'spells-1-innate-3-1';
  const gods = [
    ['bane-minor-illusion', 'Minor Illusion', 'psychic'],
    ['bhaal-blade-ward', 'Blade Ward', 'poison'],
    ['myrkul-chill-touch', 'Chill Touch', 'necrotic'],
  ];
  const choose = (key: string) => [picks('branch.dread-allegiance', [key, key])];
  const records = () => ({ classFile: pinnedClasses(['rogue', 'XPHB', 'Scion of the Three|FRHoF'], ['rogue', 'WoW']), throughLevel: 3 });

  async function scion(source: string, earlier?: Parameters<typeof pinnedWorld>[1]) {
    const data = records();
    const app = await pinnedWorld(data, earlier);
    const spells = await Promise.all(gods.map(([, name]) => app.createSpell(name, false, 0, false, 'XPHB')));
    const options = await app.previewOptions();
    const rogue = options.find(row => row.kind === 'class' && row.source === source)!;
    const subclass = options.find(row => row.kind === 'subclass')!;
    const entry = options.find(row => row.kind === 'subclassFeature' && row.name === subclass.name)!;
    const dread = options.find(row => row.name === 'Dread Allegiance')!;
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, rogue, 3);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    const sheet = { ...start, build };
    // Include an older feature taken directly, before it followed a class through its spells.
    const take = (answers?: PcFeatureChoice[], feature: 'given' | 'direct' | 'open' | 'absent' = 'given') => app.saved([...acquire,
      app.asks(sheet, subclass, answers), ...(['given', 'open'].includes(feature) ? [app.asks(sheet, entry)] : []),
      ...(['given', 'direct'].includes(feature) ? [app.asks(sheet, dread, choose(gods[0][0]))] : [])], { build });
    return { ...app, take, data, options, subclass, dread, spells };
  }

  test.each(['XPHB', 'WoW'])('a %s Rogue chooses once, changes both benefits after resting and undoes only the Scion grant', async source => {
    const app = await scion(source);
    let sheet = await app.take();
    const feature = sheet.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const context = { build: sheet.build, classId: ID, characterLevel: 3, answered: true };
    const questions = [app.subclass, app.dread].flatMap(option => pcAcquireChoices(option, context));
    expect(questions.map(choice => choice.key)).toEqual(['branch.dread-allegiance']);
    const wrong = picks(oldPick, ['picked', 'Blade Ward', { spellId: app.spells[1] }]);
    await app.refused([app.asks(sheet, app.subclass, [wrong])]);
    expect(sheet.build.spellSources).toMatchObject([{ ability: 'int', spells: [{ spellId: app.spells[0] }] }]);
    expect(sheet.entity.resistances?.map(row => row.damageType)).toEqual(['psychic']);
    const independent = { ...sheet.build.spellSources[0].spells[0], id: 'own-illusion' as PcSpell['id'], note: 'From my teacher' };
    sheet.build.spellSources[0].spells.push(independent);
    sheet = await app.saved([], { build: sheet.build });
    for (const [index, [god, , resistance]] of gods.entries()) {
      if (index === 0) continue;
      await app.command({ kind: 'rest', expected: sheet.revisions, rest: { kind: 'long', completed: true } }).expect(200);
      const rested = await app.read();
      sheet = await app.saved([app.asks(rested, app.dread, choose(god), feature.id)]);
      expect(sheet.entity.resistances?.map(row => row.damageType)).toEqual([resistance]);
      expect(sheet.build.spellSources).toMatchObject([{ ability: 'int', spells: [independent, { spellId: app.spells[index] }] }]);
    }
    const undone = await app.undo(3, app.options);
    expect(undone.entity.resistances).toEqual([]);
    expect(undone.build.spellSources.flatMap(row => row.spells)).toEqual([independent]);
  });

  // The two rows as imported before Dread Allegiance owned the cantrip.
  const groupId = 'dread-allegiance';
  const earlier = {
    'subclass:scion of the three|rogue|xphb|frhof': {
      metadata: { subclassEntryLevel: 3, spellcastingAbility: 'int', spellGroups: [{ id: 'spells-1', label: 'Spell package 1', ability: 'int' }] },
      choices: [{ kind: 'spell', key: oldPick, label: 'Choose spells', count: 1, level: 3, mode: 'innate',
        filter: { names: gods.map(([, name]) => name.toLowerCase()) }, spellGrant: { groupId: 'spells-1', levelBasis: 'classLevel' } }],
    },
    'subclassFeature:dread allegiance|rogue|xphb|scion of the three|frhof|3|frhof': {
      metadata: {
        groups: [{ id: groupId, label: 'Choose one of the Dead Three (can change after a Long Rest)',
          alternatives: gods.map(([id, name], i) => ({ id, label: `${['Bane', 'Bhaal', 'Myrkul'][i]} (${name})` })) }],
        defenses: gods.map(([alternativeId, , value]) => ({ category: 'resistances', value, branch: { groupId, alternativeId } })),
      },
    },
  } satisfies NonNullable<Parameters<typeof pinnedWorld>[1]>;

  test.each([
    ['XPHB', 0, true], ['WoW', 0, false], ['XPHB', 1, false], ['WoW', 1, true],
  ] as const)('a %s Scion with Bane and old pick %i reviews the correction before Update (subclass first %s)', async (source, index, subclassFirst) => {
    const app = await scion(source, earlier);
    const held = await app.take([picks(oldPick, ['picked', gods[index][1], { spellId: app.spells[index] }])], source === 'WoW' ? 'direct' : 'given');
    const feature = held.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const ref = `feature:${feature.id}` as const;
    feature.sourceParagraphs = feature.paragraphs;
    feature.paragraphs = ['My oath'];
    const list = held.build.spellSources[0];
    const original = list.spells[0];
    expect(original.spellId).toBe(app.spells[index]);
    const matching = index === 0;
    const annotated = !matching && subclassFirst;
    if (matching || annotated) original.note = 'My casting notes';
    const manual = { ...original, id: 'independent' as PcSpell['id'], note: 'Other lessons' };
    list.spells.push(manual);
    const before = await app.saved([], { build: held.build });
    await app.load(app.data);
    await app.hide(app.subclass.id);
    await app.unchanged();
    await app.hide(app.subclass.id, false);
    const { after } = await app.unchanged();
    expect(after.build.spellSources).toEqual(before.build.spellSources);
    expect(after.catalogStates?.[ref]).toBe('changed');
    const updateSubclass = async (sheet: PcSheet) => {
      await app.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: sheet.revisions.build } }).expect(200);
      return app.read();
    };
    const sheet = subclassFirst ? await updateSubclass(after) : after;
    expect(sheet.build.spellSources[0].spells).toEqual([original, manual]);
    const dread = await app.detail(app.dread.id, app.owner.token);
    const build = refreshPcOrigin(sheet.build, ref, dread)!;
    const extra = pcReviewLines(dread, ref, { build, entity: sheet.entity }).filter(line => isPcMissingLine(dread, line));
    expect(pcUntickedLines(sheet, ref, dread, extra)).toEqual(new Set());
    expect(extra.filter(line => line.kind === 'spell').map(line => line.label)).toEqual(matching ? [] : ['Minor Illusion']);
    expect(extra.filter(line => line.kind === 'spellSource')).toEqual([]);
    const edited = { note: original.note, spellId: original.spellId, id: expect.not.stringMatching(original.id) };
    const custom = annotated ? [edited] : [];
    const kept = matching ? [original, manual] : [...custom, manual];
    expect(build.spellSources.flatMap(row => row.spells)).toMatchObject(kept);
    expect((await app.read()).build).toEqual(sheet.build);
    await app.command({ kind: 'refreshOrigin', originRef: ref, keys: extra.map(line => line.key), expected: { build: sheet.revisions.build } }).expect(200);
    const refreshed = await app.read();
    const result = subclassFirst ? refreshed : await updateSubclass(refreshed);
    expect(result.build.classes[0].subclass?.choices).toEqual([]);
    expect(result.build.features.find(row => row.id === feature.id)?.paragraphs).toEqual(['My oath']);
    expect(result.entity.resistances?.map(row => row.damageType)).toEqual(['psychic']);
    expect(result.build.spellSources).toMatchObject([{ id: list.id, featureId: feature.id, ability: 'int', spells: matching ? kept : [...kept, { spellId: app.spells[0] }] }]);
    const switched = await app.saved([app.asks(result, dread, choose(gods[2][0]), feature.id)]);
    expect(switched.build.spellSources.flatMap(row => row.spells)).toMatchObject([...custom, manual, { spellId: app.spells[2] }]);
    expect(switched.entity.resistances?.map(row => row.damageType)).toEqual(['necrotic']);
  });

  async function legacyPick(feature: 'given' | 'open' | 'absent', edited = true) {
    const app = await scion('XPHB', earlier);
    const held = await app.take([picks(oldPick, ['picked', 'Blade Ward', { spellId: app.spells[1] }])], feature);
    const list = held.build.spellSources[0];
    const picked = list.spells[0];
    if (edited) {
      picked.note = 'My casting notes';
      picked.dcOverride = 16;
    }
    const manual = { ...picked, id: 'learned' as PcSpell['id'], note: 'My own copy' };
    list.spells.push(manual);
    const before = await app.saved([], { build: held.build });
    await app.load(app.data);
    const subclass = await app.detail(app.subclass.id, app.owner.token);
    const update = async () => {
      await app.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: before.revisions.build } }).expect(200);
      return app.read();
    };
    const retired = { ...picked, id: expect.not.stringMatching(picked.id) };
    const kept = edited ? [retired, manual] : [manual];
    return { app, before, subclass, update, kept, list };
  }

  test.each(['open', 'absent'] as const)('subclass Update preserves edits and same-list Intelligence with the allegiance %s', async state => {
    const { app, before, subclass, update, kept, list } = await legacyPick(state);
    const held = before.build.features.find(row => row.source.catalogId === app.dread.id);
    expect(held?.choices).toEqual(state === 'open' ? [] : undefined);
    const preview = refreshPcOrigin(before.build, `subclass:${ID}`, subclass)!;
    const updated = await update();
    for (const build of [updated.build, preview]) {
      expect(build.spellSources).toMatchObject([{ id: list.id, ability: 'int', spells: kept }]);
      expect(build.classes[0].subclass?.choices).toEqual([]);
    }
    const dread = await app.detail(app.dread.id, app.owner.token);
    const chosen = await app.saved([app.asks(updated, dread, choose(gods[2][0]), held?.id)]);
    expect(chosen.build.spellSources).toMatchObject([{ id: list.id, ability: 'int', spells: kept },
      { ability: 'int', spells: [{ spellId: app.spells[2] }] }]);
  });

  test('two older Scions transfer only to their own linked feature, never to an ambiguous one', async () => {
    const { app, before, subclass, kept, list } = await legacyPick('given');
    const build = before.build;
    const other = 'second' as PcClassId;
    const rogue = app.options.find(row => row.kind === 'class' && row.source === 'WoW')!;
    build.classes.push({ id: other, origin: pcBuildOrigin(rogue), level: 3, hitDie: 8, subclass: pcBuildOrigin(subclass) });
    const held = build.features.find(row => row.source.catalogId === app.dread.id)!;
    const review = () => refreshPcOrigin(build, `subclass:${ID}`, subclass)!;
    const second = { ...held, id: 'other-god' as PcFeatureId, classId: other };
    build.features.push(second);
    expect(review().spellSources).toMatchObject([{ id: list.id, featureId: held.id, spells: list.spells }]);
    delete held.classId;
    const ambiguous = review();
    expect(ambiguous.spellSources).toMatchObject([{ id: list.id, ability: 'int', spells: kept }]);
    expect(ambiguous.spellSources[0].featureId).toBeUndefined();
    expect(ambiguous.features).toEqual(build.features);
  });

  async function undoScion({ app, kept, list }: Awaited<ReturnType<typeof legacyPick>>) {
    const undone = await app.undo(3, await app.previewOptions());
    expect(undone.entity.resistances).toEqual([]);
    expect(undone.build.spellSources).toMatchObject([{ id: list.id, ability: 'int', spells: kept }]);
    expect(undone.build.spellSources[0].featureId).toBeUndefined();
  }

  test.each([
    ['XPHB', 'remove the grant'], ['WoW', 'reuse the empty list'],
  ])('%s Scion keeps a noted manual spell through Undo after choosing to %s', async (source, action) => {
    const app = await scion(source, earlier);
    const held = await app.take([picks(oldPick, ['picked', 'Blade Ward', { spellId: app.spells[1] }])]);
    const list = held.build.spellSources[0];
    const manual = { ...list.spells[0], id: 'own-ward' as PcSpell['id'], note: 'My ward', attackOverride: 7 };
    await app.load(app.data);
    await app.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: held.revisions.build } }).expect(200);
    const updated = await app.read();
    const feature = updated.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const save = async (sheet: PcSheet, acquire: PcAcquireRequest[] = []) => {
      await app.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire }, app.owner.token).expect(200);
      return app.read();
    };
    const removing = action === 'remove the grant';
    const acquire: PcAcquireRequest[] = [];
    if (removing) updated.build.spellSources[0].spells.push(manual);
    else {
      const dread = await app.detail(app.dread.id, app.owner.token);
      const request = app.asks(updated, dread, choose(gods[2][0]), feature.id);
      acquire.push({ ...request, keys: request.keys.filter(key => !key.includes(':spell:')) });
    }
    const beforeEdit = await save(updated, acquire);
    expect(beforeEdit.build.spellSources).toMatchObject([{
      id: list.id, featureId: feature.id, spells: removing ? [list.spells[0], manual] : [],
    }]);
    beforeEdit.build.spellSources[0].spells = [manual];
    const edited = await save(beforeEdit);
    expect(pcSpellMarks(edited.build.features.find(row => row.id === feature.id)!.source)).toEqual([]);
    const kept = [{ id: list.id, ability: 'int', spells: [manual] }];
    expect(edited.build.spellSources).toMatchObject([{ ...kept[0], featureId: feature.id }]);
    const undone = await app.undo(3, await app.previewOptions());
    expect(undone.build.spellSources).toMatchObject(kept);
    expect(undone.build.spellSources[0].featureId).toBeUndefined();
    expect(undone.entity.resistances).toEqual([]);
    expect(withoutFeature(edited.build, feature.id).spellSources).toEqual(undone.build.spellSources);
  });

  async function withManualIllusion(source: string) {
    const app = await scion(source);
    const sheet = await app.take();
    const feature = sheet.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const list = sheet.build.spellSources[0];
    const manual = { ...list.spells[0], id: 'own-illusion' as PcSpell['id'], note: 'Learned before my oath', dcOverride: 15 };
    list.spells.push(manual);
    const save = async (held: PcSheet, build = held.build, entity?: PcChangeEntity) => {
      await app.save({ expectedRevision: held.revisions.build, build, entity }, app.owner.token).expect(200);
      return app.read();
    };
    const both = await save(sheet);
    const kept = [{ id: list.id, ability: 'int', spells: [manual] }];
    return { app, feature, manual, both, save, kept };
  }

  test('player Undo keeps a manual spell after updating the feature name and source and deleting the granted cantrip', async () => {
    const { app, feature, manual, both, save, kept } = await withManualIllusion('XPHB');
    const name = 'Oath of the Three';
    const source = 'Our table';
    await app.edit(app.dread.id, { name, source });
    await app.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: both.revisions.build } }).expect(200);
    const updated = await app.read();
    expect(updated.build.features.find(row => row.id === feature.id)?.source).toMatchObject({ name, book: source });
    expect(updated.build.spellSources[0].spells).toEqual(both.build.spellSources[0].spells);
    updated.build.spellSources[0].spells = [manual];
    const edited = await save(updated);
    expect(pcSpellMarks(edited.build.features.find(row => row.id === feature.id)!.source)).toEqual([]);
    expect(edited.build.spellSources).toMatchObject(kept);
    const catalog = new Map((await app.previewOptions()).map(option => [option.id, option]));
    const undo = resolveChangePlan(edited, { kind: 'removeLevels', fromLevel: 3 }, catalog);
    const undone = await save(edited, undo.build, undo.entity);
    expect(undone.build.classes[0].level).toBe(2);
    expect(undone.build.spellSources).toMatchObject(kept);
    expect(undo.build.spellSources).toEqual(undone.build.spellSources);
    expect(undone.build.spellSources[0].featureId).toBeUndefined();
    expect(undone.entity.resistances).toEqual([]);
  });

  test.each([true, false])('player removal of hidden Dread Allegiance keeps only the manual copy (grant still held %s)', async granted => {
    const { app, feature, manual, both, save, kept } = await withManualIllusion('WoW');
    if (!granted) {
      both.build.spellSources[0].spells = [manual];
      await save(both);
    }
    await app.hide(app.dread.id);
    const hidden = await app.read();
    const redacted = hidden.build.features.find(row => row.id === feature.id)!;
    expect(redacted.source.catalogId).toBeUndefined();
    expect(pcSpellMarks(redacted.source)).toEqual([]);
    expect(hidden.build.spellSources[0].origin.catalogId).toBeUndefined();
    expect(hidden.build.spellSources[0].spells).toHaveLength(granted ? 2 : 1);
    const removed = await save(hidden, withoutFeature(hidden.build, feature.id));
    expect(removed.build.features.some(row => row.id === feature.id)).toBe(false);
    expect(removed.build.spellSources).toMatchObject(kept);
    expect(removed.build.spellSources[0].featureId).toBeUndefined();
    expect(removed.build.spellSources[0].origin.catalogId).toBeUndefined();
    expect(removed.entity.resistances).toEqual([]);
    expect((await app.stored())?.build.spellSources).toEqual(removed.build.spellSources);
  });

  test('Undo after a feature Update without the replacement keeps manual spells on the transferred list', async () => {
    const legacy = await legacyPick('given');
    const { app, update } = legacy;
    const updated = await update();
    const feature = updated.build.features.find(row => row.source.catalogId === app.dread.id)!;
    await app.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, keys: [], expected: { build: updated.revisions.build } }).expect(200);
    expect((await app.read()).build.spellSources[0].featureId).toBe(feature.id);
    await undoScion(legacy);
  });

  test.each([
    ['taken', true], ['unticked', true], ['unavailable', true], ['unticked', false],
  ] as const)('changing god between Updates with the new spell %s retires only the transferred pick (edited %s)', async (replacement, edited) => {
    const legacy = await legacyPick('given', edited);
    const { app, update, kept, list } = legacy;
    const updated = await update();
    const feature = updated.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const dread = await app.detail(app.dread.id, app.owner.token);
    const request = app.asks(updated, dread, choose(gods[2][0]), feature.id);
    expect(request.keys.filter(key => key.includes(':spell:'))).toHaveLength(1);
    if (replacement === 'unticked') request.keys = request.keys.filter(key => !key.includes(':spell:'));
    if (replacement === 'unavailable') {
      await asToken(app.http.put(`/api/dnd5e/spells/${app.spells[2]}/campaigns`), app.gm.token).send({ campaignIds: [app.elsewhere.id] }).expect(200);
    }
    await app.save({ expectedRevision: updated.revisions.build, build: updated.build, acquire: [request] }, app.owner.token).expect(200);
    const changed = await app.read();
    const spells = replacement === 'taken' ? [...kept, { spellId: app.spells[2] }] : kept;
    const expected = [{ id: list.id, ability: 'int', spells }];
    expect(changed.build.spellSources).toMatchObject(expected);
    expect(changed.build.spellSources[0].featureId).toBe(feature.id);
    expect(changed.entity.resistances?.map(row => row.damageType)).toEqual(['necrotic']);
    const marks = pcSpellMarks(changed.build.features.find(row => row.id === feature.id)!.source);
    expect(marks.map(mark => mark.id)).toEqual(replacement === 'taken' ? [changed.build.spellSources[0].spells[kept.length].id] : []);
    await app.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: changed.revisions.build } }).expect(200);
    expect((await app.read()).build.spellSources).toMatchObject(expected);
    await undoScion(legacy);
  });

  test('confirming the same god between Updates leaves the transferred pick intact for review', async () => {
    const { app, update } = await legacyPick('given');
    const updated = await update();
    const feature = updated.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const dread = await app.detail(app.dread.id, app.owner.token);
    const saved = await app.saved([{ ...app.asks(updated, dread, choose(gods[0][0]), feature.id), keys: [] }]);
    expect(saved.build.spellSources).toEqual(updated.build.spellSources);
    expect(pcSpellMarks(saved.build.features.find(row => row.id === feature.id)!.source)).toEqual(pcSpellMarks(feature.source));
  });

  test('an attack rolled with the earlier pick keeps its link through both Updates and its note once the god changes', async () => {
    const app = await scion('XPHB', earlier);
    const held = await app.take([picks(oldPick, ['picked', 'Minor Illusion', { spellId: app.spells[0] }])]);
    const [source] = held.build.spellSources;
    const attack = { id: 'attack-1' as PcAttack['id'], name: 'Phantom blade', timing: 'action', notes: 'Cold hand',
      roll: { kind: 'spell', sourceId: source.id, spellId: source.spells[0].id, roll: 'attack' },
      damage: [{ type: 'psychic', dice: { count: 1, sides: 10 } }] } satisfies PcAttack;
    held.build.attacks.push(attack);
    let sheet = await app.saved([], { build: held.build });
    await app.load(app.data);
    const feature = sheet.build.features.find(row => row.source.catalogId === app.dread.id)!;
    for (const originRef of [`subclass:${ID}`, `feature:${feature.id}`]) {
      await app.command({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build } }).expect(200);
      sheet = await app.read();
      expect(sheet.build.attacks).toMatchObject([attack]);
    }
    const dread = await app.detail(app.dread.id, app.owner.token);
    const switched = await app.saved([app.asks(sheet, dread, choose(gods[2][0]), feature.id)]);
    expect(switched.build.attacks).toMatchObject([{ name: 'Phantom blade', notes: 'Cold hand', roll: { kind: 'manual' } }]);
  });

  test('changing allegiance before reviewing the new import replaces the old subclass pick too', async () => {
    const app = await scion('WoW', earlier);
    const held = await app.take([picks(oldPick, ['picked', 'Minor Illusion', { spellId: app.spells[0] }])]);
    await app.load(app.data);
    const feature = held.build.features.find(row => row.source.catalogId === app.dread.id)!;
    const dread = await app.detail(app.dread.id, app.owner.token);
    const switched = await app.saved([app.asks(held, dread, choose(gods[1][0]), feature.id)]);
    expect(switched.entity.resistances?.map(row => row.damageType)).toEqual(['poison']);
    expect(switched.build.spellSources.flatMap(row => row.spells)).toMatchObject([{ spellId: app.spells[1] }]);
    expect(switched.build.classes[0].subclass?.choices).toEqual([]);
  });
});

describe('imported fixed PHB spell grants', () => {
  const printing = async (name: string, level = 1, source = 'XPHB', alias: string[] = []) => {
    const { results } = await import5eToolsSpells([{
      name, source, level, alias, school: 'V', time: [{ number: 1, unit: 'action' }],
      range: { type: 'point', distance: { type: 'feet', amount: 60 } }, components: { v: true },
      duration: [{ type: 'instant' }], entries: [`${source} rules.`],
    }]);
    expect(results[0].status).toBe('inserted');
    return results[0].spellId!;
  };

  async function catalog() {
    const made = await setup();
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-artificer.json', data: {
        class: [{ name: 'Artificer', source: 'EFA', hd: { number: 1, faces: 8 }, casterProgression: 'artificer', spellcastingAbility: 'int',
          preparedSpellsProgression: [2, 3, 4, 5, 6] }],
        subclass: [{ name: 'Armorer', shortName: 'Armorer', className: 'Artificer', classSource: 'EFA', source: 'TCE', edition: 'classic',
          additionalSpells: [{ prepared: { 3: ['magic missile', 'thunderwave'], 5: ['mirror image', 'shatter'] } }],
          subclassFeatures: ['Tools of the Trade|Artificer|TCE|Armorer|TCE|3'] }],
        subclassFeature: [{ name: 'Tools of the Trade', className: 'Artificer', classSource: 'TCE', source: 'TCE',
          subclassShortName: 'Armorer', subclassSource: 'TCE', level: 3, entries: ['Training.'] }],
      } }],
      feats: { feat: [{ name: 'Storm Gift', source: 'XPHB', edition: 'one', additionalSpells: [{ innate: { _: ['thunderwave'] } }] }] },
      itemsBase: { baseitem: [{ name: "Leatherworker's Tools", type: 'AT', source: 'PHB' }] },
      backgrounds: { background: [] }, races: { race: [] }, optionalFeatures: { optionalfeature: [] },
    });
    expect(plan.invalid).toEqual([]);
    await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false });
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, kind FROM pc_catalog_options');
    const detail = (kind: string) => made.detail(rows.find(row => row.kind === kind)!.id as number);
    const [artificer, armorer, tools, gift] = await Promise.all([detail('class'), detail('subclass'), detail('subclassFeature'), detail('feat')]);
    return { ...made, artificer, armorer, tools, gift };
  }

  const take = (option: PcCatalogOptionDetail, build: PcBuild, level: number, selections?: PcFeatureChoice[]): PcAcquireRequest => {
    const classId = option.kind === 'feat' ? undefined : ID;
    const { lines } = resolveAcquirePlan(option, { build, characterLevel: level, classId, selections });
    return { optionId: option.id, classId, selections, keys: lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) };
  };

  test('Elyra keeps her Armorer printings through retry, re-confirmation and Undo, then loses only that subclass’s grants', async () => {
    const { read, save, levelTo, artificer, armorer, tools, gift, command } = await catalog();
    const missile = await printing('Magic Missile');
    const wave = await printing('Thunderwave');
    const mirror = await printing('Mirror Image', 2);
    const start = levelTo(await read(), artificer, 2);
    const prior = ["Smith's Tools", 'Flute'];
    start.build.training.tools = prior;
    await save(start).expect(200);
    const three = levelTo(await read(), artificer, 3);
    three.build.classes[0].subclass = pcBuildOrigin(armorer);
    const selections = [{ key: 'tool-instead', selections: [{ key: 'tool:leatherworker-s-tools', label: "Leatherworker's Tools" }] }];
    const subclass = take(armorer, three.build, 3);
    await save({ ...three, acquire: [...three.acquire, subclass, take(tools, three.build, 3, selections), take(gift, three.build, 3)] }).expect(200);
    const held = await read();
    expect(held.build.training).toMatchObject({ armor: ['Heavy'], tools: [...prior, "Leatherworker's Tools"] });
    expect(held.build.features.find(row => row.source.catalogId === tools.id)?.choices).toMatchObject(selections);
    const [source, independent] = held.build.spellSources;
    expect(source.spells).toMatchObject([
      { spellId: missile, source: 'XPHB', name: 'Magic Missile', availability: 'alwaysPrepared' },
      { spellId: wave, source: 'XPHB', name: 'Thunderwave', availability: 'alwaysPrepared' },
    ]);
    expect(independent.spells).toMatchObject([{ spellId: wave, source: 'XPHB' }]);
    expect(pcSpellMarks(held.build.classes[0].subclass).map(mark => mark.id)).toEqual(source.spells.map(spell => spell.id));

    const five = levelTo(held, artificer, 5);
    const more = take(armorer, five.build, 5);
    // Shatter is not in the Compendium yet: the level saves without it, and Update brings it.
    await save({ ...five, acquire: [...five.acquire, more] }).expect(200);
    const without = await read();
    expect(without.build.spellSources[0].spells).toMatchObject([...source.spells, { spellId: mirror }]);
    expect(without.catalogStates?.[`subclass:${ID}`]).toBe('current');
    const shatter = await printing('Shatter', 2);
    expect((await read()).catalogStates?.[`subclass:${ID}`]).toBe('changed');
    await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, keys: [more.keys[1]], expected: { build: without.revisions.build } }).expect(200);
    const saved = await read();
    const spells = saved.build.spellSources[0].spells;
    expect(spells).toMatchObject([...source.spells,
      { spellId: mirror, source: 'XPHB', level: 2, availability: 'alwaysPrepared' },
      { spellId: shatter, source: 'XPHB', level: 2, availability: 'alwaysPrepared' },
    ]);

    await printing('Thunderwave', 1, 'PHB');
    await save({ expectedRevision: saved.revisions.build, build: saved.build, acquire: [subclass, more] }).expect(200);
    const again = await read();
    expect(again.build.spellSources).toEqual(saved.build.spellSources);
    expect(again.build.classes[0].subclass).toEqual(saved.build.classes[0].subclass);
    await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: again.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.build.spellSources).toEqual(saved.build.spellSources);

    const options = new Map([artificer, armorer, tools, gift].map(option => [option.id, option]));
    const undo = resolveChangePlan(refreshed, { kind: 'removeLevels', fromLevel: 5 }, options);
    await save({ build: undo.build, expectedRevision: refreshed.revisions.build }).expect(200);
    const lowered = await read();
    expect(lowered.build.spellSources).toEqual([source, independent]);
    const remove = resolveChangePlan(lowered, { kind: 'subclass', classId: ID }, options);
    await save({ build: remove.build, expectedRevision: lowered.revisions.build }).expect(200);
    const left = await read();
    expect(left.build.spellSources.flatMap(row => row.spells)).toEqual(independent.spells);
    expect(left.build.training).toMatchObject({ armor: [], tools: prior });
  });

  test('the Shapechanger writes Polymorph in the book with its free cast; reload, Update and Undo keep to it', async () => {
    const { read, save, levelTo, command, detail } = await setup();
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-wizard.json', data: {
        class: [{ name: 'Wizard', source: 'PHB', hd: { number: 1, faces: 6 }, casterProgression: 'full', spellcastingAbility: 'int',
          preparedSpells: '<$level$> + <$int_mod$>', spellsKnownProgressionFixed: [6, 2, 2, 2, 2, 2, 2, 2, 2, 2] }],
        subclass: [{ name: 'School of Transmutation', shortName: 'Transmutation', className: 'Wizard', classSource: 'PHB', source: 'PHB',
          subclassFeatures: ['Shapechanger|Wizard||Transmutation||10'] }],
        subclassFeature: [{ name: 'Shapechanger', className: 'Wizard', classSource: 'PHB', source: 'PHB', subclassShortName: 'Transmutation',
          subclassSource: 'PHB', level: 10, entries: ['You add the {@spell polymorph} spell to your spellbook.'] }],
      } }],
      feats: { feat: [] }, itemsBase: { baseitem: [] }, backgrounds: { background: [] }, races: { race: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    await import5eToolsPcCatalog(plan, { revision: 'fixture', mode: 'upsert', continueOnError: false });
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, kind FROM pc_catalog_options');
    const [wizard, school, shapechanger] = await Promise.all(['class', 'subclass', 'subclassFeature']
      .map(kind => detail(rows.find(row => row.kind === kind)!.id as number)));
    // The import stores what the class may replace beside its casting rules, and the read serves it (C9-1).
    expect(wizard.metadata.spellChanges).toEqual([{ text: 'After a Long Rest, change any prepared spells.' }]);
    const polymorph = await printing('Polymorph', 4, 'PHB');
    await save(levelTo(await read(), wizard, 10)).expect(200);
    const ten = await read();
    ten.build.classes[0].subclass = pcBuildOrigin(school);
    await save({ build: ten.build, expectedRevision: ten.revisions.build, acquire: [take(shapechanger, ten.build, 10)] }).expect(200);
    const held = await read();
    const [source] = held.build.spellSources;
    expect(source).toMatchObject({ classId: ID, ritualFromSpellbook: true });
    expect(source.spells).toMatchObject([
      { spellId: polymorph, availability: 'preparable', inSpellbook: true },
      { spellId: polymorph, availability: 'alwaysPrepared', withSlot: false, binding: { kind: 'limited', recovery: 'short' } },
    ]);
    const owner = `feature:${held.build.features[0].id}`;
    await command({ kind: 'refreshOrigin', originRef: owner, expected: { build: held.revisions.build } }).expect(200);
    const refreshed = await read();
    expect(refreshed.build.spellSources).toEqual(held.build.spellSources);
    const undone = withoutFeature(refreshed.build, held.build.features[0].id);
    await save({ build: undone, expectedRevision: refreshed.revisions.build }).expect(200);
    expect((await read()).build.spellSources.flatMap(row => row.spells)).toEqual([]);
  });

  test('Update gives Animate Dead to an Undead Thralls stored without a class before the import, and it stays', async () => {
    const { read, save, levelTo, command, detail } = await setup();
    const plan = () => buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-wizard.json', data: {
        class: [{ name: 'Wizard', source: 'PHB', hd: { number: 1, faces: 6 }, casterProgression: 'full', spellcastingAbility: 'int',
          preparedSpells: '<$level$> + <$int_mod$>', spellsKnownProgressionFixed: [6, 2, 2, 2, 2, 2] }],
        subclass: [{ name: 'School of Necromancy', shortName: 'Necromancy', className: 'Wizard', classSource: 'PHB', source: 'PHB',
          subclassFeatures: ['Undead Thralls|Wizard||Necromancy||6'] }],
        subclassFeature: [{ name: 'Undead Thralls', className: 'Wizard', classSource: 'PHB', source: 'PHB', subclassShortName: 'Necromancy',
          subclassSource: 'PHB', level: 6, entries: ['You add the {@spell animate dead} spell to your spellbook.'] }],
      } }],
      feats: { feat: [] }, itemsBase: { baseitem: [] }, backgrounds: { background: [] }, races: { race: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const upsert = (imported: ReturnType<typeof plan>) => import5eToolsPcCatalog(imported, { revision: 'fixture', mode: 'upsert', continueOnError: false });
    // The import of before: the same feature, without its spell.
    const older = plan();
    const { metadata } = older.rows.find(row => row.kind === 'subclassFeature')!.content;
    delete metadata.spellSuggestions;
    delete metadata.spellGroups;
    await upsert(older);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, kind FROM pc_catalog_options');
    const option = (kind: string) => detail(rows.find(row => row.kind === kind)!.id as number);
    const [wizard, school, thralls] = await Promise.all(['class', 'subclass', 'subclassFeature'].map(option));
    const animate = await printing('Animate Dead', 3, 'PHB');
    await save(levelTo(await read(), wizard, 10)).expect(200);
    const ten = await read();
    ten.build.classes[0].subclass = pcBuildOrigin(school);
    // As the library adds it with "Its own class": no class named.
    const keys = resolveAcquirePlan(thralls, { build: ten.build, characterLevel: 10 }).lines.filter(line => line.apply).map(line => line.key);
    await save({ build: ten.build, expectedRevision: ten.revisions.build, acquire: [{ optionId: thralls.id, keys }] }).expect(200);
    const before = await read();
    const [feature] = before.build.features;
    expect(feature).not.toHaveProperty('classId');

    await upsert(plan());
    const now = await detail(thralls.id);
    const offered = resolveAcquirePlan(now, { build: before.build, characterLevel: 10, featureId: feature.id }).lines
      .filter(line => line.kind === 'spell' || line.kind === 'spellSource').filter(line => !line.alreadyPresent).map(line => line.key);
    await command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, keys: offered, expected: { build: before.revisions.build } }).expect(200);
    const updated = await read();
    expect(updated.build.features).toMatchObject([{ id: feature.id, classId: ID }]);
    expect(updated.build.spellSources).toMatchObject([{ classId: ID, ritualFromSpellbook: true,
      spells: [{ spellId: animate, availability: 'preparable', inSpellbook: true }] }]);
  });

  test('a fresh grant prefers PHB even when XPHB was imported first', async () => {
    const { save, read, gift, owner } = await catalog();
    await printing('Thunderwave');
    const exact = await printing('Thunderwave', 1, 'PHB');
    const { build } = await read();
    await save({ build, expectedRevision: 0, acquire: [take(gift, build, 1)] }, owner.token).expect(200);
    expect((await read()).build.spellSources).toMatchObject([{ spells: [
      { spellId: exact, source: 'PHB', name: 'Thunderwave', details: { paragraphs: ['PHB rules.'] } },
    ] }]);
  });

  test.each((['player', 'GM'] as const).flatMap(by => [
    ['PHB', 'hidden', by], ['PHB', 'elsewhere', by], ['XPHB', 'hidden', by], ['XPHB', 'elsewhere', by],
  ] as const))('a %s printing that is %s is left out of the save of the %s without revealing it', async (source, scope, by) => {
    const { save, read, gift, http, gm, campaign, elsewhere, owner, detail } = await catalog();
    const fallback = await printing('Thunderwave');
    /** The spells the player's record names: the same rule as the save's. */
    const named = async () => (await detail(gift.id, owner.token)).metadata.spellSuggestions?.map(spell => spell.name.toLowerCase());
    expect(await named()).toEqual(['thunderwave']);
    const id = source === 'PHB' ? await printing('Thunderwave', 1, 'PHB') : fallback;
    const path = `/api/dnd5e/spells/${id}`;
    if (scope === 'hidden') {
      await asToken(http.put(`${path}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
    } else {
      await asToken(http.put(`${path}/campaigns`), gm.token).send({ campaignIds: [elsewhere.id] }).expect(200);
    }
    expect(await named()).toEqual([]);
    const { build } = await read();
    const saved = await save({ build, expectedRevision: 0, acquire: [take(gift, build, 1)] }, (by === 'GM' ? gm : owner).token).expect(200);
    for (const sheet of [saved.body as PcSheet, await read(owner.token), await read(gm.token)]) {
      expect(sheet.build.features.map(feature => feature.name)).toEqual(['Storm Gift']);
      expect(sheet.build.spellSources.flatMap(row => row.spells)).toEqual([]);
      expect(Object.values(sheet.catalogStates ?? {})).not.toContain('changed');
      expect(JSON.stringify(sheet)).not.toMatch(/thunderwave|unavailable\./i);
    }
  });

  test('XPHB aliases, renamed imports and homebrew namesakes cannot supply a grant', async () => {
    const { save, read, gift, createSpell, owner, http, gm, command } = await catalog();
    const { build } = await read();
    const grant = take(gift, build, 1);
    await save({ build, expectedRevision: 0, acquire: [grant] }, owner.token).expect(200);
    /** Neither offered nor added when asked for by name of its line. */
    const leftOut = async () => {
      const sheet = await read();
      const originRef = `feature:${sheet.build.features[0].id}` as const;
      expect(sheet.catalogStates?.[originRef]).toBe('current');
      const updated = (await command({ kind: 'refreshOrigin', originRef, keys: [grant.keys[2]], expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
      expect(updated.build.spellSources.flatMap(row => row.spells)).toEqual([]);
    };
    await leftOut();
    const rename = async (id: number, name: string) => {
      const path = `/api/dnd5e/spells/${id}`;
      const { spell } = (await asToken(http.get(`${path}/official`), gm.token).expect(200)).body;
      await asToken(http.put(path), gm.token).send({ ...spell, name, aliases: [] }).expect(200);
    };
    const other = await printing('Rolling Thunder', 1, 'XPHB', ['Thunderwave']);
    await leftOut();
    await rename(other, 'Thunderwave');
    await leftOut();
    await asToken(http.delete(`/api/dnd5e/spells/${other}`), gm.token).expect(204);
    await rename(await printing('Thunderwave'), 'Distant Thunder');
    await leftOut();
    await createSpell('Thunderwave', false, 1, false, 'XPHB');
    await leftOut();
  });

  test('a PHB manual reference stays unlinked and neither a stale ID nor a homebrew grant can claim XPHB', async () => {
    const { save, read, create, detail, owner, gm, http } = await setup();
    const stale = await printing('Thunderwave', 1, 'PHB');
    await asToken(http.delete(`/api/dnd5e/spells/${stale}`), gm.token).expect(204);
    await printing('Thunderwave');
    const homebrew = await detail((await create({ kind: 'feat', name: 'Echo', description: 'Magic.',
      metadata: { spellSuggestions: [{ name: 'Thunderwave', source: 'PHB', mode: 'prepared' }] },
      choices: [{ kind: 'spell', key: 'pick', label: 'Spell', count: 1, filter: { levels: [1] } }] })).id);
    const { build, revisions } = await read();
    const manual = (spellId?: number) => ({ ...build, spellSources: [{ id: 'own', origin: { name: 'Own' },
      spells: [{ id: 'wave', name: 'Thunderwave', source: 'PHB', level: 1, availability: 'alwaysPrepared', spellId }] }] });
    const grant = take(homebrew, build, 1);
    const selections = [{ key: 'pick', selections: [{ key: 'pick', label: 'Thunderwave', spellId: stale }] }];
    expect((await save({ expectedRevision: 0, build, acquire: [{ ...grant, selections }] }, owner.token).expect(400)).body.details)
      .toMatchObject([{ path: 'acquire.0.selections.0.selections.0.spellId' }]);
    expect((await save({ expectedRevision: 0, build: manual(stale) }, owner.token).expect(400)).body.details)
      .toMatchObject([{ path: 'build.spellSources.0.spells.0.spellId' }]);
    expect(await read()).toMatchObject({ revisions, build });
    await save({ expectedRevision: 0, build: manual() }, owner.token).expect(200);
    const written = await read();
    const [spell] = written.build.spellSources[0].spells;
    expect(spell.source).toBe('PHB');
    expect(spell.spellId).toBeUndefined();
    // The homebrew grant names the PHB printing alone: it is left out, never read as the XPHB one.
    await save({ expectedRevision: written.revisions.build, build: written.build, acquire: [grant] }, owner.token).expect(200);
    const granted = await read();
    expect(granted.build.features.map(feature => feature.name)).toEqual(['Echo']);
    expect(granted.build.spellSources.map(row => row.spells.length)).toEqual([1, 0]);
  });
});

describe('catalog spell grants', () => {
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const daily = { uses: 1, per: 'group', recovery: 'long' } as const;
  const pick = (key: string, spellId: number) => ({ key, selections: [{ key: 'pick', spellId, label: 'Forged' }] });

  test('Archfey gets one prepared Misty Step at three, with Pact and a private allowance retained only through explicit refresh', async () => {
    const { read, create, detail, save, owner, command, levelTo, edit, createSpell } = await setup();
    await createSpell('Misty Step', false, 2);
    const warlock = await detail((await create({ kind: 'class', name: 'Warlock', description: 'Pact.', metadata: {
      spellcasting: { ability: 'cha', progression: 'pact', preparation: 'known', countByLevel: [2, 3, 4] },
    } })).id);
    const terms = { kind: 'limited', capacity: { kind: 'ability', ability: 'cha' }, recovery: 'long', per: 'spell' } as const;
    const grant = { groupId: 'spells-1', levelBasis: 'classLevel', withSlot: true } as const;
    const step = { name: 'Misty Step', source: 'IRONVALE', level: 3, mode: 'prepared', spellGrant: grant } as const;
    const fey = await detail((await create({ kind: 'subclass', name: 'Archfey', parentId: warlock.id, description: 'Steps of the Fey.', metadata: {
      spellGroups: [{ id: 'spells-1', label: 'Magic' }], spellSuggestions: [step],
    } })).id);
    const first = await read();
    const at = (level: number) => {
      const request = levelTo(first, warlock, level);
      request.build.classes[0].subclass = pcBuildOrigin(fey);
      return request;
    };
    const three = at(3);
    const keys = resolveAcquirePlan(fey, { build: previewClassRules(three.build, warlock), classId: ID, characterLevel: 3 }).lines.filter(line => line.apply).map(line => line.key);
    const award = { optionId: fey.id, classId: ID, keys };
    const two = at(2);
    await save({ ...two, acquire: [...two.acquire, award] }).expect(400);
    const legacy = (await save({ ...three, acquire: [...three.acquire, award] }).expect(200)).body as PcSheet;
    const [source] = legacy.build.spellSources;
    const [row] = source.spells;
    await edit(fey.id, { metadata: { ...fey.metadata, spellSuggestions: [{ ...step, spellGrant: { ...grant, terms } }] } });
    const unchanged = (await save({ build: legacy.build, expectedRevision: legacy.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(unchanged.build.spellSources).toEqual([source]);
    expect(unchanged.build.pools).toEqual([]);
    const refresh = async (sheet: PcSheet) => (await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`,
      expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    const acquired = await refresh(unchanged);
    const [pool] = acquired.build.pools;
    const poolId = pool.id;
    expect(acquired.calculated.spells).toMatchObject([{ id: row.id, prepared: true, binding: { ...terms, withSlot: true, poolId }, rights: { poolId, withSlot: true } }]);
    const cast = { kind: 'cast', spellId: row.id, sourceId: source.id };
    const used = (await command({ ...cast, expected: expected(acquired), payment: { kind: 'freeUse', poolId } }).expect(200)).body as PcSheet;
    const forged = structuredClone(used.build);
    forged.pools.push({ id: 'manual' as PcManualPoolId, label: 'Other', source: { name: 'Other' }, capacity: 2, recovery: [] });
    forged.pools[0].scaling = { kind: 'fixed', amount: 99 };
    Object.assign(forged.spellSources[0].spells[0], { binding: { kind: 'chain' }, atWill: true, freeUsePoolId: 'slot:1', note: 'Blink', attackOverride: 7, dcOverride: 16 });
    const restored = (await save({ build: forged, expectedRevision: used.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(restored.build.pools).toEqual([pool, forged.pools[1]]);
    const replay = (await save({ build: restored.build, expectedRevision: restored.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(replay.revisions).toEqual(restored.revisions);
    expect(restored.build.spellSources[0].spells).toEqual([{ ...used.build.spellSources[0].spells[0], note: 'Blink', attackOverride: 7, dcOverride: 16 }]);
    await edit(fey.id, { metadata: { ...fey.metadata, spellSuggestions: [{ ...step, spellGrant: { ...grant, terms } }] }, description: 'Updated.' });
    const kept = await refresh(restored);
    expect(kept.calculated.spells).toMatchObject([{ id: row.id, attack: 7, dc: 16, note: 'Blink', rights: { poolId } }]);
    expect(kept.calculated.pools.find(candidate => candidate.id === poolId)).toMatchObject({ current: 0, spent: 1 });
    await command({ ...cast, payment: { kind: 'slot', poolId: `pact:${ID}` }, expected: expected(kept) }).expect(200);
    const paid = await read();
    expect(paid.play.spent).toMatchObject({ [poolId]: 1, [`pact:${ID}`]: 1 });
    const undo = resolveChangePlan(paid, { kind: 'removeLevels', fromLevel: 3 }, new Map([warlock, fey].map(detail => [detail.id, detail])));
    await save({ build: undo.build, entity: undo.entity, expectedRevision: paid.revisions.build }, owner.token).expect(200);
    const after = await read();
    expect(after.calculated.spells).toEqual([]);
    expect(after.build.pools).toEqual([forged.pools[1]]);
    expect(after.play.spent[poolId]).toBeUndefined();
  });

  test('Shadow Sorcerer pays three points from the acquired class and refuses invented or transplanted bindings', async () => {
    const { read, save, owner, detail, create, levelTo, createSpell, command } = await setup();
    const sorcerer = await detail((await create({ kind: 'class', name: 'Sorcerer', description: 'Magic.', metadata: {
      spellcasting: { ability: 'cha', progression: 'full', preparation: 'known', countByLevel: [2] },
      resources: [{ key: 'sorcery-points', label: 'Sorcery Points', capacity: { kind: 'formula', by: 'classLevel', factor: 1 }, recovery: [{ on: 'long', kind: 'all' }] }],
    } })).id);
    const terms = { kind: 'resource', resourceKey: 'sorcery-points', amount: 3 } as const;
    const shadow = await detail((await create({ kind: 'subclass', name: 'Shadow', parentId: sorcerer.id, description: 'Beasts.', metadata: {
      spellGroups: [{ id: 'spells-1', label: 'Magic' }], spellSuggestions: [{ name: 'Summon Beast', source: 'IRONVALE', level: 6, mode: 'innate',
        spellGrant: { groupId: 'spells-1', terms, withSlot: false, levelBasis: 'classLevel' } }],
    } })).id);
    const six = levelTo(await read(), sorcerer, 6);
    six.build.classes[0].subclass = pcBuildOrigin(shadow);
    const keys = resolveAcquirePlan(shadow, { build: previewClassRules(six.build, sorcerer), classId: ID, characterLevel: 6 }).lines.filter(line => line.apply).map(line => line.key);
    const request = { ...six, acquire: [...six.acquire, { optionId: shadow.id, classId: ID, keys }] };
    // The spell is not in the Compendium yet: no copy and no payment, only the points of the class.
    const without = (await save(request).expect(200)).body as PcSheet;
    expect([without.calculated.spells, without.build.pools.map(pool => pool.label)]).toEqual([[], ['Sorcery Points']]);
    await createSpell('Summon Beast', false, 2);
    const held = (await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, keys: keys.filter(key => key.includes(':spell:')),
      expected: { build: without.revisions.build } }).expect(200)).body as PcSheet;
    const [source] = held.build.spellSources;
    const [row] = source.spells;
    const [points] = held.build.pools;
    expect(held.build.pools).toHaveLength(1);
    expect(row.binding).toEqual({ ...terms, classId: ID });
    expect(row.freeUsePoolId).toBeUndefined();
    expect(held.calculated.spells).toMatchObject([{ rights: { withSlot: false, poolId: points.id } }]);
    const submit = (spells: object[], id: string = source.id) => save({
      expectedRevision: held.revisions.build, build: { ...held.build, spellSources: [{ ...source, id, spells }] },
    }, owner.token);
    await submit([row], 'other-source').expect(400);
    await submit([row, { ...row, id: 'copy' }]).expect(400);
    expect((await read()).revisions).toEqual(held.revisions);
    const restored = (await submit([{ ...row, binding: { ...terms, amount: 1, classId: 'other' }, freeUsePoolId: points.id }]).expect(200)).body as PcSheet;
    expect(restored.build.spellSources).toEqual([source]);
    const stripped = structuredClone(restored.build);
    delete stripped.spellSources[0].spells[0].binding;
    stripped.pools = [];
    await save({ expectedRevision: restored.revisions.build, build: stripped }, owner.token).expect(200);
    const saved = await read();
    expect(saved.build.spellSources).toEqual([source]);
    expect(saved.build.pools).toEqual([points]);
    const cast = { kind: 'cast', spellId: row.id, sourceId: source.id, expected: expected(saved) };
    await command({ ...cast, payment: { kind: 'freeUse', poolId: points.id } }).expect(409);
    await command({ ...cast, payment: { kind: 'resource', poolId: points.id } }).expect(200);
    const used = await read();
    expect(used.play.spent[points.id]).toBe(3);
    const build = structuredClone(used.build);
    delete build.classes[0].subclass;
    await save({ build, expectedRevision: used.revisions.build }, owner.token).expect(200);
    const removed = await read();
    expect(removed.calculated.spells).toEqual([]);
    expect(removed.play.spent[points.id]).toBe(3);
  });

  test('refresh joins a spent daily list without refilling it and reports only a withdrawn spell', async () => {
    const { save, command, read, create, detail, createSpell, edit } = await setup();
    await createSpell('Faerie Fire');
    await createSpell('Darkness', false, 2);
    const fire = { name: 'Faerie Fire', source: 'IRONVALE', mode: 'innate', spellGrant: { groupId: 'gift', daily } } as const;
    const darkness = { ...fire, name: 'Darkness' };
    const gift = await detail((await create({ kind: 'feat', name: 'Gift', description: 'Magic.', metadata: {
      spellGroups: [{ id: 'gift', label: 'Magic', ability: 'wis' }],
      spellSuggestions: [fire, { ...darkness, spellGrant: { groupId: 'gift', daily: { ...daily, per: 'spell' } } }],
    } })).id);
    const { build } = await read();
    const keys = resolveAcquirePlan(gift, { build, characterLevel: 1 }).lines.filter(row => row.apply).map(row => row.key);
    const held = (await save({ build, expectedRevision: 0, acquire: [{ optionId: gift.id, keys }] }).expect(200)).body as PcSheet;
    const [source] = held.build.spellSources;
    const [light, dark] = source.spells;
    const poolId = light.freeUsePoolId!;
    expect(dark.freeUsePoolId).not.toBe(poolId);
    const used = (await command({ kind: 'cast', sourceId: source.id, spellId: light.id,
      payment: { kind: 'freeUse', poolId }, expected: expected(held) }).expect(200)).body as PcSheet;
    const refresh = async (sheet: PcSheet) => (await command({ kind: 'refreshOrigin', originRef: `feature:${source.featureId}`,
      expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    await edit(gift.id, { metadata: { ...gift.metadata, spellSuggestions: [fire, darkness] } });
    const joined = await refresh(used);
    expect(joined.refreshIssues).toBeUndefined();
    expect(joined.build.spellSources[0].spells).toEqual([light, { ...dark, freeUsePoolId: poolId }]);
    expect(joined.build.pools).toMatchObject([{ id: poolId }]);
    expect(joined.play.spent[poolId]).toBe(1);
    await command({ kind: 'cast', sourceId: source.id, spellId: dark.id,
      payment: { kind: 'freeUse', poolId }, expected: expected(joined) }).expect(409);
    await edit(gift.id, { metadata: { ...gift.metadata, spellSuggestions: [fire] } });
    const released = await refresh(joined);
    expect(released.refreshIssues).toEqual([{ field: 'spellSources.spells', message: 'Darkness' }]);
    expect(released.play.spent[poolId]).toBe(1);
    const saved = await read();
    expect(saved.build.spellSources[0].spells).toEqual([light]);
    expect(saved.refreshIssues).toBeUndefined();
  });

  test('the selected feat grants one free cast, then a slot, without spending the independent book copy', async () => {
    const { save, command, read, create, detail, createSpell, levelTo, onList, owner, edit } = await setup();
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: {
      spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true },
    } })).id);
    const detect = await createSpell('Detect Magic', false, 1, true);
    const hidden = await createSpell('Hidden Magic', true);
    const wrong = await createSpell('Other Magic');
    await onList(detect, wizard.id);
    const option = await detail((await create({ kind: 'feat', name: 'Initiate', description: 'Magic.', metadata: {
      spellGroups: [{ id: 'gift', label: 'Magic', abilityChoiceKey: 'casting' }],
    }, choices: [
      { kind: 'ability', context: 'spellcasting', key: 'casting', label: 'Ability', count: 1, values: [{ value: 'wis', label: 'Wisdom' }] },
      { kind: 'spell', key: 'one', label: 'Spell', mode: 'innate', count: 1, filter: { levels: [1], classes: ['Wizard'] },
        spellGrant: { groupId: 'gift', daily, withSlot: true } },
    ] })).id);
    const first = await read();
    const request = levelTo(first, wizard, 1);
    const take = (spellId: number) => {
      const selections = [{ key: 'casting', selections: [{ key: 'wis', label: 'Wisdom' }] }, pick('one', spellId)];
      const keys = resolveAcquirePlan(option, { build: request.build, characterLevel: 1, selections }).lines.filter(row => row.apply).map(row => row.key);
      return { optionId: option.id, keys, selections };
    };
    const book = (spellId: number) => ({
      ...request.build, levels: [{ level: 1, classId: ID, spells: [spellId] }],
      spellSources: [{ id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, ritualFromSpellbook: true,
        spells: [{ id: 'book-copy', spellId, name: 'Forged', level: 1, availability: 'preparable', inSpellbook: true, atWill: true }] }],
    });
    const start = (featId: number, bookId: number) => save({ ...request, build: book(bookId), acquire: [...request.acquire, take(featId)] }, owner.token);
    await start(hidden, detect).expect(400);
    await start(detect, wrong).expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const sheet = (await start(detect, detect).expect(200)).body as PcSheet;
    const [bookSource, feat] = sheet.build.spellSources;
    expect(bookSource.spells).toMatchObject([{ name: 'Detect Magic', inSpellbook: true, availability: 'preparable' }]);
    expect(bookSource.spells[0].atWill).toBeUndefined();
    expect(feat).toMatchObject({ ability: 'wis', featureId: sheet.build.features[0].id, spells: [{ spellId: detect, availability: 'alwaysPrepared', withSlot: true }] });
    const poolId = feat.spells[0].freeUsePoolId!;
    const cast = { kind: 'cast', sourceId: feat.id, spellId: feat.spells[0].id };
    const free = { ...cast, payment: { kind: 'freeUse', poolId } };
    const balances = (sheet: PcSheet) => [poolId, 'slot:1'].map(id => sheet.calculated.pools.find(pool => pool.id === id)?.current);
    expect(balances(sheet)).toEqual([1, 2]);
    await command({ kind: 'cast', sourceId: 'book', spellId: 'book-copy', payment: { kind: 'ritual' }, expected: expected(sheet) }).expect(200);
    const used = (await command({ ...free, expected: expected(sheet) }).expect(200)).body as PcSheet;
    expect(balances(used)).toEqual([0, 2]);
    await command({ ...free, expected: expected(used) }).expect(409);
    expect(balances(await read())).toEqual([0, 2]);
    const paid = (await command({ ...cast, payment: { kind: 'slot', poolId: 'slot:1' }, expected: expected(used) }).expect(200)).body as PcSheet;
    expect(balances(paid)).toEqual([0, 1]);
    const rested = (await command({ kind: 'rest', expected: expected(paid), rest: { kind: 'long', completed: true } }).expect(200)).body as PcSheet;
    expect(balances(rested)).toEqual([1, 2]);
    const again = (await command({ ...free, expected: expected(rested) }).expect(200)).body as PcSheet;
    const tampered = structuredClone(again.build);
    tampered.pools[0].capacity = 99;
    Object.assign(tampered.spellSources[1].spells[0], { withSlot: false, atWill: true, freeUsePoolId: 'slot:1' });
    tampered.spellSources[1].ability = 'str';
    const restored = (await save({ build: tampered, expectedRevision: again.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(balances(restored)).toEqual([0, 2]);
    expect(restored.build.spellSources[1]).toEqual(feat);
    await edit(option.id, { choices: option.choices.map(choice => choice.kind === 'spell'
      ? { ...choice, spellGrant: { groupId: 'gift', daily, withSlot: false } } : choice) as PcCatalogCreateInput['choices'] });
    const refreshed = (await command({ kind: 'refreshOrigin', expected: { build: restored.revisions.build }, originRef: `feature:${feat.featureId}` }).expect(200)).body as PcSheet;
    expect(balances(refreshed)).toEqual([0, 2]);
    expect(refreshed.build.spellSources[1].spells[0].withSlot).toBe(false);
    await command({ ...cast, payment: { kind: 'slot', poolId: 'slot:1' }, expected: expected(refreshed) }).expect(409);
    const removed = (await save({ expectedRevision: refreshed.revisions.build, build: { ...refreshed.build, features: [] } }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.spellSources).toEqual([bookSource]);
    expect(removed.build.pools).toEqual([]);
    expect(removed.play.spent[poolId]).toBeUndefined();
  });

  test('Warlock 11 receives a single level-six Arcanum on its own list, never from a manual slotless spell', async () => {
    const { save, command, read, create, detail, createSpell, levelTo, onList } = await setup();
    const warlock = await detail((await create({ kind: 'class', name: 'Warlock', description: 'Pact.', metadata: {
      spellcasting: { ability: 'cha', progression: 'pact', preparation: 'known', countByLevel: [10], fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }] },
    } })).id);
    const arcanum = await createSpell('Arcane Gate', false, 6);
    const second = await createSpell('Circle of Death', false, 6);
    await onList(arcanum, warlock.id);
    await onList(second, warlock.id);
    const first = await read();
    const take = (level: number, spells: number[]) => {
      const request = levelTo(first, warlock, level);
      const picks = spells.map((spellId, index) => ({ id: `pick-${index}`, spellId, name: 'Spell', level: 6, availability: 'alwaysPrepared', withSlot: false }));
      return save({ ...request, build: { ...request.build, levels: request.build.levels.map(row => row.level === level ? { ...row, spells } : row),
        spellSources: [{ id: 'pact', classId: ID, origin: { name: 'Warlock', catalogId: warlock.id },
          spells: [...picks, { id: 'manual', name: 'Manual', level: 6, availability: 'alwaysPrepared', withSlot: false }] }] } });
    };
    await take(10, [arcanum]).expect(400);
    await take(11, [arcanum, second]).expect(400);
    const saved = (await take(11, [arcanum]).expect(200)).body as PcSheet;
    expect(saved.calculated.spells).toMatchObject([{ eligible: true, withSlot: false, prepared: true }, { eligible: false }]);
    const poolId = saved.calculated.spells[0].freeUsePoolId!;
    const cast = { kind: 'cast', sourceId: 'pact', spellId: 'pick-0', payment: { kind: 'freeUse', poolId } };
    await command({ ...cast, payment: { kind: 'slot', poolId: `pact:${ID}` }, expected: expected(saved) }).expect(409);
    const used = (await command({ ...cast, expected: expected(saved) }).expect(200)).body as PcSheet;
    await command({ ...cast, expected: expected(used) }).expect(409);
    const undo = resolveChangePlan(used, { kind: 'removeLevels', fromLevel: 11 }, new Map([[warlock.id, warlock]]));
    expect(undo.drops.spentPoolIds).toEqual([poolId]);
    const lowered = (await save({ expectedRevision: used.revisions.build, build: undo.build }).expect(200)).body as PcSheet;
    expect(lowered.build.spellSources[0].spells.map(spell => spell.id)).toEqual(['manual']);
    expect(lowered.play.spent[poolId]).toBeUndefined();
  });

  test('a package switch replaces only the old branch and refuses a pick from the wrong one atomically', async () => {
    const { read, save, createSpell, create, detail, owner } = await setup();
    const spellId = await createSpell('Shield');
    const alternatives = [{ id: 'cleric', label: 'Cleric' }, { id: 'wizard', label: 'Wizard' }];
    const option = await detail((await create({ kind: 'feat', name: 'Initiate', description: 'Choose magic.', metadata: {
      groups: [{ id: 'spell-package', label: 'List', alternatives }],
      spellGroups: alternatives.map(({ id, label }) => ({ id, label, ability: id === 'cleric' ? 'wis' : 'int',
        branch: { groupId: 'spell-package', alternativeId: id } })),
    }, choices: alternatives.map(({ id }) => ({
      kind: 'spell', key: id, label: 'Spell', count: 1, mode: 'innate', filter: { levels: [1] },
      spellGrant: { groupId: id, withSlot: false, daily },
    })) })).id);
    const take = (sheet: PcSheet, branch: string, key = branch) => {
      const selections = [{ key: 'branch.spell-package', selections: [{ key: branch, label: branch }] }, pick(key, spellId)];
      const keys = resolveAcquirePlan(option, { build: sheet.build, characterLevel: 1, selections }).lines.filter(row => row.apply && !row.alreadyPresent).map(row => row.key);
      return save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: option.id, keys, selections }] }, owner.token);
    };
    const first = await read();
    await take(first, 'wizard', 'cleric').expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const held = (await take(first, 'wizard').expect(200)).body as PcSheet;
    expect(held.build.spellSources).toMatchObject([{ ability: 'int', spells: [{ spellId, withSlot: false }] }]);
    const switched = (await take(held, 'cleric').expect(200)).body as PcSheet;
    expect(switched.build.spellSources).toMatchObject([{ ability: 'wis', spells: [{ spellId, withSlot: false }] }]);
    expect(switched.build.features[0].choices.map(row => row.key)).toEqual(['branch.spell-package', 'cleric']);
    expect(switched.build.pools).toHaveLength(1);
    expect(switched.build.pools[0].id).not.toBe(held.build.pools[0].id);
  });

  test.each([
    ['an earlier book spell prepared at level 2 is the newest and is unprepared', 'book', ['Book spell 4 (no longer prepared)']],
    ['a spell learned at level 2 and prepared there goes with it, and nothing else is unprepared', 'learned', []],
    ['preparations at the new limit change nothing', 'none', []],
  ] as const)('Undo of Wizard 2 keeps the first book and copied spell, and removes only the new level awards (Q69: %s)', async (_, fifth, unprepared) => {
    const { read, save, command, createSpell, create, detail, levelTo, onList, owner, gm } = await setup();
    const put = (body: object) => save(body, owner.token);
    await command({ kind: 'grantLevel', level: 2, expected: { play: 0 } }, gm.token).expect(200);
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: {
      spellcasting: { ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true },
    } })).id);
    const picks: { name: string; spellId: number; id: string; level: number; availability: string; inSpellbook: boolean }[] = [];
    for (let index = 0; index < 9; index++) {
      const name = `Book spell ${index}`;
      const spellId = await createSpell(name);
      await onList(spellId, wizard.id);
      picks.push({ name, spellId, id: `book-${index}`, level: 1, availability: 'preparable', inSpellbook: true });
    }
    const first = await read();
    const request = levelTo(first, wizard, 1);
    const book = picks.slice(0, 6);
    const source = { id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, spells: book, ritualFromSpellbook: true };
    const start = (spells: typeof picks) => put({ ...request, build: { ...request.build, spellSources: [{ ...source, spells }],
      levels: [{ classId: ID, level: 1, spells: spells.map(row => row.spellId) }] } });
    await start(picks.slice(0, 7)).expect(400);
    await start(book).expect(200);
    const one = await read();
    expect(one.build.spellSources[0].spells).toHaveLength(6);
    expect(one.calculated.spellPreparation[0].limit).toBe(4);
    expect(one.calculated.pools.find(pool => pool.id === 'slot:1')?.capacity).toBe(2);
    const prepare = async (sheet: PcSheet, id: string, sourceId = 'book') => (await command({ kind: 'setPrepared', sourceId, spellId: id,
      prepared: true, expected: expected(sheet) }).expect(200)).body as PcSheet;
    let sheet = one;
    for (const spell of book.slice(0, 4)) sheet = await prepare(sheet, spell.id);
    // An independent book copy, and a feat's own source with a prepared spell and an always-prepared one.
    const gift = { id: 'gift', name: 'Gift spell', spellId: await createSpell('Gift spell'), level: 1, availability: 'preparable' };
    const ward = { id: 'ward', name: 'Ward spell', spellId: await createSpell('Ward spell'), level: 1, availability: 'alwaysPrepared' };
    const copied = (await put({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      spellSources: [{ ...sheet.build.spellSources[0], spells: [...sheet.build.spellSources[0].spells, picks[8]] },
        { id: 'feat', origin: { name: 'Gift' }, spells: [gift, ward] }] } }).expect(200)).body as PcSheet;
    const two = levelTo(copied, wizard, 2);
    const extra = picks.slice(6, 8);
    await put({ ...two, build: { ...two.build, levels: [...copied.build.levels!, { level: 2, classId: ID, spells: extra.map(row => row.spellId) }],
      spellSources: [{ ...copied.build.spellSources[0], spells: [...copied.build.spellSources[0].spells, ...extra] }, copied.build.spellSources[1]] } }).expect(200);
    const saved = await read();
    expect(saved.build.levels?.flatMap(level => level.spells)).toEqual(picks.slice(0, 8).map(spell => spell.spellId));
    expect(saved.calculated.pools.find(pool => pool.id === 'slot:1')?.capacity).toBe(3);
    sheet = fifth === 'none' ? saved : await prepare(saved, fifth === 'book' ? book[4].id : extra[0].id);
    // The feat's spell is prepared last: the newest overall, but not the class source's.
    const ready = await prepare(sheet, gift.id, 'feat');
    expect(ready.calculated.spellPreparation[0]).toMatchObject({ count: fifth === 'none' ? 4 : 5, limit: 5 });
    const undo = resolveChangePlan(ready, { kind: 'removeLevels', fromLevel: 2 }, new Map([[wizard.id, wizard]]));
    expect(undo.removes.filter(row => row.what === 'spell').map(row => row.label)).toEqual([...extra.map(row => row.name), ...unprepared]);
    await put({ expectedRevision: ready.revisions.build, build: undo.build }).expect(200);
    const lowered = await read();
    expect(lowered.build.spellSources).toEqual(copied.build.spellSources);
    expect(lowered.play.preparedSpellIds).toEqual([...book.slice(0, 4).map(spell => spell.id), gift.id]);
    expect(lowered.calculated.spellPreparation).toMatchObject([{ sourceId: 'book', limit: 4, count: 4 }, { sourceId: 'feat', count: 1 }]);
    expect(lowered.calculated.spells.find(spell => spell.id === ward.id)).toMatchObject({ prepared: true });
    await command({ kind: 'setPrepared', sourceId: 'book', spellId: book[5].id, prepared: true, expected: expected(lowered) }).expect(409);
  });
});

// Character rules C4-1. The raw records keep the pinned shapes, and `old` converts them as before the correction, so each
// journey starts from a sheet a player already holds and takes Update in Features.
describe('reviewed free casts and the Crown of Spellfire use', () => {
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const choose = { choose: ['int', 'wis', 'cha'] };
  const barbarian = { name: 'Barbarian', source: 'PHB', hd: { number: 1, faces: 12 } };
  const inputs = (old: boolean) => {
    // A resource name no rule expects leaves the record to the ordinary walker, which is the old conversion.
    const package_ = (group: object) => [old ? { ...group, resourceName: 'old' } : group];
    const subclass = (name: string, className: string, classSource: string, source: string, group: object) =>
      ({ name, shortName: name, className, classSource, source, additionalSpells: package_(group) });
    return {
      classFiles: [{ file: 'class/test.json', data: {
        class: [barbarian, { name: 'Bard', source: 'XPHB', hd: { number: 1, faces: 8 }, casterProgression: 'full', spellcastingAbility: 'cha',
          preparedSpellsProgression: [4, 5, 6, 7, 9, 10] },
        { name: 'Sorcerer', source: 'XPHB', hd: { number: 1, faces: 6 },
          classTableGroups: [{ colLabels: ['Sorcery Points'], rows: Array.from({ length: 20 }, (_, i) => [i ? i + 1 : 0]) }] }],
        subclass: [
          subclass('Ancestral Guardian', 'Barbarian', 'PHB', 'XGE', { innate: { 10: ['augury', 'clairvoyance'] } }),
          subclass('Glamour', 'Bard', 'XPHB', 'XPHB', { prepared: { 6: ['command|xphb'] }, innate: { 6: ['command|xphb'] } }),
          { name: 'Spellfire Sorcery', shortName: 'Spellfire', source: 'FRHoF', className: 'Sorcerer', classSource: 'XPHB' },
        ],
        subclassFeature: [{ name: 'Crown of Spellfire', source: 'FRHoF', className: 'Sorcerer', classSource: 'XPHB', subclassShortName: 'Spellfire',
          subclassSource: 'FRHoF', level: 18, consumes: { name: 'Sorcery Point', amount: 7 }, entries: ['Alter Innate Sorcery.'] }],
      } }],
      feats: { feat: [
        { name: 'Fey Teleportation', source: 'XGE', additionalSpells: package_({ ability: 'int', innate: { _: { daily: { 1: ['misty step'] } } } }) },
        { name: 'Mark of Hospitality', source: 'EFA', additionalSpells: package_({ ability: choose, prepared: {
          _: { daily: { 1: ['purify food and drink|xphb', 'unseen servant|xphb'] } }, 3: { daily: { 1: ['calm emotions|xphb'] } },
        } }) },
      ] },
      races: { race: [{ name: 'Genasi', source: 'MPMM' }], subrace: [{ name: 'Earth', source: 'MPMM', raceName: 'Genasi', raceSource: 'MPMM',
        additionalSpells: package_({ ability: choose, innate: { 5: ['pass without trace'] } }) }] },
      backgrounds: { background: [] }, optionalFeatures: { optionalfeature: [] },
    };
  };

  async function catalog() {
    const made = await setup();
    const load = async (old: boolean | 'counted') => {
      const plan = buildPcCatalogImportPlan(inputs(old === true), createSourceFilter({ exclude: [], includeReprinted: true }));
      expect(plan.invalid).toEqual([]);
      const crown = plan.rows.find(row => row.name === 'Crown of Spellfire')!.content.metadata;
      if (old === 'counted') {
        const { spellGrant } = plan.rows.find(row => row.name === 'Glamour')!.content.metadata.spellSuggestions!.find(row => row.spellGrant?.castTerms)!;
        spellGrant!.terms = { kind: 'limited', capacity: { kind: 'fixed', uses: 1 }, recovery: 'long', per: 'spell' };
        delete spellGrant!.castTerms;
      } else if (old) {
        delete crown.resources;
        crown.consumes = [{ resourceKey: 'sorcery-points', amount: 7 }];
      }
      await import5eToolsPcCatalog(plan, { revision: old ? String(old) : 'corrected', mode: 'upsert', continueOnError: false });
    };
    await load(true);
    const [rows] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, name FROM pc_catalog_options');
    const option = (name: string) => made.detail(rows.find(row => row.name === name)!.id as number);
    const printings = async (...spells: [name: string, level: number, source?: string][]) => {
      const { results } = await import5eToolsSpells(spells.map(([name, level, source = 'PHB']) => ({
        name, source, level, school: 'V', time: [{ number: 1, unit: 'action' }], range: { type: 'point', distance: { type: 'self' } },
        components: { v: true }, duration: [{ type: 'instant' }], entries: ['Rules.'],
      })));
      expect(results.map(result => result.status)).toEqual(spells.map(() => 'inserted'));
    };
    const run = async (body: object) => (await made.command(body).expect(200)).body as PcSheet;
    const spell = (sheet: PcSheet, name: string, mode?: 'free') => sheet.build.spellSources.flatMap(source =>
      source.spells.map(row => ({ ...row, sourceId: source.id }))).find(row => row.name === name && (!mode || row.freeUsePoolId !== undefined))!;
    const castBody = (sheet: PcSheet, name: string, slot?: string) => {
      const { id: spellId, sourceId, freeUsePoolId } = spell(sheet, name, slot ? undefined : 'free');
      return { kind: 'cast', spellId, sourceId, expected: expected(sheet),
        payment: slot ? { kind: 'slot', poolId: slot } : { kind: 'freeUse', poolId: freeUsePoolId } };
    };
    const free = (sheet: PcSheet, name: string) => {
      const row = spell(sheet, name, 'free');
      expect(row, `${name} in ${JSON.stringify(sheet.build.spellSources.flatMap(source => source.spells.map(own => [own.name, own.freeUsePoolId])))}`).toBeDefined();
      return sheet.calculated.pools.find(pool => pool.id === row.freeUsePoolId)?.current;
    };
    const rest = (sheet: PcSheet, kind: 'short' | 'long') => run({ kind: 'rest', expected: expected(sheet), rest: { kind, completed: true } });
    const refresh = (sheet: PcSheet, originRef: string) => run({ kind: 'refreshOrigin', originRef, expected: { build: sheet.revisions.build } });
    const undo = async (sheet: PcSheet, fromLevel: number, ...options: PcCatalogOptionDetail[]) => {
      const plan = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel }, new Map(options.map(row => [row.id, row])));
      return (await made.save({ build: plan.build, entity: plan.entity, expectedRevision: sheet.revisions.build }).expect(200)).body as PcSheet;
    };
    const take = (option: PcCatalogOptionDetail, build: PcBuild, level: number, selections?: PcFeatureChoice[], classId?: PcClassId) => ({
      optionId: option.id, classId, selections,
      keys: resolveAcquirePlan(option, { build, characterLevel: level, classId, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
    });
    /** A class at a level, with its subclass and anything else taken in the same save. */
    const start = async (cls: PcCatalogOptionDetail, level: number, subclass?: PcCatalogOptionDetail, ...more: PcCatalogOptionDetail[]) => {
      const request = made.levelTo(await made.read(), cls, level);
      if (subclass) request.build.classes[0].subclass = pcBuildOrigin(subclass);
      const preview = previewClassRules(request.build, cls);
      const acquire = [...request.acquire, ...(subclass ? [take(subclass, preview, level, undefined, ID)] : []),
        ...more.map(row => take(row, preview, level, undefined, ID))];
      return (await made.save({ ...request, acquire }).expect(200)).body as PcSheet;
    };
    return { ...made, load, option, printings, run, spell, castBody, free, rest, refresh, undo, take, start };
  }

  test('Fey Teleportation returns on a Short Rest, and each Mark spell has its own Long Rest use beside its slots', async () => {
    const made = await catalog();
    const { read, save, command, load, option, printings, run, spell, castBody, free, rest, refresh, undo, take, levelTo } = made;
    await printings(['Misty Step', 2], ['Purify Food and Drink', 1, 'XPHB'], ['Unseen Servant', 1, 'XPHB'], ['Calm Emotions', 2, 'XPHB']);
    const { option: runeguard } = await made.runeguard();
    const [fey, mark] = [await option('Fey Teleportation'), await option('Mark of Hospitality')];
    const request = levelTo(await read(), runeguard, 3);
    const selections = [{ key: 'spellcasting-ability', selections: [{ key: 'cha', label: 'Charisma' }] }];
    let sheet = (await save({ ...request, acquire: [...request.acquire, take(fey, request.build, 3), take(mark, request.build, 3, selections)] })
      .expect(200)).body as PcSheet;
    expect(spell(sheet, 'Purify Food and Drink').freeUsePoolId).toBe(spell(sheet, 'Unseen Servant').freeUsePoolId);
    sheet = await run(castBody(sheet, 'Purify Food and Drink'));
    sheet = await run(castBody(sheet, 'Misty Step'));

    await load(false);
    // An unrelated save keeps the shared counters, what was spent from them and their links.
    const noted = structuredClone(sheet.build);
    noted.spellSources.flatMap(source => source.spells).find(row => row.name === 'Unseen Servant')!.note = 'Butler';
    const resaved = (await save({ build: noted, expectedRevision: sheet.revisions.build }).expect(200)).body as PcSheet;
    expect(resaved.build).toEqual(noted);
    expect(resaved.play.spent).toEqual(sheet.play.spent);
    expect(Object.values(resaved.play.spent)).toEqual([1, 1]);
    sheet = resaved;
    for (const feature of sheet.build.features.filter(row => [fey.id, mark.id].includes(row.source.catalogId!))) {
      sheet = await refresh(sheet, `feature:${feature.id}`);
    }
    const names = ['Misty Step', 'Purify Food and Drink', 'Unseen Servant', 'Calm Emotions'];
    const balances = (at: PcSheet) => names.map(name => free(at, name));
    // The old shared use cannot say which spell was cast: the replacing pools start full.
    expect(balances(sheet)).toEqual([1, 1, 1, 1]);
    expect(new Set(names.map(name => spell(sheet, name).freeUsePoolId)).size).toBe(4);
    expect(names.map(name => spell(sheet, name).withSlot)).toEqual([false, true, true, true]);
    expect(Object.keys(sheet.play.spent)).toEqual([]);

    sheet = await run(castBody(sheet, 'Misty Step'));
    sheet = await run(castBody(sheet, 'Purify Food and Drink'));
    await command(castBody(sheet, 'Purify Food and Drink')).expect(409);
    await command(castBody(sheet, 'Misty Step', 'slot:1')).expect(409);
    sheet = await run(castBody(sheet, 'Unseen Servant'));
    sheet = await run(castBody(sheet, 'Purify Food and Drink', 'slot:1'));
    sheet = await rest(sheet, 'short');
    expect(balances(sheet)).toEqual([1, 0, 0, 1]);
    sheet = await rest(sheet, 'long');
    expect(balances(await read())).toEqual([1, 1, 1, 1]);

    const calm = spell(sheet, 'Calm Emotions').freeUsePoolId!;
    sheet = await undo(sheet, 3, runeguard, fey, mark);
    expect(spell(sheet, 'Calm Emotions')).toBeUndefined();
    expect(sheet.build.pools.map(pool => pool.id)).not.toContain(calm);
    expect(names.slice(0, 3).map(name => free(sheet, name))).toEqual([1, 1, 1]);
  });

  test('Consult the Spirits spends one use for either spell and returns it on a Short Rest', async () => {
    const made = await catalog();
    const { read, command, load, option, printings, run, spell, castBody, free, rest, refresh, undo, start } = made;
    await printings(['Augury', 2], ['Clairvoyance', 3]);
    const [cls, guardian] = [await option('Barbarian'), await option('Ancestral Guardian')];
    let sheet = await start(cls, 10, guardian);
    expect(sheet.build.pools).toEqual([]);
    await load(false);
    sheet = await refresh(await read(), `subclass:${ID}`);
    expect(sheet.build.spellSources.flatMap(source => source.spells)).toHaveLength(2);
    expect(sheet.build.pools).toHaveLength(1);
    expect(spell(sheet, 'Augury').freeUsePoolId).toBe(spell(sheet, 'Clairvoyance').freeUsePoolId);

    sheet = await run(castBody(sheet, 'Augury'));
    expect(free(sheet, 'Clairvoyance')).toBe(0);
    await command(castBody(sheet, 'Clairvoyance')).expect(409);
    sheet = await rest(sheet, 'short');
    expect(free(await read(), 'Augury')).toBe(1);
    sheet = await run(castBody(sheet, 'Clairvoyance'));
    sheet = await undo(sheet, 10, cls, guardian);
    expect(sheet.build.spellSources.flatMap(source => source.spells)).toEqual([]);
    expect(sheet.build.pools).toEqual([]);
    expect(sheet.play.spent).toEqual({});
  });

  // XPHB p. 65. An earlier import gave this Command a Long Rest use of its own, beside the one of the mantle.
  test('Mantle of Majesty casts Command at will, also on a sheet that had spent its own use for it', async () => {
    const made = await catalog();
    const { read, command, load, option, printings, run, spell, castBody, free, rest, refresh, undo, start } = made;
    await printings(['Command', 1, 'XPHB']);
    await load('counted');
    const [cls, glamour] = [await option('Bard'), await option('Glamour')];
    const commands = (at: PcSheet) => at.build.spellSources.flatMap(source => source.spells.map(row => ({ ...row, sourceId: source.id }))).filter(row => row.name === 'Command');
    let sheet = await start(cls, 6, glamour);
    sheet = await run(castBody(sheet, 'Command'));
    const poolId = spell(sheet, 'Command', 'free').freeUsePoolId!;
    expect([commands(sheet).length, free(sheet, 'Command'), sheet.play.spent]).toEqual([2, 0, { [poolId]: 1 }]);

    await load(false);
    // Nothing moves by itself. The old use keeps its count until the player takes the update.
    sheet = await read();
    await command(castBody(sheet, 'Command')).expect(409);
    const prepared = commands(sheet).find(row => !row.freeUsePoolId)!;
    sheet = await refresh(sheet, `subclass:${ID}`);
    expect([sheet.build.pools, sheet.play.spent]).toEqual([[], {}]);
    expect(commands(sheet)).toHaveLength(2);
    expect(commands(sheet)).toContainEqual(prepared);
    const mantled = commands(sheet).find(row => row.castTerms)!;
    expect(mantled).toMatchObject({ binding: { kind: 'atWill' }, castTerms: { takes: 'bonus action' } });
    for (let turn = 0; turn < 2; turn++) {
      const before = sheet.play;
      sheet = await run({ kind: 'cast', spellId: mantled.id, sourceId: mantled.sourceId, expected: expected(sheet), payment: { kind: 'atWill' } });
      expect(sheet.play.spent).toEqual(before.spent);
    }
    sheet = await run({ ...castBody(sheet, 'Command', 'slot:3'), spellId: prepared.id, sourceId: prepared.sourceId });
    sheet = await rest(sheet, 'long');
    sheet = await undo(sheet, 6, cls, glamour);
    expect(sheet.build.spellSources.flatMap(source => source.spells)).toEqual([]);
    expect(sheet.build.pools).toEqual([]);
  });

  test('Earth Genasi casts Pass without Trace once per Long Rest or with a second-level slot', async () => {
    const made = await catalog();
    const { read, save, command, load, option, printings, run, spell, castBody, free, rest, refresh, take, levelTo } = made;
    await printings(['Pass without Trace', 2]);
    const { option: runeguard } = await made.runeguard();
    const [genasi, earth] = [await option('Genasi'), await option('Earth')];
    const request = levelTo(await read(), runeguard, 5);
    const species = { ...request.build, species: pcBuildOrigin(genasi) };
    const lineage = [{ key: 'lineage', selections: [{ key: `new-${earth.id}`, label: earth.name, catalogId: earth.id }] }];
    let sheet = (await save({ ...request, build: species, acquire: [...request.acquire, take(genasi, species, 5, lineage)] }).expect(200)).body as PcSheet;
    const feature = sheet.build.features.find(row => row.source.catalogId === earth.id)!;
    const ability = [{ key: 'spellcasting-ability', selections: [{ key: 'wis', label: 'Wisdom' }] }];
    const keys = resolveAcquirePlan(earth, { build: sheet.build, entity: sheet.entity, characterLevel: 5, featureId: feature.id, selections: ability })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key);
    sheet = (await save({ build: sheet.build, expectedRevision: sheet.revisions.build,
      acquire: [{ optionId: earth.id, featureId: feature.id, selections: ability, keys }] }).expect(200)).body as PcSheet;
    await load(false);
    sheet = await refresh(await read(), `feature:${feature.id}`);
    expect(spell(sheet, 'Pass without Trace')).toMatchObject({ withSlot: true, availability: 'alwaysPrepared' });

    sheet = await run(castBody(sheet, 'Pass without Trace'));
    await command(castBody(sheet, 'Pass without Trace')).expect(409);
    await command(castBody(sheet, 'Pass without Trace', 'slot:1')).expect(409);
    sheet = await run(castBody(sheet, 'Pass without Trace', 'slot:2'));
    sheet = await rest(sheet, 'short');
    expect(free(sheet, 'Pass without Trace')).toBe(0);
    await rest(sheet, 'long');
    expect(free(await read(), 'Pass without Trace')).toBe(1);
  });

  test('Crown of Spellfire keeps its use apart from the 5 points that restore it', async () => {
    const made = await catalog();
    const { read, save, command, load, option, run, rest, undo, start, create, detail, take } = made;
    const [cls, spellfire, crown] = [await option('Sorcerer'), await option('Spellfire Sorcery'), await option('Crown of Spellfire')];
    let sheet = await start(cls, 18, spellfire, crown);
    const feature = () => sheet.build.features.find(row => row.source.catalogId === crown.id)!;
    const pool = (key: string) => {
      expect(sheet.build.pools.map(row => row.resourceKey)).toContain(key);
      const { id } = sheet.build.pools.find(row => row.resourceKey === key)!;
      return sheet.calculated.pools.find(row => row.id === id)!;
    };
    expect(feature().poolIds).toEqual([pool('sorcery-points').id]);
    await load(false);
    expect((await read()).build).toEqual(sheet.build);
    // The update review offers the new counter as a ticked line, which the client sends as `keys`.
    const added = resolveAcquirePlan(await detail(crown.id), { build: sheet.build, entity: sheet.entity, characterLevel: 18, classId: ID, featureId: feature().id })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked);
    expect(added.map(line => line.apply!.kind)).toEqual(['pool']);
    sheet = await run({ kind: 'refreshOrigin', originRef: `feature:${feature().id}`, keys: added.map(line => line.key), expected: { build: sheet.revisions.build } });
    expect(feature().poolIds).toEqual(expect.arrayContaining([pool('sorcery-points').id, pool('crown-of-spellfire').id]));

    // A second class with its own counter.
    const other = await detail((await create({ kind: 'class', name: 'Runeguard', description: 'Runes.', metadata: classRules })).id);
    const second = 'other' as PcClassId;
    const build = { ...sheet.build, classes: [...sheet.build.classes, { id: second, origin: { name: other.name, catalogId: other.id, choices: [] }, level: 1, hitDie: 12 as const }],
      levels: [...sheet.build.levels!, { level: 19, classId: second, spells: [] }] };
    sheet = (await save({ build, expectedRevision: sheet.revisions.build, acquire: [take(other, build, 19, undefined, second)] }).expect(200)).body as PcSheet;

    const spend = (key: string, amount: number) => ({ kind: 'spendPool', poolId: pool(key).id, amount, expected: expected(sheet) });
    const balances = () => ['crown-of-spellfire', 'sorcery-points', 'runes'].map(key => pool(key).current);
    expect(balances()).toEqual([1, 18, 2]);
    sheet = await run(spend('crown-of-spellfire', 1));
    expect(balances()).toEqual([0, 18, 2]);
    await command(spend('crown-of-spellfire', 1)).expect(409);
    sheet = await run(spend('sorcery-points', 14));
    await command(spend('sorcery-points', 5)).expect(409);
    sheet = await run({ kind: 'restorePool', poolId: pool('sorcery-points').id, amount: 1, expected: expected(sheet) });
    sheet = await run(spend('sorcery-points', 5));
    expect(balances()).toEqual([0, 0, 2]);
    sheet = await run({ kind: 'restorePool', poolId: pool('crown-of-spellfire').id, amount: 1, expected: expected(sheet) });
    expect(balances()).toEqual([1, 0, 2]);
    sheet = await run(spend('crown-of-spellfire', 1));
    sheet = await rest(sheet, 'short');
    expect(balances()).toEqual([0, 0, 2]);
    sheet = await rest(sheet, 'long');
    expect(balances()).toEqual([1, 18, 2]);
    sheet = await undo(sheet, 18, cls, spellfire, crown, other);
    expect(sheet.build.pools.map(row => row.resourceKey)).not.toContain('crown-of-spellfire');
  });
});

describe('spell packages saved as the client sends them (12 fix round 1)', () => {
  const daily = { uses: 1, per: 'group', recovery: 'long' } as const;
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  const FEAT = 'feature-initiate' as PcFeatureId;
  const alternatives = [{ id: 'cleric', label: 'Cleric' }, { id: 'wizard', label: 'Wizard' }, { id: 'notes', label: 'Notes' }];
  const branch = (id: string): PcFeatureChoice => ({ key: 'branch.spell-package', selections: [{ key: id, label: id }] });
  const pick = (key: string, ...spells: { spellId: number; name: string }[]): PcFeatureChoice => ({
    key, selections: spells.map(spell => ({ key: `pick-${spell.spellId}`, spellId: spell.spellId, label: spell.name })),
  });

  async function packaged(repeatable = false) {
    const made = await setup();
    const shield = { spellId: await made.createSpell('Shield'), name: 'Shield' };
    const missile = { spellId: await made.createSpell('Magic Missile'), name: 'Magic Missile' };
    const bless = { spellId: await made.createSpell('Bless'), name: 'Bless' };
    const option = await made.detail((await made.create({ kind: 'feat', name: 'Initiate', description: 'Choose magic.', metadata: {
      groups: [{ id: 'spell-package', label: 'Package', alternatives }],
      spellGroups: [
        { id: 'cleric', label: 'Cleric', ability: 'wis', branch: { groupId: 'spell-package', alternativeId: 'cleric' } },
        { id: 'wizard', label: 'Wizard', ability: 'int', branch: { groupId: 'spell-package', alternativeId: 'wizard' } },
      ],
    }, choices: [
      ...['cleric', 'wizard'].map(id => ({
        kind: 'spell' as const, key: `${id}-pick`, label: 'Spell', count: 1, mode: 'innate' as const, filter: { levels: [1] },
        branch: { groupId: 'spell-package', alternativeId: id },
        spellGrant: { groupId: id, withSlot: false, ...(repeatable
          ? { terms: id === 'wizard' ? { kind: 'chain' as const } : { kind: 'ritual' as const } } : { daily }) },
      })),
      { kind: 'manual' as const, key: 'notes-text', label: 'Notes', text: 'Use the rules text.', branch: { groupId: 'spell-package', alternativeId: 'notes' } },
    ] })).id);
    const feature = (choices: PcFeatureChoice[]): PcBuild['features'][number] => ({
      id: FEAT, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices, paragraphs: [],
    });
    const lines = (sheet: PcSheet, selections: PcFeatureChoice[], build = sheet.build) => resolveAcquirePlan(option, { build, characterLevel: 1, featureId: FEAT, selections })
      .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
    /** The Features form's Add: the feature carries the active answer, the request names the lines it grants. */
    const add = (sheet: PcSheet, choices: PcFeatureChoice[]) => {
      const build = { ...sheet.build, features: [...sheet.build.features, feature(choices)] };
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId: FEAT, keys: lines(sheet, choices, build) }] }, made.owner.token);
    };
    /** A held editor's save: the kept answers replace the feature's, and the request carries the answers given with only the lines they add. */
    const edit = (sheet: PcSheet, kept: PcFeatureChoice[], given: PcFeatureChoice[]) => {
      const before = new Set(lines(sheet, []));
      const build = { ...sheet.build, features: sheet.build.features.map(held => held.id === FEAT ? { ...held, choices: kept } : held) };
      const keys = lines(sheet, given, build).filter(key => !before.has(key));
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId: FEAT, selections: given, keys }] }, made.owner.token);
    };
    return { ...made, shield, missile, bless, option, add, edit };
  }

  test('Add keeps the selected package and its pick after a reload; without the package answer the pick is refused; a manual-only package keeps its branch', async () => {
    const { add, read, shield, option } = await packaged();
    const first = await read();
    // The raw feature of the earlier form: the pick without the synthetic package answer.
    await add(first, [pick('wizard-pick', shield)]).expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const saved = (await add(first, [branch('wizard'), pick('wizard-pick', shield)]).expect(200)).body as PcSheet;
    expect(saved.build.spellSources).toMatchObject([{ ability: 'int', featureId: FEAT, spells: [{ spellId: shield.spellId, withSlot: false }] }]);
    expect(saved.build.pools).toHaveLength(1);
    const reloaded = await read();
    expect(reloaded.build.features.find(held => held.id === FEAT)?.choices.map(row => row.key)).toEqual(['branch.spell-package', 'wizard-pick']);
    expect(reloaded.build.spellSources).toEqual(saved.build.spellSources);
    expect(resolveAcquirePlan(option, { build: reloaded.build, characterLevel: 1, featureId: FEAT }).lines.filter(line => line.apply && !line.alreadyPresent && line.kind === 'spell')).toEqual([]);
  });

  test('switching packages replaces Chain with ritual-only rights even without a pool to protect', async () => {
    const { add, read, edit, save, owner, shield, bless, command } = await packaged(true);
    const held = (await add(await read(), [branch('wizard'), pick('wizard-pick', shield)]).expect(200)).body as PcSheet;
    const [chain] = held.calculated.spells;
    expect(chain).toMatchObject({ binding: { kind: 'chain' }, rights: { atWill: true, ritual: true, withSlot: false } });
    expect(held.build.pools).toEqual([]);
    const next = [branch('cleric'), pick('cleric-pick', bless)];
    const switched = (await edit(held, next, next).expect(200)).body as PcSheet;
    const [ritual] = switched.calculated.spells;
    expect(ritual.id).not.toBe(chain.id);
    const forged = structuredClone(switched.build);
    forged.spellSources[0].spells[0].binding = chain.binding;
    const saved = (await save({ build: forged, expectedRevision: switched.revisions.build }, owner.token).expect(200)).body as PcSheet;
    expect(saved.calculated.spells).toMatchObject([{ spellId: bless.spellId, ability: 'wis', binding: { kind: 'ritual' },
      rights: { ritual: true, atWill: false, withSlot: false } }]);
    const cast = { kind: 'cast', sourceId: ritual.sourceId, spellId: ritual.id, expected: expected(saved) };
    await command({ ...cast, payment: { kind: 'atWill' } }).expect(409);
    await command({ ...cast, payment: { kind: 'ritual' } }).expect(200);
    expect((await read()).build).toEqual(saved.build);
  });

  test('a manual-only package is saved with its branch and adds nothing', async () => {
    const { add, read } = await packaged();
    const saved = (await add(await read(), [branch('notes')]).expect(200)).body as PcSheet;
    expect(saved.build.spellSources).toEqual([]);
    const reloaded = await read();
    expect(reloaded.build.features.find(held => held.id === FEAT)?.choices.map(row => [row.key, row.selections[0].key])).toEqual([['branch.spell-package', 'notes']]);
  });

  test('a held pick replaced and a package switched after the save replace the copy and its payment together, beside an independent copy', async () => {
    const { add, edit, read, command, shield, missile, bless } = await packaged();
    const first = await read();
    const independent = { id: 'manual-source', origin: { name: 'Manual' }, spells: [{ id: 'manual-copy', name: 'Shield', spellId: shield.spellId, level: 1, availability: 'preparable' }] } as unknown as PcBuild['spellSources'][number];
    const base = (await add({ ...first, build: { ...first.build, spellSources: [independent] } }, [branch('wizard'), pick('wizard-pick', shield)]).expect(200)).body as PcSheet;
    const feat = base.build.spellSources.find(source => source.featureId === FEAT)!;
    const oldPool = feat.spells[0].freeUsePoolId!;
    const spent = (await command({ kind: 'cast', sourceId: feat.id, spellId: feat.spells[0].id, payment: { kind: 'freeUse', poolId: oldPool }, expected: expected(base) }).expect(200)).body as PcSheet;
    expect(spent.play.spent[oldPool]).toBe(1);

    // Replace the pick inside the package.
    const replaced = (await edit(spent, [branch('wizard'), pick('wizard-pick', missile)], [pick('wizard-pick', missile)]).expect(200)).body as PcSheet;
    const afterReplace = replaced.build.spellSources.find(source => source.featureId === FEAT)!;
    expect(afterReplace).toMatchObject({ ability: 'int', spells: [{ spellId: missile.spellId }] });
    expect(afterReplace.spells).toHaveLength(1);
    // The group's one daily use is the package's, not the spell's: a new pick keeps the pool and what was spent of it.
    expect(afterReplace.spells[0].freeUsePoolId).toBe(oldPool);
    expect(replaced.play.spent[oldPool]).toBe(1);
    expect(replaced.build.pools.map(pool => pool.id)).toEqual([oldPool]);
    expect(replaced.build.spellSources.find(source => source.id === 'manual-source')?.spells).toEqual(independent.spells);

    // Switch the package: the first one's answer, copy and payment go; the second's arrive.
    const switched = (await edit(replaced, [branch('cleric'), pick('cleric-pick', bless)], [branch('cleric'), pick('cleric-pick', bless)]).expect(200)).body as PcSheet;
    const afterSwitch = switched.build.spellSources.find(source => source.featureId === FEAT)!;
    expect(afterSwitch).toMatchObject({ ability: 'wis', spells: [{ spellId: bless.spellId }] });
    expect(afterSwitch.spells).toHaveLength(1);
    expect(switched.build.pools).toHaveLength(1);
    expect(switched.build.pools[0].id).toBe(afterSwitch.spells[0].freeUsePoolId);
    expect(switched.build.pools[0].id).not.toBe(oldPool);
    expect(switched.play.spent[oldPool]).toBeUndefined();
    expect(switched.build.features.find(held => held.id === FEAT)?.choices.map(row => row.key)).toEqual(['branch.spell-package', 'cleric-pick']);
    expect(switched.build.spellSources.find(source => source.id === 'manual-source')?.spells).toEqual(independent.spells);
    const reloaded = await read();
    expect(reloaded.build.spellSources).toEqual(switched.build.spellSources);
    expect(reloaded.build.pools).toEqual(switched.build.pools);
    expect(reloaded.play.spent).toEqual({});
  });

  test('a half-answered held pick is completed with the full answer: both local copies survive the save and a reload', async () => {
    const { create, detail, createSpell, save, read, owner } = await setup();
    const light = { spellId: await createSpell('Light', false, 0), name: 'Light' };
    const spark = { spellId: await createSpell('Spark', false, 0), name: 'Spark' };
    const option = await detail((await create({ kind: 'feat', name: 'Cantrip Initiate', description: 'Two cantrips.', choices: [
      { kind: 'spell', key: 'cantrips', label: 'Cantrips', count: 2, mode: 'known', filter: { levels: [0] } },
    ] })).id);
    const feat: PcBuild['features'][number] = { id: FEAT, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices: [], paragraphs: [] };
    const first = await read();
    const held = (await save({ expectedRevision: first.revisions.build, build: { ...first.build, features: [feat] } }, owner.token).expect(200)).body as PcSheet;
    const answer = (...spells: typeof light[]): PcFeatureChoice => ({ key: 'cantrips', selections: spells.map(spell => ({ key: `pick-${spell.spellId}`, spellId: spell.spellId, label: spell.name })) });
    const keysOf = (sheet: PcSheet, selections: PcFeatureChoice[]) => resolveAcquirePlan(option, { build: sheet.build, characterLevel: 1, featureId: FEAT, selections })
      .lines.filter(line => line.apply && !line.alreadyPresent && line.kind === 'spell').map(line => line.key);
    const one = (await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [{ optionId: option.id, featureId: FEAT, selections: [answer(light)], keys: keysOf(held, [answer(light)]) }] }, owner.token).expect(200)).body as PcSheet;
    const [copy] = one.build.spellSources[0].spells;
    expect(one.build.spellSources[0].spells.map(row => row.spellId)).toEqual([light.spellId]);

    // After a reload the open pick still holds the first cantrip; finishing it sends both and only the new line.
    const reloaded = await read();
    expect(reloaded.build.features[0].choices[0].selections.map(row => row.spellId)).toEqual([light.spellId]);
    const full = [answer(light, spark)];
    const keys = keysOf(reloaded, full);
    expect(keys).toHaveLength(1);
    const done = (await save({ expectedRevision: reloaded.revisions.build, build: reloaded.build, acquire: [{ optionId: option.id, featureId: FEAT, selections: full, keys }] }, owner.token).expect(200)).body as PcSheet;
    expect(done.build.spellSources[0].spells.map(row => row.spellId)).toEqual([light.spellId, spark.spellId]);
    expect(done.build.spellSources[0].spells[0].id).toBe(copy.id);
    const after = await read();
    expect(after.build.spellSources).toEqual(done.build.spellSources);
    expect(after.build.features[0].choices[0].selections.map(row => row.spellId)).toEqual([light.spellId, spark.spellId]);
    expect(keysOf(after, full)).toEqual([]);
  });
});

describe('Cold Caster\'s "a different Wizard cantrip" package (Q72)', () => {
  const FEAT = 'feature-cold-caster' as PcFeatureId;
  const pkg = (id: string) => ({ groupId: 'spell-package', alternativeId: id });
  const branch = (id: string): PcFeatureChoice => ({ key: 'branch.spell-package', selections: [{ key: id, label: id }] });
  const KEY = 'spells-2-known-_-1';

  async function coldCaster() {
    const made = await setup();
    const ray = { spellId: await made.createSpell('Ray of Frost', false, 0), name: 'Ray of Frost' };
    const bolt = { spellId: await made.createSpell('Fire Bolt', false, 0), name: 'Fire Bolt' };
    // The pinned FRHoF conversion: package 1 names Ray of Frost, package 2 asks for a Wizard cantrip.
    const option = await made.detail((await made.create({ kind: 'feat', name: 'Cold Caster', description: 'Frost.', metadata: {
      groups: [{ id: 'spell-package', label: 'Spell package', alternatives: [{ id: 'spells-1', label: 'Spell package 1' }, { id: 'spells-2', label: 'Spell package 2' }] }],
      spellGroups: [{ id: 'spells-1', label: 'Spell package 1', ability: 'int', branch: pkg('spells-1') }, { id: 'spells-2', label: 'Spell package 2', ability: 'int', branch: pkg('spells-2') }],
      spellSuggestions: [{ name: 'Ray of Frost', source: 'IRONVALE', mode: 'known', spellGrant: { groupId: 'spells-1' } }],
    }, choices: [{
      kind: 'spell', key: KEY, label: 'Choose spells', count: 1, mode: 'known', filter: { levels: [0], classes: ['Wizard'] },
      branch: pkg('spells-2'), spellGrant: { groupId: 'spells-2' },
    }] })).id);
    /** The Features form's Add: the feature carries the answers, the request names the lines they grant. */
    const add = (sheet: PcSheet, choices: PcFeatureChoice[]) => {
      const feature: PcBuild['features'][number] = { id: FEAT, category: 'feat', source: { name: option.name, catalogId: option.id }, name: option.name, choices, paragraphs: [] };
      const build = { ...sheet.build, features: [...sheet.build.features, feature] };
      const keys = resolveAcquirePlan(option, { build, characterLevel: 1, featureId: FEAT, selections: choices })
        .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, featureId: FEAT, keys }] }, made.owner.token);
    };
    const pick = (spell: { spellId: number; name: string }): PcFeatureChoice => ({ key: KEY, selections: [{ key: `pick-${spell.spellId}`, spellId: spell.spellId, label: spell.name }] });
    return { ...made, ray, bolt, add, pick };
  }
  const names = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.name));

  test('the alternative refuses Ray of Frost on save and takes another Wizard cantrip', async () => {
    const { add, pick, ray, bolt, read } = await coldCaster();
    const first = await read();
    const refused = (await add(first, [branch('spells-2'), pick(ray)]).expect(400)).body as { details: { path: string; message: string }[] };
    expect(refused.details).toEqual([expect.objectContaining({ message: 'Cold Caster grants Ray of Frost in its other package: choose a different spell.' })]);
    expect((await read()).revisions).toEqual(first.revisions);
    const saved = (await add(first, [branch('spells-2'), pick(bolt)]).expect(200)).body as PcSheet;
    expect(names(saved)).toEqual(['Fire Bolt']);
  });

  test('package 1 still grants Ray of Frost', async () => {
    const { add, read } = await coldCaster();
    await add(await read(), [branch('spells-1')]).expect(200);
    expect(names(await read())).toEqual(['Ray of Frost']);
  });
});

describe('Undo\'s preparation trim (Q69 fix round 1)', () => {
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });
  /** The ids a change plan unprepares while their spells stay in the build: what the client confirms. */
  const unpreparedBy = (plan: ReturnType<typeof resolveChangePlan>) => plan.drops.preparedSpellIds
    .filter(id => plan.build.spellSources.some(source => source.spells.some(spell => spell.id === id)));

  /** A Wizard 2 with six book spells at INT `int`, every one of them preparable, nothing prepared yet. */
  async function wizardTwo(spellcasting: NonNullable<PcCatalogCreateInput['metadata']>['spellcasting'], int: number) {
    const made = await setup();
    const { read, save, command, createSpell, create, detail, levelTo, onList, owner } = made;
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: { spellcasting } })).id);
    const book: { name: string; spellId: number; id: string; level: number; availability: string; inSpellbook: boolean }[] = [];
    for (let index = 0; index < 6; index++) {
      const name = `Book spell ${index}`;
      const spellId = await createSpell(name);
      await onList(spellId, wizard.id);
      book.push({ name, spellId, id: `book-${index}`, level: 1, availability: 'preparable', inSpellbook: true });
    }
    const first = await read();
    const request = levelTo(first, wizard, 2);
    await save({ ...request, entity: { abilityScores: { ...first.entity.abilityScores, int } }, build: { ...request.build,
      spellSources: [{ id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, spells: book, ritualFromSpellbook: true }],
      levels: [{ classId: ID, level: 1, spells: book.map(row => row.spellId) }, { classId: ID, level: 2, spells: [] }] } }).expect(200);
    const prepare = async (sheet: PcSheet, id: string, prepared = true) => (await command({ kind: 'setPrepared', sourceId: 'book', spellId: id,
      prepared, expected: expected(sheet) }).expect(200)).body as PcSheet;
    const undo = (sheet: PcSheet) => resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel: 2 }, new Map([[wizard.id, wizard]]));
    const put = (sheet: PcSheet, plan: ReturnType<typeof undo>, unprepared = unpreparedBy(plan)) =>
      made.save({ expectedRevision: sheet.revisions.build, build: plan.build, entity: plan.entity, unprepared }, owner.token);
    return { ...made, wizard, book, prepare, undo, put };
  }

  test('19-R1: with an item that sets INT, the preview names exactly what the save unprepares', async () => {
    const { read, book, prepare, undo, put, replaceInventory, gm } = await wizardTwo({
      ability: 'int', progression: 'full', preparation: 'prepared', countFormula: { ability: 'int', levelFactor: 1 }, bookByLevel: [6, 2], allowLowerBookLevels: true,
    }, 16);
    const headband = ((await asToken(createHttpAgent().post('/api/dnd5e/items'), gm.token).send({
      name: 'Headband', source: 'HB', category: 'wondrous item', rarity: 'uncommon', requiresAttunement: false, aliases: [],
      details: { effects: [{ kind: 'abilityScore', ability: 'int', mode: 'set', value: 19 }] }, placement: { campaignIds: null, hidden: false },
    }).expect(201)).body as { item: { id: number } }).item;
    await replaceInventory([{ name: 'Headband', quantity: 1, itemId: headband.id, equipped: true }]);
    let sheet = await read();
    // INT 19 from the item: 4 + 2 at Wizard 2, 4 + 1 at Wizard 1 (INT 16 alone would give 3 + 2 and 3 + 1).
    for (const spell of book) sheet = await prepare(sheet, spell.id);
    expect(sheet.calculated.spellPreparation[0]).toMatchObject({ limit: 6, count: 6 });
    const plan = undo(sheet);
    expect(unpreparedBy(plan)).toEqual(['book-5']);
    await put(sheet, plan).expect(200);
    const saved = await read();
    expect(saved.play.preparedSpellIds).toEqual(sheet.play.preparedSpellIds.filter(id => !plan.drops.preparedSpellIds.includes(id)));
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ limit: 5, count: 5 });
    expect(saved.build.spellSources[0].spells.map(spell => spell.id)).toEqual(book.map(spell => spell.id));
  });

  test('19-R3: a preparation changed after the preview refuses the confirmed trim with a 409, and a fresh confirmation saves', async () => {
    const { read, book, prepare, undo, put, stored } = await wizardTwo({
      ability: 'int', progression: 'full', preparation: 'prepared', countByLevel: [4, 5], bookByLevel: [6, 2], allowLowerBookLevels: true,
    }, 10);
    let sheet = await read();
    for (const spell of book.slice(0, 5)) sheet = await prepare(sheet, spell.id);
    const confirmed = undo(sheet);
    expect(unpreparedBy(confirmed)).toEqual(['book-4']);
    // Another controller unprepares and prepares Book spell 0 again before the save takes the lock: it is now the newest.
    let moved = await prepare(sheet, 'book-0', false);
    moved = await prepare(moved, 'book-0');
    expect(moved.revisions.build).toBe(sheet.revisions.build);
    const refused = (await put(sheet, confirmed).expect(409)).body as PcSheetConflict;
    expect(refused).toMatchObject({ reason: 'stale', domain: 'play' });
    const unchanged = await read();
    expect(unchanged.revisions).toEqual(moved.revisions);
    expect(unchanged.play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4', 'book-0']);
    expect((await stored())?.build.classes[0].level).toBe(2);
    // The client's fresh plan from the latest sheet names the new newest, and its confirmation saves.
    const fresh = undo(unchanged);
    expect(unpreparedBy(fresh)).toEqual(['book-0']);
    await put(unchanged, fresh).expect(200);
    expect((await read()).play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4']);
  });
});

describe('a moved level\'s preparation trim (Q69 fix round 2)', () => {
  const FT = 'fighter' as PcClassId;
  const expected = ({ revisions: { build, play } }: PcSheet) => ({ build, play });

  /**
   * A formula Wizard 1 / Fighter 1 / Wizard 2 in character-level order (INT 16: 3 + 2 at Wizard 2), with book 0–4
   * prepared in order. Fighter 2 gives Action Surge, and with `keen` a feature that raises INT by 2.
   */
  async function wizardFighterWizard(keen: boolean) {
    const made = await setup();
    const { read, save, command, createSpell, create, detail, onList, owner } = made;
    const wizard = await detail((await create({ kind: 'class', name: 'Wizard', description: 'Book.', metadata: { spellcasting: {
      ability: 'int', progression: 'full', preparation: 'prepared', countFormula: { ability: 'int', levelFactor: 1 }, bookByLevel: [6, 2], allowLowerBookLevels: true,
    } } })).id);
    const surge = await create({ kind: 'classFeature', name: 'Action Surge', description: 'Surge.', level: 2 });
    const drill = await create({ kind: 'classFeature', name: 'Keen Drill', description: 'Study.', level: 2, metadata: { abilityIncreases: [{ ability: 'int', amount: 2 }] } });
    const fighter = await detail((await create({ kind: 'class', name: 'Fighter', description: 'Fights.', references: [
      { relation: 'progression', optionId: surge.id, level: 2 }, ...(keen ? [{ relation: 'progression' as const, optionId: drill.id, level: 2 }] : []),
    ] })).id);
    const book: { name: string; spellId: number; id: string; level: number; availability: string; inSpellbook: boolean }[] = [];
    for (let index = 0; index < 6; index++) {
      const name = `Book spell ${index}`;
      const spellId = await createSpell(name);
      await onList(spellId, wizard.id);
      book.push({ name, spellId, id: `book-${index}`, level: 1, availability: 'preparable', inSpellbook: true });
    }
    const first = await read();
    const entity = { ...first.entity, abilityScores: { ...first.entity.abilityScores, int: 16 } };
    const build: PcBuild = { ...first.build, startingClassId: ID, classes: [
      { id: ID, origin: { name: wizard.name, catalogId: wizard.id, choices: [] }, level: 2, hitDie: 6 },
      { id: FT, origin: pcBuildOrigin(fighter), level: 1, hitDie: 10 },
    ], levels: [{ level: 1, classId: ID, spells: book.map(row => row.spellId) }, { level: 2, classId: FT, spells: [] }, { level: 3, classId: ID, spells: [] }],
    spellSources: [{ id: 'book', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id }, spells: book, ritualFromSpellbook: true }] } as PcBuild;
    const keys = resolveAcquirePlan(wizard, { build, entity, classId: ID, characterLevel: 3 }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    await save({ expectedRevision: 0, build, entity: { abilityScores: entity.abilityScores }, acquire: [{ optionId: wizard.id, classId: ID, keys }] }).expect(200);
    const prepare = async (sheet: PcSheet, id: string, prepared = true) => (await command({ kind: 'setPrepared', sourceId: 'book', spellId: id,
      prepared, expected: expected(sheet) }).expect(200)).body as PcSheet;
    let sheet = await read();
    for (const spell of book.slice(0, 5)) sheet = await prepare(sheet, spell.id);
    expect(sheet.calculated.spellPreparation[0]).toMatchObject({ sourceId: 'book', limit: 5, count: 5 });
    const catalog = new Map([wizard, fighter, await detail(surge.id), await detail(drill.id)].map(option => [option.id, option]));
    /**
     * The client's Confirm for moving level 3 to the Fighter: the change plan, the requests its acquisition preview sends
     * (Fighter 2's features, then Keen Drill's increase), and the trim worked out on the build and entity they leave.
     */
    const confirm = (from: PcSheet) => {
      const plan = resolveChangePlan(from, { kind: 'class', level: 3, toClassId: FT }, catalog);
      const features = [surge, ...(keen ? [drill] : [])];
      const acquire: PcAcquireRequest[] = [{ optionId: fighter.id, classId: FT, keys: features.map(row => `${fighter.id}:feature:${row.id}`) }];
      let int = plan.entity.abilityScores.int;
      if (keen) {
        const raise = resolveAcquirePlan(catalog.get(drill.id)!, { build: plan.build, entity: plan.entity, classId: FT, characterLevel: 3 }).lines
          .filter(line => line.apply?.kind === 'abilityIncrease');
        acquire.push({ optionId: drill.id, classId: FT, keys: raise.map(line => line.key) });
        int += 2;
      }
      const settled = pcAcquiredTrim(from, plan, { build: plan.build, entity: { ...plan.entity, abilityScores: { ...plan.entity.abilityScores, int } } });
      const body = (unprepared: string[]) => ({ expectedRevision: from.revisions.build, build: plan.build, entity: plan.entity, acquire, unprepared });
      return { plan, settled, unprepared: pcPlanUnprepared(settled), body };
    };
    return { ...made, prepare, confirm, sheet, put: (body: object) => save(body, owner.token) };
  }

  test('19-R3: a preparation changed after the preview refuses the move with a 409, nothing changes, and a fresh confirmation saves', async () => {
    const { read, prepare, confirm, sheet, put, stored } = await wizardFighterWizard(false);
    const confirmed = confirm(sheet);
    expect(confirmed.unprepared).toEqual(['book-4']);
    expect(confirmed.settled.removes.filter(row => row.what === 'spell').map(row => row.label)).toEqual(['Book spell 4 (no longer prepared)']);
    // Another controller unprepares and prepares Book spell 0 again before the save takes the lock: it is now the newest.
    let moved = await prepare(sheet, 'book-0', false);
    moved = await prepare(moved, 'book-0');
    expect(moved.revisions.build).toBe(sheet.revisions.build);
    const refused = (await put(confirmed.body(confirmed.unprepared)).expect(409)).body as PcSheetConflict;
    expect(refused).toMatchObject({ reason: 'stale', domain: 'play' });
    const unchanged = await read();
    expect(unchanged.revisions).toEqual(moved.revisions);
    expect(unchanged.play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4', 'book-0']);
    expect(unchanged.build.features).toEqual([]);
    expect((await stored())?.build.classes.map(entry => [entry.id, entry.level])).toEqual([[ID, 2], [FT, 1]]);
    // The client's fresh confirmation from the latest sheet names the new newest, and saves with the acquisition.
    const fresh = confirm(unchanged);
    expect(fresh.unprepared).toEqual(['book-0']);
    await put(fresh.body(fresh.unprepared)).expect(200);
    const saved = await read();
    expect(saved.build.classes.map(entry => [entry.id, entry.level])).toEqual([[ID, 1], [FT, 2]]);
    expect(saved.build.features.map(feature => feature.name)).toEqual(['Action Surge']);
    expect(saved.play.preparedSpellIds).toEqual(['book-1', 'book-2', 'book-3', 'book-4']);
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ limit: 4, count: 4 });
    expect(saved.build.spellSources[0].spells.map(spell => spell.id)).toEqual(sheet.build.spellSources[0].spells.map(spell => spell.id));
  });

  test('a move whose acquisition raises the limit saves on the first confirmation, unpreparing nothing', async () => {
    const { read, confirm, sheet, put } = await wizardFighterWizard(true);
    const confirmed = confirm(sheet);
    // The plan alone (INT 16) would take Book spell 4; Keen Drill's INT 18 keeps all five at Wizard 1 (4 + 1).
    expect(pcPlanUnprepared(confirmed.plan)).toEqual(['book-4']);
    expect(confirmed.unprepared).toEqual([]);
    expect(confirmed.settled.removes.filter(row => row.what === 'spell')).toEqual([]);
    // The pre-acquisition list is what the server refuses: confirming it would loop on 409.
    expect((await put(confirmed.body(pcPlanUnprepared(confirmed.plan))).expect(409)).body).toMatchObject({ reason: 'stale', domain: 'play' });
    await put(confirmed.body(confirmed.unprepared)).expect(200);
    const saved = await read();
    expect(saved.entity.abilityScores.int).toBe(18);
    expect(saved.build.features.map(feature => feature.name)).toEqual(['Action Surge', 'Keen Drill']);
    expect(saved.play.preparedSpellIds).toEqual(sheet.play.preparedSpellIds);
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ limit: 5, count: 5 });
  });
});

describe('catalog spell filters and slot-level grants', () => {
  type Spell5e = Pick<SpellCreateRequest, 'name'> & Partial<SpellCreateRequest>;
  type Made = Awaited<ReturnType<typeof setup>>;

  async function scene() {
    const made = await setup();
    const spell = async (input: Spell5e) => ((await asToken(made.http.post('/api/dnd5e/spells'), made.gm.token).send({
      source: 'IRONVALE', level: 1, school: 'evocation', ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
      range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: 'Rules.',
      classes: ['Wizard'], damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false }, ...input,
    } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;
    // A full caster: rank 2 slots at level 3.
    const option = await made.detail((await made.create({
      kind: 'class', name: 'Abjurer', description: 'Casts.', metadata: { ...classRules, spellcasting: { ...classRules.spellcasting, progression: 'full' } },
    })).id);
    const level = async (to: number) => (await made.save(made.levelTo(await made.read(), option, to)).expect(200)).body as PcSheet;
    return { ...made, spell, option, level };
  }
  const answer = (key: string, ...spellIds: number[]) =>
    ({ key, selections: spellIds.map(spellId => ({ key: `new-spell-${spellId}`, label: 'Picked', spellId })) });
  /** The save a client sends for a feat or invocation: every ticked line its preview shows. */
  const take = (sheet: PcSheet, detail: PcCatalogOptionDetail, selections?: PcFeatureChoice[]) => {
    const characterLevel = Math.max(1, sheet.build.classes.reduce((sum, entry) => sum + entry.level, 0));
    const featureId = sheet.build.features.find(feature => feature.source.catalogId === detail.id)?.id;
    const keys = resolveAcquirePlan(detail, { build: sheet.build, entity: sheet.entity, characterLevel, featureId, selections }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    return { expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: detail.id, featureId, selections, keys }] };
  };
  const spellIds = (sheet: PcSheet) => sheet.build.spellSources.flatMap(source => source.spells.map(spell => spell.spellId)).sort();
  const refused = async (made: Made, body: object) => {
    const before = { revisions: (await made.read()).revisions, build: (await made.stored())?.build };
    await made.save(body).expect(400);
    expect((await made.read()).revisions).toEqual(before.revisions);
    expect((await made.stored())?.build).toEqual(before.build);
  };

  async function dragonmark({ create, detail, spell }: Awaited<ReturnType<typeof scene>>, spellSuggestions?: PcCatalogSuggestion[]) {
    const shield = await spell({ name: 'Shield', classes: ['Sorcerer'] });
    const key = 'spells-1-prepared-_-rest-1-1';
    const terms = { kind: 'limited', capacity: { kind: 'fixed', uses: 1 }, recovery: 'short', per: 'spell' } as const;
    const mark = await detail((await create({
      kind: 'feat', name: 'Aberrant Dragonmark', description: 'Aberrant Magic.',
      metadata: { spellGroups: [{ id: 'spells-1', label: 'Magic', ability: 'con' }], spellSuggestions },
      choices: [{ kind: 'spell', key, label: 'Choose spells', mode: 'prepared', count: 1, filter: { levels: [1], classes: ['Sorcerer'] },
        spellGrant: { groupId: 'spells-1', withSlot: true, terms } }],
    })).id);
    return { shield, key, terms, mark };
  }

  test('Dragonmark keeps its checked cast and private links across a hidden spell, hidden owner and player resave', async () => {
    const made = await scene();
    const { read, save, spell, hide, http, gm, campaign, owner, command, stored } = made;
    const { shield, key, terms, mark } = await dragonmark(made);
    const first = await read();
    const request = take(first, mark, [answer(key, shield)]);
    const pending = take(first, mark, [answer(key, await spell({ name: 'Wrong class' }))]);
    await save(pending, owner.token).expect(400);
    expect((await read()).revisions).toEqual(first.revisions);
    const granted = (await save(request, owner.token).expect(200)).body as PcSheet;
    const [source] = granted.build.spellSources;
    const [row] = source.spells;
    const poolId = row.freeUsePoolId!;
    const rights = { withSlot: true, ritual: false, atWill: false, poolId };
    expect(granted.calculated.spells).toMatchObject([{ ability: 'con', prepared: true, rights, binding: { ...terms, poolId, withSlot: true } }]);
    const cast = async (sheet: PcSheet) => (await command({ kind: 'cast', spellId: row.id, sourceId: source.id, payment: { kind: 'freeUse', poolId },
      expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    await asToken(http.put(`/api/dnd5e/spells/${shield}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
    for (const hiddenOwner of [false, true]) {
      if (hiddenOwner) await hide(mark.id);
      const hidden = await read();
      const saved = (await save({ expectedRevision: hidden.revisions.build, build: hidden.build }, owner.token).expect(200)).body as PcSheet;
      const reread = await read();
      expect(saved.revisions).toEqual(hidden.revisions);
      const used = await cast(reread);
      for (const sheet of [hidden, saved, reread, used]) {
        const [feature] = sheet.build.features;
        expect(feature.choices[0].selections[0].spellId).toBeUndefined();
        expect(sheet.build.spellSources[0].spells[0].spellId).toBeUndefined();
        const [view] = sheet.calculated.spells;
        expect(view.spellId).toBeUndefined();
        expect(view).toMatchObject({ eligible: true, prepared: true, rights });
        const link = hiddenOwner ? undefined : mark.id;
        expect(feature.source.catalogId).toBe(link);
        expect(pcSpellMarks(feature.source)).toHaveLength(hiddenOwner ? 0 : 1);
        expect(sheet.build.spellSources[0].origin.catalogId).toBe(link);
        expect(sheet.calculated.pools.find(pool => pool.id === poolId)?.source.catalogId).toBe(link);
      }
      expect(used.play.spent[poolId]).toBe(1);
      expect((await stored())?.build).toEqual(granted.build);
      await command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: used.revisions.build, play: used.revisions.play } }).expect(200);
    }
    const current = await read();
    const removed = (await save({ expectedRevision: current.revisions.build, build: { ...current.build, features: [] } }, owner.token).expect(200)).body as PcSheet;
    expect(removed.build.spellSources).toEqual([]);
    expect(removed.build.pools).toEqual([]);
    const retry = { ...request, expectedRevision: removed.revisions.build, build: removed.build };
    await save(retry, owner.token).expect(400);
    await hide(mark.id, false);
    await save(retry, owner.token).expect(400);
    expect((await read()).revisions).toEqual(removed.revisions);
  });

  test('removing a hidden Dragonmark saves only the manual copy from a mixed list and retires the spent use', async () => {
    const made = await scene();
    const { read, save, spell, hide, owner, command, stored } = made;
    await spell({ name: 'Light', level: 0 });
    const { shield, key, mark } = await dragonmark(made, [
      { name: 'Light', source: 'IRONVALE', mode: 'known', spellGrant: { groupId: 'spells-1' } },
    ]);
    const granted = (await save(take(await read(), mark, [answer(key, shield)]), owner.token).expect(200)).body as PcSheet;
    const [source] = granted.build.spellSources;
    const row = source.spells.find(spell => spell.spellId === shield)!;
    const poolId = row.freeUsePoolId!;
    const manual: PcSpell = { id: 'mine' as PcSpell['id'], name: 'Shield', level: 1, availability: 'preparable', note: 'My copy', dcOverride: 15 };
    source.spells.push(manual);
    const added = (await save({ expectedRevision: granted.revisions.build, build: granted.build }, owner.token).expect(200)).body as PcSheet;
    await command({ kind: 'cast', spellId: row.id, sourceId: source.id, payment: { kind: 'freeUse', poolId },
      expected: { build: added.revisions.build, play: added.revisions.play } }).expect(200);
    await hide(mark.id);
    const hidden = await read();
    expect(hidden.play.spent[poolId]).toBe(1);
    expect(hidden.build.features[0].source.catalogId).toBeUndefined();
    expect(pcSpellMarks(hidden.build.features[0].source)).toEqual([]);
    expect(hidden.build.spellSources[0].origin.catalogId).toBeUndefined();
    expect(hidden.build.spellSources[0].spells.map(spell => spell.name).sort()).toEqual(['Light', 'Shield', 'Shield']);
    const build = withoutFeature(hidden.build, hidden.build.features[0].id);
    const forged = structuredClone(build);
    forged.spellSources[0].spells.find(spell => spell.id === manual.id)!.binding = { kind: 'chain' };
    await save({ expectedRevision: hidden.revisions.build, build: forged }, owner.token).expect(400);
    expect((await read()).revisions).toEqual(hidden.revisions);
    const removed = (await save({ expectedRevision: hidden.revisions.build, build }, owner.token).expect(200)).body as PcSheet;
    for (const sheet of [removed, await read()]) {
      expect(sheet.build.features).toEqual([]);
      expect(sheet.build.spellSources).toMatchObject([{ id: source.id, spells: [manual] }]);
      expect(sheet.build.spellSources[0].featureId).toBeUndefined();
      expect(sheet.build.spellSources[0].origin).toEqual({ name: mark.name });
      expect(sheet.calculated.spells[0].rights).toBeUndefined();
      expect(sheet.build.pools).toEqual([]);
      expect(sheet.play.spent[poolId]).toBeUndefined();
    }
    expect((await stored())?.build.spellSources).toEqual(removed.build.spellSources);
    expect(removed.build.spellSources[0].spells).toEqual([manual]);
  });

  test('Abjuration Adept: a rank 2 grant arrives with rank 2 slots, leaves with Undo through a refresh, and is offered once again', async () => {
    const made = await scene();
    const { spell, option, level, create, detail, save, read, command } = made;
    const shield = await spell({ name: 'Shield', school: 'abjuration' });
    const restoration = await spell({ name: 'Lesser Restoration', school: 'abjuration', level: 2 });
    const adept = await detail((await create({
      kind: 'feat', name: 'Abjuration Adept', description: 'Wards.',
      metadata: {
        spellGroups: [{ id: 'abj', label: 'Abjuration', ability: 'int' }],
        spellSuggestions: [['Shield', 1], ['Lesser Restoration', 2]].map(([name, rank]) => ({
          name: name as string, source: 'IRONVALE', mode: 'prepared' as const, level: rank as number,
          spellGrant: { groupId: 'abj', levelBasis: 'slotLevel' as const },
        })),
      },
    })).id);
    await level(1);
    await save(take(await read(), adept)).expect(200);
    expect(spellIds(await read())).toEqual([shield]);
    // An independent copy on the character's own list.
    const typed = await read();
    await save({ expectedRevision: typed.revisions.build, build: { ...typed.build, spellSources: [...typed.build.spellSources, {
      id: 'own', origin: { name: 'Typed' }, spells: [{ id: 'typed', name: 'Lesser Restoration', level: 2, availability: 'learned', spellId: restoration }],
    }] } }).expect(200);
    await level(2);
    await level(3);
    await save(take(await read(), adept)).expect(200);
    const three = await read();
    expect(spellIds(three)).toEqual([shield, restoration, restoration].sort());

    const undo = resolveChangePlan(three, { kind: 'removeLevels', fromLevel: 3 }, new Map([[option.id, option], [adept.id, adept]]));
    await save({ expectedRevision: three.revisions.build, build: undo.build, entity: undo.entity }).expect(200);
    const two = await read();
    expect(spellIds(two)).toEqual([shield, restoration].sort());
    expect(two.build.spellSources.find(source => source.id === 'own')?.spells).toHaveLength(1);
    await command({ kind: 'refreshOrigin', originRef: `feature:${two.build.features[0].id}`, expected: { build: two.revisions.build } }).expect(200);
    expect(spellIds(await read())).toEqual(spellIds(two));

    await level(3);
    await save(take(await read(), adept)).expect(200);
    const again = await read();
    expect(spellIds(again)).toEqual(spellIds(three));
    await save(take(again, adept)).expect(200);
    expect(spellIds(await read())).toEqual(spellIds(three));
  });

  test('Fey-Touched: Misty Step and one Divination or Enchantment spell from one prompt; another school is refused', async () => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const step = await spell({ name: 'Misty Step', school: 'conjuration', level: 2 });
    const sense = await spell({ name: 'Detect Magic', school: 'divination' });
    const bolt = await spell({ name: 'Magic Missile' });
    const fey = await detail((await create({
      kind: 'feat', name: 'Fey-Touched', description: 'Fey.',
      metadata: {
        spellGroups: [{ id: 'fey', label: 'Fey Magic', ability: 'int' }],
        spellSuggestions: [{ name: 'Misty Step', source: 'IRONVALE', mode: 'prepared', spellGrant: { groupId: 'fey' } }],
      },
      choices: [{ kind: 'spell', key: 'school', label: 'Choose spells', count: 1, mode: 'prepared', spellGrant: { groupId: 'fey' },
        filter: { levels: [1], schools: ['divination', 'enchantment'] } }],
    })).id);
    expect(fey.choices).toHaveLength(1);
    await level(1);
    await refused(made, take(await read(), fey, [answer('school', bolt)]));
    await save(take(await read(), fey, [answer('school', sense)])).expect(200);
    expect(spellIds(await read())).toEqual([step, sense].sort());
  });

  test('Ritual Caster: two ritual picks, one more at level 5; a spell that is no ritual is refused', async () => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const [alarm, sense, find] = [await spell({ name: 'Alarm', ritual: true }), await spell({ name: 'Detect Magic', ritual: true }), await spell({ name: 'Find Familiar', ritual: true })];
    const bolt = await spell({ name: 'Magic Missile' });
    const rituals = (key: string, count: number, at?: number) => ({
      kind: 'spell' as const, key, label: 'Choose spells', count, level: at, mode: 'prepared' as const, filter: { levels: [1], ritual: true as const },
    });
    const caster = await detail((await create({
      kind: 'feat', name: 'Ritual Caster', description: 'Rituals.', choices: [rituals('first', 2), rituals('fifth', 1, 5)],
    })).id);
    await level(4);
    await refused(made, take(await read(), caster, [answer('first', alarm, bolt)]));
    await save(take(await read(), caster, [answer('first', alarm, sense)])).expect(200);
    await refused(made, take(await read(), caster, [answer('fifth', find)]));
    await level(5);
    const five = await read();
    await refused(made, take(five, caster, [...five.build.features[0].choices, answer('fifth', bolt)]));
    await save(take(five, caster, [...five.build.features[0].choices, answer('fifth', find)])).expect(200);
    expect(spellIds(await read())).toEqual([alarm, sense, find].sort());
  });

  test('a named choice and an own-list choice refuse a spell outside them', async () => {
    const made = await scene();
    const { spell, level, option, create, detail, save, read, onList } = made;
    const [fog, jump, ward] = [await spell({ name: 'Fog Cloud' }), await spell({ name: 'Jump' }), await spell({ name: 'Ward' })];
    await onList(ward, option.id);
    const feat = await detail((await create({
      kind: 'feat', name: 'Initiate', description: 'Initiate.', choices: [
        { kind: 'spell', key: 'named', label: 'Named', count: 1, filter: { names: ['fog cloud'] } },
        { kind: 'spell', key: 'own', label: 'Own list', count: 1, filter: { ownList: true } },
      ],
    })).id);
    await level(1);
    await refused(made, take(await read(), feat, [answer('named', jump)]));
    await refused(made, take(await read(), feat, [answer('own', jump)]));
    await save(take(await read(), feat, [answer('named', fog), answer('own', ward)])).expect(200);
    expect(spellIds(await read())).toEqual([fog, ward].sort());
  });

  test.each([
    ['Eldritch Spear', 'a range of 10+ feet'],
    ['Repelling Blast', 'an attack roll'],
  ])('%s takes only a known damaging Warlock cantrip and gives no second copy', async (name, condition) => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const cantrip = (input: Spell5e) => spell({ level: 0, classes: ['Warlock'], damageTypes: ['force'], ...input });
    const blast = await cantrip({ name: 'Eldritch Blast' });
    const unheld = await cantrip({ name: 'Chill Touch' });
    const harmless = await cantrip({ name: 'Mage Hand', damageTypes: [] });
    const foreign = await cantrip({ name: 'Fire Bolt', classes: ['Wizard'] });
    const label = `Choose a known damaging Warlock cantrip with ${condition}`;
    const invocation = await detail((await create({
      kind: 'optionalFeature', name, description: 'An invocation.', families: ['EI'],
      choices: [{ kind: 'spell', key: 'cantrip', label, count: 1, filter: { levels: [0], classes: ['Warlock'], damageTypes: ['force'], known: true } }],
    })).id);
    expect(invocation.choices[0].label).toBe(label);
    await level(2);
    const bare = await read();
    await save({ expectedRevision: bare.revisions.build, build: { ...bare.build, spellSources: [{
      id: 'own', origin: { name: 'Typed' }, spells: [blast, harmless, foreign].map(spellId => (
        { id: `copy-${spellId}`, name: 'Cantrip', level: 0, availability: 'learned', spellId })),
    }] } }).expect(200);
    for (const wrong of [unheld, harmless, foreign]) await refused(made, take(await read(), invocation, [answer('cantrip', wrong)]));
    await save(take(await read(), invocation, [answer('cantrip', blast)])).expect(200);
    const held = await read();
    expect(held.build.features[0].choices).toMatchObject([{ key: 'cantrip', selections: [{ spellId: blast }] }]);
    expect(spellIds(held)).toEqual([blast, harmless, foreign].sort());

    // Changing the saved target on the sheet is judged the same way, and the saved one is kept as it is.
    const retarget = (spellId: number) => ({ expectedRevision: held.revisions.build, build: { ...held.build,
      features: held.build.features.map(feature => ({ ...feature, choices: [answer('cantrip', spellId)] })) } });
    await refused(made, retarget(unheld));
    await save({ expectedRevision: held.revisions.build, build: held.build }).expect(200);
    expect((await read()).build.features[0].choices).toEqual(held.build.features[0].choices);
  });

  test('a new known target must survive the save: a copy the same save removes is refused, an independent one is not', async () => {
    const made = await scene();
    const { spell, level, create, detail, save, read } = made;
    const cantrip = (name: string) => spell({ name, level: 0, classes: ['Warlock'], damageTypes: ['force'] });
    const blast = await cantrip('Eldritch Blast');
    const touch = await cantrip('Chill Touch');
    const feat = await detail((await create({
      kind: 'feat', name: 'Initiate', description: 'Initiate.', choices: [{ kind: 'spell', key: 'taught', label: 'Cantrip', count: 1, filter: { levels: [0] } }],
    })).id);
    const invocation = await detail((await create({
      kind: 'optionalFeature', name: 'Agonizing Blast', description: 'An invocation.', families: ['EI'],
      choices: [{ kind: 'spell', key: 'cantrip', label: 'Target', count: 1, filter: { levels: [0], known: true } }],
    })).id);
    await level(2);
    const bare = await read();
    await save({ expectedRevision: bare.revisions.build, build: { ...bare.build, spellSources: [{
      id: 'own', origin: { name: 'Typed' }, spells: [{ id: 'touch', name: 'Chill Touch', level: 0, availability: 'learned', spellId: touch }],
    }] } }).expect(200);
    await save(take(await read(), feat, [answer('taught', blast)])).expect(200);
    await save(take(await read(), invocation, [answer('cantrip', touch)])).expect(200);
    const held = await read();

    // The feat's answer is cleared with its copy still sent, and the invocation retargeted to that copy.
    const features = (build: PcBuild, target: boolean) => build.features.map(feature => feature.source.catalogId === feat.id
      ? { ...feature, choices: [] } : target ? { ...feature, choices: [answer('cantrip', blast)] } : feature);
    const direct = (sheet: PcSheet) => ({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: features(sheet.build, true) } });
    const acquired = (sheet: PcSheet) => ({ ...take(sheet, invocation, [answer('cantrip', blast)]), build: { ...sheet.build, features: features(sheet.build, false) } });
    await refused(made, direct(held));
    await refused(made, acquired(held));

    await save({ expectedRevision: held.revisions.build, build: { ...held.build, spellSources: [...held.build.spellSources, {
      id: 'kept', origin: { name: 'Typed' }, spells: [{ id: 'blast', name: 'Eldritch Blast', level: 0, availability: 'learned', spellId: blast }],
    }] } }).expect(200);
    await save(direct(await read())).expect(200);
    const after = await read();
    expect(spellIds(after)).toEqual([blast, touch].sort());
    expect(after.build.features.find(feature => feature.source.catalogId === invocation.id)?.choices)
      .toMatchObject([{ selections: [{ spellId: blast }] }]);
  });
});

describe('a granted cantrip already known gives another one (PHB p. 118, XPHB p. 175)', () => {
  const EDITIONS = [
    { source: 'PHB', classSource: 'PHB', name: 'School of Illusion', shortName: 'Illusion', level: 2 },
    { source: 'PHB', classSource: 'XPHB', name: 'School of Illusion', shortName: 'Illusion', level: 3 },
    { source: 'XPHB', classSource: 'XPHB', name: 'Illusionist', shortName: 'Illusionist', level: 3 },
  ];
  const KEY = 'branch.granted-cantrip';
  const answer = (key: string, pick: string, spellId?: number): PcFeatureChoice =>
    ({ key, selections: [{ key: spellId === undefined ? pick : `pick-${spellId}`, label: pick, ...(spellId === undefined ? {} : { spellId }) }] });

  describe.each(EDITIONS)('$source $name of the $classSource Wizard at level $level', ({ source, classSource, name, shortName, level }) => {
    /** `packaged: false` imports the grant as it was before this step: one plain grant, no packages. */
    async function world() {
      const made = await setup();
      const minor = await made.createSpell('Minor Illusion', false, 0, false, source);
      const other = await made.createSpell('Fire Bolt', false, 0, false, source);
      const plan = buildPcCatalogImportPlan({
        classFiles: [{ file: 'class/class-wizard.json', data: {
          class: [{ name: 'Wizard', source: classSource, hd: { number: 1, faces: 6 }, casterProgression: 'full', spellcastingAbility: 'int',
            cantripProgression: [3, 3, 3, 4, 4], preparedSpellsProgression: [4, 5, 6, 7, 9] }],
          subclass: [{ name, shortName, className: 'Wizard', classSource, source,
            additionalSpells: [{ known: { [source === 'PHB' ? 2 : 3]: [`minor illusion${source === 'XPHB' ? '|xphb' : ''}#c`] } }] }],
        } }],
        feats: { feat: [] }, backgrounds: { background: [] }, races: { race: [] }, optionalFeatures: { optionalfeature: [] },
      }, createSourceFilter({ exclude: [], includeReprinted: true }));
      expect(plan.invalid).toEqual([]);
      const load = async (packaged: boolean) => {
        const rows = packaged ? plan.rows : structuredClone(plan.rows);
        if (!packaged) {
          for (const { content } of rows) {
            if (!content.metadata.groups) continue;
            content.choices = content.choices.filter(choice => !('branch' in choice && choice.branch));
            delete content.metadata.groups;
            content.metadata.spellGroups = content.metadata.spellGroups!.filter(group => !group.branch);
            for (const spell of content.metadata.spellSuggestions ?? []) spell.spellGrant = { ...spell.spellGrant!, groupId: 'spells-1' };
          }
        }
        await import5eToolsPcCatalog({ ...plan, rows }, { revision: packaged ? 'fixture' : 'old', mode: 'upsert', continueOnError: false });
        const [found] = await dnd5ePool.query<RowDataPacket[]>('SELECT id, kind FROM pc_catalog_options');
        const detail = (kind: string) => made.detail(found.find(row => row.kind === kind)!.id as number);
        return { wizard: await detail('class'), school: await detail('subclass') };
      };
      /** Level 1, with these cantrips picked the ordinary way on the Wizard's own list. */
      const start = async (wizard: PcCatalogOptionDetail, picked: { name: string; spellId: number }[]) => {
        for (const spell of picked) await made.onList(spell.spellId, wizard.id);
        const first = made.levelTo(await made.read(), wizard, 1);
        await made.save({ ...first, build: { ...first.build,
          spellSources: [{ id: 'wizard', classId: ID, origin: { name: 'Wizard', catalogId: wizard.id },
            spells: picked.map(spell => ({ ...spell, id: `own-${spell.spellId}`, level: 0, availability: 'learned' })) }],
          levels: [{ classId: ID, level: 1, spells: picked.map(spell => spell.spellId) }] } }).expect(200);
      };
      /** The Wizard at `to`, the levels already taken keeping their spells. */
      const raised = async (wizard: PcCatalogOptionDetail, to: number) => {
        const sheet = await made.read();
        const next = made.levelTo(sheet, wizard, to);
        return { ...next, build: { ...next.build, levels: next.build.levels.map(row => sheet.build.levels?.find(taken => taken.level === row.level) ?? row) } as PcBuild };
      };
      const join = async (wizard: PcCatalogOptionDetail, school: PcCatalogOptionDetail, selections?: PcFeatureChoice[]) => {
        const next = await raised(wizard, level);
        next.build.classes[0].subclass = pcBuildOrigin(school);
        const { lines } = resolveAcquirePlan(school, { build: next.build, characterLevel: level, classId: ID, selections });
        const request = { optionId: school.id, classId: ID, classLevel: level, selections,
          keys: lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) };
        return { ...next, acquire: [...next.acquire, request] };
      };
      const spells = async () => (await made.read()).build.spellSources.flatMap(row => row.spells.map(spell => spell.spellId));
      const undo = async (options: PcCatalogOptionDetail[], fromLevel: number) => {
        const sheet = await made.read();
        const plan = resolveChangePlan(sheet, { kind: 'removeLevels', fromLevel }, new Map(options.map(option => [option.id, option])));
        await made.save({ build: plan.build, expectedRevision: sheet.revisions.build }).expect(200);
      };
      /** Undo of the level that gave the school, and of the school where that level's removal keeps it. */
      const undoSchool = async (options: PcCatalogOptionDetail[]) => {
        await undo(options, level);
        const sheet = await made.read();
        if (!sheet.build.classes[0].subclass) return;
        const plan = resolveChangePlan(sheet, { kind: 'subclass', classId: ID }, new Map(options.map(option => [option.id, option])));
        await made.save({ build: plan.build, expectedRevision: sheet.revisions.build }).expect(200);
      };
      return { ...made, minor, other, load, start, raised, join, spells, undo, undoSchool };
    }

    test('a cantrip not known is granted by name, survives a later level and leaves with the subclass', async () => {
      const { load, start, join, save, spells, undo, undoSchool, raised, minor } = await world();
      const { wizard, school } = await load(true);
      await start(wizard, []);
      await save(await join(wizard, school, [answer(KEY, 'spells-named-cantrip')])).expect(200);
      expect(await spells()).toEqual([minor]);
      await save(await raised(wizard, level + 1)).expect(200);
      await undo([wizard, school], level + 1);
      expect(await spells()).toEqual([minor]);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([]);
    });

    test('a cantrip already known gives a different one, never the named one, and Undo removes only that', async () => {
      const { load, start, join, save, read, spells, undo, undoSchool, raised, minor, other } = await world();
      const { wizard, school } = await load(true);
      await start(wizard, [{ name: 'Minor Illusion', spellId: minor }]);
      const branch = answer(KEY, 'spells-other-cantrip');
      const refused = await save(await join(wizard, school, [branch, answer('spells-other-cantrip-known', 'Minor Illusion', minor)])).expect(400);
      expect(refused.body.details).toEqual([expect.objectContaining({ message: 'School grants Minor Illusion in its other package: choose a different spell.'.replace('School', school.name) })]);
      // Saved with the package alone, the cantrip is completed after a reload.
      await save(await join(wizard, school, [branch])).expect(200);
      expect(await spells()).toEqual([minor]);
      const held = await read();
      expect(held.build.classes[0].subclass?.choices).toMatchObject([{ key: KEY, selections: [{ key: 'spells-other-cantrip' }] }]);
      const selections = [branch, answer('spells-other-cantrip-known', 'Fire Bolt', other)];
      const { lines } = resolveAcquirePlan(school, { build: held.build, characterLevel: level, classId: ID, selections });
      const complete = { optionId: school.id, classId: ID, selections,
        keys: lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) };
      await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [complete] }).expect(200);
      expect(await spells()).toEqual([minor, other]);
      await save(await raised(wizard, level + 1)).expect(200);
      await undo([wizard, school], level + 1);
      expect(await spells()).toEqual([minor, other]);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([minor]);
    });

    test('a grant made before the packages stays through the import and a refresh, and a doubled cantrip switches once', async () => {
      const { load, start, join, save, read, command, spells, undoSchool, minor, other } = await world();
      const before = await load(false);
      await start(before.wizard, [{ name: 'Minor Illusion', spellId: minor }]);
      await save(await join(before.wizard, before.school)).expect(200);
      expect(await spells()).toEqual([minor, minor]);
      const { wizard, school } = await load(true);
      const stale = await read();
      await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: stale.revisions.build } }).expect(200);
      expect(await spells()).toEqual([minor, minor]);

      const held = await read();
      const selections = [answer(KEY, 'spells-other-cantrip'), answer('spells-other-cantrip-known', 'Fire Bolt', other)];
      const { lines } = resolveAcquirePlan(school, { build: held.build, characterLevel: level, classId: ID, selections });
      const request = { optionId: school.id, classId: ID, selections,
        keys: lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) };
      await save({ expectedRevision: held.revisions.build, build: held.build, acquire: [request] }).expect(200);
      expect(await spells()).toEqual([minor, other]);
      const switched = await read();
      await save({ expectedRevision: switched.revisions.build, build: switched.build, acquire: [request] }).expect(200);
      expect(await spells()).toEqual([minor, other]);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([minor]);
    });

    test('hidden, a player reads its name in no record, answer or question, and Update brings it once shown', async () => {
      const { load, start, join, save, read, command, spells, detail, http, gm, owner, campaign, minor } = await world();
      const shown = (on: boolean) => asToken(http.put(`/api/dnd5e/spells/${minor}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: !on }).expect(200);
      const quiet = (value: unknown) => expect(JSON.stringify(value).toLowerCase()).not.toContain('minor illusion');
      const { wizard, school } = await load(true);
      await start(wizard, []);
      await shown(false);
      const record = await detail(school.id, owner.token);
      quiet(record);
      expect(JSON.stringify(await detail(school.id)).toLowerCase()).toContain('minor illusion');
      expect(pcAcquireChoices(record, { build: (await read()).build, characterLevel: level, classId: ID }).find(choice => choice.key === KEY))
        .toMatchObject({ values: [{ value: 'spells-named-cantrip', label: 'The spell this option names' }, { value: 'spells-other-cantrip', label: 'A different Wizard cantrip' }] });
      await save(await join(wizard, record, [answer(KEY, 'spells-named-cantrip')])).expect(200);
      for (const token of [owner.token, gm.token]) {
        const sheet = await read(token);
        quiet(sheet);
        expect(sheet.catalogStates?.[`subclass:${ID}`]).toBe('current');
      }
      expect(await spells()).toEqual([]);
      await shown(true);
      const sheet = await read(owner.token);
      expect(sheet.catalogStates?.[`subclass:${ID}`]).toBe('changed');
      const keys = resolveAcquirePlan(await detail(school.id, owner.token), { build: sheet.build, characterLevel: level, classId: ID }).lines
        .filter(line => line.kind === 'spell' && line.apply && !line.alreadyPresent).map(line => line.key);
      await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, keys, expected: { build: sheet.revisions.build } }).expect(200);
      expect([await spells(), (await read()).build.classes[0].subclass?.choices?.[0].selections[0].label]).toEqual([[minor], 'Minor Illusion']);
    });

    test('a grant made before the packages opens no question for the player once the cantrip is hidden', async () => {
      const { load, start, join, save, read, command, spells, detail, http, gm, owner, campaign, minor } = await world();
      const before = await load(false);
      await start(before.wizard, []);
      await save(await join(before.wizard, before.school)).expect(200);
      const { school } = await load(true);
      await asToken(http.put(`/api/dnd5e/spells/${minor}/visibility?campaignId=${campaign.id}`), gm.token).send({ scope: 'campaign', hidden: true }).expect(200);
      const asks = async () => pcAcquireChoices(await detail(school.id, owner.token), { build: (await read()).build, characterLevel: level, classId: ID }).map(choice => choice.key);
      expect(await asks()).not.toContain(KEY);
      await command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: (await read()).revisions.build } }).expect(200);
      expect([await spells(), await asks()]).toEqual([[minor], []]);
    });

    /** A grant made before the packages, beside the same cantrip picked separately. */
    async function doubled() {
      const made = await world();
      const before = await made.load(false);
      await made.start(before.wizard, [{ name: 'Minor Illusion', spellId: made.minor }]);
      await made.save(await made.join(before.wizard, before.school)).expect(200);
      const options = await made.load(true);
      const copies = async () => (await made.read()).build.spellSources.flatMap(row => row.spells.map(spell => ({ id: spell.id, spellId: spell.spellId })));
      const refresh = async () => {
        const sheet = await made.read();
        await made.command({ kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: sheet.revisions.build } }).expect(200);
      };
      /** The school answered again: `keys` none leaves only the answers, as a level stop with no line to tick sends it. */
      const answered = async (selections: PcFeatureChoice[], keys?: string[]) => {
        const sheet = await made.read();
        const { lines } = resolveAcquirePlan(options.school, { build: sheet.build, characterLevel: level, classId: ID, selections });
        const request = { optionId: options.school.id, classId: ID, selections,
          keys: keys ?? lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) };
        await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [request] }).expect(200);
      };
      const unrelated = async () => {
        const sheet = await made.read();
        await made.save({ expectedRevision: sheet.revisions.build, build: sheet.build }).expect(200);
      };
      return { ...made, ...options, copies, refresh, answered, unrelated, held: await copies() };
    }

    test('another cantrip with none picked keeps the old copy, and a pick then replaces only it', async () => {
      const { wizard, school, copies, refresh, answered, unrelated, held, undoSchool, spells, minor, other } = await doubled();
      expect(held.map(spell => spell.spellId)).toEqual([minor, minor]);
      const branch = answer(KEY, 'spells-other-cantrip');
      await answered([branch], []);
      expect(await copies()).toEqual(held);
      await answered([branch], []);
      await unrelated();
      await refresh();
      expect(await copies()).toEqual(held);

      const selections = [branch, answer('spells-other-cantrip-known', 'Fire Bolt', other)];
      await answered(selections);
      const switched = await copies();
      expect(switched.map(spell => spell.spellId)).toEqual([minor, other]);
      expect(switched[0]).toEqual(held[0]);
      await answered(selections);
      await refresh();
      expect(await copies()).toEqual(switched);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([minor]);
    });

    test('changing the answer back and forth keeps the same copy until a pick is held', async () => {
      const { wizard, school, copies, refresh, answered, unrelated, held, undoSchool, spells, read, minor, other } = await doubled();
      const branch = answer(KEY, 'spells-other-cantrip');
      const marks = async () => pcSpellMarks((await read()).build.classes[0].subclass);
      const owned = await marks();
      await answered([branch], []);
      await unrelated();
      await answered([answer(KEY, 'spells-named-cantrip')], []);
      await refresh();
      await unrelated();
      await answered([branch], []);
      expect(await copies()).toEqual(held);
      expect(await marks()).toEqual(owned);

      const selections = [branch, answer('spells-other-cantrip-known', 'Fire Bolt', other)];
      await answered(selections);
      const switched = await copies();
      expect(switched.map(spell => spell.spellId)).toEqual([minor, other]);
      expect(switched[0]).toEqual(held[0]);
      await answered(selections);
      expect(await copies()).toEqual(switched);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([minor]);
    });

    test('a named cantrip granted now stays through the other answer until its pick is held', async () => {
      const { load, start, join, save, read, spells, undoSchool, minor, other } = await world();
      const { wizard, school } = await load(true);
      await start(wizard, []);
      await save(await join(wizard, school, [answer(KEY, 'spells-named-cantrip')])).expect(200);
      const granted = (await read()).build.spellSources.flatMap(row => row.spells);
      const answered = async (selections: PcFeatureChoice[], ticked: boolean) => {
        const sheet = await read();
        const { lines } = resolveAcquirePlan(school, { build: sheet.build, characterLevel: level, classId: ID, selections });
        const keys = ticked ? lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key) : [];
        await save({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [{ optionId: school.id, classId: ID, selections, keys }] }).expect(200);
      };
      await answered([answer(KEY, 'spells-other-cantrip')], false);
      await answered([answer(KEY, 'spells-named-cantrip')], true);
      expect((await read()).build.spellSources.flatMap(row => row.spells)).toEqual(granted);
      await answered([answer(KEY, 'spells-other-cantrip'), answer('spells-other-cantrip-known', 'Fire Bolt', other)], true);
      expect(await spells()).toEqual([other]);
      // Named again after the pick: the pick goes with its package and the cantrip is granted once.
      await answered([answer(KEY, 'spells-named-cantrip')], true);
      expect(await spells()).toEqual([minor]);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([]);
    });

    test('the converted school passes the catalog write validation', async () => {
      const { load, edit } = await world();
      const { school } = await load(true);
      expect((await edit(school.id, {})).status).toBe(200);
    });

    test('keeping the named cantrip keeps the same copy', async () => {
      const { wizard, school, copies, refresh, answered, held, read, undoSchool, spells, minor } = await doubled();
      await answered([answer(KEY, 'spells-named-cantrip')], []);
      expect(await copies()).toEqual(held);
      await answered([answer(KEY, 'spells-named-cantrip')], []);
      await refresh();
      expect(await copies()).toEqual(held);
      expect(pcSpellMarks((await read()).build.classes[0].subclass).map(mark => [mark.id, mark.branch])).toEqual([[held[1].id, '']]);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([minor]);
    });

    test('Undo with another cantrip chosen and none picked takes the old copy with the subclass', async () => {
      const { wizard, school, answered, undoSchool, spells, minor } = await doubled();
      await answered([answer(KEY, 'spells-other-cantrip')], []);
      await undoSchool([wizard, school]);
      expect(await spells()).toEqual([minor]);
    });
  });
});

describe.skipIf(!existsSync(pinnedData))('a subclass spell pick is exchanged', () => {
  test('Lore swaps one Magical Discovery: the grant follows it, preparations stay, and Undo and a retake keep to it', async () => {
    const app = await pinnedWorld({ classFile: pinnedClasses(['bard', 'XPHB', 'Lore|XPHB']), throughLevel: 6 });
    const fireball = await app.createSpell('Fireball', false, 3, false, 'XPHB', ['Wizard']);
    const bless = await app.createSpell('Bless', false, 1, false, 'XPHB', ['Cleric']);
    const counterspell = await app.createSpell('Counterspell', false, 3, false, 'XPHB', ['Wizard']);
    const healing = await app.createSpell('Healing Word', false, 1, false, 'XPHB', ['Bard']);
    const options = await app.previewOptions();
    const bard = options.find(row => row.kind === 'class')!;
    const lore = options.find(row => row.kind === 'subclass')!;
    const [first, second] = lore.choices.filter(choice => choice.kind === 'spell').map(choice => choice.key);
    const discovery = (key: string, name: string, spellId: number) => picks(key, [`new-spell-${spellId}`, name, { spellId }]);
    const take = async (sheet: PcSheet, selections: PcFeatureChoice[]) => {
      const { build, acquire } = app.levelTo(sheet, bard, 6);
      build.classes[0].subclass = sheet.build.classes[0]?.subclass ?? pcBuildOrigin(lore);
      return app.saved([...acquire, app.asks({ ...sheet, build: previewClassRules(build, bard) }, lore, selections)], { build });
    };
    let sheet = await take(await app.read(), [discovery(first, 'Fireball', fireball), discovery(second, 'Bless', bless)]);
    const classSource = sheet.build.spellSources.find(source => source.classId === ID)!;
    const ordinary: PcSpell = { id: 'ordinary-healing' as PcSpell['id'], name: 'Healing Word', spellId: healing, level: 1, availability: 'preparable' };
    classSource.spells.push(ordinary);
    sheet = await app.saved([], { build: sheet.build });
    await app.command({ kind: 'setPrepared', sourceId: classSource.id, spellId: ordinary.id, prepared: true,
      expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
    sheet = await app.read();
    const rows = (of: PcSheet) => of.build.spellSources.flatMap(source => source.spells.map(spell => spell.spellId)).sort();
    const granted = (of: PcSheet) => pcSpellMarks(of.build.classes[0].subclass).map(mark =>
      of.build.spellSources.flatMap(source => source.spells).find(spell => spell.id === mark.id)?.spellId).sort();
    expect(granted(sheet)).toEqual([fireball, bless].sort());
    const held = sheet.play.preparedSpellIds;
    expect(held).toContain(ordinary.id);

    await app.saved([app.asks(sheet, lore, [discovery(first, 'Counterspell', counterspell)])]);
    const reloaded = await app.read();
    expect(rows(reloaded)).toEqual([bless, counterspell, healing].sort());
    expect(granted(reloaded)).toEqual([bless, counterspell].sort());
    expect(reloaded.play.preparedSpellIds).toEqual(held);
    expect(reloaded.build.classes[0].subclass!.choices!.map(answer => [answer.key, answer.selections.map(pick => pick.spellId)]))
      .toEqual(expect.arrayContaining([[first, [counterspell]], [second, [bless]]]));

    const undone = await app.undo(6, options);
    expect(rows(undone)).toEqual([healing]);
    expect(undone.play.preparedSpellIds).toEqual(held);
    const retaken = await take(undone, [discovery(first, 'Fireball', fireball), discovery(second, 'Bless', bless)]);
    expect(rows(retaken)).toEqual([bless, fireball, healing].sort());
    expect(granted(retaken)).toEqual([fireball, bless].sort());
    expect(retaken.play.preparedSpellIds).toEqual(held);
  });
});

describe.skipIf(!existsSync(pinnedData))('a fighting style cantrip is exchanged on the level that took it', () => {
  test('Blessed Warrior swaps one cantrip through the finished level: terms stay and the later level leads back', async () => {
    const styles = (JSON.parse(readFileSync(join(pinnedData, 'optionalfeatures.json'), 'utf8')) as { optionalfeature: { name: string }[] })
      .optionalfeature.filter(row => row.name === 'Blessed Warrior');
    const app = await pinnedWorld({ classFile: pinnedClasses(['paladin', 'PHB']), optionalFeatures: styles, throughLevel: 3 });
    const ids = new Map<string, number>();
    for (const name of ['Light', 'Guidance', 'Sacred Flame']) ids.set(name, await app.createSpell(name, false, 0, false, 'PHB', ['Cleric']));
    const options = await app.previewOptions();
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const paladin = options.find(row => row.kind === 'class')!;
    const style = options.find(row => row.name === 'Blessed Warrior')!;
    const asked = style.choices.find(choice => choice.kind === 'spell')!;
    const cantrips = (...names: string[]) => picks(asked.key, ...names.map(name =>
      [`new-spell-${ids.get(name)}`, name, { spellId: ids.get(name)! }] as [string, string, { spellId: number }]));
    const levelTo = async (level: number, selections: PcFeatureChoice[] = []) => {
      const sheet = await app.read();
      const { build, acquire } = app.levelTo(sheet, paladin, level);
      return app.saved(acquire.map(request => ({ ...request, ...(selections.length ? app.asks({ ...sheet, build: previewClassRules(build, paladin) }, paladin, selections) : {}) })), { build });
    };
    await levelTo(1);
    const fighting = paladin.choices.find(choice => choice.kind === 'optionalFeature')!;
    await levelTo(2, [picks(fighting.key, [`${style.id}`, style.name, { catalogId: style.id }])]);
    let sheet = await app.read();
    const featureId = sheet.build.features.find(feature => feature.source.catalogId === style.id)!.id;
    await app.saved([app.asks(sheet, style, [cantrips('Light', 'Guidance')], featureId)]);
    sheet = await levelTo(3);
    const granted = (of: PcSheet) => {
      const feature = of.build.features.find(entry => entry.id === featureId)!;
      const marks = new Set(pcSpellMarks(feature.source).map(mark => mark.id));
      return of.calculated.spells.filter(spell => marks.has(spell.id))
        .map(spell => ({ spellId: spell.spellId, ability: spell.ability, prepared: spell.prepared })).sort((a, b) => a.spellId! - b.spellId!);
    };
    const terms = { ability: 'cha', prepared: true };
    expect(granted(sheet)).toEqual([ids.get('Light'), ids.get('Guidance')].sort((a, b) => a! - b!).map(spellId => ({ spellId, ...terms })));

    const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const { acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { acquireItemId: (item: object) => string };
    const answer = openDecisions(sheet.build, sheet.entity, catalog).answered.find(row => row.featureId === featureId)!;
    // What "Change at level 2" goes to, under the Paladin's later levels.
    expect(answer).toMatchObject({ stop: 'level:2', classId: ID, values: ['Light', 'Guidance'] });

    const item = { optionId: style.id, featureId, classId: sheet.build.features.find(entry => entry.id === featureId)!.classId, editing: true };
    const { requests } = previewAcquire({ build: sheet.build, previous: sheet.build, entity: sheet.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { [asked.key]: { picks: cantrips('Sacred Flame', 'Guidance').selections, dirty: true } } },
    }, catalog);
    await app.saved(requests);
    const reloaded = await app.read();
    expect(granted(reloaded)).toEqual([ids.get('Sacred Flame'), ids.get('Guidance')].sort((a, b) => a! - b!).map(spellId => ({ spellId, ...terms })));
    expect(reloaded.calculated.spells.some(spell => spell.spellId === ids.get('Light'))).toBe(false);
    expect(openDecisions(reloaded.build, reloaded.entity, catalog).answered.find(row => row.featureId === featureId))
      .toMatchObject({ stop: 'level:2', values: ['Sacred Flame', 'Guidance'] });
  });
});

describe.skipIf(!existsSync(pinnedData))('a 2024 feat\'s spells are offered for exchange at a later level', () => {
  const feat = (name: string) => (JSON.parse(readFileSync(join(pinnedData, 'feats.json'), 'utf8')) as { feat: { name: string; source: string }[] })
    .feat.filter(row => row.name === name);

  test.each([
    ['paladin', 'Blessed Warrior', 'Blessed Warrior', 'Cleric'],
    ['ranger', 'Druidic Warrior', 'Druidic Warrior', 'Druid'],
    ['fighter', 'Magic Initiate', 'Magic Initiate – Druid', 'Druid'],
  ])('%s, %s: "Change at level 2" stands under level 3', async (klass, record, name, list) => {
    const app = await pinnedWorld({ classFile: pinnedClasses([klass, 'XPHB']), feats: feat(record), throughLevel: 3 });
    const ids = new Map<string, number>();
    for (const [spell, level] of [['Light', 0], ['Guidance', 0], ['Healing Word', 1]] as const) ids.set(spell, await app.createSpell(spell, false, level, false, 'XPHB', [list]));
    const options = await app.previewOptions();
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const held = options.find(row => row.kind === 'class')!;
    const taken = options.find(row => row.name === name)!;
    const levelTo = async (level: number, extra: PcAcquireRequest[] = []) => {
      const { build, acquire } = app.levelTo(await app.read(), held, level);
      return app.saved([...acquire, ...extra], { build });
    };
    await levelTo(1);
    // A fighting style is the class's own pick, which makes it that class's. Any other feat is taken by itself.
    const style = held.choices.find(choice => choice.kind === 'feat' && choice.filter.families.some(family => family.startsWith('FS:')));
    if (style && record.endsWith('Warrior')) {
      const { build, acquire } = app.levelTo(await app.read(), held, 2);
      const selections = [picks(style.key, [`${taken.id}`, taken.name, { catalogId: taken.id }])];
      const asked = app.asks({ ...await app.read(), build: previewClassRules(build, held) }, held, selections);
      await app.saved(acquire.map(request => ({ ...request, ...asked })), { build });
    } else {
      await levelTo(2);
      await app.saved([app.asks(await app.read(), taken)]);
    }
    const before = await app.read();
    const feature = before.build.features.find(entry => entry.source.catalogId === taken.id)!;
    const asked = taken.choices.filter(choice => choice.kind === 'spell');
    // The 2014 records' questions carry no line of their own: these are the imported 2024 ones.
    expect(asked.every(choice => choice.allowances?.length === 1)).toBe(true);
    const answers = asked.map(choice => {
      const names = choice.filter.levels?.[0] === 0 ? ['Light', 'Guidance'] : ['Healing Word'];
      return picks(choice.key, ...names.map(spell => [`new-spell-${ids.get(spell)}`, spell, { spellId: ids.get(spell)! }] as [string, string, { spellId: number }]));
    });
    await app.saved([app.asks(before, taken, answers, feature.id)]);
    const sheet = await levelTo(3);

    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const answered = openDecisions(sheet.build, sheet.entity, catalog).answered.filter(row => row.featureId === feature.id);
    expect(answered.map(row => row.stop)).toEqual(asked.map(() => 'level:2'));
    const markup = await laterLevel(answered, sheet, 3);
    for (const row of answered) expect(markup).toContain(`aria-label="Change ${row.values.join(', ')} at level 2"`);
  });

  test('the 2014 Magic Initiate prints no exchange and gets no line', async () => {
    const app = await pinnedWorld({ feats: feat('Magic Initiate').filter(row => row.source === 'PHB') });
    const options = await app.previewOptions();
    const asked = options.flatMap(option => option.choices.filter(choice => choice.kind === 'spell'));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.flatMap(choice => choice.allowances ?? [])).toEqual([]);
  });
});

describe.skipIf(!existsSync(pinnedData))('older Sorcerer subclass spells can be exchanged and paid with Psionic Sorcery', () => {
  type SpellSpec = { name: string; level: number; school: Spell['school']; classes: string[]; source?: string };
  const makeSpell = async (app: Awaited<ReturnType<typeof pinnedWorld>>, { name, level, school, classes, source = 'XPHB' }: SpellSpec) => ((await asToken(app.http.post('/api/dnd5e/spells'), app.gm.token).send({
    name, source, level, school, ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
    range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: `${name} rules.`,
    classes, damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden: false },
  } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;

  const ABERRANT_SPELLS: SpellSpec[] = [
    { name: 'Mind Sliver', level: 0, school: 'enchantment', classes: ['Sorcerer', 'Warlock', 'Wizard'], source: 'TCE' },
    { name: 'Arms of Hadar', level: 1, school: 'conjuration', classes: ['Warlock'] },
    { name: 'Dissonant Whispers', level: 1, school: 'enchantment', classes: ['Bard'] },
    { name: 'Calm Emotions', level: 2, school: 'enchantment', classes: ['Bard', 'Cleric'] },
    { name: 'Detect Thoughts', level: 2, school: 'divination', classes: ['Sorcerer', 'Wizard'] },
    { name: 'Hunger of Hadar', level: 3, school: 'conjuration', classes: ['Warlock'] },
    { name: 'Sending', level: 3, school: 'abjuration', classes: ['Bard', 'Cleric', 'Wizard'] },
    // Exchange targets + invalid spell
    { name: 'Charm Person', level: 1, school: 'enchantment', classes: ['Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Suggestion', level: 2, school: 'enchantment', classes: ['Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Clairvoyance', level: 3, school: 'divination', classes: ['Sorcerer', 'Wizard'] },
    { name: 'Fireball', level: 3, school: 'evocation', classes: ['Sorcerer', 'Wizard'] },
    { name: 'Shield', level: 1, school: 'abjuration', classes: ['Sorcerer', 'Wizard'] },
  ];

  const CLOCKWORK_SPELLS: SpellSpec[] = [
    { name: 'Alarm', level: 1, school: 'abjuration', classes: ['Wizard'] },
    { name: 'Protection from Evil and Good', level: 1, school: 'abjuration', classes: ['Warlock', 'Wizard'] },
    { name: 'Aid', level: 2, school: 'abjuration', classes: ['Cleric'] },
    { name: 'Lesser Restoration', level: 2, school: 'abjuration', classes: ['Cleric'] },
    { name: 'Dispel Magic', level: 3, school: 'abjuration', classes: ['Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Protection from Energy', level: 3, school: 'abjuration', classes: ['Sorcerer', 'Wizard'] },
    // Exchange targets + invalid spell
    { name: 'Armor of Agathys', level: 1, school: 'abjuration', classes: ['Warlock'] },
    { name: 'Counterspell', level: 3, school: 'abjuration', classes: ['Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Fireball', level: 3, school: 'evocation', classes: ['Sorcerer', 'Wizard'] },
  ];

  async function setupSorcerer(
    edition: 'PHB' | 'XPHB',
    subclassShort: 'Aberrant Mind' | 'Clockwork Soul',
    specs: SpellSpec[],
    extra?: { evoker?: boolean; earlier?: Parameters<typeof pinnedWorld>[1]; throughLevel?: number },
  ) {
    const classDefs: [string, string, ...string[]][] = extra?.evoker
      ? [['sorcerer', 'PHB', `${subclassShort}|TCE`], ['sorcerer', 'XPHB', `${subclassShort}|TCE`], ['evoker', 'WoW']]
      : edition === 'XPHB'
        ? [['sorcerer', 'PHB', `${subclassShort}|TCE`], ['sorcerer', 'XPHB', `${subclassShort}|TCE`]]
        : [['sorcerer', 'PHB', `${subclassShort}|TCE`]];
    const records = { classFile: pinnedClasses(...classDefs), throughLevel: extra?.throughLevel ?? 5 };
    const app = await pinnedWorld(records, extra?.earlier);
    const ids = new Map<string, number>();
    for (const spec of specs) ids.set(spec.name, await makeSpell(app, spec));
    const options = await app.previewOptions();
    const klass = options.find(row => row.kind === 'class' && (extra?.evoker ? row.name === 'Evoker' : row.name === 'Sorcerer' && row.source === edition))!;
    const subclass = options.find(row => row.kind === 'subclass' && row.name === subclassShort && row.parent?.id === (extra?.evoker ? options.find(c => c.kind === 'class' && c.name === 'Sorcerer' && c.source === 'XPHB')!.id : klass.id))!;
    const pick = (key: string, name: string) => picks(key, [`new-spell-${ids.get(name)}`, name, { spellId: ids.get(name)! }]);
    return { app, records, ids, options, klass, subclass, pick };
  }

  test.each<[ 'PHB' | 'XPHB', 'Aberrant Mind' | 'Clockwork Soul', SpellSpec[], string, string, string, string ]>([
    ['PHB', 'Aberrant Mind', ABERRANT_SPELLS, 'Sending', 'Clairvoyance', 'Fireball', 'spells-1-known-5-2'],
    ['XPHB', 'Clockwork Soul', CLOCKWORK_SPELLS, 'Protection from Energy', 'Counterspell', 'Fireball', 'spells-1-known-5-2'],
  ])('%s %s: starting answers save, exchange at Sorcerer 5 survives reload with grant link, Undo and retake work', async (edition, subName, specs, printed5, replacement5, invalid5, key5) => {
    const { app, ids, options, klass, subclass, pick } = await setupSorcerer(edition, subName, specs);
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const spellChoices = subclass.choices.filter(choice => choice.kind === 'spell');
    const answersFor = (level: number, swap?: Record<string, string>) => spellChoices
      .filter(choice => (choice.level ?? 1) <= level)
      .map(choice => pick(choice.key, swap?.[choice.key] ?? choice.startsAs!.name));

    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 5);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    const withRules = previewClassRules(build, klass);

    // A wrong-school spell is refused, while printed starting spells outside the exchange filter (Arms of Hadar, Aid) are accepted.
    await app.refused([...acquire, app.asks({ ...start, build: withRules }, subclass, answersFor(5, { [key5]: invalid5 }))], { build });

    // Confirming with starting answers unchanged grants the exact printed spells.
    let sheet = await app.saved([...acquire, app.asks({ ...start, build: withRules }, subclass, answersFor(5))], { build });
    const granted = (of: PcSheet) => {
      const marks = new Set(pcSpellMarks(of.build.classes[0].subclass).map(mark => mark.id));
      return of.calculated.spells.filter(spell => marks.has(spell.id)).map(spell => spell.name).sort();
    };
    expect(granted(sheet)).toContain(printed5);
    // All subclass grants stay outside the Sorcerer's own spell count.
    expect(sheet.calculated.spellPreparation[0].count).toBe(0);

    // Exchange one spell at Sorcerer 5 through the client's acquireDraft preview, save and reload.
    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const item = { optionId: subclass.id, classId: ID };
    const { requests } = previewAcquire({ build: sheet.build, previous: sheet.build, entity: sheet.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { [key5]: { picks: pick(key5, replacement5).selections, dirty: true } } },
    }, catalog);
    await app.saved(requests);
    const reloaded = await app.read();
    expect(granted(reloaded)).toContain(replacement5);
    expect(granted(reloaded)).not.toContain(printed5);
    expect(reloaded.build.classes[0].subclass!.choices!.find(a => a.key === key5)?.selections[0].spellId).toBe(ids.get(replacement5));

    // Later Sorcerer level leads back to the finished stops.
    const answered = openDecisions(reloaded.build, reloaded.entity, catalog).answered.filter(row => row.optionId === subclass.id);
    const stopFor5 = answered.find(row => row.values.includes(replacement5))!;
    expect(stopFor5.stop).toBe('level:5');
    const markup = await laterLevel(answered, reloaded, 6);
    expect(markup).toContain(`aria-label="Change ${replacement5} at level 5"`);

    // Undo Level 5 removes level 5's choices and spells; retaking Level 5 restores the starting choices cleanly.
    const undone = await app.undo(5, options);
    expect(granted(undone)).not.toContain(replacement5);
    expect(undone.build.classes[0].subclass!.choices!.some(a => a.key === key5)).toBe(false);
    const re5 = app.levelTo(undone, klass, 5);
    const retaken = await app.saved([...re5.acquire, app.asks({ ...undone, build: re5.build }, subclass, answersFor(5))], { build: re5.build });
    expect(granted(retaken)).toContain(printed5);
    expect(granted(retaken)).not.toContain(replacement5);
  });

  test('WoW Evoker borrowing Aberrant Mind exchanges a spell, keeps an already-known copy separate, and pays Sorcery Points at level 6', async () => {
    const { app, ids, options, klass, subclass, pick } = await setupSorcerer('XPHB', 'Aberrant Mind', ABERRANT_SPELLS, { evoker: true, throughLevel: 6 });
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const spellChoices = subclass.choices.filter(choice => choice.kind === 'spell');
    const answersFor = (level: number, swap?: Record<string, string>) => spellChoices
      .filter(choice => (choice.level ?? 1) <= level)
      .map(choice => pick(choice.key, swap?.[choice.key] ?? choice.startsAs!.name));

    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 6);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    // Character already holds Dissonant Whispers on another grant; taking Aberrant Mind and exchanging works as for every other spell question.
    build.spellSources = [{ id: 'manual-feat', origin: { name: 'Manual Feat' }, spells: [{ id: 'feat-whispers', name: 'Dissonant Whispers', level: 1, spellId: ids.get('Dissonant Whispers'), availability: 'alwaysPrepared' }] } as unknown as PcBuild['spellSources'][number]];
    const withRules = previewClassRules(build, klass);
    // Exchange Calm Emotions (level 2) for Suggestion (level 2), and Arms of Hadar (level 1) for Charm Person (level 1).
    let sheet = await app.saved([...acquire, app.asks({ ...start, build: withRules }, subclass, answersFor(6, {
      'spells-1-known-1-1': 'Charm Person', 'spells-1-known-3-1': 'Suggestion',
    }))], { build });
    expect(sheet.build.spellSources.find(s => s.id === 'manual-feat')?.spells.map(s => s.name)).toEqual(['Dissonant Whispers']);
    expect(sheet.build.spellSources.find(s => s.classId === ID)?.spells.map(s => s.name)).toContain('Dissonant Whispers');

    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const answered = openDecisions(sheet.build, sheet.entity, catalog).answered.filter(row => row.optionId === subclass.id);
    const markup = await laterLevel(answered, sheet, 6);
    expect(markup).toContain('aria-label="Change Suggestion at level 3"');

    // Cast the exchanged Suggestion (level 2) with 2 Sorcery Points via Psionic Sorcery.
    const pointsPool = sheet.build.pools.find(pool => pool.resourceKey === 'sorcery-points')!;
    const points = sheet.calculated.pools.find(pool => pool.id === pointsPool.id)!;
    const source = sheet.build.spellSources.find(s => s.classId === ID)!;
    const suggestion = sheet.calculated.spells.find(s => s.sourceId === source.id && s.name === 'Suggestion')!;
    expect(suggestion.psionicPoolId).toBe(points.id);
    const cast = (await app.command({
      kind: 'cast', sourceId: source.id, spellId: suggestion.id,
      payment: { kind: 'resource', poolId: points.id }, expected: { build: sheet.revisions.build, play: sheet.revisions.play },
    }).expect(200)).body as PcSheet;
    expect(cast.calculated.pools.find(pool => pool.id === points.id)!.current).toBe(points.capacity - 2);

    // The spell that left (Calm Emotions), even if added by hand, cannot be paid with Sorcery Points; nor can Mind Sliver.
    const withCalm: PcBuild = {
      ...cast.build,
      spellSources: cast.build.spellSources.map(s => s.id === source.id ? {
        ...s, spells: [...s.spells, { id: 'manual-calm', name: 'Calm Emotions', level: 2, spellId: ids.get('Calm Emotions'), availability: 'learned' } as PcSpell],
      } : s),
    };
    sheet = await app.saved([], { build: withCalm });
    const calm = sheet.calculated.spells.find(s => s.id === 'manual-calm')!;
    const sliver = sheet.calculated.spells.find(s => s.name === 'Mind Sliver')!;
    for (const denied of [calm, sliver]) {
      await app.command({
        kind: 'cast', sourceId: source.id, spellId: denied.id,
        payment: { kind: 'resource', poolId: points.id }, expected: { build: sheet.revisions.build, play: sheet.revisions.play },
      }).expect(409);
    }
  });

  test('an Aberrant Mind 6 created before the import keeps all fixed spells until Update, then adopts them into answered choices with nothing open', async () => {
    const grant = { groupId: 'spells-1', levelBasis: 'classLevel' as const };
    const oldSubKey = 'subclass:aberrant mind|sorcerer|phb|tce';
    const oldPsKey = 'subclassFeature:psionic sorcery|sorcerer|phb|aberrant mind|tce|6|tce';
    const earlier = {
      [oldSubKey]: {
        choices: [],
        metadata: {
          spellGroups: [{ id: 'spells-1', label: 'Spell package 1' }],
          spellSuggestions: [
            { name: 'mind sliver', source: 'TCE', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'arms of Hadar', source: 'PHB', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'dissonant whispers', source: 'PHB', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'calm emotions', source: 'PHB', level: 3, mode: 'known' as const, spellGrant: grant },
            { name: 'detect thoughts', source: 'PHB', level: 3, mode: 'known' as const, spellGrant: grant },
            { name: 'hunger of Hadar', source: 'PHB', level: 5, mode: 'known' as const, spellGrant: grant },
            { name: 'sending', source: 'PHB', level: 5, mode: 'known' as const, spellGrant: grant },
          ],
        },
      },
      [oldPsKey]: {
        metadata: {
          spellGroups: [{ id: 'spells-1', label: 'Spell package 1' }],
          spellSuggestions: [
            { name: 'arms of Hadar', source: 'PHB', level: 6, mode: 'innate' as const, spellGrant: { ...grant, terms: { kind: 'resource' as const, resourceKey: 'sorcery-points' as const, amount: 1 }, withSlot: false } },
            { name: 'calm emotions', source: 'PHB', level: 6, mode: 'innate' as const, spellGrant: { ...grant, terms: { kind: 'resource' as const, resourceKey: 'sorcery-points' as const, amount: 2 }, withSlot: false } },
          ],
        },
      },
    };
    const phbSpells = ABERRANT_SPELLS.map(spec => spec.source ? spec : { ...spec, source: 'PHB' });
    const { app, records, klass, subclass } = await setupSorcerer('PHB', 'Aberrant Mind', phbSpells, { earlier, throughLevel: 6 });

    // Create the old-shape character at Sorcerer 6 (fixed grants, empty subclass choices, old Psionic Sorcery duplicates).
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 6);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    let sheet = await app.saved([...acquire, app.asks({ ...start, build: previewClassRules(build, klass) }, subclass)], { build });
    const oldPsFeature = sheet.build.features.find(f => f.name === 'Psionic Sorcery')!;
    const oldPsOption = await app.detail(oldPsFeature.source.catalogId!);
    sheet = await app.saved([app.asks(sheet, oldPsOption, undefined, oldPsFeature.id)]);

    const subIdsBefore = new Set(pcSpellMarks(sheet.build.classes[0].subclass).map(mark => mark.id));
    const subSpellsBefore = sheet.build.spellSources[0].spells.filter(s => subIdsBefore.has(s.id)).map(s => [s.id, s.name]);
    expect(subSpellsBefore).toHaveLength(7);
    expect(sheet.build.classes[0].subclass!.choices).toEqual([]);

    // Re-import the new catalog (choices + dynamic Psionic Sorcery).
    await app.load(records);
    const between = await app.read();
    expect(between.catalogStates?.[`subclass:${ID}`]).toBe('changed');
    expect(between.catalogStates?.[`feature:${oldPsFeature.id}`]).toBe('changed');
    // Between import and Update: spells are untouched and nothing opens prematurely.
    const freshOptions = await app.previewOptions();
    const freshCatalog: Catalog = { options: new Map(freshOptions.map(entry => [entry.id, entry])), failed: new Set() };
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const isSpellDecision = (d: unknown) => typeof d === 'object' && d !== null
      && 'kind' in d && d.kind === 'line' && 'line' in d
      && typeof d.line === 'object' && d.line !== null && 'kind' in d.line && d.line.kind === 'spell';
    const statusBetween = openDecisions(between.build, between.entity, freshCatalog);
    expect(statusBetween.decisions.filter(isSpellDecision)).toEqual([]);
    expect(between.build.spellSources[0].spells.filter(s => subIdsBefore.has(s.id)).map(s => [s.id, s.name])).toEqual(subSpellsBefore);

    // Press Update on the subclass: adopts all 6 levelled spells in place, keeps Mind Sliver fixed, zero open spell decisions.
    const updated = (await app.command({
      kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: between.revisions.build },
    }).expect(200)).body as PcSheet;
    expect(updated.refreshIssues ?? []).toEqual([]);
    expect(updated.build.classes[0].subclass!.choices).toHaveLength(6);
    expect(updated.build.spellSources[0].spells.filter(s => subIdsBefore.has(s.id)).map(s => [s.id, s.name])).toEqual(subSpellsBefore);
    const statusAfter = openDecisions(updated.build, updated.entity, freshCatalog);
    expect(statusAfter.decisions.filter(isSpellDecision)).toEqual([]);
    expect(statusAfter.answered.filter(row => row.optionId === subclass.id)).toHaveLength(6);

    // Press Update on Psionic Sorcery: removes old duplicate innate rows and installs the dynamic mark.
    const psUpdated = (await app.command({
      kind: 'refreshOrigin', originRef: `feature:${oldPsFeature.id}`, expected: { build: updated.revisions.build },
    }).expect(200)).body as PcSheet;
    const pointsPool = psUpdated.build.pools.find(pool => pool.resourceKey === 'sorcery-points')!;
    expect(psUpdated.build.spellSources[0].spells.filter(s => s.binding?.kind === 'resource')).toEqual([]);
    expect(psUpdated.calculated.spells.find(s => s.name === 'Calm Emotions')?.psionicPoolId).toBe(pointsPool.id);
    expect(psUpdated.calculated.spells.find(s => s.name === 'Mind Sliver')?.psionicPoolId).toBeUndefined();
  });

  test('SL-R1: exchanging Arms of Hadar by mistake lets the player put it back, and a pre-import deleted Calm Emotions is offered and restored after Update', async () => {
    const { app, ids, options, klass, subclass, pick } = await setupSorcerer('XPHB', 'Aberrant Mind', ABERRANT_SPELLS);
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const spellChoices = subclass.choices.filter(choice => choice.kind === 'spell');
    const answersFor = (level: number, swap?: Record<string, string>) => spellChoices
      .filter(choice => (choice.level ?? 1) <= level)
      .map(choice => pick(choice.key, swap?.[choice.key] ?? choice.startsAs!.name));

    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 5);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    let sheet = await app.saved([...acquire, app.asks({ ...start, build: previewClassRules(build, klass) }, subclass, answersFor(5))], { build });

    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const item = { optionId: subclass.id, classId: ID };
    const key1 = 'spells-1-known-1-1';
    // Exchange Arms of Hadar -> Charm Person by mistake, save and reload.
    const wrong = previewAcquire({ build: sheet.build, previous: sheet.build, entity: sheet.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { [key1]: { picks: pick(key1, 'Charm Person').selections, dirty: true } } },
    }, catalog);
    await app.saved(wrong.requests);
    sheet = await app.read();
    expect(sheet.build.classes[0].subclass!.choices!.find(a => a.key === key1)?.selections[0].spellId).toBe(ids.get('Charm Person'));

    // Put Arms of Hadar back on the same finished-level question, save and reload.
    const restored = previewAcquire({ build: sheet.build, previous: sheet.build, entity: sheet.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { [key1]: { picks: pick(key1, 'Arms of Hadar').selections, dirty: true } } },
    }, catalog);
    await app.saved(restored.requests);
    const reloaded = await app.read();
    expect(reloaded.build.classes[0].subclass!.choices!.find(a => a.key === key1)?.selections[0].spellId).toBe(ids.get('Arms of Hadar'));
    expect(reloaded.calculated.spells.some(s => s.name === 'Arms of Hadar')).toBe(true);
    expect(reloaded.calculated.spells.some(s => s.name === 'Charm Person')).toBe(false);
  });

  test('SL-R1: a pre-import character whose Calm Emotions was deleted by hand gets an open choice after Update that accepts Calm Emotions back', async () => {
    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const grant = { groupId: 'spells-1', levelBasis: 'classLevel' as const };
    const oldKey = 'subclass:aberrant mind|sorcerer|phb|tce';
    const earlier = {
      [oldKey]: {
        choices: [],
        metadata: {
          spellGroups: [{ id: 'spells-1', label: 'Spell package 1' }],
          spellSuggestions: [
            { name: 'mind sliver', source: 'TCE', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'arms of Hadar', source: 'PHB', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'dissonant whispers', source: 'PHB', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'calm emotions', source: 'PHB', level: 3, mode: 'known' as const, spellGrant: grant },
            { name: 'detect thoughts', source: 'PHB', level: 3, mode: 'known' as const, spellGrant: grant },
          ],
        },
      },
    };
    const phbSpells = ABERRANT_SPELLS.map(spec => spec.source ? spec : { ...spec, source: 'PHB' });
    const old = await setupSorcerer('PHB', 'Aberrant Mind', phbSpells, { earlier, throughLevel: 3 });
    const oldStart = await old.app.read();
    const oldLv = old.app.levelTo(oldStart, old.klass, 3);
    oldLv.build.classes[0].subclass = pcBuildOrigin(old.subclass);
    let oldSheet = await old.app.saved([...oldLv.acquire, old.app.asks({ ...oldStart, build: previewClassRules(oldLv.build, old.klass) }, old.subclass)], { build: oldLv.build });
    // Delete Calm Emotions by hand before import.
    const withoutCalm: PcBuild = {
      ...oldSheet.build,
      spellSources: oldSheet.build.spellSources.map(s => ({ ...s, spells: s.spells.filter(sp => sp.name !== 'Calm Emotions') })),
    };
    oldSheet = await old.app.saved([], { build: withoutCalm });
    await old.app.load(old.records);
    const afterUpdate = (await old.app.command({
      kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: (await old.app.read()).revisions.build },
    }).expect(200)).body as PcSheet;
    expect(afterUpdate.build.classes[0].subclass!.choices!.some(a => a.key === 'spells-1-known-3-1')).toBe(false);
    const freshOldCatalog: Catalog = { options: new Map((await old.app.previewOptions()).map(e => [e.id, e])), failed: new Set() };
    const oldItem = { optionId: old.subclass.id, classId: ID };
    const restoreCalm = previewAcquire({ build: afterUpdate.build, previous: afterUpdate.build, entity: afterUpdate.entity }, [oldItem], {
      ticks: {}, choices: { [acquireItemId(oldItem)]: { 'spells-1-known-3-1': { picks: old.pick('spells-1-known-3-1', 'Calm Emotions').selections, dirty: true } } },
    }, freshOldCatalog);
    await old.app.saved(restoreCalm.requests);
    const finalOld = await old.app.read();
    expect(finalOld.build.classes[0].subclass!.choices!.find(a => a.key === 'spells-1-known-3-1')?.selections[0].label).toBe('Calm Emotions');
    expect(finalOld.calculated.spells.some(s => s.name === 'Calm Emotions')).toBe(true);
  });

  test('SL-R3: Aberrant Mind 7 from before import keeps points on exchanged Suggestion before Psionic Sorcery Update, and Psionic Sorcery Update names only departed Calm Emotions', async () => {
    const grant = { groupId: 'spells-1', levelBasis: 'classLevel' as const };
    const oldSubKey = 'subclass:aberrant mind|sorcerer|phb|tce';
    const oldPsKey = 'subclassFeature:psionic sorcery|sorcerer|phb|aberrant mind|tce|6|tce';
    const level7Spells: SpellSpec[] = [
      ...ABERRANT_SPELLS.map(spec => spec.source ? spec : { ...spec, source: 'PHB' }),
      { name: "Evard's Black Tentacles", level: 4, school: 'conjuration', classes: ['Wizard'], source: 'PHB' },
      { name: 'Summon Aberration', level: 4, school: 'conjuration', classes: ['Warlock', 'Wizard'], source: 'TCE' },
    ];
    const earlier = {
      [oldSubKey]: {
        choices: [],
        metadata: {
          spellGroups: [{ id: 'spells-1', label: 'Spell package 1' }],
          spellSuggestions: [
            { name: 'mind sliver', source: 'TCE', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'arms of Hadar', source: 'PHB', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'dissonant whispers', source: 'PHB', level: 1, mode: 'known' as const, spellGrant: grant },
            { name: 'calm emotions', source: 'PHB', level: 3, mode: 'known' as const, spellGrant: grant },
            { name: 'detect thoughts', source: 'PHB', level: 3, mode: 'known' as const, spellGrant: grant },
            { name: 'hunger of Hadar', source: 'PHB', level: 5, mode: 'known' as const, spellGrant: grant },
            { name: 'sending', source: 'PHB', level: 5, mode: 'known' as const, spellGrant: grant },
            { name: "evard's black tentacles", source: 'PHB', level: 7, mode: 'known' as const, spellGrant: grant },
            { name: 'summon aberration', source: 'TCE', level: 7, mode: 'known' as const, spellGrant: grant },
          ],
        },
      },
      [oldPsKey]: {
        metadata: {
          spellGroups: [{ id: 'spells-1', label: 'Spell package 1' }],
          spellSuggestions: [
            ['arms of Hadar', 'PHB', 6, 1], ['dissonant whispers', 'PHB', 6, 1],
            ['calm emotions', 'PHB', 6, 2], ['detect thoughts', 'PHB', 6, 2],
            ['hunger of Hadar', 'PHB', 6, 3], ['sending', 'PHB', 6, 3],
            ["evard's black tentacles", 'PHB', 7, 4], ['summon aberration', 'TCE', 7, 4],
          ].map(([name, source, level, amount]) => ({
            name: name as string, source: source as string, level: level as number, mode: 'innate' as const,
            spellGrant: { ...grant, terms: { kind: 'resource' as const, resourceKey: 'sorcery-points' as const, amount: amount as number }, withSlot: false },
          })),
        },
      },
    };
    const { app, records, klass, subclass, pick } = await setupSorcerer('PHB', 'Aberrant Mind', level7Spells, { earlier, throughLevel: 7 });

    // Build pre-import Aberrant Mind 7 with all 8 levelled spells + Mind Sliver + 8 old Psionic Sorcery bound copies.
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 7);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    let sheet = await app.saved([...acquire, app.asks({ ...start, build: previewClassRules(build, klass) }, subclass)], { build });
    const oldPsFeature = sheet.build.features.find(f => f.name === 'Psionic Sorcery')!;
    const oldPsOption = await app.detail(oldPsFeature.source.catalogId!);
    sheet = await app.saved([app.asks(sheet, oldPsOption, undefined, oldPsFeature.id)]);
    expect(sheet.build.spellSources[0].spells.filter(s => s.binding?.kind === 'resource')).toHaveLength(8);

    // Import new catalog, Update subclass, exchange Calm Emotions for Suggestion (before Updating Psionic Sorcery).
    await app.load(records);
    const freshOptions = await app.previewOptions();
    const freshCatalog: Catalog = { options: new Map(freshOptions.map(entry => [entry.id, entry])), failed: new Set() };
    const updatedSub = (await app.command({
      kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: (await app.read()).revisions.build },
    }).expect(200)).body as PcSheet;

    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const item = { optionId: subclass.id, classId: ID };
    const exchanged = previewAcquire({ build: updatedSub.build, previous: updatedSub.build, entity: updatedSub.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { 'spells-1-known-3-1': { picks: pick('spells-1-known-3-1', 'Suggestion').selections, dirty: true } } },
    }, freshCatalog);
    await app.saved(exchanged.requests);
    const betweenUpdates = await app.read();

    // Between the two Updates: Suggestion already casts with 2 Sorcery Points without waiting for Psionic Sorcery Update!
    const pointsPool = betweenUpdates.build.pools.find(pool => pool.resourceKey === 'sorcery-points')!;
    const suggestionBefore = betweenUpdates.calculated.spells.find(s => s.name === 'Suggestion')!;
    expect(suggestionBefore.psionicPoolId).toBe(pointsPool.id);
    const castBetween = (await app.command({
      kind: 'cast', sourceId: suggestionBefore.sourceId, spellId: suggestionBefore.id,
      payment: { kind: 'resource', poolId: pointsPool.id }, expected: { build: betweenUpdates.revisions.build, play: betweenUpdates.revisions.play },
    }).expect(200)).body as PcSheet;
    expect(castBetween.calculated.pools.find(p => p.id === pointsPool.id)!.current).toBe(5);

    // Now Update Psionic Sorcery: refreshIssues must name ONLY departed Calm Emotions, not the 7 spells still held and paid with points!
    const psUpdated = (await app.command({
      kind: 'refreshOrigin', originRef: `feature:${oldPsFeature.id}`, expected: { build: castBetween.revisions.build },
    }).expect(200)).body as PcSheet;
    expect(psUpdated.refreshIssues).toEqual([{ field: 'spellSources.spells', message: 'Calm Emotions' }]);
    expect(psUpdated.build.spellSources[0].spells.filter(s => s.binding?.kind === 'resource')).toEqual([]);
    expect(psUpdated.calculated.spells.filter(s => s.psionicPoolId === pointsPool.id).map(s => s.name).sort()).toEqual([
      'Arms of Hadar', 'Detect Thoughts', 'Dissonant Whispers', "Evard's Black Tentacles",
      'Hunger of Hadar', 'Sending', 'Suggestion', 'Summon Aberration',
    ]);
  });

  // Helper mimicking normal-import replaceOptionReferences: move a TCE Summon spell's startsAs to XPHB.
  const summonAsXphb = (sub: PcCatalogOptionDetail, summonName: string) => ({
    choices: sub.choices.filter(c => c.kind === 'spell').map(c => c.startsAs?.name === summonName
      ? { ...c, startsAs: { ...c.startsAs, source: 'XPHB' } } : c),
  });

  test('SL-R4: Update keeps held 2024 Aberrant Mind spells when 2014 PHB and TCE Summon Aberration printings become visible while new picks still follow the strict rule', async () => {
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };

    // --- Aberrant Mind 5 (2024 spells only) -> 2014 PHB printings become visible -> Update ---
    const abSpecs7: SpellSpec[] = [
      ...ABERRANT_SPELLS,
      { name: "Evard's Black Tentacles", level: 4, school: 'conjuration', classes: ['Wizard'], source: 'XPHB' },
      { name: 'Summon Aberration', level: 4, school: 'conjuration', classes: ['Warlock', 'Wizard'], source: 'XPHB' },
    ];
    const ab = await setupSorcerer('XPHB', 'Aberrant Mind', abSpecs7, { throughLevel: 7 });
    const abKey = 'subclass:aberrant mind|sorcerer|xphb|tce';
    await ab.app.load(ab.records, { [abKey]: summonAsXphb(ab.subclass, 'Summon Aberration') });
    const abSubNormal = (await ab.app.previewOptions()).find(row => row.id === ab.subclass.id)!;
    const abSpellChoices = abSubNormal.choices.filter(c => c.kind === 'spell');
    const abStart = await ab.app.read();
    const abLv5 = ab.app.levelTo(abStart, ab.klass, 5);
    abLv5.build.classes[0].subclass = pcBuildOrigin(abSubNormal);
    const abSheet = await ab.app.saved([...abLv5.acquire, ab.app.asks(
      { ...abStart, build: previewClassRules(abLv5.build, ab.klass) }, abSubNormal,
      abSpellChoices.filter(c => (c.level ?? 1) <= 5).map(c => ab.pick(c.key, c.startsAs!.name)),
    )], { build: abLv5.build });

    // Now the 2014 PHB printings become visible and the subclass record updates.
    const phbArmsId = await makeSpell(ab.app, { name: 'Arms of Hadar', level: 1, school: 'conjuration', classes: ['Warlock'], source: 'PHB' });
    for (const spec of [
      { name: 'Dissonant Whispers', level: 1, school: 'enchantment' as const, classes: ['Bard'] },
      { name: 'Calm Emotions', level: 2, school: 'enchantment' as const, classes: ['Bard', 'Cleric'] },
      { name: 'Detect Thoughts', level: 2, school: 'divination' as const, classes: ['Sorcerer', 'Wizard'] },
      { name: 'Hunger of Hadar', level: 3, school: 'conjuration' as const, classes: ['Warlock'] },
      { name: 'Sending', level: 3, school: 'abjuration' as const, classes: ['Bard', 'Cleric', 'Wizard'] },
    ]) await makeSpell(ab.app, { ...spec, source: 'PHB' });
    await ab.app.load(ab.records, { [abKey]: { ...summonAsXphb(ab.subclass, 'Summon Aberration'), sections: [{ text: 'Updated note.' }] } });

    const abUpdated5 = (await ab.app.command({
      kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: abSheet.revisions.build },
    }).expect(200)).body as PcSheet;
    expect(abUpdated5.refreshIssues).toBeUndefined();
    const abAfterOpts = await ab.app.previewOptions();
    const abAfterCat: Catalog = { options: new Map(abAfterOpts.map(e => [e.id, e])), failed: new Set() };
    const abSubMarks5 = new Set(pcSpellMarks(abUpdated5.build.classes[0].subclass).map(m => m.id));
    expect(abUpdated5.calculated.spells.filter(s => abSubMarks5.has(s.id)).map(s => [s.name, s.spellId]).sort())
      .toEqual(['Arms of Hadar', 'Calm Emotions', 'Detect Thoughts', 'Dissonant Whispers', 'Hunger of Hadar', 'Mind Sliver', 'Sending']
        .map(name => [name, ab.ids.get(name)]));
    expect(openDecisions(abUpdated5.build, abUpdated5.entity, abAfterCat).decisions.filter(d => (d as { optionId?: number }).optionId === ab.subclass.id)).toEqual([]);

    // Control: while PHB Arms of Hadar is visible, exchanging away and trying a NEW pick of XPHB Arms of Hadar is refused (400), whereas PHB Arms of Hadar is accepted (200).
    const abItem = { optionId: ab.subclass.id, classId: ID };
    const swapOut = previewAcquire({ build: abUpdated5.build, previous: abUpdated5.build, entity: abUpdated5.entity }, [abItem], {
      ticks: {}, choices: { [acquireItemId(abItem)]: { 'spells-1-known-1-1': { picks: ab.pick('spells-1-known-1-1', 'Charm Person').selections, dirty: true } } },
    }, abAfterCat);
    const swappedOut = await ab.app.saved(swapOut.requests);
    const badNewPick = previewAcquire({ build: swappedOut.build, previous: swappedOut.build, entity: swappedOut.entity }, [abItem], {
      ticks: {}, choices: { [acquireItemId(abItem)]: { 'spells-1-known-1-1': { picks: ab.pick('spells-1-known-1-1', 'Arms of Hadar').selections, dirty: true } } },
    }, abAfterCat);
    await ab.app.refused(badNewPick.requests);
    const goodPhbPick = previewAcquire({ build: swappedOut.build, previous: swappedOut.build, entity: swappedOut.entity }, [abItem], {
      ticks: {}, choices: { [acquireItemId(abItem)]: { 'spells-1-known-1-1': { picks: [{ key: `new-spell-${phbArmsId}`, label: 'Arms of Hadar', spellId: phbArmsId }], dirty: true } } },
    }, abAfterCat);
    await ab.app.saved(goodPhbPick.requests);

    // --- Aberrant Mind 7: held XPHB Summon Aberration survives Update when startsAs switches to TCE ---
    const abSubNormal2 = (await ab.app.previewOptions()).find(row => row.id === ab.subclass.id)!;
    const abCur = await ab.app.read();
    const abLv7 = ab.app.levelTo(abCur, ab.klass, 7);
    const abAt7 = await ab.app.saved([...abLv7.acquire, ab.app.asks(
      { ...abCur, build: previewClassRules(abLv7.build, ab.klass) }, abSubNormal2,
      abSubNormal2.choices.filter(c => c.kind === 'spell').filter(c => (c.level ?? 1) === 7).map(c => ab.pick(c.key, c.startsAs!.name)),
    )], { build: abLv7.build });
    await makeSpell(ab.app, { name: "Evard's Black Tentacles", level: 4, school: 'conjuration', classes: ['Wizard'], source: 'PHB' });
    await makeSpell(ab.app, { name: 'Summon Aberration', level: 4, school: 'conjuration', classes: ['Warlock', 'Wizard'], source: 'TCE' });
    await ab.app.load(ab.records);
    const abUpdated7 = (await ab.app.command({
      kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: abAt7.revisions.build },
    }).expect(200)).body as PcSheet;
    expect(abUpdated7.refreshIssues).toBeUndefined();
    expect(abUpdated7.calculated.spells.find(s => s.name === 'Summon Aberration')?.spellId).toBe(ab.ids.get('Summon Aberration'));
    expect(abUpdated7.calculated.spells.find(s => s.name === "Evard's Black Tentacles")?.spellId).toBe(ab.ids.get("Evard's Black Tentacles"));
    const abFinalCat: Catalog = { options: new Map((await ab.app.previewOptions()).map(e => [e.id, e])), failed: new Set() };
    expect(openDecisions(abUpdated7.build, abUpdated7.entity, abFinalCat).decisions.filter(d => (d as { optionId?: number }).optionId === ab.subclass.id)).toEqual([]);
  });

  test('SL-R4: Update keeps held 2024 Clockwork Soul spells when 2014 PHB and TCE Summon Construct printings become visible', async () => {
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const cwSpecs7: SpellSpec[] = [
      ...CLOCKWORK_SPELLS,
      { name: 'Freedom of Movement', level: 4, school: 'abjuration', classes: ['Bard', 'Cleric', 'Druid', 'Ranger'], source: 'XPHB' },
      { name: 'Summon Construct', level: 4, school: 'conjuration', classes: ['Wizard'], source: 'XPHB' },
    ];
    const cw = await setupSorcerer('XPHB', 'Clockwork Soul', cwSpecs7, { throughLevel: 7 });
    const cwKey = 'subclass:clockwork soul|sorcerer|xphb|tce';
    await cw.app.load(cw.records, { [cwKey]: summonAsXphb(cw.subclass, 'Summon Construct') });
    const cwSubNormal = (await cw.app.previewOptions()).find(row => row.id === cw.subclass.id)!;
    const cwStart = await cw.app.read();
    const cwLv7 = cw.app.levelTo(cwStart, cw.klass, 7);
    cwLv7.build.classes[0].subclass = pcBuildOrigin(cwSubNormal);
    const cwSheet = await cw.app.saved([...cwLv7.acquire, cw.app.asks(
      { ...cwStart, build: previewClassRules(cwLv7.build, cw.klass) }, cwSubNormal,
      cwSubNormal.choices.filter(c => c.kind === 'spell').filter(c => (c.level ?? 1) <= 7).map(c => cw.pick(c.key, c.startsAs!.name)),
    )], { build: cwLv7.build });

    for (const spec of [
      { name: 'Alarm', level: 1, school: 'abjuration' as const, classes: ['Wizard'] },
      { name: 'Protection from Evil and Good', level: 1, school: 'abjuration' as const, classes: ['Warlock', 'Wizard'] },
      { name: 'Aid', level: 2, school: 'abjuration' as const, classes: ['Cleric'] },
      { name: 'Lesser Restoration', level: 2, school: 'abjuration' as const, classes: ['Cleric'] },
      { name: 'Dispel Magic', level: 3, school: 'abjuration' as const, classes: ['Sorcerer', 'Warlock', 'Wizard'] },
      { name: 'Protection from Energy', level: 3, school: 'abjuration' as const, classes: ['Sorcerer', 'Wizard'] },
      { name: 'Freedom of Movement', level: 4, school: 'abjuration' as const, classes: ['Bard', 'Cleric', 'Druid', 'Ranger'] },
    ]) await makeSpell(cw.app, { ...spec, source: 'PHB' });
    await makeSpell(cw.app, { name: 'Summon Construct', level: 4, school: 'conjuration', classes: ['Wizard'], source: 'TCE' });
    await cw.app.load(cw.records);

    const cwUpdated = (await cw.app.command({
      kind: 'refreshOrigin', originRef: `subclass:${ID}`, expected: { build: cwSheet.revisions.build },
    }).expect(200)).body as PcSheet;
    expect(cwUpdated.refreshIssues).toBeUndefined();
    const cwMarks = new Set(pcSpellMarks(cwUpdated.build.classes[0].subclass).map(m => m.id));
    expect(cwUpdated.calculated.spells.filter(s => cwMarks.has(s.id)).map(s => [s.name, s.spellId]).sort())
      .toEqual(['Aid', 'Alarm', 'Dispel Magic', 'Freedom of Movement', 'Lesser Restoration', 'Protection from Energy', 'Protection from Evil and Good', 'Summon Construct']
        .map(name => [name, cw.ids.get(name)]));
    const cwFinalCat: Catalog = { options: new Map((await cw.app.previewOptions()).map(e => [e.id, e])), failed: new Set() };
    expect(openDecisions(cwUpdated.build, cwUpdated.entity, cwFinalCat).decisions.filter(d => (d as { optionId?: number }).optionId === cw.subclass.id)).toEqual([]);
  });

  test('SL-R5: hiding a held Psionic Spell from the player keeps Sorcery Points payment working in client preview and server cast without leaking the spell link', async () => {
    const { app, ids, klass, subclass, pick } = await setupSorcerer('XPHB', 'Aberrant Mind', ABERRANT_SPELLS, { throughLevel: 6 });
    const start = await app.read();
    const { build, acquire } = app.levelTo(start, klass, 6);
    build.classes[0].subclass = pcBuildOrigin(subclass);
    const sheet = await app.saved([...acquire, app.asks(
      { ...start, build: previewClassRules(build, klass) }, subclass,
      subclass.choices.filter(c => c.kind === 'spell').filter(c => (c.level ?? 1) <= 6).map(c => pick(c.key, c.startsAs!.name)),
    )], { build });
    const psFeature = sheet.build.features.find(f => f.name === 'Psionic Sorcery')!;
    const psOption = await app.detail(psFeature.source.catalogId!);
    await app.saved([app.asks(sheet, psOption, undefined, psFeature.id)]);

    // GM hides Hunger of Hadar from the players in this campaign.
    const hungerId = ids.get('Hunger of Hadar')!;
    await asToken(app.http.put(`/api/dnd5e/spells/${hungerId}/visibility?campaignId=${app.campaign.id}`), app.gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);

    // Player reads sheet: choice spellId is redacted (no leak), server keeps psionicPoolId, and client preview accepts casting with 3 Sorcery Points.
    const playerSheet = await app.read(app.owner.token);
    const hungerPick = playerSheet.build.classes[0].subclass!.choices!.find(a => a.key === 'spells-1-known-5-1')!.selections[0];
    expect(hungerPick.spellId).toBeUndefined();
    const pointsPool = playerSheet.build.pools.find(p => p.resourceKey === 'sorcery-points')!;
    const hungerRow = playerSheet.calculated.spells.find(s => s.name === 'Hunger of Hadar')!;
    expect(hungerRow.psionicPoolId).toBe(pointsPool.id);

    const previewed = calculatePcSheetPreview(playerSheet).spells.find(s => s.id === hungerRow.id)!;
    expect(previewed.psionicPoolId).toBe(pointsPool.id);
    const castCmd = {
      kind: 'cast' as const, sourceId: hungerRow.sourceId, spellId: hungerRow.id,
      payment: { kind: 'resource' as const, poolId: pointsPool.id },
      expected: { build: playerSheet.revisions.build, play: playerSheet.revisions.play },
    };
    expect(previewPcSheetCommand(playerSheet, castCmd)).toMatchObject({ ok: true, change: { play: { spent: { [pointsPool.id]: 3 } } } });
    const castRes = (await app.command(castCmd, app.owner.token).expect(200)).body as PcSheet;
    expect(castRes.calculated.pools.find(p => p.id === pointsPool.id)!.current).toBe(3);
  });
});

describe.skipIf(!existsSync(pinnedData))('Mystic Arcanum can be exchanged on 2024 and Warcraft Warlocks', () => {
  type SpellSpec = { name: string; level: number; school: Spell['school']; classes: string[]; source?: string; hidden?: boolean };
  const makeSpell = async (app: Awaited<ReturnType<typeof pinnedWorld>>, { name, level, school, classes, source = 'XPHB', hidden = false }: SpellSpec) => ((await asToken(app.http.post('/api/dnd5e/spells'), app.gm.token).send({
    name, source, level, school, ritual: false, concentration: false, castingTime: '1 action', castingUnit: 'action',
    range: 'Self', components: { v: true, s: false, m: false }, materialConsumed: false, cast: { steps: [] }, duration: 'Instantaneous', description: `${name} rules.`,
    classes, damageTypes: [], saves: [], conditions: [], aliases: [], placement: { campaignIds: null, hidden },
  } satisfies SpellCreateRequest).expect(201)).body as { spell: Spell }).spell.id;

  const WARLOCK_SPELLS: SpellSpec[] = [
    { name: 'Arcane Gate', level: 6, school: 'conjuration', classes: ['Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Eyebite', level: 6, school: 'necromancy', classes: ['Bard', 'Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Mass Suggestion', level: 6, school: 'enchantment', classes: ['Bard', 'Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'True Seeing', level: 6, school: 'divination', classes: ['Bard', 'Cleric', 'Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Listed Without Tag', level: 6, school: 'necromancy', classes: [] },
    { name: 'Tagged Not Listed', level: 6, school: 'enchantment', classes: ['Warlock'] },
    { name: 'Wizard Only Arcanum', level: 6, school: 'abjuration', classes: ['Wizard'] },
    { name: 'Heal', level: 6, school: 'abjuration', classes: ['Cleric', 'Druid'] },
    { name: 'Synaptic Static', level: 5, school: 'enchantment', classes: ['Bard', 'Sorcerer', 'Warlock', 'Wizard'] },
    { name: 'Forcecage', level: 7, school: 'evocation', classes: ['Bard', 'Warlock', 'Wizard'] },
    { name: 'Maddening Darkness', level: 8, school: 'evocation', classes: ['Warlock'] },
    { name: 'True Polymorph', level: 9, school: 'transmutation', classes: ['Bard', 'Warlock', 'Wizard'] },
    { name: 'Hidden Arcanum', level: 6, school: 'evocation', classes: ['Warlock'], hidden: true },
  ];
  const ON_WARLOCK_LIST = new Set([
    'Arcane Gate', 'Eyebite', 'Mass Suggestion', 'True Seeing', 'Listed Without Tag',
    'Synaptic Static', 'Forcecage', 'Maddening Darkness', 'True Polymorph', 'Hidden Arcanum',
  ]);

  async function setupWarlock(source: 'XPHB' | 'WoW', extra?: { earlier?: Parameters<typeof pinnedWorld>[1]; throughLevel?: number; withWizard?: boolean }) {
    const classDefs: [string, string][] = source === 'WoW' ? [['warlock', 'XPHB'], ['warlock', 'WoW']] : [['warlock', 'XPHB']];
    if (extra?.withWizard) classDefs.push(['wizard', 'XPHB']);
    const records = { classFile: pinnedClasses(...classDefs), throughLevel: extra?.throughLevel ?? 12 };
    const app = await pinnedWorld(records, extra?.earlier);
    const ids = new Map<string, number>();
    for (const spec of WARLOCK_SPELLS) ids.set(spec.name, await makeSpell(app, spec));
    const options = await app.previewOptions();
    const klass = options.find(row => row.kind === 'class' && row.name === 'Warlock' && row.source === source)!;
    const wizard = options.find(row => row.kind === 'class' && row.name === 'Wizard' && row.source === 'XPHB');
    for (const name of ON_WARLOCK_LIST) await app.onList(ids.get(name)!, klass.id);
    if (wizard) await app.onList(ids.get('Wizard Only Arcanum')!, wizard.id);
    const pick = (key: string, name: string) => picks(key, [`new-spell-${ids.get(name)}`, name, { spellId: ids.get(name)! }]);
    return { app, records, ids, options, klass, wizard, pick };
  }

  test.each<'XPHB' | 'WoW'>(['XPHB', 'WoW'])('%s Warlock 12 swaps level 6 arcanum (spent and unspent), casts, reloads, refuses wrong level/list/hidden, handles repeated requests, and undoes/retakes level 11', async source => {
    const { app, ids, options, klass, pick } = await setupWarlock(source);
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const arcanum6 = klass.choices.find(choice => choice.kind === 'spell' && choice.key === 'mystic-arcanum-6');
    expect(arcanum6).toBeDefined();

    // Level 1 -> 11 with Arcane Gate as level 6 arcanum.
    const start = await app.read();
    const lv11 = app.levelTo(start, klass, 11);
    const withRules = previewClassRules(lv11.build, klass);
    // Refusal on initial pick: wrong spell level (5 or 7), non-Warlock spell, hidden spell.
    for (const bad of ['Synaptic Static', 'Forcecage', 'Heal', 'Hidden Arcanum']) {
      await app.refused([...lv11.acquire, app.asks({ ...start, build: withRules }, klass, [pick('mystic-arcanum-6', bad)])], { build: lv11.build });
    }
    let sheet = await app.saved([...lv11.acquire, app.asks({ ...start, build: withRules }, klass, [pick('mystic-arcanum-6', 'Arcane Gate')])], { build: lv11.build });
    const arcanumSpell = (of: PcSheet, name: string) => of.calculated.spells.find(spell => spell.name === name && spell.binding?.kind === 'limited');
    const gate = arcanumSpell(sheet, 'Arcane Gate')!;
    expect(gate).toMatchObject({ eligible: true, prepared: true, withSlot: false });
    const poolId = gate.freeUsePoolId!;
    expect(sheet.calculated.pools.find(pool => pool.id === poolId)).toMatchObject({ label: 'Arcane Gate', current: 1, capacity: 1 });
    // Pact slot cannot cast a Mystic Arcanum.
    await app.command({ kind: 'cast', sourceId: gate.sourceId, spellId: gate.id, payment: { kind: 'slot', poolId: `pact:${ID}` }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(409);

    // Level up to 12: later level leads back to finished level 11 with the reminder line.
    const lv12 = app.levelTo(sheet, klass, 12);
    sheet = await app.saved(lv12.acquire, { build: lv12.build });
    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    const answered = openDecisions(sheet.build, sheet.entity, catalog).answered.filter(row => row.optionId === klass.id);
    const stopFor11 = answered.find(row => row.values.includes('Arcane Gate'))!;
    expect(stopFor11.stop).toBe('level:11');
    const markup = await laterLevel(answered, sheet, 12);
    expect(markup).toContain('aria-label="Change Arcane Gate at level 11"');
    expect(markup).toContain('replace one Mystic Arcanum spell');

    // Cast Arcane Gate (spends the 1/Long Rest counter -> 0/1), second cast refused.
    sheet = (await app.command({ kind: 'cast', sourceId: gate.sourceId, spellId: gate.id, payment: { kind: 'freeUse', poolId }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    expect(sheet.calculated.pools.find(pool => pool.id === poolId)?.current).toBe(0);
    await app.command({ kind: 'cast', sourceId: gate.sourceId, spellId: gate.id, payment: { kind: 'freeUse', poolId }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(409);

    // Swap Arcane Gate -> Eyebite while use is spent: same counter stays 0/1, old spell leaves, new spell cannot cast until Long Rest.
    const item = { optionId: klass.id, classId: ID };
    const swapTo = (of: PcSheet, target: string) => previewAcquire({ build: of.build, previous: of.build, entity: of.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { 'mystic-arcanum-6': { picks: pick('mystic-arcanum-6', target).selections, dirty: true } } },
    }, catalog);
    const swap1 = swapTo(sheet, 'Eyebite');
    expect(swap1.nodes[0].removes).toEqual(['Arcane Gate']);
    const staleRev = sheet.revisions.build;
    sheet = await app.saved(swap1.requests);
    // Repeated request with stale revision is refused (409) and changes nothing.
    await app.save({ expectedRevision: staleRev, build: sheet.build, acquire: swap1.requests }).expect(409);

    const reloaded = await app.read();
    expect(arcanumSpell(reloaded, 'Arcane Gate')).toBeUndefined();
    const eyebite = arcanumSpell(reloaded, 'Eyebite')!;
    expect(eyebite).toMatchObject({ eligible: true, prepared: true, withSlot: false, freeUsePoolId: poolId });
    expect(reloaded.calculated.pools.find(pool => pool.id === poolId)).toMatchObject({ label: 'Eyebite', current: 0, capacity: 1 });
    await app.command({ kind: 'cast', sourceId: eyebite.sourceId, spellId: eyebite.id, payment: { kind: 'freeUse', poolId }, expected: { build: reloaded.revisions.build, play: reloaded.revisions.play } }).expect(409);

    // Long Rest restores the counter -> Eyebite casts once (200) and refuses a second cast (409).
    let rested = (await app.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: reloaded.revisions.build, play: reloaded.revisions.play } }).expect(200)).body as PcSheet;
    expect(rested.calculated.pools.find(pool => pool.id === poolId)?.current).toBe(1);
    const castEyebite = (await app.command({ kind: 'cast', sourceId: eyebite.sourceId, spellId: eyebite.id, payment: { kind: 'freeUse', poolId }, expected: { build: rested.revisions.build, play: rested.revisions.play } }).expect(200)).body as PcSheet;
    expect(castEyebite.calculated.pools.find(pool => pool.id === poolId)?.current).toBe(0);

    // Refusal on exchange: wrong level (5, 7), wrong list, hidden spell leave revision and Eyebite unchanged.
    for (const bad of ['Synaptic Static', 'Forcecage', 'Heal', 'Hidden Arcanum']) {
      await app.refused(swapTo(castEyebite, bad).requests);
    }
    expect((await app.read()).revisions.build).toBe(castEyebite.revisions.build);

    // Sequential swaps in a row: Eyebite -> Mass Suggestion (keeps 0/1 spent), then Long Rest -> unspent swap to Arcane Gate (stays 1/1).
    const swap2 = swapTo(castEyebite, 'Mass Suggestion');
    sheet = await app.saved(swap2.requests);
    expect(arcanumSpell(sheet, 'Eyebite')).toBeUndefined();
    expect(arcanumSpell(sheet, 'Mass Suggestion')?.freeUsePoolId).toBe(poolId);
    expect(sheet.calculated.pools.find(pool => pool.id === poolId)).toMatchObject({ label: 'Mass Suggestion', current: 0, capacity: 1 });
    rested = (await app.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    // Duplicate acquire entries in one save stay idempotent (one spell, one pool).
    const swap3 = swapTo(rested, 'Arcane Gate');
    sheet = await app.saved([...swap3.requests, ...swap3.requests]);
    expect(sheet.calculated.spells.filter(spell => spell.level === 6)).toHaveLength(1);
    expect(arcanumSpell(sheet, 'Arcane Gate')?.freeUsePoolId).toBe(poolId);
    expect(sheet.calculated.pools.find(pool => pool.id === poolId)).toMatchObject({ label: 'Arcane Gate', current: 1, capacity: 1 });

    // Undo level 12 keeps level 11's edited pick; Undo level 11 removes the arcanum, choice, pool and spend; retaking level 11 opens it fresh.
    await app.command({ kind: 'cast', sourceId: arcanumSpell(sheet, 'Arcane Gate')!.sourceId, spellId: arcanumSpell(sheet, 'Arcane Gate')!.id, payment: { kind: 'freeUse', poolId }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200);
    const undone12 = await app.undo(12, options);
    expect(arcanumSpell(undone12, 'Arcane Gate')?.freeUsePoolId).toBe(poolId);
    const undone11 = await app.undo(11, options);
    expect(arcanumSpell(undone11, 'Arcane Gate')).toBeUndefined();
    expect(undone11.build.classes[0].origin.choices?.some(answer => answer.key === 'mystic-arcanum-6')).toBe(false);
    expect(undone11.build.pools.some(pool => pool.id === poolId)).toBe(false);
    expect(undone11.play.spent[poolId]).toBeUndefined();

    const retake11 = app.levelTo(undone11, klass, 11);
    const retaken = await app.saved([...retake11.acquire, app.asks({ ...undone11, build: retake11.build }, klass, [pick('mystic-arcanum-6', 'Eyebite')])], { build: retake11.build });
    expect(arcanumSpell(retaken, 'Eyebite')?.freeUsePoolId).toBe(poolId);
    expect(retaken.calculated.pools.find(pool => pool.id === poolId)).toMatchObject({ label: 'Eyebite', current: 1, capacity: 1 });
    expect(retaken.build.classes[0].origin.choices?.find(a => a.key === 'mystic-arcanum-6')?.selections[0].spellId).toBe(ids.get('Eyebite'));
  });

  test('swapping an arcanum that another grant also gives leaves the other grant untouched', async () => {
    const { app, ids, options, klass, pick } = await setupWarlock('XPHB');
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };
    const feat = await app.create({
      kind: 'feat', name: 'Sight Gift', sections: [{ text: 'Grants True Seeing.' }],
      metadata: {
        spellGroups: [{ id: 'sight', label: 'Sight Gift', ability: 'cha' }],
        spellSuggestions: [{ name: 'True Seeing', source: 'XPHB', mode: 'innate', spellGrant: { groupId: 'sight', withSlot: false, daily: { uses: 1, per: 'spell', recovery: 'long' } } }],
      },
      choices: [], references: [],
    });

    const start = await app.read();
    const lv12 = app.levelTo(start, klass, 12);
    const withRules = previewClassRules(lv12.build, klass);
    let sheet = await app.saved([
      ...lv12.acquire,
      app.asks({ ...start, build: withRules }, klass, [pick('mystic-arcanum-6', 'True Seeing')]),
      app.asks({ ...start, build: withRules }, feat, []),
    ], { build: lv12.build });
    expect(sheet.calculated.spells.filter(spell => spell.name === 'True Seeing')).toHaveLength(2);

    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const item = { optionId: klass.id, classId: ID };
    const swap = previewAcquire({ build: sheet.build, previous: sheet.build, entity: sheet.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { 'mystic-arcanum-6': { picks: pick('mystic-arcanum-6', 'Eyebite').selections, dirty: true } } },
    }, catalog);
    sheet = await app.saved(swap.requests);
    const remaining = sheet.calculated.spells.filter(spell => spell.name === 'True Seeing');
    expect(remaining).toHaveLength(1);
    expect(remaining[0].spellId).toBe(ids.get('True Seeing'));
    expect(sheet.build.spellSources.find(source => source.id === remaining[0].sourceId)?.featureId).toBeDefined();
    expect(sheet.calculated.spells.some(spell => spell.name === 'Eyebite')).toBe(true);
  });

  test('a pre-import Warlock 12 keeps its fixed arcanum and spent use unchanged before Update, then adopts it on Update', async () => {
    const classFile = pinnedClasses(['warlock', 'XPHB']);
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-pinned.json', data: classFile }],
      races: { race: [], subrace: [] }, backgrounds: { background: [] }, itemsBase: { baseitem: [] }, items: { item: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const rawWarlock = plan.rows.find(row => row.key === 'class:warlock|xphb')!.content;
    const oldWarlock = {
      metadata: {
        ...rawWarlock.metadata,
        spellcasting: { ...rawWarlock.metadata.spellcasting!, fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }, { level: 13, spellLevel: 7, count: 1 }, { level: 15, spellLevel: 8, count: 1 }, { level: 17, spellLevel: 9, count: 1 }] },
        spellGroups: rawWarlock.metadata.spellGroups?.filter(group => group.id !== 'mystic-arcanum'),
      },
      choices: rawWarlock.choices.filter(choice => !choice.key.startsWith('mystic-arcanum-')),
    };
    const { app, records, ids, options, klass, pick } = await setupWarlock('XPHB');
    // Rewrite catalog to pre-import shape (fixedUnlocks, no mystic-arcanum choices) and build Warlock 12.
    await app.load(records, { 'class:warlock|xphb': oldWarlock });
    const oldKlass = (await app.previewOptions()).find(row => row.id === klass.id)!;
    const start = await app.read();
    const lv11 = app.levelTo(start, oldKlass, 11);
    const arcaneGateId = ids.get('Arcane Gate')!;
    await app.onList(arcaneGateId, oldKlass.id);
    const fixedBuild: PcBuild = {
      ...lv11.build,
      levels: lv11.build.levels!.map(row => row.level === 11 ? { ...row, spells: [arcaneGateId] } : row),
      spellSources: [{
        id: 'pact-src' as PcSpellSourceId, classId: ID, origin: { name: 'Warlock', catalogId: oldKlass.id },
        spells: [{ id: 'fixed-gate' as PcSpellId, spellId: arcaneGateId, name: 'Arcane Gate', level: 6, availability: 'alwaysPrepared', withSlot: false, note: 'Keep this note' }],
      }],
    };
    let sheet = await app.saved(lv11.acquire, { build: fixedBuild });
    const lv12 = app.levelTo(sheet, oldKlass, 12);
    const lv12Build: PcBuild = {
      ...lv12.build,
      levels: [...sheet.build.levels!, { level: 12, classId: ID, spells: [] }],
      spellSources: sheet.build.spellSources.map(source => ({
        ...source, spells: source.spells.map(spell => spell.id === 'fixed-gate' ? { ...spell, note: 'Keep this note' } : spell),
      })),
    };
    sheet = await app.saved(lv12.acquire, { build: lv12Build });
    const oldPoolId = sheet.calculated.spells.find(spell => spell.id === 'fixed-gate')!.freeUsePoolId!;
    // Spend the pre-import level 6 arcanum (0/1).
    sheet = (await app.command({ kind: 'cast', sourceId: 'pact-src', spellId: 'fixed-gate', payment: { kind: 'freeUse', poolId: oldPoolId }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    expect(sheet.calculated.pools.find(pool => pool.id === oldPoolId)?.current).toBe(0);

    // Re-import the new catalog: BEFORE Update, nothing changes and zero Mystic Arcanum choices open.
    await app.load(records);
    const beforeUpdate = await app.read();
    expect(beforeUpdate.catalogStates?.[`class:${ID}`]).toBe('changed');
    expect(beforeUpdate.calculated.spells.find(spell => spell.id === 'fixed-gate')).toMatchObject({ eligible: true, prepared: true, freeUsePoolId: oldPoolId, note: 'Keep this note' });
    expect(beforeUpdate.calculated.pools.find(pool => pool.id === oldPoolId)?.current).toBe(0);
    const afterOpts = await app.previewOptions();
    const afterCat: Catalog = { options: new Map(afterOpts.map(entry => [entry.id, entry])), failed: new Set() };
    const { openDecisions } = await import(/* @vite-ignore */ `${CLIENT}/build/buildStatus.js`) as { openDecisions: OpenDecisions };
    expect(openDecisions(beforeUpdate.build, beforeUpdate.entity, afterCat).decisions.filter(d => 'choice' in d && d.choice?.key.startsWith('mystic-arcanum-'))).toEqual([]);

    // Press Update on Warlock: adopts Arcane Gate in place, keeps ID/note/spent 0/1, zero refreshIssues, enables swapping.
    const updated = (await app.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: beforeUpdate.revisions.build } }).expect(200)).body as PcSheet;
    expect(updated.refreshIssues).toBeUndefined();
    const adopted = updated.calculated.spells.find(spell => spell.id === 'fixed-gate')!;
    expect(adopted).toMatchObject({ eligible: true, prepared: true, withSlot: false, note: 'Keep this note' });
    expect(adopted.binding).toMatchObject({ kind: 'limited', per: 'group', bucketId: 'mystic-arcanum-6', withSlot: false });
    expect(updated.calculated.pools.find(pool => pool.id === adopted.freeUsePoolId)).toMatchObject({ label: 'Arcane Gate', current: 0, capacity: 1 });
    expect(openDecisions(updated.build, updated.entity, afterCat).decisions.filter(d => 'choice' in d && d.choice?.key.startsWith('mystic-arcanum-'))).toEqual([]);

    // Now swapping works immediately and carries the 0/1 spent use to Eyebite.
    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const item = { optionId: klass.id, classId: ID };
    const swap = previewAcquire({ build: updated.build, previous: updated.build, entity: updated.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { 'mystic-arcanum-6': { picks: pick('mystic-arcanum-6', 'Eyebite').selections, dirty: true } } },
    }, afterCat);
    const swapped = await app.saved(swap.requests);
    const newEyebite = swapped.calculated.spells.find(spell => spell.name === 'Eyebite')!;
    expect(newEyebite.freeUsePoolId).toBe(adopted.freeUsePoolId);
    expect(swapped.calculated.pools.find(pool => pool.id === adopted.freeUsePoolId)).toMatchObject({ label: 'Eyebite', current: 0, capacity: 1 });
    expect(options.length).toBeGreaterThan(0);
  });

  test('Magical Cunning restores half Pact Magic slots rounded up, Eldritch Master restores all, and pre-import sheets wait for Update', async () => {
    const records = { classFile: pinnedClasses(['warlock', 'XPHB']), throughLevel: 20 };
    const app = await pinnedWorld(records);
    const options = await app.previewOptions();
    const klass = options.find(row => row.kind === 'class' && row.name === 'Warlock' && row.source === 'XPHB')!;
    const cunningOpt = options.find(row => row.kind === 'classFeature' && row.name === 'Magical Cunning')!;
    const masterOpt = options.find(row => row.kind === 'classFeature' && row.name === 'Eldritch Master')!;

    // Build Warlock 11 with Magical Cunning acquired.
    const start = await app.read();
    const lv11 = app.levelTo(start, klass, 11);
    let sheet = await app.saved(lv11.acquire, { build: lv11.build });
    const cunningFeat = sheet.build.features.find(feature => feature.source.catalogId === cunningOpt.id)!;
    sheet = await app.saved([app.asks(sheet, cunningOpt, [], cunningFeat.id)]);
    const cunningPoolId = sheet.build.pools.find(pool => pool.resourceKey === 'magical-cunning')!.id;
    const pactPoolId = `pact:${ID}` as const;
    expect(sheet.calculated.pools.find(pool => pool.id === pactPoolId)).toMatchObject({ current: 3, capacity: 3 });

    // Full Pact Magic slots -> refused (409), Magical Cunning untouched.
    await app.command({ kind: 'recoverPactSlots', poolId: cunningPoolId, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(409);

    // Spend all 3 Pact Magic slots -> Magical Cunning restores 2 (ceil(3/2)) and persists across reload.
    sheet = (await app.command({ kind: 'spendPool', poolId: pactPoolId, amount: 3, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    const stalePlay = sheet.revisions.play;
    sheet = (await app.command({ kind: 'recoverPactSlots', poolId: cunningPoolId, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    expect(sheet.calculated.pools.find(pool => pool.id === cunningPoolId)).toMatchObject({ current: 0, capacity: 1 });
    expect(sheet.calculated.pools.find(pool => pool.id === pactPoolId)).toMatchObject({ current: 2, capacity: 3 });
    // Stale and repeated requests are refused.
    await app.command({ kind: 'recoverPactSlots', poolId: cunningPoolId, expected: { build: sheet.revisions.build, play: stalePlay } }).expect(409);
    await app.command({ kind: 'recoverPactSlots', poolId: cunningPoolId, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(409);
    const reloaded = await app.read();
    expect(reloaded.calculated.pools.find(pool => pool.id === cunningPoolId)?.current).toBe(0);
    expect(reloaded.calculated.pools.find(pool => pool.id === pactPoolId)?.current).toBe(2);

    // Level to 20 (grants Eldritch Master), Long Rest, spend all 4 Pact Magic slots -> Magical Cunning restores all 4.
    const lv20 = app.levelTo(reloaded, klass, 20);
    sheet = await app.saved(lv20.acquire, { build: lv20.build });
    expect(sheet.build.features.some(feature => feature.source.catalogId === masterOpt.id)).toBe(true);
    sheet = (await app.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    sheet = (await app.command({ kind: 'spendPool', poolId: pactPoolId, amount: 4, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    sheet = (await app.command({ kind: 'recoverPactSlots', poolId: cunningPoolId, expected: { build: sheet.revisions.build, play: sheet.revisions.play } }).expect(200)).body as PcSheet;
    expect(sheet.calculated.pools.find(pool => pool.id === cunningPoolId)?.current).toBe(0);
    expect(sheet.calculated.pools.find(pool => pool.id === pactPoolId)).toMatchObject({ current: 4, capacity: 4 });

    // Pre-import character (features imported without pactRecovery): refused before Update, half after Magical Cunning Update, all after Eldritch Master Update.
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-pinned.json', data: records.classFile }],
      races: { race: [], subrace: [] }, backgrounds: { background: [] }, itemsBase: { baseitem: [] }, items: { item: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const withoutPactRecovery = (key: string) => {
      const metadata = { ...plan.rows.find(row => row.key === key)!.content.metadata };
      delete metadata.pactRecovery;
      return { metadata };
    };
    const oldApp = await pinnedWorld(records, {
      'classFeature:magical cunning|warlock|xphb|2|xphb': withoutPactRecovery('classFeature:magical cunning|warlock|xphb|2|xphb'),
      'classFeature:eldritch master|warlock|xphb|20|xphb': withoutPactRecovery('classFeature:eldritch master|warlock|xphb|20|xphb'),
    });
    const oldOpts = await oldApp.previewOptions();
    const oldKlass = oldOpts.find(row => row.kind === 'class' && row.name === 'Warlock' && row.source === 'XPHB')!;
    const oldCunningOpt = oldOpts.find(row => row.kind === 'classFeature' && row.name === 'Magical Cunning')!;
    const oldMasterOpt = oldOpts.find(row => row.kind === 'classFeature' && row.name === 'Eldritch Master')!;
    const oldLv20 = oldApp.levelTo(await oldApp.read(), oldKlass, 20);
    let oldSheet = await oldApp.saved(oldLv20.acquire, { build: oldLv20.build });
    const oldCunningFeat = oldSheet.build.features.find(feature => feature.source.catalogId === oldCunningOpt.id)!;
    const oldMasterFeat = oldSheet.build.features.find(feature => feature.source.catalogId === oldMasterOpt.id)!;
    oldSheet = await oldApp.saved([oldApp.asks(oldSheet, oldCunningOpt, [], oldCunningFeat.id)]);
    const oldCunningPoolId = oldSheet.build.pools.find(pool => pool.resourceKey === 'magical-cunning')!.id;

    // Re-import the new catalog: before Update, recoverPactSlots is refused (409).
    await oldApp.load(records);
    oldSheet = (await oldApp.command({ kind: 'spendPool', poolId: pactPoolId, amount: 4, expected: { build: oldSheet.revisions.build, play: oldSheet.revisions.play } }).expect(200)).body as PcSheet;
    await oldApp.command({ kind: 'recoverPactSlots', poolId: oldCunningPoolId, expected: { build: oldSheet.revisions.build, play: oldSheet.revisions.play } }).expect(409);

    // Update Magical Cunning -> restores half (2 of 4).
    oldSheet = (await oldApp.command({ kind: 'refreshOrigin', originRef: `feature:${oldCunningFeat.id}`, expected: { build: oldSheet.revisions.build } }).expect(200)).body as PcSheet;
    oldSheet = (await oldApp.command({ kind: 'recoverPactSlots', poolId: oldCunningPoolId, expected: { build: oldSheet.revisions.build, play: oldSheet.revisions.play } }).expect(200)).body as PcSheet;
    expect(oldSheet.calculated.pools.find(pool => pool.id === pactPoolId)).toMatchObject({ current: 2, capacity: 4 });

    // Update Eldritch Master -> Long Rest -> spend all 4 -> restores all 4.
    oldSheet = (await oldApp.command({ kind: 'refreshOrigin', originRef: `feature:${oldMasterFeat.id}`, expected: { build: oldSheet.revisions.build } }).expect(200)).body as PcSheet;
    oldSheet = (await oldApp.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: oldSheet.revisions.build, play: oldSheet.revisions.play } }).expect(200)).body as PcSheet;
    oldSheet = (await oldApp.command({ kind: 'spendPool', poolId: pactPoolId, amount: 4, expected: { build: oldSheet.revisions.build, play: oldSheet.revisions.play } }).expect(200)).body as PcSheet;
    oldSheet = (await oldApp.command({ kind: 'recoverPactSlots', poolId: oldCunningPoolId, expected: { build: oldSheet.revisions.build, play: oldSheet.revisions.play } }).expect(200)).body as PcSheet;
    expect(oldSheet.calculated.pools.find(pool => pool.id === pactPoolId)).toMatchObject({ current: 4, capacity: 4 });
  });

  test.each<'XPHB' | 'WoW'>(['XPHB', 'WoW'])('P8B-R1 (%s): Mystic Arcanum follows only the owning class spell list through pick, swap, multiclass and Update', async source => {
    const { app, ids, options, klass, wizard, pick } = await setupWarlock(source, { throughLevel: 12, withWizard: true });
    const catalog: Catalog = { options: new Map(options.map(entry => [entry.id, entry])), failed: new Set() };

    // The spell list query offers Listed Without Tag and leaves out Tagged Not Listed and Wizard Only Arcanum.
    const listedRes = await asToken(app.http.get(`/api/dnd5e/spells?listOptionId=${klass.id}&campaignId=${app.campaign.id}`), app.owner.token).expect(200);
    const listedNames = (listedRes.body as { spells: { name: string }[] }).spells.map(spell => spell.name);
    expect(listedNames).toContain('Listed Without Tag');
    expect(listedNames).not.toContain('Tagged Not Listed');
    expect(listedNames).not.toContain('Wizard Only Arcanum');

    // Multiclass Warlock 11 / Wizard 9: Wizard's list has Wizard Only Arcanum, Warlock's does not.
    const start = await app.read();
    const lv11 = app.levelTo(start, klass, 11);
    const wzId = 'class-wizard' as PcClassId;
    const multiBuild: PcBuild = {
      ...lv11.build,
      classes: [...lv11.build.classes, { id: wzId, origin: pcBuildOrigin(wizard!), level: 9, hitDie: 6, rules: { spellcasting: wizard!.metadata.spellcasting! } }],
      levels: [...lv11.build.levels!, ...Array.from({ length: 9 }, (_, i) => ({ level: 12 + i, classId: wzId, spells: [] }))],
    };
    const multiRules = previewClassRules(multiBuild, klass);
    // Refused: tagged Warlock spell not on the class list, and another class's listed spell on a multiclass build.
    for (const bad of ['Tagged Not Listed', 'Wizard Only Arcanum']) {
      await app.refused([...lv11.acquire, app.asks({ ...start, build: multiRules }, klass, [pick('mystic-arcanum-6', bad)])], { build: multiBuild });
    }

    // Accepted: spell on the owning class's list without the Warlock class tag.
    let sheet = await app.saved([...lv11.acquire, app.asks({ ...start, build: multiRules }, klass, [pick('mystic-arcanum-6', 'Listed Without Tag')])], { build: multiBuild });
    const arcanum = () => sheet.calculated.spells.find(spell => spell.name === 'Listed Without Tag' && spell.binding?.kind === 'limited');
    expect(arcanum()).toBeDefined();

    // Swap also refuses a tagged-off-list spell and another class's spell.
    const { previewAcquire, acquireItemId } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as {
      previewAcquire: PreviewAcquire; acquireItemId: (item: object) => string;
    };
    const item = { optionId: klass.id, classId: ID };
    const swapTo = (of: PcSheet, target: string) => previewAcquire({ build: of.build, previous: of.build, entity: of.entity }, [item], {
      ticks: {}, choices: { [acquireItemId(item)]: { 'mystic-arcanum-6': { picks: pick('mystic-arcanum-6', target).selections, dirty: true } } },
    }, catalog);
    for (const bad of ['Tagged Not Listed', 'Wizard Only Arcanum']) {
      await app.refused(swapTo(sheet, bad).requests);
    }

    // First Update and second Update both keep the held listed-without-tag arcanum with zero issues.
    sheet = (await app.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    expect(sheet.refreshIssues).toBeUndefined();
    expect(arcanum()).toBeDefined();
    sheet = (await app.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    expect(sheet.refreshIssues).toBeUndefined();
    expect(arcanum()).toBeDefined();

    // When the GM takes the spell off the Warlock's spell list, Update drops it following the existing class-list rule.
    await asToken(app.http.put(`/api/dnd5e/spells/${ids.get('Listed Without Tag')}/lists?campaignId=${app.campaign.id}`), app.gm.token)
      .send({ optionIds: [] }).expect(200);
    const dropped = (await app.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    expect(dropped.refreshIssues).toEqual([{
      field: 'choices.mystic-arcanum-6',
      message: 'Mystic Arcanum · Level 6 spell no longer fits and was removed: Listed Without Tag.',
    }]);
    expect(dropped.calculated.spells.some(spell => spell.name === 'Listed Without Tag')).toBe(false);
    expect(dropped.build.classes[0].origin.choices?.some(choice => choice.key === 'mystic-arcanum-6')).toBe(false);
  });

  test.each<'XPHB' | 'WoW'>(['XPHB', 'WoW'])('pre-import %s Warlock 20 with all four arcana (two spent) survives Update and a second Update', async source => {
    const classDefs: [string, string][] = source === 'WoW' ? [['warlock', 'XPHB'], ['warlock', 'WoW']] : [['warlock', 'XPHB']];
    const classFile = pinnedClasses(...classDefs);
    const plan = buildPcCatalogImportPlan({
      classFiles: [{ file: 'class/class-pinned.json', data: classFile }],
      races: { race: [], subrace: [] }, backgrounds: { background: [] }, itemsBase: { baseitem: [] }, items: { item: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter({ exclude: [], includeReprinted: true }));
    const key = `class:warlock|${source.toLowerCase()}`;
    const rawWarlock = plan.rows.find(row => row.key === key)!.content;
    const oldWarlock = {
      metadata: {
        ...rawWarlock.metadata,
        spellcasting: { ...rawWarlock.metadata.spellcasting!, fixedUnlocks: [{ level: 11, spellLevel: 6, count: 1 }, { level: 13, spellLevel: 7, count: 1 }, { level: 15, spellLevel: 8, count: 1 }, { level: 17, spellLevel: 9, count: 1 }] },
        spellGroups: rawWarlock.metadata.spellGroups?.filter(group => group.id !== 'mystic-arcanum'),
      },
      choices: rawWarlock.choices.filter(choice => !choice.key.startsWith('mystic-arcanum-')),
    };

    const { app, records, ids, klass } = await setupWarlock(source, { throughLevel: 20 });
    await app.load(records, { [key]: oldWarlock });
    const oldKlass = (await app.previewOptions()).find(row => row.id === klass.id)!;
    const four = [
      { level: 11, spellLevel: 6, id: 'fixed-6' as PcSpellId, name: 'Listed Without Tag', spend: true },
      { level: 13, spellLevel: 7, id: 'fixed-7' as PcSpellId, name: 'Forcecage', spend: false },
      { level: 15, spellLevel: 8, id: 'fixed-8' as PcSpellId, name: 'Maddening Darkness', spend: true },
      { level: 17, spellLevel: 9, id: 'fixed-9' as PcSpellId, name: 'True Polymorph', spend: false },
    ];
    const start = await app.read();
    const lv20 = app.levelTo(start, oldKlass, 20);
    const fixedBuild: PcBuild = {
      ...lv20.build,
      levels: lv20.build.levels!.map(row => {
        const hit = four.find(entry => entry.level === row.level);
        return hit ? { ...row, spells: [ids.get(hit.name)!] } : row;
      }),
      spellSources: [{
        id: 'pact-src' as PcSpellSourceId, classId: ID, origin: { name: 'Warlock', catalogId: oldKlass.id },
        spells: four.map(entry => ({
          id: entry.id, spellId: ids.get(entry.name)!, name: entry.name, level: entry.spellLevel,
          availability: 'alwaysPrepared' as const, withSlot: false,
        })),
      }],
    };
    let sheet = await app.saved(lv20.acquire, { build: fixedBuild });
    for (const entry of four.filter(row => row.spend)) {
      const poolId = sheet.calculated.spells.find(spell => spell.id === entry.id)!.freeUsePoolId!;
      sheet = (await app.command({
        kind: 'cast', sourceId: 'pact-src', spellId: entry.id, payment: { kind: 'freeUse', poolId },
        expected: { build: sheet.revisions.build, play: sheet.revisions.play },
      }).expect(200)).body as PcSheet;
    }

    // Re-import new catalog, then run Update and a second Update.
    await app.load(records);
    const first = (await app.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: sheet.revisions.build } }).expect(200)).body as PcSheet;
    expect(first.refreshIssues).toBeUndefined();
    const checkFour = (of: PcSheet) => {
      for (const entry of four) {
        const row = of.calculated.spells.find(spell => spell.id === entry.id)!;
        expect(row).toMatchObject({ name: entry.name, eligible: true, prepared: true, withSlot: false });
        expect(row.binding).toMatchObject({ kind: 'limited', per: 'group', bucketId: `mystic-arcanum-${entry.spellLevel}`, withSlot: false });
        expect(of.calculated.pools.find(pool => pool.id === row.freeUsePoolId)).toMatchObject({
          label: entry.name, current: entry.spend ? 0 : 1, capacity: 1,
        });
      }
      expect(of.build.classes[0].origin.choices?.filter(choice => choice.key.startsWith('mystic-arcanum-')).map(choice => choice.key).sort())
        .toEqual(['mystic-arcanum-6', 'mystic-arcanum-7', 'mystic-arcanum-8', 'mystic-arcanum-9']);
    };
    checkFour(first);

    const second = (await app.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: first.revisions.build } }).expect(200)).body as PcSheet;
    expect(second.refreshIssues).toBeUndefined();
    checkFour(second);
  });
});
