import { reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import type { PaladinAction } from 'shared/DTO/pcSheets/paladin.js';
import type { EncounterHistory } from 'shared/DTO/encounterHistory.js';
import { pcBuildOrigin, pcBuildOrigins } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { paladinOf } from 'shared/domain/encounters/dnd5e/pcPaladin/traits.js';
import { devoutOptions } from 'shared/domain/encounters/dnd5e/pcPaladin/devout.js';
import { dnd5ePool, withTransaction } from 'src/db.js';
import { storePcBuild } from 'src/api/pcSheets/pcSheetModel.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { itemSources } from '../../fixtures/5eToolsItems.js';
import { buildSpellClassLookup, buildSpellListLookup, parse5eToolsSpells } from 'src/imports/5etools/convert/spell-converter.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { asToken } from '../../support/http.js';
import { scriptedEncounterClient } from '../../support/scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

const CLIENT = '../../../../client/src/pages/Compendium/components/pcSheet';
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/ChoiceChooser.js', () => ({ ChoiceChooser: () => null }));
vi.mock('../../../../client/src/pages/Compendium/components/pcSheet/features/choosers/OptionChooser.js', () => ({ PendingOptionTag: () => null }));
type PreviewAcquire = (base: Pick<PcSheet, 'build' | 'entity'> & { previous: PcBuild }, items: object[], answers: object,
  catalog: { options: ReadonlyMap<number, PcCatalogOptionDetail>; failed: ReadonlySet<number> }) => {
    requests: PcAcquireRequest[]; nodes: { id: string; option: PcCatalogOptionDetail }[];
  };

const pinned = (file: string): unknown => JSON.parse(readFileSync(join(pinnedData, file), 'utf8'));

async function learnable(...names: string[]) {
  const lookup = pinned('generated/gendata-spell-source-lookup.json');
  const spells = parse5eToolsSpells(pinned('spells/spells-xphb.json')).filter(row => names.includes(String(row.name)));
  const summary = await import5eToolsSpells(spells, { classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup) });
  expect(summary.inserted).toBe(names.length);
  return (name: string) => summary.results.find(result => result.name === name)!.spellId!;
}

// Save the actual Build preview from a pinned printing. The two spell rows are separate, as on a server import.
async function world(throughLevel: number, oath = 'Devotion|XPHB', training = false) {
  const ebon = oath === 'Ebon Blade|WoW';
  const file = ebon ? pinnedClasses(['paladin', 'XPHB', 'Devotion|XPHB'], ['deathknight', 'WoW', oath])
    : oath === 'Oathbreaker|DMG'
    ? pinnedClasses(['paladin', 'XPHB', oath, 'Devotion|XPHB', 'Ancients|XPHB', 'Devotion|PHB'], ['paladin', 'PHB', oath, 'Devotion|PHB'])
    : /\|(DMG|XGE|TCE|SCAG)$/.test(oath)
    ? pinnedClasses(['paladin', 'XPHB', oath], ['paladin', 'PHB', oath]) : pinnedClasses(['paladin', 'XPHB', oath]);
  const records = { classFile: file, throughLevel };
  const made = await pinnedWorld({ ...records, ...(training ? {
    feats: (pinned('feats.json') as { feat: { name: string }[] }).feat.filter(feat =>
      ['Blessed Warrior', 'Arcane Warrior', 'Great Weapon Fighting', 'Interception', 'Protection'].includes(feat.name)),
    baseItems: (pinned('items-base.json') as { baseitem: object[] }).baseitem,
  } : {}) });
  await made.createSpell('Divine Smite', false, 1, false, 'XPHB', ['Paladin'], 'bonus action');
  await made.createSpell('Find Steed', false, 2, false, 'XPHB', ['Paladin']);
  if (ebon) {
    const lookup = pinned('generated/gendata-spell-source-lookup.json');
    const names = ['Rune Strike', 'Death Grip', 'Death and Decay', 'Vampiric Blood', 'Spiritual Weapon', 'Chains of Ice',
      'Frostscythe', 'Scourge Strike', 'Ray of Enfeeblement', 'Cure Wounds', 'Bless'];
    if (throughLevel > 5) names.push('Summon Undead', 'Freedom of Movement', 'Circle of Power', 'Leeching Strike',
      "Evard's Black Tentacles", 'Bonestorm', 'Remorseless Winter', 'Ice Storm', 'Cone of Cold', 'Bestow Curse', 'Blight', 'Contagion');
    const spells = ['spells/spells-wow.json', 'spells/spells-xphb.json'].flatMap(path =>
      parse5eToolsSpells(pinned(path)).filter(row => names.includes(String(row.name))));
    const summary = await import5eToolsSpells(spells, { classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup) });
    if (summary.inserted !== names.length) throw new Error("Incomplete pinned Ebon Blade spell list.");
  }
  const { previewAcquire } = await import(/* @vite-ignore */ `${CLIENT}/features/acquireDraft.js`) as { previewAcquire: PreviewAcquire };
  const details = await made.previewOptions();
  const options = new Map(details.map(entry => [entry.id, entry]));
  const main = details.find(entry => entry.kind === 'class' && entry.metadata.paladin === (ebon ? 'deathKnight' : 'paladin'))!;
  const subclass = details.find(entry => entry.kind === 'subclass' && (ebon ? entry.metadata.paladin === 'ebon' : entry.metadata.paladin))!;
  const oathDraft = (sheet: PcSheet, level: number, replacement?: PcCatalogOptionDetail, alignment = sheet.build.story.alignment) => {
    if (level > throughLevel) throw new Error(`Missing class features above level ${throughLevel}.`);
    const held = sheet.build.classes[0];
    const planned = held?.subclass ? resolveChangePlan(sheet, { kind: 'subclass', classId: ID,
      ...(replacement && { to: pcBuildOrigin(replacement) }) }, options) : undefined;
    const base = planned?.build ?? sheet.build;
    const entry = base.classes[0] ?? { id: ID, origin: pcBuildOrigin(main), hitDie: 10 as const };
    const build: PcBuild = { ...base, startingClassId: ID, story: { ...base.story, alignment },
      classes: [{ ...entry, level, ...(replacement && { subclass: pcBuildOrigin(replacement) }) }],
      levels: Array.from({ length: level }, (_, i) => base.levels?.[i] ?? { level: i + 1, classId: ID, spells: [] }) };
    const items = [...(!held || held.level < level ? [main] : []), ...replacement ? [replacement] : []]
      .map(entry => ({ optionId: entry.id, classId: ID, classLevel: level }));
    const { requests } = previewAcquire({ build, previous: sheet.build, entity: sheet.entity }, items, { ticks: {}, choices: {} },
      { options, failed: new Set() });
    return { expectedRevision: sheet.revisions.build, build, ...(planned && { entity: planned.entity }), acquire: requests };
  };
  const levelTo = async (level: number, picks: PcSpell[] = [], cantrips?: { label: string; spellId: number }[], rule = 'blessed') => {
    if (level > throughLevel) throw new Error(`Missing class features above level ${throughLevel}.`);
    const sheet = await made.read();
    const entry = sheet.build.classes[0] ?? { id: ID, origin: pcBuildOrigin(main), hitDie: main.metadata.hitDie?.faces ?? 8 as const };
    const build: PcBuild = { ...sheet.build, startingClassId: ID,
      classes: [{ ...entry, level, ...(level >= 3 ? { subclass: entry.subclass ?? pcBuildOrigin(subclass) } : {}) }],
      levels: Array.from({ length: level }, (_, i) => sheet.build.levels?.[i] ?? {
        level: i + 1, classId: ID, spells: i + 1 === level ? picks.map(pick => pick.spellId!) : [],
      }) };
    if (picks.length) {
      const source = build.spellSources.find(row => row.classId === ID && !row.featureId);
      if (source) build.spellSources = build.spellSources.map(row => row === source ? { ...row, spells: [...row.spells, ...picks] } : row);
      else build.spellSources = [...build.spellSources,
        { id: 'paladin-list' as PcSpellSourceId, classId: ID, origin: pcBuildOrigin(main), spells: picks }];
    }
    const items = (level >= 3 ? [main, subclass] : [main]).map(option => ({ optionId: option.id, classId: ID, classLevel: level }));
    const answers = { ticks: {}, choices: {} as Record<string, object> };
    const preview = () => previewAcquire({ build, previous: sheet.build, entity: sheet.entity }, items, answers, { options, failed: new Set() });
    if (training && !sheet.build.classes.length) {
      const first = preview().nodes.find(node => node.option.id === main.id)!;
      const selected = ['Longsword', 'Javelin'].map(label => ({ key: `weapon:${label.toLowerCase()}`, label }));
      answers.choices[first.id] = { 'weapon-mastery-1': { dirty: true, picks: selected } };
    }
    if (cantrips) {
      const style = details.find(row => row.metadata.paladin === rule)!;
      const first = preview().nodes.find(node => node.option.id === main.id)!;
      answers.choices[first.id] = { ...answers.choices[first.id], 'featProgression-1-2': {
        dirty: true, picks: [{ key: `new-${style.id}`, label: style.name, catalogId: style.id }],
      } };
      const feat = preview().nodes.find(node => node.option.id === style.id)!;
      if (cantrips.length) answers.choices[feat.id] = {
        ...(rule === 'arcane' ? { 'spellcasting-ability': { dirty: true, picks: [{ key: 'wis', label: 'Wisdom' }] } } : {}),
        [style.choices.find(choice => choice.kind === 'spell')!.key]: {
          dirty: true, picks: cantrips.map(pick => ({ ...pick, key: `new-spell-${pick.spellId}` })),
        },
      };
    }
    const { requests } = preview();
    return made.saved(requests, { build });
  };
  const act = async (sheet: PcSheet, action: PaladinAction, status = 200) => {
    const result = await made.command({ kind: 'paladin', action, expected: sheet.revisions });
    if (result.status !== status) throw new Error(`${result.status} ${JSON.stringify(result.body).slice(0, 500)}`);
    return made.read();
  };
  const change = async (sheet: PcSheet, body: object) => {
    const result = await made.command({ ...body, expected: sheet.revisions });
    if (result.status !== 200) throw new Error(`${result.status} ${JSON.stringify(result.body).slice(0, 500)}`);
    return made.read();
  };
  return { ...made, levelTo, details, main, subclass, act, change, oathDraft, records };
}

