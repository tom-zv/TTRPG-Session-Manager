import { describe, expect, test } from "vitest";
import { hashedVault } from "../../../../tests/support/hashedVault.js";
import { MAX_MOVED_FILES, planMove } from "./plan.js";

const said = (issues: { message: string }[]) => issues.map(({ message }) => message);
const linesOf = (issues: { links: { path: string; line: number }[] }[]) =>
  issues.flatMap(({ links }) => links.map(({ path, line }) => `${path}:${line}`));

const crew = {
  "Crew/Captain.md": "# Captain\n[[Ship]]\n",
  "Crew/Cook.md": "[[Captain]]\n",
  "Maps/old map.png": "png",
  "Ship.md": "[[Crew/Captain|the captain]]\n`[[Captain]]`\n![m](Maps/old%20map.png)\n",
};

describe("what a move does", () => {
  test("a renamed note: the links to it are listed, and only their files may change", () => {
    const plan = planMove(hashedVault(crew), "Crew/Captain.md", "Crew/Skipper.md");
    expect(plan).toMatchObject({
      moves: [{ from: "Crew/Captain.md", to: "Crew/Skipper.md" }],
      createFolders: [], removeFolders: [], warnings: [], blockers: [],
      mayChange: ["Crew/Captain.md", "Crew/Cook.md", "Ship.md"],
    });
    expect(plan.updates).toEqual([
      { path: "Crew/Cook.md", line: 1, excerpt: "[[Captain]]" },
      { path: "Ship.md", line: 1, excerpt: "[[Crew/Captain|the captain]]" },
    ]);
  });

  test("a folder: every file inside, empty folders included, in an order that can be carried out", () => {
    const state = hashedVault({ ...crew, "Crew/Old/Sheet.pdf": "pdf" }, { folders: ["Crew/Empty"] });
    const plan = planMove(state, "Crew", "Maps/Crew");
    expect(plan.blockers).toEqual([]);
    expect(plan.moves.map(move => move.to)).toEqual(["Maps/Crew/Captain.md", "Maps/Crew/Cook.md", "Maps/Crew/Old/Sheet.pdf"]);
    expect(plan.createFolders).toEqual(["Maps/Crew", "Maps/Crew/Empty", "Maps/Crew/Old"]);
    expect(plan.removeFolders).toEqual(["Crew/Old", "Crew/Empty", "Crew"]);
  });

  test("links in comments, properties and canvases count, and links in code do not", () => {
    const plan = planMove(hashedVault({
      "Captain.md": "",
      "Comment.md": "%% [[Captain]] %%\n",
      "Properties.md": "---\nlead: \"[[Captain]]\"\n---\n",
      "Code.md": "```\n[[Captain]]\n```\n",
      "Board.canvas": JSON.stringify({ nodes: [{ type: "file", file: "Captain.md" }] }),
    }), "Captain.md", "Skipper.md");
    expect(plan.blockers).toEqual([]);
    expect(plan.mayChange).toEqual(["Board.canvas", "Comment.md", "Properties.md"]);
    expect(said(plan.warnings)).toEqual([expect.stringContaining("Board.canvas")]);
  });

  test("a link by path stays by path when the vault says so", () => {
    const vault = { "A/One.md": "", "B/One.md": "", "Log.md": "[[A/One]]\n" };
    expect(planMove(hashedVault(vault), "A/One.md", "A/Two.md", "absolute").blockers).toEqual([]);
    expect(planMove(hashedVault(vault), "A/One.md", "A/Two.md", "shortest").blockers).toEqual([]);
  });
});

