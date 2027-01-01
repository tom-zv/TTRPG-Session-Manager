import { expect, test } from "vitest";
import type { PcClass, PcFeature, PcManualPoolId, PcPoolDefinition, PcRecoveryRule } from "shared/DTO/pcSheets/types.js";
import { recoverPcInitiative } from "./pcInitiativeRecovery.js";
import { recoveryOffers } from "./pcRecoveryOffers.js";
import { initialPcPlayState } from "./pcSheet.js";

const scores = { str: 10, dex: 12, con: 12, int: 10, wis: 16, cha: 10 };
const monk: PcClass = { id: "monk" as PcClass["id"], level: 15, origin: { name: "Monk" }, hitDie: 8, spellcasting: "none" };
const id = "points" as PcManualPoolId;
const pool = (rule: PcRecoveryRule): PcPoolDefinition => ({
  id, label: "Points", capacity: 0, scaling: { kind: "formula", by: "classLevel", classId: monk.id, factor: 1 },
  source: monk.origin, recovery: [rule, { on: "short", kind: "all" }],
});
const spent = (count: number) => ({ ...initialPcPlayState(), spent: { [id]: count, "slot:1": 1 } });

test("only a unique one-use long-rest allowance on the owning class can fund an offer", () => {
  const target = pool({ on: "initiative", kind: "optional", allowance: "metabolism", fromLevel: 2, levelFactor: 0.5 });
  const other = { ...monk, id: "other" as PcClass["id"], level: 5 };
  const allowance: PcPoolDefinition = {
    id: "use" as PcManualPoolId, resourceKey: "metabolism", label: "Metabolism", source: monk.origin,
    capacity: 0, scaling: { classId: monk.id, kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }],
  };
  const duplicate = { ...allowance, id: "second" as PcManualPoolId };
  const foreign = { ...duplicate, scaling: { ...duplicate.scaling!, classId: other.id } };
  const offers = (...allowances: PcPoolDefinition[]) => recoveryOffers(
    { story: {}, classes: [monk, other], pools: [target, ...allowances] }, spent(14), scores, { currentHp: 10, fullHp: 20 },
  );
  expect(offers(allowance, foreign)).toEqual([{ poolId: id, allowanceId: allowance.id, restores: 7 }]);
  expect(offers(foreign)).toEqual([]);
  expect(offers(allowance, duplicate)).toEqual([]);
  expect(offers({ ...allowance, recovery: [] })).toEqual([]);
  expect(offers({ ...allowance, scaling: { kind: "fixed", classId: monk.id, amount: 2 } })).toEqual([]);
  expect(offers({ ...allowance, scaling: undefined })).toEqual([]);
});

test("manual uses retain optional recovery only with one owner and one eligible allowance", () => {
  const source = { name: "Monk", catalogId: 6, choices: [] };
  const owner = { ...monk, origin: source };
  const target = { ...pool({ on: "initiative", kind: "optional", allowance: "restore", fromLevel: 2 }), source, scaling: undefined, capacity: 4 };
  const allowance: PcPoolDefinition = { id: "use" as PcManualPoolId, resourceKey: "restore", label: "Restore", source,
    capacity: 1, recovery: [{ on: "long", kind: "all", fromLevel: 2 }] };
  const offers = (classes: PcClass[], ...providers: PcPoolDefinition[]) => recoveryOffers(
    { story: {}, classes, pools: [target, ...providers] }, spent(3), scores, { currentHp: 10, fullHp: 20 });
  expect(offers([owner], allowance)).toEqual([{ poolId: id, allowanceId: allowance.id, restores: 3 }]);
  expect(offers([monk], allowance)).toEqual([]);
  expect(offers([owner, { ...owner, id: "other" as PcClass["id"] }], allowance)).toEqual([]);
  expect(offers([owner], allowance, { ...allowance, id: "copy" as PcManualPoolId })).toEqual([]);
  expect(offers([owner], { ...allowance, capacity: 2 })).toEqual([]);
});

test("a feature's manual counter recovers at its class level even when another class borrows it", () => {
  const source = { name: "Reserves", catalogId: 11 };
  const reserve = { ...pool({ on: "initiative", kind: "fixed", amount: 1, whenEmpty: true, fromLevel: 15 }),
    source, capacity: 3, scaling: undefined };
  const other = { ...monk, id: "other" as PcClass["id"], level: 1 };
  const holder: PcFeature = { id: "reserves" as PcFeature["id"], name: "Reserves", category: "class", source,
    classId: monk.id, poolIds: [id], choices: [], paragraphs: [] };
  const borrower = { ...holder, id: "borrow" as PcFeature["id"], classId: other.id, source: { name: "Spend", catalogId: 12 } };
  const start = (...features: PcFeature[]) => recoverPcInitiative({ story: {}, classes: [monk, other], pools: [reserve], features }, spent(3), scores);
  expect(start(holder, borrower)).toEqual(spent(2));
  expect(start(borrower)).toEqual(spent(3));
  expect(start(holder, { ...borrower, source })).toEqual(spent(3));
});