const remaining = (sheet: PcSheet, key: string) =>
  sheet.calculated.pools.find(pool => pool.id === sheet.build.pools.find(row => row.resourceKey === key)?.id)?.current;
const rest = (kind: 'long' | 'short') => ({ kind: 'rest', rest: { kind, completed: true } });
const picked = (name: string, spellId: number, id = name): PcSpell =>
  ({ id: id.toLowerCase().replaceAll(' ', '-') as PcSpellId, name, source: 'XPHB', spellId, level: 1, availability: 'preparable' });
const prepare = (sheet: PcSheet, id: string, prepared = true) => ({
  kind: 'setPrepared', sourceId: sheet.calculated.spells.find(row => row.id === id)!.sourceId, spellId: id, prepared,
});

async function addWizard(made: Awaited<ReturnType<typeof world>>, sheet: PcSheet, detect: number, shield?: number) {
  await made.load({ throughLevel: 1, classFile: pinnedClasses(['wizard', 'XPHB']) });
  const wizard = await made.option('class', 'Wizard');
  const classId = 'wizard' as PcClassId;
  const build: PcBuild = { ...sheet.build, classes: [...sheet.build.classes,
    { id: classId, level: 1, origin: pcBuildOrigin(wizard), hitDie: 6 }],
    levels: [...sheet.build.levels ?? [], { level: sheet.build.classes[0].level + 1, classId, spells: shield ? [detect, shield] : [detect] }],
    spellSources: [...sheet.build.spellSources, {
      id: 'wizard-book' as PcSpellSourceId, classId, origin: pcBuildOrigin(wizard),
      spells: [{ ...picked('Detect Magic', detect, 'wizard-detect'), inSpellbook: true },
        ...(shield ? [{ ...picked('Shield', shield, 'wizard-shield'), inSpellbook: true }] : [])],
    }],
  };
  const { lines } = resolveAcquirePlan(wizard, { build, entity: sheet.entity, classId, characterLevel: sheet.build.classes[0].level + 1 });
  const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
  return made.saved([{ optionId: wizard.id, classId, classLevel: 1, keys }], { build });
}

async function carryDevout(made: Awaited<ReturnType<typeof world>>) {
  const name = '+2 Amulet of the Devout';
  const items = (pinned('items.json') as { item: Record<string, unknown>[] }).item.filter(row => row.name === name);
  const result = await import5eToolsItems(buildItemImportPlan(itemSources({ items, groups: [], bases: [], variants: [] })), { revision: 'pinned' });
  expect(result.inserted).toBe(1);
  const itemId = result.results[0].itemId!;
  const row = { name, itemId, quantity: 1 };
  await made.replaceInventory([{ ...row, equipped: true }]);
  const pc = await made.read();
  expect(devoutOptions(pc)).toEqual([]);
  const rowId = pc.inventory.items[0].rowId;
  const attuned = await made.change(pc, { kind: 'attune', rowId, completedRest: true, prerequisiteMet: true });
  expect(devoutOptions(attuned)).toMatchObject([{ capacity: 1, current: 1 }]);
  const wear = async (equipped: boolean) => {
    await made.replaceInventory([{ ...row, rowId, equipped }]);
    return made.read();
  };
  const hide = (hidden: boolean) => asToken(made.http.put(`/api/dnd5e/items/${itemId}/visibility`), made.gm.token)
    .send({ scope: 'library', hidden }).expect(200);
  return { attuned, wear, hide, rowId, devout: devoutOptions(attuned)[0].id };
}

