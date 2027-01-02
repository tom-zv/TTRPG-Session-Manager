import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { PcEligibilityPage } from 'shared/DTO/pcCatalog/eligibility.js';
import type { PcCatalogOptionDetail, PcCatalogPage } from 'shared/DTO/pcCatalog/types.js';
import type { PcBuild, PcClassId, PcSheet } from 'shared/DTO/pcSheets/types.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { pcCastingListIds } from 'shared/domain/encounters/dnd5e/pcAcquire/casting.js';
import { import5eToolsPcCatalog } from 'src/imports/5etools/5eToolsPcCatalogImportService.js';
import { buildPcCatalogImportPlan } from 'src/imports/5etools/convert/pc-catalog-converter.js';
import { createSourceFilter } from 'src/imports/5etools/convert/source-filter.js';
import { pcSpellListOwners } from 'shared/domain/encounters/dnd5e/pcSpellLists.js';
import { storePcBuild } from 'src/api/pcSheets/pcSheetModel.js';
import { dnd5ePool, withTransaction } from 'src/db.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { ID, setup } from '../../support/pcAcquireSetup.js';
import { picks, pinnedClasses, pinnedData, pinnedWorld, type PinnedRecords } from '../../support/pinnedPcCatalog.js';

// World of Warcraft classes against the pinned 5etools class files. Needs the importer's cache (CATALOG_CACHE, or
// server/.cache/5etools) and is skipped without it.

// A Death Knight with its own oath, and the 2024 Paladin with the borrowed one and another.
const OATHS = () => pinnedClasses(['deathknight', 'WoW', 'Ebon Blade|WoW'], ['paladin', 'XPHB', 'Vengeance|XPHB', 'Devotion|XPHB']);

const OTHER = 'second' as PcClassId;

