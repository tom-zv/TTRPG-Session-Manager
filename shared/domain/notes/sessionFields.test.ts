import { describe, expect, test } from "vitest";
import { resolveWikiTarget } from "./noteReferences.js";
import { fillTemplate } from "./noteTemplate.js";
import { fillSessionFields, previousNotePath, sessionFieldsIn, type SessionFacts } from "./sessionFields.js";

const TEMPLATE = "{{party}} in {{campaign}}, after {{last session}}\r\n{{ party }} {{Party}}\r\n";
const facts = (change: Partial<SessionFacts> = {}): SessionFacts => ({
  campaign: { value: { name: "Ashes" } },
  party: { value: ["Mira", "Tor"] },
  path: "Sessions/Session 12.md",
  vault: { notePaths: ["Sessions/Session 11.md"], assetPaths: [] },
  ...change,
});
const fill = (source: string, given: SessionFacts) => {
  const { values, gaps } = fillSessionFields(sessionFieldsIn(source), given);
  return { text: fillTemplate(source, { title: "T", fields: values }), gaps: gaps.map(({ field, canRetry }) => [field, canRetry]) };
};

describe("previousNotePath", () => {
  test.each([
    ["the highest number below, over a gap", "Session 12.md", ["Session 9.md", "Session 7.md", "Session 13.md"], "Session 9.md"],
    ["numbers rather than text, with leading zeros", "Session 10.md", ["Session 09.md", "Session 2.md"], "Session 09.md"],
    ["the latest date before, over a year's end", "2026-01-05.md", ["2025-12-29.md", "2025-12-01.md", "2026-01-12.md"], "2025-12-29.md"],
    ["a date with words around it", "Ashes 2026-01-05 night.md", ["Ashes 2025-12-29 night.md", "Ashes 2026-01-02.md"], "Ashes 2025-12-29 night.md"],
    ["only the same folder", "A/Session 3.md", ["B/Session 2.md", "Session 2.md", "A/Session 1.md"], "A/Session 1.md"],
    ["only the same name", "Session 3.md", ["Chapter 2.md", "Session 2 notes.md"], null],
    ["the last number that has an earlier note", "Chapter 2 Session 5.md", ["Chapter 1 Session 5.md", "Chapter 2 Session 4.md"], "Chapter 2 Session 4.md"],
    ["not a part of a date as a number", "2026-01-05.md", ["2026-01-4.md", "2025-01-05b.md"], null],
    ["nothing for a name without a number", "The crypt.md", ["The keep.md"], null],
  ])("finds %s", (_name, path, notes, expected) => {
    expect(previousNotePath(path, [...notes, path])).toBe(expected);
  });
});

describe("Session fields of a template", () => {
  test("The three fields are filled, and what is not written exactly stays", () => {
    expect(fill(TEMPLATE, facts())).toEqual({ text: "Mira, Tor in Ashes, after [[Session 11]]\r\n{{ party }} {{Party}}\r\n", gaps: [] });
  });

  test("The link names the folder when another note has the same name, and leads to the note of the row", () => {
    const vault = { notePaths: ["Session 11.md", "Other/Session 11.md", "Sessions/Session 11.md"], assetPaths: [] };
    const { values } = fillSessionFields(["last session"], facts({ vault }));
    const target = values["last session"]!.slice(2, -2);
    expect(resolveWikiTarget(false, { target, hasHash: false }, vault, "Sessions/Session 12.md").resolution)
      .toMatchObject({ status: "resolved", path: "Sessions/Session 11.md" });
  });

  test("A value that looks like a field is not filled again", () => {
    expect(fill("{{party}} | {{campaign}}", facts({ campaign: { value: { name: "{{party}} {{title}}" } } })).text)
      .toBe("Mira, Tor | {{party}} {{title}}");
  });

  test.each<[string, Partial<SessionFacts>, string, [string, boolean][]]>([
    ["no campaign", { campaign: { value: null } }, "{{party}} in {{campaign}}, after [[Session 11]]", [["party", false], ["campaign", false]]],
    ["campaigns that could not be read", { campaign: { failure: "Down" } }, "{{party}} in {{campaign}}, after [[Session 11]]", [["party", true], ["campaign", true]]],
    ["a party that could not be read", { party: { failure: "Down" } }, "{{party}} in Ashes, after [[Session 11]]", [["party", true]]],
    ["an empty party", { party: { value: [] } }, "{{party}} in Ashes, after [[Session 11]]", [["party", false]]],
    ["a name with a comment mark", { party: { value: ["Mira", "%%"] } }, "{{party}} in Ashes, after [[Session 11]]", [["party", false]]],
    ["a name with a line break", { campaign: { value: { name: "Ash\nes" } } }, "Mira, Tor in {{campaign}}, after [[Session 11]]", [["campaign", false]]],
    ["no earlier note", { vault: { notePaths: [], assetPaths: [] } }, "Mira, Tor in Ashes, after {{last session}}", [["last session", false]]],
    ["an earlier note whose name no link can hold", { path: "Act [2] 12.md", vault: { notePaths: ["Act [2] 11.md"], assetPaths: [] } },
      "Mira, Tor in Ashes, after {{last session}}", [["last session", false]]],
  ])("With %s the field stays as written and is named", (_name, change, text, gaps) => {
    expect(fill("{{party}} in {{campaign}}, after {{last session}}", facts(change))).toEqual({ text, gaps });
  });
});
