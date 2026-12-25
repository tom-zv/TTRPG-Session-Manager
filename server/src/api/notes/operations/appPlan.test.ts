import { describe, expect, test } from "vitest";
import { corpusWithMira, linkCorpus } from "../../../../tests/fixtures/noteLinkCorpus.js";
import { vaultOf } from "../../../../tests/support/realVault.js";
import { planAppMove } from "./appPlan.js";
import { meaningOf } from "./plan.js";
import { pathsOf, textsOf, withReadableCanvases } from "./vaultState.js";
import type { HashedVault } from "./verify.js";

type Files = Record<string, string | Buffer>;
const said = (issues: { message: string }[]) => issues.map(({ message }) => message);

/** The files as the move leaves them, or why it cannot be done. */
function moved(files: Files, source: string, destination: string, options: Parameters<typeof vaultOf>[1] = {}) {
  const { plan, contents } = planAppMove(vaultOf(files, options), source, destination);
  const at = new Map(plan.moves.map(({ from, to }) => [from, to]));
  const after: Files = Object.fromEntries(Object.entries(files).map(([path, content]) => [at.get(path) ?? path, contents.get(path) ?? content]));
  return { plan, after, texts: Object.fromEntries(Object.entries(after).map(([path, content]) => [path, String(content)])) };
}

/** Where every link of the vault leads, in order, with a moved file under its old name. */
function meanings(vault: HashedVault, oldName: (path: string) => string = path => path): string[] {
  const { notes, canvases, files, symlinks } = withReadableCanvases(vault);
  const paths = pathsOf(files, symlinks);
  return [...notes, ...canvases].flatMap(([path, content]) => textsOf(path, content).flatMap(text =>
    text.links.links.map((link, index) =>
      `${oldName(path)} ${text.node ?? ""} ${index} #${link.fragment ?? ""}: ${meaningOf(link, paths, path).map(oldName).sort().join(", ")}`))).sort();
}

const same = (files: Files) => Object.fromEntries(Object.entries(files).map(([path, content]) => [path, Buffer.from(content).toString("latin1")]));

