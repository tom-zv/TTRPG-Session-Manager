import { describe, expect, test } from "vitest";
import { hashedVault } from "../../../../tests/support/hashedVault.js";
import { planMove } from "./plan.js";
import { compareWithBefore, NO_TROUBLE, verifyMove } from "./verify.js";

const canvas = (file: string, card = "[[Captain]]", x = 0) =>
  JSON.stringify({ nodes: [{ id: "a", type: "file", file, x }, { id: "b", type: "text", text: card }] });

const before = {
  "Captain.md": "# Captain\n",
  "Cook.md": "# Cook\n",
  "Board.canvas": canvas("Captain.md"),
  "Log.md": "---\nlead: \"[[Captain]]\"\n---\r\n# Log\n[[Captain#Past|old]] and `[[Captain]]`\n%% [[Captain]] %% [c](Cook.md)\n",
  "Plain.md": "nothing here\n",
};
const after: Record<string, string> = {
  "Skipper.md": before["Captain.md"],
  "Cook.md": before["Cook.md"],
  // Obsidian writes a canvas with its own whitespace.
  "Board.canvas": JSON.stringify(JSON.parse(canvas("Skipper.md", "[[Skipper]]")), null, 2),
  "Log.md": "---\nlead: \"[[Skipper]]\"\n---\r\n# Log\n[[Skipper#Past|old]] and `[[Captain]]`\n%% [[Skipper]] %% [c](Cook.md)\n",
  "Plain.md": before["Plain.md"],
};
const plan = planMove(hashedVault(before), "Captain.md", "Skipper.md");
const judge = (changes: Record<string, string | undefined>) => {
  const files = Object.entries({ ...after, ...changes }).filter((entry): entry is [string, string] => entry[1] !== undefined);
  return verifyMove(hashedVault(before), hashedVault(Object.fromEntries(files)), plan);
};
const log = (from: string, to: string) => {
  expect(after["Log.md"]).toContain(from);
  return { "Log.md": after["Log.md"]!.replace(from, () => to) };
};

test("a move that did what was planned has no problems, and its links are counted", () => {
  // Two links and one property in the note, a file and a card in the canvas.
  expect(judge({})).toEqual({ problems: [], broken: [], linksChecked: 5, damaged: [], outside: [] });
});

describe("every file is at its place, with its bytes", () => {
  test.each<[string, Record<string, string | undefined>, { damaged: string[]; outside: string[] }]>([
    ["a moved file is nowhere", { "Skipper.md": undefined }, { damaged: ["Captain.md", "Log.md", "Board.canvas"], outside: [] }],
    ["a moved file is at both places", { "Captain.md": before["Captain.md"] }, { damaged: [], outside: [] }],
    ["a moved file has other bytes", { "Skipper.md": "# captain\n" }, { damaged: ["Captain.md"], outside: [] }],
    ["a file outside the plan has other bytes", { "Plain.md": "nothing there\n" }, { damaged: ["Plain.md"], outside: ["Plain.md"] }],
    ["a file outside the plan is gone", { "Plain.md": undefined }, { damaged: ["Plain.md"], outside: ["Plain.md"] }],
    ["there is a file nobody knows", { "New.md": "" }, { damaged: [], outside: [] }],
  ])("%s", (_, changes, expected) => {
    const verdict = judge(changes);
    expect(verdict.problems).not.toEqual([]);
    expect(verdict).toMatchObject(expected);
  });

  test("folders are made and removed as planned", () => {
    const old = hashedVault({ "Crew/Cook.md": "" }, { folders: ["Crew/Empty"] });
    const move = planMove(old, "Crew", "Team");
    expect(verifyMove(old, hashedVault({ "Team/Cook.md": "" }, { folders: ["Team/Empty"] }), move).problems).toEqual([]);
    expect(verifyMove(old, hashedVault({ "Team/Cook.md": "" }, { folders: ["Crew"] }), move).problems).toHaveLength(2);
  });
});

describe("in a rewritten note only the links' destinations differ", () => {
  test.each([
    ["the text around a link", "# Log", "# Lag"],
    ["a line ending", "---\r\n", "---\n"],
    ["a link's label", "|old]]", "|new]]"],
    ["a link's heading", "#Past", "#Last"],
    ["a link's kind", "[c](Cook.md)", "[[Cook]]"],
    ["a link in code", "`[[Captain]]`", "`[[Skipper]]`"],
    ["the bytes around a property", 'lead: "[[Skipper]]"', "lead: '[[Skipper]]'"],
    ["the bytes around a comment", "%% [[Skipper]] %%", "%%[[Skipper]] %%"],
    ["one link less", "%% [[Skipper]] %%", "%% %%"],
  ])("%s", (_, from, to) => {
    expect(judge(log(from, to))).toMatchObject({ damaged: ["Log.md"], problems: [expect.anything()] });
  });

  test("in a canvas nothing but the files and the links in its cards", () => {
    expect(judge({ "Board.canvas": canvas("Skipper.md", "[[Skipper]]", 5) }).damaged).toEqual(["Board.canvas"]);
    expect(judge({ "Board.canvas": canvas("Skipper.md", "[[Skipper]]!") }).damaged).toEqual(["Board.canvas"]);
    expect(judge({ "Board.canvas": "{" }).damaged).toEqual(["Board.canvas"]);
  });
});

