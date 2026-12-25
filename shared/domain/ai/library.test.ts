import { describe, expect, test } from "vitest";
import {
  contextNotePath, expandPrompt, findMissing, matchProfile, parseCommand, resolveModel, slugifyCommand, splitFrontmatter, type PromptVariables,
} from "./library.js";

const variables: PromptVariables = { selection: "", activeNote: "", activeNoteName: "", folder: "", input: "", date: "2026-01-02", time: "03:04" };

describe("a prompt", () => {
  test("fills what it knows, leaves the rest, and puts words without a place at the end", () => {
    expect(expandPrompt("{{ date }} {{time}} {{other}} {{constructor}}", variables)).toBe("2026-01-02 03:04 {{other}} {{constructor}}");
    expect(expandPrompt("Check.\n", { ...variables, input: "the duke" })).toBe("Check.\n\nthe duke");
    expect(expandPrompt("Check {{input}}.", { ...variables, input: "$& it" })).toBe("Check $& it.");
  });

  test("says what it misses", () => {
    expect(findMissing("{{folder}}", variables)).toMatch(/about a note/);
    expect(findMissing("{{input}}", variables)).toMatch(/words after/);
    expect(findMissing("{{selection}} {{date}}", variables)).toBeNull();
  });

  test("is named by a command of letters and digits", () => {
    expect(slugifyCommand(" Prep - NPCs in play! ")).toBe("prep-npcs-in-play");
    expect(parseCommand("/Canon-Check the\nduke ")).toEqual({ command: "canon-check", input: "the\nduke" });
    expect(parseCommand("a /canon-check")).toBeNull();
  });
});

test("properties are those between the first two rules", () => {
  expect(splitFrontmatter("\uFEFF---\r\na: 1\r\n---\r\nbody\n---\n")).toEqual({ yaml: "a: 1", body: "body\n---\n" });
  expect(splitFrontmatter("---\n---\nbody")).toEqual({ yaml: "", body: "body" });
  expect(splitFrontmatter("text\n---\na: 1\n---\n")).toEqual({ yaml: null, body: "text\n---\na: 1\n---\n" });
});

test("a folder covers what is in it, and `/` covers all but gives way to any folder", () => {
  const profiles = [{ name: "All", path: "a", folders: ["/"] }, { name: "World", path: "w", folders: ["World/"] }];
  const match = (notePath: string) => matchProfile(profiles, { notePath, noteProfile: undefined })?.name;
  expect([match("World/Map.md"), match("Worldbook/Map.md")]).toEqual(["World", "All"]);
});

test("a model is found by id, name or a part of either, and a context note by its link", () => {
  const models = [{ id: "claude-opus-5", name: "Opus" }, { id: "claude-sonnet-5", name: "Sonnet" }];
  expect(["sonnet", "claude-opus-5", "OPUS", "haiku", " "].map(spec => resolveModel(spec, models)))
    .toEqual(["claude-sonnet-5", "claude-opus-5", "claude-opus-5", null, null]);
  expect([contextNotePath("[[Style/Guide#Voice|how]]"), contextNotePath("Style/Guide.md")]).toEqual(["Style/Guide.md", "Style/Guide.md"]);
});
