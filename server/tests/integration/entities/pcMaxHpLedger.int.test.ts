import { reviewed } from "../../fixtures/lifecycle.js";
import type { RowDataPacket } from 'mysql2/promise';
import { describe, expect, test } from 'vitest';
import type { DnD5eEntityDetails } from 'shared/domain/encounters/dnd5e/entity.js';
import type { DnD5eEncounterEvent } from 'shared/domain/encounters/dnd5e/events/types.js';
import type { PcCatalogCreateInput, PcCatalogOptionDetail } from 'shared/DTO/pcCatalog/types.js';
import type {
  PcAbility, PcAcquireRequest, PcBuild, PcBuildSave, PcClass, PcClassId, PcFeature, PcFeatureChoice, PcFeatureId, PcLevelRecord, PcSheet, PcSheetConflict,
} from 'shared/DTO/pcSheets/types.js';
import { EncounterSocketEvents } from 'shared/sockets/encounters/socketEvents.js';
import type { SocketAck } from 'shared/sockets/types.js';
import { pcOriginPackage } from 'shared/domain/encounters/dnd5e/pcAcquire/originPackage.js';
import { pcBuildOrigin } from 'shared/domain/encounters/dnd5e/pcAcquire/origins.js';
import { resolveAcquirePlan } from 'shared/domain/encounters/dnd5e/pcAcquire/plan.js';
import { outsideFeatureId, resolveChangePlan } from 'shared/domain/encounters/dnd5e/pcChangePlan.js';
import { asiFeatId } from 'shared/domain/encounters/dnd5e/pcLevels.js';
import snapshotModel from 'src/api/encounters/dnd5e/dnd5eEncounterSnapshotsModel.js';
import encounterService from 'src/api/encounters/encounterService.js';
import { dnd5ePool } from 'src/db.js';
import { addEntity, encounterRequest } from '../../fixtures/encounters.js';
import { createCampaign, createGm, createPlayer } from '../../support/factories.js';
import { asToken, createHttpAgent } from '../../support/http.js';
import { gainedFeatures } from '../../support/pcAcquireSetup.js';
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
  expect(leveled.vitals.fullHp).toBe(28);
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
    expect(toughened.vitals.fullHp).toBe(37);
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
      expect(again.vitals.fullHp).toBe(37);
      expect(again.revisions).toEqual(toughened.revisions);
      expect(await made.stored()).toEqual(saved);
    }
    // Refreshing the unchanged species from the Compendium writes nothing either.
    const refreshed = (await made.command({ kind: 'refreshOrigin', originRef: 'species', expected: { build: toughened.revisions.build } }).expect(200)).body as PcSheet;
    expect(refreshed.revisions).toEqual(toughened.revisions);
    expect(await made.stored()).toEqual(saved);

    // H2: Wizard 1 at level 4. The Level stop sends only the base gain (average 4 + CON 2 = 6): 37 + 6 + Dwarf 1 + Tough 2 = 46 (+12 over 34).
    const four = await made.read();
    const leveled = await made.ok({ expectedRevision: four.revisions.build, entity: { hp: four.vitals.fullHp + 6 }, build: {
      ...four.build, classes: [...four.build.classes, { id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }],
      levels: [...four.build.levels ?? [], record(4, WIZARD, 4)],
    } });
    expect(leveled.vitals.fullHp).toBe(46);
    expect(await made.stored()).toMatchObject({ maximum: 46, credit: 12 });

    // H3: Undo level 4 takes the record's 6 and both level-4 benefits: 37 again (+9).
    const undo = resolveChangePlan(leveled, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    expect(undo.entity.hp).toBe(40);
    const undone = await made.ok({ expectedRevision: leveled.revisions.build, build: undo.build, entity: undo.entity });
    expect(undone.vitals.fullHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });

    // H4: removing Tough leaves the Dwarf's +3: 31.
    const removed = await made.ok({ expectedRevision: undone.revisions.build, build: made.withoutFeature(undone, tough) });
    expect(removed.vitals.fullHp).toBe(31);
    expect(await made.stored()).toMatchObject({ maximum: 31, credit: 3 });
  });

  test('H4: removing the species instead of Tough leaves 34', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const toughened = await made.ok({ expectedRevision: species.revisions.build, build: species.build, acquire: [made.take(tough, species)] });
    const build = { ...toughened.build };
    delete build.species;
    const removed = await made.ok({ expectedRevision: toughened.revisions.build, build });
    expect(removed.vitals.fullHp).toBe(34);
    expect(await made.stored()).toMatchObject({ maximum: 34, credit: 6 });
  });

  test('H6: a typed 35 is the whole maximum; Tough makes it 41 and removing Tough returns 35', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    const typed = await made.ok({ expectedRevision: species.revisions.build, build: species.build, entity: { hp: 35 }, typedMaximum: true });
    expect(await made.stored()).toMatchObject({ maximum: 35, credit: 3 });
    const toughened = await made.ok({ expectedRevision: typed.revisions.build, build: typed.build, acquire: [made.take(tough, typed)] });
    expect(toughened.vitals.fullHp).toBe(41);
    const removed = await made.ok({ expectedRevision: toughened.revisions.build, build: made.withoutFeature(toughened, tough) });
    expect(removed.vitals.fullHp).toBe(35);
    expect(await made.stored()).toMatchObject({ maximum: 35, credit: 3 });
  });

  test('H7–H8: a higher maximum keeps current HP, a lower one lowers it to the maximum; temporary HP stays 5', async () => {
    const made = await setup();
    const { tough, species } = await sDwarf(made);
    await made.command({ kind: 'setHp', hp: 20, expected: { build: species.revisions.build, play: species.revisions.play } }).expect(200);
    await made.command({ kind: 'setTempHp', hp: 5, expected: { play: (await made.read()).revisions.play } }).expect(200);
    const wounded = await made.read();
    const vitals = (sheet: PcSheet) => [sheet.vitals.fullHp, sheet.vitals.currentHp, sheet.vitals.tempHp];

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
    expect(removed.vitals.fullHp).toBe(1);
    expect((await made.stored()).credit).toBeUndefined();
    const retaken = await made.ok({ expectedRevision: removed.revisions.build, build: removed.build, acquire: [made.take(tough, removed)] });
    expect(retaken.vitals.fullHp).toBe(3);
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
    expect(leveled.vitals.fullHp).toBe(40);
    const feature: PcFeature = {
      id: 'resilience' as PcFeatureId, name: resilience.name, category: 'class', source: { name: resilience.name, catalogId: resilience.id }, choices: [], paragraphs: [],
    };
    const scaled = await made.ok({ expectedRevision: leveled.revisions.build, build: { ...leveled.build, features: [...leveled.build.features, feature] } });
    expect(scaled.build.features.find(entry => entry.id === feature.id)?.classId).toBe(SORCERER);
    expect(scaled.vitals.fullHp).toBe(45);
    expect(await made.stored()).toMatchObject({ maximum: 45, credit: 5 });

    const catalog = new Map([[sorcerer.id, sorcerer]]);
    // Sorcerer level 7: record 4 + CON 2 and Draconic's 1.
    const sorcererUndo = resolveChangePlan(scaled, { kind: 'removeLevels', fromLevel: 7 }, catalog);
    const fewer = await made.ok({ expectedRevision: scaled.revisions.build, build: sorcererUndo.build, entity: sorcererUndo.entity });
    expect(fewer.vitals.fullHp).toBe(45 - 6 - 1);
    expect(await made.stored()).toMatchObject({ credit: 4 });
    // Fighter level 6: only its record 6 + CON 2.
    const fighterUndo = resolveChangePlan(fewer, { kind: 'removeLevels', fromLevel: 6 }, catalog);
    const undone = await made.ok({ expectedRevision: fewer.revisions.build, build: fighterUndo.build, entity: fighterUndo.entity });
    expect(undone.vitals.fullHp).toBe(38 - 8);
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
    expect(blessed.vitals.fullHp).toBe(140);
    const removed = await made.ok({ expectedRevision: blessed.revisions.build, build: made.withoutFeature(blessed, boon) });
    expect(removed.vitals.fullHp).toBe(100);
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
      expect(refused).toMatchObject({ reason: 'stale', domain: 'build', sheet: { vitals: { fullHp: 31 } } });
      expect(await made.stored()).toEqual(before);
    }
    const saved = await made.ok({ ...body, confirmedMaximum: { maximum: 37, credit: 9 } });
    expect(saved.vitals.fullHp).toBe(37);
    // A typed maximum from the stat-block editor since the preview changes the result: the old confirmation is stale.
    await asToken(made.http.put(`/api/dnd5e/entities/${made.id}?campaignId=${made.campaign.id}`), made.gm.token).send({ data: { hp: 40 } }).expect(200);
    const edited = await made.read();
    const removal = { expectedRevision: edited.revisions.build, build: made.withoutFeature(edited, tough) };
    await made.save({ ...removal, confirmedMaximum: { maximum: 31, credit: 3 } }).expect(409);
    expect((await made.ok({ ...removal, confirmedMaximum: { maximum: 34, credit: 3 } })).vitals.fullHp).toBe(34);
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
    expect(leveled.vitals.fullHp).toBe(46);
    const stored = await made.stored();
    expect(stored).toMatchObject({ maximum: 46, credit: 12 });
    // Saving it again adds nothing and writes nothing.
    const again = await made.ok({ expectedRevision: leveled.revisions.build, build: leveled.build });
    expect(again.revisions).toEqual(leveled.revisions);
    expect(await made.stored()).toEqual(stored);

    const undo = resolveChangePlan(leveled, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    const undone = await made.ok({ expectedRevision: leveled.revisions.build, build: undo.build, entity: undo.entity });
    expect(undone.vitals.fullHp).toBe(37);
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
    expect([toughened.vitals.fullHp, toughened.vitals.currentHp]).toEqual([37, 37]);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9, currentHp: 37 });
    // A typed maximum stays manual: current HP is kept, not raised.
    const typed = await made.ok({ expectedRevision: toughened.revisions.build, build: toughened.build, entity: { hp: 40 }, typedMaximum: true });
    expect([typed.vitals.fullHp, typed.vitals.currentHp]).toEqual([40, 37]);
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
    expect([leveled.vitals.fullHp, leveled.vitals.currentHp]).toEqual([46, 46]);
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
    expect([saved.vitals.fullHp, saved.vitals.currentHp]).toEqual([31, 28]);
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
    expect((await made.ok(body)).vitals.fullHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });
  });
});

/** The character in a started encounter, which holds its hit points until `end`. */
async function enter(made: Made) {
  const sockets = await startSocketServer();
  const encounterId = await encounterService.insertEncounter('dnd5e', {
    system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Ford', gm_notes: [],
  }, made.gm.user);
  const socket = await sockets.connect('/encounter', made.gm.token);
  expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
  const apply = async (...events: DnD5eEncounterEvent[]) =>
    expect(await emitWithAck(socket, 'encounter:request', encounterRequest(events, { encounterId })) as SocketAck).toEqual({ success: true });
  const instance = async () => (await snapshotModel.getSnapshot(encounterId))!.entityStates[0];
  await apply(addEntity(made.id), start);
  return { apply, instance, end: async () => apply(await reviewed(encounterId, 'endCombat')) };
}

/** H12's start: S-Dwarf at 31 takes Tough while a live encounter holds the vitals, then the encounter ends: 31 with 6 owed. */
async function boundTough(made: Made) {
  const { tough } = await sDwarf(made);
  const encounter = await enter(made);
  const bound = await made.read();
  await made.ok({ expectedRevision: bound.revisions.build, build: bound.build, acquire: [made.take(tough, bound)] });
  await encounter.end();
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
    expect(pending.vitals.fullHp).toBe(31);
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
    expect(released.vitals.fullHp).toBe(31);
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
    expect(settled.vitals.fullHp).toBe(37);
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
    expect(typed.vitals.fullHp).toBe(35);
    expect(typed.calculated.hp).toEqual({ bonus: 9, owed: 0 });
    const stored = await made.stored();
    expect(stored).toMatchObject({ maximum: 35, credit: 9 });
    expect((await made.settle(typed).expect(200)).body).toMatchObject({ revisions: typed.revisions });
    const again = await made.ok({ expectedRevision: typed.revisions.build, build: typed.build });
    expect(again.revisions).toEqual(typed.revisions);
    expect(await made.stored()).toEqual(stored);
    // Removing Tough then takes its 6 from the typed number.
    const removed = await made.ok({ expectedRevision: again.revisions.build, build: made.withoutFeature(again, tough) });
    expect(removed.vitals.fullHp).toBe(29);
  });

  test('D2: healed to a numeric full after the release, settling keeps the character full; a wounded one keeps current HP', async () => {
    const made = await setup();
    const { released } = await boundTough(made);
    await made.command({ kind: 'setHp', hp: 20, expected: { build: released.revisions.build, play: released.revisions.play } }).expect(200);
    const wounded = await made.read();
    await made.command({ kind: 'rest', rest: { kind: 'long', completed: true }, expected: { build: wounded.revisions.build, play: wounded.revisions.play } }).expect(200);
    expect(await made.stored()).toMatchObject({ maximum: 31, currentHp: 31 });
    const settled = (await made.settle(await made.read()).expect(200)).body as PcSheet;
    expect([settled.vitals.fullHp, settled.vitals.currentHp]).toEqual([37, 37]);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9, currentHp: 37 });

    const other = await setup();
    const { released: hurt } = await boundTough(other);
    await other.command({ kind: 'setHp', hp: 20, expected: { build: hurt.revisions.build, play: hurt.revisions.play } }).expect(200);
    const settledHurt = (await other.settle(await other.read()).expect(200)).body as PcSheet;
    expect([settledHurt.vitals.fullHp, settledHurt.vitals.currentHp]).toEqual([37, 20]);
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
    expect(saved.vitals.fullHp).toBe(37);
    expect(await made.stored()).toMatchObject({ maximum: 37, credit: 9 });
    expect(species.vitals.fullHp).toBe(31);
  });
});

