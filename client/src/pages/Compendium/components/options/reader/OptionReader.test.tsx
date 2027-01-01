import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail, PcCatalogReference } from "shared/DTO/pcCatalog/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders, testCampaign, testUser } from "src/test/render.js";
import { CATALOG_SPELLS, catalogOption, createFakeCatalog, type FakeCatalogOptions } from "../../pcSheet/testSupport/catalogFixtures.js";
import { OptionReader } from "./OptionReader.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
  server.use(
    http.get("/api/dnd5e/spells", () => json({ spells: CATALOG_SPELLS })),
    // A mention in a text resolves to nothing here and stays words.
    http.post("/api/dnd5e/items/resolve", () => json({ results: [] })),
    http.post("/api/dnd5e/pc-options/resolve", () => json({ results: [] })),
  );
});

const book = { source: "XPHB", origin: "imported", edition: "2024" } as const;
const option = (id: number, kind: PcCatalogOptionDetail["kind"], name: string, rest: Partial<PcCatalogOptionDetail> = {}) =>
  catalogOption({ id, kind, name, ...book, ...rest });
const at = (level: number, target: PcCatalogOptionDetail): PcCatalogReference => ({ relation: "progression", level, option: target });

const skills = (...labels: string[]) => labels.map(label => ({ value: label.toLowerCase(), label }));
const column = (label: string, cell: (level: number) => string) => ({ label, cells: Array.from({ length: 20 }, (_, index) => cell(index + 1)) });

const secondWind = option(10, "classFeature", "Second Wind", { level: 1 });
const improvement = option(11, "classFeature", "Ability Score Improvement");
const surge = option(12, "classFeature", "Action Surge", { level: 2 });
const fighter = option(1, "class", "Fighter", {
  page: 90,
  sections: [{ title: "Starting equipment", text: "Choose A or B: (A) Chain Mail and 4 GP; or (B) 155 GP" }],
  metadata: {
    hitDie: { count: 1, faces: 10 }, primaryAbilities: ["str", "dex"], savingThrows: ["str", "con"],
    multiclassRequirements: [{ str: 13 }, { dex: 13 }],
    startingProficiencies: [{ kind: "weapon", value: "martial", label: "Martial" }, { kind: "armor", value: "heavy", label: "Heavy" }],
    multiclassProficiencies: [{ kind: "armor", value: "shield", label: "Shield" }],
    resources: [{ key: "second-wind", label: "Second Wind", capacity: { kind: "table", by: "classLevel", table: [2, 2, 2, 3] }, recovery: [] }],
    // The second one repeats a resource's name with an old number, as after a GM's edit.
    tableColumns: [column("Weapon Mastery", level => level < 4 ? "3" : "4"), column("Second wind", () => "1")],
  },
  choices: [
    { kind: "skill", key: "skills", label: "Choose skill proficiencies", context: "starting", count: 2, values: skills("Acrobatics", "Athletics", "History") },
    { kind: "proficiency", key: "mastery-1", label: "Weapon Mastery", level: 1, count: 3, values: skills("Club", "Flail", "Maul", "Pike") },
    { kind: "proficiency", key: "mastery-4", label: "Weapon Mastery", level: 4, count: 1, values: skills("Club", "Flail", "Maul", "Pike") },
  ],
  references: [at(1, secondWind), at(2, surge), at(4, improvement), at(8, improvement)],
});
const critical = option(21, "subclassFeature", "Improved Critical", { level: 3 });
const introduction = option(20, "subclassFeature", "Champion", {
  level: 3, sections: [{ text: "A Champion focuses on martial prowess." }], references: [{ relation: "feature", option: critical }],
});
const survivor = option(22, "subclassFeature", "Survivor", { level: 18 });
const champion = option(2, "subclass", "Champion", {
  level: 3, parent: fighter, metadata: { subclassEntryLevel: 3 },
  choices: [{ kind: "feat", key: "style", label: "Fighting Style", level: 7, count: 1, filter: { families: ["FS"] } }],
  references: [at(3, introduction), at(18, survivor)],
});

type Setup = Omit<FakeCatalogOptions, "options"> & { hidden?: number[] };

