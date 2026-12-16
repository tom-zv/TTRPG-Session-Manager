import { expect, test } from "vitest";
import type { PcClass, PcManualPoolId, PcPoolDefinition, PcRecoveryRule } from "shared/DTO/pcSheets/types.js";
import { recoverPcInitiative } from "./pcInitiativeRecovery.js";
import { initialPcPlayState } from "./pcSheet.js";

const scores = { str: 10, dex: 12, con: 12, int: 10, wis: 16, cha: 10 };
const monk: PcClass = { id: "monk" as PcClass["id"], level: 15, origin: { name: "Monk" }, hitDie: 8, spellcasting: "none" };
const id = "points" as PcManualPoolId;
const pool = (rule: PcRecoveryRule): PcPoolDefinition => ({
  id, label: "Points", capacity: 0, scaling: { kind: "formula", by: "classLevel", classId: monk.id, factor: 1 },
  source: monk.origin, recovery: [rule, { on: "short", kind: "all" }],
});
const spent = (count: number) => ({ ...initialPcPlayState(), spent: { [id]: count, "slot:1": 1 } });

test("Perfect Focus tops up to four only from Monk 15 and preserves other spends", () => {
  const pools = [pool({ on: "initiative", kind: "floor", amount: 4, fromLevel: 15 })];
  const start = spent(13);
  expect(recoverPcInitiative({ classes: [monk], pools }, start, scores)).toEqual(spent(11));
  expect(start).toEqual(spent(13));
  const enough = spent(5);
  expect(recoverPcInitiative({ classes: [monk], pools }, enough, scores)).toBe(enough);
  const classes = [{ ...monk, level: 14 }, { ...monk, id: "other" as PcClass["id"], level: 1 }];
  expect(recoverPcInitiative({ classes, pools }, start, scores)).toBe(start);
});

test("empty-only recovery leaves a single use alone, and fixed and floor recovery respect capacity", () => {
  const fixed = pool({ on: "initiative", kind: "fixed", amount: 4, whenEmpty: true });
  const classes = [monk];
  expect(recoverPcInitiative({ classes, pools: [fixed] }, spent(15), scores)).toEqual(spent(11));
  expect(recoverPcInitiative({ classes, pools: [fixed] }, spent(14), scores)).toEqual(spent(14));
  for (const kind of ["fixed", "floor"] as const) {
    const small = pool({ on: "initiative", kind, amount: 4 });
    small.scaling = { kind: "formula", by: "characterLevel", factor: 0, ability: "wis" };
    expect(recoverPcInitiative({ classes, pools: [small] }, spent(2), scores).spent).toEqual({ "slot:1": 1 });
  }
});