describe("every link leads to the file it led to", () => {
  test("a link that was not repaired is broken, but its note is not damaged", () => {
    const verdict = judge(log("[[Skipper#Past", "[[Captain#Past"));
    expect(verdict.broken).toEqual([expect.objectContaining({ path: "Log.md", line: 5 })]);
    expect(verdict.damaged).toEqual([]);
  });

  test("a link that now leads to another file is broken, and its note damaged", () => {
    const verdict = judge(log("[[Skipper#Past", "[[Cook#Past"));
    expect(verdict).toMatchObject({ broken: [{ path: "Log.md" }], damaged: ["Log.md"] });
    expect(judge({ "Board.canvas": canvas("Cook.md", "[[Skipper]]") })).toMatchObject({ broken: [{ path: "Board.canvas" }], damaged: ["Board.canvas"] });
  });

  test("a link among several files still has the moved one among them", () => {
    const old = hashedVault({ "A/Twin.md": "", "B/Twin.md": "", "Log.md": "[[Twin]]\n" });
    const move = planMove(old, "A/Twin.md", "A/Third.md");
    const now = (link: string) => hashedVault({ "A/Third.md": "", "B/Twin.md": "", "Log.md": `${link}\n` });
    expect(verifyMove(old, now("[[Third]]"), move).problems).toEqual([]);
    expect(verifyMove(old, now("[[Nobody]]"), move).broken).toHaveLength(1);
  });
});

test("an image that is one of several shows the same one as before, however its link is written", () => {
  const old = hashedVault({ "A/map.png": "1", "Z/map.png": "2", "Log.md": "![[map.png]]\n" });
  const move = { ...planMove(old, "Z/map.png", "Z/pic.png"), mayChange: ["Log.md"] };
  const now = (link: string) => hashedVault({ "A/map.png": "1", "Z/pic.png": "2", "Log.md": `${link}\n` });
  expect(verifyMove(old, now("![[map.png]]"), move).problems).toEqual([]);
  expect(verifyMove(old, now("![[pic.png]]"), move).broken).toHaveLength(1);
});

test("a file in a canvas has its new name to the letter", () => {
  const old = hashedVault({ "Captain.md": "", "Cook.md": "", "Board.canvas": canvas("Captain.md", "") });
  const move = planMove(old, "Captain.md", "captain.md");
  const now = (file: string) => hashedVault({ "captain.md": "", "Cook.md": "", "Board.canvas": canvas(file, "") });
  expect(verifyMove(old, now("captain.md"), move).problems).toEqual([]);
  expect(verifyMove(old, now("Captain.md"), move).broken).toHaveLength(1);
});

test("bytes that are no text are damage, though they read as the same text", () => {
  const old = hashedVault({ ...before, "Log.md": "\uFFFD [[Captain]]\n" });
  const move = planMove(old, "Captain.md", "Skipper.md");
  const now = hashedVault({ ...after, "Log.md": "\uFFFD [[Skipper]]\n" }, { troubles: { "Log.md": "encoding" } });
  expect(verifyMove(old, now, move).damaged).toEqual(["Log.md"]);
});

describe("a vault is as it was before", () => {
  const vault = hashedVault(before, { folders: ["Empty"] });
  const compare = (changes: Record<string, string>, folders: string[], known = NO_TROUBLE) => {
    const { wrong, since } = compareWithBefore(vault, hashedVault({ ...before, ...changes }, { folders }), plan, known);
    return { wrong: wrong.map(({ path }) => path), since: since.map(({ path }) => path) };
  };

  test("only with the same files, bytes and folders, and nothing extra", () => {
    expect(compare({}, ["Empty"])).toEqual({ wrong: [], since: [] });
    expect(compare({ "Plain.md": "", "New.md": "" }, ["Other"])).toEqual({ wrong: [], since: ["Plain.md", "Empty", "New.md", "Other"] });
    expect(compare({ "Skipper.md": "" }, ["Empty"])).toEqual({ wrong: ["Skipper.md"], since: [] });
  });

  test("what was wrong when the trouble was recorded is never taken for a later edit", () => {
    const known = { seen: [{ from: "Plain.md", sha256AtFrom: "oops" }, { from: "Cook.md", sha256AtFrom: before["Cook.md"] }], added: ["New.md"], missingFolders: ["Empty"] };
    expect(compare({ "Plain.md": "mine", "Cook.md": "mine", "New.md": "", "Later.md": "" }, [], known))
      .toEqual({ wrong: ["Plain.md", "Empty", "New.md"], since: ["Cook.md", "Later.md"] });
    expect(compare({ "Later.md": "" }, ["Empty"], { ...known, added: null }).wrong).toEqual(["Later.md"]);
  });
});
