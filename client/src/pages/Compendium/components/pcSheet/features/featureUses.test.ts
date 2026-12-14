import { expect, test } from "vitest";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { emptyCaster, NERIS_IDS, reprojectSheet } from "../testSupport/fixtures.js";
import { applyUses } from "./featureUses.js";

test("untracking the last consumer keeps the class pool and its spent uses, but removes the feature's own pool", () => {
  const [entry] = emptyCaster.build.classes;
  const origin = { name: "Monk", catalogId: 1, choices: [] };
  const source = { name: "Quick Step", catalogId: 2, applied: ["consumes.focus"] };
  const { magicalCunning: id, magicalCunningPool: focus, initiatePool: own } = NERIS_IDS;
  const build: PcBuild = {
    ...emptyCaster.build,
    classes: [{ ...entry, origin }],
    features: [{ id, name: source.name, category: "class", classId: entry.id, source, choices: [], paragraphs: [], poolIds: [focus, own] }],
    pools: [
      { id: focus, label: "Focus", source: origin, resourceKey: "focus", capacity: 0,
        scaling: { kind: "fixed", amount: 2, classId: entry.id }, recovery: [{ on: "long", kind: "all" }] },
      { id: own, label: "Step", source, capacity: 1, recovery: [{ on: "long", kind: "all" }] },
    ],
  };
  const next = applyUses(applyUses(build, id, focus), id, own);
  expect(next.features[0].poolIds).toEqual([]);
  expect(next.pools).toEqual([build.pools[0]]);
  const sheet = reprojectSheet(emptyCaster, { build: next, play: { ...emptyCaster.play, spent: { [focus]: 1 } } });
  expect(sheet.calculated.pools.find(pool => pool.id === focus)).toMatchObject({ current: 1, capacity: 2 });
});