describe("blockers", () => {
  test.each([
    ["Crew/Nobody.md", "Crew/X.md", "not in the vault any more"],
    ["Crew/Captain.md", "Crew/Captain.md", "where it is now"],
    ["Crew/Captain.md", "Crew/.Captain.md", ""],
    ["Crew/Captain.md", "Crew/Cap#tain.md", ""],
    ["Crew/Captain.md", "Crew/CON.md", ""],
    ["Crew/Captain.md", "Crew/Captain.png", "keep its ending .md"],
    ["Crew/Captain.md", "Nowhere/Captain.md", "no folder Nowhere"],
    ["Crew/Captain.md", "Crew/cook.md", "Crew/Cook.md already exists"],
    ["Crew", "MAPS", "Maps already exists"],
    ["Crew", "Crew/Inside", "into itself"],
    ["Crew", "crew", "only the capital letters"],
    ["Link.md", "Other.md", "link to another place"],
    ["../out.md", "in.md", ""],
  ])("%s → %s", (source, destination, reason) => {
    const plan = planMove(hashedVault(crew, { symlinks: ["Link.md"] }), source, destination);
    expect(said(plan.blockers)).toEqual([expect.stringContaining(reason)]);
    expect(plan.moves).toEqual([]);
  });

  test("a file may change only its capital letters", () => {
    expect(planMove(hashedVault(crew), "Crew/Captain.md", "Crew/captain.md").blockers).toEqual([]);
  });

  test("a folder with something that cannot come along, or too much of it", () => {
    const plan = planMove(hashedVault(crew), "Crew", "Team", "shortest", [
      { path: "Crew/.secret", what: "hidden" }, { path: "Crew/Link", what: "symlink" },
    ]);
    expect(said(plan.blockers)).toEqual([expect.stringContaining("Crew/.secret"), expect.stringContaining("Crew/Link")]);
    const many = Object.fromEntries(Array.from({ length: MAX_MOVED_FILES + 1 }, (_, i) => [`Many/${i}.png`, ""]));
    expect(said(planMove(hashedVault(many), "Many", "More").blockers)).toEqual([expect.stringContaining("501 files")]);
  });

  test.each([["bom", "byte order mark"], ["encoding", "UTF-8"], ["size", "too large"], ["link", "no backup"]] as const)(
    "a linking note with the trouble %s, and only a linking one",
    (trouble, reason) => {
      const state = hashedVault(crew, { troubles: { "Ship.md": trouble } });
      expect(said(planMove(state, "Crew/Captain.md", "Crew/Skipper.md").blockers)).toEqual([expect.stringContaining(reason)]);
      expect(planMove(state, "Crew/Cook.md", "Crew/Chef.md").blockers).toEqual([]);
    },
  );

  test("a link to another file that would lead to the moved one, or become a choice", () => {
    const vault = { "Act1/Captain.md": "", "Act2/Extra.md": "", "Log.md": "text\n[[Captain]]\n" };
    const plan = planMove(hashedVault(vault), "Act2/Extra.md", "Act2/Captain.md");
    expect(linesOf(plan.blockers)).toEqual(["Log.md:2"]);
  });

  test("a moved note's own link that would lead to the namesake in its new folder", () => {
    const vault = {
      "Act1/Session.md": "![](map.png)\n", "Act1/map.png": "one", "Act2/map.png": "two", "Act2/Notes.md": "",
    };
    expect(linesOf(planMove(hashedVault(vault), "Act1/Session.md", "Act2/Session.md").blockers)).toEqual(["Act1/Session.md:1"]);
  });

  test("a choice of images whose first one changes", () => {
    const vault = { "B/map.png": "", "C/map.png": "", "Free.png": "", "A/x.md": "", "Log.md": "![[map.png]]\n" };
    expect(linesOf(planMove(hashedVault(vault), "Free.png", "A/map.png").blockers)).toEqual(["Log.md:1"]);
  });

  test("a link whose repair Obsidian gets wrong", () => {
    const state = (text: string) => hashedVault({ "Captain.md": "", "x.png": "", "Log.md": text });
    for (const text of ["[![i](x.png)](Captain.md)\n", "[two\nlines](Captain.md)\n"]) {
      expect(linesOf(planMove(state(text), "Captain.md", "Skipper.md").blockers)).toEqual(["Log.md:1"]);
    }
    const properties = (rest: string) => state(`---\n${rest}\nlead: "[[Captain]]"\n---\n`);
    expect(planMove(properties("level: 3\ntags:\n  - pirate"), "Captain.md", "Skipper.md").blockers).toEqual([]);
    for (const rest of ["# comment", "level: 1.50", "tags: [a, b]", "name: 'x'", "tags:\n- pirate"]) {
      expect(said(planMove(properties(rest), "Captain.md", "Skipper.md").blockers)).toEqual([expect.stringContaining("properties of Log.md")]);
    }
  });
});

describe("warnings", () => {
  const vault = {
    "Captain.md": "", "Other/Twin.md": "", "Some/Twin.md": "",
    "Html.md": '<a href="Captain.md">x</a>\n\n[ref]: Captain.md\n',
    "Missing.md": "[[Skipper]]\n",
    "Choice.md": "[[Twin]]\n",
  };

  test("links that stay broken, and links that will find the file", () => {
    const plan = planMove(hashedVault(vault), "Captain.md", "Skipper.md");
    expect(plan.blockers).toEqual([]);
    expect(linesOf(plan.warnings)).toEqual(["Html.md:1", "Html.md:3", "Missing.md:1"]);
  });

  test("a link that can mean several files, one of which moves", () => {
    const plan = planMove(hashedVault(vault), "Other/Twin.md", "Other/Third.md");
    expect(linesOf(plan.warnings)).toEqual(["Choice.md:1"]);
  });
});

describe("in doubt a move is blocked", () => {
  test("an image that moves away from among several of its name, where an embed shows the first", () => {
    const vault = hashedVault({ "A/map.png": "1", "Z/map.png": "2", "Log.md": "![[map.png]]\n" });
    expect(linesOf(planMove(vault, "Z/map.png", "Z/pic.png").blockers)).toEqual(["Log.md:1"]);
    // An embedded note is no image: the reader asks which one is meant.
    const notes = hashedVault({ "A/Twin.md": "", "Z/Twin.md": "", "Log.md": "![[Twin]]\n" });
    expect(planMove(notes, "Z/Twin.md", "Z/Third.md").blockers).toEqual([]);
  });

  test("a note too large to check that moves, whatever it seems to hold", () => {
    const vault = hashedVault({ "A/Big.md": "[[Cook]]", "A/Cook.md": "", "B/Cook.md": "" }, { troubles: { "A/Big.md": "size" } });
    expect(said(planMove(vault, "A/Big.md", "B/Big.md").blockers)).toEqual([expect.stringContaining("too large")]);
  });

  test.each([
    ["a line at the very end", "---\nlead: \"[[Captain]]\"\nodd:   1.50\n---"],
    ["a comment behind the link", "---\nlead: \"[[Captain]]\" # the boss\n---\n"],
  ])("properties that would lose %s", (_, text) => {
    expect(said(planMove(hashedVault({ "Captain.md": "", "Log.md": text }), "Captain.md", "Skipper.md").blockers))
      .toEqual([expect.stringContaining("The properties of Log.md")]);
  });
});
