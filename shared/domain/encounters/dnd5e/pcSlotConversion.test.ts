import { describe, expect, test } from "vitest";
import type { PcBuild, PcClass, PcFeature, PcManualPoolId, PcPlayState, PcPoolId, PcSheet, PcSheetCommandKind, PcSpellId, PcSpellSourceId } from "shared/DTO/pcSheets/types.js";
import type { DnD5eEntityDetails } from "./entity.js";
import { applyPcSheetCommand, previewPcSheetCommand } from "./pcResources.js";
import { recoveryOffers } from "./pcRecoveryOffers.js";
import { initialPcBuild, initialPcPlayState, projectPcSheet, reconcilePcPlayState } from "./pcSheet.js";
import { pcSlotConversion, pcSlotConversionMark, pcSlotConversionOf } from "./pcSlotConversion.js";

const entity: DnD5eEntityDetails = {
  templateId: 7, name: "Sorrel", createdAt: "", role: "pc", size: "medium", alignment: "", hp: 20, ac: 12,
  abilityScores: { str: 8, dex: 14, con: 8, int: 16, wis: 12, cha: 16 },
  speeds: { walk: 30 }, source: "homebrew", imported: false, locallyEdited: false,
};
const POINTS = "points" as PcManualPoolId;
const sorcerer = (level: number): PcClass => ({ id: "s" as PcClass["id"], origin: { name: "Sorcerer" }, level, hitDie: 6, spellcasting: "full" });
const warlock = (level: number): PcClass => ({ id: "p" as PcClass["id"], origin: { name: "Warlock" }, level, hitDie: 8, spellcasting: "pact" });
const wizard = (level: number): PcClass => ({ id: "w" as PcClass["id"], origin: { name: "Wizard" }, level, hitDie: 6, spellcasting: "full" });
// The printed tables: 2/3/5/6/7 points, and from 2024 a least Sorcerer level of 2/3/5/7/9.
const COSTS = [2, 3, 5, 6, 7];
const LEVELS = [2, 3, 5, 7, 9];
const mark = (book: "2014" | "2024", slot: "create" | "recover" = "create") => pcSlotConversionMark({
  resourceKey: "sorcery-points", slot, costs: COSTS.map((points, index) => ({ points, ...(book === "2024" ? { level: LEVELS[index] } : {}) })),
});
const font = (applied: string[], classId: PcClass["id"] | undefined = sorcerer(1).id): PcFeature =>
  ({ id: "font" as PcFeature["id"], name: "Font of Magic", source: { name: "Font of Magic", applied }, category: "class", ...(classId ? { classId } : {}), choices: [], paragraphs: [] });
const SPELL = { sourceId: "book" as PcSpellSourceId, spellId: "bolt" as PcSpellId };

function made(level: number, { applied = [mark("2024")], others = [], build = {}, play = {} }: {
  applied?: string[]; others?: PcClass[]; build?: Partial<PcBuild>; play?: Partial<PcPlayState>;
} = {}): PcSheet {
  const classes = [sorcerer(level), ...others];
  return projectPcSheet({
    entity, play: { ...initialPcPlayState(), ...play },
    build: {
      ...initialPcBuild(entity), classes, features: [font(applied)],
      pools: [{ id: POINTS, label: "Sorcery Points", capacity: 0, source: { name: "Sorcerer" }, resourceKey: "sorcery-points",
        scaling: { kind: "formula", by: "classLevel", factor: 1, classId: classes[0].id }, recovery: [{ on: "long", kind: "all" }] }],
      spellSources: [{ id: SPELL.sourceId, origin: { name: "Sorcerer" }, classId: classes[0].id, spells: [{ id: SPELL.spellId, name: "Witch Bolt", level: 1, availability: "alwaysPrepared" }] }],
      ...build,
    },
    context: { campaignId: 3, authority: { kind: "persistent" }, capabilities: { editBuild: true, liveActions: false,
      commands: ["convertSlot", "cast", "rest", "spendPool", "restorePool", "correctPool", "answerRecovery"] satisfies PcSheetCommandKind[] } },
  });
}