// Each World of Warcraft class: the class it borrows from, its own subclasses and the borrowed ones, as the default
// selection offers them (a source other than WoW and XPHB is named). `older`: what keeping reprinted records adds.
const LOANS: Record<string, { from: string; own: string[]; lent: string[]; older?: string[] }> = {
  'Death Knight': {
    from: 'Paladin|XPHB', own: ['Oath of the Ebon Blade'],
    lent: ['Oath of Conquest|XGE', 'Oath of Devotion', 'Oath of Glory', 'Oath of Glory|TCE', 'Oath of Redemption|XGE', 'Oath of Vengeance', 'Oath of the Ancients', 'Oath of the Crown|SCAG', 'Oath of the Holy|WoW', 'Oath of the Noble Genies|FRHoF', 'Oath of the Watchers|TCE'],
    older: ['Oath of Devotion|PHB', 'Oath of Vengeance|PHB', 'Oath of the Ancients|PHB', 'Oathbreaker|DMG'],
  },
  'Demon Hunter': {
    from: 'Ranger|XPHB', own: ['Demon Hunter'],
    lent: ['Beast Master', 'Drakewarden|FTD', 'Fey Wanderer', 'Fey Wanderer|TCE', 'Gloom Stalker', 'Gloom Stalker|XGE', 'Hollow Warden|RHW', 'Horizon Walker|XGE', 'Hunter', 'Monster Slayer|XGE', 'Swarmkeeper|TCE', 'Winter Walker|FRHoF'],
    older: ['Beast Master|PHB', 'Hunter|PHB'],
  },
  'Druid': {
    from: 'Druid|XPHB', own: ['Circle of the Land', 'Circle of the Moon', 'Circle of the Stars'],
    lent: ['Circle of Dreams|XGE', 'Circle of Spores|TCE', 'Circle of Stars|TCE', 'Circle of Wildfire|TCE', 'Circle of the Land', 'Circle of the Moon', 'Circle of the Sea', 'Circle of the Shepherd|XGE', 'Circle of the Stars'],
    older: ['Circle of the Land|PHB', 'Circle of the Moon|PHB'],
  },
  'Evoker': {
    from: 'Sorcerer|XPHB', own: ['Draconic Sorcery'],
    lent: ['Aberrant Mind|TCE', 'Aberrant Sorcery', 'Clockwork Sorcery', 'Clockwork Soul|TCE', 'Divine Soul|XGE', 'Draconic Sorcery', 'Lunar Sorcery|DSotDQ', 'Shadow Sorcery|RHW', 'Spellfire Sorcery|FRHoF', 'Storm Sorcery|XGE', 'Wild Magic Sorcery'],
    older: ['Draconic Bloodline|PHB', 'Pyromancer (PSK)|PSK', 'Shadow Magic|XGE', 'Wild Magic|PHB'],
  },
  'Hunter': {
    from: 'Ranger|XPHB', own: ['Beast Master', 'Hunter'],
    lent: ['Beast Master', 'Drakewarden|FTD', 'Fey Wanderer', 'Fey Wanderer|TCE', 'Gloom Stalker', 'Gloom Stalker|XGE', 'Hollow Warden|RHW', 'Horizon Walker|XGE', 'Hunter', 'Monster Slayer|XGE', 'Swarmkeeper|TCE', 'Winter Walker|FRHoF'],
    older: ['Beast Master|PHB', 'Hunter|PHB'],
  },
  'Mage': {
    from: 'Wizard|XPHB', own: ['Evoker'],
    lent: ['Abjurer', 'Bladesinger|FRHoF', 'Chronurgy Magic|EGW', 'Conjurer|AU', 'Diviner', 'Enchanter|AU', 'Evoker', 'Graviturgy Magic|EGW', 'Illusionist', 'Necromancer|AU', 'Order of Scribes|TCE', 'Transmuter|AU', 'War Magic|XGE'],
    older: ['Bladesinging|TCE', 'School of Abjuration|PHB', 'School of Conjuration|PHB', 'School of Divination|PHB', 'School of Enchantment|PHB', 'School of Evocation|PHB', 'School of Illusion|PHB', 'School of Necromancy|PHB', 'School of Transmutation|PHB'],
  },
  'Monk': {
    from: 'Monk|XPHB', own: ['Warrior of Mercy', 'Warrior of Mystic Brews', 'Warrior of the Open Hand'],
    lent: ['Warrior of Mercy', 'Warrior of Mystic Brews|WoW', 'Warrior of Shadow', 'Warrior of the Elements', 'Warrior of the Mystic Arts|AU', 'Warrior of the Open Hand', 'Way of Mercy|TCE', 'Way of the Ascendant Dragon|FTD', 'Way of the Astral Self|TCE', 'Way of the Drunken Master|XGE', 'Way of the Kensei|XGE', 'Way of the Long Death|SCAG', 'Way of the Sun Soul|XGE'],
    older: ['Way of Shadow|PHB', 'Way of the Four Elements|PHB', 'Way of the Open Hand|PHB'],
  },
  'Paladin': {
    from: 'Paladin|XPHB', own: ['Oath of Devotion', 'Oath of Vengeance', 'Oath of the Holy'],
    lent: ['Oath of Conquest|XGE', 'Oath of Devotion', 'Oath of Glory', 'Oath of Glory|TCE', 'Oath of Redemption|XGE', 'Oath of Vengeance', 'Oath of the Ancients', 'Oath of the Crown|SCAG', 'Oath of the Holy|WoW', 'Oath of the Noble Genies|FRHoF', 'Oath of the Watchers|TCE'],
    older: ['Oath of Devotion|PHB', 'Oath of Vengeance|PHB', 'Oath of the Ancients|PHB', 'Oathbreaker|DMG'],
  },
  'Priest': {
    from: 'Cleric|XPHB', own: ['Discipline Domain', 'Life Domain', 'Shadow Domain', 'War Domain'],
    lent: ['Arcana Domain|AU', 'Discipline Domain|WoW', 'Forge Domain|XGE', 'Grave Domain|RHW', 'Knowledge Domain|FRHoF', 'Life Domain', 'Light Domain', 'Order Domain|TCE', 'Peace Domain|TCE', 'Shadow Domain|WoW', 'Trickery Domain', 'Twilight Domain|TCE', 'War Domain'],
    older: ['Ambition Domain (PSA)|PSA', 'Arcana Domain|SCAG', 'Death Domain|DMG', 'Grave Domain|XGE', 'Knowledge Domain (PSA)|PSA', 'Knowledge Domain|PHB', 'Life Domain|PHB', 'Light Domain|PHB', 'Nature Domain|PHB', 'Solidarity Domain (PSA)|PSA', 'Strength Domain (PSA)|PSA', 'Tempest Domain|PHB', 'Trickery Domain|PHB', 'War Domain|PHB', 'Zeal Domain (PSA)|PSA'],
  },
  'Rogue': {
    from: 'Rogue|XPHB', own: ['Assassin', 'Soulknife', 'Swashbuckler'],
    lent: ['Arcane Trickster', 'Assassin', 'Inquisitive|XGE', 'Mastermind|XGE', 'Phantom|RHW', 'Scion of the Three|FRHoF', 'Scout|XGE', 'Soulknife', 'Soulknife|TCE', 'Swashbuckler|WoW', 'Swashbuckler|XGE', 'Thief'],
    older: ['Arcane Trickster|PHB', 'Assassin|PHB', 'Phantom|TCE', 'Thief|PHB'],
  },
  'Shaman': {
    from: 'Barbarian|XPHB', own: ['Path of the Berserker', 'Path of the Elements', 'Path of the Spiritual Guardian', 'Path of the World Tree'],
    lent: ['Path of Wild Magic|TCE', 'Path of the Ancestral Guardian|XGE', 'Path of the Battlerager|SCAG', 'Path of the Beast|TCE', 'Path of the Berserker', 'Path of the Elements|WoW', 'Path of the Giant|BGG', 'Path of the Spiritual Guardian|WoW', 'Path of the Storm Herald|XGE', 'Path of the Wild Heart', 'Path of the World Tree', 'Path of the Zealot', 'Path of the Zealot|XGE'],
    older: ['Path of the Berserker|PHB', 'Path of the Totem Warrior|PHB'],
  },
  'Warlock': {
    from: 'Warlock|XPHB', own: ['Fiend Patron', 'Great Old One Patron'],
    lent: ['Archfey Patron', 'Celestial Patron', 'Fiend Patron', 'Great Old One Patron', 'The Celestial|XGE', 'The Fathomless|TCE', 'The Genie|TCE', 'The Hexblade|XGE', 'The Undying|SCAG', 'Undead Patron|RHW', 'Vestige Patron|AU'],
    older: ['The Archfey|PHB', 'The Fiend|PHB', 'The Great Old One|PHB', 'The Undead|VRGR'],
  },
  'Warrior': {
    from: 'Fighter|XPHB', own: ['Battle Master', 'Champion'],
    lent: ['Arcane Archer|AU', 'Banneret|FRHoF', 'Battle Master', 'Cavalier|XGE', 'Champion', 'Echo Knight|EGW', 'Eldritch Knight', 'Psi Warrior', 'Psi Warrior|TCE', 'Rune Knight|TCE', 'Samurai|XGE'],
    older: ['Arcane Archer|XGE', 'Battle Master|PHB', 'Champion|PHB', 'Eldritch Knight|PHB', 'Purple Dragon Knight (Banneret)|SCAG'],
  },
};

