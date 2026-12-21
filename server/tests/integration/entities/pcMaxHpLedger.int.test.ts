import { reviewed } from "../../fixtures/lifecycle.js";
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type {
  PcAcquireRequest, PcBuild, PcBuildSave, PcClass, PcClassId, PcFeature, PcFeatureId, PcLevelRecord, PcSheet, PcSheetConflict,
} from 'shared/DTO/pcSheets/types.js';
import { EncounterSocketEvents } from 'shared/sockets/encounters/socketEvents.js';
import type { SocketAck } from 'shared/sockets/types.js';
import { pcBuildOrigin, resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire.js';
import { resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import snapshotModel from 'src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { dnd5ePool } from 'src/db.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { emitWithAck, startSocketServer, waitForEvent } from '../../support/socket.js';

// Catalog-vitals step 04: the maximum HP ledger through real player saves (expectations H1–H14). Literal numbers come
// from expectations.md, never from output. S-Dwarf: Fighter 3, CON 14 (+2), records 10 / 6 / 6, maximum 28 without benefits.

const FIGHTER = 'fighter' as PcClassId;
const WIZARD = 'wizard' as PcClassId;
const SORCERER = 'sorcerer' as PcClassId;
const record = (level: number, classId: PcClassId, value: number, method: 'max' | 'average' = 'average'): PcLevelRecord =>
  ({ level, classId, hp: { method, value }, spells: [] });
const fighter = (level: number): PcClass => ({ id: FIGHTER, origin: { name: 'Fighter' }, level, hitDie: 10 });
const start: DnD5eEncounterEvent = { type: 'startCombat', values: {} };

async function setup(scores: Partial<DnD5eEntityDetails['abilityScores']> = {}, hp = 28) {
  const http = createHttpAgent();
  const [gm, owner] = await Promise.all([createGm(), createPlayer()]);
  const campaign = await createCampaign(gm.user, { members: [owner.user] });
  const { templateId: id } = ((await asToken(http.post(`/api/dnd5e/entities/mine?campaignId=${campaign.id}`), owner.token).send({
    name: 'Brann', size: 'medium', ac: 12, hp, speed: 30, imageUrl: null,
    abilityScores: { str: 14, dex: 14, con: 14, int: 10, wis: 10, cha: 10, ...scores },
  }).expect(201)).body as { entity: DnD5eEntityDetails }).entity;
  // The GM makes every level available, so the controlling player may raise levels.
  await asToken(http.post(`/api/dnd5e/party-levels?campaignId=${campaign.id}`), gm.token).send({ grants: [{ entityId: id, toLevel: 20 }] }).expect(200);

  const url = (path = '') => `/api/dnd5e/entities/${id}/pc-sheet${path}?campaignId=${campaign.id}`;
  const read = async () => (await asToken(http.get(url()), owner.token).expect(200)).body as PcSheet;
  const save = (body: PcBuildSave | object) => asToken(http.put(url('/build')), owner.token).send(body);
  const command = (body: object) => asToken(http.post(url('/commands')), owner.token).send(body);
  const settle = (sheet: PcSheet) => command({ kind: 'settleMaxHp', expected: { build: sheet.revisions.build, play: sheet.revisions.play } });
  /** What is stored, read past the API: maximum, credit, current HP, revisions and the build. */
  const stored = async () => {
    const [[row]] = await dnd5ePool.execute<RowDataPacket[]>(
      `SELECT e.hp, e.current_hp, s.build, s.build_revision, s.play_revision, s.carry_revision
       FROM dnd5e.entities e JOIN dnd5e.pc_sheets s ON s.entity_id = e.id WHERE e.id = ?`, [id]);
    const build = row.build as PcBuild;
    return {
      maximum: row.hp as number, credit: build.hpCredit, currentHp: row.current_hp as number | null, build,
      revisions: { build: row.build_revision as number, play: row.play_revision as number, carry: row.carry_revision as number },
    };
  };

  const options = '/api/dnd5e/pc-options';
  const create = async (input: PcCatalogCreateInput) => {
    const { id: optionId } = (await asToken(http.post(options), gm.token).send({ placement: 'global', ...input }).expect(201)).body as PcCatalogOptionDetail;
    return (await asToken(http.get(`${options}/${optionId}?campaignId=${campaign.id}`), gm.token).expect(200)).body as PcCatalogOptionDetail;
  };
  /** The confirmed lines of an option's plan, as the client's acquisition preview sends them. */
  const take = (option: PcCatalogOptionDetail, sheet: PcSheet, build = sheet.build): PcAcquireRequest => ({
    optionId: option.id,
    keys: resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: build.classes.reduce((total, entry) => total + entry.level, 0) })
      .lines.filter(line => line.apply && !line.alreadyPresent && !line.unticked).map(line => line.key),
  });
  const ok = async (body: object) => (await save(body).expect(200)).body as PcSheet;
  const withoutFeature = (sheet: PcSheet, option: PcCatalogOptionDetail) =>
    ({ ...sheet.build, features: sheet.build.features.filter(feature => feature.source.catalogId !== option.id) });

  return { http, gm, owner, campaign, id, url, read, save, command, settle, stored, create, take, ok, withoutFeature };
}