type Body = Parameters<typeof applyPcSheetCommand>[1] extends infer C ? C extends { expected: unknown } ? Omit<C, "expected"> : never : never;
const plan = (sheet: PcSheet, body: Body) =>
  applyPcSheetCommand(sheet, { ...body, expected: { build: sheet.revisions.build, play: sheet.revisions.play } } as Parameters<typeof applyPcSheetCommand>[1]);
function run(sheet: PcSheet, body: Body): PcSheet {
  const result = plan(sheet, body);
  if (!result.ok) throw new Error(JSON.stringify(result.issue));
  return projectPcSheet({ entity: sheet.entity, build: sheet.build, play: result.change.play ?? sheet.play, currentHp: result.change.currentHp ?? sheet.vitals.currentHp,
    inventory: result.change.items ?? sheet.inventory.items, revisions: result.revisions, context: sheet.context });
}
const toSlot = (level: number, slotPoolId: PcPoolId = `slot:${level}`): Body => ({ kind: "convertSlot", poolId: POINTS, slotPoolId, gain: "slot" });
const toPoints = (slotPoolId: PcPoolId): Body => ({ kind: "convertSlot", poolId: POINTS, slotPoolId, gain: "points" });
const count = (sheet: PcSheet, id: string) => {
  const pool = sheet.calculated.pools.find(entry => entry.id === id);
  return pool && `${pool.current}/${pool.capacity}`;
};
const rest = (kind: "short" | "long"): Body => ({ kind: "rest", rest: { kind, completed: true } });
const refusal = (sheet: PcSheet, body: Body) => {
  const result = plan(sheet, body);
  return result.ok ? "accepted" : "reason" in result.issue ? result.issue.reason : result.issue.kind;
};

describe("points into a spell slot", () => {
  test("a full level gets one more slot, which casts, outlasts a Short Rest and ends on a Long Rest", () => {
    let sheet = run(made(5), toSlot(1));
    expect([count(sheet, "slot:1"), count(sheet, POINTS)]).toEqual(["5/5", "3/5"]);
    expect(sheet.calculated.pools.find(pool => pool.id === "slot:1")).toMatchObject({ created: 1 });
    sheet = run(sheet, { kind: "cast", ...SPELL, payment: { kind: "slot", poolId: "slot:1" } });
    expect(count(sheet, "slot:1")).toBe("4/5");
    sheet = run(sheet, toSlot(1));
    expect([count(sheet, "slot:1"), count(sheet, POINTS)]).toEqual(["5/6", "1/5"]);
    sheet = run(sheet, rest("short"));
    expect(count(sheet, "slot:1")).toBe("5/6");
    sheet = run(sheet, rest("long"));
    expect([count(sheet, "slot:1"), count(sheet, POINTS)]).toEqual(["4/4", "5/5"]);
    expect(sheet.play).not.toHaveProperty("createdSlots");
  });

  test.each([1, 2, 3, 4, 5])("the level %s slot needs its printed Sorcerer level from 2024", slot => {
    expect(refusal(made(LEVELS[slot - 1] - 1), toSlot(slot))).toBe("eligibility");
    const sheet = run(made(LEVELS[slot - 1]), toSlot(slot));
    expect(count(sheet, POINTS)).toBe(`${LEVELS[slot - 1] - COSTS[slot - 1]}/${LEVELS[slot - 1]}`);
  });

  test("counts Sorcerer levels, not the character's", () => {
    const sheet = made(2, { others: [wizard(7)] });
    expect(count(sheet, "slot:5")).toBe("1/1");
    expect(refusal(sheet, toSlot(2))).toBe("eligibility");
  });

  test("without a least level, a level with no slots appears, and leaves with the Long Rest", () => {
    let sheet = made(3, { applied: [mark("2014")] });
    expect(count(sheet, "slot:3")).toBeUndefined();
    expect(refusal(sheet, toSlot(3))).toBe("resource");
    sheet = made(5, { applied: [mark("2014")], build: { classes: [{ ...sorcerer(5), spellcasting: "half" }] } });
    expect(count(sheet, "slot:3")).toBeUndefined();
    sheet = run(sheet, toSlot(3));
    expect(count(sheet, "slot:3")).toBe("1/1");
    sheet = run(sheet, { kind: "cast", ...SPELL, payment: { kind: "slot", poolId: "slot:3" } });
    expect(count(sheet, "slot:3")).toBe("0/1");
    expect(count(run(sheet, rest("long")), "slot:3")).toBeUndefined();
  });

  test("spent slots of the level come back without taking the created one", () => {
    let sheet = made(5, { others: [wizard(2)] });
    const normal = count(sheet, "slot:1");
    expect(normal).toBe("4/4");
    sheet = run(run(sheet, { kind: "spendPool", poolId: "slot:1", amount: 2 }), toSlot(1));
    expect(count(sheet, "slot:1")).toBe("3/5");
    expect(count(run(sheet, { kind: "restorePool", poolId: "slot:1", amount: 1 }), "slot:1")).toBe("4/5");
  });

  test("the ninety-ninth of a level is the last", () => {
    expect(refusal(made(5, { play: { createdSlots: { "slot:1": 98 } } }), toSlot(1))).toBe("accepted");
    expect(refusal(made(5, { play: { createdSlots: { "slot:1": 99 } } }), toSlot(1))).toBe("resource");
  });
});

