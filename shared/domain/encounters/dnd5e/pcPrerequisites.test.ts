import { expect, test } from "vitest";
import type { PcClassId } from "shared/DTO/pcSheets/types.js";
import {
  decodePcPrerequisites, evaluatePcPrerequisites, pcPrerequisiteContext, repeatsPcFreePick,
  type PcFreePick, type PcPrerequisiteClass, type PcPrerequisiteContext,
} from "./pcPrerequisites.js";

const warlock = "w" as PcClassId;
const fighter = "f" as PcClassId;
const linked = (level: number, name = "Warlock", source = "XPHB"): PcPrerequisiteClass =>
  ({ id: name === "Warlock" ? warlock : fighter, level, identity: { name, source } });
const current = (...classes: PcPrerequisiteClass[]) => pcPrerequisiteContext(classes)!;
const decide = (context: PcPrerequisiteContext, raw: unknown, visible: number[] = []) =>
  evaluatePcPrerequisites(decodePcPrerequisites(raw, new Set(visible)), context);

const ascendant = [{ requires: [], clauses: [{ kind: "level", minimum: 5, class: { name: "Warlock", source: "XPHB" } }] }];
const cloak = [{ requires: [], clauses: [{ kind: "level", minimum: 5, class: { name: "Warlock" } }] }];
const four = [{ requires: [], clauses: [{ kind: "level", minimum: 4 }] }];

test("Ascendant Step respects the printing while Cloak of Flies works across printings", () => {
  const phb = [{ requires: [], clauses: [{ kind: "level", minimum: 9, class: { name: "Warlock", source: "PHB" } }] }];
  expect(decide(current(linked(4)), ascendant)).toBe("unmet");
  expect(decide(current(linked(5)), ascendant)).toBe("met");
  expect(decide(current(linked(9)), phb)).toBe("unmet");
  expect(decide(current(linked(8, "Warlock", "PHB")), phb)).toBe("unmet");
  expect(decide(current(linked(9, "Warlock", "PHB")), phb)).toBe("met");
  expect(decide(current(linked(5, "Warlock", "PHB")), cloak)).toBe("met");
  expect(decide(current(linked(5), { ...linked(5, "Warlock", "PHB"), id: fighter }), cloak)).toBe("unknown");
});

test("a Warcraft Warlock meets revised invocation levels but not a PHB printing requirement", () => {
  const wow = (level: number) => current(linked(level, "warlock", "wow"));
  const needs = (source: string) => [{ requires: [], clauses: [{ kind: "level", minimum: 2, class: { name: "Warlock", source } }] }];
  expect(decide(wow(2), needs("XPHB"))).toBe("met");
  expect(decide(wow(4), ascendant)).toBe("unmet");
  expect(decide(wow(5), ascendant)).toBe("met");
  expect(decide(wow(5), needs("PHB"))).toBe("unmet");
  expect(decide(wow(5), needs("WoW"))).toBe("met");
  expect(decide(current(linked(5)), needs("WoW"))).toBe("unmet");
});

test("Hill Rune needs Fighter 7 and a linked Rune Knight, including its canonical short name", () => {
  const hill = [{ requires: [1], clauses: [{
    kind: "level", minimum: 7, class: { name: "Fighter" }, subclass: { name: "Rune Knight", source: "TCE" },
  }] }];
  const rune = { name: "Rune Knight (Fighter)", shortName: "Rune Knight", source: "TCE" };
  const check = (level: number, subclass?: PcPrerequisiteClass["subclass"]) =>
    decide(current({ ...linked(level, "Fighter"), subclass }), hill, [1]);
  expect(check(6, rune)).toBe("unmet");
  expect(check(7, rune)).toBe("met");
  expect(check(7, { ...rune, source: "PHB" })).toBe("unmet");
  expect(check(7, { name: "Champion", source: "PHB" })).toBe("unmet");
  expect(check(7)).toBe("unmet");
  expect(check(6, null)).toBe("unmet");
  expect(check(7, null)).toBe("unknown");
});