/** The page of the first option, as its viewer reads it. The hidden ones are hidden from players. */
function renderPage(options: PcCatalogOptionDetail[], { hidden = [], gm = false, ...rest }: Setup = {}) {
  const catalog = createFakeCatalog({
    gm, ...rest, options: options.map(entry => hidden.includes(entry.id) ? { ...entry, placement: { campaignId: 1, hidden: true } } : entry),
  });
  const Page = () => {
    const { data } = catalog.adapter.useDetail(options[0].id);
    return data ? <OptionReader detail={data} catalog={catalog.adapter} /> : <p>Not available</p>;
  };
  renderWithProviders(<Page />, { user: testUser({ isGm: gm }), campaigns: [testCampaign()] });
  return catalog;
}

/** The words of a labelled row, or null when the page prints none. */
const row = (label: string) => screen.queryAllByRole("term").find(term => term.textContent === label)?.nextElementSibling?.textContent ?? null;
/** A row of the level table: its level, then its cells. */
const tableRow = (level: number) => {
  const cells = within(screen.getByRole("table", { name: /by level$/ })).getByRole("rowheader", { name: String(level) }).parentElement!;
  return [...cells.children].map(cell => cell.textContent);
};
const headings = () => screen.getAllByRole("heading", { level: 3 }).map(heading => heading.textContent);

describe("A class", () => {
  test("prints traits, multiclassing, the level table, features and subclasses in book order, each choice in its place", async () => {
    renderPage([fighter, champion, secondWind, surge, improvement]);
    expect(await screen.findByRole("button", { name: "Champion" })).toBeInTheDocument();
    expect(headings()).toEqual(["Core traits", "As a multiclass character", "Level table", "Features by level", "Subclasses"]);

    expect(row("Primary ability")).toBe("Strength or Dexterity");
    expect(row("Saving throws")).toBe("Strength, Constitution");
    expect(row("Skills")).toBe("Choose 2: Acrobatics, Athletics, History");
    expect(row("Requires")).toBe("Strength 13 or Dexterity 13");
    const equipment = screen.getAllByRole("term").find(term => term.textContent === "Starting equipment")!.nextElementSibling!;
    expect([...equipment.children].map(line => line.textContent)).toEqual(["Choose A or B:", "(A) Chain Mail and 4 GP; or", "(B) 155 GP"]);

    expect(screen.getAllByRole("columnheader").map(header => header.textContent)).toEqual(["Level", "PB", "Features", "Second Wind", "Weapon Mastery"]);
    expect(tableRow(1)).toEqual(["1", "+2", "Second Wind", "2", "3"]);
    expect(tableRow(3)).toEqual(["3", "+2", "—", "2", "3"]);
    expect(tableRow(8)).toEqual(["8", "+3", "Ability Score Improvement", "3", "4"]);

    expect(row("Level 1")).toBe("Second WindWeapon Mastery: Choose 3 of Club, Flail, Maul, Pike");
    expect(row("Level 4")).toBe("Ability Score Improvement · also level 8Weapon Mastery: Choose 1 from the list at level 1");
    expect(row("Level 8")).toBeNull();
  });

  test("a hidden feature or subclass reads like a missing one to a player, and the GM still sees it", async () => {
    renderPage([fighter, champion, secondWind, surge, improvement], { hidden: [surge.id, champion.id] });
    await screen.findAllByRole("button", { name: "Second Wind" });
    expect(tableRow(2)).toEqual(["2", "+2", "—", "2", "3"]);
    expect(row("Level 2")).toBeNull();
    expect(headings()).not.toContain("Subclasses");
    expect(screen.getByRole("article")).not.toHaveTextContent(/Action Surge|Champion/);
  });

  test("the GM's page names both", async () => {
    renderPage([fighter, champion, secondWind, surge, improvement], { gm: true, hidden: [surge.id, champion.id] });
    expect(await screen.findByRole("button", { name: "Champion" })).toBeInTheDocument();
    expect(tableRow(2)[2]).toBe("Action Surge");
  });

  test("the reader shows the starting class level and hides the formula below it", async () => {
    renderPage([option(1, "class", "Warden", { metadata: {
      resources: [{ key: "fragments", label: "Fragments", capacity: { kind: "formula", by: "proficiency", factor: 0, ability: "wis", minimum: 1, fromClassLevel: 3, bonusByClassLevel: [0, 0, 0, 1, 2] }, recovery: [] }],
      tableColumns: [column("Fragments", () => "1")],
    } })]);
    await screen.findByRole("table", { name: /by level$/ });
    expect(tableRow(2).slice(3)).toEqual(["—"]);
    expect(tableRow(3).slice(3)).toEqual(["WIS (minimum 1)"]);
    expect(tableRow(4).slice(3)).toEqual(["WIS (minimum 1) + 1"]);
    expect(tableRow(20).slice(3)).toEqual(["WIS (minimum 1) + 2"]);
    expect(screen.getByRole("columnheader", { name: /Fragments.*from level 3/i })).toBeVisible();
  });

  test("a caster's table ends with cantrips, prepared spells and slots, and an ability formula stays a formula", async () => {
    renderPage([option(1, "class", "Bard", { metadata: {
      spellcasting: { ability: "cha", progression: "full", preparation: "prepared", cantripsByLevel: [2, 2, 2, 3], countByLevel: [4, 5, 6, 7] },
      resources: [
        { key: "inspiration", label: "Inspiration", capacity: { kind: "formula", by: "classLevel", factor: 0, ability: "cha", minimum: 1 }, recovery: [] },
        { key: "rages", label: "Rages", capacity: { kind: "table", by: "classLevel", table: [2, 3], unlimitedFrom: 20 }, recovery: [] },
      ],
      unarmoredMovementByLevel: [0, 10],
    } })]);
    expect((await screen.findAllByRole("columnheader")).slice(3).map(header => header.textContent)).toEqual([
      "Inspiration", "Rages", "Unarmored Movement", "Cantrips", "Prepared Spells", "1st", "2nd", "3rd", "4th", "5th", "6th", "7th", "8th", "9th",
    ]);
    expect(tableRow(1).slice(3, 11)).toEqual(["CHA (minimum 1)", "2", "—", "2", "4", "2", "—", "—"]);
    expect(tableRow(20).slice(3, 6)).toEqual(["CHA (minimum 1)", "Unlimited", "+10 ft."]);
  });

  test("a homebrew class with only a text has no table and no empty parts", async () => {
    renderPage([option(1, "class", "Tinker", { origin: "homebrew", source: "homebrew", sections: [{ text: "Mends things." }] })]);
    expect(await screen.findByText("Mends things.")).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(headings()).toEqual(["Spell list"]);
  });
});