describe("a spell slot into points", () => {
  test("gives the slot's level, stops at the maximum and refuses when full", () => {
    const full = made(5);
    expect(refusal(full, toPoints("slot:3"))).toBe("resource");
    let sheet = run(full, { kind: "spendPool", poolId: POINTS, amount: 5 });
    sheet = run(sheet, toPoints("slot:3"));
    expect([count(sheet, "slot:3"), count(sheet, POINTS)]).toEqual(["1/2", "3/5"]);
    const last = plan(sheet, toPoints("slot:3"));
    expect(last).toMatchObject({ ok: true, conversion: { points: 2, slotLevel: 3 } });
    sheet = run(sheet, toPoints("slot:3"));
    expect([count(sheet, "slot:3"), count(sheet, POINTS)]).toEqual(["0/2", "5/5"]);
  });

  test("takes a Pact Magic slot, a created slot, and never one that is spent", () => {
    let sheet = run(made(5, { others: [warlock(3)] }), { kind: "spendPool", poolId: POINTS, amount: 5 });
    sheet = run(sheet, toPoints("pact:p" as PcPoolId));
    expect([count(sheet, "pact:p"), count(sheet, POINTS)]).toEqual(["1/2", "2/5"]);
    expect(refusal(sheet, toSlot(2, "pact:p" as PcPoolId))).toBe("eligibility");
    sheet = run(sheet, { kind: "spendPool", poolId: "slot:1", amount: 4 });
    expect(refusal(sheet, toPoints("slot:1"))).toBe("resource");
    sheet = run(sheet, toSlot(1));
    expect(count(run(sheet, toPoints("slot:1")), POINTS)).toBe("1/5");
  });

  test("a hit die or the points themselves are no slot", () => {
    const sheet = run(made(5), { kind: "spendPool", poolId: POINTS, amount: 5 });
    expect(refusal(sheet, toPoints(POINTS))).toBe("resource");
    expect(refusal(sheet, toPoints(sheet.calculated.pools.find(pool => pool.kind === "hitDie")!.id))).toBe("resource");
  });
});

test("an unrestricted recovery brings back a spent slot and never makes an extra one", () => {
  const applied = [mark("2014", "recover")];
  let sheet = made(5, { applied });
  expect(refusal(sheet, toSlot(1))).toBe("resource");
  sheet = run(run(sheet, { kind: "spendPool", poolId: "slot:1", amount: 1 }), toSlot(1));
  expect([count(sheet, "slot:1"), count(sheet, POINTS)]).toEqual(["4/4", "3/5"]);
  expect(sheet.play).not.toHaveProperty("createdSlots");
  expect(refusal(run(sheet, { kind: "spendPool", poolId: POINTS, amount: 2 }), toSlot(1))).toBe("resource");
});

