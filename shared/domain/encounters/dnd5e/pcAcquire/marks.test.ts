import { describe, expect, test } from "vitest";
import { pcWithReleasedLines } from "./marks.js";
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