test("a Warcraft Warrior taking Rune Knight meets the Fighter minimum at the awarded level", () => {
  const warrior = { ...linked(15, "warrior", "wow"), subclass: { name: "Rune Knight", source: "TCE" } };
  const hill = { kind: "level", minimum: 7, class: { name: "Fighter" }, subclass: warrior.subclass };
  const check = (entry: PcPrerequisiteClass, level: number, requirement = hill) =>
    decide(pcPrerequisiteContext([entry], undefined, { classId: entry.id, level })!, [{ requires: [], clauses: [requirement] }]);
  expect(check(warrior, 6)).toBe("unmet");
  expect(check(warrior, 7)).toBe("met");
  expect(check({ ...warrior, subclass: { name: "Champion", source: "WoW" } }, 7)).toBe("unmet");
  expect(check({ ...warrior, identity: { name: "Warrior", source: "TCE" } }, 7)).toBe("unmet");
  expect(check({ ...warrior, identity: null }, 7)).toBe("unknown");
  const legacy = { ...hill, class: { name: "Fighter", source: "PHB" } };
  expect(check(warrior, 7, legacy)).toBe("unmet");
});

test("an earlier award uses its actual prefix, never a claimed class level or the final build", () => {
  const classes = [linked(5), linked(3, "Fighter")];
  const award = { classId: warlock, level: 2, classLevel: 20 };
  const w = { classId: warlock }, f = { classId: fighter };
  const early = pcPrerequisiteContext(classes, [w, w, f, f, f, w, w, w], award)!;
  const late = pcPrerequisiteContext(classes, [f, f, f, w, w, w, w, w], award)!;
  expect(decide(early, four)).toBe("unmet");
  expect(decide(late, four)).toBe("met");
  expect(decide(late, ascendant)).toBe("unmet");
  expect(decide(current(...classes), ascendant)).toBe("met");
  expect(pcPrerequisiteContext(classes, undefined, { classId: warlock, level: 20 })).toBeNull();
  const missing = pcPrerequisiteContext(classes, undefined, award)!;
  expect(decide(missing, ascendant)).toBe("unmet");
  expect(decide(missing, four)).toBe("unknown");
  expect(decide(current(), four)).toBe("unmet");
});

test("without history a Warlock 4 award cannot prove how many of the three Fighter levels came first", () => {
  const context = pcPrerequisiteContext([linked(5), linked(3, "Fighter")], undefined, { classId: warlock, level: 4 })!;
  const needsFighter = (minimum: number) => [{ requires: [], clauses: [{ kind: "level", minimum, class: { name: "Fighter" } }] }];
  expect(decide(context, needsFighter(3))).toBe("unknown");
  expect(decide(context, needsFighter(4))).toBe("unmet");
});

test("a failed minimum dominates guidance within a branch, while a passing alternative wins", () => {
  const blade = { requires: [], clauses: [...cloak[0].clauses, { kind: "guidance", field: "pact", value: "Blade" }] };
  const eight = { requires: [], clauses: [{ kind: "level", minimum: 8 }] };
  const seven = current(linked(2), linked(5, "Fighter"));
  expect(decide(seven, [blade, eight])).toBe("unmet");
  expect(decide(current(linked(2), linked(6, "Fighter")), [blade, eight])).toBe("met");
  expect(decide(current(linked(5)), [blade])).toBe("unknown");
  expect(decide(seven, [blade, { requires: [], clauses: [{ kind: "unsupported" }] }])).toBe("unknown");
  expect(decide(seven, [blade, { ...eight, requires: [1, 2] }], [1])).toBe("unknown");
  expect(decide(seven, [blade, { ...eight, requires: [1, 2] }], [1, 2])).toBe("unmet");
  expect(decide(seven, [...ascendant, ...four])).toBe("met");
});

test("War Caster and Athlete keep manual conditions at character level four", () => {
  for (const guidance of [
    { kind: "guidance", field: "spellcasting2020", value: true },
    { kind: "guidance", field: "ability", value: [{ str: 13 }, { dex: 13 }] },
  ]) {
    const feat = [{ requires: [], clauses: [...four[0].clauses, guidance] }];
    expect(decide(current(linked(3)), feat)).toBe("unmet");
    expect(decide(current(linked(4)), feat)).toBe("unknown");
  }
});

test("missing evidence cannot turn a named minimum into a character minimum or a known absence", () => {
  const context = current(linked(6, "Fighter"));
  expect(decide(context, [])).toBe("met");
  expect(decide(context, cloak)).toBe("unmet");
  expect(decide(current({ ...linked(6), identity: null }), cloak)).toBe("unknown");
  for (const raw of [undefined, {}, [null], [{ clauses: [] }], [{ requires: [], clauses: [] }],
    ...[null, {}, { name: "Warlock", source: 4 }].map(subject =>
      [{ requires: [], clauses: [{ kind: "level", minimum: 5, class: subject }] }]),
  ]) expect(decide(context, raw)).toBe("unknown");
});