async function world(classFile: PinnedRecords['classFile']) {
  const made = await pinnedWorld({ classFile });
  const id = async (kind: string, name: string, source: string, parent?: number) => {
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
      `SELECT o.id FROM dnd5e.pc_catalog_options o WHERE o.kind = ? AND o.name = ? AND o.source = ?
       ${parent === undefined ? '' : `AND EXISTS (SELECT 1 FROM dnd5e.pc_catalog_relations r
         WHERE r.option_id = o.id AND r.relation = 'parent' AND r.target_id = ?)`}`,
      [kind, name, source, ...parent === undefined ? [] : [parent]]);
    if (rows.length !== 1) throw new Error(`${rows.length} ${kind} "${name}" ${source}.`);
    return (rows[0] as { id: number }).id;
  };
  const classOption = async (name: string, source: string) => made.detail(await id('class', name, source));
  const subclassOf = async (name: string, parent: PcCatalogOptionDetail, source = parent.source) =>
    made.detail(await id('subclass', name, source, parent.id));
  const offered = async (classId: number, token = made.gm.token) => {
    const response = await asToken(createHttpAgent().get(
      `/api/dnd5e/pc-options?campaignId=${made.campaign.id}&kind=subclass&parentId=${classId}&limit=100`), token).expect(200);
    return (response.body as PcCatalogPage).rows.map(row => `${row.name}|${row.source}|${row.parent?.name}|${row.parent?.source}`).sort();
  };
  /** Saves `target` classes at their levels, each with what the preview ticks. */
  const takeClasses = async (entries: [PcClassId, PcCatalogOptionDetail, number][], legacyOath?: PcCatalogOptionDetail) => {
    const sheet = await made.read();
    const classList = entries.map(([entry, option, level]) => ({ id: entry, origin: pcBuildOrigin(option), level, hitDie: 8 as const,
      ...(legacyOath && { subclass: pcBuildOrigin(legacyOath) }) }));
    const build: PcBuild = { ...sheet.build, startingClassId: entries[0][0], classes: classList,
      levels: classList.flatMap(entry => Array.from({ length: entry.level }, (_, i) => ({ classId: entry.id, level: i + 1, spells: [] })))
        .map((record, index) => ({ ...record, level: index + 1 })) };
    const acquire = entries.map(([entry, option, level]) => ({ optionId: option.id, classId: entry, classLevel: level,
      keys: resolveAcquirePlan(option, { build, entity: sheet.entity, classId: entry, characterLevel: level }).lines
        // The class's own spell grants need spells no case here reads.
        .filter(line => !line.alreadyPresent && !line.unticked && line.apply?.kind !== 'spell').map(line => line.key) }));
    // Before the fixed hero oath and common class identity checks, both these links could be saved.
    // Hold those exact links and ask the current resolver for the grants as on an Update.
    let expectedRevision = sheet.revisions.build;
    if (legacyOath) {
      expectedRevision++;
      await withTransaction(dnd5ePool, db => storePcBuild(db, made.id, build, expectedRevision));
    }
    const response = await made.save({ expectedRevision, build, acquire });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  const takeSubclass = async (entry: PcClassId, option: PcCatalogOptionDetail) => {
    const sheet = await made.read();
    const build = { ...sheet.build, classes: sheet.build.classes.map(held => held.id === entry
      ? { ...held, subclass: { name: option.name, catalogId: option.id, choices: [] } } : held) };
    const level = build.classes.find(held => held.id === entry)!.level;
    const keys = resolveAcquirePlan(option, { build, entity: sheet.entity, classId: entry, characterLevel: level }).lines
      .filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
    const response = await made.save({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: option.id, classId: entry, keys }] });
    if (response.status !== 200) throw new Error(JSON.stringify(response.body));
    return made.read();
  };
  return { ...made, classOption, subclassOf, offered, takeClasses, takeSubclass };
}

