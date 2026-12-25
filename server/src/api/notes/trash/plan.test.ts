import { describe, expect, test } from "vitest";
import { hashedVault } from "../../../../tests/support/hashedVault.js";
import type { HashedVault } from "../operations/verify.js";
import { MAX_TRASHED_FILES, planRestore, planTrash } from "./plan.js";
import type { TrashRecord } from "./trashStore.js";

type Files = Record<string, string>;
const said = (issues: { message: string }[]) => issues.map(({ message }) => message).join("\n");
const places = (links: { path: string; line: number }[]) => links.map(({ path, line }) => `${path}:${line}`);

/** The entry that trashing `path` makes, and the vault without it. */
function trashed(files: Files, path: string): { record: TrashRecord; rest: Files } {
  const plan = planTrash(hashedVault(files), [path]);
  expect(plan.blockers).toEqual([]);
  const [thing] = plan.things;
  const record: TrashRecord = {
    version: 1, id: "", vaultId: "", operationId: "", backupId: "", trashedAt: "", restoredAt: null,
    ...thing!, files: thing!.files.map(file => ({ path: file, size: 1, sha256: files[file]!, mtimeNs: "0" })),
  };
  return { record, rest: Object.fromEntries(Object.entries(files).filter(([file]) => !thing!.files.includes(file))) };
}
const restore = (record: TrashRecord, state: HashedVault, damaged: string[] = []) => planRestore(state, record, state.hashes, damaged);

describe("removing", () => {
  test("lists every link that breaks: text, comment, property, HTML, definition and canvas, but none from what goes too", () => {
    const plan = planTrash(hashedVault({
      "Act/Captain.md": "[[Cook]]\n",
      "Act/Cook.md": "[[Captain]]\n",
      "Act/map.png": "png",
      "Text.md": "[[Captain]] and [c](Act/Cook.md) `[[Captain]]`\n",
      "Comment.md": "%% [[Captain]] %%\n",
      "Property.md": "---\nlead: \"[[Captain]]\"\nnote: see [[Cook]]\n---\n",
      "Html.md": "<img src=\"Act/map.png\">\n",
      "Definition.md": "[x][m]\n\n[m]: Act/map.png\n",
      "Board.canvas": JSON.stringify({ nodes: [{ type: "file", file: "Act/map.png" }, { type: "text", text: "[[Captain]]" }] }),
      "Other.md": "[[Text]]\n",
    }), ["Act"]);
    expect(plan.blockers).toEqual([]);
    expect(places(plan.links).sort()).toEqual([
      "Board.canvas:0", "Board.canvas:0", "Comment.md:1", "Definition.md:3", "Html.md:1", "Property.md:2", "Property.md:3", "Text.md:1", "Text.md:1",
    ]);
    expect(plan.things[0]!.links).toHaveLength(9);
    expect(plan).toMatchObject({ files: ["Act/Captain.md", "Act/Cook.md", "Act/map.png"], removeFolders: ["Act"], warnings: [] });
  });

  test("a link that would silently mean another file blocks it, and one that could mean several is a warning", () => {
    const twins = { "A/Captain.md": "", "B/Captain.md": "", "A/Near.md": "[[Captain]]\n", "Far.md": "[[Captain]]\n" };
    const near = planTrash(hashedVault(twins), ["A/Captain.md"]);
    expect(near.blockers).toMatchObject([{ message: expect.stringContaining("another file"), links: [{ path: "A/Near.md" }] }]);
    const far = planTrash(hashedVault(twins), ["B/Captain.md"]);
    expect(far.blockers).toEqual([]);
    expect(far.warnings).toMatchObject([{ links: [{ path: "Far.md" }] }]);
    expect(planTrash(hashedVault(twins), ["A/Captain.md", "B/Captain.md"])).toMatchObject({ blockers: [], links: [{ path: "A/Near.md" }, { path: "Far.md" }] });
  });

  test("a link that only Obsidian would lead elsewhere, by the end of its path, is a warning too", () => {
    const captains = { "NPCs/Captain.md": "", "Old/NPCs/Captain.md": "", "Log.md": "[[NPCs/Captain]]\n" };
    expect(planTrash(hashedVault(captains), ["NPCs/Captain.md"])).toMatchObject({
      blockers: [], links: [{ path: "Log.md" }], warnings: [{ message: expect.stringContaining("Obsidian"), links: [{ path: "Log.md" }] }],
    });
  });

  test("of an image that several files could be, only the shown one must stay", () => {
    const maps = { "A/map.png": "a", "B/map.png": "b", "Log.md": "![[map.png]]\n" };
    expect(said(planTrash(hashedVault(maps), ["A/map.png"]).blockers)).toContain("another file");
    expect(planTrash(hashedVault(maps), ["B/map.png"])).toMatchObject({ blockers: [], warnings: [], links: [] });
  });

  test("what may hold an unseen link is named", () => {
    const state = hashedVault(
      { "Käpt'n.md": "", "Huge.md": "see [[käpt'n]]", "Latin.md": "[[K\uFFFDpt'n]]", "Broken.canvas": "{ Käpt'n", "Quiet.md": "x" },
      { troubles: { "Huge.md": "size", "Latin.md": "encoding", "Quiet.md": "size" } },
    );
    expect(planTrash(state, ["Käpt'n.md"]).warnings.map(({ message }) => message.split(" could")[0])).toEqual(["Huge.md, Latin.md, Broken.canvas"]);
  });

  const state = hashedVault({ "Act/One.md": "", "Two.md": "" }, { symlinks: ["Link.md", "Elsewhere"] });
  test.each<[string, string[], RegExp]>([
    ["a hidden entry", [".obsidian"], /cannot be removed from here/],
    ["a missing file", ["Three.md"], /not in the vault any more/],
    ["a link to another place", ["Link.md"], /link to another place/],
    ["the same twice", ["Two.md", "Two.md"], /chosen twice/],
    ["a file inside a chosen folder", ["Act", "Act/One.md"], /in a folder that was chosen too/],
  ])("%s cannot go", (_, sources, reason) => {
    const plan = planTrash(state, sources);
    expect(said(plan.blockers)).toMatch(reason);
    expect(plan.files).toEqual([]);
  });

  test("a folder with something no backup holds, or with too many files, cannot go; a linked folder elsewhere does not matter", () => {
    expect(planTrash(state, ["Act"]).blockers).toEqual([]);
    expect(said(planTrash(state, ["Act"], [{ path: "Act/.x", what: "hidden" }, { path: "Act/L", what: "symlink" }]).blockers)).toMatch(/Act\/\.x[^]*Act\/L/);
    const many = Object.fromEntries(Array.from({ length: MAX_TRASHED_FILES + 1 }, (_, i) => [`${i < 300 ? "A" : "B"}/${i}.md`, ""]));
    expect(said(planTrash(hashedVault(many), ["A", "B"]).blockers)).toContain("501 files");
  });
});