describe("Mystic Focus (AU pp. 11–12)", () => {
  const allowanceId = "metabolism" as PcManualPoolId;
  const monk = (level: number, others: PcClass[] = [], spent: PcPlayState["spent"] = {}, restores?: number) => {
    const owner: PcClass = { id: sorcerer(1).id, level, hitDie: 8, origin: { name: "Monk" }, subclass: { name: "Warrior of the Mystic Arts" },
      rules: { subclassSpellcasting: { ability: "wis", progression: "third", preparation: "prepared" } } };
    const applied = [pcSlotConversionMark({ resourceKey: "focus-points", slot: "recover",
      costs: [2, 3, 5, 6].map((points, index) => ({ points, level: [6, 7, 13, 19][index] })) })];
    return made(level, {
      applied, build: { classes: [owner, ...others], pools: [
        { id: POINTS, label: "Focus", source: owner.origin, capacity: 0, resourceKey: "focus-points",
          scaling: { kind: "formula", by: "classLevel", factor: 1, classId: owner.id },
          recovery: [{ on: "short", kind: "all" }, { on: "long", kind: "all" },
            { on: "initiative", kind: "optional", allowance: "uncanny-metabolism", healsLevelPlusDie: true }] },
        { id: allowanceId, label: "Uncanny Metabolism", source: owner.origin, capacity: 0, resourceKey: "uncanny-metabolism",
          scaling: { kind: "fixed", amount: 1, classId: owner.id }, recovery: [{ on: "long", kind: "all" }] },
      ] },
      play: { spent, ...(restores !== undefined ? { offers: [{ poolId: POINTS, allowanceId, restores }] } : {}) },
    });
  };
  const recover = (mysticSlot: PcPoolId): Body => ({ kind: "rest", rest: { kind: "short", completed: true, mysticSlot } });
  const use = (mysticSlot: PcPoolId, accept = true): Body => ({ kind: "answerRecovery", allowanceId, accept, mysticSlot });
  test.each([[6, 1, 2], [7, 2, 3], [13, 3, 5], [19, 4, 6]])("Monk %i can recover one expended rank %i slot for %i Focus only at recovery", (level, rank, cost) => {
    const slot = `slot:${rank}` as const;
    const sheet = monk(level, [], { [slot]: 1, [POINTS]: level });
    expect(refusal(sheet, toSlot(rank))).toBe("eligibility");
    const rested = run(sheet, recover(slot));
    expect(rested.play.spent).toEqual({ [POINTS]: cost });
    expect(refusal(rested, recover(slot))).toBe("resource");
    expect(run(rested, toPoints(slot)).play.spent).toEqual({ [POINTS]: cost - rank, [slot]: 1 });
  });
  test("multiclass slots do not bypass Monk levels or pay twice at a rest", () => {
    const pactId = "pact:p" as PcPoolId;
    const sheet = monk(6, [wizard(5), warlock(3)], { "slot:2": 1, [pactId]: 1, [POINTS]: 5 });
    expect(refusal(sheet, recover("slot:2"))).toBe("resource");
    expect(refusal(sheet, recover(pactId))).toBe("resource");
    expect(run(sheet, toPoints("slot:4")).play.spent).toEqual({ "slot:2": 1, "pact:p": 1, [POINTS]: 1, "slot:4": 1 });
    const pact = monk(7, [warlock(3)], { [pactId]: 1 });
    expect(refusal(pact, recover(pactId))).toBe("resource");
    const beforeRest = monk(7, [warlock(3)], { [pactId]: 1 }, 0);
    expect(run(beforeRest, use(pactId)).play.spent).toEqual({ [POINTS]: 3, [allowanceId]: 1 });
  });
  test("a spent slot alone can make Metabolism useful at full Focus and full HP", () => {
    const atStart = (sheet: PcSheet) => recoveryOffers(sheet.build, sheet.play, entity.abilityScores, sheet.vitals);
    expect(atStart(monk(7, [], { "slot:2": 1 }))).toEqual([{ poolId: POINTS, allowanceId, restores: 0 }]);
    expect(atStart(monk(6, [], { "slot:2": 1 }))).toEqual([]);
  });
  test("Metabolism may recover one slot, accounting for Focus spent after initiative, once and only on acceptance", () => {
    const sheet = monk(7, [], { "slot:2": 2, [POINTS]: 6 }, 5);
    expect(refusal(sheet, use("slot:2", false))).toBe("eligibility");
    expect(refusal(sheet, use("slot:1"))).toBe("resource");
    const after = run(sheet, use("slot:2"));
    expect(after.play.spent).toEqual({ "slot:2": 1, [POINTS]: 4, [allowanceId]: 1 });
    expect(refusal(after, use("slot:2"))).toBe("resource");
    expect(run(after, rest("long")).play.spent).toEqual({});
  });
});