describe.skipIf(!existsSync(join(pinnedData, 'class/class-paladin.json')))('2024 Paladin', () => {
  test('a former Paladin’s pending trial survives taking and advancing a Death Knight without displacing the fixed oath', async () => {
    const made = await world(4, 'Ebon Blade|WoW');
    const blank = await made.read();
    const devotion = made.details.find(row => row.metadata.paladin === 'devotion')!;
    const history = { classId: ID, trial: devotion.id, deity: 'Tyr' };
    await withTransaction(dnd5ePool, db => storePcBuild(db, made.id, { ...blank.build, paladinAtonement: history }, blank.revisions.build + 1));
    const afterRemoval = await made.read();
    await made.save(made.oathDraft(afterRemoval, 3, devotion)).expect(400);
    await made.save(made.oathDraft(afterRemoval, 3, made.subclass)).expect(200);
    expect((await made.unchanged()).after.build.paladinAtonement).toEqual(history);
    const advanced = await made.levelTo(4);
    expect(advanced.build.classes[0].subclass?.catalogId).toBe(made.subclass.id);
    expect(advanced.build.paladinAtonement).toEqual(history);
  });

  test.each([1, 3])('the Death Knight starts at %i with a fixed oath and earns the revised and replacement links at their levels', async start => {
    const made = await world(20, 'Ebon Blade|WoW');
    const blank = await made.read();
    await made.save(made.oathDraft(blank, start)).expect(400);
    const request = made.oathDraft(blank, start, made.subclass);
    if (start === 1) await made.save(request).expect(400);
    expect((await made.read()).revisions).toEqual(blank.revisions);
    const response = await made.save({ ...request, ...(start === 1 && { paladinOath: { kind: 'earlyHero', approved: true } }) });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body).slice(0, 500));
    const initial = (await made.unchanged()).after;
    expect(initial.build.classes[0].subclass?.catalogId).toBe(made.subclass.id);
    expect(initial.calculated.creatureType).toBe('undead');
    const initialPower = paladinOf(initial.build);
    expect(initialPower?.traits.coil).toBeDefined();
    expect(!!initialPower?.traits.runeforging).toBe(start === 3);
    expect(initial.build.pools.some(pool => pool.resourceKey === 'lay-on-hands')).toBe(false);
    const gear = { kind: 'startingGear', choices: { firstClass: {
      optionId: made.main.id, revision: made.main.revision, choice: 'gold', answers: [],
    } } };
    await made.command({ ...gear, expected: initial.revisions }).expect(start === 1 ? 200 : 409);
    const equipped = await made.read();
    expect(equipped.play.startingGear?.firstClass).toBe(start === 1 ? 'gold' : undefined);
    expect(equipped.play.coins.gp).toBe(start === 1 ? 150 : initial.play.coins.gp);
    await made.command({ ...gear, expected: equipped.revisions }).expect(409);
    await made.save(made.oathDraft(equipped, start)).expect(400);
    const third = start === 1 ? await made.levelTo(3) : initial;
    const spells = (pc: PcSheet) => pc.calculated.spells.filter(row => row.prepared).map(row => row.name.toLowerCase()).sort();
    expect(spells(third)).toEqual(['death grip', 'rune strike']);
    const lower = await made.undo(3, made.details);
    expect(lower.build.classes[0].subclass?.catalogId).toBe(made.subclass.id);
    expect(paladinOf(lower.build)?.traits.runeforging).toBeUndefined();
    expect(spells(lower)).toEqual(['rune strike']);
    const restored = await made.levelTo(3);
    const ready = await made.change(restored, rest('long'));
    const frost = { kind: 'inscribe', weapon: 'weapon:longsword', rune: 'Frost' } satisfies PaladinAction;
    const inscribed = await made.act(ready, frost);
    expect(spells(inscribed)).toEqual(['chains of ice', 'death grip', 'rune strike']);
    await made.act(inscribed, { ...frost, rune: 'Unholy' }, 409);
    const fourth = await made.levelTo(4);
    const changed = await made.act(fourth, { ...frost, rune: 'Unholy' });
    expect(spells(changed)).toEqual(['death grip', 'rune strike', 'scourge strike']);
    expect(spells(await made.undo(4, made.details))).toEqual(spells(inscribed));
    const twenty = await made.levelTo(20);
    const features = paladinOf(twenty.build)!.traits;
    for (const key of ['hands', 'smite', 'radiant', 'restoring'] as const) expect(features[key]).toBeUndefined();
    for (const key of ['casting', 'steed', 'protection', 'runicSmite', 'runicStrikes', 'improvedCoil', 'runicPower', 'deathly', 'runicMastery', 'horsemen'] as const) {
      expect({ key, granted: !!features[key] }).toEqual({ key, granted: true });
    }
    expect(spells(twenty)).toEqual(['chains of ice', 'circle of power', 'cone of cold', 'death and decay', 'death grip', 'find steed',
      'freedom of movement', 'frostscythe', 'ice storm', 'remorseless winter', 'rune strike', 'summon undead']);
    const saved = (await made.unchanged()).after;
    expect(spells(saved)).toEqual(spells(twenty));
    // The printed limit and the reviewed slot recovery belong to one use.
    const key = 'aspect-of-the-horsemen';
    expect(saved.build.pools.filter(pool => pool.label === 'Aspect of the Horsemen').map(pool => pool.resourceKey)).toEqual([key]);
  }, 40_000);

  test('new oaths check actual Paladin level and printing. A new Oathbreaker needs approval and an exact evil alignment, Undo stays a correction', async () => {
    const made = await world(3, 'Oathbreaker|DMG');
    const blank = await made.read();
    const broken = made.details.find(row => row.metadata.paladin === 'oathbreaker')!;
    const older = made.details.find(row => row.metadata.paladin === 'supersededOath')!;
    const fall = { kind: 'fall', approved: true };
    const draft = (alignment: string, level = 3) => ({ ...made.oathDraft(blank, level, broken, alignment), paladinOath: fall });
    await made.save(made.oathDraft(blank, 3, older)).expect(400);
    await made.save(made.oathDraft(blank, 3, broken, 'Neutral Evil')).expect(400);
    await made.save(draft('Neutral Evil', 2)).expect(400);
    for (const value of ['', 'Lawful Good', 'not evil', 'Neutral Evil only in combat', 'will never become CE']) {
      const response = await made.save(draft(value)).expect(400);
      expect(response.body.details).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/evil alignment/) }));
    }
    const valid = draft('Lawful Evil');
    await made.save({ ...valid, entity: { alignment: 'Chaotic Good' } }).expect(400);
    expect((await made.read()).revisions).toEqual(blank.revisions);
    await made.save(valid).expect(200);
    const held = (await made.unchanged()).after;
    expect(paladinOf(held.build)?.traits.control).toBeDefined();
    expect(held.entity.alignment).toBe('Lawful Evil');
    const lower = await made.undo(3, made.details);
    expect(lower.build.classes[0].subclass).toBeUndefined();
    expect(lower.build.paladinAtonement).toBeUndefined();
    const again = made.oathDraft(lower, 3, broken, 'NE');
    await made.save(again).expect(400);
    await made.save({ ...again, paladinOath: fall }).expect(200);
    const devotion = made.details.find(row => row.kind === 'subclass' && row.metadata.paladin === 'devotion')!;
    const fix = made.oathDraft(await made.read(), 3, devotion);
    await made.save(fix).expect(400);
    await made.save({ ...fix, paladinOath: { kind: 'correct', mistaken: true } }).expect(200);
    const corrected = await made.read();
    expect(paladinOf(corrected.build)?.oath).toBe('devotion');
    expect(corrected.build.paladinAtonement).toBeUndefined();
  }, 20_000);

  test('a fall replaces just the old oath. Atonement removes its grants until the agreed trial is completed and a second fall cannot atone', async () => {
    const made = await world(7, 'Oathbreaker|DMG');
    for (const [name, book] of [['Shield of Faith', 'XPHB'], ['Hellish Rebuke', 'PHB'], ['Inflict Wounds', 'PHB']]) {
      await made.createSpell(name, false, 1, false, book, ['Paladin']);
    }
    const broken = made.details.find(row => row.metadata.paladin === 'oathbreaker')!;
    const devotion = made.details.find(row => row.kind === 'subclass' && row.metadata.paladin === 'devotion')!;
    const spells = (sheet: PcSheet) => sheet.calculated.spells.filter(row => row.prepared).map(row => row.name);
    const fall = { kind: 'fall', approved: true };
    const original = await made.read();
    await made.save(made.oathDraft(original, 7, devotion, 'Lawful Good')).expect(200);
    const good = await made.read();
    expect(spells(good)).toContain('Shield of Faith');
    const first = { ...made.oathDraft(good, 7, broken, 'Chaotic Evil'), paladinOath: fall };
    await made.save(first, made.owner.token).expect(200);
    const fallen = await made.read();
    expect(spells(fallen)).toEqual(expect.arrayContaining(['Hellish Rebuke', 'Divine Smite', 'Find Steed']));
    expect(spells(fallen)).not.toContain('Shield of Faith');
    expect(fallen.build.features.map(row => row.name)).not.toContain('Sacred Weapon');
    expect(paladinOf(fallen.build)?.traits.hate).toBeDefined();
    const atone = { kind: 'atone', approved: true, demonstrated: true, deity: 'Tyr', replacement: devotion.id };
    await made.save({ ...made.oathDraft(fallen, 7), paladinOath: atone }).expect(400);
    await made.save({ ...made.oathDraft(fallen, 7, devotion, 'Neutral Good'), paladinOath: atone }).expect(400);
    const start = { ...made.oathDraft(fallen, 7, undefined, 'Neutral Good'), paladinOath: atone };
    await made.save({ ...start, paladinOath: { ...atone, replacement: broken.id } }).expect(400);
    await made.save(start, made.owner.token).expect(200);
    const pending = await made.read();
    expect(pending.build.paladinAtonement).toEqual({ classId: ID, trial: devotion.id, deity: 'Tyr' });
    expect(pending.build.classes[0].subclass).toBeUndefined();
    expect(pending.build.features.map(row => row.name)).not.toContain('Aura of Hate');
    expect(spells(pending).sort()).toEqual(['Divine Smite', 'Find Steed']);
    expect(paladinOf(pending.build)?.traits.protection).toBeDefined();
    const grant = made.oathDraft(pending, 7, devotion);
    await made.save(grant).expect(400);
    const trial = { kind: 'trial', completed: true };
    await made.save({ ...made.oathDraft(pending, 7, broken, 'Neutral Evil'), paladinOath: trial }).expect(400);
    await made.save({ ...grant, paladinOath: trial }, made.owner.token).expect(200);
    const restored = await made.read();
    expect(restored.build.paladinAtonement).toEqual({ classId: ID, deity: 'Tyr' });
    expect(paladinOf(restored.build)?.traits.devotionAura).toBeDefined();
    expect(spells(restored)).toContain('Shield of Faith');
    await made.save({ ...made.oathDraft(restored, 7, broken, 'LE'), paladinOath: fall }).expect(200);
    const twice = await made.read();
    const forged = made.oathDraft(twice, 7, undefined, 'Lawful Good');
    delete forged.build.paladinAtonement;
    const refusal = await made.save({ ...forged, paladinOath: atone }).expect(400);
    expect(JSON.stringify(refusal.body)).toMatch(/second fall/);
    expect((await made.read()).revisions).toEqual(twice.revisions);
    await made.save({ expectedRevision: twice.revisions.build, build: original.build }).expect(200);
    const empty = await made.read();
    expect(empty.build.classes).toEqual([]);
    expect(empty.build.paladinAtonement).toEqual(restored.build.paladinAtonement);
    await made.save({ ...made.oathDraft(empty, 7, broken, 'LE'), paladinOath: fall }).expect(200);
    await made.save({ ...made.oathDraft(await made.read(), 7, undefined, 'Lawful Good'), paladinOath: atone }).expect(400);
  }, 25_000);

  test('a trial entered by mistake requires a confirmed correction back to an evil Oathbreaker', async () => {
    const made = await world(3, 'Oathbreaker|DMG');
    const broken = made.details.find(row => row.metadata.paladin === 'oathbreaker')!;
    const devotion = made.details.find(row => row.kind === 'subclass' && row.metadata.paladin === 'devotion')!;
    const fall = { kind: 'fall', approved: true };
    await made.save({ ...made.oathDraft(await made.read(), 3, broken, 'Neutral Evil'), paladinOath: fall }).expect(200);
    const atone = { kind: 'atone', approved: true, demonstrated: true, deity: 'Tyr', replacement: devotion.id };
    await made.save({ ...made.oathDraft(await made.read(), 3, undefined, 'Lawful Good'), paladinOath: atone }).expect(200);
    const pending = await made.read();
    const cancel = { kind: 'cancelTrial', approved: true, mistaken: true };
    await made.save({ ...made.oathDraft(pending, 3, broken), paladinOath: cancel }).expect(400);
    await made.save({ ...made.oathDraft(pending, 3, devotion, 'LE'), paladinOath: cancel }).expect(400);
    const restore = made.oathDraft(pending, 3, broken, 'LE');
    await made.save({ ...restore, paladinOath: fall }).expect(400);
    await made.save({ ...restore, paladinOath: cancel }, made.owner.token).expect(200);
    const corrected = await made.read();
    expect(paladinOf(corrected.build)?.oath).toBe('oathbreaker');
    expect(corrected.build.paladinAtonement).toBeUndefined();
    await made.save({ ...made.oathDraft(corrected, 3, undefined, 'Lawful Good'), paladinOath: atone }).expect(200);
  });

  test('hidden and deleted trial oaths stay private. Leveling keeps the trial pending and an approved replacement earns nothing early', async () => {
    const made = await world(8, 'Oathbreaker|DMG');
    const broken = made.details.find(row => row.metadata.paladin === 'oathbreaker')!;
    const devotion = made.details.find(row => row.kind === 'subclass' && row.metadata.paladin === 'devotion')!;
    const ancients = made.details.find(row => row.kind === 'subclass' && row.metadata.paladin === 'ancients')!;
    const owner = made.owner.token;
    await made.save({ ...made.oathDraft(await made.read(), 7, broken, 'Lawful Evil'), paladinOath: { kind: 'fall', approved: true } }).expect(200);
    await made.save({ ...made.oathDraft(await made.read(), 7, undefined, 'Neutral Good'),
      paladinOath: { kind: 'atone', approved: true, demonstrated: true, deity: 'Tyr', replacement: devotion.id } }, owner).expect(200);
    await made.hide(devotion.id);
    const hidden = await made.read();
    expect(hidden.build.paladinAtonement).toEqual({ classId: ID, deity: 'Tyr', trial: 'unavailable' });
    expect(hidden.featureCatalog?.[devotion.id]).toBeUndefined();
    expect(JSON.stringify(hidden)).not.toContain(devotion.name);
    await made.save(made.oathDraft(hidden, 8)).expect(200);
    expect((await made.read(made.gm.token)).build.paladinAtonement?.trial).toBe(devotion.id);
    await made.remove(devotion.id).expect(204);
    const pending = (await made.unchanged()).after;
    expect(pending.build.classes[0].level).toBe(8);
    expect(pending.build.paladinAtonement?.trial).toBe('unavailable');
    const retarget = { kind: 'replaceTrial', replacement: ancients.id, approved: true };
    const trial = { kind: 'trial', completed: true };
    const grant = made.oathDraft(pending, 8, ancients);
    await made.save({ ...grant, paladinOath: trial }, owner).expect(400);
    await made.save({ ...grant, paladinOath: retarget }, owner).expect(400);
    const replace = made.oathDraft(pending, 8);
    await made.save({ ...replace, paladinOath: { ...retarget, replacement: broken.id } }, owner).expect(400);
    await made.save({ ...replace, paladinOath: retarget }, owner).expect(200);
    const agreed = await made.read();
    expect(agreed.build.paladinAtonement?.trial).toBe(ancients.id);
    expect(agreed.build.classes[0].subclass).toBeUndefined();
    expect(paladinOf(agreed.build)?.oath).toBeUndefined();
    await made.save({ ...made.oathDraft(agreed, 8, ancients), paladinOath: trial }, owner).expect(200);
    expect(paladinOf((await made.read()).build)?.oath).toBe('ancients');
  }, 25_000);

  test('a pre-update Paladin must meet the same requirements for a new Oathbreaker before and after accepting the class Update', async () => {
    const made = await world(3, 'Oathbreaker|DMG');
    const broken = made.details.find(row => row.metadata.paladin === 'oathbreaker')!;
    const metadata = { ...made.main.metadata };
    delete metadata.paladin;
    const { records } = made;
    await made.load(records, { 'class:paladin|xphb': { metadata } });
    await made.save(made.oathDraft(await made.read(), 3, undefined, 'Neutral Evil')).expect(200);
    const old = await made.read();
    expect(paladinOf(old.build)).toBeUndefined();
    await made.load(records);
    const before = await made.read();
    expect(before.catalogStates?.[`class:${ID}`]).toBe('changed');
    const missing = await made.save(made.oathDraft(before, 3, broken), made.owner.token).expect(400);
    expect(JSON.stringify(missing.body)).toMatch(/DM approved/);
    await made.command({ kind: 'refreshOrigin', originRef: `class:${ID}`, expected: { build: before.revisions.build } }, made.owner.token).expect(200);
    const after = await made.read();
    expect(paladinOf(after.build)?.entry.id).toBe(ID);
    expect(paladinOf(after.build)?.oath).toBeUndefined();
    const draft = made.oathDraft(after, 3, broken);
    await made.save(draft, made.owner.token).expect(400);
    await made.save({ ...draft, paladinOath: { kind: 'fall', approved: true } }, made.owner.token).expect(200);
    expect(paladinOf((await made.read()).build)?.oath).toBe('oathbreaker');
  }, 25_000);

  test('updating a held Paladin, oath and individual grants retains earlier costs and the same spell rights through Undo', async () => {
    const made = await world(7);
    const { records } = made;
    const [keys] = await dnd5ePool.execute<(RowDataPacket & { id: number; import_key: string })[]>(
      'SELECT id, import_key FROM dnd5e.pc_catalog_options');
    const importKeys = new Map(keys.map(row => [row.id, row.import_key]));
    const earlier = Object.fromEntries(made.details.filter(row => row.metadata.paladin).map(option => {
      const metadata = { ...option.metadata };
      delete metadata.paladin;
      return [importKeys.get(option.id)!, { metadata }];
    }));
    await made.load(records, earlier);
    const held = await made.levelTo(7);
    expect(paladinOf(held.build)).toBeUndefined();
    const smite = held.calculated.spells.find(row => row.name.toLowerCase() === 'divine smite')!;
    const channel = held.build.pools.find(row => row.resourceKey === 'channel-divinity')!;
    const spent = await made.change(held, { kind: 'spendPool', poolId: channel.id, amount: 1 });
    const cast = await made.change(spent, { kind: 'cast', sourceId: smite.sourceId, spellId: smite.id,
      payment: { kind: 'freeUse', poolId: smite.rights!.poolId } });
    expect(remaining(cast, 'channel-divinity')).toBe(1);
    await made.load(records);
    let current = await made.read();
    const changed = pcBuildOrigins(current.build).map(row => row.ref).filter(ref => current.catalogStates?.[ref] === 'changed');
    expect(changed).toEqual(expect.arrayContaining([`class:${ID}`, `subclass:${ID}`, expect.stringMatching(/^feature:/)]));
    for (const originRef of changed) {
      if (current.catalogStates?.[originRef] === 'changed') current = await made.change(current, { kind: 'refreshOrigin', originRef });
    }
    expect(Object.values(current.catalogStates ?? {})).not.toContain('changed');
    expect(paladinOf(current.build)).toMatchObject({ oath: 'devotion',
      traits: { hands: {}, channel: {}, sacredWeapon: {}, devotionAura: {}, smite: {}, steed: {} } });
    expect(current.calculated.spells.filter(row => row.name.toLowerCase() === 'divine smite')).toMatchObject([
      { id: smite.id, sourceId: smite.sourceId, rights: smite.rights },
    ]);
    const remainingUses = (sheet: PcSheet) => [channel.id, smite.rights!.poolId]
      .map(id => sheet.calculated.pools.find(row => row.id === id)?.current);
    expect(remainingUses(current)).toEqual([1, 0]);
    const lower = await made.undo(7, made.details);
    expect(paladinOf(lower.build)?.traits.devotionAura).toBeUndefined();
    expect(remainingUses(lower)).toEqual([1, 0]);
    const again = await made.levelTo(7);
    expect(paladinOf(again.build)?.traits.devotionAura).toBeDefined();
    expect(remainingUses(again)).toEqual([1, 0]);
    expect(remainingUses(await made.change(again, rest('long')))).toEqual([2, 1]);
  }, 30_000);

  test('the worn attuned Amulet keeps one use until dawn, even when the character puts it away', async () => {
    const made = await world(3);
    const pc = await made.levelTo(3);
    const { attuned, wear, rowId, devout } = await carryDevout(made);
    const smite = (sheet: PcSheet) => sheet.calculated.spells.find(row => row.name.toLowerCase() === 'divine smite')!;
    expect(smite(attuned).attack).toBe(smite(pc).attack! + 2);
    expect(smite(attuned).dc).toBe(smite(pc).dc! + 2);
    expect(devoutOptions(await wear(false))).toEqual([]);
    const used = await made.change(await wear(true), { kind: 'spendPool', poolId: devout, amount: 1 });
    expect(remaining(used, 'channel-divinity')).toBe(2);
    expect(devoutOptions(used)[0].current).toBe(0);
    const night = await made.change(used, rest('long'));
    expect(devoutOptions(night)[0].current).toBe(0);
    await made.change(await wear(false), { kind: 'rest', rest: { kind: 'long', completed: true, dawn: true } });
    const fresh = await wear(true);
    expect(devoutOptions(fresh)[0].current).toBe(1);
    const ended = await made.change(fresh, { kind: 'endAttunement', rowId, completedRest: true });
    expect(devoutOptions(ended)).toEqual([]);
  }, 20_000);

  test('a Long Rest exchanges one ordinary spell and two masteries, with safe retries and independent new level capacity', async () => {
    const made = await world(2, 'Devotion|XPHB', true);
    const id = await learnable('Bless', 'Cure Wounds', 'Command', 'Detect Magic', 'Shield', 'Aid');
    const first = await made.levelTo(1, [picked('Bless', id('Bless')), picked('Cure Wounds', id('Cure Wounds'))]);
    const one = await made.change(first, prepare(first, 'bless'));
    const full = await made.change(one, prepare(one, 'cure-wounds'));
    const exchange = { kind: 'prepare', outgoing: 'bless' as PcSpellId, spellId: id('Command') } satisfies PaladinAction;
    const mastery = { kind: 'mastery', weapons: ['weapon:longsword', 'weapon:dagger'] } satisfies PaladinAction;
    await made.act(full, exchange, 409);
    await made.act(full, mastery, 409);
    const ready = await made.change(full, rest('long'));
    const unprepare = { ...prepare(ready, 'bless', false), expected: ready.revisions };
    await made.command(unprepare).expect(409);
    await made.act(ready, { ...exchange, spellId: id('Shield') }, 409);
    await made.act(ready, { ...exchange, spellId: id('Aid') }, 409);
    const visibility = (hidden: boolean) =>
      asToken(made.http.put(`/api/dnd5e/spells/${id('Command')}/visibility?campaignId=${made.campaign.id}`), made.gm.token)
        .send({ scope: 'campaign', hidden }).expect(200);
    await visibility(true);
    await made.act(ready, exchange, 409);
    await visibility(false);
    const typed = await made.createSpell('Typed');
    await made.onList(typed, made.main.id);
    await made.act(ready, { ...exchange, spellId: typed }, 409);
    await made.act(ready, { ...mastery, weapons: ['weapon:dagger', 'weapon:dagger'] }, 409);
    const changed = await made.act(ready, exchange);
    expect(changed.calculated.spells.filter(row => row.prepared).map(row => row.name).sort()).toEqual(['Command', 'Cure Wounds']);
    expect(changed.play.paladin?.rest).toEqual({ level: 1, prepare: false, mastery: true });
    await made.act(ready, exchange, 409);
    await made.act(changed, { ...exchange, outgoing: 'cure-wounds' as PcSpellId, spellId: id('Detect Magic') }, 409);
    const short = await made.change(changed, rest('short'));
    const trained = await made.act(short, mastery);
    const weapons = (pc: PcSheet) => pc.build.classes[0].origin.choices?.find(row => row.key === 'weapon-mastery-1')?.selections.map(row => row.label);
    expect(weapons(trained)).toEqual(['Longsword', 'Dagger']);
    await made.act(trained, { ...mastery, weapons: ['weapon:club', 'weapon:dagger'] }, 409);
    const two = await made.levelTo(2, [picked('Detect Magic', id('Detect Magic'))]);
    const second = await made.change(two, prepare(two, 'detect-magic'));
    expect(second.calculated.spellPreparation[0]).toMatchObject({ count: 3, limit: 3 });
    expect(weapons(second)).toEqual(['Longsword', 'Dagger']);
    const lowered = await made.undo(2, made.details);
    expect(lowered.calculated.spells.find(row => row.id === 'bless')).toMatchObject({ prepared: false });
    expect(lowered.calculated.spells.find(row => row.id === 'detect-magic')).toBeUndefined();
    await made.change(lowered, rest('long'));
    const again = await made.levelTo(2);
    const reused = await made.change(again, prepare(again, 'bless'));
    expect(reused.play.paladin?.rest?.prepare).toBe(true);
    expect(reused.calculated.spells.filter(row => row.spellId === id('Bless'))).toHaveLength(1);
    const smite = reused.calculated.spells.find(row => row.name.toLowerCase() === 'divine smite')!;
    await made.act(reused, { ...exchange, outgoing: smite.id, spellId: id('Detect Magic') }, 409);
    const result = await made.act(reused, { ...exchange, spellId: id('Detect Magic') });
    expect(result.calculated.spells.find(row => row.id === smite.id)?.prepared).toBe(true);
    expect((await made.unchanged()).after.play).toEqual(result.play);
  }, 20_000);

  test('one level save reuses the exchanged-out spell, rejects stale choices and survives a lost reply and Undo', async () => {
    const made = await world(2);
    const id = await learnable('Bless', 'Cure Wounds', 'Command');
    const first = await made.levelTo(1, [picked('Bless', id('Bless')), picked('Cure Wounds', id('Cure Wounds'))]);
    const one = await made.change(first, prepare(first, 'bless'));
    const ready = await made.change(await made.change(one, prepare(one, 'cure-wounds')), rest('long'));
    const swapped = await made.act(ready, { kind: 'prepare', outgoing: 'bless' as PcSpellId, spellId: id('Command') });
    const levelPreparation = { classId: ID, spellIds: [id('Bless')], expectedPlay: swapped.revisions.play };
    const ask = { ...made.oathDraft(swapped, 2), levelPreparation };
    await made.save({ ...ask, levelPreparation: { ...levelPreparation, expectedPlay: ready.revisions.play } }).expect(409);
    expect((await made.read()).revisions).toEqual(swapped.revisions);
    await made.save(ask).expect(200); // The client never saw this reply.
    await made.save(ask).expect(409);
    const saved = await made.read();
    const blessings = (sheet: PcSheet) => sheet.calculated.spells.filter(row => row.spellId === id('Bless'));
    expect(saved.build.levels?.at(-1)).toMatchObject({ level: 2, spells: [] });
    expect(blessings(saved)).toEqual([expect.objectContaining({ id: 'bless', prepared: true })]);
    expect(saved.calculated.spellPreparation[0]).toMatchObject({ count: 3, limit: 3 });
    const undone = await made.undo(2, made.details);
    expect(blessings(undone)).toEqual([expect.objectContaining({ id: 'bless', prepared: false })]);
    expect(undone.play.preparedSpellIds).toEqual(swapped.play.preparedSpellIds);
    expect((await made.read()).play).toEqual(undone.play);
  }, 20_000);

  test('Blessed Warrior exchanges only a granted cantrip after a Paladin level and Undo restores that position', async () => {
    const made = await world(3, 'Devotion|XPHB', true);
    const id = await learnable('Light', 'Guidance', 'Sacred Flame', 'Fire Bolt', 'Bless', 'Resistance', 'Detect Magic');
    await made.levelTo(1);
    const two = await made.levelTo(2, [], ['Light', 'Guidance'].map(label => ({ label, spellId: id(label) })));
    const light = two.calculated.spells.find(row => row.spellId === id('Light'))!;
    expect(light).toMatchObject({ ability: 'cha', prepared: true, level: 0 });
    const swap = { kind: 'blessed', outgoing: light.id, spellId: id('Sacred Flame') } satisfies PaladinAction;
    await made.act(two, swap, 409);
    const three = await made.levelTo(3);
    expect(three.play.paladin?.styleLevels?.blessed).toBe(3);
    await made.act(three, { ...swap, spellId: id('Fire Bolt') }, 409);
    await made.act(three, { ...swap, spellId: id('Bless') }, 409);
    await made.act(three, { ...swap, spellId: id('Guidance') }, 409);
    const taken = await made.act(three, swap);
    const spell = (pc: PcSheet) => pc.calculated.spells.find(row => row.id === light.id);
    expect(spell(taken)).toMatchObject({ name: 'Sacred Flame', ability: 'cha', level: 0, prepared: true });
    expect(paladinOf(taken.build)?.traits.blessed?.choices[0].selections.map(pick => pick.label)).toEqual(['Sacred Flame', 'Guidance']);
    expect(taken.play.paladin?.styleUndo).toBeUndefined();
    await made.act(three, swap, 409);
    const rested = await made.change(taken, rest('long'));
    await made.act(rested, { ...swap, spellId: id('Resistance') }, 409);
    expect(spell((await made.unchanged()).after)?.name).toBe('Sacred Flame');
    const undo = await made.undo(3, made.details);
    expect(spell(undo)?.name).toBe('Light');
    const relevel = await made.levelTo(3);
    const newPick = await made.act(relevel, { ...swap, spellId: id('Resistance') });
    expect(spell(newPick)?.name).toBe('Resistance');
    const mixed = await addWizard(made, newPick, id('Detect Magic'));
    expect(mixed.play.paladin?.styleLevels?.blessed).toBeUndefined();
    await made.act(mixed, swap, 409);
  }, 20_000);

  test.each([
    // Corrected on finished level 2 after Play's exchange of Light for Sacred Flame at 3, then what Undo of 3 leaves.
    ['the other place takes the cantrip given up: two different ones stay', 'Guidance', 'Light', ['Light', 'Sacred Flame']],
    ['the exchanged place takes a third: that correction stays', 'Sacred Flame', 'Resistance', ['Guidance', 'Resistance']],
    ['the other place takes a third: the exchange is undone beside it', 'Guidance', 'Resistance', ['Light', 'Resistance']],
  ])('Undo after a finished-level correction, %s', async (_, from, to, left) => {
    const made = await world(3, 'Devotion|XPHB', true);
    const id = await learnable('Light', 'Guidance', 'Sacred Flame', 'Resistance');
    await made.levelTo(1);
    const two = await made.levelTo(2, [], ['Light', 'Guidance'].map(label => ({ label, spellId: id(label) })));
    const light = two.calculated.spells.find(row => row.spellId === id('Light'))!;
    const three = await made.levelTo(3);
    const swapped = await made.act(three, { kind: 'blessed', outgoing: light.id, spellId: id('Sacred Flame') } satisfies PaladinAction);

    const style = made.details.find(row => row.metadata.paladin === 'blessed')!;
    const feature = swapped.build.features.find(row => row.source.catalogId === style.id)!;
    const asked = style.choices.find(row => row.kind === 'spell')!;
    const picks = feature.choices.find(row => row.key === asked.key)!.selections
      .map(pick => pick.spellId === id(from) ? { key: `new-spell-${id(to)}`, label: to, spellId: id(to) } : pick);
    await made.saved([made.asks(swapped, style, [{ key: asked.key, selections: picks }], feature.id)]);

    await made.undo(3, made.details);
    const sheet = await made.read();
    const names = (rows: { name: string }[]) => rows.map(row => row.name).sort();
    expect(names(sheet.build.spellSources.find(row => row.featureId === feature.id)!.spells)).toEqual(left);
    expect(sheet.build.features.find(row => row.id === feature.id)!.choices.find(row => row.key === asked.key)!.selections.map(row => row.label).sort())
      .toEqual(left);
    expect(names(sheet.calculated.spells.filter(row => row.level === 0))).toEqual(left);
  }, 20_000);

  test('Arcane Warrior can replace a Wizard cantrip on a Wizard level, keeping the ability chosen with the style', async () => {
    const made = await world(2, 'Devotion|XPHB', true);
    const id = await learnable('Light', 'Fire Bolt', 'Detect Magic', 'Guidance', 'Mage Hand');
    await made.levelTo(1);
    const names = ['Light', 'Fire Bolt'];
    const two = await made.levelTo(2, [], names.map(label => ({ label, spellId: id(label) })), 'arcane');
    const outgoing = two.calculated.spells.find(row => row.spellId === id('Fire Bolt'))!.id;
    expect(two.play.paladin?.styleLevels).toBeUndefined();
    const mixed = await addWizard(made, two, id('Detect Magic'));
    expect(mixed.play.paladin?.styleLevels).toEqual({ arcane: 3 });
    await made.act(mixed, { kind: 'blessed', outgoing, spellId: id('Guidance') }, 409);
    await made.act(mixed, { kind: 'arcane', outgoing, spellId: id('Guidance') }, 409);
    const swap = await made.act(mixed, { kind: 'arcane', outgoing, spellId: id('Mage Hand') });
    expect(swap.calculated.spells.find(row => row.id === outgoing)).toMatchObject({ ability: 'wis', name: 'Mage Hand' });
    const undo = await made.undo(3, [...made.details, await made.option('class', 'Wizard')]);
    expect(undo.calculated.spells.find(row => row.id === outgoing)).toMatchObject({ ability: 'wis', name: 'Fire Bolt' });
  }, 20_000);

  test('a Paladin and Wizard prepare independent copies of Detect Magic', async () => {
    const made = await world(1, 'Devotion|XPHB', true);
    const id = await learnable('Bless', 'Detect Magic', 'Shield');
    const one = await made.levelTo(1, [picked('Bless', id('Bless'))]);
    const selected = await made.change(one, prepare(one, 'bless'));
    const mixed = await addWizard(made, selected, id('Detect Magic'), id('Shield'));
    const wizard = await made.change(mixed, prepare(mixed, 'wizard-detect'));
    const ready = await made.change(wizard, rest('long'));
    const both = await made.act(ready, { kind: 'prepare', outgoing: 'bless' as PcSpellId, spellId: id('Detect Magic') });
    const copies = (sheet: PcSheet) => sheet.calculated.spells.filter(row => row.spellId === id('Detect Magic') && row.prepared);
    expect(copies(both).map(row => row.ability).sort()).toEqual(['cha', 'int']);
    await made.command({ ...prepare(both, 'wizard-detect', false), expected: both.revisions }).expect(409);
    const wizardChanged = await made.change(both, { kind: 'wizard', classId: 'wizard', action: { kind: 'prepare', spells: ['wizard-shield'] } });
    expect(wizardChanged.calculated.spells.find(row => row.id === 'wizard-shield')?.prepared).toBe(true);
    expect(copies(wizardChanged).map(row => row.ability)).toEqual(['cha']);
    await made.command({ ...prepare(wizardChanged, copies(wizardChanged)[0].id, false), expected: wizardChanged.revisions }).expect(409);
    expect(copies(await made.read()).map(row => row.ability)).toEqual(['cha']);
  }, 20_000);

  test('Plant Growth uses the selected duration', async () => {
    const made = await world(20, 'Ancients|XPHB');
    const id = await learnable('Aura of Vitality', 'Plant Growth');
    const vitality = { ...picked('Aura of Vitality', id('Aura of Vitality')), level: 3 };
    const base = await made.levelTo(20, [vitality]);
    const ready = await made.change(base, prepare(base, vitality.id));
    const spell = ready.calculated.spells.find(entry => entry.id === vitality.id)!;
    const growth = ready.calculated.spells.find(entry => entry.name === 'Plant Growth')!;
    expect(growth).toMatchObject({ prepared: true, spellId: id('Plant Growth') });
    const payment = { kind: 'slot', poolId: 'slot:3' } as const;
    await made.command({ kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, payment, plantGrowth: 'enrichment', expected: ready.revisions }).expect(409);
    const enriched = await made.change(ready, { kind: 'cast', sourceId: growth.sourceId, spellId: growth.id, payment, plantGrowth: 'enrichment' });
    expect(enriched.play.spent['slot:3']).toBe(1);
  }, 20_000);

  test('Plant Growth mode is unavailable if the ordinary spell leaves the visible catalog before payment', async () => {
    const made = await world(9);
    const id = await learnable('Plant Growth');
    const spellId = id('Plant Growth');
    await made.onList(spellId, made.main.id);
    const spell = { ...picked('Plant Growth', spellId), level: 3 };
    const base = await made.levelTo(9, [spell]);
    const ready = await made.change(base, prepare(base, spell.id));
    const growth = ready.calculated.spells.find(row => row.id === spell.id)!;
    expect(growth.unpublished).toBeUndefined();
    await asToken(made.http.put(`/api/dnd5e/spells/${spellId}/visibility?campaignId=${made.campaign.id}`), made.gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);
    const cast = { kind: 'cast', sourceId: growth.sourceId, spellId: growth.id, payment: { kind: 'slot', poolId: 'slot:3' } };
    await made.command({ ...cast, plantGrowth: 'enrichment', expected: ready.revisions }).expect(409);
    const hidden = await made.read();
    expect(hidden.revisions).toEqual(ready.revisions);
    expect(hidden.calculated.spells.find(row => row.id === spell.id)?.unpublished).toBe(true);
  }, 20_000);

  test('Death Knight Blood mastery pairs direct HP loss with its named reaction, pool and player correction', async () => {
    const made = await world(15, 'Ebon Blade|WoW');
    const { owner, gm, campaign, id, http } = made;
    const ready = await made.change(await made.levelTo(15), rest('long'));
    await made.act(ready, { kind: 'inscribe', weapon: 'weapon:maul', rune: 'Blood' });
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Blood', gm_notes: [],
    }, gm.user);
    const join = async (account: typeof gm) => scriptedEncounterClient(await server.connect('/encounter', account.token), encounterId, account.user.username);
    const board = await join(gm);
    await board.send(addEntity(id));
    await board.send({ type: 'startCombat', values: {} });
    const player = await join(owner);
    const pc = await made.read();
    const authority = pc.context.authority;
    if (authority.kind !== 'live') throw new Error('Expected a live sheet.');
    const { build, play } = pc.revisions;
    const power = paladinOf(pc.build)!.traits.runicMastery!;
    const poolId = pc.build.pools.find(pool => pool.resourceKey === 'runic-mastery')!.id;
    const use = { type: 'useReaction', values: { key: power.id, targetId: authority.instanceId, override: false,
      payment: { kind: 'pool', poolId }, expected: { build, play, reaction: reactionSeen(board.state, authority.instanceId) } } } as const;
    const request = encounterRequest([use], { encounterId, baseVersion: authority.operationVersion });
    expect(await emitWithAck(player.socket, 'encounter:request', request)).toEqual({ success: true });
    const paid = await made.read();
    expect(paid.vitals).toMatchObject({ currentHp: Math.max(0, pc.vitals.currentHp - 15), tempHp: pc.vitals.tempHp });
    expect(remaining(paid, 'runic-mastery')).toBe(0);
    expect(paid.context.authority).toMatchObject({ combat: { reactionSpent: true } });
    const correct = async () => {
      const history = (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), owner.token)
        .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
      const entry = history.entries.find(row => row.use?.name.includes('Runic Mastery') && row.correction?.ok);
      if (!entry?.correction?.ok) throw new Error(JSON.stringify(history.entries.map(row => [row.summary, row.correction])));
      const { preview } = entry.correction;
      expect(await emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'history', values: preview }],
        { encounterId, baseVersion: preview.version }))).toEqual({ success: true });
      return made.read();
    };
    const undone = await correct();
    expect(undone.vitals).toEqual(pc.vitals);
    expect(remaining(undone, 'runic-mastery')).toBe(1);
    expect(undone.context.authority).toMatchObject({ combat: { reactionSpent: false } });
    const redone = await correct();
    expect(redone.vitals).toEqual(paid.vitals);
    expect(remaining(redone, 'runic-mastery')).toBe(0);
  }, 30_000);

  test.each(['class', 'amulet'])('the live board pays for Rebuke the Violent with the %s and undoes payment', async payer => {
    const made = await world(3, 'Redemption|XGE');
    const { owner, gm, campaign, id, http } = made;
    await made.levelTo(3);
    const item = payer === 'amulet' && await carryDevout(made);
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Causeway', gm_notes: [],
    }, gm.user);
    const join = async (account: typeof gm) => scriptedEncounterClient(await server.connect('/encounter', account.token), encounterId, account.user.username);
    const board = await join(gm);
    await board.send(addEntity(id));
    await board.send({ type: 'startCombat', values: {} });
    const player = await join(owner);
    const pc = await made.read();
    const authority = pc.context.authority;
    if (authority.kind !== 'live') throw new Error('Expected a live sheet.');
    const { build, play } = pc.revisions;
    const power = paladinOf(pc.build)!.traits.violent!;
    const poolId = item ? item.devout : pc.build.pools.find(pool => pool.resourceKey === 'channel-divinity')!.id;
    const event = { type: 'useReaction', values: { key: power.id, targetId: authority.instanceId, override: false,
      payment: { kind: 'pool', poolId }, expected: { build, play, reaction: reactionSeen(board.state, authority.instanceId) } } } as const;
    const request = encounterRequest([event], { encounterId, baseVersion: authority.operationVersion });
    expect(await emitWithAck(player.socket, 'encounter:request', request)).toEqual({ success: true });
    const paid = await made.read();
    expect(remaining(paid, 'channel-divinity')).toBe(item ? 2 : 1);
    expect(devoutOptions(paid).map(pool => pool.current)).toEqual(item ? [0] : []);
    expect(paid.context.authority).toMatchObject({ combat: { reactionSpent: true } });
    const history = (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), owner.token).query({ mine: 0 }).expect(200)).body as EncounterHistory;
    const correction = history.entries.find(row => row.use?.name === 'Rebuke the Violent')?.correction;
    if (!correction?.ok) throw new Error(JSON.stringify(history.entries.map(row => [row.summary, row.correction])));
    const undo = encounterRequest([{ type: 'history', values: correction.preview }], { encounterId, baseVersion: correction.preview.version });
    expect(await emitWithAck(player.socket, 'encounter:request', undo)).toEqual({ success: true });
    const restored = await made.read();
    expect(remaining(restored, 'channel-divinity')).toBe(2);
    expect(devoutOptions(restored).map(pool => pool.current)).toEqual(item ? [1] : []);
    expect(restored.context.authority).toMatchObject({ combat: { reactionSpent: false } });
  }, 20_000);

  test('a hidden option keeps its effect on its owner without exposing a catalog ID. A custom copy cannot acquire that mark', async () => {
    const made = await world(3);
    const pc = await made.levelTo(3);
    const sense = paladinOf(pc.build)!.traits.sense!;
    await made.hide(sense.source.catalogId!, true).expect(200);
    const hidden = await made.read();
    expect(paladinOf(hidden.build)?.traits.sense?.id).toBe(sense.id);
    expect(paladinOf(hidden.build)?.traits.sense?.source.catalogId).toBeUndefined();
    const custom = await made.create({ kind: 'classFeature', name: 'Divine Sense', description: 'Another sense.', level: 1, metadata: { paladin: 'sense' } });
    // Round-trip the redacted sheet as its player. A GM would have read the full links.
    await made.save({ expectedRevision: hidden.revisions.build, build: hidden.build, acquire: [made.asks(hidden, custom)] }, made.owner.token).expect(200);
    const taken = await made.read();
    const copy = taken.build.features.find(row => row.source.catalogId === custom.id);
    expect(copy).toBeDefined();
    expect(copy!.source.applied ?? []).not.toContain('effect.paladin=sense');
    expect(paladinOf(taken.build)?.traits.sense?.id).toBe(sense.id);
  });

  test('the aura of protection ends while the Paladin is Stunned. One Channel returns on a short rest', async () => {
    const made = await world(11);
    const pc = await made.levelTo(11);
    const save = pc.calculated.saves.dex;
    expect(save.card.counts).toContainEqual(expect.objectContaining({ source: 'Aura of Protection', amount: 1 }));
    const poolId = pc.build.pools.find(pool => pool.resourceKey === 'channel-divinity')!.id;
    const used = await made.change(pc, { kind: 'spendPool', poolId, amount: 2 });
    expect(remaining(used, 'channel-divinity')).toBe(1);
    const stunned = await made.change(used, { kind: 'setConditions', conditions: [{ id: 's', name: 'Stunned' }] });
    expect(stunned.calculated.saves.dex.derived).toBe(save.derived - 1);
    expect(stunned.calculated.defenses.conditionImmune).toHaveLength(0);
    const back = await made.change(stunned, { kind: 'setConditions', conditions: [] });
    expect(back.calculated.saves.dex.derived).toBe(save.derived);
    const short = await made.change(back, rest('short'));
    expect(remaining(short, 'channel-divinity')).toBe(2);
    expect(remaining(await made.change(short, rest('long')), 'channel-divinity')).toBe(3);
  });

  test('the steed takes damage and healing, and its two counters are corrected without recasting', async () => {
    const made = await world(5);
    const pc = await made.levelTo(5);
    const steed = pc.calculated.spells.find(entry => entry.name.toLowerCase() === 'find steed')!;
    const free = steed.rights!.poolId!;
    const active = await made.act(pc, { kind: 'summon', form: 'Warhorse', type: 'Celestial',
      cast: { spellId: steed.id, sourceId: steed.sourceId, payment: { kind: 'freeUse', poolId: free } } });
    const hurt = await made.act(active, { kind: 'steedHp', change: 'damage', amount: 19 });
    const healed = await made.act(hurt, { kind: 'steedHp', change: 'heal', amount: 14 });
    expect(healed.play.paladin?.steed).toMatchObject({ hp: 20, used: false });
    const spent = await made.act(healed, { kind: 'steedCounter', counter: 'ability', change: 'spend' });
    const rested = await made.act(spent, { kind: 'steedHp', change: 'die', amount: 3 });
    const restore = { kind: 'steedCounter', counter: 'ability', change: 'restore' } satisfies PaladinAction;
    await made.act(spent, restore, 409);
    const adjusted = await made.act(rested, restore);
    await made.act(adjusted, restore, 409);
    const corrected = await made.act(adjusted, { ...restore, counter: 'hitDie' });
    expect(corrected.play.paladin?.steed).toMatchObject({ hp: 25, used: false, diceSpent: 0 });
    expect(corrected.vitals.currentHp).toBe(pc.vitals.currentHp);
    expect(corrected.calculated.pools.find(row => row.id === free)?.current).toBe(0);
    expect(corrected.inventory).toEqual(pc.inventory);
  }, 20_000);

  test('a player gains independent free casts, keeps the spent one across levels and loses the steed grant on undo', async () => {
    const made = await world(20);
    const one = await made.levelTo(1);
    expect(Object.keys(paladinOf(one.build)!.traits).sort()).toEqual(['casting', 'hands', 'mastery']);
    expect(one.build.classes[0].hitDie).toBe(10);
    const two = await made.levelTo(2);
    const smite = two.calculated.spells.find(spell => spell.name.toLowerCase() === 'divine smite')!;
    expect(smite).toMatchObject({ prepared: true, canPrepare: false, rights: { poolId: expect.any(String), withSlot: true } });
    await made.command({ kind: 'cast', sourceId: smite.sourceId, spellId: smite.id, payment: { kind: 'freeUse', poolId: smite.rights!.poolId },
      expected: two.revisions }).expect(200);
    const five = await made.levelTo(5);
    const steed = five.calculated.spells.find(spell => spell.name.toLowerCase() === 'find steed')!;
    expect(steed).toMatchObject({ prepared: true, canPrepare: false, rights: { poolId: expect.any(String), withSlot: true } });
    expect(steed.rights!.poolId).not.toBe(smite.rights!.poolId);
    expect(five.calculated.pools.find(pool => pool.id === smite.rights!.poolId)?.current).toBe(0);
    expect(five.calculated.pools.find(pool => pool.id === steed.rights!.poolId)?.current).toBe(1);
    expect(paladinOf(five.build)?.oath).toBe('devotion');
    const summon = { kind: 'summon', form: 'Elk', type: 'Fey',
      cast: { spellId: steed.id, sourceId: steed.sourceId, payment: { kind: 'freeUse', poolId: steed.rights!.poolId! } } } satisfies PaladinAction;
    const onFoot = await made.act(five, summon);
    expect(onFoot.play.paladin?.steed).toMatchObject({ form: 'Elk', hp: 25, type: 'Fey', rank: 2 });
    const twenty = await made.levelTo(20);
    expect(twenty.play.paladin?.steed).toMatchObject({ form: 'Elk', hp: 25 });
    expect(paladinOf(twenty.build)?.traits).toMatchObject({ sacredWeapon: {}, nimbus: {}, restoring: {}, expansion: {} });
    const four = await made.undo(5, made.details);
    expect(four.play.paladin?.steed).toBeUndefined();
    expect(paladinOf(four.build)?.traits.steed).toBeUndefined();
    expect(four.calculated.pools.some(pool => pool.id === steed.rights!.poolId)).toBe(false);
    expect(four.calculated.pools.find(pool => pool.id === smite.rights!.poolId)?.current).toBe(0);
  });
});
