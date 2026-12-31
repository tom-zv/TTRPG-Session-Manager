import { reactionSeen } from "shared/domain/encounters/dnd5e/testSupport.js";
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test, vi } from 'vitest';
import type { PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type { PcAcquireRequest, PcBuild, PcClassId, PcSheet, PcSpell, PcSpellId, PcSpellSourceId } from 'shared/DTO/pcSheets/types.js';
import type { PaladinAction } from 'shared/DTO/pcSheets/paladin.js';
import type { EncounterHistory, RewindPreview } from 'shared/DTO/encounterHistory.js';
import { reviewed } from '../../fixtures/lifecycle.js';
import { pcBuildOrigin, pcBuildOrigins } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import * as recall from 'shared/domain/encounters/dnd5e/pcSpellRecall.js';
import { paladinOf } from 'shared/domain/encounters/dnd5e/pcPaladin/traits.js';
import { attackWeapons } from 'shared/domain/encounters/dnd5e/pcPaladin/armory.js';
import { devoutOptions } from 'shared/domain/encounters/dnd5e/pcPaladin/devout.js';
import { dnd5ePool, withTransaction } from 'src/db.js';
import { storePcBuild } from 'src/api/pcSheets/pcSheetModel.js';
import { import5eToolsSpells } from 'src/imports/5etools/5eToolsSpellImportService.js';
import { import5eToolsItems } from 'src/imports/5etools/5eToolsItemImportService.js';
import { buildItemImportPlan } from 'src/imports/5etools/convert/item-converter.js';
import { itemSources } from '../../fixtures/5eToolsItems.js';
import { buildSpellClassLookup, buildSpellListLookup, parse5eToolsSpells } from 'src/imports/5etools/convert/spell-converter.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { addEntity, encounterRequest, turnRequest } from '../../fixtures/encounters.js';
import { asToken } from '../../support/http.js';
import { scriptedEncounterClient } from '../../support/scriptedEncounterClient.js';
import { emitWithAck, startSocketServer } from '../../support/socket.js';
import { wizardItems } from '../../support/wizard.js';
import { ID } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld } from '../../support/pinnedPcCatalog.js';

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