type Made = Awaited<ReturnType<typeof setup>>;

/** S-Dwarf after its species (H1's first half): Fighter 3, maximum 31, credit 3. Tough exists in the catalog. */
async function sDwarf(made: Made) {
  const dwarf = await made.create({ kind: 'species', name: 'Dwarf', description: 'Stout.', metadata: { hitPointBonus: { by: 'level', amount: 1 } } });
  const tough = await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', metadata: { hitPointBonus: { by: 'level', amount: 2 } } });
  const initial = await made.read();
  const leveled = await made.ok({ expectedRevision: initial.revisions.build, build: {
    ...initial.build, startingClassId: FIGHTER, classes: [fighter(3)], levels: [record(1, FIGHTER, 10, 'max'), record(2, FIGHTER, 6), record(3, FIGHTER, 6)],
  } });
  expect(leveled.vitals.maxHp).toBe(28);
  const build = { ...leveled.build, species: pcBuildOrigin(dwarf) };
  const species = await made.ok({ expectedRevision: leveled.revisions.build, build, acquire: [made.take(dwarf, leveled, build)] });
  return { dwarf, tough, species };
}

describe('maximum HP ledger through player build saves (catalog-vitals 04)', () => {
  test('H1–H5: Dwarf +3, Tough +6, a repeated or forged-credit save adds nothing, level 4 +12, Undo +9, removing Tough +3', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    // H1, species: 28 + 3 = 31; the credit records the 3 already inside the maximum; the vitals change advances play and carry.
    const afterLevels = species.revisions;
    expect(await made.stored()).toMatchObject({ maximum: 31, credit: 3, currentHp: null });
    expect(species.calculated.hp).toEqual({ bonus: 3, owed: 0 });

    // H1, Tough: 37 (+9 over 28).
    const before = await made.stored();
    const toughened = await made.ok({ expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] });
    expect(toughened.vitals.maxHp).toBe(37);
    expect(toughened.calculated.hp).toEqual({ bonus: 9, owed: 0 });
    const saved = await made.stored();
    expect(saved).toMatchObject({ maximum: 37, credit: 9, currentHp: null });
    expect(saved.revisions).toEqual({ build: before.revisions.build + 1, play: before.revisions.play + 1, carry: before.revisions.carry + 1 });
    expect(afterLevels.build).toBe(before.revisions.build);

    // H5: reopen and save unchanged, again after a reload; a request's credit (0 or 100) is ignored, never stored or compared.
    // No second +6 or +3 and nothing written: every revision stays (04-F1), so a second tab is not made stale.
    for (const hpCredit of [undefined, 0, 100]) {
      const reloaded = await made.read();
      const build = { ...reloaded.build, hpCredit };
      if (hpCredit === undefined) delete build.hpCredit;
      const again = await made.ok({ expectedRevision: reloaded.revisions.build, build });
      expect(again.vitals.maxHp).toBe(37);
      expect(again.revisions).toEqual(toughened.revisions);
      expect(await made.stored()).toEqual(saved);
    }
    // Refreshing the unchanged species from the Compendium writes nothing either.
    const refreshed = (await made.command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: toughened.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.revisions).toEqual(toughened.revisions);
    expect(await made.stored()).toEqual(saved);

    // H2: Wizard 1 at level 4. The Level stop sends only the base gain (average 4 + CON 2 = 6): 37 + 6 + Dwarf 1 + Tough 2 = 46 (+12 over 34).
    const four = await made.read();
    const leveled = await made.ok({ expectedRevision: four.revisions.build, entity: { hp: four.vitals.maxHp + 6 }, build: {
      ...four.build, classes: [...four.build.classes, { id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }],
      levels: [...four.build.levels ?? [], record(4, WIZARD, 4)],
    } });
    expect(leveled.vitals.maxHp).toBe(46);
    expect(await made.stored()).toMatchObject({ maximum: 46, credit: 12 });

    // H3: Undo level 4 takes the record's 6 and both level-4 benefits: 37 again (+9).
    const undo = resolveChangePlan(leveled, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    expect(undo.entity.hp).toBe(40);
    const undone = await made.ok({ expectedRevision: leveled.revisions.build, build: undo.build, entity: undo.entity });
    expect(undone.vitals.maxHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });

    // H4: removing Tough leaves the Dwarf's +3: 31.
    const removed = await made.ok({ expectedRevision: undone.revisions.build, build: made.withoutFeature(undone, tough) });
    expect(removed.vitals.maxHp).toBe(31);
    expect(await made.stored()).toMatchObject({ maximum: 31, credit: 3 });
  });

  test('H4: removing the species instead of Tough leaves 34', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const toughened = await made.ok({ expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] });
    const build = { ...toughened.build };
    delete build.species;
    const removed = await made.ok({ expectedRevision: toughened.revisions.build, build });
    expect(removed.vitals.maxHp).toBe(34);
    expect(await made.stored()).toMatchObject({ maximum: 34, credit: 6 });
  });

  test('H6: a typed 35 is the whole maximum; Tough makes it 41 and removing Tough returns 35', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const typed = await made.ok({ expectedRevision: species.revisions.build, build: species.build, entity: { hp: 35 }, typedMaximum: true });
    expect(await made.stored()).toMatchObject({ maximum: 35, credit: 3 });
    const toughened = await made.ok({ expectedRevision: typed.revisions.build, build: typed.build, acquire: [made.take(tough, typed)] });
    expect(toughened.vitals.maxHp).toBe(41);
    const removed = await made.ok({ expectedRevision: toughened.revisions.build, build: made.withoutFeature(toughened, tough) });
    expect(removed.vitals.maxHp).toBe(35);
    expect(await made.stored()).toMatchObject({ maximum: 35, credit: 3 });
  });

  test('H7–H8: a higher maximum keeps current HP, a lower one lowers it to the maximum; temporary HP stays 5', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    await made.command({ kind: 'setHp', hp: 20, expected: { build: species.revisions.build, play: species.revisions.play } }).expect(200);
    await made.command({ kind: 'setTempHp', hp: 5, expected: { play: (await made.read()).revisions.play } }).expect(200);
    const wounded = await made.read();
    const vitals = (sheet: PcSheet) => [sheet.vitals.maxHp, sheet.vitals.currentHp, sheet.vitals.tempHp];

    const toughened = await made.ok({ expectedRevision: wounded.revisions.build, build: wounded.build, acquire: [made.take(tough, wounded)] });
    expect(vitals(toughened)).toEqual([37, 20, 5]);
    const removed = await made.ok({ expectedRevision: toughened.revisions.build, build: made.withoutFeature(toughened, tough) });
    expect(vitals(removed)).toEqual([31, 20, 5]);

    const again = await made.ok({ expectedRevision: removed.revisions.build, build: removed.build, acquire: [made.take(tough, removed)] });
    await made.command({ kind: 'setHp', hp: 35, expected: { build: again.revisions.build, play: again.revisions.play } }).expect(200);
    const healed = await made.read();
    const lowered = await made.ok({ expectedRevision: healed.revisions.build, build: made.withoutFeature(healed, tough) });
    expect(vitals(lowered)).toEqual([31, 31, 5]);
    expect(await made.stored()).toMatchObject({ maximum: 31, credit: 3, currentHp: 31 });
  });

  test('H9: a removal that would take the maximum below 1 stops at 1, and the credit still moves by the whole amount', async () => {
    const made = await setup({ con: 4 }, 3);
    const tough = await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', metadata: { hitPointBonus: { by: 'level', amount: 2 } } });
    const initial = await made.read();
    const wizard = await made.ok({ expectedRevision: initial.revisions.build, build: {
      ...initial.build, startingClassId: WIZARD, classes: [{ id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }], levels: [record(1, WIZARD, 6, 'max')],
    } });
    const toughened = await made.ok({ expectedRevision: wizard.revisions.build, build: wizard.build, acquire: [made.take(tough, wizard)] });
    expect(await made.stored()).toMatchObject({ maximum: 5, credit: 2 });
    const typed = await made.ok({ expectedRevision: toughened.revisions.build, build: toughened.build, entity: { hp: 1 } });
    const removed = await made.ok({ expectedRevision: typed.revisions.build, build: made.withoutFeature(typed, tough) });
    expect(removed.vitals.maxHp).toBe(1);
    expect((await made.stored()).credit).toBeUndefined();
    const retaken = await made.ok({ expectedRevision: removed.revisions.build, build: removed.build, acquire: [made.take(tough, removed)] });
    expect(retaken.vitals.maxHp).toBe(3);
    expect(await made.stored()).toMatchObject({ maximum: 3, credit: 2 });
  });

  test('H10: Draconic Resilience counts Sorcerer levels only; undoing a Sorcerer level takes 1, a Fighter level only its record', async () => {
    const made = await setup({}, 40);
    const sorcerer = await made.create({ kind: 'class', name: 'Sorcerer', description: 'Innate magic.' });
    const resilience = await made.create({
      kind: 'classFeature', name: 'Draconic Resilience', description: 'Scales.', level: 1, parentId: sorcerer.id,
      metadata: { hitPointBonus: { by: 'class', amount: 1 } },
    });
    const initial = await made.read();
    const order = [SORCERER, SORCERER, SORCERER, SORCERER, FIGHTER, FIGHTER, SORCERER];
    const levels = order.map((classId, index) => record(index + 1, classId, classId === SORCERER ? 4 : 6));
    const classes: PcClass[] = [
      { id: SORCERER, origin: { name: sorcerer.name, catalogId: sorcerer.id, choices: [] }, level: 5, hitDie: 6 }, fighter(2),
    ];
    const build = { ...initial.build, startingClassId: SORCERER, classes, levels };
    const keys = resolveAcquirePlan(sorcerer, { build, entity: initial.entity, classId: SORCERER, characterLevel: 7 }).lines
      .filter(line => !line.alreadyPresent && !line.unticked).map(line => line.key);
    const leveled = await made.ok({ expectedRevision: initial.revisions.build, build, acquire: [{ optionId: sorcerer.id, classId: SORCERER, classLevel: 5, keys }] });
    expect(leveled.vitals.maxHp).toBe(40);
    const feature: PcFeature = {
      id: 'resilience' as PcFeatureId, name: resilience.name, category: 'class', source: { name: resilience.name, catalogId: resilience.id }, choices: [], paragraphs: [],
    };
    const scaled = await made.ok({ expectedRevision: leveled.revisions.build, build: { ...leveled.build, features: [...leveled.build.features, feature] } });
    expect(scaled.build.features.find(entry => entry.id === feature.id)?.classId).toBe(SORCERER);
    expect(scaled.vitals.maxHp).toBe(45);
    expect(await made.stored()).toMatchObject({ maximum: 45, credit: 5 });

    const catalog = new Map([[sorcerer.id, sorcerer]]);
    // Sorcerer level 7: record 4 + CON 2 and Draconic's 1.
    const sorcererUndo = resolveChangePlan(scaled, { kind: 'removeLevels', fromLevel: 7 }, catalog);
    const fewer = await made.ok({ expectedRevision: scaled.revisions.build, build: sorcererUndo.build, entity: sorcererUndo.entity });
    expect(fewer.vitals.maxHp).toBe(45 - 6 - 1);
    expect(await made.stored()).toMatchObject({ credit: 4 });
    // Fighter level 6: only its record 6 + CON 2.
    const fighterUndo = resolveChangePlan(fewer, { kind: 'removeLevels', fromLevel: 6 }, catalog);
    const undone = await made.ok({ expectedRevision: fewer.revisions.build, build: fighterUndo.build, entity: fighterUndo.entity });
    expect(undone.vitals.maxHp).toBe(38 - 8);
    expect(await made.stored()).toMatchObject({ maximum: 30, credit: 4 });
  });

  test('H11: Boon of Fortitude at level 19 is +40 flat, and removing it takes 40', async () => {
    const made = await setup({}, 100);
    const boon = await made.create({ kind: 'feat', name: 'Boon of Fortitude', description: 'Fortitude.', metadata: { hitPointBonus: { by: 'flat', amount: 40 } } });
    const initial = await made.read();
    const wizard = await made.ok({ expectedRevision: initial.revisions.build, build: {
      ...initial.build, startingClassId: WIZARD, classes: [{ id: WIZARD, origin: { name: 'Wizard' }, level: 19, hitDie: 6 }],
      levels: Array.from({ length: 19 }, (_, index) => ({ level: index + 1, classId: WIZARD, spells: [] })),
    } });
    const blessed = await made.ok({ expectedRevision: wizard.revisions.build, build: wizard.build, acquire: [made.take(boon, wizard)] });
    expect(blessed.vitals.maxHp).toBe(140);
    const removed = await made.ok({ expectedRevision: blessed.revisions.build, build: made.withoutFeature(blessed, boon) });
    expect(removed.vitals.maxHp).toBe(100);
    expect((await made.stored()).credit).toBeUndefined();
  });

  test('H13: two tabs take Tough from the same sheet; one 409, exactly +6', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const body = { expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] };
    const statuses = (await Promise.all([made.save(body), made.save(body)])).map(response => response.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });
    expect((await made.read()).build.features.filter(feature => feature.source.catalogId === tough.id)).toHaveLength(1);
  });

  test('a confirmed maximum and credit reach the locked check: a mismatch is 409 stale and writes nothing; the shown result saves', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const body = { expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] };
    const before = await made.stored();
    // The preview showed 37 / 9: any other maximum or credit is refused.
    for (const confirmedMaximum of [{ maximum: 36, credit: 9 }, { maximum: 37, credit: 6 }, { maximum: 31, credit: 3 }]) {
      const refused = (await made.save({ ...body, confirmedMaximum }).expect(409)).body as PcSheetConflict;
      expect(refused).toMatchObject({ reason: 'stale', domain: 'build', sheet: { vitals: { maxHp: 31 } } });
      expect(await made.stored()).toEqual(before);
    }
    const saved = await made.ok({ ...body, confirmedMaximum: { maximum: 37, credit: 9 } });
    expect(saved.vitals.maxHp).toBe(37);
    // A typed maximum from the stat-block editor since the preview changes the result: the old confirmation is stale.
    await asToken(made.http.put(`/api/dnd5e/entities/${made.id}?campaignId=${made.campaign.id}`), made.gm.token).send({ data: { hp: 40 } }).expect(200);
    const edited = await made.read();
    const removal = { expectedRevision: edited.revisions.build, build: made.withoutFeature(edited, tough) };
    await made.save({ ...removal, confirmedMaximum: { maximum: 31, credit: 3 } }).expect(409);
    expect((await made.ok({ ...removal, confirmedMaximum: { maximum: 34, credit: 3 } })).vitals.maxHp).toBe(34);
  });

  test('D1: a typed level total holds the owed benefits once, its record leaves them out, and Undo returns 37', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const toughened = await made.ok({ expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] });
    // H2 with "Type a total" 46: Dwarf 1 + Tough 2 are owed at level 4 and booked inside it; the record keeps the base
    // gain 46 − 37 − 3 = 6 (a die of 4 at CON +2), as the Level stop sends it.
    const body = {
      expectedRevision: toughened.revisions.build, entity: { hp: 46 }, typedMaximum: true as const, build: {
        ...toughened.build, classes: [...toughened.build.classes, { id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }],
        levels: [...toughened.build.levels ?? [], { ...record(4, WIZARD, 4), hp: { method: 'manual' as const, value: 4 } }],
      },
    };
    // The preview's 46 / 12 is what the save stores, so the confirmation holds.
    const leveled = await made.ok({ ...body, confirmedMaximum: { maximum: 46, credit: 12 } });
    expect(leveled.vitals.maxHp).toBe(46);
    const stored = await made.stored();
    expect(stored).toMatchObject({ maximum: 46, credit: 12 });
    // Saving it again adds nothing and writes nothing.
    const again = await made.ok({ expectedRevision: leveled.revisions.build, build: leveled.build });
    expect(again.revisions).toEqual(leveled.revisions);
    expect(await made.stored()).toEqual(stored);

    const undo = resolveChangePlan(leveled, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    const undone = await made.ok({ expectedRevision: leveled.revisions.build, build: undo.build, entity: undo.entity });
    expect(undone.vitals.maxHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });
  });

  test('D2: a numeric full current HP from a long rest stays full when a benefit raises the maximum; a wounded one stays', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    await made.command({ kind: 'setHp', hp: 20, expected: { build: species.revisions.build, play: species.revisions.play } }).expect(200);
    const wounded = await made.read();
    await made.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: wounded.revisions.build, play: wounded.revisions.play } }).expect(200);
    expect(await made.stored()).toMatchObject({ maximum: 31, currentHp: 31 });
    const rested = await made.read();
    const toughened = await made.ok({ expectedRevision: rested.revisions.build, build: rested.build, acquire: [made.take(tough, rested)] });
    expect([toughened.vitals.maxHp, toughened.vitals.currentHp]).toEqual([37, 37]);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9, currentHp: 37 });
    // A typed maximum stays manual: current HP is kept, not raised.
    const typed = await made.ok({ expectedRevision: toughened.revisions.build, build: toughened.build, entity: { hp: 40 }, typedMaximum: true });
    expect([typed.vitals.maxHp, typed.vitals.currentHp]).toEqual([40, 37]);
  });

  test('D2 (04-R2): a numeric full 37/37 levelled to a base of 43 with 3 owed is 46/46, never clamped to the base first', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const toughened = await made.ok({ expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] });
    await made.command({ kind: 'setHp', hp: 20, expected: { build: toughened.revisions.build, play: toughened.revisions.play } }).expect(200);
    const wounded = await made.read();
    await made.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: wounded.revisions.build, play: wounded.revisions.play } }).expect(200);
    const full = await made.read();
    const before = await made.stored();
    expect(before).toMatchObject({ maximum: 37, credit: 9, currentHp: 37 });
    // The Level stop sends the base 37 + 6 = 43; Dwarf 1 + Tough 2 are owed at level 4, so the final maximum is 46.
    const leveled = await made.ok({ expectedRevision: full.revisions.build, entity: { hp: 43 }, build: {
      ...full.build, classes: [...full.build.classes, { id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }],
      levels: [...full.build.levels ?? [], record(4, WIZARD, 4)],
    } });
    expect([leveled.vitals.maxHp, leveled.vitals.currentHp]).toEqual([46, 46]);
    const after = await made.stored();
    expect(after).toMatchObject({ maximum: 46, credit: 12, currentHp: 46 });
    expect(after.revisions).toEqual({ build: before.revisions.build + 1, play: before.revisions.play + 1, carry: before.revisions.carry + 1 });
  });

  test('D2 (04-R2): a wounded 28/31 saved with a base of 25 and Tough owing 6 stays 28/31; play and carry stay', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    await made.command({ kind: 'setHp', hp: 28, expected: { build: species.revisions.build, play: species.revisions.play } }).expect(200);
    const wounded = await made.read();
    const before = await made.stored();
    expect(before).toMatchObject({ maximum: 31, credit: 3, currentHp: 28 });
    // The base 25 is never a saved maximum: current HP is judged against 28/31 and the final 31 only.
    const saved = await made.ok({ expectedRevision: wounded.revisions.build, entity: { hp: 25 }, build: wounded.build, acquire: [made.take(tough, wounded)] });
    expect([saved.vitals.maxHp, saved.vitals.currentHp]).toEqual([31, 28]);
    const after = await made.stored();
    expect(after).toMatchObject({ maximum: 31, credit: 9, currentHp: 28 });
    expect(after.revisions).toEqual({ build: before.revisions.build + 1, play: before.revisions.play, carry: before.revisions.carry });
  });

  test('a typed maximum needs entity.hp', async () => {
    const made = await setup();
    const { species } = await sDwarf(made);
    const before = await made.stored();
    expect((await made.save({ expectedRevision: species.revisions.build, build: species.build, typedMaximum: true }).expect(400)).body)
      .toMatchObject({ details: [{ path: 'typedMaximum' }] });
    expect(await made.stored()).toEqual(before);
  });

  test('an interrupted save after the stat-block write leaves maximum, credit, revisions and build as they were', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const before = await made.stored();
    const trigger = `fail_pc_ledger_${made.id}`;
    await dnd5ePool.query(`CREATE TRIGGER ${trigger} BEFORE UPDATE ON dnd5e.pc_sheets FOR EACH ROW
      BEGIN IF NEW.entity_id = ${made.id} AND NEW.build_revision > OLD.build_revision THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Test ledger failure'; END IF; END`);
    const body = { expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] };
    try {
      await made.save(body).expect(500);
    } finally {
      await dnd5ePool.query(`DROP TRIGGER IF EXISTS dnd5e.${trigger}`);
    }
    expect(await made.stored()).toEqual(before);
    expect((await made.ok(body)).vitals.maxHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });
  });
});