describe("restoring", () => {
  const files = { "Crew/Captain.md": "captain", "Crew/Deep/map.png": "png", "Log.md": "[[Captain]]\n" };

  test("writes what is missing, makes the folders, and says which links work again", () => {
    const { record, rest } = trashed(files, "Crew");
    expect(restore(record, hashedVault(rest))).toMatchObject({
      blockers: [], warnings: [], createFolders: ["Crew", "Crew/Deep"], links: [{ path: "Log.md", line: 1 }],
      files: [{ path: "Crew/Captain.md" }, { path: "Crew/Deep/map.png" }], alreadyThere: [],
    });
    expect(restore(record, hashedVault({ ...rest, "Crew/Captain.md": "captain" }))).toMatchObject({
      blockers: [], createFolders: ["Crew/Deep"], files: [{ path: "Crew/Deep/map.png" }], alreadyThere: [{ path: "Crew/Captain.md" }],
    });
  });

  test.each<[string, Files, RegExp]>([
    ["another file", { "Crew/Captain.md": "other" }, /Something else is at Crew\/Captain\.md/],
    ["a file that differs in capitals", { "Crew/captain.md": "captain" }, /Something else is at Crew\/captain\.md/],
    ["a file where a folder has to be", { "Crew": "x" }, /The folder Crew is needed, and Crew has/],
    ["a folder that differs in capitals", { "crew/Cook.md": "" }, /The folder Crew is needed, and crew has/],
  ])("is refused for %s", (_, more, reason) => {
    const { record, rest } = trashed(files, "Crew");
    expect(said(restore(record, hashedVault({ ...rest, ...more })).blockers)).toMatch(reason);
  });

  test("is refused when a stored copy is damaged, or a linked folder has taken the place of a folder", () => {
    const { record, rest } = trashed(files, "Crew");
    expect(said(restore(record, hashedVault(rest), ["Crew/Captain.md"]).blockers)).toContain("missing or damaged");
    expect(said(restore(record, hashedVault(rest, { symlinks: ["Crew"] })).blockers)).toContain("The folder Crew is needed");
  });

  test("a new file of the same name that the links lead to now blocks it", () => {
    const { record, rest } = trashed(files, "Crew/Captain.md");
    const plan = restore(record, hashedVault({ ...rest, "New/Captain.md": "new" }));
    expect(plan.blockers).toMatchObject([{ message: expect.stringContaining("Rename the file they lead to now"), links: [{ path: "Log.md" }] }]);
  });

  test("a link that was ambiguous before is only a warning, unless the files it can mean are others now", () => {
    const { record, rest } = trashed({ "A/Captain.md": "a", "B/Captain.md": "b", "Log.md": "[[Captain]]\n" }, "B/Captain.md");
    expect(restore(record, hashedVault(rest))).toMatchObject({ blockers: [], warnings: [{ links: [{ path: "Log.md" }] }] });
    const others = hashedVault({ "C/Captain.md": "c", "Log.md": "[[Captain]]\n" });
    expect(restore(record, others).blockers).toHaveLength(1);
  });

  test("an image embed that would show another image blocks it", () => {
    const { record } = trashed({ "A/map.png": "a", "Log.md": "![[map.png]]\n" }, "A/map.png");
    expect(restore(record, hashedVault({ "Z/map.png": "z", "Log.md": "![[map.png]]\n" })).blockers).toHaveLength(1);
  });
});