async function warcraftSpells() {
  const lookup = pinned('generated/gendata-spell-source-lookup.json');
  const names = ['Consecration', 'Guided Prayer', 'Divine Shield'];
  const spells = parse5eToolsSpells(pinned('spells/spells-wow.json')).filter(row => names.includes(String(row.name)));
  const summary = await import5eToolsSpells(spells, { classLookup: buildSpellClassLookup(lookup), listLookup: buildSpellListLookup(lookup) });
  expect(summary.inserted).toBe(names.length);
  return (name: string): PcSpell => {
    const result = summary.results.find(row => row.name === name)!;
    return { ...picked(name, result.spellId!), level: names.indexOf(name) + 2, source: 'WoW' };
  };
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
const self = { kind: 'self' } as const;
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
    const frost = { kind: 'inscribe', weapon: 'weapon:longsword', rune: 'Frost', held: true } satisfies PaladinAction;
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
    const active = await made.act(saved, { kind: 'capstone', rule: 'horsemen', mode: 'activate' });
    expect(remaining(active, key)).toBe(0);
    expect(active.play.paladin?.effects?.horsemen?.rounds).toBe(100);
    const regained = await made.act(active, { kind: 'capstone', rule: 'horsemen', mode: 'restore', slotId: 'slot:5' });
    expect(remaining(regained, key)).toBe(1);
    expect(regained.play.spent['slot:5']).toBe(1);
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

  test('a renamed equipped weapon uses the held mastery, its printed dice and the shared Attack action. Hidden or changed gear cannot replay it', async () => {
    const made = await world(2, 'Devotion|XPHB', true);
    const two = await made.levelTo(2, [], [], 'greatWeapon');
    expect(paladinOf(two.build)?.traits.greatWeapon?.name).toBe('Great Weapon Fighting');
    const bases = (pinned('items-base.json') as { baseitem: Record<string, unknown>[] }).baseitem
      .filter(row => row.name === 'Longsword' && row.source === 'XPHB');
    const items = await import5eToolsItems(buildItemImportPlan(itemSources({ items: [], groups: [], bases, variants: [] })), { revision: 'pinned' });
    const itemId = items.results[0].itemId!;
    await made.replaceInventory([{ name: 'Starbreaker', quantity: 1, itemId, equipped: true }]);
    const pc = await made.act(await made.read(), { kind: 'turn', step: 'start' });
    const weapons = (sheet: PcSheet) => attackWeapons(sheet, paladinOf(sheet.build)!);
    const sword = weapons(pc).find(entry => entry.kind === 'Longsword')!;
    expect(sword).toMatchObject({ id: `item:${pc.inventory.items[0].rowId}`, name: 'Starbreaker', property: 'Sap' });
    const hit = { kind: 'attack', weapon: sword.id, target: { name: 'Lamia', feet: 5 }, grip: 'two', mode: 'normal', result: 'hit',
      dice: [1], mastery: { kind: 'Sap' }, revision: pc.inventory.revision } satisfies PaladinAction;
    await made.act(pc, { ...hit, mastery: { kind: 'Topple', saved: false } }, 409);
    const saved = await made.act(pc, hit);
    expect(saved.play.paladin?.last?.lines).toContain('Great Weapon Fighting · 1 → 3');
    expect(saved.play.paladin?.marks).toMatchObject([{ kind: 'Sap', target: 'Lamia' }]);
    await made.act(saved, hit, 409);
    const fresh = await made.act(saved, { kind: 'turn', step: 'start' });
    expect(fresh.play.paladin?.marks).toEqual([]);
    await made.act(fresh, { ...hit, revision: hit.revision + 1 }, 409);
    await asToken(made.http.put(`/api/dnd5e/items/${itemId}/visibility`), made.gm.token).send({ scope: 'library', hidden: true }).expect(200);
    const hidden = await made.read();
    expect(weapons(hidden).some(row => row.id === sword.id)).toBe(false);
    await made.act(hidden, hit, 409);
  }, 20000);

  test('the worn attuned Amulet pays once until dawn, even when the character puts it away', async () => {
    const made = await world(3);
    const pc = await made.levelTo(3);
    const { attuned, wear, hide, devout, rowId } = await carryDevout(made);
    const smite = (sheet: PcSheet) => sheet.calculated.spells.find(row => row.name.toLowerCase() === 'divine smite')!;
    expect(smite(attuned).attack).toBe(smite(pc).attack! + 2);
    expect(smite(attuned).dc).toBe(smite(pc).dc! + 2);
    const amulet = { kind: 'sense', devout } as const;
    await made.act(attuned, { kind: 'hands', target: self, hp: 1, remove: [], devout }, 409);
    const unworn = await wear(false);
    expect(devoutOptions(unworn)).toEqual([]);
    await made.act(unworn, amulet, 409);
    const worn = await wear(true);
    await hide(true);
    await made.act(worn, amulet, 409);
    await hide(false);
    const ordinary = await made.act(await made.read(), { kind: 'sense' });
    expect(devoutOptions(ordinary)[0].current).toBe(1);
    const used = await made.act(ordinary, amulet);
    expect(remaining(used, 'channel-divinity')).toBe(1);
    expect(devoutOptions(used)[0].current).toBe(0);
    await made.act(used, amulet, 409);
    const night = await made.change(used, rest('long'));
    expect(devoutOptions(night)[0].current).toBe(0);
    expect(remaining(night, 'channel-divinity')).toBe(2);
    await made.change(await wear(false), { kind: 'rest', rest: { kind: 'long', completed: true, dawn: true } });
    const fresh = await wear(true);
    expect(devoutOptions(fresh)[0].current).toBe(1);
    const ended = await made.change(fresh, { kind: 'endAttunement', rowId, completedRest: true });
    expect(devoutOptions(ended)).toEqual([]);
    await made.act(ended, amulet, 409);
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
    expect(undo.play.paladin?.last?.rule).not.toBe('blessed');
    const relevel = await made.levelTo(3);
    const newPick = await made.act(relevel, { ...swap, spellId: id('Resistance') });
    expect(spell(newPick)?.name).toBe('Resistance');
    const mixed = await addWizard(made, newPick, id('Detect Magic'));
    expect(mixed.play.paladin?.styleLevels?.blessed).toBeUndefined();
    await made.act(mixed, swap, 409);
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

  test('Artificer Cure Wounds through Life Bond checks the chosen focus and inventory before spending once', async () => {
    const made = await world(5);
    const id = await learnable('Cure Wounds');
    const base = await made.levelTo(5);
    await made.load({ throughLevel: 1, classFile: pinnedClasses(['artificer', 'EFA']) });
    const artisan = await made.option('class', 'Artificer');
    const classId = 'artisan' as PcClassId;
    const origin = pcBuildOrigin(artisan);
    const cure = picked('Cure Wounds', id('Cure Wounds'), 'artisan-cure');
    const sourceId = 'artisan-list' as PcSpellSourceId;
    const build: PcBuild = { ...base.build,
      classes: [...base.build.classes, { id: classId, level: 1, origin, hitDie: 8 }],
      levels: [...base.build.levels!, { level: 6, classId, spells: [cure.spellId!] }],
      spellSources: [...base.build.spellSources, { id: sourceId, classId, origin, ability: 'int', spells: [cure] }],
    };
    const { lines } = resolveAcquirePlan(artisan, { build, entity: base.entity, classId, characterLevel: 6 });
    const keys = lines.filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
    const mixed = await made.saved([{ optionId: artisan.id, classId, classLevel: 1, keys }], { build });
    const steed = mixed.calculated.spells.find(row => row.name.toLowerCase() === 'find steed')!;
    const riding = await made.act(mixed, { kind: 'summon', type: 'Fey', form: 'Elk', feet: 5, unoccupied: true,
      cast: { spellId: steed.id, sourceId: steed.sourceId, payment: { kind: 'freeUse', poolId: steed.rights!.poolId! } } });
    const hurt = await made.act(riding, { kind: 'steedHp', change: 'damage', amount: 15 });
    const prepared = await made.change(hurt, prepare(hurt, cure.id));
    const ready = await made.change(prepared, { kind: 'damage', amount: 15 });
    const spell = ready.calculated.spells.find(row => row.id === cure.id)!;
    expect(spell).toMatchObject({ prepared: true, ability: 'int', sourceId });
    const cast = { spellId: cure.id, sourceId, payment: { kind: 'slot', poolId: 'slot:1' } } as const;
    const heal = { kind: 'spellHeal', cast, targets: [{ target: self, rolled: 8 }], near: true } satisfies PaladinAction;
    const missing = await made.command({ kind: 'paladin', expected: ready.revisions, action: heal }).expect(409);
    expect(JSON.stringify(missing.body)).toContain('Artificer spellcasting focus');
    const focus = "held:tinker's tools";
    const wield = (revision: number, selected = focus): PaladinAction =>
      ({ ...heal, cast: { ...cast, artificer: { focus: selected, revision } } });
    await made.act(ready, wield(ready.inventory.revision, 'unavailable'), 409);
    await made.replaceInventory([{ name: 'Waterskin', quantity: 1 }]);
    const changed = await made.read();
    expect(changed.inventory.revision).not.toBe(ready.inventory.revision);
    const stale = await made.act(changed, wield(ready.inventory.revision), 409);
    expect(stale.vitals).toEqual(ready.vitals);
    expect(stale.play.spent).toEqual(ready.play.spent);
    const saved = await made.act(stale, wield(stale.inventory.revision));
    const restored = 8 + saved.calculated.abilities.int.modifier;
    expect(saved.vitals.currentHp).toBe(ready.vitals.currentHp + restored);
    expect(saved.play.paladin?.steed?.hp).toBe(10 + restored);
    expect(saved.play.artificer?.cast).toMatchObject({ focus, spellId: cure.id, sourceId, revision: saved.revisions.play });
    expect(saved.play.spent['slot:1']).toBe(1);
    expect(saved.revisions.play).toBe(stale.revisions.play + 1);
  }, 20_000);

  test.each([false, true])('Greater Restoration breaks the cursed Grimoire without undoing the cost, surviving page %s', async other => {
    const made = await world(17, 'Holy|WoW');
    const id = await learnable('Detect Magic', 'Shield', 'Thunderwave', 'Alarm', 'Charm Person', 'Greater Restoration');
    await addWizard(made, await made.levelTo(17), id('Detect Magic'), id('Shield'));
    const wizard = await made.option('class', 'Wizard');
    for (const name of ['Thunderwave', 'Alarm', 'Charm Person']) await made.onList(id(name), wizard.id);
    const books = await wizardItems(made, ['Grimoire Infinitus (Dormant)'], 'EGW');
    if (other) books.push(...await wizardItems(made, ['Fulminating Treatise']));
    await made.replaceInventory([...books, { name: 'Diamond dust (25 GP)', quantity: 5 }]);
    let held = await made.read();
    for (const { rowId } of held.inventory.items.slice(0, books.length)) {
      held = await made.change(held, { kind: 'attune', rowId, completedRest: true, prerequisiteMet: true });
    }
    const readied = await made.change(held, rest('long'));
    const rowId = readied.inventory.items[0].rowId;
    const spells = ['Detect Magic', 'Shield', 'Alarm', 'Thunderwave', 'Charm Person'].map(name =>
      readied.calculated.spells.find(row => row.name === name && row.sourceId === 'wizard-book')!.id);
    const prepared = await made.change(readied, { kind: 'wizard', classId: 'wizard', action: { kind: 'prepare', grimoire: rowId, spells } });
    expect(prepared.play.wizards?.[0].grimoire?.spells).toEqual([spells[4]]);
    const ready = await made.act(prepared, { kind: 'turn', step: 'start' });
    const row = ready.calculated.spells.find(spell => spell.name === 'Greater Restoration')!;
    const { revision } = ready.inventory;
    const release = {
      kind: 'restore', target: self, effect: 'Curse',
      cast: { sourceId: row.sourceId, spellId: row.id, payment: { kind: 'slot', poolId: 'slot:5' } },
      attunement: { rowId, revision, cursed: true },
      dust: { kind: 'carried', rowId: ready.inventory.items[books.length].rowId, revision },
    } as const;
    const after = await made.act(ready, release);
    expect(after.inventory.items[0].copy?.attuned).toBeFalsy();
    expect(after.inventory.items[books.length].quantity).toBe(1);
    expect(after.play.paladin?.turn?.action).toBe('Greater Restoration');
    expect(after.play.spent['slot:5']).toBe(1);
    expect(after.play.wizards?.[0].grimoire).toBeUndefined();
    expect(after.play.preparedSpellIds).toEqual([...spells.slice(0, 2), ...other ? [spells[3]] : []]);
    expect(after.calculated.spells.some(row => row.id === spells[2] || row.id === spells[4])).toBe(false);
    expect(after.revisions).toEqual({ ...ready.revisions, inventory: revision + 1, play: ready.revisions.play + 1 });
    await made.act(ready, release, 409);
    expect((await made.read()).play).toEqual(after.play);
  });

  test('Holy Restoration removes one tracked instance, checks the carried value and pays for a cursed bond atomically', async () => {
    const made = await world(19, 'Holy|WoW');
    await learnable('Lesser Restoration', 'Greater Restoration');
    const holy = await made.levelTo(17);
    const cast = (name: string) => {
      const row = holy.calculated.spells.find(spell => spell.name === name)!;
      expect(row).toMatchObject({ prepared: true, source: 'XPHB' });
      return { sourceId: row.sourceId, spellId: row.id, payment: { kind: 'slot', poolId: `slot:${row.level}` } } as const;
    };
    const lesser = cast('Lesser Restoration');
    const greater = cast('Greater Restoration');
    const conditions = [{ id: 'sting', name: 'Poisoned', source: 'Stinger' }, { id: 'trap', name: 'Poisoned', source: 'Trap' }];
    const sick = await made.change(holy, { kind: 'setConditions', conditions });
    const cleansed = await made.act(sick, { kind: 'restore', target: self, cast: lesser, effect: 'Poisoned', conditionId: sick.vitals.conditions[0].id });
    expect(cleansed.vitals.conditions).toEqual(conditions.slice(1));
    expect(cleansed.play.spent['slot:2']).toBe(1);
    const ring = { name: 'Old Ring', quantity: 1, requiresAttunement: true };
    const stack = { name: 'Diamond dust (25 GP)', quantity: 4 };
    await made.replaceInventory([ring, stack]);
    const carried = await made.read();
    const worn = await made.change(carried, { kind: 'attune', rowId: carried.inventory.items[0].rowId, prerequisiteMet: true, completedRest: true });
    const release = (pc: PcSheet) => ({
      kind: 'restore', target: self, cast: greater, effect: 'Curse',
      attunement: { rowId: pc.inventory.items[0].rowId, revision: pc.inventory.revision, cursed: true },
      dust: { kind: 'carried', rowId: pc.inventory.items[1].rowId, revision: pc.inventory.revision },
    } as const);
    const changed = (quantity: number) => made.replaceInventory([
      { ...ring, rowId: worn.inventory.items[0].rowId }, { ...stack, rowId: worn.inventory.items[1].rowId, quantity },
    ]);
    await changed(3);
    const short = await made.read();
    await made.act(short, release(worn), 409);
    await made.act(short, release(short), 409);
    expect((await made.read()).revisions).toEqual(short.revisions);
    await changed(4);
    const full = await made.read();
    await made.act(full, release(worn), 409);
    const freed = await made.act(full, release(full));
    expect(freed.inventory.items).toHaveLength(1);
    expect(freed.inventory.items[0].copy?.attuned).toBeFalsy();
    expect(freed.play.spent['slot:5']).toBe(1);
    expect(freed.revisions).toEqual({ ...full.revisions, inventory: full.revisions.inventory + 1, play: full.revisions.play + 1 });
    await made.act(full, release(full), 409);
    const tired = await made.change(freed, { kind: 'setExhaustion', level: 2 });
    const supplied = { kind: 'restore', target: self, cast: greater, effect: 'Exhaustion',
      dust: { kind: 'table', valueGp: 100, consumed: true } } as const;
    await made.act(tired, supplied, 409);
    expect((await made.read()).vitals.exhaustion).toBe(2);
    const nineteen = await made.levelTo(19);
    const restored = await made.act(nineteen, supplied);
    expect(restored.inventory).toEqual(freed.inventory);
    expect(restored.vitals.exhaustion).toBe(1);
    expect(restored.play.spent['slot:5']).toBe(2);
  }, 20_000);

  test('Paladin spell emanations share one focus and one price across ordinary cast, panel and Swift Spells', async () => {
    const made = await world(20, 'Ancients|XPHB');
    const names = ["Crusader's Mantle", 'Aura of Life', 'Aura of Purity', 'Circle of Power'];
    const id = await learnable(...names);
    const picks = names
      .map((name, index) => ({ ...picked(name, id(name), `aura-${index}`), level: [3, 4, 4, 5][index] }));
    let pc = await made.levelTo(20, picks);
    for (const spell of picks) pc = await made.change(pc, prepare(pc, spell.id));
    const casts = picks.map(pick => {
      const spell = pc.calculated.spells.find(row => row.id === pick.id)!;
      return { spellId: spell.id, sourceId: spell.sourceId, payment: { kind: 'slot', poolId: `slot:${spell.level}` } } as const;
    });
    const ready = await made.act(pc, { kind: 'turn', step: 'start' });
    // Only Fey Reinforcements shortens a spell. The aura's own action must not swallow the claim and charge for it.
    await made.command({ kind: 'cast', ...casts[0], feyMinute: true, expected: ready.revisions }).expect(409);
    expect(await made.read()).toEqual(ready);
    const active = await made.change(ready, { kind: 'cast', ...casts[0] });
    expect(active.play.paladin?.turn).toEqual({ action: "Crusader's Mantle" });
    expect(active.play.paladin?.spells).toMatchObject([{ name: "Crusader's Mantle", rounds: 10, focus: true }]);
    await made.act(active, { kind: 'spellAura', cast: casts[1] }, 409);
    const manifested = await made.act(active, { kind: 'capstone', rule: 'elder', mode: 'activate' });
    const next = await made.act(manifested, { kind: 'turn', step: 'start' });
    const quick = await made.act(next, { kind: 'swift', cast: casts[1] });
    expect(quick.play.paladin?.turn).toEqual({ 'bonus action': 'Aura of Life' });
    expect(quick.calculated.defenses.resist.filter(row => row.value === 'necrotic')).toHaveLength(1);
    expect(quick.play.paladin?.spells).toMatchObject([{ name: 'Aura of Life', rounds: 100, focus: true }]);
    const third = await made.act(quick, { kind: 'turn', step: 'start' });
    const purity = await made.act(third, { kind: 'spellAura', cast: casts[2] });
    expect(purity.calculated.defenses.resist).toContainEqual({ value: 'poison', sourceLabel: 'Aura of Purity' });
    const fourth = await made.act(purity, { kind: 'turn', step: 'start' });
    const circle = await made.change(fourth, { kind: 'cast', ...casts[3] });
    expect(circle.calculated.defenses.resist).not.toContainEqual({ value: 'poison', sourceLabel: 'Aura of Purity' });
    expect(circle.play.paladin?.spells).toMatchObject([{ name: 'Circle of Power', rounds: 100, focus: true }]);
    expect(circle.play.spent).toMatchObject({ 'slot:3': 1, 'slot:4': 2, 'slot:5': 1 });
    const hurt = await made.change(circle, { kind: 'damage', amount: 2 });
    const lost = await made.act(hurt, { kind: 'focusSave', total: 9 });
    expect(lost.play.paladin?.spells).toEqual([]);
  }, 20_000);

  test('Plant Growth uses the selected duration and only the action can become a bonus action', async () => {
    const made = await world(20, 'Ancients|XPHB');
    const id = await learnable('Aura of Vitality', 'Plant Growth');
    const vitality = { ...picked('Aura of Vitality', id('Aura of Vitality')), level: 3 };
    const base = await made.levelTo(20, [vitality]);
    const ready = await made.change(base, prepare(base, vitality.id));
    const spell = ready.calculated.spells.find(entry => entry.id === vitality.id)!;
    const growth = ready.calculated.spells.find(entry => entry.name === 'Plant Growth')!;
    expect(growth).toMatchObject({ prepared: true, spellId: id('Plant Growth') });
    const payment = { kind: 'slot', poolId: 'slot:3' } as const;
    const active = await made.act(ready, { kind: 'spellHeal', targets: [], cast: { spellId: spell.id, sourceId: spell.sourceId, payment } });
    const elder = await made.act(active, { kind: 'capstone', rule: 'elder', mode: 'activate' });
    const cast = { sourceId: growth.sourceId, spellId: growth.id, payment };
    await made.act(elder, { kind: 'swift', cast: { ...cast, plantGrowth: 'enrichment' } }, 409);
    await made.command({ kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, payment, plantGrowth: 'enrichment', expected: elder.revisions }).expect(409);
    const quick = await made.act(elder, { kind: 'swift', cast: { ...cast, plantGrowth: 'overgrowth' } });
    expect(quick.play.paladin?.spells).toMatchObject([{ name: 'Aura of Vitality', focus: true }]);
    const enriched = await made.change(quick, { kind: 'cast', ...cast, plantGrowth: 'enrichment' });
    expect(enriched.play.paladin?.spells).toEqual([]);
    expect(enriched.play.spent['slot:3']).toBe(3);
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
    expect(growth.paladinCastOnly).toBeUndefined();
    await asToken(made.http.put(`/api/dnd5e/spells/${spellId}/visibility?campaignId=${made.campaign.id}`), made.gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);
    const cast = { kind: 'cast', sourceId: growth.sourceId, spellId: growth.id, payment: { kind: 'slot', poolId: 'slot:3' } };
    await made.command({ ...cast, plantGrowth: 'enrichment', expected: ready.revisions }).expect(409);
    const hidden = await made.read();
    expect(hidden.revisions).toEqual(ready.revisions);
    expect(hidden.calculated.spells.find(row => row.id === spell.id)?.paladinCastOnly).toBe(true);
  }, 20_000);

  test('ordinary casts check the visible printing and share timing with the class controls. A hidden time stays private', async () => {
    const made = await world(2);
    const id = await learnable('Bless');
    const bless = { ...picked('Bless', id('Bless')), details: {
      castingTime: '1 reaction', range: '30 feet', duration: '1 minute', components: 'V', paragraphs: [],
    } };
    const one = await made.levelTo(2, [bless]);
    const prepared = await made.change(one, prepare(one, 'bless'));
    const pc = await made.act(prepared, { kind: 'turn', step: 'start' });
    const spell = pc.calculated.spells.find(entry => entry.id === 'bless')!;
    const cast = { kind: 'cast', sourceId: spell.sourceId, spellId: spell.id, payment: { kind: 'slot', poolId: 'slot:1' } };
    const used = await made.change(pc, cast);
    expect(used.play.paladin).toMatchObject({ slotCast: true, turn: { action: 'Bless' } });
    expect(used.play.paladin?.turn?.reaction).toBeUndefined();
    const smite = used.calculated.spells.find(entry => entry.name === 'Divine Smite')!;
    const strike = { kind: 'strike', hit: 'melee', foe: 'creature', target: 'Wolf', critical: false, cast: {
      spellId: smite.id, sourceId: smite.sourceId, payment: { kind: 'slot', poolId: 'slot:1' },
    } } as const;
    await made.act(used, strike, 409);
    const free = await made.act(used, { ...strike, cast: { ...strike.cast, payment: { kind: 'freeUse', poolId: smite.rights!.poolId! } } });
    expect(free.play.spent['slot:1']).toBe(1);
    expect(free.play.paladin?.turn?.['bonus action']).toBeDefined();
    await made.command({ ...cast, expected: pc.revisions }).expect(409);
    const next = await made.act(free, { kind: 'turn', step: 'start' });
    await asToken(made.http.put(`/api/dnd5e/spells/${id('Bless')}/visibility?campaignId=${made.campaign.id}`), made.gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);
    const hidden = await made.command({ ...cast, expected: next.revisions }).expect(409);
    expect(JSON.stringify(hidden.body)).toMatch(/casting time is unavailable/);
    expect((await made.read()).revisions).toEqual(next.revisions);
  }, 20_000);

  test('a player-linked lookalike keeps ordinary casting but cannot produce an official Paladin effect', async () => {
    const made = await world(5);
    const typed = await made.createSpell('Consecration', false, 2, false, 'WoW', ['Paladin']);
    await made.onList(typed, made.main.id);
    const pick = { ...picked('Consecration', typed), level: 2, source: 'WoW' };
    const pc = await made.levelTo(5, [pick]);
    const ready = await made.change(pc, prepare(pc, pick.id));
    const spell = ready.calculated.spells.find(row => row.id === pick.id)!;
    expect(spell.paladinCastOnly).toBe(true);
    const cast = { spellId: spell.id, sourceId: spell.sourceId, payment: { kind: 'slot', poolId: 'slot:2' } } as const;
    await made.act(ready, { kind: 'consecrate', cast }, 409);
    const ordinary = await made.change(ready, { kind: 'cast', ...cast });
    expect(ordinary.play.spent['slot:2']).toBe(1);
    expect(ordinary.play.paladin?.spells).toBeUndefined();
  }, 20_000);

  test('a published Warcraft effect works while visible and cannot be started from a stale link', async () => {
    const made = await world(5);
    const imported = await warcraftSpells();
    const pick = imported('Consecration');
    const pc = await made.levelTo(5, [pick]);
    const ready = await made.change(pc, prepare(pc, pick.id));
    const spell = ready.calculated.spells.find(row => row.id === pick.id)!;
    expect(spell.paladinCastOnly).toBeUndefined();
    const cast = { spellId: spell.id, sourceId: spell.sourceId, payment: { kind: 'slot', poolId: 'slot:2' } } as const;
    const active = await made.act(ready, { kind: 'consecrate', cast });
    expect(active.play.paladin?.spells).toMatchObject([{ name: 'Consecration', focus: true, rounds: 10 }]);
    await asToken(made.http.put(`/api/dnd5e/spells/${pick.spellId}/visibility?campaignId=${made.campaign.id}`), made.gm.token)
      .send({ scope: 'campaign', hidden: true }).expect(200);
    await made.act(active, { kind: 'consecrate', cast }, 409);
    const saved = await made.read();
    expect(saved.play.spent['slot:2']).toBe(1);
    expect(saved.play.paladin?.spells).toEqual(active.play.paladin?.spells);
  }, 20_000);

  test.each(['Guided Prayer', 'Divine Shield'])('a Warcraft %s is paid once, has a private result and replays without changing board vitals', async name => {
    const made = await world(13, 'Holy|WoW');
    const { owner, gm, campaign, id, http } = made;
    const imported = await warcraftSpells();
    const spell = imported(name);
    const base = await made.levelTo(13, [spell]);
    const prepared = await made.change(base, prepare(base, spell.id));
    const hurting = await made.change(prepared, { kind: 'setHp', hp: 4 });
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Northshire', gm_notes: [],
    }, gm.user);
    const join = async (account: typeof gm) => scriptedEncounterClient(await server.connect('/encounter', account.token), encounterId, account.user.username);
    const board = await join(gm);
    await board.send(addEntity(id));
    await board.send({ type: 'startCombat', values: {} });
    const player = await join(owner);
    const pc = await made.read();
    expect(pc.vitals.currentHp).toBe(hurting.vitals.currentHp);
    const reaction = pc.calculated.spells.find(row => row.id === spell.id)!;
    const payment = { kind: 'slot', poolId: `slot:${spell.level}` } as const;
    const authority = pc.context.authority;
    if (authority.kind !== 'live') throw new Error('Expected the board to own vitals.');
    await made.command({ kind: 'cast', sourceId: reaction.sourceId, spellId: reaction.id, payment, expected: pc.revisions }).expect(409);
    const { build, play } = pc.revisions;
    const respond = () => emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'useReaction', values: {
      key: `spell:${reaction.sourceId}:${reaction.id}`, targetId: authority.instanceId, override: false, payment,
      expected: { build, play, reaction: reactionSeen(board.state, authority.instanceId) },
    } }], { encounterId, baseVersion: authority.operationVersion }));
    expect(await respond()).toEqual({ success: true });
    expect(await respond()).toMatchObject({ success: false });
    const saved = await made.read();
    const result = saved.play.paladin?.spells?.find(effect => effect.name === name);
    expect(result?.detail).toMatch(name === 'Guided Prayer' ? /8d4.*Lightbringer.*board.*Advantage/ : /Immune to all damage/);
    expect(saved.vitals.currentHp).toBe(4);
    expect(saved.play.spent[payment.poolId]).toBe(1);
    const correct = async () => {
      const history = (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), owner.token)
        .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
      expect(JSON.stringify(history)).not.toContain('paladinCast');
      expect(JSON.stringify(history)).not.toContain(result!.detail);
      const entry = history.entries.find(row => row.use?.name === name && row.correction?.ok);
      if (!entry?.correction?.ok) throw new Error('The reaction is no longer available for correction.');
      const { preview } = entry.correction;
      expect(await emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'history', values: preview }],
        { encounterId, baseVersion: preview.version }))).toEqual({ success: true });
      return made.read();
    };
    const undo = await correct();
    expect(undo.play.paladin?.spells?.some(row => row.name === name)).toBeFalsy();
    expect(undo.play.spent[payment.poolId]).toBeUndefined();
    const redo = await correct();
    expect(redo.play.paladin?.spells?.find(row => row.name === name)).toEqual(result);
    expect(redo.play.spent[payment.poolId]).toBe(1);
    expect(redo.vitals.currentHp).toBe(4);
  }, 25_000);

  test('an extra turn before the normal turn preserves the opening round and counts only older effects in round two', async () => {
    const made = await world(5);
    const { gm, campaign, id, http } = made;
    const tracking = await made.act(await made.levelTo(5), { kind: 'turn', step: 'start' });
    const active = await made.act(tracking, { kind: 'sense' });
    expect(active.play.paladin?.effects?.sense?.rounds).toBe(100);
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Vigil', gm_notes: [],
    }, gm.user);
    const board = await scriptedEncounterClient(await server.connect('/encounter', gm.token), encounterId, gm.user.username);
    await board.send(addEntity(id));
    await board.waitForVersion(1);
    await board.send({ type: 'roster', values: { expectedVersion: 1, command: { type: 'addTurn', instanceId: 0, initiative: 18 } } });
    await board.waitForVersion(2);
    await board.send({ type: 'startCombat', values: {} });
    await board.waitForVersion(3);
    const opening = await made.read();
    expect(opening.play.paladin).toMatchObject({ effects: { sense: { rounds: 100 } } });
    expect(opening.play.paladin?.turn).toEqual({});
    const used = await made.act(opening, { kind: 'hands', hp: 1, target: { kind: 'other', name: 'Scout', feet: 5, bloodied: true }, remove: [] });
    const history = async () => (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), gm.token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    const batch = await asToken(http.post('/api/dnd5e/entities/batch'), gm.token).send({ entityIds: [id] }).expect(200);
    const { controllerUserIds, controllerRevision } = (batch.body as { entities: PcSheet['entity'][] }).entities[0];
    const advance = async () => {
      const before = board.state.version;
      await board.send(turnRequest(board.state, (await history()).runId, [{ controllerUserIds: controllerUserIds!, controllerRevision: controllerRevision! }]));
      await board.waitForVersion(before + 1);
      return made.read();
    };
    const main = await advance();
    expect(main.play.paladin?.effects?.sense).toMatchObject({ rounds: 100, countedRound: 1 });
    expect(main.play.paladin?.turn).toEqual({});
    expect(used.play.paladin?.turn?.['bonus action']).toBe('Lay on Hands');
    const extra = await advance();
    expect(extra.play.paladin?.effects?.sense?.rounds).toBe(100);
    expect(extra.context.authority).toMatchObject({ currentRound: 2 });
    const weapon = await made.act(extra, { kind: 'sacredWeapon', weapon: 'Longsword', held: true });
    expect(weapon.play.paladin?.effects?.sacredWeapon).toMatchObject({ rounds: 100, countedRound: 2 });
    const next = await advance();
    expect(next.play.paladin?.effects).toMatchObject({ sense: { rounds: 99, countedRound: 2 }, sacredWeapon: { rounds: 100, countedRound: 2 } });
    const current = await history();
    const correction = current.entries.find(row => row.version === board.state.version)?.correction;
    if (!correction?.ok) throw new Error('No correction for the main turn.');
    await board.send({ type: 'history', values: correction.preview }, correction.preview.version);
    expect((await made.read()).play.paladin).toEqual(weapon.play.paladin);
    await board.send(await reviewed(encounterId, 'endCombat'));
    const released = await made.read();
    expect(released.context.authority.kind).toBe('persistent');
    expect(released.play.paladin?.effects?.sense).not.toHaveProperty('countedRound');
    expect(released.play.paladin?.effects?.sacredWeapon).not.toHaveProperty('countedRound');
    expect(released.play.paladin?.effects?.sense?.rounds).toBe(100);
  }, 25_000);

  test('a retained Divine Shield still owns its roll, effect and board reaction. Redo and Rewind respect access, exact casts and later attacks', async () => {
    const made = await world(19, 'Holy|WoW');
    const { owner, gm, campaign, id, http } = made;
    const shield = (await warcraftSpells())('Divine Shield');
    const base = await made.levelTo(19, [shield]);
    const boon = 'Boon of Spell Recall';
    const feats = (pinned('feats.json') as { feat: { name: string; source: string }[] }).feat;
    await made.load({ feats: feats.filter(row => row.name === boon && row.source === 'XPHB') });
    const option = await made.option('feat', boon);
    const learned = await made.saved([made.asks(base, option, [picks('ability-1', ['cha', 'Charisma'])])]);
    expect(recall.pcSpellRecall(learned.build)).toBe('active');
    const preparation = await made.change(learned, prepare(learned, shield.id));
    await made.act(preparation, { kind: 'turn', step: 'start' });
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Recollection', gm_notes: [],
    }, gm.user);
    const board = await scriptedEncounterClient(await server.connect('/encounter', gm.token), encounterId, gm.user.username);
    const history = async (token = gm.token) => (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    const batch = await asToken(http.post('/api/dnd5e/entities/batch'), gm.token).send({ entityIds: [id] }).expect(200);
    const { controllerUserIds, controllerRevision } = (batch.body as { entities: PcSheet['entity'][] }).entities[0];
    const advance = async () => {
      const before = board.state.version;
      await board.send(turnRequest(board.state, (await history()).runId, [{ controllerUserIds: controllerUserIds!, controllerRevision: controllerRevision! }]));
      await board.waitForVersion(before + 1);
      return made.read();
    };
    await board.send(addEntity(id));
    await board.send({ type: 'startCombat', values: {} });
    await board.waitForVersion(2);
    const player = await scriptedEncounterClient(await server.connect('/encounter', owner.token), encounterId, owner.user.username);
    const respond = async (pc: PcSheet) => {
      const authority = pc.context.authority;
      if (authority.kind !== 'live') throw new Error('Expected a live sheet.');
      const spell = pc.calculated.spells.find(row => row.id === shield.id)!;
      const { build, play } = pc.revisions;
      const request = encounterRequest([{ type: 'useReaction', values: {
        key: `spell:${spell.sourceId}:${spell.id}`, targetId: authority.instanceId, override: false,
        payment: { kind: 'slot', poolId: 'slot:4' }, expected: { build, play, reaction: reactionSeen(board.state, authority.instanceId) },
      } }], { encounterId, baseVersion: authority.operationVersion });
      expect(await emitWithAck(player.socket, 'encounter:request', request)).toEqual({ success: true });
      await board.waitForVersion(authority.operationVersion + 1);
      return made.read();
    };
    const opening = await advance();
    const first = (await history()).entries.find(entry => entry.version === board.state.version)!;
    const attack = await made.act(opening, { kind: 'attack', weapon: 'unarmed', target: { name: 'Wolf', feet: 5 },
      mode: 'normal', grip: 'one', result: 'miss', dice: [], revision: opening.inventory.revision });
    const d4 = vi.fn((_sides: number) => 4).mockReturnValueOnce(1);
    const resolve = recall.pcResolveSpellRecall;
    const spy = vi.spyOn(recall, 'pcResolveSpellRecall').mockImplementation((build, before, after, pool, revision, spell, draw) =>
      resolve(build, before, after, pool, revision, spell, draw && d4));
    try {
      const paid = await respond(attack);
      expect(paid.play.spellRecall).toMatchObject({ retained: false, roll: 1 });
      expect(paid.play.paladin?.slotCast).toBe(true);
      const expired = await advance();
      expect(expired.play.paladin?.spells).toEqual([]);
      const retained = await respond(expired);
      expect(retained.play.spellRecall).toMatchObject({ retained: true, roll: 4 });
      expect(retained.play.spent['slot:4']).toBe(1);
      expect(retained.play.paladin?.slotCast).toBeUndefined();
      expect(retained.context.authority).toMatchObject({ combat: { reactionSpent: true } });
      const latest = board.state.version;
      const preview = async () => {
        const entry = (await history(owner.token)).entries.find(entry => entry.version === latest)!;
        expect(entry.use).toMatchObject({ name: 'Divine Shield', costs: [], spellRecall: { retained: true } });
        if (!entry.correction?.ok) throw new Error(JSON.stringify(entry.correction));
        expect(JSON.stringify(entry.correction.preview)).not.toMatch(/paladin|kept|recall|slot:4/i);
        return entry.correction.preview;
      };
      const correct = async (values: Awaited<ReturnType<typeof preview>>) => emitWithAck(player.socket, 'encounter:request',
        encounterRequest([{ type: 'history', values }], { encounterId, baseVersion: values.version }));
      expect(await correct(await preview())).toEqual({ success: true });
      const undone = await made.read();
      expect(undone.play.paladin).toEqual(expired.play.paladin);
      expect(undone.play.spellRecall).toEqual(paid.play.spellRecall);
      expect(undone.play.spent['slot:4']).toBe(1);
      expect(await correct(await preview())).toEqual({ success: true });
      const redone = await made.read();
      expect(redone.play.paladin).toEqual(retained.play.paladin);
      expect(redone.play.spellRecall).toEqual(retained.play.spellRecall);
      const suffix = async (kind: 'rewind' | 'redo') => {
        const result = (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history/${first.operationId}/rewind-preview`), gm.token)
          .query({ kind }).expect(200)).body as RewindPreview;
        if (!result.ok) throw new Error(JSON.stringify(result));
        expect(JSON.stringify(result.preview)).not.toMatch(/paladin\/|keptFields|wizard\//);
        await board.send({ type: 'history', values: result.preview }, result.preview.version);
        return made.read();
      };
      const reset = await suffix('rewind');
      expect(reset.play.spent['slot:4']).toBe(1);
      expect(reset.play.paladin?.spells).toEqual([]);
      expect(reset.play.spellRecall).toEqual(paid.play.spellRecall);
      const replayed = await suffix('redo');
      expect(replayed.play.paladin).toEqual(retained.play.paladin);
      expect(replayed.play.spellRecall).toEqual(retained.play.spellRecall);
      expect(d4.mock.calls).toEqual([[4], [4]]);
      const allowed = await preview();
      await asToken(http.put(`/api/dnd5e/entities/${id}/controllers`), gm.token).send({ userIds: [] }).expect(200);
      expect(await correct(allowed)).toMatchObject({ success: false });
      expect(JSON.stringify(player.state)).not.toMatch(/paladinCast|turnRevision|Immune to all damage|slot:4/);
    } finally {
      spy.mockRestore();
    }
  }, 35_000);

  test('a bound Holy Paladin takes one turn in a group. A second copy, manual Start and history cannot tick the shield', async () => {
    const made = await world(17, 'Holy|WoW');
    const { owner, gm, campaign, id, http } = made;
    const shield = (await warcraftSpells())('Divine Shield');
    const base = await made.levelTo(17, [shield]);
    const preparation = await made.change(base, prepare(base, shield.id));
    const tracking = await made.act(preparation, { kind: 'turn', step: 'start' });
    const sensed = await made.act(tracking, { kind: 'sense' });
    expect(sensed.play.paladin?.effects?.sense?.rounds).toBe(100);
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Eastern Plaguelands', gm_notes: [],
    }, gm.user);
    const board = await scriptedEncounterClient(await server.connect('/encounter', gm.token), encounterId, gm.user.username);
    const history = async () => (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), gm.token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    const batch = await asToken(http.post('/api/dnd5e/entities/batch'), gm.token).send({ entityIds: [id] }).expect(200);
    const { controllerUserIds, controllerRevision } = (batch.body as { entities: PcSheet['entity'][] }).entities[0];
    const controller = { controllerUserIds: controllerUserIds!, controllerRevision: controllerRevision! };
    await board.send([id, id, id].map(addEntity));
    await board.waitForVersion(1);
    await board.send({ type: 'roster', values: { expectedVersion: board.state.version,
      command: { type: 'group', memberIds: [0, 1], name: 'Vanguard', rollerId: 0 } } });
    await board.send({ type: 'startCombat', values: {} });
    const player = await scriptedEncounterClient(await server.connect('/encounter', owner.token), encounterId, owner.user.username);
    const open = await made.read();
    expect(open.context.authority).toMatchObject({ kind: 'live', instanceId: 0, combat: { ownTurn: true } });
    expect(open.play.paladin?.effects?.sense?.rounds).toBe(100);
    expect(open.play.paladin?.turn).toEqual({});
    const respond = async (pc: PcSheet) => {
      const authority = pc.context.authority;
      if (authority.kind !== 'live') throw new Error('Expected the board to own vitals.');
      const { build, play } = pc.revisions;
      const spell = pc.calculated.spells.find(row => row.id === shield.id)!;
      await player.send({ type: 'useReaction', values: {
        key: `spell:${spell.sourceId}:${spell.id}`, targetId: authority.instanceId, override: false,
        payment: { kind: 'slot', poolId: 'slot:4' }, expected: { build, play, reaction: reactionSeen(board.state, authority.instanceId) },
      } }, authority.operationVersion);
      await board.waitForVersion(authority.operationVersion + 1);
      return made.read();
    };
    const saved = await respond(open);
    const effect = saved.play.paladin?.spells?.find(effect => effect.name === 'Divine Shield');
    expect(effect?.rounds).toBe(1);
    await made.act(saved, { kind: 'turn', step: 'start' }, 409);
    const reaction = (await history()).entries.find(row => row.use?.name === 'Divine Shield')!;
    const advance = async (count: number) => {
      const before = board.state.version;
      await board.send(turnRequest(board.state, (await history()).runId, Array(count).fill(controller)));
      await board.waitForVersion(before + 1);
      return made.read();
    };
    const copy = await advance(2);
    expect(copy.context.authority).toMatchObject({ combat: { ownTurn: false } });
    expect(copy.play.paladin).toMatchObject({ offTurn: true, slotCast: true, effects: { sense: { rounds: 100 } }, spells: [effect] });
    const expired = await advance(1);
    const advanced = board.state.version;
    expect(expired.play.paladin).toMatchObject({ turn: {}, effects: { sense: { rounds: 99 } }, spells: [] });
    expect(expired.play.paladin?.slotCast).toBeUndefined();
    expect(expired.play.spent['slot:4']).toBe(1);
    const correct = async () => {
      const current = await history();
      expect(JSON.stringify(current)).not.toMatch(/paladinCast|turnRevision|Immune to all damage/);
      const correction = current.entries.find(row => row.version === advanced)?.correction;
      if (!correction?.ok) throw new Error(`Turn correction unavailable ${JSON.stringify(correction)}`);
      await board.send({ type: 'history', values: correction.preview }, correction.preview.version);
      return made.read();
    };
    expect((await correct()).play.paladin).toEqual(copy.play.paladin);
    expect((await correct()).play.paladin).toEqual(expired.play.paladin);
    const suffix = async (kind: 'rewind' | 'redo') => {
      const preview = (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history/${reaction.operationId}/rewind-preview`), gm.token)
        .query({ kind }).expect(200)).body as RewindPreview;
      if (!preview.ok) throw new Error(`Cannot restore the range ${JSON.stringify(preview)}`);
      await board.send({ type: 'history', values: preview.preview }, preview.preview.version);
      return made.read();
    };
    const undone = await suffix('rewind');
    expect(undone.play.paladin).toEqual(open.play.paladin);
    expect(undone.play.spent['slot:4']).toBeUndefined();
    const redone = await suffix('redo');
    expect(redone.play.paladin).toEqual(expired.play.paladin);
    expect(redone.play.spent['slot:4']).toBe(1);
    const later = await respond(redone);
    const newer = later.play.paladin?.spells?.find(row => row.name === 'Divine Shield');
    expect(newer?.revision).toBeGreaterThan(effect!.revision!);
    const correction = (await history()).entries.find(row => row.version === advanced)?.correction;
    expect(correction?.ok).toBe(false);
    expect((await made.read()).play.paladin?.spells).toEqual([newer]);
    expect(JSON.stringify(player.state)).not.toMatch(/paladinCast|turnRevision|Immune to all damage/);
  }, 25_000);

  test('the locked board distinguishes own and enemy turns. Undo and Redo move the mark, slot and its allowance together', async () => {
    const made = await world(9, 'Redemption|XGE');
    const { owner, gm, campaign, id, http } = made;
    await made.createSpell('Counterspell', false, 3, false, 'PHB', ['Wizard'], 'reaction');
    await made.createSpell('Sleep', false, 1, false, 'PHB', ['Wizard']);
    await made.levelTo(9);
    const guard = (await asToken(http.post('/api/dnd5e/entities'), gm.token).send({
      data: { role: 'creature', name: 'Guard', hp: 18 }, placement: { campaignIds: null, hidden: false },
    }).expect(201)).body.entity.templateId as number;
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Churchyard', gm_notes: [],
    }, gm.user);
    const join = async (account: typeof gm) => scriptedEncounterClient(await server.connect('/encounter', account.token), encounterId, account.user.username);
    const board = await join(gm);
    await board.send([id, guard].map(addEntity));
    await board.send({ type: 'startCombat', values: {} });
    const player = await join(owner);
    const pc = await made.act(await made.read(), { kind: 'turn', step: 'start' });
    const reaction = pc.calculated.spells.find(row => row.name === 'Counterspell')!;
    const ordinary = pc.calculated.spells.find(row => row.name === 'Sleep')!;
    const payment = { kind: 'slot', poolId: 'slot:3' } as const;
    const respond = async (current: PcSheet) => {
      const authority = current.context.authority;
      if (authority.kind !== 'live') throw new Error('Expected a live sheet.');
      const { build, play } = current.revisions;
      return emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'useReaction', values: {
        key: `spell:${reaction.sourceId}:${reaction.id}`, targetId: authority.instanceId, override: false,
        payment, expected: { build, play, reaction: reactionSeen(board.state, authority.instanceId) },
      } }], { encounterId, baseVersion: authority.operationVersion }));
    };
    const history = async () => (await asToken(http.get(`/api/dnd5e/encounters/${encounterId}/history`), owner.token)
      .query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
    const correct = async () => {
      const entry = (await history()).entries.find(row => row.use?.name === 'Counterspell' && row.correction?.ok);
      if (!entry?.correction?.ok) throw new Error('Counterspell cannot be corrected.');
      const { preview } = entry.correction;
      expect(await emitWithAck(player.socket, 'encounter:request', encounterRequest([{ type: 'history', values: preview }],
        { encounterId, baseVersion: preview.version }))).toEqual({ success: true });
      return made.read();
    };
    await made.command({ kind: 'cast', sourceId: reaction.sourceId, spellId: reaction.id, payment, expected: pc.revisions }).expect(409);
    expect(await respond(pc)).toEqual({ success: true });
    const paid = await made.read();
    expect(paid.play.spent['slot:3']).toBe(1);
    expect(paid.play.paladin?.slotCast).toBe(true);
    expect(paid.play.paladin?.slotRevision).toBeUndefined();
    expect(paid.play.paladin?.turnRevision).toBeUndefined();
    expect(paid.context.authority).toMatchObject({ combat: { reactionSpent: true } });
    const undo = await correct();
    expect(undo.play.paladin?.slotCast).toBeUndefined();
    expect(undo.play.spent['slot:3']).toBeUndefined();
    expect(undo.context.authority).toMatchObject({ combat: { reactionSpent: false } });
    const redo = await correct();
    expect(redo.play.paladin?.slotCast).toBe(true);
    expect(redo.play.spent['slot:3']).toBe(1);
    const own = await made.change(await correct(), { kind: 'cast', sourceId: ordinary.sourceId, spellId: ordinary.id,
      payment: { kind: 'slot', poolId: 'slot:1' } });
    expect(await respond(own)).toMatchObject({ success: false });
    const ended = await made.act(own, { kind: 'turn', step: 'end' });
    expect(await respond(ended)).toMatchObject({ success: false });
    if (ended.context.authority.kind !== 'live') throw new Error('Expected a live sheet.');
    await board.waitForVersion(ended.context.authority.operationVersion);
    const batch = await asToken(http.post('/api/dnd5e/entities/batch'), gm.token).send({ entityIds: [id] }).expect(200);
    const { controllerUserIds, controllerRevision } = (batch.body as { entities: PcSheet['entity'][] }).entities[0];
    await board.send(turnRequest(board.state, (await history()).runId, [{ controllerUserIds: controllerUserIds!, controllerRevision: controllerRevision! }]));
    const enemy = await made.read();
    expect(await respond(enemy)).toEqual({ success: true });
    const spent = await made.read();
    expect(spent.play.spent).toMatchObject({ 'slot:1': 1, 'slot:3': 1 });
    expect(await respond(spent)).toMatchObject({ success: false });
    const reverted = await correct();
    expect(reverted.play.spent['slot:3']).toBeUndefined();
    expect(reverted.play.spent['slot:1']).toBe(1);
    expect(reverted.play.paladin?.slotCast).toBe(true);
  }, 25_000);

  test('Death Knight temporary maximum, paid healing, saves and excess HP survive reload only with the same spell', async () => {
    const made = await world(5, 'Ebon Blade|WoW');
    const ready = await made.change(await made.levelTo(5), rest('long'));
    const base = ready.entity.hp;
    const marked = await made.act(ready, { kind: 'inscribe', weapon: 'weapon:maul', rune: 'Blood', held: true });
    const printed = marked.calculated.spells.find(row => row.name.toLowerCase() === 'vampiric blood')!;
    const cast = { sourceId: printed.sourceId, spellId: printed.id, payment: { kind: 'slot', poolId: 'slot:2' } } as const;
    const active = await made.change(marked, { kind: 'cast', ...cast });
    expect(active.entity.hp).toBe(base);
    expect(active.vitals).toMatchObject({ maxHp: base + 10, currentHp: base });
    expect(active.play.spent['slot:2']).toBe(1);
    const coil = { kind: 'deathCoil', dice: 1, roll: 1, result: 'healed', visible: true, undead: true, target: self } satisfies PaladinAction;
    const healed = await made.act(active, coil);
    const extra = healed.play.paladin?.spells?.[0].blood?.extra;
    expect(extra).toBeGreaterThanOrEqual(2);
    expect(extra).toBeLessThanOrEqual(12);
    expect(healed.vitals.currentHp).toBe(base + Math.min(10, 1 + extra!));
    const revised = await made.change(healed, { kind: 'setHp', hp: base + 4 });
    expect(revised.vitals.currentHp).toBe(base + 4);
    const topped = await made.act(revised, { kind: 'vampiricHeal', healing: 1, extra: 4 });
    expect(topped.vitals.currentHp).toBe(base + 9);
    expect(topped.play.paladin?.spells?.[0].blood).toEqual({ rank: 2, above: 9, extra: 4 });
    const damaged = await made.change(topped, { kind: 'damage', amount: 2 + topped.vitals.tempHp });
    expect(damaged.vitals.currentHp).toBe(base + 7);
    expect(damaged.play.paladin?.spells?.[0].saves).toHaveLength(1);
    const ended = await made.act(damaged, { kind: 'focusSave', total: 0 });
    expect(ended.vitals).toMatchObject({ maxHp: base, currentHp: base });
    expect(ended.entity.hp).toBe(base);
    expect(ended.play.paladin?.spells).toEqual([]);
    expect((await made.unchanged()).after.vitals).toEqual(ended.vitals);
  });

  async function bloodEncounter() {
    const made = await world(5, 'Ebon Blade|WoW');
    const { gm, campaign, id } = made;
    const ready = await made.change(await made.levelTo(5), rest('long'));
    const base = ready.entity.hp;
    const marked = await made.act(ready, { kind: 'inscribe', weapon: 'weapon:maul', rune: 'Blood', held: true });
    const pc = await made.change(marked, { kind: 'setTempHp', hp: 0 });
    const printed = pc.calculated.spells.find(row => row.name.toLowerCase() === 'vampiric blood')!;
    const cast = { kind: 'cast', sourceId: printed.sourceId, spellId: printed.id, payment: { kind: 'slot', poolId: 'slot:1' } };
    const server = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: campaign.id, name: 'Frozen pass', gm_notes: [],
    }, gm.user);
    const board = await scriptedEncounterClient(await server.connect('/encounter', gm.token), encounterId, gm.user.username);
    const apply = async (event: Parameters<typeof board.send>[0]) => {
      const version = board.state.version;
      await board.send(event);
      await board.waitForVersion(version + 1);
      return made.read();
    };
    const start = { type: 'startCombat', values: {} } as const;
    return { made, pc, base, cast, id, board, apply, start, encounterId };
  }

  test('Death Knight takes Vampiric Blood into combat on one copy. End returns the reserve, Reset discards board damage and neither raises permanent HP', async () => {
    const { made, pc, base, cast, id, board, apply, start, encounterId } = await bloodEncounter();
    const active = await made.change(pc, cast);
    const before = await made.act(active, { kind: 'vampiricHeal', healing: 3, extra: 4 });
    expect(before.vitals).toMatchObject({ currentHp: base + 7, maxHp: base + 10 });
    const damage = { type: 'damage', values: { targetId: 0, amount: 5 } } as const;
    await apply([addEntity(id), addEntity(id)]);
    expect(board.state.entityStates[0]).toMatchObject({ currentHp: base + 7, maxHp: base + 10 });
    expect(board.state.entityStates[1].maxHp).toBe(base);
    const joined = await apply(start);
    expect(joined.context.authority).toMatchObject({ kind: 'live', instanceId: 0 });
    expect(joined.vitals).toMatchObject({ currentHp: base + 7, maxHp: base + 10 });
    expect(board.state.entityStates[1].maxHp).not.toBe(base + 10);
    const hurt = await apply(damage);
    expect(hurt.vitals.currentHp).toBe(base + 2);
    const released = await apply(await reviewed(encounterId, 'endCombat'));
    expect(released.entity.hp).toBe(base);
    expect(released.revisions.build).toBe(before.revisions.build);
    expect(released.play.paladin?.bloodMaximum).toBeUndefined();
    expect(released.play.paladin?.spells?.[0].blood?.above).toBe(2);
    expect(released.vitals).toMatchObject({ currentHp: base + 2, maxHp: base + 10 });
    await apply(await reviewed(encounterId, 'resetEncounter'));
    await apply(start);
    expect((await apply(damage)).vitals.currentHp).toBe(base - 3);
    const reset = await apply(await reviewed(encounterId, 'resetEncounter'));
    expect(reset.vitals).toMatchObject({ currentHp: base + 2, maxHp: base + 10 });
    expect(reset.play.paladin?.bloodMaximum).toBeUndefined();
    expect(board.state.entityStates[0]).toMatchObject({ currentHp: base + 2, maxHp: base + 10 });
    await apply({ type: 'setCurrentHp', values: { targetId: 0, hp: base - 3 } });
    expect((await apply(start)).vitals).toMatchObject({ currentHp: base - 3, maxHp: base + 10 });
    await apply(await reviewed(encounterId, 'resetEncounter'));
    await apply({ type: 'setHp', values: { targetId: 0, hp: base } });
    expect((await apply(start)).vitals).toMatchObject({ currentHp: base, maxHp: base });
    await apply(await reviewed(encounterId, 'resetEncounter'));
    await apply({ type: 'removeEntity', values: { instanceId: 0 } });
    const again = await apply(start);
    expect(again.context.authority).toMatchObject({ kind: 'live', instanceId: 1 });
    expect(again.vitals).toMatchObject({ currentHp: base + 2, maxHp: base + 10 });
    const partial = await apply({ type: 'setHp', values: { targetId: 1, hp: base + 2 } });
    await made.act(partial, { kind: 'endSpell', index: 0 });
    const ended = await apply(await reviewed(encounterId, 'endCombat'));
    expect(ended.vitals).toMatchObject({ currentHp: base, maxHp: base });
    expect(ended.play.paladin?.spells).toEqual([]);
    expect(ended.entity.hp).toBe(base);
    expect(ended.revisions.build).toBe(before.revisions.build);
  }, 35_000);

  test('Vampiric Blood seeds a promoted copy before a current HP edit and keeps the ceiling through deliberate setup corrections', async () => {
    const { made, pc, base, cast, id, board, apply, start, encounterId } = await bloodEncounter();
    await made.act(await made.change(pc, cast), { kind: 'vampiricHeal', healing: 3, extra: 4 });
    await apply([addEntity(id), addEntity(id)]);
    await apply({ type: 'removeEntity', values: { instanceId: 0 } });
    await apply({ type: 'setCurrentHp', values: { targetId: 1, hp: base + 5 } });
    const opening = { currentHp: base + 5, maxHp: base + 10 };
    expect(board.state.entityStates.find(row => row.instanceId === 1)).toMatchObject(opening);
    expect((await apply(start)).vitals).toMatchObject(opening);
    const end = async () => apply(await reviewed(encounterId, 'endCombat'));
    const released = await end();
    expect(released.entity.hp).toBe(base);
    expect(released.vitals).toMatchObject(opening);

    const setMax = (hp: number) => apply({ type: 'setHp', values: { targetId: 1, hp } });
    const restart = async (hp: number) => {
      await apply(await reviewed(encounterId, 'resetEncounter'));
      await setMax(hp);
      return apply(start);
    };
    const corrected = await restart(base);
    expect(corrected.vitals).toMatchObject({ currentHp: base, maxHp: base });
    expect(corrected.play.paladin?.bloodMaximum).toBe(base + 10);
    await setMax(base + 10);
    expect((await end()).entity.hp).toBe(base);

    const partial = await restart(base + 4);
    expect(partial.vitals).toMatchObject({ currentHp: base + 4, maxHp: base + 4 });
    const saved = await end();
    expect(saved.entity.hp).toBe(base);
    expect(saved.vitals).toMatchObject({ currentHp: base + 4, maxHp: base + 10 });

    const outside = await restart(base + 15);
    expect(outside.play.paladin?.bloodMaximum).toBeUndefined();
    expect((await end()).entity.hp).toBe(base + 15);
  }, 35_000);

  test('Vampiric Blood cast during combat keeps the original maximum if the GM enters current HP first', async () => {
    const { made, base, cast, id, board, apply, start, encounterId } = await bloodEncounter();
    await apply(addEntity(id));
    const live = await made.change(await apply(start), cast);
    expect(live.play.paladin?.bloodMaximum).toBe(base + 10);
    // A hit can end concentration before either board value is entered.
    const down = await apply({ type: 'damage', values: { targetId: 0, amount: base } });
    expect(down.play.paladin?.bloodMaximum).toBeUndefined();
    const version = board.state.version;
    const path = `/api/dnd5e/encounters/${encounterId}/history`;
    const correction = async () => {
      const history = (await asToken(made.http.get(path), made.gm.token).query({ mine: 0, undone: 'show' }).expect(200)).body as EncounterHistory;
      expect(JSON.stringify(history)).not.toMatch(/bloodMaximum|bloodReleasedAt|Vampiric Blood/);
      const hit = history.entries.find(row => row.version === version);
      if (!hit?.correction?.ok) throw new Error('Missing hit correction');
      return { operationId: hit.operationId, preview: hit.correction.preview };
    };
    const hit = await correction();
    expect((await apply({ type: 'history', values: hit.preview })).play.paladin).toEqual(live.play.paladin);
    expect((await apply({ type: 'history', values: (await correction()).preview })).play.paladin).toEqual(down.play.paladin);
    const preview = (await asToken(made.http.get(`${path}/${hit.operationId}/rewind-preview`), made.gm.token)
      .query({ kind: 'rewind' }).expect(200)).body as RewindPreview;
    if (!preview.ok) throw new Error('Missing range correction');
    const back = await apply({ type: 'history', values: preview.preview });
    expect(back.play.paladin).toEqual(live.play.paladin);
    expect(back.vitals).toEqual(live.vitals);
    await made.act(back, { kind: 'vampiricHeal', healing: 3, extra: 4 });
    await apply({ type: 'setHp', values: { targetId: 0, hp: base + 7 } });
    const kept = await apply(await reviewed(encounterId, 'endCombat'));
    expect(kept.entity.hp).toBe(base);
    expect(kept.vitals).toMatchObject({ currentHp: base + 7, maxHp: base + 10 });
    expect(kept.play.paladin?.bloodMaximum).toBeUndefined();
    expect(kept.play.paladin?.bloodReleasedAt).toBeUndefined();
  }, 35_000);

  test('Death Knight Blood mastery pairs direct HP loss with its named reaction, pool and player correction', async () => {
    const made = await world(15, 'Ebon Blade|WoW');
    const { owner, gm, campaign, id, http } = made;
    const ready = await made.change(await made.levelTo(15), rest('long'));
    const charged = await made.act(ready, { kind: 'inscribe', weapon: 'weapon:maul', rune: 'Blood', held: true });
    expect(charged.vitals.tempHp).toBeGreaterThan(0);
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

  test.each(['class', 'amulet'])('the live board pays for Rebuke the Violent with the %s, rejects a separate reaction and undoes payment', async payer => {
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
    await made.act(pc, { kind: 'reaction', triggered: true, reaction: { rule: 'violent', damage: 11,
      attacker: { name: 'Imp', feet: 30 }, saved: true } }, 409);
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

  test('Elder Champion checks the casting time in the catalog, charges a slot and drops its effect on undo', async () => {
    const made = await world(20, 'Ancients|XPHB');
    await made.createSpell('Speak with Animals', false, 1, true, 'XPHB', ['Druid']);
    const twenty = await made.levelTo(20);
    const swift = (name: string) => {
      const spell = twenty.calculated.spells.find(entry => entry.name.toLowerCase() === name)!;
      return { kind: 'swift', cast: { sourceId: spell.sourceId, spellId: spell.id, payment: { kind: 'slot', poolId: 'slot:1' } } } as const;
    };
    const use = { kind: 'capstone', rule: 'elder', mode: 'activate' } as const;
    const regain = { ...use, mode: 'restore', slotId: 'slot:5' } as const;
    await made.act(twenty, regain, 409);
    const active = await made.act(twenty, use);
    await made.act(active, swift('divine smite'), 409);
    const cast = await made.act(active, swift('speak with animals'));
    expect(cast.play.spent['slot:1']).toBe(1);
    expect(remaining(cast, 'elder-champion')).toBe(0);
    await made.act(cast, { ...regain, slotId: 'slot:4' }, 409);
    const ready = await made.act(cast, regain);
    expect(remaining(ready, 'elder-champion')).toBe(1);
    expect(ready.play.spent['slot:5']).toBe(1);
    const undo = await made.undo(20, made.details);
    expect(undo.play.paladin?.effects?.elder).toBeUndefined();
    await made.act(undo, use, 409);
  });

  test('a legacy Crown on the revised class resolves saves independently and drops its challenge when stunned', async () => {
    const made = await world(4, 'Crown|SCAG');
    const four = await made.levelTo(4);
    const challenge = { kind: 'group', rule: 'challenge', confirmed: true,
      targets: [{ name: 'First', feet: 30 }, { name: 'Next', feet: 10 }] } satisfies PaladinAction;
    await made.act(four, { ...challenge, confirmed: false }, 409);
    const paid = await made.act(four, challenge);
    expect(remaining(paid, 'channel-divinity')).toBe(1);
    const failed = await made.act(paid, { kind: 'resolve', group: 0, target: 'First', result: 'failed' });
    const saved = await made.act(failed, { kind: 'resolve', group: 0, target: 'Next', result: 'saved' });
    const short = await made.change(saved, rest('short'));
    expect(short.play.paladin?.groups?.[0].targets).toEqual([{ name: 'First', pending: false }]);
    expect(remaining(short, 'channel-divinity')).toBe(2);
    const awake = await made.change(short, { kind: 'rest', rest: { kind: 'long', completed: true, paladinAwake: true } });
    expect(awake.play.paladin?.groups).toEqual(short.play.paladin?.groups);
    const slept = await made.change(awake, rest('long'));
    expect(slept.play.paladin?.groups).toEqual([]);
    const again = await made.act(slept, challenge);
    const stunned = await made.change(again, { kind: 'setConditions', conditions: [{ id: 's', name: 'Stunned' }] });
    expect(stunned.play.paladin?.groups).toEqual([]);
  });

  test.each(['Glory|XPHB', 'Noble Genies|FRHoF'])('%s charges its Channel rider and free cast atomically', async oath => {
    const made = await world(11, oath);
    const pc = await made.levelTo(11);
    const smite = pc.calculated.spells.find(spell => spell.name.toLowerCase() === 'divine smite')!;
    const cast = { spellId: smite.id, sourceId: smite.sourceId, payment: { kind: 'freeUse', poolId: smite.rights!.poolId! } } as const;
    const hit = { kind: 'strike', hit: 'thrown', foe: 'undead', critical: true, target: 'Wight', cast } as const;
    const invalid = await made.act(pc, { ...hit, rider: { kind: 'efreeti', second: { name: 'Wight', feet: 5 }, visible: true } }, 409);
    expect(invalid.revisions).toEqual(pc.revisions);
    const glory = oath.startsWith('Glory');
    const paid = await made.act(pc, { ...hit, rider: glory
      ? { kind: 'inspiring', rolled: 10, shares: [{ name: 'Me', feet: 0, hp: 21, self: true }] }
      : { kind: 'djinni', feet: 20, unoccupied: true, visible: true } });
    expect(paid.play.paladin?.last?.lines).toContain('Wight · 6d8 radiant (critical)');
    expect(paid.calculated.pools.find(pool => pool.id === cast.payment.poolId)?.current).toBe(0);
    expect(remaining(paid, 'channel-divinity')).toBe(2);
    expect(paid.vitals.tempHp).toBe(glory ? 21 : pc.vitals.tempHp);
    expect(paid.play.paladin?.effects?.djinni?.rounds).toBe(glory ? undefined : 2);
    await made.act(paid, hit, 409);
  });

  test('Glory needs the decision before replacing existing temporary HP, even with a smaller amount', async () => {
    const made = await world(11, 'Glory|XPHB');
    const pc = await made.change(await made.levelTo(11), { kind: 'setTempHp', hp: 21 });
    const smite = pc.calculated.spells.find(spell => spell.name.toLowerCase() === 'divine smite')!;
    const share = { name: 'Me', feet: 0, hp: 13, self: true };
    const hit = { kind: 'strike', hit: 'thrown', foe: 'undead', critical: true, target: 'Wight',
      cast: { spellId: smite.id, sourceId: smite.sourceId, payment: { kind: 'slot', poolId: 'slot:1' } },
      rider: { kind: 'inspiring', rolled: 2, shares: [share] } } satisfies PaladinAction;
    await made.act(pc, hit, 409);
    await made.command({ kind: 'paladin', action: hit, replacedTempHp: true, expected: pc.revisions }).expect(400);
    const replaced = await made.act(pc, { ...hit, rider: { ...hit.rider, shares: [{ ...share, temporary: 'replace' }] } });
    expect(replaced.vitals.tempHp).toBe(13);
    expect(remaining(replaced, 'channel-divinity')).toBe(2);
    expect(replaced.play).not.toHaveProperty('replacedTempHp');
  });

  test('a hidden option keeps its effect on its owner without exposing a catalog ID. A custom copy cannot acquire that mark', async () => {
    const made = await world(3);
    const pc = await made.levelTo(3);
    const sense = paladinOf(pc.build)!.traits.sense!;
    await made.hide(sense.source.catalogId!, true).expect(200);
    const hidden = await made.read();
    expect(paladinOf(hidden.build)?.traits.sense?.id).toBe(sense.id);
    expect(paladinOf(hidden.build)?.traits.sense?.source.catalogId).toBeUndefined();
    const used = await made.act(hidden, { kind: 'sense' });
    expect(remaining(used, 'channel-divinity')).toBe(1);
    const custom = await made.create({ kind: 'classFeature', name: 'Divine Sense', description: 'Another sense.', level: 1, metadata: { paladin: 'sense' } });
    // Round-trip the redacted sheet as its player. A GM would have read the full links.
    await made.save({ expectedRevision: used.revisions.build, build: used.build, acquire: [made.asks(used, custom)] }, made.owner.token).expect(200);
    const taken = await made.read();
    const copy = taken.build.features.find(row => row.source.catalogId === custom.id);
    expect(copy).toBeDefined();
    expect(copy!.source.applied ?? []).not.toContain('effect.paladin=sense');
    expect(paladinOf(taken.build)?.traits.sense?.id).toBe(sense.id);
  });

  test('a sustained spell queues a save after damage and the next visible concentration cast breaks it without tracking turns', async () => {
    const made = await world(9);
    const id = await learnable('Aura of Vitality', 'Bless');
    const vitality = { ...picked('Aura of Vitality', id('Aura of Vitality')), level: 3 };
    const nine = await made.levelTo(9, [vitality, picked('Bless', id('Bless'))]);
    const first = await made.change(nine, prepare(nine, vitality.id));
    const ready = await made.change(first, prepare(first, 'bless'));
    const spell = ready.calculated.spells.find(entry => entry.id === vitality.id)!;
    const active = await made.act(ready, { kind: 'spellHeal', targets: [], cast: {
      spellId: spell.id, sourceId: spell.sourceId, payment: { kind: 'slot', poolId: 'slot:3' },
    } });
    const hurt = await made.change(active, { kind: 'damage', amount: 2 });
    expect(hurt.play.paladin?.spells).toMatchObject([{ name: 'Aura of Vitality', saves: [10] }]);
    const held = await made.act(hurt, { kind: 'focusSave', total: 10 });
    const bless = ready.calculated.spells.find(entry => entry.id === 'bless')!;
    const replaced = await made.change(held, { kind: 'cast', sourceId: bless.sourceId, spellId: bless.id, payment: { kind: 'slot', poolId: 'slot:1' } });
    expect(replaced.play.paladin?.spells).toEqual([]);
    expect(replaced.play.spent).toMatchObject({ 'slot:1': 1, 'slot:3': 1 });
  }, 20_000);

  test('imported Holy healing spells apply the real cap, visible dice, Beacon, Hit Dice and recovery in one revision', async () => {
    const made = await world(9, 'Holy|WoW');
    const spells = await learnable('Healing Word', 'Prayer of Healing');
    const early = await made.levelTo(9);
    const hurt = await made.change(early, { kind: 'setHp', hp: 1 });
    const active = await made.act(hurt, { kind: 'beacon', ally: { name: 'Sister', feet: 35 } });
    const heal = (name: string, level: 1 | 2) => {
      const spell = active.calculated.spells.find(row => row.spellId === spells(name))!;
      return { kind: 'spellHeal', confirmed: true, cast: { spellId: spell.id, sourceId: spell.sourceId,
        payment: { kind: 'slot', poolId: `slot:${level}` } } } as const;
    };
    const healing = heal('Healing Word', 1);
    await made.act(active, { ...healing, targets: [{ target: self, rolled: 6 }] }, 409);
    const paid = { ...healing, targets: [{ target: self, rolled: 4, light: 2 }] };
    const first = await made.act(active, paid);
    expect(first.vitals.currentHp).toBe(7);
    expect(first.play.paladin?.last?.lines).toContain('Beacon · Sister regains 3 HP');
    expect(first.revisions.play).toBe(active.revisions.play + 1);
    expect(first.play.spent['slot:1']).toBe(1);
    await made.act(active, paid, 409);
    const die = first.calculated.pools.find(row => row.kind === 'hitDie')!;
    const prayer = { ...heal('Prayer of Healing', 2), targets: [{ target: self, rolled: 4, light: 1 }],
      prayer: { kind: 'short', completed: true, hitDice: [{ poolId: die.id, roll: 2 }] } } satisfies PaladinAction;
    const before = remaining(first, 'channel-divinity')!;
    await made.act(first, { ...prayer, prayer: { ...prayer.prayer, hitDice: [{ poolId: die.id, roll: 11 }] } }, 400);
    expect((await made.read()).revisions).toEqual(first.revisions);
    const rested = await made.act(first, prayer);
    expect(rested.revisions.play).toBe(first.revisions.play + 1);
    expect(rested.play.spent).toMatchObject({ [die.id]: 1, 'slot:1': 1, 'slot:2': 1 });
    expect(remaining(rested, 'channel-divinity')).toBe(before + 1);
    expect(rested.play.paladin).toMatchObject({ prayerUsed: true, effects: {} });
    expect(rested.vitals.currentHp).toBe(15);
    const repeat = { ...heal('Prayer of Healing', 2), targets: [{ target: self, rolled: 6 }] };
    await made.act(rested, repeat, 409);
    expect((await made.change(rested, rest('short'))).play.paladin?.prayerUsed).toBe(true);
    const after = await made.change(await made.read(), rest('long'));
    expect(after.play.paladin?.prayerUsed).toBeUndefined();
  }, 20_000);

  test('one write charges for each condition and the HP restored, with no partial spend, stale replay or invented cost', async () => {
    const made = await world(14);
    const first = await made.levelTo(1);
    const marked = await made.change(first, { kind: 'setConditions', conditions: [
      { id: 'v', name: 'poisoned' }, { id: 'b', name: 'Blinded' }, { id: 'x', name: 'Restrained' },
    ] });
    const hurt = await made.change(marked, { kind: 'damage', amount: 9 });
    const cleanse = { kind: 'hands', target: self, hp: 0, remove: ['Poisoned'] } satisfies PaladinAction;
    await made.act(hurt, { ...cleanse, remove: ['Blinded'] }, 409);
    await made.act(hurt, { ...cleanse, hp: 1 }, 409);
    await made.command({ kind: 'paladin', action: { ...cleanse, cost: 0 }, expected: hurt.revisions }).expect(400);
    const paid = await made.act(hurt, cleanse);
    expect(remaining(paid, 'lay-on-hands')).toBe(0);
    expect(paid.vitals.currentHp).toBe(hurt.vitals.currentHp);
    expect(paid.vitals.conditions.map(condition => condition.name)).toEqual(['Blinded', 'Restrained']);
    await made.act(hurt, cleanse, 409);
    const fourteen = await made.levelTo(14);
    expect(remaining(fourteen, 'lay-on-hands')).toBe(65);
    await made.act(fourteen, { ...cleanse, remove: ['Blinded', 'Blinded'] }, 409);
    const healed = await made.act(fourteen, { ...cleanse, remove: ['Blinded'], hp: 8 });
    expect(remaining(healed, 'lay-on-hands')).toBe(52);
    expect(healed.vitals.currentHp).toBe(fourteen.vitals.currentHp + 8);
    expect(healed.vitals.conditions).toEqual([{ id: 'x', name: 'Restrained' }]);
    expect(healed.revisions.play).toBe(fourteen.revisions.play + 1);
    expect(remaining(await made.change(healed, rest('long')), 'lay-on-hands')).toBe(70);
  });

  test('the aura follows current conditions and does not stack with a chosen Paladin. One Channel returns on a short rest', async () => {
    const made = await world(11);
    const pc = await made.levelTo(11);
    const save = pc.calculated.saves.dex;
    expect(save.grantedBy).toContainEqual({ source: 'Aura of Protection', amount: 1 });
    const other = await made.act(pc, { kind: 'protection', from: { name: 'Sarra', bonus: 4 } });
    expect(other.calculated.saves.dex.derived).toBe(save.derived + 3);
    const own = await made.act(other, { kind: 'protection' });
    const used = await made.act(await made.act(own, { kind: 'sense' }), { kind: 'sense' });
    expect(remaining(used, 'channel-divinity')).toBe(1);
    const stunned = await made.change(used, { kind: 'setConditions', conditions: [{ id: 's', name: 'Stunned' }] });
    expect(stunned.play.paladin?.effects?.sense).toBeUndefined();
    expect(stunned.calculated.saves.dex.derived).toBe(save.derived - 1);
    expect(stunned.calculated.defenses.conditionImmune).toHaveLength(0);
    await made.act(stunned, { kind: 'sense' }, 409);
    const back = await made.change(stunned, { kind: 'setConditions', conditions: [] });
    expect(back.calculated.saves.dex.derived).toBe(save.derived);
    const short = await made.change(back, rest('short'));
    expect(remaining(short, 'channel-divinity')).toBe(2);
    expect(remaining(await made.change(short, rest('long')), 'channel-divinity')).toBe(3);
  });

  test('the tracked Celestial receives healing and only its two counters can be corrected without recasting', async () => {
    const made = await world(5);
    const pc = await made.levelTo(5);
    const steed = pc.calculated.spells.find(entry => entry.name.toLowerCase() === 'find steed')!;
    const free = steed.rights!.poolId!;
    const summon = { kind: 'summon', form: 'Warhorse', type: 'Celestial', feet: 30, unoccupied: true,
      cast: { spellId: steed.id, sourceId: steed.sourceId, payment: { kind: 'freeUse', poolId: free } } } satisfies PaladinAction;
    const active = await made.act(await made.act(pc, { kind: 'turn', step: 'start' }), summon);
    const hurt = await made.act(active, { kind: 'steedHp', change: 'damage', amount: 19 });
    const target = { kind: 'steed', feet: 5 } as const;
    const hands = { kind: 'hands', target, hp: 3, remove: [] } satisfies PaladinAction;
    await made.act(hurt, { ...hands, target: { ...target, feet: 6 } }, 409);
    const touched = await made.act(hurt, hands);
    expect(remaining(touched, 'lay-on-hands')).toBe(22);
    expect(touched.play.paladin?.steed?.hp).toBe(9);
    const heal = { kind: 'touch', target: { ...target, feet: 0 }, feet: 0, rolled: 9 } satisfies PaladinAction;
    const healed = await made.act(touched, heal);
    expect(healed.play.paladin?.steed).toMatchObject({ hp: 20, used: true });
    expect(healed.vitals.currentHp).toBe(pc.vitals.currentHp);
    await made.act(healed, heal, 409);
    const rested = await made.act(healed, { kind: 'steedHp', change: 'die', amount: 3 });
    const restore = { kind: 'steedCounter', counter: 'ability', change: 'restore' } satisfies PaladinAction;
    await made.act(healed, restore, 409);
    const adjusted = await made.act(rested, restore);
    await made.act(adjusted, restore, 409);
    const corrected = await made.act(adjusted, { ...restore, counter: 'hitDie' });
    expect(corrected.play.paladin?.steed).toMatchObject({ hp: 25, used: false, diceSpent: 0 });
    expect(corrected.play.paladin?.turn).toEqual(touched.play.paladin?.turn);
    expect(corrected.play.spent).toEqual(touched.play.spent);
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
    const summon = { kind: 'summon', form: 'Elk', type: 'Fey', feet: 30, unoccupied: true,
      cast: { spellId: steed.id, sourceId: steed.sourceId, payment: { kind: 'freeUse', poolId: steed.rights!.poolId! } } } satisfies PaladinAction;
    await made.act(five, { ...summon, unoccupied: false }, 409);
    const onFoot = await made.act(five, summon);
    expect(onFoot.play.paladin?.steed).toMatchObject({ form: 'Elk', hp: 25, type: 'Fey', rank: 2 });
    const ridden = await made.act(onFoot, { kind: 'mount', riding: true, feet: 5 });
    const stepped = await made.act(ridden, { kind: 'step', feet: 60, unoccupied: true });
    await made.act(stepped, { kind: 'step', feet: 60, unoccupied: true }, 409);
    const twenty = await made.levelTo(20);
    expect(twenty.play.paladin?.steed).toMatchObject({ used: true, riding: true, hp: 25 });
    expect(paladinOf(twenty.build)?.traits).toMatchObject({ sacredWeapon: {}, nimbus: {}, restoring: {}, expansion: {} });
    const four = await made.undo(5, made.details);
    expect(four.play.paladin?.steed).toBeUndefined();
    expect(paladinOf(four.build)?.traits.steed).toBeUndefined();
    expect(four.calculated.pools.some(pool => pool.id === steed.rights!.poolId)).toBe(false);
    expect(four.calculated.pools.find(pool => pool.id === smite.rights!.poolId)?.current).toBe(0);
  });
});