describe("A subclass", () => {
  test("opens with the text of the feature of its own name, whose features join its level, and prints a choice at its level", async () => {
    renderPage([champion, fighter, introduction, critical, survivor]);
    expect(await screen.findByRole("button", { name: "Fighter" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Level 3" })).toHaveTextContent("A Champion focuses on martial prowess.");
    expect(row("Level 3")).toBe("Improved Critical");
    expect(row("Level 7")).toBe("Fighting Style: Choose 1 from Fighting style");
    expect(row("Level 18")).toBe("Survivor");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  test.each([
    ["hidden", { hidden: [introduction.id] }, introduction],
    ["renamed", {}, { ...introduction, name: "Champion's Way" }],
  ])("without its introduction when that feature is %s", async (_, setup, feature) => {
    const subclass = { ...champion, references: [at(3, feature), at(18, survivor)] };
    renderPage([subclass, fighter, feature, critical, survivor], setup);
    await screen.findByRole("button", { name: "Survivor" });
    expect(screen.getByRole("article")).not.toHaveTextContent(/martial prowess|Improved Critical/);
    expect(row("Level 3")).toBe("hidden" in setup ? null : "Champion's Way");
  });

  test("has a table of its own values from its first level", async () => {
    renderPage([{ ...champion, metadata: { subclassEntryLevel: 3, tableColumns: [column("Die Size", level => level < 3 ? "—" : "D6")] } }]);
    await screen.findByRole("table");
    expect(screen.getAllByRole("rowheader")).toHaveLength(18);
    expect(tableRow(3)).toEqual(["3", "D6"]);
  });
});

test("a species prints its type, size and speed, its traits, then the lineages this viewer can see", async () => {
  const black = option(31, "lineage", "Dragonborn (Black)");
  const blue = option(32, "lineage", "Dragonborn (Blue)");
  const dragonborn = option(30, "species", "Dragonborn", {
    metadata: { sizes: ["medium"], speeds: { walk: 30 } },
    sections: [{ title: "Darkvision", text: "You see in the dark." }, { title: "Creature Type", text: "You are a Dragon." }],
    choices: [
      { kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [black, blue] },
      { kind: "skill", key: "skill", label: "Choose skill proficiencies", count: 1, values: skills("Insight", "Stealth") },
    ],
    references: [{ relation: "variant", option: black }, { relation: "variant", option: blue }],
  });
  renderPage([dragonborn, { ...black, parent: dragonborn }, { ...blue, parent: dragonborn }], { hidden: [blue.id] });
  expect(await screen.findByRole("button", { name: "Dragonborn (Black)" })).toBeInTheDocument();
  expect(screen.getAllByRole("term").map(term => term.textContent)).toEqual(["Creature Type", "Size", "Speed"]);
  expect(headings()).toEqual(["Lineages", "Choices"]);
  expect(screen.getByRole("region", { name: "Choices" })).toHaveTextContent("Choose skill proficiencies: Choose 1 of Insight, Stealth");
  expect(screen.getByRole("article")).not.toHaveTextContent("Blue");
});

test("a background prints its rows as stored, links the granted feat and repeats no list", async () => {
  const cleric = option(41, "feat", "Magic Initiate – Cleric");
  renderPage([option(40, "background", "Acolyte", {
    sections: [
      { title: "Ability Scores", text: "Intelligence, Wisdom, Charisma" },
      { title: "Feat", text: "{@option Magic Initiate|XPHB|feat} (Cleric)" },
      { title: "Equipment", text: "Choose A or B: (A) {@item Robe|XPHB}, 8 GP; or (B) 50 GP" },
      { title: "Shelter", text: "You can expect free healing." },
    ],
    choices: [{
      kind: "weightedAbility", key: "ability", label: "Ability score increases", distributions: [[2, 1], [1, 1, 1]],
      values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }],
    }],
    references: [{ relation: "grant", option: cleric }],
  }), cleric]);
  expect(await screen.findByRole("button", { name: "Magic Initiate (Cleric)" })).toBeInTheDocument();
  expect(row("Ability Scores")).toBe("Intelligence, Wisdom, Charisma");
  const equipment = screen.getAllByRole("term").find(term => term.textContent === "Equipment")!.nextElementSibling!;
  expect([...equipment.children].map(line => line.textContent)).toEqual(["Choose A or B:", "(A) Robe, 8 GP; or", "(B) 50 GP"]);
  expect(screen.getByRole("article")).toHaveTextContent("Shelter. You can expect free healing.");
  expect(screen.getByRole("region", { name: "Choices" })).toHaveTextContent("Ability score increases: +2/+1 or +1/+1/+1");
  expect(headings()).not.toContain("See also");
});

test("a feat prints its category, prerequisite and Repeatable, and drops only a choice its text answers", async () => {
  const table = "Choose three tools.\n\n| Tool | Gear |\n| Mason's Tools | Block |\n| Potter's Tools | Jug |\n| Smith's Tools | Nail |\n| Weaver's Tools | Rope |";
  const tools = skills("Mason's Tools", "Potter's Tools", "Smith's Tools", "Weaver's Tools");
  renderPage([option(50, "feat", "Crafter", {
    families: ["O"], prerequisiteText: "Dwarf", metadata: { repeatable: true }, sections: [{ title: "Fast Crafting", text: table }],
    choices: [
      { kind: "proficiency", key: "tools", label: "Choose tool proficiencies", count: 3, values: tools },
      // Two is a number the text does not say.
      { kind: "proficiency", key: "more", label: "More tools", count: 2, values: tools },
    ],
  })]);
  const article = await screen.findByRole("article", { name: "Crafter" });
  expect(article).toHaveTextContent("Origin feat · XPHB · 2024Prerequisite: DwarfRepeatable");
  const choices = within(screen.getByRole("region", { name: "Choices" })).getAllByRole("listitem").map(item => item.textContent);
  expect(choices).toEqual(["More tools: Choose 2 of Mason's Tools, Potter's Tools, Smith's Tools, Weaver's Tools"]);
});

const abilities = (...labels: string[]) => labels.map(label => ({ value: label.slice(0, 3).toLowerCase(), label }));
const casting = { kind: "ability", key: "casting", label: "Spellcasting ability", context: "spellcasting", count: 1, values: abilities("Intelligence", "Wisdom", "Charisma") } as const;
const increase = { kind: "ability", key: "increase", label: "Ability score increase", amount: 1, count: 1, values: abilities("Intelligence", "Wisdom", "Charisma") } as const;
const skill = { kind: "skill", key: "skill", label: "Choose a skill", count: 1, values: skills("Insight", "Stealth") } as const;

test.each([
  ["a saving throw", casting, "You have Advantage on Intelligence, Wisdom, and Charisma saving throws. This trait has no spellcasting ability of its own."],
  ["scores that are kept", increase, "You retain your Intelligence, Wisdom, and Charisma scores. Your speed increases."],
  ["a list to take more from", skill, "Choose two of the following skills: Insight or Stealth."],
])("a choice stays when the text lists its values for %s", async (_, choice, text) => {
  renderPage([option(50, "feat", "Odd Gift", { sections: [{ text }], choices: [choice] })]);
  expect(await screen.findByRole("region", { name: "Choices" })).toHaveTextContent(`${choice.label}: Choose 1 of`);
});

test.each([
  ["the ability to cast with", casting, "Intelligence, Wisdom, or Charisma is your spellcasting ability for these spells."],
  ["the ability of a save DC", casting, "The DC equals 8 + your proficiency bonus + your Intelligence, Wisdom, or Charisma modifier."],
  ["the score to raise", increase, "Increase your Intelligence, Wisdom, or Charisma score by 1, to a maximum of 20."],
  ["the skill to take", skill, "You gain proficiency in Insight or Stealth. You learn two languages."],
])("a choice is not repeated when the text asks for %s", async (_, choice, text) => {
  renderPage([option(50, "feat", "Plain Gift", { sections: [{ text }], choices: [choice] })]);
  await screen.findByRole("article", { name: "Plain Gift" });
  expect(screen.queryByRole("region", { name: "Choices" })).not.toBeInTheDocument();
});

const trained = (key: string, count: number, ...labels: string[]): PcCatalogChoice => /tools|set/i.test(labels[0])
  ? { kind: "proficiency", key, label: `Training ${key}`, count, values: skills(...labels).map(value => ({ ...value, category: "tool" })) }
  : { kind: "skill", key, label: `Training ${key}`, count, values: skills(...labels) };
const lore = ["Arcana", "History", "Nature"];
const gear = ["Mason's Tools", "Potter's Tools", "Smith's Tools"];
const gearTable = (words: string) => `${words}\n\n| Tool | Gear |\n| Mason's Tools | Block |\n| Potter's Tools | Jug |\n| Smith's Tools | Nail |`;
/** The questions the page asks, or none when it has no such part. */
const asked = () => {
  const part = screen.queryByRole("region", { name: "Choices" });
  return part ? within(part).getAllByRole("listitem").map(item => item.textContent) : [];
};

test("a choice stays when its list is printed with another count, whatever another sentence counts", async () => {
  renderPage([option(50, "feat", "Scholar", {
    sections: [
      { title: "Studies", text: "You gain proficiency in one of the following skills: Arcana, History, or Nature." },
      { title: "Charm", text: "You gain proficiency in two of the following skills: Deception, Performance, or Persuasion." },
      { title: "Uses", text: "You can use this feature two times." },
    ],
    choices: [trained("edited", 2, ...lore), trained("printed", 2, "Deception", "Performance", "Persuasion")],
  })]);
  await screen.findByRole("article", { name: "Scholar" });
  expect(asked()).toEqual(["Training edited: Choose 2 of Arcana, History, Nature"]);
});

test.each([
  ["two, where the nearer count is another's", 2, lore, "You learn two languages and gain proficiency in one of the following skills: Arcana, History, or Nature."],
  ["two, where only languages are counted", 2, lore, "You learn two languages and gain proficiency in Arcana, History, or Nature."],
  ["one, where the nearer count is two", 1, lore, "You learn one language and gain proficiency in two of these skills: Arcana, History, or Nature."],
  ["one, where the count follows the list", 1, lore, "Of Arcana, History, or Nature, choose two."],
  ["one, where the next sentence counts", 1, lore, "Your options are Arcana, History, or Nature. Choose two."],
  ["one, where both are given", 1, ["Arcana", "History"], "You gain proficiency in Arcana and History."],
  ["one, where the words before a list count two", 1, lore, "Choose two of the following:\n\n- Arcana, History, or Nature\n- Any language"],
  ["one, where a list's own item has a level", 1, lore, "Choose two of the following:\n\n- At level 3, Arcana, History, or Nature"],
  ["one, where a list's own item has a level and its lead-in only counts", 1, lore, "You gain proficiency in two of the following skills:\n\n- At level 3, Arcana, History, or Nature"],
  ["two, where two is how many there are", 2, ["Arcana", "History"], "Choose one of two skills: Arcana or History."],
  ["three, where three is how many there are", 3, lore, "Choose two of the following three skills: Arcana, History, or Nature."],
  ["two, where the text goes on to other skills", 2, lore, "You gain proficiency in Arcana, History, or Nature, and in two skills of your choice."],
  ["one of a table to take 2 from", 1, gear, gearTable("You gain proficiency with 2 tools of your choice.")],
  ["one, where the text takes one or more", 1, lore, "Choose one or more of the following: Arcana, History, or Nature."],
  ["three, where a value's own name has the number", 3, ["Dice Set", "Dragonchess Set", "Three-Dragon Ante Set"], "You gain proficiency with a dice set, dragonchess set, or Three-Dragon Ante Set."],
  ["two, at a level of that number", 2, lore, "At level 2, you gain proficiency in Arcana, History, or Nature."],
  ["two of a table to take three from", 2, gear, gearTable("Choose three tools. You can use them two times.")],
  ["one of a table to take three from", 1, gear, gearTable("Choose three tools from the table.")],
  ["one of a table that asks nothing", 1, gear, gearTable("You craft faster with the right tools.")],
])("a choice of %s, stays", async (_, count, labels, text) => {
  renderPage([option(50, "feat", "Edited Gift", { sections: [{ text }], choices: [trained("edited", count, ...labels)] })]);
  await screen.findByRole("article", { name: "Edited Gift" });
  expect(asked()).toEqual([`Training edited: Choose ${count} of ${labels.join(", ")}`]);
});

test.each([
  ["a digit", 2, lore, [{ text: "Choose 2 of these skills: Arcana, History, or Nature." }]],
  ["a number word after another's count", 2, lore, [{ text: "You learn one language and gain proficiency in two skills of your choice: Arcana, History, or Nature." }]],
  ["the words after the list", 2, lore, [{ text: "Of Arcana, History, or Nature, choose two." }]],
  ["words that also say how many there are", 1, ["Arcana", "History"], [{ text: "Choose one of two skills: Arcana or History." }]],
  ["the words before a list whose item has a level", 2, lore, [{ text: "You gain proficiency in two of the following skills:\n\n- At level 3, Arcana, History, or Nature" }]],
  ["a digit before a table", 2, gear, [{ text: gearTable("You gain proficiency with 2 tools of your choice.") }]],
  ["the words before a list", 2, lore, [{ text: "Choose two of the following:\n\n- Arcana, History, or Nature" }]],
  ["the sentence before a bare list", 2, lore, [{ text: "Choose two skills. Arcana, History, or Nature." }]],
  ["a table's column heading", 2, gear, [{ text: gearTable("Tools.").replace("| Tool |", "| Choose two tools |") }]],
  ["a sentence naming the table", 2, gear, [
    { title: "Training", text: "You gain proficiency with two different Artisan's Tools of your choice from the Fast Crafting table." },
    { title: "Fast Crafting", text: gearTable("You can craft one piece of gear from the Fast Crafting table. It lasts a day.") },
  ]],
])("a choice is not repeated when its count is in %s", async (_, count, labels, sections) => {
  renderPage([option(50, "feat", "Faithful Gift", { sections, choices: [trained("printed", count, ...labels)] })]);
  await screen.findByRole("article", { name: "Faithful Gift" });
  expect(asked()).toEqual([]);
});

test("a printed sentence answers one of two questions over the same names", async () => {
  const text = "You gain proficiency in one of the following skills: Arcana, History, or Nature.";
  renderPage([option(50, "feat", "Twice Taught", { sections: [{ text }], choices: [trained("more", 2, ...lore), trained("first", 1, ...lore), trained("again", 1, ...lore)] })]);
  await screen.findByRole("article", { name: "Twice Taught" });
  expect(asked()).toEqual(["Training more: Choose 2 of Arcana, History, Nature", "Training again: Choose 1 of Arcana, History, Nature"]);
});

test.each(["first", "last"])("a sentence about a replacement answers only the replacement, asked %s", async place => {
  const text = "If you already have proficiency in Persuasion, choose one of the following skills instead: Arcana, History, or Nature.";
  const replacement: PcCatalogChoice = {
    kind: "proficiency", key: "instead", label: "Replacement", count: 1, substituteFor: "persuasion", values: skills(...lore).map(value => ({ ...value, category: "skill" })),
  };
  const choices = [replacement, trained("plain", 1, ...lore)];
  renderPage([option(50, "feat", "Courtier", { sections: [{ text }], choices: place === "first" ? choices : choices.toReversed() })]);
  await screen.findByRole("article", { name: "Courtier" });
  expect(asked()).toEqual(["Training plain: Choose 1 of Arcana, History, Nature"]);
});

test.each(["classFeature", "lineage", "optionalFeature"] as const)("a %s names its owner as a link, its level and what has no other place", async kind => {
  renderPage([option(60, kind, "Steady Hand", {
    level: 5, parent: fighter, sections: [{ text: "Works with {@option Action Surge|XPHB|classFeature}." }],
    references: [{ relation: "mention", option: surge }, { relation: "mention", option: secondWind }],
  }), fighter, surge, secondWind]);
  expect(await screen.findByRole("button", { name: "Fighter" })).toBeInTheDocument();
  expect(screen.getByRole("article")).toHaveTextContent("Fighter · Level 5 · XPHB");
  const seeAlso = within(screen.getByRole("region", { name: "See also" })).getAllByRole("listitem");
  expect(seeAlso.map(item => item.textContent)).toEqual(["Second Wind Class feature"]);
});

test("a spell list is read only once opened, and is grouped by level", async () => {
  const user = userEvent.setup();
  const wizard = option(1, "class", "Wizard", { metadata: { spellcasting: { ability: "int", progression: "full", preparation: "prepared" } } });
  const catalog = renderPage([wizard], { spellLists: { 1: [102, 104, 103] } });
  const toggle = await screen.findByRole("button", { name: "Spell list" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(catalog.calls.spellSearches).toHaveLength(0);
  await user.click(toggle);
  await waitFor(() => expect(row("Cantrips")).toBe("Fire Bolt"));
  expect(screen.getAllByRole("term").filter(term => term.textContent === "Level 1").at(-1)?.nextElementSibling).toHaveTextContent("Magic MissileShield");
  expect(catalog.calls.spellSearches.every(query => query.listOptionId === 1)).toBe(true);
});

test("a conditional use names the tactic and the required cast in the reader", async () => {
  renderPage([option(50, "classFeature", "Tactics", {
    metadata: {
      groups: [{ id: "style", label: "Style", alternatives: [{ id: "guard", label: "Guard" }, { id: "blade", label: "Blade" }] }],
      uses: [{ key: "defense", name: "Defense", branch: { groupId: "style", alternativeId: "guard" }, steps: [] },
        { key: "haunt", name: "Haunt", onCast: "huntersMark", steps: [] }],
    },
  })]);
  expect(await screen.findByRole("region", { name: "Defense" })).toHaveTextContent("Only with Guard");
  expect(screen.getByRole("region", { name: "Haunt" })).toHaveTextContent("Only when casting Hunter's Mark");
});
