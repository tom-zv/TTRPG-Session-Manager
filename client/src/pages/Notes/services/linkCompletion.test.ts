import { expect, test } from "vitest";
import { createRow, noteRows, rowRefusal } from "./linkCompletion.js";

const vault = {
  notePaths: [
    "Aaa/Old captain.md", "Aaa/Captains log.md", "Captain.md", "Crew/Captain.md", "Fleet/Subcaptain.md",
    "Fleet/Zed.md", "captain/Zzz.md",
  ],
  assetPaths: [],
};
const paths = (query: string, from = "Fleet/Log.md") =>
  noteRows(query, vault, from).rows.map(row => (row.kind === "note" ? row.path : ""));

test("Notes rank by exact title, prefix, word start, inside the title, then folder; ties go to the own folder.", () => {
  expect(paths("captain", "Crew/Log.md")).toEqual([
    "Crew/Captain.md", "Captain.md", "Aaa/Captains log.md", "Aaa/Old captain.md", "Fleet/Subcaptain.md", "captain/Zzz.md",
  ]);
  expect(paths("").slice(0, 2)).toEqual(["Fleet/Subcaptain.md", "Fleet/Zed.md"]);
});

test("A list is cut at 50 rows, a note no link can name is refused, and only a name that finds nothing can be created.", () => {
  const many = { notePaths: Array.from({ length: 51 }, (_unused, index) => `N${index}.md`), assetPaths: [] };
  expect(noteRows("n", many, "N0.md")).toMatchObject({ more: true, rows: { length: 50 } });
  const hidden = noteRows("captain", vault, "Crew/Log.md").rows[1]!;
  expect(rowRefusal(hidden)).not.toBeNull();
  const create = (target: string) => createRow({ target, embed: false, fragment: null }, vault, "Fleet/Log.md");
  expect([create("Vex")?.kind, create("Captain"), create("Zed"), create("map.pdf")]).toEqual(["create", null, null, null]);
});
