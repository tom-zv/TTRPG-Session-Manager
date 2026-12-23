import { describe, expect, test } from "vitest";
import type { PcAcquireLine, PcOrigin } from "shared/DTO/pcSheets/types.js";
import { pcLineOwnership, pcWithOptionMarks, pcWithReleasedLines } from "./marks.js";
import { option } from "./fixtures.testSupport.js";

describe("what a partial background retake gives up (Q39)", () => {
  const line = (key: string) => ({ key, kind: "training" as const, label: key });
  const background = {
    name: "Minstrel", catalogId: 40, applied: ["fixed.str", "grant.lute=tool:lute", "prior.skill:choice.lore.history", "prior.training:choice.instruments.tool:viol"],
    choices: [
      { key: "instruments", selections: [{ key: "tool:drum", label: "Drum" }, { key: "tool:horn", label: "Horn" }, { key: "tool:viol", label: "Viol" }] },
      { key: "lore", selections: [{ key: "history", label: "History" }] },
      { key: "expert", rank: "expertise" as const, selections: [{ key: "skill:stealth", label: "Stealth" }] },
    ],
  };

  test("a released pick leaves its answer with its own marks, the other picks and answers stay, and released fixed training is declined", () => {
    const released = pcWithReleasedLines(background, { lines: [
      line("40:training:tool.lute"), line("40:training:choice.instruments.tool:drum"), line("40:training:choice.instruments.tool:viol"),
      line("40:skill:choice.expert.skill:stealth.expertise"),
    ], marks: new Set(["grant.lute=tool:lute"]) });
    expect(released.choices).toEqual([
      { key: "instruments", selections: [{ key: "tool:horn", label: "Horn" }] },
      { key: "lore", selections: [{ key: "history", label: "History" }] },
    ]);
    expect(released.applied).toEqual(["fixed.str", "prior.skill:choice.lore.history", "prior.training:tool.lute"]);
    expect(background.applied).toHaveLength(4);
  });

  test("nothing released keeps the origin as it was", () => {
    expect(pcWithReleasedLines(background, { lines: [] })).toEqual(background);
  });

  test("a released typed answer leaves its mark or selection and reopens, and the unrelated notes stay (02-R20)", () => {
    const busker = option(41, "background", "Busker", { choices: [
      { key: "other", label: "One instrument", kind: "manual", text: "", training: { kind: "tool", count: 1 } },
      { key: "tongues", label: "Two languages", kind: "manual", text: "", training: { kind: "language", count: 2 } },
      { key: "notes", label: "A story", kind: "manual", text: "" },
    ] });
    const origin = {
      name: "Busker", catalogId: 41, applied: ["fixed.str", "choice.other.Drum", "choice.tongues.Elvish", "choice.tongues.Giant", "choice.notes.Drum"],
      choices: [{ key: "tongues", selections: [{ key: "Dwarvish", label: "Dwarvish" }] }],
    };
    const released = pcWithReleasedLines(origin, { lines: [line("41:training:choice.other.drum"), line("41:training:choice.tongues.giant"), line("41:training:choice.tongues.dwarvish")], option: busker });
    expect(released.applied).toEqual(["fixed.str", "choice.tongues.Elvish", "choice.notes.Drum"]);
    expect(released.choices).toEqual([]);
  });

  test("a reopened Expertise pick keeps the proficiency it gave, which the request still holds, as the origin's claim (02-R21, R22)", () => {
    const origin = { name: "Minstrel", catalogId: 40, applied: ["fixed.str"],
      choices: [{ key: "expert", selections: [{ key: "skill:arcana", label: "Arcana" }, { key: "tool:drum", label: "Drum" }] }] };
    const released = pcWithReleasedLines(origin, {
      lines: [line("40:skill:choice.expert.skill:arcana.expertise"), line("40:training:choice.expert.tool:drum.expertise")],
      retained: [
        { ...line("40:skill:choice.expert.skill:arcana"), apply: { kind: "skill", skill: "arcana" } },
        { ...line("40:training:choice.expert.tool:drum"), apply: { kind: "training", list: "tools", value: "Drum" } },
        { ...line("40:training:tool.lute"), apply: { kind: "training", list: "tools", value: "Lute" } },
      ],
    });
    expect(released.choices).toEqual([]);
    expect(released.applied).toEqual(["fixed.str", "claim.skill:arcana", "claim.tool:drum"]);
    // A released claim mark goes.
    expect(pcWithReleasedLines({ ...origin, applied: ["claim.skill:arcana"], choices: [] }, { lines: [], marks: new Set(["claim.skill:arcana"]) }).applied).toBeUndefined();
  });
});

describe("whose a training line is once the record may have changed (C13d)", () => {
  const drill = { ...option(50, "feat", "Drilled"), revision: 2 };
  const medium: PcAcquireLine = { key: "50:training:armor.medium", kind: "training", label: "Medium", apply: { kind: "training", list: "armor", value: "Medium" } };
  const insight: PcAcquireLine = { key: "50:skill:insight", kind: "skill", label: "Insight", apply: { kind: "skill", skill: "insight" } };
  const picked: PcAcquireLine = { ...insight, key: "50:skill:choice.skill-1.insight" };
  const raised: PcAcquireLine = { ...insight, key: "50:skill:choice.skill-1.insight.expertise", apply: { kind: "skill", skill: "insight", rank: "expertise" } };
  const at = (catalogRevision: number | undefined, ...applied: string[]) =>
    ({ name: "Drilled", catalogId: 50, ...(catalogRevision !== undefined ? { catalogRevision } : {}), applied });

  test.each([
    ["an unmarked line of an earlier revision", at(1), medium, "uncertain"],
    ["the Expertise a pick gained", at(1), raised, "uncertain"],
    ["a stored pick", at(1), picked, "owned"],
    ["the same revision", at(2), medium, "owned"],
    ["no recorded revision", at(undefined), medium, "owned"],
    ["an own mark", at(1, "own.training:armor.medium"), medium, "owned"],
    ["a grant mark", at(1, "grant.drill=armor:medium"), medium, "owned"],
    ["a share mark", at(1, "share.drill=armor:medium"), medium, "owned"],
    ["a mark of other training", at(1, "grant.drill=armor:heavy"), medium, "uncertain"],
    ["a raised Half rank", at(1, "rank.skill:insight=half"), insight, "owned"],
    ["a prior mark", at(1, "prior.training:armor.medium"), medium, "none"],
  ] as const)("%s", (_, origin, line, expected) => {
    expect(pcLineOwnership({ ...origin, applied: [...origin.applied] }, drill, line)).toBe(expected);
  });

  test("released fixed training loses its own mark", () => {
    expect(pcWithReleasedLines(at(1, "own.training:armor.medium", "own.skill:insight"), { lines: [medium] }).applied)
      .toEqual(["own.skill:insight", "prior.training:armor.medium"]);
  });
});

describe("the mark of a feat's one use for its spells", () => {
  test("an update with other levels replaces the mark, it does not add a second one", () => {
    const at = (castLevelAt: number[]) => option(42, "feat", "Genie Magic", { metadata: { spellUse: { resourceKey: "wish-magic", castLevelAt } } });
    const held = pcWithOptionMarks<PcOrigin>({ name: "Genie Magic", catalogId: 42 }, at([1, 11]));
    expect(pcWithOptionMarks(held, at([1, 11, 17])).applied).toEqual(["effect.spellUse=wish-magic:1,11,17"]);
  });
});