test("Perfect Focus tops up to four only from Monk 15 and preserves other spends", () => {
  const pools = [pool({ on: "initiative", kind: "floor", amount: 4, fromLevel: 15 })];
  const start = spent(13);
  expect(recoverPcInitiative({ story: {}, classes: [monk], pools }, start, scores)).toEqual(spent(11));
  expect(start).toEqual(spent(13));
  const enough = spent(5);
  expect(recoverPcInitiative({ story: {}, classes: [monk], pools }, enough, scores)).toBe(enough);
  const classes = [{ ...monk, level: 14 }, { ...monk, id: "other" as PcClass["id"], level: 1 }];
  expect(recoverPcInitiative({ story: {}, classes, pools }, start, scores)).toBe(start);
});

test("an offer caps a saved overspend at the equipped capacity and uses only the granting class", () => {
  const target = pool({ on: "initiative", kind: "optional", allowance: "restore" });
  target.scaling = { kind: "formula", by: "classLevel", classId: monk.id, factor: 0, ability: "wis" };
  const allowance: PcPoolDefinition = {
    id: "use" as PcManualPoolId, resourceKey: "restore", label: "Restore", source: monk.origin,
    capacity: 0, scaling: { classId: monk.id, kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }],
  };
  const offers = recoveryOffers({ story: {}, classes: [monk], pools: [target, allowance] }, spent(9), scores, { currentHp: 20, fullHp: 20 }, [{
    name: "Crown", rowId: "crown", quantity: 1, equipped: true,
    rules: { effects: [{ kind: "abilityScore", ability: "wis", mode: "bonus", value: 2 }] },
  }]);
  expect(offers).toEqual([{ poolId: id, allowanceId: allowance.id, restores: 4 }]);
});

test("empty-only recovery leaves a single use alone, and fixed and floor recovery respect capacity", () => {
  const fixed = pool({ on: "initiative", kind: "fixed", amount: 4, whenEmpty: true });
  const classes = [monk];
  expect(recoverPcInitiative({ story: {}, classes, pools: [fixed] }, spent(15), scores)).toEqual(spent(11));
  expect(recoverPcInitiative({ story: {}, classes, pools: [fixed] }, spent(14), scores)).toEqual(spent(14));
  for (const kind of ["fixed", "floor"] as const) {
    const small = pool({ on: "initiative", kind, amount: 4 });
    small.scaling = { kind: "formula", by: "characterLevel", factor: 0, ability: "wis" };
    expect(recoverPcInitiative({ story: {}, classes, pools: [small] }, spent(2), scores).spent).toEqual({ "slot:1": 1 });
  }
});

// PHB p67: from Archdruid (20) a Druid uses Wild Shape any number of times, so nothing is counted or regained.
test("a counter without a limit is left alone, and offers to regain nothing", () => {
  const classes = [{ ...monk, level: 20 }];
  const limitless = (rule: PcRecoveryRule): PcPoolDefinition => ({
    ...pool(rule), scaling: { kind: "table", by: "classLevel", classId: monk.id, table: [2], unlimitedFrom: 20 },
  });
  const start = spent(2);
  const regained = [limitless({ on: "initiative", kind: "fixed", amount: 1 })];
  expect(recoverPcInitiative({ story: {}, classes, pools: regained }, start, scores)).toBe(start);
  // One level lower the limit is back, and so is the use at combat start.
  expect(recoverPcInitiative({ story: {}, classes: [{ ...monk, level: 19 }], pools: regained }, start, scores)).toEqual(spent(1));

  const allowance: PcPoolDefinition = {
    id: "use" as PcManualPoolId, resourceKey: "restore", label: "Restore", source: monk.origin,
    capacity: 0, scaling: { classId: monk.id, kind: "fixed", amount: 1 }, recovery: [{ on: "long", kind: "all" }],
  };
  const offering = limitless({ on: "initiative", kind: "optional", allowance: "restore" });
  expect(recoveryOffers({ story: {}, classes, pools: [offering, allowance] }, start, scores, { currentHp: 10, fullHp: 10 })).toEqual([]);
  // An offer that also heals still stands for a hurt character.
  const healing = limitless({ on: "initiative", kind: "optional", allowance: "restore", healsLevelPlusDie: true });
  expect(recoveryOffers({ story: {}, classes, pools: [healing, allowance] }, start, scores, { currentHp: 5, fullHp: 10 }))
    .toEqual([{ poolId: id, allowanceId: allowance.id, restores: 0 }]);
});