describe('maximum HP when a lowered Constitution modifier leaves surviving levels (build save)', () => {
  /**
   * Bruna's numbers on a d8 Dwarf: CON 15, records 8 / 5 / 5, maximum 27. Level 4 is taken first (35), and its +1 is
   * answered afterwards, on the finished stop, which raises all four levels.
   */
  async function bruna(made: Made) {
    const dwarf = await made.create({ kind: 'species', name: 'Dwarf', description: 'Stout.', metadata: { hitPointBonus: { by: 'level', amount: 1 } } });
    const tough = await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', metadata: { hitPointBonus: { by: 'level', amount: 2 } } });
    const improvement = await made.create({
      kind: 'feat', name: 'Hardy Improvement', description: 'Harder.', metadata: { abilityIncreases: [{ ability: 'con', amount: 1 }] },
    });
    const records = [record(1, FIGHTER, 8, 'max'), record(2, FIGHTER, 5), record(3, FIGHTER, 5), record(4, FIGHTER, 5)];
    const initial = await made.read();
    const three = await made.ok({
      expectedRevision: initial.revisions.build, build: { ...initial.build, startingClassId: FIGHTER, classes: [fighter(3)], levels: records.slice(0, 3) },
    });
    const build = { ...three.build, species: pcBuildOrigin(dwarf) };
    const species = await made.ok({ expectedRevision: three.revisions.build, build, acquire: [made.take(dwarf, three, build)] });
    expect(species.vitals.fullHp).toBe(27);
    const four = await made.ok({
      expectedRevision: species.revisions.build, entity: { hp: 34 }, build: { ...species.build, classes: [fighter(4)], levels: records },
    });
    expect(four.vitals.fullHp).toBe(35);

    const feature: PcFeature = {
      id: asiFeatId(4) as PcFeatureId, name: improvement.name, category: 'feat', source: { name: improvement.name, catalogId: improvement.id },
      choices: [], paragraphs: [], acquiredAtLevel: 4,
    };
    const answered: PcBuild = { ...four.build, features: [...four.build.features, feature] };
    // A feat's fixed increase starts unticked in a plan, so it is named here as the stop ticks it.
    const keys = resolveAcquirePlan(improvement, { build: answered, entity: four.entity, characterLevel: 4, featureId: feature.id })
      .lines.filter(line => line.kind === 'abilityIncrease').map(line => line.key);
    const raised = await made.ok({
      expectedRevision: four.revisions.build, build: answered, acquire: [{ optionId: improvement.id, featureId: feature.id, keys }],
    });
    expect([raised.vitals.fullHp, raised.entity.abilityScores.con]).toEqual([39, 16]);
    return { tough, improvement, raised };
  }

  test('an increase answered after the level reloads, Undo saves 27 once, and the level retaken with Tough gives 43', async () => {
    const made = await setup({ con: 15 }, 24);
    const { tough, improvement } = await bruna(made);
    const reloaded = await made.read();
    const undo = resolveChangePlan(reloaded, { kind: 'removeLevels', fromLevel: 4 }, new Map([[improvement.id, improvement]]));
    // The request's base is 39 − (5 + 3). The save takes 1 from each of three levels and releases the Dwarf's 4th point.
    expect(undo.entity).toMatchObject({ hp: 31, abilityScores: { con: 15 } });

    // A stale preview is refused and writes nothing.
    const before = await made.stored();
    await made.save({ expectedRevision: reloaded.revisions.build - 1, build: undo.build, entity: undo.entity }).expect(409);
    expect(await made.stored()).toEqual(before);

    const lowered = await made.ok({ expectedRevision: reloaded.revisions.build, build: undo.build, entity: undo.entity });
    expect([lowered.vitals.fullHp, lowered.entity.abilityScores.con]).toEqual([27, 15]);
    expect(await made.stored()).toMatchObject({ maximum: 27, credit: 3 });
    const again = await made.ok({ expectedRevision: lowered.revisions.build, build: (await made.read()).build });
    expect(again.revisions).toEqual(lowered.revisions);

    const build: PcBuild = { ...again.build, classes: [fighter(4)], levels: [...again.build.levels ?? [], record(4, FIGHTER, 5)] };
    const retaken = await made.ok({ expectedRevision: again.revisions.build, build, entity: { hp: 34 }, acquire: [made.take(tough, again, build)] });
    expect(retaken.vitals.fullHp).toBe(43);
    expect(await made.stored()).toMatchObject({ maximum: 43, credit: 12 });
  });

  test('an encounter holding the vitals refuses the Undo\'s maximum and keeps every revision', async () => {
    const made = await setup({ con: 15 }, 24);
    const { improvement } = await bruna(made);
    const sockets = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Ford', gm_notes: [],
    }, made.gm.user);
    const socket = await sockets.connect('/encounter', made.gm.token);
    expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    expect(await emitWithAck(socket, 'encounter:request', encounterRequest([addEntity(made.id), start], { encounterId })) as SocketAck)
      .toEqual({ success: true });
    const bound = await made.read();
    expect(bound.context.authority.kind).toBe('live');
    const before = await made.stored();
    const undo = resolveChangePlan(bound, { kind: 'removeLevels', fromLevel: 4 }, new Map([[improvement.id, improvement]]));
    expect(undo.entity.hp).toBe(31);
    const refused = await made.save({ expectedRevision: bound.revisions.build, build: undo.build, entity: undo.entity }).expect(409);
    expect(refused.body).toMatchObject({ reason: 'liveAuthority', sheet: { vitals: { fullHp: 39 } } });
    expect(await made.stored()).toEqual(before);
    expect(before).toMatchObject({ maximum: 39, credit: 4 });
    // A save that gives up the increase alone changes the score, and leaves the maximum to the encounter.
    const freed = await made.ok({ expectedRevision: bound.revisions.build, build: made.withoutFeature(bound, improvement) });
    expect(freed.entity.abilityScores.con).toBe(15);
    expect(await made.stored()).toMatchObject({ maximum: 39 });
  });
});