/** H12's start: S-Dwarf at 31 takes Tough while a live encounter holds the vitals, then the encounter ends: 31 with 6 owed. */
async function boundTough(made: Made) {
  const { tough } = await sDwarf(made);
  const sockets = await startSocketServer();
  const encounterId = await encounterService.insertEncounter('dnd5e', {
    system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Ford', gm_notes: [],
  }, made.gm.user);
  const socket = await sockets.connect('/encounter', made.gm.token);
  expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
  const apply = async (...events: DnD5eEncounterEvent[]) =>
    expect(await emitWithAck(socket, 'encounter:request', encounterRequest(events, { encounterId })) as SocketAck).toEqual({ success: true });
  await apply(addEntity(made.id), start);
  const bound = await made.read();
  await made.ok({ expectedRevision: bound.revisions.build, build: bound.build, acquire: [made.take(tough, bound)] });
  await apply(await reviewed(encounterId, "endCombat"));
  const released = await made.read();
  expect(released.calculated.hp).toEqual({ bonus: 9, owed: 6 });
  return { tough, released };
}

describe('maximum HP while a live encounter holds the vitals (catalog-vitals 04, H12, H14)', () => {
  test('a bound save stores the build only; HP edits are refused; after release one settle gives 37 and a second changes nothing', async () => {
    const made = await setup();
    const { tough } = await sDwarf(made);
    const sockets = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Bridge', gm_notes: [],
    }, made.gm.user);
    const socket = await sockets.connect('/encounter', made.gm.token);
    expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    const apply = async (...events: DnD5eEncounterEvent[]) =>
      expect(await emitWithAck(socket, 'encounter:request', encounterRequest(events, { encounterId })) as SocketAck).toEqual({ success: true });
    const instance = async () => (await snapshotModel.getSnapshot(encounterId))!.entityStates[0];
    await apply(addEntity(made.id), start);
    const bound = await made.read();
    expect(bound.context.authority.kind).toBe('live');
    expect(bound.context.capabilities.commands).not.toContain('settleMaxHp');
    expect(await instance()).toMatchObject({ maxHp: 31 });

    // Taking Tough stores the build (marks) only: maximum and credit stay, so its +6 shows as owed.
    const before = await made.stored();
    const pending = await made.ok({ expectedRevision: bound.revisions.build, build: bound.build, acquire: [made.take(tough, bound)] });
    expect(pending.build.features.some(feature => feature.source.catalogId === tough.id)).toBe(true);
    expect(pending.vitals.maxHp).toBe(31);
    expect(pending.calculated.hp).toEqual({ bonus: 9, owed: 6 });
    const held = await made.stored();
    expect(held).toMatchObject({ maximum: 31, credit: 3 });
    expect(held.revisions).toEqual({ ...before.revisions, build: before.revisions.build + 1 });
    expect(await instance()).toMatchObject({ maxHp: 31 });

    // A bound save carrying a forged credit leaves the stored one; settling and an HP edit are refused, writing nothing (H14).
    const forged = (await made.save({ expectedRevision: pending.revisions.build, build: { ...pending.build, hpCredit: 9 } }).expect(200)).body as PcSheet;
    expect(forged.revisions.play).toBe(pending.revisions.play);
    const unforged = await made.stored();
    expect(unforged).toMatchObject({ maximum: 31, credit: 3, revisions: { play: held.revisions.play, carry: held.revisions.carry } });
    expect((await made.settle(forged).expect(409)).body).toMatchObject({ reason: 'liveAuthority' });
    const edit = { expectedRevision: forged.revisions.build, build: forged.build, acquire: [], entity: { hp: 37 } };
    expect((await made.save(edit).expect(409)).body).toMatchObject({ reason: 'liveAuthority' });
    expect(await made.stored()).toEqual(unforged);
    expect(await instance()).toMatchObject({ maxHp: 31 });

    // The encounter ends: the release writes 31 back and the owed +6 stays until settled.
    await apply(await reviewed(encounterId, "endCombat"));
    const released = await made.read();
    expect(released.context.authority.kind).toBe('persistent');
    expect(released.vitals.maxHp).toBe(31);
    expect(released.calculated.hp).toEqual({ bonus: 9, owed: 6 });
    const preSettle = await made.stored();
    // A settle on a stale revision is refused.
    await made.command({ kind: 'settleMaxHp', expected: { build: released.revisions.build - 1, play: released.revisions.play } }).expect(409);
    expect(await made.stored()).toEqual(preSettle);

    // The board that still lists the character hears of the new maximum once; a settle that changes nothing is silent.
    const notices: unknown[] = [];
    socket.on(EncounterSocketEvents.TEMPLATE_UPDATED, (payload: unknown) => notices.push(payload));
    const notice = waitForEvent(socket, EncounterSocketEvents.TEMPLATE_UPDATED);
    const settled = (await made.settle(released).expect(200)).body as PcSheet;
    expect(await notice).toEqual([{ templateId: made.id }]);
    expect(settled.vitals.maxHp).toBe(37);
    expect(settled.calculated.hp).toEqual({ bonus: 9, owed: 0 });
    const after = await made.stored();
    expect(after).toMatchObject({ maximum: 37, credit: 9 });
    expect(after.revisions).toEqual({
      build: preSettle.revisions.build + 1, play: preSettle.revisions.play + 1, carry: preSettle.revisions.carry + 1,
    });
    // Settling again adds nothing, advances no revision and notifies no one; saving the build again writes nothing either.
    const again = (await made.settle(settled).expect(200)).body as PcSheet;
    expect(again.revisions).toEqual(settled.revisions);
    expect(await made.stored()).toEqual(after);
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(notices).toHaveLength(1);
    const resaved = await made.ok({ expectedRevision: settled.revisions.build, build: settled.build });
    expect(resaved.revisions).toEqual(settled.revisions);
    expect(await made.stored()).toEqual(after);
  });

  test('D1: after the release, a maximum typed in Details with 6 owed is the whole 35, and the 6 is booked inside it', async () => {
    const made = await setup();
    const { tough, released } = await boundTough(made);
    // The Details save confirms what it shows: 35 and the credit of every benefit.
    const typed = await made.ok({
      expectedRevision: released.revisions.build, build: released.build, entity: { hp: 35 }, typedMaximum: true, confirmedMaximum: { maximum: 35, credit: 9 },
    });
    expect(typed.vitals.maxHp).toBe(35);
    expect(typed.calculated.hp).toEqual({ bonus: 9, owed: 0 });
    const stored = await made.stored();
    expect(stored).toMatchObject({ maximum: 35, credit: 9 });
    expect((await made.settle(typed).expect(200)).body).toMatchObject({ revisions: typed.revisions });
    const again = await made.ok({ expectedRevision: typed.revisions.build, build: typed.build });
    expect(again.revisions).toEqual(typed.revisions);
    expect(await made.stored()).toEqual(stored);
    // Removing Tough then takes its 6 from the typed number.
    const removed = await made.ok({ expectedRevision: again.revisions.build, build: made.withoutFeature(again, tough) });
    expect(removed.vitals.maxHp).toBe(29);
  });

  test('D2: healed to a numeric full after the release, settling keeps the character full; a wounded one keeps current HP', async () => {
    const made = await setup();
    const { released } = await boundTough(made);
    await made.command({ kind: 'setHp', hp: 20, expected: { build: released.revisions.build, play: released.revisions.play } }).expect(200);
    const wounded = await made.read();
    await made.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: wounded.revisions.build, play: wounded.revisions.play } }).expect(200);
    expect(await made.stored()).toMatchObject({ maximum: 31, currentHp: 31 });
    const settled = (await made.settle(await made.read()).expect(200)).body as PcSheet;
    expect([settled.vitals.maxHp, settled.vitals.currentHp]).toEqual([37, 37]);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9, currentHp: 37 });

    const other = await setup();
    const { released: hurt } = await boundTough(other);
    await other.command({ kind: 'setHp', hp: 20, expected: { build: hurt.revisions.build, play: hurt.revisions.play } }).expect(200);
    const settledHurt = (await other.settle(await other.read()).expect(200)).body as PcSheet;
    expect([settledHurt.vitals.maxHp, settledHurt.vitals.currentHp]).toEqual([37, 20]);
  });

  test('an unbound save after the release applies the owed bonus without a settle', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const sockets = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Gate', gm_notes: [],
    }, made.gm.user);
    const socket = await sockets.connect('/encounter', made.gm.token);
    expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    const apply = async (...events: DnD5eEncounterEvent[]) =>
      expect(await emitWithAck(socket, 'encounter:request', encounterRequest(events, { encounterId })) as SocketAck).toEqual({ success: true });
    await apply(addEntity(made.id), start);
    const bound = await made.read();
    await made.ok({ expectedRevision: bound.revisions.build, build: bound.build, acquire: [made.take(tough, bound)] });
    await apply(await reviewed(encounterId, "endCombat"));
    const released = await made.read();
    const saved = await made.ok({ expectedRevision: released.revisions.build, build: released.build });
    expect(saved.vitals.maxHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });
    expect(species.vitals.maxHp).toBe(31);
  });
});
