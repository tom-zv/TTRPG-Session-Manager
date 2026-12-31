import { expect, test } from "vitest";
import type { PcPoolDefinition } from "shared/DTO/pcSheets/types.js";
import { namedReactions } from "../pcPlayEntries.js";
import { counter, feature, held, sheetOf } from "./monk.testSupport.js";
import type { PcMonkGrant, PcMonkRule } from "./grants.js";

const manual = ({ scaling: _, ...pool }: PcPoolDefinition): PcPoolDefinition => pool;

test.each([
  ["oldRedirect", "drunken", "focus-points"], ["redirect", "brews", "focus-points"], ["disciple", "dragon", "draconic-presence"],
] as [PcMonkGrant, PcMonkRule, string][])("%s is offered only with a counter that can pay, also a manual one", (grant, path, key) => {
  const pool = counter(key, 3);
  const costs = (pools: PcPoolDefinition[], poolIds = pools.map(({ id }) => id)) =>
    namedReactions(sheetOf(held(6, path, [feature(grant, { timing: "reaction", poolIds }), "deflect"], { pools }))).filter(row => row.key === grant).map(row => row.costs);
  expect(costs([pool])).toEqual([[key]]);
  expect(costs([manual(pool)])).toEqual([[key]]);
  expect(costs([pool, { ...manual(pool), id: "spare" as typeof pool.id, label: "Spare" }])).toEqual([[key]]);
  // Unlinked, gone, of another kind, another class's, or two that could each be meant.
  expect(costs([pool], [])).toEqual([]);
  expect(costs([])).toEqual([]);
  expect(costs([{ ...manual(pool), resourceKey: "rage" }])).toEqual([]);
  expect(costs([{ ...pool, scaling: { kind: "fixed", amount: 3, classId: "other" as never } }])).toEqual([]);
  expect(costs([manual(pool), { ...manual(pool), id: "spare" as typeof pool.id }])).toEqual([]);
});

test("a reaction without a price needs no counter", () => {
  expect(namedReactions(sheetOf(held(6, undefined, ["deflect", "fall"], { pools: [] })))).toMatchObject([{ key: "deflect", costs: [] }, { key: "fall", costs: [] }]);
});