describe('the server moves the maximum with every Constitution increase taken or given up (B fix round)', () => {
  const conDex = ['con', 'dex'].map(value => ({ value, label: value.toUpperCase() }));
  const pick = (ability: string, weight?: number): PcFeatureChoice =>
    ({ key: 'ability', selections: [{ key: ability, label: ability.toUpperCase(), ...(weight ? { weight } : {}) }] });
  const shown = (sheet: PcSheet) => [sheet.vitals.fullHp, sheet.entity.abilityScores.con];
  const featureOf = (option: PcCatalogOptionDetail, id: string, choices: PcFeatureChoice[] = []): PcFeature => ({
    id: id as PcFeatureId, name: option.name, category: 'feat', source: { name: option.name, catalogId: option.id }, choices, paragraphs: [],
  });
  const conFeat = (made: Made, name = 'Hardy Improvement') =>
    made.create({ kind: 'feat', name, description: 'Harder.', metadata: { abilityIncreases: [{ ability: 'con', amount: 1 }] } });
  const increaseKeys = (option: PcCatalogOptionDetail, sheet: PcSheet, build: PcBuild, featureId?: PcFeatureId, selections?: PcFeatureChoice[]) =>
    resolveAcquirePlan(option, { build, entity: sheet.entity, characterLevel: 4, ...(featureId && { featureId }), ...(selections && { selections }) })
      .lines.filter(line => line.kind === 'abilityIncrease').map(line => line.key);

  /** A Fighter with these recorded dice; `hp` is the maximum they leave at the Constitution given. */
  async function levelled(con: number, hp: number, dice = [8, 5, 5, 5]) {
    const made = await setup({ con }, hp);
    const initial = await made.read();
    const sheet = await made.ok({ expectedRevision: initial.revisions.build, build: { ...initial.build, startingClassId: FIGHTER,
      classes: [fighter(dice.length)], levels: dice.map((value, index) => record(index + 1, FIGHTER, value, index ? 'average' : 'max')) } });
    expect(shown(sheet)).toEqual([hp, con]);
    return { made, sheet };
  }
  /** Adds a feat with a fixed +1 CON, as its preview's ticked lines send it: no maximum in the request. */
  const addFeat = (made: Made, sheet: PcSheet, option: PcCatalogOptionDetail, id = 'feature-hardy') => {
    const build = { ...sheet.build, features: [...sheet.build.features, featureOf(option, id)] };
    return made.ok({ expectedRevision: sheet.revisions.build, build,
      acquire: [{ optionId: option.id, featureId: id, keys: increaseKeys(option, sheet, build, id as PcFeatureId) }] });
  };

  test('B-R1: a held increase answered DEX → CON → DEX moves 31 to 35 and back, however often, and Undo of its level is right', async () => {
    const { made, sheet } = await levelled(15, 31);
    const asi = await made.create({ kind: 'feat', name: 'Even Improvement', description: 'Two points.',
      choices: [{ key: 'ability', label: 'Increase', kind: 'weightedAbility', distributions: [[2], [1, 1]], values: conDex }] });
    const id = asiFeatId(4) as PcFeatureId;
    /** The held feature's changed answer, as Edit choices and Edit feature both save it. */
    const answer = (current: PcSheet, ability: string) => {
      const held = current.build.features.some(feature => feature.id === id);
      const features = held ? current.build.features : [...current.build.features, { ...featureOf(asi, id), acquiredAtLevel: 4 }];
      return made.ok({ expectedRevision: current.revisions.build, build: { ...current.build, features }, acquire: [{
        optionId: asi.id, featureId: id, selections: [{ ...pick(ability, 2), distribution: [2] }], keys: [`${asi.id}:abilityIncrease:choice.ability.${ability}`],
      }] });
    };
    let current = await answer(sheet, 'dex');
    expect(shown(current)).toEqual([31, 15]);
    for (const [ability, hp, con] of [['con', 35, 17], ['dex', 31, 15], ['con', 35, 17]] as const) {
      current = await answer(current, ability);
      expect(shown(current)).toEqual([hp, con]);
      expect(shown(await made.read())).toEqual([hp, con]);
    }
    const undo = resolveChangePlan(current, { kind: 'removeLevels', fromLevel: 4 }, new Map([[asi.id, asi]]));
    const undone = await made.ok({ expectedRevision: current.revisions.build, build: undo.build, entity: undo.entity });
    // 8 + 5 + 5 and +2 on three levels.
    expect(shown(undone)).toEqual([24, 15]);
    expect(shown(await made.read())).toEqual([24, 15]);
  });

  test('B-R2: the level whose roll is saved together with the increase counts once: 44, and Undo gives 31', async () => {
    const { made, sheet } = await levelled(15, 31);
    const improvement = await conFeat(made);
    const id = asiFeatId(5) as PcFeatureId;
    const build: PcBuild = { ...sheet.build, classes: [fighter(5)], levels: [...sheet.build.levels ?? [], record(5, FIGHTER, 6)],
      features: [...sheet.build.features, { ...featureOf(improvement, id), acquiredAtLevel: 5 }] };
    // The base is the level's gain at the Constitution held: 31 + 6 + 2. The +1 then moves all five levels.
    const raised = await made.ok({ expectedRevision: sheet.revisions.build, build, entity: { hp: 39 },
      acquire: [{ optionId: improvement.id, featureId: id, keys: increaseKeys(improvement, sheet, build, id) }] });
    expect(shown(raised)).toEqual([44, 16]);
    const reloaded = await made.read();
    expect(shown(reloaded)).toEqual([44, 16]);
    const undo = resolveChangePlan(reloaded, { kind: 'removeLevels', fromLevel: 5 }, new Map([[improvement.id, improvement]]));
    expect(shown(await made.ok({ expectedRevision: reloaded.revisions.build, build: undo.build, entity: undo.entity }))).toEqual([31, 15]);
  });

  test('B-R2: a level that arrives without its roll moves nothing; its roll, then an increase, give 44', async () => {
    const { made, sheet } = await levelled(15, 31);
    const improvement = await conFeat(made);
    const waiting: PcLevelRecord = { level: 5, classId: FIGHTER, spells: [] };
    const five = await made.ok({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, classes: [fighter(5)], levels: [...sheet.build.levels ?? [], waiting] } });
    expect(shown(five)).toEqual([31, 15]);
    const rolled = await made.ok({ expectedRevision: five.revisions.build, entity: { hp: 39 },
      build: { ...five.build, levels: five.build.levels!.map(entry => entry.level === 5 ? record(5, FIGHTER, 6) : entry) } });
    expect(shown(rolled)).toEqual([39, 15]);
    expect(shown(await addFeat(made, rolled, improvement))).toEqual([44, 16]);
  });

  test('B-R3: a player removes, or undoes, an increase whose option the GM hid: 35 back to 31', async () => {
    const { made, sheet } = await levelled(15, 31);
    const improvement = await conFeat(made);
    const hide = (hidden: boolean) =>
      asToken(made.http.put(`/api/dnd5e/pc-options/${improvement.id}/visibility`), made.gm.token).send({ hidden }).expect(200);
    const raised = await addFeat(made, sheet, improvement);
    expect(shown(raised)).toEqual([35, 16]);
    await hide(true);
    const hidden = await made.read();
    const held = hidden.build.features.find(feature => feature.id === 'feature-hardy');
    expect(held?.source.catalogId).toBeUndefined();
    const removed = await made.ok({ expectedRevision: hidden.revisions.build, build: { ...hidden.build, features: [] } });
    expect(shown(removed)).toEqual([31, 15]);
    expect(shown(await made.read())).toEqual([31, 15]);

    // Undo keeps a feature the player cannot read, so its point stays and only the level's 5 + 3 goes. Removing it then
    // leaves the three levels at 24.
    await hide(false);
    const feature = { ...featureOf(improvement, asiFeatId(4)), acquiredAtLevel: 4 };
    const build = { ...removed.build, features: [feature] };
    const again = await made.ok({ expectedRevision: removed.revisions.build, build,
      acquire: [{ optionId: improvement.id, featureId: feature.id, keys: increaseKeys(improvement, removed, build, feature.id) }] });
    expect(shown(again)).toEqual([35, 16]);
    await hide(true);
    const unread = await made.read();
    const undo = resolveChangePlan(unread, { kind: 'removeLevels', fromLevel: 4 }, new Map());
    const undone = await made.ok({ expectedRevision: unread.revisions.build, build: undo.build, entity: undo.entity });
    expect(shown(undone)).toEqual([27, 16]);
    expect(shown(await made.ok({ expectedRevision: undone.revisions.build, build: { ...undone.build, features: [] } }))).toEqual([24, 15]);
  });

  test('B-R4: a level at its floor of 1 gains nothing from a modifier of 0: 12, level 4 with +1 CON gives 19, Undo 12', async () => {
    // CON 9 (−1): 7 + 1 + 4.
    const { made, sheet } = await levelled(9, 12, [8, 1, 5]);
    const improvement = await conFeat(made);
    const id = asiFeatId(4) as PcFeatureId;
    const build: PcBuild = { ...sheet.build, classes: [fighter(4)], levels: [...sheet.build.levels ?? [], record(4, FIGHTER, 5)],
      features: [{ ...featureOf(improvement, id), acquiredAtLevel: 4 }] };
    const raised = await made.ok({ expectedRevision: sheet.revisions.build, build, entity: { hp: 16 },
      acquire: [{ optionId: improvement.id, featureId: id, keys: increaseKeys(improvement, sheet, build, id) }] });
    expect(shown(raised)).toEqual([19, 10]);
    const undo = resolveChangePlan(raised, { kind: 'removeLevels', fromLevel: 4 }, new Map([[improvement.id, improvement]]));
    expect(shown(await made.ok({ expectedRevision: raised.revisions.build, build: undo.build, entity: undo.entity }))).toEqual([12, 9]);
  });

  test('B-R5: a refresh after the lineage stops replacing the species\' +2 CON gives it with its hit points; giving up the species takes both', async () => {
    const { made, sheet } = await levelled(14, 31);
    const lineage = await made.create({ kind: 'lineage', name: 'Synthetic Reed', description: 'Reed.', metadata: { replacesParentGrants: ['ability-con'] } });
    const kin = await made.create({ kind: 'species', name: 'Synthetic Kin', description: 'Kin.', metadata: { abilityIncreases: [{ ability: 'con', amount: 2 }, { ability: 'cha', amount: 1 }] },
      choices: [{ kind: 'lineage', key: 'lineage', label: 'Lineage', count: 1, optionIds: [lineage.id] }] });
    const build: PcBuild = { ...sheet.build, species: pcBuildOrigin(kin) };
    const selections: PcFeatureChoice[] = [{ key: 'lineage', selections: [{ key: String(lineage.id), label: lineage.name, catalogId: lineage.id }] }];
    const plan = (option: PcCatalogOptionDetail, extra: object = {}) => ({ optionId: option.id, keys: resolveAcquirePlan(option,
      { build, entity: sheet.entity, characterLevel: 4, ...extra }).lines
      .filter(line => line.apply && !line.alreadyPresent && (!line.unticked || line.unticked === 'abilityIncrease')).map(line => line.key) });
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build,
      acquire: [{ ...plan(kin, { selections, options: new Map([[lineage.id, lineage]]) }), selections }, plan(lineage)] });
    expect(shown(taken)).toEqual([31, 14]);

    await asToken(made.http.put(`/api/dnd5e/pc-options/${lineage.id}`), made.gm.token).send({ expectedRevision: lineage.revision, kind: 'lineage', name: 'Synthetic Reed', description: 'Reed.' }).expect(200);
    const feature = taken.build.features.find(entry => entry.source.catalogId === lineage.id)!;
    const refresh = (current: PcSheet) =>
      made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`, expected: { build: current.revisions.build } });
    const refreshed = (await refresh(taken).expect(200)).body as PcSheet;
    expect(shown(refreshed)).toEqual([35, 16]);
    // A second refresh, and the stale one again, move nothing.
    expect(shown((await refresh(refreshed).expect(200)).body as PcSheet)).toEqual([35, 16]);
    await refresh(taken).expect(409);
    expect(shown(await made.read())).toEqual([35, 16]);

    const swap = resolveChangePlan(refreshed, { kind: 'species' }, new Map([[kin.id, kin], [lineage.id, lineage]]));
    const swapped = await made.ok({ expectedRevision: refreshed.revisions.build, build: swap.build, entity: swap.entity });
    expect(shown(swapped)).toEqual([31, 14]);
  });

  test('a custom background feat turned off at Origin takes its hit points: 35 back to 31', async () => {
    const { made, sheet } = await levelled(15, 31);
    const improvement = await conFeat(made);
    const background = await made.create({ kind: 'background', name: 'Synthetic Ferrier', description: 'Ferries.' });
    const id = 'feature-other' as PcFeatureId;
    const build: PcBuild = { ...sheet.build, background: { ...pcBuildOrigin(background), custom: { feat: id } }, features: [featureOf(improvement, id)] };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build,
      acquire: [{ optionId: improvement.id, featureId: id, keys: increaseKeys(improvement, sheet, build, id) }] });
    expect(shown(taken)).toEqual([35, 16]);
    const off: PcBuild = { ...taken.build, background: { ...taken.build.background! }, features: [] };
    delete off.background!.custom;
    expect(shown(await made.ok({ expectedRevision: taken.revisions.build, build: off }))).toEqual([31, 15]);
    expect(shown(await made.read())).toEqual([31, 15]);
  });

  test('a typed maximum stays as typed, a typed Constitution moves none, and one typed with a removal counts only the removal', async () => {
    const { made, sheet } = await levelled(15, 31);
    const improvement = await conFeat(made);
    const build = { ...sheet.build, features: [featureOf(improvement, 'feature-hardy')] };
    const typed = await made.ok({ expectedRevision: sheet.revisions.build, build, entity: { hp: 40 }, typedMaximum: true,
      acquire: [{ optionId: improvement.id, featureId: 'feature-hardy', keys: increaseKeys(improvement, sheet, build, 'feature-hardy' as PcFeatureId) }] });
    expect(shown(typed)).toEqual([40, 16]);
    const scores = typed.entity.abilityScores;
    const score = await made.ok({ expectedRevision: typed.revisions.build, build: typed.build, entity: { abilityScores: { ...scores, con: 18 } } });
    expect(shown(score)).toEqual([40, 18]);
    // 18 lowered to 15 while the feat goes: one point is the feat's, which takes 4 (+3 → +2). The other two were typed and take none.
    const lowered = await made.ok({ expectedRevision: score.revisions.build, build: { ...score.build, features: [] }, entity: { abilityScores: { ...scores, con: 15 } } });
    expect(shown(lowered)).toEqual([36, 15]);
  });

  test('a confirmed maximum is held against the server\'s own move: another number is 409 stale and writes nothing', async () => {
    const { made, sheet } = await levelled(15, 31);
    const improvement = await conFeat(made);
    const build = { ...sheet.build, features: [featureOf(improvement, 'feature-hardy')] };
    const body = { expectedRevision: sheet.revisions.build, build,
      acquire: [{ optionId: improvement.id, featureId: 'feature-hardy', keys: increaseKeys(improvement, sheet, build, 'feature-hardy' as PcFeatureId) }] };
    const before = await made.stored();
    await made.save({ ...body, confirmedMaximum: { maximum: 31, credit: 0 } }).expect(409);
    expect(await made.stored()).toEqual(before);
    expect(shown(await made.ok({ ...body, confirmedMaximum: { maximum: 35, credit: 0 } }))).toEqual([35, 16]);
  });

  // Fix round 2: the bodies of the client's table ("a confirmed save is never refused over its maximum") with the same
  // numbers: 40 at CON 15, 44 at CON 16 or 17, and 31 without level 4's 7.
  const DICE = [10, 8, 7, 7];
  const LINEAGE_FEAT = 'custom-lineage-feat';

  test.each([
    ['leaves the modifier', 16, 44, [44, 17], 44],
    ['takes the modifier', 15, 40, [44, 16], 40],
  ])('B-R6: a changed species feat whose point %s is released once, and the confirmed maximum is accepted', async (_, con, hp, held, confirmed) => {
    const { made, sheet } = await levelled(con, hp, DICE);
    const boon = await conFeat(made, 'Hardy Boon');
    const lucky = await made.create({ kind: 'feat', name: 'Lucky', description: 'Luck.' });
    const lineage = await made.create({ kind: 'species', name: 'Wandering Kin', description: 'Kin.',
      choices: [{ key: LINEAGE_FEAT, kind: 'feat', label: 'Choose a feat', count: 1, filter: { families: [] } }] });
    const options = new Map([boon, lucky, lineage].map(option => [option.id, option]));
    const answer = (current: PcSheet, build: PcBuild, pickOf: PcCatalogOptionDetail): PcAcquireRequest[] => {
      const selections: PcFeatureChoice[] = [{ key: LINEAGE_FEAT, selections: [{ key: String(pickOf.id), label: pickOf.name, catalogId: pickOf.id }] }];
      const keys = (option: PcCatalogOptionDetail, extra: object = {}) => resolveAcquirePlan(option, { build, entity: current.entity, characterLevel: 4, options, ...extra })
        .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return [{ optionId: lineage.id, selections, keys: keys(lineage, { selections }) }, ...pickOf === boon ? [{ optionId: boon.id, keys: increaseKeys(boon, current, build) }] : []];
    };
    const build: PcBuild = { ...sheet.build, species: pcBuildOrigin(lineage) };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build, acquire: answer(sheet, build, boon) });
    expect(shown(taken)).toEqual(held);
    const changed = await made.ok({ expectedRevision: taken.revisions.build, build: taken.build, acquire: answer(taken, taken.build, lucky),
      confirmedMaximum: { maximum: confirmed, credit: 0 } });
    expect(shown(changed)).toEqual([confirmed, con]);
    expect(gainedFeatures(changed.build).map(feature => feature.name)).toEqual(['Lucky']);
    expect(shown(await made.read())).toEqual([confirmed, con]);
  });

  test.each([
    ['both points off the score it sends', 15, { maximum: 40, credit: 0 }],
    ['only the split off it, the feat being unread', 16, undefined],
  ])('B-R7: a typed background linked with %s ends at 40 and CON 15', async (_, sent, confirmedMaximum) => {
    const { made, sheet } = await levelled(15, 40, DICE);
    const boon = await conFeat(made, 'Hardy Boon');
    const harbor = await made.create({ kind: 'background', name: 'Harbor Hand', description: 'Docks.' });
    const id = 'feature-boon' as PcFeatureId;
    const build: PcBuild = { ...sheet.build, features: [featureOf(boon, id)], background: { name: 'Quarry Hand', custom: { feat: id,
      abilities: [{ ability: 'con', amount: 1 }, { ability: 'str', amount: 1 }, { ability: 'wis', amount: 1 }] } } };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build,
      acquire: [{ optionId: boon.id, featureId: id, keys: increaseKeys(boon, sheet, build, id) }] });
    expect(shown(taken)).toEqual([44, 17]);
    const { str, wis } = sheet.entity.abilityScores;
    const linked = await made.ok({ expectedRevision: taken.revisions.build, build: { ...taken.build, background: pcBuildOrigin(harbor), features: [] },
      entity: { abilityScores: { ...taken.entity.abilityScores, con: sent, str, wis } }, ...(confirmedMaximum && { confirmedMaximum }) });
    expect(shown(linked)).toEqual([40, 15]);
    expect(linked.entity.abilityScores).toEqual(sheet.entity.abilityScores);
  });

  test('B-R8: Undo of an answer whose choice the GM removed gives back its stored weight, and the confirmed 31 is accepted', async () => {
    const { made, sheet } = await levelled(15, 40, DICE);
    const text = { kind: 'feat' as const, name: 'Steeled', description: 'Two points.' };
    const steeled = await made.create({ ...text, choices: [{ key: 'ability', label: 'Increase', kind: 'weightedAbility', distributions: [[2], [1, 1]], values: conDex }] });
    const id = asiFeatId(4) as PcFeatureId;
    const build = { ...sheet.build, features: [{ ...featureOf(steeled, id), acquiredAtLevel: 4 }] };
    const raised = await made.ok({ expectedRevision: sheet.revisions.build, build, acquire: [{
      optionId: steeled.id, featureId: id, selections: [{ ...pick('con', 2), distribution: [2] }], keys: [`${steeled.id}:abilityIncrease:choice.ability.con`],
    }] });
    expect(shown(raised)).toEqual([44, 17]);
    await asToken(made.http.put(`/api/dnd5e/pc-options/${steeled.id}`), made.gm.token).send({ ...text, expectedRevision: steeled.revision, choices: [] }).expect(200);
    const current = await made.read();
    const now = (await asToken(made.http.get(`/api/dnd5e/pc-options/${steeled.id}?campaignId=${made.campaign.id}`), made.owner.token).expect(200)).body as PcCatalogOptionDetail;
    expect(now.choices).toEqual([]);
    const undo = resolveChangePlan(current, { kind: 'removeLevels', fromLevel: 4 }, new Map([[steeled.id, now]]));
    const undone = await made.ok({ expectedRevision: current.revisions.build, build: undo.build, entity: undo.entity, confirmedMaximum: { maximum: 31, credit: 0 } });
    expect(shown(undone)).toEqual([31, 15]);
  });

  test('a capstone held without its increase moves nothing by itself; taken later it gives 20 levels their hit points up to its maximum, and Undo returns level 19', async () => {
    // d12: 12 + 19 × 7 = 145. Constitution 20 gives 245 and 24 gives 285. From 23 (265) the maximum of 25 leaves +2: 285.
    for (const [con, die, raised, after] of [[20, 245, 24, 285], [23, 265, 25, 285]] as const) {
      const { made, sheet } = await levelled(con, die, [12, ...Array<number>(19).fill(7)]);
      const capstone = await made.create({ kind: 'classFeature', name: 'Titan Within', description: 'Vast.', level: 20,
        metadata: { abilityIncreases: [{ ability: 'con', amount: 4, ceiling: 25 }] } });
      const id = 'feature-titan' as PcFeatureId;
      const feature: PcFeature = { ...featureOf(capstone, id), category: 'class', classId: FIGHTER, level: 20, acquiredAtLevel: 20 };
      const before = await made.ok({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [feature] } });
      expect(shown(before)).toEqual([die, con]);
      const plan = resolveAcquirePlan(capstone, { build: before.build, entity: before.entity, characterLevel: 20, featureId: id });
      expect(plan.lines.filter(line => line.kind === 'abilityIncrease')).toMatchObject([{ unticked: 'abilityIncrease' }]);

      const taken = await made.ok({ expectedRevision: before.revisions.build, build: before.build, confirmedMaximum: { maximum: after, credit: 0 },
        acquire: [{ optionId: capstone.id, featureId: id, keys: increaseKeys(capstone, before, before.build, id) }] });
      expect(shown(taken)).toEqual([after, raised]);
      const reloaded = await made.read();
      expect(shown(reloaded)).toEqual([after, raised]);
      const undo = resolveChangePlan(reloaded, { kind: 'removeLevels', fromLevel: 20 }, new Map([[capstone.id, capstone]]));
      const undone = await made.ok({ expectedRevision: reloaded.revisions.build, build: undo.build, entity: undo.entity });
      expect(shown(undone)).toEqual([die - 7 - Math.floor((con - 10) / 2), con]);
    }
  });

  test('a background increase cut short at 20 is recorded by the server alone, and replacing the background takes back only that point', async () => {
    // 8 + 5 + 5 + 5 and +4 on four levels are 39, and 43 at +5. The background prints +2.
    const { made, sheet } = await levelled(19, 39);
    const stern = await made.create({ kind: 'background', name: 'Stern', description: 'Firm.', metadata: { abilityIncreases: [{ ability: 'con', amount: 2, ceiling: 20 }] } });
    const build = { ...sheet.build, background: pcBuildOrigin(stern) };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: stern.id, keys: increaseKeys(stern, sheet, build) }] });
    expect(shown(taken)).toEqual([43, 20]);
    let current = await made.read();
    for (const applied of [['fixed.con'], ['fixed.con', 'capped.con=2']]) {
      current = await made.ok({ expectedRevision: current.revisions.build, build: { ...current.build, background: { ...current.build.background!, applied } } });
      expect(current.build.background?.applied).toEqual(['fixed.con', 'capped.con=1']);
    }
    const plan = resolveChangePlan(current, { kind: 'background', to: { name: 'Drifter' } }, new Map([[stern.id, stern]]));
    const replaced = await made.ok({ expectedRevision: current.revisions.build, build: plan.build, entity: plan.entity });
    expect(shown(replaced)).toEqual([39, 19]);
  });

  test('B-R9: a level moved to another class during an encounter keeps its roll, its record and every revision', async () => {
    const { made, sheet } = await levelled(15, 40, DICE);
    const two = await made.ok({ expectedRevision: sheet.revisions.build, build: { ...sheet.build,
      classes: [fighter(3), { id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 }],
      levels: sheet.build.levels!.map(entry => entry.level === 2 ? { ...entry, classId: WIZARD } : entry) } });
    const sockets = await startSocketServer();
    const encounterId = await encounterService.insertEncounter('dnd5e', {
      system_id: await encounterService.getSystemId('dnd5e'), campaign_id: made.campaign.id, name: 'Ford', gm_notes: [],
    }, made.gm.user);
    const socket = await sockets.connect('/encounter', made.gm.token);
    expect(await emitWithAck(socket, 'encounter:join', { encounterId })).toMatchObject({ success: true });
    expect(await emitWithAck(socket, 'encounter:request', encounterRequest([addEntity(made.id), start], { encounterId })) as SocketAck).toEqual({ success: true });
    const bound = await made.read();
    const before = await made.stored();
    const move = resolveChangePlan(bound, { kind: 'class', level: 4, toClassId: WIZARD }, new Map());
    expect(move.entity.hp).toBe(31);
    const refused = await made.save({ expectedRevision: bound.revisions.build, build: move.build, entity: move.entity }).expect(409);
    expect(refused.body).toMatchObject({ reason: 'liveAuthority' });
    const kept = await made.stored();
    expect(kept).toEqual(before);
    expect(kept.build.levels?.at(-1)).toEqual(two.build.levels?.at(-1));
    expect(kept.build.levels?.at(-1)?.hp?.value).toBe(7);
  });

  test('B-R10: a species whose −2 CON goes gives its hit points back: 40 to 44, as confirmed', async () => {
    const { made, sheet } = await levelled(16, 44, DICE);
    const glassborn = await made.create({ kind: 'species', name: 'Glassborn', description: 'Thin.', metadata: { abilityIncreases: [{ ability: 'con', amount: -2 }] } });
    const build: PcBuild = { ...sheet.build, species: pcBuildOrigin(glassborn) };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: glassborn.id, keys: increaseKeys(glassborn, sheet, build) }] });
    expect(shown(taken)).toEqual([40, 14]);
    const swap = resolveChangePlan(taken, { kind: 'species', to: { name: 'Typed Kin' } }, new Map([[glassborn.id, glassborn]]));
    const swapped = await made.ok({ expectedRevision: taken.revisions.build, build: swap.build, entity: { abilityScores: swap.entity.abilityScores },
      confirmedMaximum: { maximum: 44, credit: 0 } });
    expect(shown(swapped)).toEqual([44, 16]);
  });

  // A homebrew penalty. The plan of Undo raises the score itself, a plain removal leaves it to the save: 2 points either way.
  test.each([[false, 2, 16, 44, 44], [true, 2, 16, 44, 34], [false, 1, 2, 16, 16]])('a feat with a fixed −2 CON gives its points back once (Undo: %s), the %i it took', async (undo, taken, con, hp, after) => {
    const { made, sheet } = await levelled(con, hp, DICE);
    const weary = await made.create({ kind: 'feat', name: 'Weary', description: 'Tired.', metadata: { abilityIncreases: [{ ability: 'con', amount: -2 }, { ability: 'str', amount: -2 }] } });
    const { str } = sheet.entity.abilityScores;
    const id = 'feature-feat-at-level-4' as PcFeatureId;
    const build: PcBuild = { ...sheet.build, features: [{ ...featureOf(weary, id), acquiredAtLevel: 4 }] };
    const held = await made.ok({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: weary.id, featureId: id, keys: increaseKeys(weary, sheet, build, id) }] });
    expect(held.entity.abilityScores).toMatchObject({ con: con - taken, str: str - 2 });
    const plan = resolveChangePlan(held, { kind: 'removeLevels', fromLevel: 4 }, new Map([[weary.id, weary]]));
    const left = await made.ok({ expectedRevision: held.revisions.build, ...(undo
      ? { build: plan.build, entity: { hp: plan.entity.hp, abilityScores: plan.entity.abilityScores } } : { build: { ...held.build, features: [] } }) });
    expect(left.entity.abilityScores.str).toBe(str);
    expect(shown(left)).toEqual([after, con]);
  });

  test('a base lowered at Origin beside a custom feat turned off pays for none of its point: CON 16 to 13, 44 to 36', async () => {
    const { made, sheet } = await levelled(15, 40, DICE);
    const boon = await conFeat(made, 'Hardy Boon');
    const ferry = await made.create({ kind: 'background', name: 'Ferry Hand', description: 'Ferries.' });
    const id = 'feature-boon' as PcFeatureId;
    const base = sheet.entity.abilityScores;
    const build: PcBuild = { ...sheet.build, originScores: { method: 'manual', base }, background: { ...pcBuildOrigin(ferry), custom: { feat: id } }, features: [featureOf(boon, id)] };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build, acquire: [{ optionId: boon.id, featureId: id, keys: increaseKeys(boon, sheet, build, id) }] });
    expect(shown(taken)).toEqual([44, 16]);
    const background = { ...taken.build.background! };
    delete background.custom;
    // As Origin sends it: the base moved to 14, the score its own two points leave, which costs 4 of the 44.
    const lowered = await made.ok({ expectedRevision: taken.revisions.build,
      build: { ...taken.build, background, features: [], originScores: { method: 'manual', base: { ...base, con: 13 } } },
      entity: { hp: 40, abilityScores: { ...taken.entity.abilityScores, con: 14 } }, confirmedMaximum: { maximum: 36, credit: 0 } });
    expect(shown(lowered)).toEqual([36, 13]);
  });

  test.each([
    ['species', 'a feat that gives none', false, [31, 15]], ['species', 'a feat that gives the same', true, [34, 16]],
    ['class', 'a feat that gives none', false, [31, 15]], ['class', 'a feat that gives the same', true, [34, 16]],
  ] as const)('B-R11: the %s choice reset from an outside feat to %s saves the confirmed maximum', async (owner, _, gives, expected) => {
    // Three levels at CON 15: 10 + 8 + 7 + 3 × 2 = 31. The outside feat's point makes it 34 at 16.
    const { made, sheet } = await levelled(15, 31, [10, 8, 7]);
    const boon = await conFeat(made, 'Hardy Boon');
    const standard = gives ? await conFeat(made, 'Grit') : await made.create({ kind: 'feat', name: 'Lucky', description: 'Luck.' });
    const asks = await made.create({ kind: owner, name: 'Versa', description: 'Versatile.',
      choices: [{ key: 'talent', kind: 'feat', label: 'Talent', count: 1, filter: { families: [] } }] });
    const options = new Map([boon, standard, asks].map(option => [option.id, option]));
    const decision = `${owner === 'species' ? 'origin' : 'level:1'}:line:${asks.id}:feature:choice.talent`;
    const outside = outsideFeatureId(decision);
    const linked: PcBuild = owner === 'species' ? { ...sheet.build, species: pcBuildOrigin(asks) }
      : { ...sheet.build, classes: [{ ...sheet.build.classes[0], origin: pcBuildOrigin(asks) }] };
    const build: PcBuild = { ...linked, features: [featureOf(boon, outside)], customNotes: [{ decision, kind: 'outsideList', label: 'Talent: Hardy Boon (outside the list)' }] };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build,
      acquire: [{ optionId: boon.id, featureId: outside, keys: increaseKeys(boon, sheet, build, outside) }] });
    expect(shown(taken)).toEqual([34, 16]);

    // As both stops send it: the outside feat and its note are off the build, no score, no maximum of its own.
    const reset: PcBuild = { ...taken.build, features: taken.build.features.filter(feature => feature.id !== outside) };
    delete reset.customNotes;
    const classId = owner === 'class' ? { classId: FIGHTER } : {};
    const selections: PcFeatureChoice[] = [{ key: 'talent', selections: [{ key: String(standard.id), label: standard.name, catalogId: standard.id }] }];
    const keys = resolveAcquirePlan(asks, { build: reset, entity: taken.entity, characterLevel: 3, options, selections, ...classId })
      .lines.filter(line => line.kind === 'feature' && line.apply && !line.alreadyPresent).map(line => line.key);
    const request = { expectedRevision: taken.revisions.build, build: reset,
      acquire: [{ optionId: asks.id, selections, keys, ...classId }, ...gives ? [{ optionId: standard.id, keys: increaseKeys(standard, taken, reset), ...classId }] : []] };
    const saved = await made.ok({ ...request, confirmedMaximum: { maximum: expected[0], credit: 0 } });
    expect(shown(saved)).toEqual(expected);
    const reloaded = await made.read();
    expect(shown(reloaded)).toEqual(expected);
    expect(gainedFeatures(reloaded.build).map(feature => feature.name)).toEqual([standard.name]);
    expect(reloaded.build.customNotes).toBeUndefined();
  });

  test.each([['a fixed increase', false], ['a choice of its own', true]] as const)(
    'a feat from outside a species\' list with %s holds its point through a reload, an unchanged save and another outside feat', async (_, asks) => {
      const { made, sheet } = await levelled(15, 31, [10, 8, 7]);
      const boon = asks ? await made.create({ kind: 'feat', name: 'Temper', description: 'Tempered.',
        choices: [{ key: 'ability', label: 'Increase', kind: 'weightedAbility', distributions: [[1]], values: conDex }] }) : await conFeat(made, 'Hardy Boon');
      const plain = await made.create({ kind: 'feat', name: 'Lucky', description: 'Luck.' });
      const versa = await made.create({ kind: 'species', name: 'Versa', description: 'Versatile.',
        choices: [{ key: 'talent', kind: 'feat', label: 'Talent', count: 1, filter: { families: ['O'] } }] });
      const decision = `origin:line:${versa.id}:feature:choice.talent`;
      const outside = outsideFeatureId(decision);
      const note = (name: string) => [{ decision, kind: 'outsideList' as const, label: `Talent: ${name} (outside the list)` }];
      const build: PcBuild = { ...sheet.build, species: pcBuildOrigin(versa), features: [featureOf(boon, outside)], customNotes: note(boon.name) };
      const selections = asks ? [{ ...pick('con', 1), distribution: [1] }] : undefined;
      const taken = await made.ok({ expectedRevision: sheet.revisions.build, build, confirmedMaximum: { maximum: 34, credit: 0 },
        acquire: [{ optionId: boon.id, featureId: outside, ...(selections && { selections }), keys: increaseKeys(boon, sheet, build, outside, selections) }] });
      expect(shown(taken)).toEqual([34, 16]);
      const reloaded = await made.read();
      expect(gainedFeatures(reloaded.build).map(feature => [feature.name, feature.source.applied])).toEqual([[boon.name, [asks ? 'choice.ability.con' : 'fixed.con']]]);
      expect(reloaded.build.species?.choices).toEqual([]);
      const unchanged = await made.ok({ expectedRevision: reloaded.revisions.build, build: reloaded.build });
      expect(unchanged.revisions.build).toBe(reloaded.revisions.build);
      expect(shown(unchanged)).toEqual([34, 16]);
      const other = await made.ok({ expectedRevision: unchanged.revisions.build, confirmedMaximum: { maximum: 31, credit: 0 },
        build: { ...unchanged.build, features: [featureOf(plain, outside)], customNotes: note(plain.name) } });
      expect(shown(other)).toEqual([31, 15]);
      expect(other.build.features.map(feature => feature.name)).toEqual([plain.name]);
      expect(other.build.customNotes).toEqual(note(plain.name));
    });

  describe('B-R2: a level whose roll is marked as owed', () => {
    // Fighter 3 at CON 15: 8 + 2, 9 + 2 and 8 + 2 are 31, and 34 at +3. The fourth level's 7 gives 9 at +2 and 10 at +3.
    const owed: PcLevelRecord = { level: 4, classId: FIGHTER, spells: [], rollOwed: true };
    const id = asiFeatId(4) as PcFeatureId;
    async function waiting() {
      const { made, sheet } = await levelled(15, 31, [8, 9, 8]);
      const improvement = await conFeat(made);
      await made.ok({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, classes: [fighter(4)], levels: [...sheet.build.levels!, owed] } });
      const current = await made.read();
      expect(shown(current)).toEqual([31, 15]);
      expect(current.build.levels?.[3]).toEqual(owed);
      /** Saves, checks the confirmed number against the server's, and answers the sheet as a reload reads it. */
      const step = async (held: PcSheet, change: Omit<PcBuildSave, 'expectedRevision'>, expected: [number, number]) => {
        await made.ok({ expectedRevision: held.revisions.build, ...change, confirmedMaximum: { maximum: expected[0], credit: 0 } });
        const reloaded = await made.read();
        expect(shown(reloaded)).toEqual(expected);
        return reloaded;
      };
      const increase = (held: PcSheet): Omit<PcBuildSave, 'expectedRevision'> => {
        const build = { ...held.build, features: [...held.build.features, { ...featureOf(improvement, id), acquiredAtLevel: 4 }] };
        return { build, acquire: [{ optionId: improvement.id, featureId: id, keys: increaseKeys(improvement, held, build, id) }] };
      };
      const paid = (build: PcBuild, classId = FIGHTER): PcBuild => ({ ...build, levels: [...build.levels!.slice(0, 3), record(4, classId, 7)] });
      const undo = (held: PcSheet) => {
        const { build, entity } = resolveChangePlan(held, { kind: 'removeLevels', fromLevel: 4 }, new Map([[improvement.id, improvement]]));
        return step(held, { build, entity }, [31, 15]);
      };
      return { current, step, increase, paid, undo };
    }

    test('the increase first, then the roll: 34, 44, and Undo 31', async () => {
      const { current, step, increase, paid, undo } = await waiting();
      const raised = await step(current, increase(current), [34, 16]);
      const renamed = await step(raised, { build: { ...raised.build, progressionNotes: 'Rests at the ford.' } }, [34, 16]);
      expect(renamed.build.levels?.[3]).toEqual(owed);
      const rolled = await step(renamed, { build: paid(renamed.build), entity: { hp: 44 } }, [44, 16]);
      expect(rolled.build.levels?.[3]).toEqual(record(4, FIGHTER, 7));
      const undone = await undo(rolled);
      expect(undone.build.levels).toHaveLength(3);
    });

    test('the roll first, then the increase: 40, 44, and Undo 31', async () => {
      const { current, step, increase, paid, undo } = await waiting();
      const rolled = await step(current, { build: paid(current.build), entity: { hp: 40 } }, [40, 15]);
      const raised = await step(rolled, increase(rolled), [44, 16]);
      expect((await undo(raised)).build.levels).toHaveLength(3);
    });

    test('both in one save: 44, and Undo 31', async () => {
      const { current, step, increase, paid, undo } = await waiting();
      const both = increase(current);
      const saved = await step(current, { ...both, build: paid(both.build), entity: { hp: 40 } }, [44, 16]);
      expect((await undo(saved)).build.levels).toHaveLength(3);
    });

    test('Undo before the roll takes the increase back from the three paid levels', async () => {
      const { current, step, increase, undo } = await waiting();
      const raised = await step(current, increase(current), [34, 16]);
      expect((await undo(raised)).build.levels).toHaveLength(3);
    });

    test('a paid level moved to another class owes its roll again, and stays owed when moved back', async () => {
      const { current, step, increase, paid, undo } = await waiting();
      const rolled = await step(current, { build: paid(current.build), entity: { hp: 40 } }, [40, 15]);
      const wizard: PcClass = { id: WIZARD, origin: { name: 'Wizard' }, level: 1, hitDie: 6 };
      const five = await step(rolled, { build: { ...rolled.build, classes: [fighter(4), wizard], levels: [...rolled.build.levels!, record(5, WIZARD, 4)] },
        entity: { hp: 46 } }, [46, 15]);
      const move = (held: PcSheet, toClassId: PcClassId) => {
        const { build, entity } = resolveChangePlan(held, { kind: 'class', level: 4, toClassId }, new Map());
        return step(held, { build, entity }, [37, 15]);
      };
      // 46 less the fourth level's 7 + 2.
      const moved = await move(five, WIZARD);
      expect(moved.build.levels?.[3]).toEqual({ ...owed, classId: WIZARD });
      const back = await move(moved, FIGHTER);
      expect(back.build.levels?.[3]).toEqual(owed);
      // Four paid levels gain 1 each, then 7 + 3.
      const raised = await step(back, increase(back), [41, 16]);
      const last = await step(raised, { build: { ...raised.build, levels: raised.build.levels!.map(entry => entry.level === 4 ? record(4, FIGHTER, 7) : entry) },
        entity: { hp: 51 } }, [51, 16]);
      await undo(last);
    });

    test('a level record with both hit points and the mark is refused', async () => {
      const { made, sheet } = await levelled(15, 31, [8, 9, 8]);
      const before = await made.stored();
      const levels = sheet.build.levels!.map(entry => ({ ...entry, rollOwed: true as const }));
      await made.save({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, levels } }).expect(400);
      expect(await made.stored()).toEqual(before);
    });
  });

  // Round 3, H1. Fighter 5, CON 14, dice 10 / 6 / 6 / 6 / 6: maximum 44. A Constitution of 16 is worth one on each level: 49.
  describe('Constitution raised while an encounter holds the hit points', () => {
    const five = () => levelled(14, 44, [10, 6, 6, 6, 6]);
    const twoCon = { abilityIncreases: [{ ability: 'con' as const, amount: 2 }] };
    const conTwo = (made: Made) => made.create({ kind: 'feat', name: 'Stone Heart', description: 'Harder.', metadata: twoCon });
    const owed = (sheet: PcSheet) => [...shown(sheet), sheet.calculated.hp.owed];

    type Route = { raise: (current: PcSheet) => Promise<PcSheet> };
    /** Each way to raise it. What a route needs beforehand is saved before the encounter starts. */
    const routes: Record<string, (made: Made, sheet: PcSheet) => Promise<Route>> = {
      'the improvement of a level held': async made => {
        const feat = await conTwo(made);
        const id = asiFeatId(4) as PcFeatureId;
        return { raise: current => {
          const build = { ...current.build, features: [{ ...featureOf(feat, id), acquiredAtLevel: 4 }] };
          return made.ok({ expectedRevision: current.revisions.build, build, confirmedMaximum: { maximum: 44, credit: -5 },
            acquire: [{ optionId: feat.id, featureId: id, keys: increaseKeys(feat, current, build, id) }] });
        } };
      },
      'a feat': async made => {
        const feat = await conTwo(made);
        return { raise: current => addFeat(made, current, feat) };
      },
      'a changed answer': async (made, sheet) => {
        const feat = await made.create({ kind: 'feat', name: 'Even Improvement', description: 'Two points.',
          choices: [{ key: 'ability', label: 'Increase', kind: 'weightedAbility', distributions: [[2]], values: conDex }] });
        const id = 'feature-even' as PcFeatureId;
        const answer = (current: PcSheet, ability: string) => made.ok({ expectedRevision: current.revisions.build,
          build: { ...current.build, features: current.build.features.length ? current.build.features : [featureOf(feat, id)] },
          acquire: [{ optionId: feat.id, featureId: id, selections: [{ ...pick(ability, 2), distribution: [2] }], keys: [`${feat.id}:abilityIncrease:choice.ability.${ability}`] }] });
        await answer(sheet, 'dex');
        return { raise: current => answer(current, 'con') };
      },
      'an increase at Origin': async made => {
        const species = await made.create({ kind: 'species', name: 'Synthetic Stout', description: 'Stout.', metadata: twoCon });
        return { raise: current => {
          const build = { ...current.build, species: pcBuildOrigin(species) };
          return made.ok({ expectedRevision: current.revisions.build, build, acquire: [{ optionId: species.id, keys: increaseKeys(species, current, build) }] });
        } };
      },
      'scores typed at Origin': async made => ({ raise: current => made.ok({ expectedRevision: current.revisions.build, scoresCountForMaximum: true,
        build: { ...current.build, originScores: { method: 'manual', base: { ...current.entity.abilityScores, con: 16 } } },
        entity: { abilityScores: { ...current.entity.abilityScores, con: 16 } }, confirmedMaximum: { maximum: 44, credit: -5 } }) }),
      'an Update': async (made, sheet) => {
        const lineage = await made.create({ kind: 'lineage', name: 'Synthetic Reed', description: 'Reed.', metadata: { replacesParentGrants: ['ability-con'] } });
        const kin = await made.create({ kind: 'species', name: 'Synthetic Kin', description: 'Kin.', metadata: { abilityIncreases: [...twoCon.abilityIncreases, { ability: 'cha', amount: 1 }] },
          choices: [{ kind: 'lineage', key: 'lineage', label: 'Lineage', count: 1, optionIds: [lineage.id] }] });
        const build: PcBuild = { ...sheet.build, species: pcBuildOrigin(kin) };
        const selections: PcFeatureChoice[] = [{ key: 'lineage', selections: [{ key: String(lineage.id), label: lineage.name, catalogId: lineage.id }] }];
        const plan = (option: PcCatalogOptionDetail, extra: object = {}) => ({ optionId: option.id, keys: resolveAcquirePlan(option,
          { build, entity: sheet.entity, characterLevel: 5, ...extra }).lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key) });
        const taken = await made.ok({ expectedRevision: sheet.revisions.build, build,
          acquire: [{ ...plan(kin, { selections, options: new Map([[lineage.id, lineage]]) }), selections }, plan(lineage)] });
        expect(shown(taken)).toEqual([44, 14]);
        await asToken(made.http.put(`/api/dnd5e/pc-options/${lineage.id}`), made.gm.token).send({ expectedRevision: lineage.revision, kind: 'lineage', name: 'Synthetic Reed', description: 'Reed.' }).expect(200);
        const feature = taken.build.features.find(entry => entry.source.catalogId === lineage.id)!;
        return { raise: async current => (await made.command({ kind: 'refreshOrigin', originRef: `feature:${feature.id}`,
          expected: { build: current.revisions.build } }).expect(200)).body as PcSheet };
      },
    };

    test.each(Object.keys(routes))('%s leaves 44 with 5 owed, on the board too, and settles once after it: 49', async route => {
      const { made, sheet } = await five();
      const { raise } = await routes[route](made, sheet);
      const encounter = await enter(made);
      const raised = await raise(await made.read());
      expect(owed(raised)).toEqual([44, 16, 5]);
      expect(await made.stored()).toMatchObject({ maximum: 44, credit: -5 });
      expect(await encounter.instance()).toMatchObject({ maxHp: 44 });
      await encounter.end();
      const settled = (await made.settle(await made.read()).expect(200)).body as PcSheet;
      expect(owed(settled)).toEqual([49, 16, 0]);
      const after = await made.stored();
      expect(after.maximum).toBe(49);
      expect(after.credit).toBeUndefined();
      await made.settle(settled).expect(200);
      expect(await made.stored()).toEqual(after);
    });

    test('raised and taken back in the encounter owes nothing, and lowered owes a loss', async () => {
      const { made } = await five();
      const feat = await conTwo(made);
      const weary = await made.create({ kind: 'feat', name: 'Weary', description: 'Weaker.', metadata: { abilityIncreases: [{ ability: 'con', amount: -2 }] } });
      const encounter = await enter(made);
      const raised = await addFeat(made, await made.read(), feat);
      const back = await made.ok({ expectedRevision: raised.revisions.build, build: made.withoutFeature(raised, feat) });
      expect(owed(back)).toEqual([44, 14, 0]);
      expect((await made.stored()).credit).toBeUndefined();
      const lowered = await addFeat(made, back, weary);
      expect(owed(lowered)).toEqual([44, 12, -5]);
      await encounter.end();
      expect(shown((await made.settle(await made.read()).expect(200)).body as PcSheet)).toEqual([39, 12]);
    });

    test('with Tough 5 and 10 are owed, on top of the maximum the GM set on the board, and the next build save books both', async () => {
      const { made } = await five();
      const feat = await conTwo(made);
      const tough = await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', metadata: { hitPointBonus: { by: 'level', amount: 2 } } });
      const encounter = await enter(made);
      const raised = await addFeat(made, await made.read(), feat);
      const both = await made.ok({ expectedRevision: raised.revisions.build, build: raised.build, acquire: [made.take(tough, raised)] });
      expect(owed(both)).toEqual([44, 16, 15]);
      await encounter.apply({ type: 'setHp', values: { targetId: (await encounter.instance()).instanceId, hp: 50 } });
      await encounter.end();
      const released = await made.read();
      expect(owed(released)).toEqual([50, 16, 15]);
      const saved = await made.ok({ expectedRevision: released.revisions.build, build: released.build });
      expect(owed(saved)).toEqual([65, 16, 0]);
      expect(await made.stored()).toMatchObject({ maximum: 65, credit: 10 });
    });

    test('a level taken in it with its improvement owes its roll, which later counts at the Constitution held then: 49, then 58', async () => {
      const { made } = await five();
      const feat = await conTwo(made);
      const id = asiFeatId(6) as PcFeatureId;
      const encounter = await enter(made);
      const bound = await made.read();
      const build: PcBuild = { ...bound.build, classes: [fighter(6)], levels: [...bound.build.levels!, { level: 6, classId: FIGHTER, spells: [], rollOwed: true }],
        features: [{ ...featureOf(feat, id), acquiredAtLevel: 6 }] };
      const taken = await made.ok({ expectedRevision: bound.revisions.build, build, acquire: [{ optionId: feat.id, featureId: id, keys: increaseKeys(feat, bound, build, id) }] });
      expect(owed(taken)).toEqual([44, 16, 5]);
      await encounter.end();
      const settled = (await made.settle(await made.read()).expect(200)).body as PcSheet;
      expect(shown(settled)).toEqual([49, 16]);
      const rolled = await made.ok({ expectedRevision: settled.revisions.build, entity: { hp: 49 + 6 + 3 },
        build: { ...settled.build, levels: settled.build.levels!.map(entry => entry.level === 6 ? record(6, FIGHTER, 6) : entry) } });
      expect(shown(rolled)).toEqual([58, 16]);
      const undo = resolveChangePlan(rolled, { kind: 'removeLevels', fromLevel: 6 }, new Map([[feat.id, feat]]));
      expect(shown(await made.ok({ expectedRevision: rolled.revisions.build, build: undo.build, entity: undo.entity }))).toEqual([44, 14]);
    });

    test('a maximum typed in Details after it holds what was owed, and settling keeps a full character full and a wounded one wounded', async () => {
      const { made } = await five();
      const feat = await conTwo(made);
      const encounter = await enter(made);
      await addFeat(made, await made.read(), feat);
      await encounter.end();
      const released = await made.read();
      const typed = await made.ok({ expectedRevision: released.revisions.build, build: released.build, entity: { hp: 47 }, typedMaximum: true });
      expect(owed(typed)).toEqual([47, 16, 0]);

      for (const [hp, after] of [[44, 49], [20, 20]]) {
        const other = await five();
        const boon = await conTwo(other.made);
        const fight = await enter(other.made);
        await addFeat(other.made, await other.made.read(), boon);
        await fight.end();
        const free = await other.made.read();
        await other.made.command({ kind: 'setHp', hp, expected: { build: free.revisions.build, play: free.revisions.play } }).expect(200);
        const settled = (await other.made.settle(await other.made.read()).expect(200)).body as PcSheet;
        expect([settled.vitals.fullHp, settled.vitals.currentHp]).toEqual([49, after]);
      }
    });
  });

  // Round 4, T1: a maximum typed in the Compendium stat block means what a typed maximum in Details means.
  describe('a maximum typed in the stat block over what is owed', () => {
    const edit = (made: Made, data: Partial<DnD5eEntityDetails>) =>
      asToken(made.http.put(`/api/dnd5e/entities/${made.id}?campaignId=${made.campaign.id}`), made.gm.token).send({ data }).expect(200);
    const books = async (made: Made) => {
      const { maximum, credit = 0 } = await made.stored();
      return [maximum, credit];
    };
    /** Maximum, credit and what is owed at once, then the maximum and credit after a build save and after "Settle max HP". */
    const settledAs = async (made: Made) => {
      const sheet = await made.read();
      const first = [...await books(made), sheet.calculated.hp.owed];
      const saved = await made.ok({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, progressionNotes: 'Rests at the ford.' } });
      const second = await books(made);
      await made.settle(saved).expect(200);
      return [first, second, await books(made)];
    };
    const stays = (maximum: number, credit = 0) => [[maximum, credit, 0], [maximum, credit], [maximum, credit]];
    /** Level 5, CON 14, 44. +2 CON in an encounter that has ended: 5 owed. With `tough` 15 are. */
    async function owing(withTough = false) {
      const { made } = await levelled(14, 44, [10, 6, 6, 6, 6]);
      const feat = await made.create({ kind: 'feat', name: 'Stone Heart', description: 'Harder.', metadata: { abilityIncreases: [{ ability: 'con', amount: 2 }] } });
      const encounter = await enter(made);
      let sheet = await addFeat(made, await made.read(), feat);
      if (withTough) {
        const tough = await made.create({ kind: 'feat', name: 'Tough', description: 'Hardy.', metadata: { hitPointBonus: { by: 'level', amount: 2 } } });
        sheet = await made.ok({ expectedRevision: sheet.revisions.build, build: sheet.build, acquire: [made.take(tough, sheet)] });
      }
      await encounter.end();
      expect((await made.read()).calculated.hp.owed).toBe(withTough ? 15 : 5);
      return made;
    }

    test.each([49, 40])('%i typed by the GM with 5 owed stays', async maximum => {
      const made = await owing();
      await edit(made, { hp: maximum });
      expect(await settledAs(made)).toEqual(stays(maximum));
    });

    test('with Tough as well, 54 typed stays 54 with its 10 credited', async () => {
      const made = await owing(true);
      await edit(made, { hp: 54 });
      expect(await settledAs(made)).toEqual(stays(54, 10));
    });

    test('typed beside a new Constitution, it holds both', async () => {
      const made = await owing();
      await edit(made, { hp: 50, abilityScores: { ...(await made.read()).entity.abilityScores, con: 18 } });
      expect(await settledAs(made)).toEqual(stays(50));
    });

    test('sent back unchanged it is no edit: the 5 stay owed', async () => {
      const made = await owing();
      await edit(made, { hp: 44, ac: 15 });
      expect((await made.read()).calculated.hp.owed).toBe(5);
      expect((await made.settle(await made.read()).expect(200)).body).toMatchObject({ vitals: { fullHp: 49 } });
    });

    test.each([
      ['while it is an NPC', [{ role: 'npc' }, { hp: 49 }, { role: 'pc' }]],
      ['in the save that makes it an NPC', [{ role: 'npc', hp: 49 }, { role: 'pc' }]],
      ['in the save that makes it a character again', [{ role: 'npc' }, { role: 'pc', hp: 49 }]],
    ] as const)('typed %s, 49 stays', async (_, steps) => {
      const made = await owing();
      for (const step of steps) await edit(made, step);
      expect(await settledAs(made)).toEqual(stays(49));
    });

    test.each([['as a character', false], ['as an NPC', true]])('it counts the level whose roll is owed, %s: no roll is asked again', async (_, npc) => {
      const { made, sheet } = await levelled(14, 44, [10, 6, 6, 6, 6]);
      const six: PcLevelRecord = { level: 6, classId: FIGHTER, spells: [], rollOwed: true };
      await made.ok({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, classes: [fighter(6)], levels: [...sheet.build.levels!, six] } });
      if (npc) await edit(made, { role: 'npc' });
      await edit(made, { hp: 52 });
      if (npc) await edit(made, { role: 'pc' });
      expect((await made.read()).build.levels?.[5]).toEqual({ level: 6, classId: FIGHTER, spells: [] });
      expect(await settledAs(made)).toEqual(stays(52));
    });
  });

  test('B-R2: a level held without a roll and without the owed mark, as older records are, still moves with the modifier: 45, Undo 32', async () => {
    // Fighter 3 at CON 15 with 31, level 4 taken without its roll. A level held without a roll moves with the modifier,
    // because its hit points may be in the maximum already. The roll then adds its own + 3: one point over the 44 that
    // roll-first gives. Nothing stored tells the two apart in an older record, and no save marks it later.
    const { made, sheet } = await levelled(15, 31, [8, 9, 8]);
    const improvement = await conFeat(made);
    const waiting = await made.ok({ expectedRevision: sheet.revisions.build,
      build: { ...sheet.build, classes: [fighter(4)], levels: [...sheet.build.levels ?? [], { level: 4, classId: FIGHTER, spells: [] }] } });
    const id = asiFeatId(4) as PcFeatureId;
    const build: PcBuild = { ...waiting.build, features: [{ ...featureOf(improvement, id), acquiredAtLevel: 4 }] };
    const raised = await made.ok({ expectedRevision: waiting.revisions.build, build,
      acquire: [{ optionId: improvement.id, featureId: id, keys: increaseKeys(improvement, waiting, build, id) }] });
    expect(shown(raised)).toEqual([35, 16]);
    expect(raised.build.levels).toEqual(waiting.build.levels);
    const rolled = await made.ok({ expectedRevision: raised.revisions.build, entity: { hp: 45 },
      build: { ...raised.build, levels: raised.build.levels!.map(entry => entry.level === 4 ? record(4, FIGHTER, 7) : entry) } });
    expect(shown(rolled)).toEqual([45, 16]);
    const undo = resolveChangePlan(rolled, { kind: 'removeLevels', fromLevel: 4 }, new Map([[improvement.id, improvement]]));
    expect(shown(await made.ok({ expectedRevision: rolled.revisions.build, build: undo.build, entity: undo.entity }))).toEqual([32, 15]);
  });
});

// The printed rule: an older background prints no ability increase and no feat, and asks for them; a species' increases
// are ignored once the background gives or asks for its own.
describe('one origin gives the ability increases', () => {
  const physical = ['str', 'dex', 'con'].map(value => ({ value, label: value.toUpperCase() }));
  const orcInput = { kind: 'species' as const, name: 'Orc', source: 'IRONVALE', edition: '2014' as const, description: 'Strong.',
    metadata: { abilityIncreases: [{ ability: 'str', amount: 2 }, { ability: 'con', amount: 1 }], speeds: { swim: 20 } } };
  const soldierInput = { kind: 'background' as const, name: 'Soldier', edition: '2024' as const, description: 'Drilled.',
    choices: [{ key: 'ability-1', label: 'Increases', kind: 'weightedAbility' as const, values: physical, distributions: [[2, 1], [1, 1, 1]], ceiling: 20 }] };
  const acolyteInput = { kind: 'background' as const, name: 'Acolyte', edition: '2014' as const, description: 'Devout.',
    metadata: { owes: ['abilities' as const, 'feat' as const] } };
  const split = (first: PcAbility, second: PcAbility): PcFeatureChoice[] => [{ key: 'ability-1', distribution: [2, 1],
    selections: [{ key: first, label: first, weight: 2 }, { key: second, label: second, weight: 1 }] }];

  /** A level 3 Fighter of the edition, with the catalog its client reads. */
  async function table(edition: '2014' | '2024', scores: Partial<DnD5eEntityDetails['abilityScores']>, hp = 28) {
    const made = await setup(scores, hp);
    const options = new Map<number, PcCatalogOptionDetail>();
    const add = async (input: PcCatalogCreateInput) => {
      const option = await made.create(input);
      options.set(option.id, option);
      return option;
    };
    const fighterClass = await add({ kind: 'class', name: 'Fighter', edition, description: 'Fights.', metadata: { hitDie: { count: 1, faces: 10 } } });
    const initial = await made.read();
    const origin = { ...pcBuildOrigin(fighterClass), choices: [] };
    const sheet = await made.ok({ expectedRevision: initial.revisions.build, build: { ...initial.build, startingClassId: FIGHTER,
      classes: [{ id: FIGHTER, origin, level: 3, hitDie: 10 }], levels: [record(1, FIGHTER, 10, 'max'), record(2, FIGHTER, 6), record(3, FIGHTER, 6)] } });
    /** What the Origin stop saves for a chosen species or background: its change plan, then every line of its preview. */
    const choose = async (from: PcSheet, kind: 'species' | 'background', to: PcCatalogOptionDetail, selections: PcFeatureChoice[] = [], known: ReadonlyMap<number, PcCatalogOptionDetail> | undefined = options) => {
      const plan = resolveChangePlan(from, { kind, to: pcBuildOrigin(to) }, options);
      const keys = resolveAcquirePlan(to, { build: plan.build, entity: { ...from.entity, ...plan.entity }, characterLevel: 3, selections, options: known })
        .lines.filter(line => line.apply && !line.alreadyPresent).map(line => line.key);
      return made.ok({ expectedRevision: from.revisions.build, build: plan.build, entity: plan.entity, acquire: [{ optionId: to.id, keys, selections }] });
    };
    /** The background's own answer at Origin. */
    const place = (from: PcSheet, abilities: { ability: PcAbility; amount: 1 | 2 }[] | undefined) => {
      const background = { ...from.build.background! };
      delete background.custom;
      return made.ok({ expectedRevision: from.revisions.build, build: { ...from.build, background: abilities ? { ...background, custom: { abilities } } : background } });
    };
    const hide = (option: PcCatalogOptionDetail) =>
      asToken(made.http.put(`/api/dnd5e/pc-options/${option.id}/visibility`), made.gm.token).send({ hidden: true }).expect(200);
    return { made, options, add, sheet, choose, place, hide };
  }
  const read = ({ entity, vitals }: PcSheet) => ({ str: entity.abilityScores.str, con: entity.abilityScores.con, hp: vitals.fullHp });
  /** An unchanged load and save writes nothing. */
  const settled = async (made: Made, sheet: PcSheet) => {
    const stored = await made.stored();
    const again = await made.read();
    expect(read(again)).toEqual(read(sheet));
    await made.ok({ expectedRevision: again.revisions.build, build: again.build });
    expect(await made.stored()).toEqual(stored);
  };

  test.each(['species first', 'background first'])('an older Orc with a 2024 Soldier takes the Soldier\'s increases only, %s: Strength 15 becomes 17', async order => {
    const { made, add, sheet, choose } = await table('2024', { str: 15, con: 13 }, 25);
    const [orc, soldier] = [await add(orcInput), await add(soldierInput)];
    let next = order === 'species first' ? await choose(sheet, 'species', orc) : await choose(sheet, 'background', soldier, split('str', 'con'));
    // Either origin alone gives its own +2 and +1.
    expect(read(next)).toEqual({ str: 17, con: 14, hp: 28 });
    next = order === 'species first' ? await choose(next, 'background', soldier, split('str', 'con')) : await choose(next, 'species', orc);
    // Constitution 13 + 1 = 14: + 1 on three levels, over 25.
    expect(read(next)).toEqual({ str: 17, con: 14, hp: 28 });
    expect(next.entity.speeds.swim).toBe(20);
    expect(next.build.species?.applied?.some(mark => /^fixed\.(str|con)$/.test(mark)) ?? false).toBe(false);
    await settled(made, next);
  });

  test('changing the background over a held Orc releases its increases once, and an older background offers them again', async () => {
    const { made, options, add, sheet, choose } = await table('2014', { str: 15, con: 13 }, 25);
    const [orc, soldier, acolyte] = [await add(orcInput), await add(soldierInput), await add(acolyteInput)];
    const orcish = await choose(await choose(sheet, 'species', orc), 'background', acolyte);
    expect(read(orcish)).toEqual({ str: 17, con: 14, hp: 28 });
    expect(pcOriginPackage(orcish.build, options)).toEqual({ increases: 'species', asks: { abilities: false, feat: false } });
    await settled(made, orcish);
    // A score the player typed since is theirs: only the Orc's own points leave it.
    const typed = await made.ok({ expectedRevision: orcish.revisions.build, build: orcish.build, entity: { abilityScores: { ...orcish.entity.abilityScores, str: 18 } } });
    const drilled = await choose(typed, 'background', soldier, split('dex', 'str'));
    expect(read(drilled)).toEqual({ str: 17, con: 13, hp: 25 });
    await settled(made, drilled);
    const back = await choose(drilled, 'background', acolyte);
    expect(read(back)).toEqual({ str: 16, con: 13, hp: 25 });
    expect(resolveAcquirePlan(orc, { build: back.build, entity: back.entity, characterLevel: 3, options }).lines
      .filter(line => line.apply?.kind === 'abilityIncrease' && !line.alreadyPresent).map(line => line.label)).toEqual(['STR +2', 'CON +1']);
  });

  test('a capped increase gives back only the points it gave', async () => {
    const { made, add, sheet, choose } = await table('2014', { str: 19, con: 13 }, 25);
    const orc = await add({ ...orcInput, metadata: { abilityIncreases: orcInput.metadata.abilityIncreases.map(entry => ({ ...entry, ceiling: 20 })) } });
    const soldier = await add(soldierInput);
    const orcish = await choose(sheet, 'species', orc);
    expect(read(orcish)).toEqual({ str: 20, con: 14, hp: 28 });
    const drilled = await choose(orcish, 'background', soldier, split('dex', 'con'));
    expect(read(drilled)).toEqual({ str: 19, con: 14, hp: 28 });
    await settled(made, drilled);
  });

  test('with Strength and Dexterity at 20 a 2024 Soldier can still be answered, and a later background gives back only what it added', async () => {
    const { made, add, sheet, choose } = await table('2024', { str: 20, dex: 20, con: 13 }, 25);
    const [soldier, sailor] = [await add(soldierInput), await add({ ...soldierInput, name: 'Sailor' })];
    const answer = (weights: Partial<Record<PcAbility, number>>): PcFeatureChoice[] => [{ key: 'ability-1', distribution: Object.values(weights),
      selections: Object.entries(weights).map(([key, weight]) => ({ key, label: key.toUpperCase(), weight })) }];
    const full = (shown: PcSheet) => [shown.entity.abilityScores.dex, read(shown)];
    const drilled = await choose(sheet, 'background', soldier, answer({ str: 1, dex: 1, con: 1 }));
    expect(full(drilled)).toEqual([20, { str: 20, con: 14, hp: 28 }]);
    await settled(made, drilled);
    const sailing = await choose(drilled, 'background', sailor, answer({ con: 2, dex: 1 }));
    expect(full(sailing)).toEqual([20, { str: 20, con: 15, hp: 28 }]);
    // Strength has no room, but Constitution does: the point is not wasted there.
    const wasteful = answer({ str: 2, con: 1 });
    const keys = ['str', 'con'].map(ability => `${soldier.id}:abilityIncrease:choice.ability-1.${ability}`);
    const plan = resolveChangePlan(sailing, { kind: 'background', to: pcBuildOrigin(soldier) }, new Map([[sailor.id, sailor], [soldier.id, soldier]]));
    expect(plan.removes.filter(row => row.what === 'abilityIncrease').map(row => row.label)).toEqual(['Sailor: CON +2']);
    await made.save({ expectedRevision: sailing.revisions.build, build: plan.build, entity: plan.entity, acquire: [{ optionId: soldier.id, keys, selections: wasteful }] }).expect(400);
    const bare = await made.ok({ expectedRevision: sailing.revisions.build, build: plan.build, entity: plan.entity });
    expect(full(bare)).toEqual([20, { str: 20, con: 13, hp: 25 }]);
  });

  test('an unchanged save keeps a background\'s marks in their stored order: a capped one between two increases writes nothing', async () => {
    const { made, add, sheet, choose } = await table('2024', { str: 19, con: 13 }, 25);
    const veteran = await add({ kind: 'background', name: 'Veteran', edition: '2024', description: 'Scarred.',
      metadata: { abilityIncreases: ['str', 'con'].map(ability => ({ ability: ability as PcAbility, amount: 2, ceiling: 20 })) } });
    const taken = await choose(sheet, 'background', veteran);
    expect(read(taken)).toEqual({ str: 20, con: 15, hp: 28 });
    expect(taken.build.background?.applied).toEqual(['fixed.str', 'capped.str=1', 'fixed.con']);
    await settled(made, taken);
    expect((await made.read()).revisions.build).toBe(taken.revisions.build);
  });

  test('a species without increases beside an older background: Origin asks, the answer is saved once and can be taken back', async () => {
    const { made, options, add, sheet, choose, place } = await table('2014', { str: 15, con: 13 }, 25);
    const aarakocra = await add({ kind: 'species', name: 'Aarakocra', edition: '2014', description: 'Winged.' });
    const acolyte = await add(acolyteInput);
    const both = await choose(await choose(sheet, 'species', aarakocra), 'background', acolyte);
    expect(pcOriginPackage(both.build, options)).toEqual({ increases: 'question', asks: { abilities: true, feat: false } });
    const placed = await place(both, [{ ability: 'con', amount: 2 }, { ability: 'str', amount: 1 }]);
    expect(read(placed)).toEqual({ str: 16, con: 15, hp: 28 });
    expect(pcOriginPackage(placed.build, options)).toEqual({ increases: 'background', asks: { abilities: true, feat: false } });
    await settled(made, placed);
    expect(read(await place(placed, undefined))).toEqual({ str: 15, con: 13, hp: 25 });
  });

  test('a 2024 Fighter with an older Acolyte is asked its increases and an Origin feat, never the Orc\'s', async () => {
    const { made, options, add, sheet, choose, place } = await table('2024', { str: 15, con: 13 }, 25);
    const [orc, acolyte] = [await add(orcInput), await add(acolyteInput)];
    const alert = await add({ kind: 'feat', name: 'Alert', edition: '2024', description: 'Watchful.' });
    const both = await choose(await choose(sheet, 'species', orc), 'background', acolyte);
    expect(read(both)).toEqual({ str: 15, con: 13, hp: 25 });
    expect(pcOriginPackage(both.build, options)).toEqual({ increases: 'question', asks: { abilities: true, feat: true } });
    const placed = await place(both, [{ ability: 'str', amount: 2 }, { ability: 'con', amount: 1 }]);
    const id = 'alert' as PcFeatureId;
    const feature: PcFeature = { id, name: alert.name, category: 'feat', source: { name: alert.name, catalogId: alert.id }, choices: [], paragraphs: [] };
    const fed = await made.ok({ expectedRevision: placed.revisions.build, build: { ...placed.build, features: [...placed.build.features, feature],
      background: { ...placed.build.background!, custom: { ...placed.build.background!.custom, feat: id } } } });
    expect(read(fed)).toEqual({ str: 17, con: 14, hp: 28 });
    expect(fed.build.background?.custom?.feat).toBe(id);
    await settled(made, fed);
  });

  test('a character that already holds both origins\' increases keeps them through an unchanged save, until an origin changes', async () => {
    const { made, add, sheet, choose } = await table('2024', { str: 15, con: 13 }, 25);
    const [orc, soldier, acolyte] = [await add(orcInput), await add(soldierInput), await add(acolyteInput)];
    const drilled = await choose(sheet, 'background', soldier, split('str', 'dex'));
    // Written as earlier saves left it: the Orc's marks beside the Soldier's.
    const applied = ['fixed.str', 'fixed.con', ...drilled.build.species?.applied ?? []];
    const species = { ...pcBuildOrigin(orc), choices: [], applied };
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = JSON_SET(build, "$.species", CAST(? AS JSON)) WHERE entity_id = ?', [JSON.stringify(species), made.id]);
    await dnd5ePool.execute('UPDATE dnd5e.entities SET ability_scores = JSON_SET(ability_scores, "$.str", 19, "$.con", 14), hp = 28 WHERE id = ?', [made.id]);
    const stacked = await made.read();
    expect(read(stacked)).toEqual({ str: 19, con: 14, hp: 28 });
    await settled(made, stacked);
    const changed = await choose(stacked, 'background', acolyte);
    expect(read(changed)).toEqual({ str: 15, con: 13, hp: 25 });
  });

  test('a client that could not see the background\'s increases saves the rest of the species', async () => {
    const { made, add, sheet, choose } = await table('2024', { str: 15, con: 13 }, 25);
    const [orc, soldier] = [await add(orcInput), await add(soldierInput)];
    const drilled = await choose(sheet, 'background', soldier, split('str', 'dex'));
    const both = await choose(drilled, 'species', orc, [], undefined);
    expect(read(both)).toEqual({ str: 17, con: 13, hp: 25 });
    expect(both.entity.speeds.swim).toBe(20);
    await settled(made, both);
  });

  test('a feat the player filed under Species traits keeps its increase and answer when a new background comes', async () => {
    const { made, add, sheet, choose } = await table('2014', { str: 15, con: 13 }, 25);
    const soldier = await add(soldierInput);
    const resilient = await add({ kind: 'feat', name: 'Resilient', description: 'Hardy.',
      choices: [{ key: 'ability', label: 'Increase', kind: 'ability', count: 1, amount: 1, values: physical }] });
    const id = 'feature-resilient' as PcFeatureId;
    const feature: PcFeature = { id, name: resilient.name, category: 'feat', source: { name: resilient.name, catalogId: resilient.id }, choices: [], paragraphs: [] };
    const taken = await made.ok({ expectedRevision: sheet.revisions.build, build: { ...sheet.build, features: [feature] }, acquire: [{ optionId: resilient.id, featureId: id,
      selections: [{ key: 'ability', selections: [{ key: 'con', label: 'CON' }] }], keys: [`${resilient.id}:abilityIncrease:choice.ability.con`] }] });
    expect(read(taken)).toEqual({ str: 15, con: 14, hp: 28 });
    await made.ok({ expectedRevision: taken.revisions.build, build: { ...taken.build, features: taken.build.features.map(entry => ({ ...entry, category: 'species' as const })) } });
    const moved = await made.read();
    expect(moved.build.features[0].category).toBe('species');
    const drilled = await choose(moved, 'background', soldier, split('str', 'dex'));
    expect(read(drilled)).toEqual({ str: 17, con: 14, hp: 28 });
    expect(drilled.build.features[0]).toEqual(moved.build.features[0]);
    await settled(made, drilled);
  });

  test('a lineage the player filed under another category still gives its increases to a new background', async () => {
    const { made, add, sheet, choose } = await table('2014', { str: 15, con: 13 }, 25);
    const [soldier, stone] = [await add(soldierInput), await add({ kind: 'lineage', name: 'Stone', edition: '2014', description: 'Stony.',
      metadata: { abilityIncreases: [{ ability: 'con', amount: 1 }] } })];
    const folk = await add({ kind: 'species', name: 'Folk', edition: '2014', description: 'Many.',
      choices: [{ key: 'lineage', label: 'Lineage', kind: 'lineage', count: 1, optionIds: [stone.id] }] } as unknown as PcCatalogCreateInput);
    const born = await choose(sheet, 'species', folk, [{ key: 'lineage', selections: [{ key: String(stone.id), label: stone.name, catalogId: stone.id }] }]);
    const lineage = born.build.features.find(feature => feature.source.catalogId === stone.id)!;
    const grown = lineage.source.applied?.includes('fixed.con') ? born : await made.ok({ expectedRevision: born.revisions.build, build: born.build,
      acquire: [{ optionId: stone.id, featureId: lineage.id, keys: [`${stone.id}:abilityIncrease:fixed.con`] }] });
    expect(read(grown)).toEqual({ str: 15, con: 14, hp: 28 });
    await made.ok({ expectedRevision: grown.revisions.build, build: { ...grown.build, features: grown.build.features.map(entry => ({ ...entry, category: 'feat' as const })) } });
    const moved = await made.read();
    expect(moved.build.features[0].category).toBe('feat');
    const drilled = await choose(moved, 'background', soldier, split('str', 'dex'));
    expect(read(drilled)).toEqual({ str: 17, con: 13, hp: 25 });
    expect(drilled.build.features[0].source.applied ?? []).not.toContain('fixed.con');
    await settled(made, drilled);
  });

  test.each(['Another feat', 'Other proficiencies'])('a held stack stays when only %s changes, though the stored placements come back in another order', async part => {
    const { made, add, sheet, choose, place } = await table('2024', { str: 15, con: 13 }, 25);
    const [orc, alert] = [await add(orcInput), await add({ kind: 'feat', name: 'Alert', description: 'Watchful.' })];
    const acolyte = await add({ ...acolyteInput, metadata: { ...acolyteInput.metadata,
      proficiencies: [{ kind: 'skill', value: 'insight', label: 'Insight' }, { kind: 'skill', value: 'religion', label: 'Religion' }] } });
    await place(await choose(sheet, 'background', acolyte), [{ ability: 'str', amount: 2 }, { ability: 'dex', amount: 1 }]);
    // Written as earlier saves left it: the Orc's marks beside the background's own placements.
    const species = { ...pcBuildOrigin(orc), choices: [], applied: ['fixed.str', 'fixed.con'] };
    await dnd5ePool.execute('UPDATE dnd5e.pc_sheets SET build = JSON_SET(build, "$.species", CAST(? AS JSON)) WHERE entity_id = ?', [JSON.stringify(species), made.id]);
    await dnd5ePool.execute('UPDATE dnd5e.entities SET ability_scores = JSON_SET(ability_scores, "$.str", 19, "$.con", 14), hp = 28 WHERE id = ?', [made.id]);
    const stacked = await made.read();
    expect(read(stacked)).toEqual({ str: 19, con: 14, hp: 28 });
    // Origin builds the custom parts anew: the same placements, with other key and slot orders.
    const abilities = [{ ability: 'dex', amount: 1 }, { ability: 'str', amount: 2 }];
    expect(JSON.stringify(stacked.build.background?.custom?.abilities)).not.toBe(JSON.stringify(abilities));
    const id = 'alert' as PcFeatureId;
    const feat: PcFeature = { id, name: alert.name, category: 'feat', source: { name: alert.name, catalogId: alert.id }, choices: [], paragraphs: [] };
    const custom = part === 'Another feat' ? { abilities, feat: id } : { abilities, skills: ['arcana', 'history'] };
    const edited = await made.ok({ expectedRevision: stacked.revisions.build, build: { ...stacked.build,
      features: part === 'Another feat' ? [feat] : [], background: { ...stacked.build.background!, custom } } });
    expect(read(edited)).toEqual({ str: 19, con: 14, hp: 28 });
    expect(edited.build.species?.applied).toEqual(expect.arrayContaining(['fixed.str', 'fixed.con']));
    await settled(made, edited);
  });

  test('an Orc\'s increase ticked beside a Soldier hidden since is left out, and the edit sent with it is kept', async () => {
    const { made, add, sheet, choose, hide } = await table('2024', { str: 15, con: 13 }, 25);
    const [orc, soldier] = [await add(orcInput), await add(soldierInput)];
    await choose(await choose(sheet, 'background', soldier, split('str', 'dex')), 'species', orc);
    await hide(soldier);
    const seen = await made.read();
    const response = await made.save({ expectedRevision: seen.revisions.build, build: { ...seen.build, training: { ...seen.build.training, languages: ['Common', 'Orc'] } },
      acquire: [{ optionId: orc.id, keys: [`${orc.id}:abilityIncrease:fixed.con`] }] }).expect(200);
    const saved = response.body as PcSheet;
    expect(read(saved)).toEqual({ str: 17, con: 13, hp: 25 });
    expect(saved.build.training.languages).toEqual(['Common', 'Orc']);
    await settled(made, saved);
  });

  describe('an origin the player cannot see is replaced', () => {
    /** An older Orc beside an older Acolyte, then hidden: Strength 17, Constitution 14. */
    async function hiddenOrc() {
      const made = await table('2014', { str: 15, con: 13 }, 25);
      const [orc, acolyte, plain] = [await made.add(orcInput), await made.add(acolyteInput), await made.add({ kind: 'species', name: 'Aarakocra', edition: '2014', description: 'Winged.' })];
      expect(read(await made.choose(await made.choose(made.sheet, 'species', orc), 'background', acolyte))).toEqual({ str: 17, con: 14, hp: 28 });
      await made.hide(orc);
      const seen = await made.made.read();
      expect(seen.build.species).not.toHaveProperty('catalogId');
      return { ...made, plain, seen };
    }

    test('its points leave once, and the answer to the question it opens gives 17 again', async () => {
      const { made, plain, seen, choose, place } = await hiddenOrc();
      const swapped = await choose(seen, 'species', plain);
      expect(read(swapped)).toEqual({ str: 15, con: 13, hp: 25 });
      await settled(made, swapped);
      expect(read(await place(swapped, [{ ability: 'str', amount: 2 }, { ability: 'dex', amount: 1 }]))).toEqual({ str: 17, con: 13, hp: 25 });
    });

    test('points the request already took are not taken again, and a score typed with it stays as typed', async () => {
      const { made, plain, seen } = await hiddenOrc();
      const swap = (abilityScores: object) => ({ expectedRevision: seen.revisions.build, build: { ...seen.build, species: pcBuildOrigin(plain) },
        entity: { abilityScores: { ...seen.entity.abilityScores, ...abilityScores } } });
      // One of Strength's two points came with the request; Constitution was typed up.
      // A typed score brings its own maximum, which this request leaves.
      expect(read(await made.ok(swap({ str: 16, con: 16 })))).toEqual({ str: 15, con: 16, hp: 28 });
    });

    test('the same name typed as a custom species gives its points back, and only the whole text keeps it', async () => {
      const { made, seen } = await hiddenOrc();
      const kept = await made.ok({ expectedRevision: seen.revisions.build, build: { ...seen.build, species: seen.build.species } });
      expect(read(kept)).toEqual({ str: 17, con: 14, hp: 28 });
      const plan = resolveChangePlan(kept, { kind: 'species', to: { name: 'Orc' } }, new Map());
      const typed = await made.ok({ expectedRevision: kept.revisions.build, build: plan.build, entity: plan.entity });
      expect(read(typed)).toEqual({ str: 15, con: 13, hp: 25 });
      await settled(made, typed);
    });

    test('a hidden background gives its points back too', async () => {
      const { made, add, sheet, choose, hide } = await table('2024', { str: 15, con: 13 }, 25);
      const [soldier, lamplighter] = [await add(soldierInput), await add({ kind: 'background', name: 'Lamplighter', description: 'Lit.' })];
      expect(read(await choose(sheet, 'background', soldier, split('str', 'con')))).toEqual({ str: 17, con: 14, hp: 28 });
      await hide(soldier);
      const swapped = await choose(await made.read(), 'background', lamplighter);
      expect(read(swapped)).toEqual({ str: 15, con: 13, hp: 25 });
      await settled(made, swapped);
    });
  });
});
