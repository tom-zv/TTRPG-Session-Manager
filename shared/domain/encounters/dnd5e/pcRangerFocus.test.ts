import { expect, test } from "vitest";
import type { PcBuild, PcClassId, PcFeatureId } from "shared/DTO/pcSheets/types.js";
import type { EffectApplication, EffectsState } from "./combat/effectsState.js";
import { PC_AWARD_MARK } from "./pcAcquire/marks.js";
import { printed as ranger, rangerFixture } from "./pcRanger.testSupport.js";
import { hasFoeSlayer, hasRelentlessHunter, holdsOnlyOwnMark } from "./pcRangerFocus.js";

const printed = { ...ranger, relentless: 40, foeSlayer: 41 };
/** A Ranger of this level with the features their class has given by then. */
function build(level: number, change: (build: PcBuild) => void = () => undefined) {
  const made = structuredClone(rangerFixture(level).build);
  const [{ id: classId }] = made.classes;
  for (const [catalogId, at] of [[printed.relentless, 13], [printed.foeSlayer, 20]]) {
    if (level >= at) made.features.push({ id: `f${at}` as PcFeatureId, classId, level: at, name: "Renamed", category: "class", poolIds: [], choices: [], paragraphs: [],
      source: { catalogId, name: "Renamed", applied: [PC_AWARD_MARK + "class:" + classId] } });
  }
  change(made);
  return made;
}

test("the class's own feature at its class level protects the mark from 13 and raises its die at 20", () => {
  const at = (level: number) => [hasRelentlessHunter(build(level), printed), hasFoeSlayer(build(level), printed)];
  expect([10, 11, 12, 13, 16, 17, 19, 20].map(at)).toEqual([...Array<boolean[]>(3).fill([false, false]), ...Array<boolean[]>(4).fill([true, false]), [true, true]]);
});

test.each<[string, (build: PcBuild) => void]>([
  ["the 2014 Ranger", made => { made.classes[0].origin.catalogId = 9; }],
  ["a multiclass character with too few Ranger levels", made => {
    made.classes[0].level = 12;
    made.classes.push({ ...made.classes[0], id: "other" as PcClassId, level: 8, origin: { name: "Fighter", choices: [] } });
  }],
  ["a feature typed in by hand", made => { for (const row of made.features) row.source = { name: "Relentless Hunter" }; }],
  ["a feature added by hand from the catalog", made => { for (const row of made.features) row.source.applied = []; }],
  ["a feature that follows another class", made => { for (const row of made.features) row.classId = "other" as PcClassId; }],
])("%s does not have it", (_name, change) => {
  expect(hasRelentlessHunter(build(13, change), printed)).toBe(false);
});

const held = (id: number, source: number, change: Partial<EffectApplication> = {}): EffectApplication => ({
  id, revision: 1, source, clock: null, recipients: [{ id: id + 1, instanceId: 2, overrides: {} }], cast: { name: "huntersMark", printing: "revised" },
  snapshot: { name: "Hunter's Mark", concentration: true, duration: { kind: "manual" }, sources: [], saves: [], conditions: [], suppress: [], implications: [] }, ...change,
});
const effects = (applications: EffectApplication[], manualConcentration: number[] = []): EffectsState =>
  ({ version: 1, nextId: 50, applications, pending: [], legacy: [], manualConcentration, fallenProne: [] });

test("each of two casters holds their own mark, and nobody the namesake, a mark handed over or one beside another focus", () => {
  const own = (state: EffectsState) => [0, 1].map(id => holdsOnlyOwnMark(state, id));
  expect(own(effects([held(7, 0), held(9, 1)]))).toEqual([true, true]);
  expect(own(effects([held(7, 0, { cast: undefined }), held(9, 1)]))).toEqual([false, true]);
  expect(own(effects([held(7, 1, { formerSources: [0] })]))).toEqual([false, false]);
  // Back with who cast it.
  expect(own(effects([held(7, 0, { formerSources: [0, 1] })]))).toEqual([true, false]);
  expect(own(effects([held(7, 0), held(9, 0, { cast: undefined })]))).toEqual([false, false]);
  expect(own(effects([held(7, 0)], [0]))).toEqual([false, false]);
  // The GM took the concentration off it.
  expect(own(effects([held(7, 0, { recipients: [{ id: 8, instanceId: 2, overrides: { concentration: false } }] })]))).toEqual([false, false]);
});