const spellsOf = (sheet: PcSheet, classId: PcClassId) => sheet.build.spellSources
  .filter(source => source.classId === classId).flatMap(source => source.spells.map(spell => spell.name.toLowerCase())).sort();
const poolsOf = (sheet: PcSheet, classId: PcClassId) => sheet.build.pools
  .filter(pool => sheet.build.features.some(feature => feature.classId === classId && feature.poolIds?.includes(pool.id)))
  .map(pool => pool.label).sort();
const featuresOf = (sheet: PcSheet, classId: PcClassId) => sheet.build.features
  .filter(feature => feature.classId === classId).map(feature => feature.name).sort();

describe.skipIf(!existsSync(join(pinnedData, 'class/class-deathknight.json')))('subclasses lent to a World of Warcraft class', () => {
  test('a saved Death Knight keeps its borrowed Paladin oath, which leaves with level 3', async () => {
    const made = await world(OATHS());
    const [knight, paladin] = [await made.classOption('Death Knight', 'WoW'), await made.classOption('Paladin', 'XPHB')];
    const vengeance = await made.subclassOf('Oath of Vengeance', paladin);
    const names = await made.offered(knight.id);
    expect(names).toContain('Oath of Vengeance|XPHB|Paladin|XPHB');
    expect(names.some(name => name.endsWith('|Death Knight|WoW'))).toBe(true);
    // The loan runs one way.
    expect((await made.offered(paladin.id)).every(name => name.endsWith('|Paladin|XPHB'))).toBe(true);

    for (const spell of ['Bane', "Hunter's Mark"]) await made.createSpell(spell, false, 1, false, 'XPHB', ['Paladin']);
    const before = await made.takeClasses([[ID, knight, 3]], vengeance);
    const taken = await made.takeSubclass(ID, vengeance);
    expect(taken.build.classes[0].subclass).toMatchObject({ name: 'Oath of Vengeance', catalogId: vengeance.id });
    expect(spellsOf(taken, ID)).toEqual(expect.arrayContaining(['bane', "hunter's mark"]));
    expect(poolsOf(taken, ID)).toContain('Channel Divinity');
    expect(featuresOf(taken, ID)).toContain('Oath of Vengeance');

    // An unchanged save and a reload keep it.
    const { after } = await made.unchanged();
    expect(after.build.classes[0].subclass?.catalogId).toBe(vengeance.id);
    expect(spellsOf(after, ID)).toEqual(spellsOf(taken, ID));
    expect(featuresOf(after, ID)).toEqual(featuresOf(taken, ID));
    // So does importing the records again.
    await made.load({ classFile: OATHS() });
    expect((await made.unchanged()).after.build.classes[0].subclass?.catalogId).toBe(vengeance.id);

    const undone = await made.undo(3, [knight, vengeance]);
    expect(undone.build.classes[0].subclass).toBeUndefined();
    expect(spellsOf(undone, ID)).not.toEqual(expect.arrayContaining(['bane']));
    expect(featuresOf(undone, ID)).not.toContain('Oath of Vengeance');
    // Only what the oath and level 3 gave goes: the level 1 and 2 features stay.
    expect(featuresOf(before, ID)).toEqual(expect.arrayContaining(featuresOf(undone, ID)));
  });

  test('a saved Death Knight 3 / Paladin 3 keeps the same oath twice, each with its own class', async () => {
    const made = await world(OATHS());
    const [knight, paladin] = [await made.classOption('Death Knight', 'WoW'), await made.classOption('Paladin', 'XPHB')];
    const vengeance = await made.subclassOf('Oath of Vengeance', paladin);
    for (const spell of ['Bane', "Hunter's Mark"]) await made.createSpell(spell, false, 1, false, 'XPHB', ['Paladin']);
    await made.takeClasses([[ID, knight, 3], [OTHER, paladin, 3]], vengeance);
    await made.takeSubclass(ID, vengeance);
    const both = await made.takeSubclass(OTHER, vengeance);
    for (const id of [ID, OTHER]) {
      expect(spellsOf(both, id)).toEqual(expect.arrayContaining(['bane', "hunter's mark"]));
      expect(featuresOf(both, id).filter(name => name === 'Oath of Vengeance')).toHaveLength(1);
    }
    const { after } = await made.unchanged();
    expect(after.build.classes.map(entry => entry.subclass?.catalogId)).toEqual([vengeance.id, vengeance.id]);
  });

  test('a hidden lender or oath is neither offered nor named, and a homebrew copy keeps the loan', async () => {
    const made = await world(OATHS());
    const [knight, paladin] = [await made.classOption('Death Knight', 'WoW'), await made.classOption('Paladin', 'XPHB')];
    const vengeance = await made.subclassOf('Oath of Vengeance', paladin);
    const own = (names: string[]) => names.filter(name => name.endsWith('|Death Knight|WoW'));
    const player = made.owner.token;
    expect(await made.offered(knight.id, player)).toContain('Oath of Vengeance|XPHB|Paladin|XPHB');

    await made.hide(vengeance.id);
    const oathHidden = await made.offered(knight.id, player);
    expect(oathHidden).not.toContain('Oath of Vengeance|XPHB|Paladin|XPHB');
    expect(oathHidden.some(name => name.endsWith('|Paladin|XPHB'))).toBe(true);
    await made.hide(vengeance.id, false);

    await made.hide(paladin.id);
    const lenderHidden = await made.offered(knight.id, player);
    expect(lenderHidden).toEqual(own(lenderHidden));
    expect(lenderHidden.length).toBeGreaterThan(0);
    expect(JSON.stringify(await made.detail(knight.id, player))).not.toContain(`"id":${paladin.id},`);
    await made.hide(paladin.id, false);

    // An edit keeps the loan, and a copy made as homebrew states it again.
    await made.edit(knight.id, { name: 'Frost Knight' });
    expect(await made.offered(knight.id)).toContain('Oath of Vengeance|XPHB|Paladin|XPHB');
    const copy = await made.create({ kind: 'class', name: 'Grave Knight', description: 'Copied.',
      references: [{ relation: 'mention', optionId: paladin.id, grantsSubclass: true }] });
    expect(await made.offered(copy.id)).toContain('Oath of Vengeance|XPHB|Paladin|XPHB');
  });

  test.each([['default', false], ['wider', true]] as const)('all thirteen classes offer the pinned lists (%s selection)', async (_, includeReprinted) => {
    const made = await setup();
    const index = JSON.parse(readFileSync(join(pinnedData, 'class/index.json'), 'utf8')) as Record<string, string>;
    const classFiles = [...new Set(Object.values(index))].sort()
      .map(file => ({ file: `class/${file}`, data: JSON.parse(readFileSync(join(pinnedData, 'class', file), 'utf8')) as Record<string, object[]> }));
    const plan = buildPcCatalogImportPlan({
      classFiles, races: { race: [], subrace: [] }, backgrounds: { background: [] }, feats: { feat: [] }, optionalFeatures: { optionalfeature: [] },
    }, createSourceFilter(includeReprinted ? { exclude: [], includeReprinted } : {}));
    await import5eToolsPcCatalog(plan, { revision: 'pinned', mode: 'upsert', continueOnError: false });
    const [rows] = await dnd5ePool.execute<RowDataPacket[]>(
      `SELECT o.id, o.name, CONCAT(t.name, '|', t.source) AS lender FROM dnd5e.pc_catalog_options o
       JOIN dnd5e.pc_catalog_relations r ON r.option_id = o.id AND r.relation = 'mention' AND r.grants_subclass = 1
       JOIN dnd5e.pc_catalog_options t ON t.id = r.target_id WHERE o.kind = 'class'`);
    const offered: typeof LOANS = {};
    for (const { id, name, lender } of rows as { id: number; name: string; lender: string }[]) {
      const response = await asToken(createHttpAgent().get(
        `/api/dnd5e/pc-options?campaignId=${made.campaign.id}&kind=subclass&parentId=${id}&limit=100`), made.owner.token).expect(200);
      const list = (response.body as PcCatalogPage).rows;
      const of = (own: boolean) => list.filter(entry => (entry.parent?.name === name && entry.parent.source === 'WoW') === own)
        .map(entry => entry.source === (own ? 'WoW' : 'XPHB') ? entry.name : `${entry.name}|${entry.source}`).sort();
      offered[name] = { from: lender, own: of(true), lent: of(false) };
      // Its own come first, each part by name.
      const names = (entries: typeof list) => entries.map(entry => entry.name.toLowerCase());
      const own = list.slice(0, offered[name].own.length);
      expect(own.every(entry => entry.parent?.name === name && entry.parent.source === 'WoW')).toBe(true);
      expect(names(own)).toEqual(names(own).sort());
      expect(names(list.slice(own.length))).toEqual(names(list.slice(own.length)).sort());
      // The picker of a character asks elsewhere, and gets the same order.
      const judged = await asToken(createHttpAgent().post(`/api/dnd5e/pc-options/eligible?campaignId=${made.campaign.id}`), made.owner.token)
        .send({ kind: 'subclass', parentId: id, includeUnmet: true, limit: 100, classes: [{ id: ID, level: 3, catalogId: id }] }).expect(200);
      expect((judged.body as PcEligibilityPage).rows.map(row => row.id)).toEqual(list.map(row => row.id));
    }
    const expected = Object.fromEntries(Object.entries(LOANS).map(([name, { older = [], ...loan }]) =>
      // The original inventory above still records the 12 + 2 loans held by earlier characters.
      [name, { ...loan, lent: name === 'Demon Hunter' ? [] : (includeReprinted ? [...loan.lent, ...older] : [...loan.lent]).sort() }]));
    expect(offered).toEqual(expected);
  }, 120_000);

  test('only that shape may mark a mention', async () => {
    const made = await world(OATHS());
    const paladin = await made.classOption('Paladin', 'XPHB');
    const post = (body: object) => asToken(createHttpAgent().post('/api/dnd5e/pc-options'), made.gm.token)
      .send({ placement: 'global', name: 'Odd', description: 'Odd.', ...body });
    const link = { relation: 'mention', optionId: paladin.id, grantsSubclass: true };
    for (const body of [{ kind: 'class', references: [{ ...link, level: 3 }] }, { kind: 'feat', references: [link] },
      { kind: 'class', references: [{ ...link, relation: 'feature' }] }]) {
      expect((await post(body)).status).toBe(400);
    }
  });

  test.each([['XPHB', 'XPHB'], ['WoW', 'WoW'], ['WoW', 'XPHB']])('a %s Rogue keeps the %s Soulknife on its own class', async (source, parent) => {
    const made = await world(pinnedClasses(['rogue', 'XPHB', 'Soulknife|XPHB'], ['rogue', 'WoW', 'Soulknife|WoW']));
    const rogue = await made.classOption('Rogue', source);
    const knife = await made.subclassOf('Soulknife', await made.classOption('Rogue', parent));
    expect(await made.offered(rogue.id)).toContain(`Soulknife|${parent}|Rogue|${parent}`);
    await made.takeClasses([[ID, rogue, 3]]);
    await made.takeSubclass(ID, knife);
    expect((await made.unchanged()).after.build.classes).toMatchObject([{ origin: { catalogId: rogue.id }, subclass: { catalogId: knife.id } }]);
  });

  test.each(['XPHB', 'WoW'])('a Shaman keeps the %s Barbarian book\'s Elements by ID and gets Totems, not Primal Knowledge', async book => {
    const made = await world(pinnedClasses(['barbarian', 'XPHB', 'Elements|WoW'], ['shaman', 'WoW', 'Elements|WoW']));
    const [shaman, barbarian] = [await made.classOption('Shaman', 'WoW'), await made.classOption('Barbarian', 'XPHB')];
    const parent = book === 'WoW' ? shaman : barbarian;
    const elements = await made.subclassOf('Path of the Elements', parent, 'WoW');
    await made.takeClasses([[ID, shaman, 3]]);
    await made.takeSubclass(ID, elements);
    const { after } = await made.unchanged();
    expect(after.build.classes).toMatchObject([{ origin: { catalogId: shaman.id }, subclass: { catalogId: elements.id } }]);
    expect(featuresOf(after, ID).filter(name => /Totem|Primal Knowledge/.test(name))).toEqual(['Totems']);
  });

  test('a Warrior takes Eldritch Knight and casts from its list with third-caster slots', async () => {
    const made = await world(pinnedClasses(['warrior', 'WoW'], ['fighter', 'XPHB', 'Eldritch Knight|XPHB'], ['wizard', 'XPHB']));
    const [warrior, fighter] = [await made.classOption('Warrior', 'WoW'), await made.classOption('Fighter', 'XPHB')];
    const knight = await made.subclassOf('Eldritch Knight', fighter);
    expect(await made.offered(warrior.id)).toContain('Eldritch Knight|XPHB|Fighter|XPHB');
    const light = await made.createSpell('Spark', false, 0);
    await made.onList(light, (await made.classOption('Wizard', 'XPHB')).id);
    await made.takeClasses([[ID, warrior, 3]]);
    const sheet = await made.takeSubclass(ID, knight);
    const [entry] = sheet.build.classes;
    expect(entry.rules?.subclassSpellcasting).toMatchObject({ ability: 'int', progression: 'third' });
    expect(pcCastingListIds(sheet.build)).toEqual([knight.id]);
    const found = await asToken(createHttpAgent().get(`/api/dnd5e/spells?campaignId=${made.campaign.id}&listOptionId=${knight.id}
      &listOwners=${encodeURIComponent(JSON.stringify(pcSpellListOwners(sheet.build, entry)))}`.replace(/\s+/g, '')), made.gm.token).expect(200);
    expect((found.body as { spells: { id: number }[] }).spells.map(spell => spell.id)).toContain(light);
  });

  test("a Mage takes the Wizard's Evoker and writes its school spells from the Mage list", async () => {
    const made = await world(pinnedClasses(['mage', 'WoW', 'Evoker|WoW'], ['wizard', 'XPHB', 'Evoker|XPHB']));
    const [mage, wizard] = [await made.classOption('Mage', 'WoW'), await made.classOption('Wizard', 'XPHB')];
    const evoker = await made.subclassOf('Evoker', wizard);
    const offered = await made.offered(mage.id);
    expect(offered).toEqual(expect.arrayContaining(['Evoker|XPHB|Wizard|XPHB', 'Evoker|WoW|Mage|WoW']));
    const [both, wizardOnly] = [await made.createSpell('Flare'), await made.createSpell('Ember')];
    await made.onList(both, mage.id);
    await made.takeClasses([[ID, mage, 3]]);

    const sheet = await made.read();
    const choice = evoker.choices.find(entry => entry.kind === 'spell' && entry.destination === 'book')!;
    const build = { ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry,
      subclass: { name: evoker.name, catalogId: evoker.id, choices: [] } })) };
    const ask = (spellId: number, label: string) => {
      const selections = [picks(choice.key, ['pick-1', label, { spellId }])];
      const keys = resolveAcquirePlan(evoker, { build, entity: sheet.entity, classId: ID, characterLevel: 3, selections }).lines
        .filter(line => line.apply && !line.alreadyPresent && line.unticked !== 'choice').map(line => line.key);
      return made.send([{ optionId: evoker.id, classId: ID, selections, keys }], { build });
    };
    const refused = await ask(wizardOnly, 'Ember');
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).toContain('not available for this class award');
    expect((await ask(both, 'Flare')).status).toBe(200);
    const saved = await made.read();
    expect(spellsOf(saved, ID)).toContain('flare');
    expect((await made.unchanged()).after.build.classes[0].subclass?.catalogId).toBe(evoker.id);
  });

  test('a Death Knight meets revised Paladin and borrowed oath prerequisites at level 3', async () => {
    const made = await world(OATHS());
    const [knight, paladin] = [await made.classOption('Death Knight', 'WoW'), await made.classOption('Paladin', 'XPHB')];
    const vengeance = await made.subclassOf('Oath of Vengeance', paladin);
    // Prerequisite rules are server-owned, so a test writes them into the row.
    const gated = async (name: string, required: object) => {
      const feat = await made.create({ kind: 'feat', name, description: 'Gated.' });
      await dnd5ePool.execute("UPDATE dnd5e.pc_catalog_options SET content = JSON_SET(content, '$.prerequisiteRules', CAST(? AS JSON)) WHERE id = ?",
        [JSON.stringify([{ requires: [], clauses: [{ kind: 'level', minimum: 3, ...required }] }]), feat.id]);
      return feat;
    };
    const needsPaladin = { class: { name: 'Paladin', source: 'XPHB' } };
    const oath = await gated('Needs the oath', { ...needsPaladin, subclass: { name: 'Vengeance', source: 'XPHB' } });
    const other = await gated('Needs another oath', { ...needsPaladin, subclass: { name: 'Devotion', source: 'XPHB' } });
    const asPaladin = await gated('Needs a Paladin', needsPaladin);
    const response = await asToken(createHttpAgent().post(`/api/dnd5e/pc-options/eligible?campaignId=${made.campaign.id}`), made.owner.token).send({
      kind: 'feat', includeUnmet: true,
      classes: [{ id: ID, level: 3, catalogId: knight.id, subclassId: vengeance.id }],
    });
    expect(response.status).toBe(200);
    const page = response.body as PcEligibilityPage;
    expect(page.rows.map(row => row.id)).toEqual(expect.arrayContaining([oath.id, asPaladin.id]));
    expect(page.unmetIds).toEqual([other.id]);
  });
});