describe("a level that keeps more spent slots than it has now", () => {
  /** The same character at another level, with the play state a build save keeps. */
  const at = (sheet: PcSheet, level: number, options: Parameters<typeof made>[1] = {}) => {
    const { build } = made(level, options);
    return made(level, { ...options, play: reconcilePcPlayState(build, sheet.play) });
  };
  const current = (sheet: PcSheet, id: string) => sheet.calculated.pools.find(pool => pool.id === id)?.current ?? 0;
  const old = { applied: [mark("2014")] };

  test("a 2024 Sorcerer 4 with all level 2 slots spent, back at 3, buys one it can cast with", () => {
    const three = at(run(made(4), { kind: "spendPool", poolId: "slot:2", amount: 3 }), 3);
    expect([count(three, "slot:2"), three.play.spent["slot:2"]]).toEqual(["0/2", 3]);
    const bought = run(three, toSlot(2));
    expect(current(bought, "slot:2")).toBe(current(three, "slot:2") + 1);
    expect([count(bought, "slot:2"), count(bought, POINTS)]).toEqual(["1/3", "0/3"]);
    expect(count(run(bought, { kind: "cast", ...SPELL, payment: { kind: "slot", poolId: "slot:2" } }), "slot:2")).toBe("0/3");
  });

  test("a 2014 Sorcerer 7 with the level 4 slot spent, back at 6 and rested, buys one it can cast with", () => {
    const six = run(at(run(made(7, old), { kind: "spendPool", poolId: "slot:4", amount: 1 }), 6, old), rest("long"));
    expect([count(six, "slot:4"), six.play.spent["slot:4"]]).toEqual([undefined, 1]);
    const bought = run(six, toSlot(4));
    expect(current(bought, "slot:4")).toBe(current(six, "slot:4") + 1);
    expect([count(bought, "slot:4"), count(bought, POINTS)]).toEqual(["1/1", "0/6"]);
  });

  test("a slot brought back is one to cast with", () => {
    // Half a caster: four level 1 slots at 5, three at 4. As with the Monk's slots from 7 to 6.
    const half = (level: number) => ({ applied: [mark("2014", "recover")], build: { classes: [{ ...sorcerer(level), spellcasting: "half" as const }] } });
    const four = at(run(made(5, half(5)), { kind: "spendPool", poolId: "slot:1", amount: 4 }), 4, half(4));
    expect([count(four, "slot:1"), four.play.spent["slot:1"]]).toEqual(["0/3", 4]);
    const back = run(four, toSlot(1));
    expect(current(back, "slot:1")).toBe(current(four, "slot:1") + 1);
    expect([count(back, "slot:1"), count(back, POINTS)]).toEqual(["1/3", "2/4"]);
  });

  test("taking the level again without converting finds its slots still spent", () => {
    const four = run(made(4), { kind: "spendPool", poolId: "slot:2", amount: 3 });
    expect(count(at(at(four, 3), 4), "slot:2")).toBe("0/3");
    const seven = run(made(7, old), { kind: "spendPool", poolId: "slot:4", amount: 1 });
    expect(count(at(at(seven, 6, old), 7, old), "slot:4")).toBe("0/1");
  });
});

test.each<[string, Partial<PcBuild>]>([
  ["no feature", { features: [] }],
  ["a feature of no class", { features: [{ ...font([mark("2024")]), classId: undefined }] }],
  ["a feature of another class", { features: [font([mark("2024")], wizard(1).id)] }],
  ["a counter made manual", { pools: [{ id: POINTS, label: "Sorcery Points", capacity: 5, source: { name: "Mine" }, recovery: [], resourceKey: "sorcery-points" }] }],
  ["a feature whose name alone fits", { features: [font([])] }],
])("%s converts nothing", (_, build) => {
  const sheet = made(5, { build, play: { spent: { [POINTS]: 3 } } });
  expect(pcSlotConversion(sheet.build, POINTS)).toBeUndefined();
  expect([refusal(sheet, toSlot(1)), refusal(sheet, toPoints("slot:1"))]).toEqual(["eligibility", "eligibility"]);
});