test("a free Four Elements slot can replay itself but cannot repeat another slot in its progression", () => {
  const pick = (level: number, targetId: number, family = "ED", group = 1): PcFreePick => ({
    owner: `subclass:${fighter}`, targetId,
    choice: { kind: "optionalFeature", key: `optionalfeatureProgression-${group}-${level}`,
      label: "Choose", level, count: 1, filter: { families: [family] } },
  });
  const fangs = pick(3, 42);
  expect(repeatsPcFreePick(fangs, [fangs])).toBe(false);
  expect(repeatsPcFreePick(pick(6, 42), [fangs])).toBe(true);
  expect(repeatsPcFreePick(pick(6, 43), [fangs])).toBe(false);
  expect(repeatsPcFreePick(pick(6, 42, "ED", 2), [fangs])).toBe(false);
  expect(repeatsPcFreePick({ ...pick(6, 42), owner: `subclass:${warlock}` }, [fangs])).toBe(false);
  expect(repeatsPcFreePick(pick(6, 42, "AI"), [pick(2, 42, "AI")])).toBe(false);
});

test("a maneuver is one per subclass and a style one per character, whichever printing", () => {
  const pick = (targetId: number, name: string, family: string, level = 3, owner: PcFreePick["owner"] = `subclass:${fighter}`): PcFreePick => ({
    owner, targetId, target: { name, families: [family], origin: "imported" },
    choice: { kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Choose", level, count: 3, filter: { families: [family] } },
  });
  const parry = pick(1, "Parry", "MV:B");
  expect(repeatsPcFreePick(parry, [parry])).toBe(false);
  expect(repeatsPcFreePick(pick(2, "Parry", "MV:B"), [parry])).toBe(true);
  expect(repeatsPcFreePick(pick(1, "Parry", "MV:B", 7), [parry])).toBe(true);
  expect(repeatsPcFreePick(pick(3, "Riposte", "MV:B", 7), [parry])).toBe(false);
  expect(repeatsPcFreePick(pick(2, "Parry", "MV:B", 3, "feature:adept" as PcFreePick["owner"]), [parry])).toBe(false);
  expect(repeatsPcFreePick(parry, [pick(2, "Parry", "MV:B", 3, "feature:adept" as PcFreePick["owner"])])).toBe(false);
  expect(repeatsPcFreePick({ ...pick(2, "Parry", "MV:B"), target: { name: "Parry", families: ["MV:B"], origin: "homebrew" } }, [parry])).toBe(false);

  const archery = pick(10, "Archery", "FS", 1, `class:${fighter}`);
  const older = pick(11, "Archery", "FS:F", 10);
  expect(repeatsPcFreePick(older, [archery])).toBe(true);
  expect(repeatsPcFreePick(pick(12, "Defense", "FS:F", 10), [archery])).toBe(false);
  // A held copy of the same option is the one the choice takes; another printing of it is a second style.
  expect(repeatsPcFreePick(older, [], [{ id: 11, name: "Archery" }])).toBe(false);
  expect(repeatsPcFreePick(older, [], [{ id: 10, name: "Archery" }])).toBe(true);
});

test("Clench of the North Wind and Boots of the Winding Path open at six in their own class", () => {
  const clench = [{ requires: [], clauses: [{ kind: "level", minimum: 6,
    class: { name: "Monk", source: "PHB" }, subclass: { name: "Four Elements" } }] }];
  const monk = (level: number) => ({ ...linked(level, "Monk", "PHB"),
    subclass: { name: "Way of the Four Elements", shortName: "Four Elements", source: "PHB" } });
  expect(decide(current(monk(5), linked(1)), clench)).toBe("unmet");
  expect(decide(current(monk(6)), clench)).toBe("met");
  const boots = [{ requires: [], clauses: [{ kind: "level", minimum: 6, class: { name: "Artificer" } },
    { kind: "guidance", field: "item", value: "A pair of boots" }] }];
  expect(decide(current(linked(5, "Artificer", "TCE")), boots)).toBe("unmet");
  expect(decide(current(linked(6, "Artificer", "TCE")), boots)).toBe("unknown");
});

test("Devouring Blade still needs manual review of Thirsting Blade at Warlock 12", () => {
  const devouring = [{ requires: [], clauses: [{ kind: "level", minimum: 12, class: { name: "Warlock" } },
    { kind: "guidance", field: "optionalfeature", value: ["Thirsting Blade|XPHB"] }] }];
  expect(decide(current(linked(11)), devouring)).toBe("unmet");
  expect(decide(current(linked(12)), devouring)).toBe("unknown");
});