describe("the corpus", () => {
  test("a renamed note: every link to it has the new name, and no other byte changes", () => {
    const { plan, after } = moved(linkCorpus, "Crew/Captain.md", "Crew/Mira.md");
    expect(said(plan.blockers)).toEqual([]);
    expect(same(after)).toEqual(same(corpusWithMira));
    expect(plan.updates.filter(({ path }) => path === "Board.canvas")).toHaveLength(3);
    expect(plan.mayChange).toEqual(Object.keys(linkCorpus).filter(path => path in corpusWithMira
      ? !Buffer.from(linkCorpus[path]!).equals(Buffer.from(corpusWithMira[path]!)) : true).sort());
  });

  test.each([
    ["Crew", "Maps/Team"], ["Crew", "Act 1/Crew"], ["Maps", "Crew/Maps"], ["Act 1", "Act 2/Act 1"],
    ["Crew/Captain.md", "Captain.md"], ["Crew/Captain.md", "Act 2/Captain.md"], ["Crew/Captain.md", "Crew/captain.md"],
    ["Crew/Captain.md", "Crew/Zoë (50%) & Co.md"], ["Crew/Captain.md", "Crew/It's v1.2.md"],
    ["Act 1/Guard.md", "Lists/Guard.md"], ["Act 1/map.png", "Maps/map 2.png"], ["Crew/face é.png", "Maps/face é.png"],
    ["Rules/Rules.pdf", "Crew/House Rules.pdf"], ["Board.canvas", "Maps/Board.canvas"], ["Crew/Deep/Orders (old).md", "Orders (old).md"],
    ["Lists/Deep/List.md", "Act 1/List.md"],
  ])("%s → %s: every link leads where it did", (source, destination) => {
    const quoted = "Properties.md";
    // The one spelling that a single-quoted property cannot hold has a test of its own.
    const files = destination.includes("'") ? { ...linkCorpus, [quoted]: String(linkCorpus[quoted]).replace(/'/g, '"') } : linkCorpus;
    const { plan, after } = moved(files, source, destination);
    expect(said(plan.blockers)).toEqual([]);
    const old = new Map(plan.moves.map(({ from, to }) => [to, from]));
    expect(meanings(vaultOf(after), path => old.get(path) ?? path)).toEqual(meanings(vaultOf(files)));
  });
});

describe("which links change", () => {
  test("a short name that another file takes is spelled out, in files that do not move too, and it is listed", () => {
    const files = { "Act 1/Captain.md": "", "Extra.md": "", "Log.md": "[[Captain|c]] [x](Captain.md)\n", "Act 1/Near.md": "[[Captain]]\n" };
    const { plan, texts } = moved(files, "Extra.md", "Captain.md");
    expect(texts["Log.md"]).toBe("[[Act 1/Captain|c]] [x](Act%201/Captain.md)\n");
    expect(texts["Act 1/Near.md"]).toBe("[[Captain]]\n");
    expect(plan.updates.map(({ path, excerpt }) => [path, excerpt])).toEqual([["Log.md", "[[Captain|c]]"], ["Log.md", "[x](Captain.md)"]].map(
      () => ["Log.md", "[[Captain|c]] [x](Captain.md)"]));
  });

  test("a moved note that would mean the namesake in its new folder", () => {
    const files = { "Act 1/Session.md": "![](map.png) [[Twin]]\n", "Act 1/map.png": "1", "Act 2/map.png": "2", "Act 1/Twin.md": "", "Act 2/Twin.md": "" };
    expect(moved(files, "Act 1/Session.md", "Act 2/Session.md").texts["Act 2/Session.md"]).toBe("![](../Act%201/map.png) [[Act 1/Twin]]\n");
  });

  test("a link that still leads there keeps its spelling, however odd", () => {
    const files = { "Crew/Captain.md": "", "Crew/Cook.md": "[[captain]] [c](Captain) [d](../CREW/captain.md)\n", "Log.md": "[[CAPTAIN]]\n" };
    const { plan, texts } = moved(files, "Crew/Captain.md", "Crew/captain.md");
    expect(plan.updates).toEqual([]);
    expect(texts["Crew/Cook.md"]).toBe(files["Crew/Cook.md"]);
  });
});

describe("how a link is written", () => {
  test.each([
    ["[[Crew/Captain]]", "[[Crew/Mira Ä]]"],
    ["[[Captain.md#Past|x]]", "[[Mira Ä.md#Past|x]]"],
    ["[c](Crew/Captain)", "[c](Crew/Mira%20%C3%84)"],
    ["[c](<Crew/Captain.md>)", "[c](<Crew/Mira Ä.md>)"],
    ["[c](<Crew/C%61ptain.md>)", "[c](<Crew/Mira%20%C3%84.md>)"],
    ["[c](./Crew/Captain.md)", "[c](./Crew/Mira%20%C3%84.md)"],
    ["![x](é/../Crew/Captain.md)", "![x](é/../Crew/Mira%20Ä.md)"],
  ])("%s", (before, after) => {
    const { plan, texts } = moved({ "Crew/Captain.md": "", "Log.md": `a ${before} b` }, "Crew/Captain.md", "Crew/Mira Ä.md");
    expect(said(plan.blockers)).toEqual([]);
    expect(texts["Log.md"]).toBe(`a ${after} b`);
  });

  test("brackets that do not close are encoded, and a name that looks like an image gets its ending", () => {
    const files = { "Captain.md": "", "Log.md": "[c](Captain.md) ![[Captain]]\n" };
    expect(moved(files, "Captain.md", "a) b.md").texts["Log.md"]).toBe("[c](a%29%20b.md) ![[a) b]]\n");
    expect(moved(files, "Captain.md", "map.png.md").texts["Log.md"]).toBe("[c](map.png.md) ![[map.png.md]]\n");
  });

  test("a canvas keeps how it escapes letters", () => {
    const text = '{"nodes":[{"type":"file","file":"Caf\\u00e9.md"},{"type":"text","text":"\\ud83d\\ude00 [[Caf\\u00e9]] \\/"}]}';
    const { texts } = moved({ "Café.md": "", "Board.canvas": text }, "Café.md", "Thé.md");
    expect(texts["Board.canvas"]).toBe(text.replaceAll("Caf", "Th"));
  });
});

describe("a link to a heading that holds a link", () => {
  /** The warnings about passages when the captain becomes Mira, each with the places it names. */
  const lost = (files: Files) => {
    const { plan, texts } = moved({ "Crew/Captain.md": "", ...files }, "Crew/Captain.md", "Crew/Mira.md");
    expect(said(plan.blockers)).toEqual([]);
    const warnings = plan.warnings.filter(({ message }) => message.includes("passage"));
    return { warnings: warnings.map(({ message, links }) => [message, links.map(({ path, line }) => `${path}:${line}`)]), texts };
  };
  const about = (heading: string, ...places: string[]) => [expect.stringContaining(`“${heading}”`), places];

  test("is named with its place when the heading gets another name, and stays as it is", () => {
    const files = {
      "Log.md": "\uFEFF## Meet [[Captain]]\r\n### Secrets\r\n[[#Meet Captain]]\r\n",
      "Session.md": "one\n[[Log#Meet Captain]] [m](Log.md#Meet%20Captain)\n%% ![[Log#Meet Captain#Secrets]] %%\n",
      "Board.canvas": '{"nodes":[{"type":"text","text":"a\\n[[Log#Meet Captain]]"}]}',
    };
    const { warnings, texts } = lost(files);
    expect(warnings).toEqual([about("Meet [[Captain]]", "Log.md:3", "Session.md:2", "Session.md:2", "Session.md:3", "Board.canvas:0")]);
    expect(warnings[0]![0]).toContain("in Log.md");
    expect(texts["Session.md"]).toBe(files["Session.md"]);
    expect(texts["Board.canvas"]).toBe(files["Board.canvas"]);
  });

  test("is not named when it finds the passage afterwards, never did, or names a block", () => {
    expect(lost({
      "Log.md": "# Day [[Captain]]\n## Meet [[Captain|the boss]]\n### Secrets ^dock\n",
      "Session.md": "[[Log#Meet the boss]] [[Log#Secrets]] [[Log#Meet the boss#Secrets]] [[Log#Nowhere]] [[Log#Nowhere Captain]] [[Log#^dock]] [[Log#^gone]] [[Log]]\n",
    }).warnings).toEqual([]);
  });

  test("is named when it would lead to another heading, whichever of the two holds the link", () => {
    expect(lost({
      "Log.md": "## Meet [[Captain]]\n## Meet Captain\n## Meet Mira\n",
      "Old.md": "[[Log#Meet Captain]]\n",
      "New.md": "[[Log#Meet Mira]]\n",
    }).warnings).toEqual([about("Meet [[Captain]]", "New.md:1", "Old.md:1")]);
  });
});

describe("what cannot be done", () => {
  test.each([
    ["a quote in a quoted property", "It's.md", "---\nlead: '[[Captain]]'\n---\n", "Log.md"],
    ["a name that would start code", "a`b.md", "x ` y [[Captain]] z\n", "Log.md"],
  ])("%s is refused with its place", (_, destination, text, place) => {
    const { plan } = moved({ "Captain.md": "", "Log.md": text }, "Captain.md", destination);
    expect(plan.blockers).toEqual([expect.objectContaining({ links: [expect.objectContaining({ path: place })] })]);
    expect(said(plan.blockers)[0]).toContain("cannot be written");
  });

  test("a file in the vault root that no short name can reach", () => {
    const files = { "Crew/Captain.md": "", "Free.md": "", "Crew/Log.md": "[[Free]]\n" };
    expect(said(moved(files, "Free.md", "Captain.md").plan.blockers)).toEqual([expect.stringContaining("1 link cannot be written")]);
  });

  test("links in text that is not UTF-8, in a linked note, or in one too large to look at; elsewhere these do no harm", () => {
    const latin = Buffer.concat([Buffer.from([0xe9]), Buffer.from(" [[Captain]]")]);
    const files = { "Captain.md": "", "Cook.md": "" };
    expect(said(moved({ ...files, "Old.md": latin }, "Captain.md", "Mira.md").plan.blockers)).toEqual([expect.stringContaining("Old.md is not saved as UTF-8")]);
    expect(moved({ ...files, "Old.md": latin }, "Cook.md", "Chef.md").plan.blockers).toEqual([]);
    const large = "[[Captain]]".padEnd(1024 * 1024 + 1);
    expect(said(moved({ ...files, "Big.md": large }, "Captain.md", "Mira.md").plan.blockers)).toEqual([expect.stringContaining("Big.md is too large")]);
    const linked = vaultOf(files, { symlinks: ["Link.md"] });
    const state = { ...linked, notes: new Map([...linked.notes, ["Link.md", { text: "[[Captain]]", trouble: "link" as const }]]) };
    expect(said(planAppMove(state, "Captain.md", "Mira.md").plan.blockers)).toEqual([expect.stringContaining("no backup holds it")]);
    expect(planAppMove(state, "Cook.md", "Chef.md").plan.blockers).toEqual([]);
  });

  test("a link that can mean several files must not show another one", () => {
    const images = { "B/map.png": "", "C/map.png": "", "Free.png": "", "A/x.md": "", "Log.md": "![[map.png]]\n" };
    expect(said(moved(images, "Free.png", "A/map.png").plan.blockers)).toEqual([expect.stringContaining("several files")]);
    const notes = { "A/Twin.md": "", "B/Twin.md": "", "C/Log.md": "[[Twin]]\n", "Free.md": "" };
    expect(said(moved(notes, "Free.md", "C/Twin.md").plan.blockers)).toEqual([expect.stringContaining("several files")]);
    const { plan } = moved(notes, "B/Twin.md", "B/Third.md");
    expect([said(plan.blockers), said(plan.warnings)]).toEqual([[], [expect.stringContaining("several files")]]);
  });

  test("collisions stay blockers, and no message says that Obsidian does it", () => {
    const files = { "Crew/Captain.md": "", "Crew/Cook.md": "", "Html.md": '<a href="Crew/Captain.md">x</a>\n\n[ref]: Crew/Captain.md\n', "Bad.canvas": "Captain {" };
    expect(said(moved(files, "Crew/Captain.md", "Crew/cook.md").plan.blockers)).toEqual(["Crew/Cook.md already exists"]);
    expect(said(moved(files, "Crew", "crew").plan.blockers)).toEqual([expect.stringContaining("Notes cannot change only the capital letters")]);
    const { plan, texts } = moved(files, "Crew/Captain.md", "Crew/Mira.md");
    expect(plan.blockers).toEqual([]);
    expect(plan.warnings[0]).toMatchObject({ links: [{ line: 1 }, { line: 3 }] });
    expect(said(plan.warnings).join()).not.toContain("Obsidian");
    expect(texts["Html.md"]).toBe(files["Html.md"]);
  });
});