test("two classes with the same points each convert at their own level", () => {
  const evoker: PcClass = { ...sorcerer(2), id: "e" as PcClass["id"], origin: { name: "Evoker" } };
  const own = made(5, { others: [evoker] });
  const other = { ...own.build.pools[0], id: "other" as PcManualPoolId, scaling: { kind: "formula" as const, by: "classLevel" as const, factor: 1, classId: evoker.id } };
  const { build } = made(5, { others: [evoker], build: { features: [font([mark("2024")]), { ...font([mark("2024")], evoker.id), id: "second" as PcFeature["id"] }], pools: [other, ...own.build.pools] } });
  expect([POINTS, other.id].map(id => pcSlotConversion(build, id)?.costs.size)).toEqual([3, 1]);
});

test("a stale sheet, or one without the capability, moves neither pool", () => {
  const sheet = made(5);
  const next = run(sheet, toSlot(1));
  const old = { ...toSlot(1), expected: { build: 0, play: 0 } } as Parameters<typeof applyPcSheetCommand>[1];
  expect(applyPcSheetCommand(next, old)).toMatchObject({ ok: false, issue: { reason: "stale", domain: "play" } });
  expect(previewPcSheetCommand(sheet, old)).toEqual(applyPcSheetCommand(sheet, old));
  expect(applyPcSheetCommand({ ...sheet, context: { ...sheet.context, capabilities: { ...sheet.context.capabilities, commands: [] } } }, old).ok).toBe(false);
});

describe("created slots the build no longer supports", () => {
  const held: Partial<PcPlayState> = { createdSlots: { "slot:1": 1, "slot:3": 2 }, spent: { "slot:1": 2, "slot:3": 4, [POINTS]: 1 } };

  test("leave with the feature or the level, each with a use it had spent", () => {
    const sheet = made(5, { play: held });
    expect([count(sheet, "slot:1"), count(sheet, "slot:3")]).toEqual(["3/5", "0/4"]);
    const lower = reconcilePcPlayState(made(4).build, sheet.play);
    expect(lower.createdSlots).toEqual({ "slot:1": 1 });
    expect(lower.spent["slot:1"]).toBe(2);
    const without = reconcilePcPlayState({ ...sheet.build, features: [] }, sheet.play);
    expect(without).not.toHaveProperty("createdSlots");
    expect(without.spent).toMatchObject({ "slot:1": 1, "slot:3": 2, [POINTS]: 1 });
  });

  test("a play state without any is returned as it was", () => {
    const play: PcPlayState = { ...initialPcPlayState(), spent: { "slot:1": 2 } };
    expect(reconcilePcPlayState(made(5).build, play)).toEqual(play);
    expect(JSON.stringify(reconcilePcPlayState(made(5).build, play))).not.toContain("createdSlots");
  });

  test.each([[{ "slot:1": -1 }], [{ "slot:1": 1.5 }], [{ "slot:1": 100 }], [{ "slot:1": "2" }], [{ "slot:12": 1 }], [{ constructor: 1 }], [[1]], ["x"], [null]])("%j stored reads as none", createdSlots => {
    const play = { createdSlots } as unknown as Partial<PcPlayState>;
    expect(count(made(5, { play }), "slot:1")).toBe("4/4");
    expect(reconcilePcPlayState(made(5).build, { ...initialPcPlayState(), ...play })).not.toHaveProperty("createdSlots");
  });
});

test("a mark reads back as written, and a broken or repeated one as none", () => {
  const rule = { resourceKey: "focus-points", slot: "recover" as const, costs: [{ points: 2, level: 6 }, { points: 3 }] };
  for (const takes of [undefined, { slot: "bonus" as const }, { points: "action" as const }, { slot: "bonus" as const, points: "bonus" as const }]) {
    const told = { ...rule, ...(takes && { takes }) };
    expect(pcSlotConversionOf({ applied: [pcSlotConversionMark(told)] })).toEqual(told);
  }
  for (const applied of [[], [mark("2014"), mark("2024")], ["effect.slotConversion=a:make:2"], ["effect.slotConversion=a:create:0"], ["effect.slotConversion=a:create:2@"], ["effect.slotConversion=a:create:2;slot=free"]]) {
    expect(pcSlotConversionOf({ applied })).toBeUndefined();
  }
});
