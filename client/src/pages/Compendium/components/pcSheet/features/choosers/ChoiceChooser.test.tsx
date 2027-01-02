import { act, useEffect, useState, useSyncExternalStore } from "react";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcClassId, PcFeatureChoice, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { NERIS_IDS as N, emptyCaster, nerisVoss, reprojectSheet } from "../../testSupport/fixtures.js";
import { renderSheet } from "../../testSupport/renderSheet.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { renderWithProviders, testUser } from "src/test/render.js";
import { PcCatalogAdapterContext, type PcCatalogAdapter, type PcEligibilityDraft } from "../../catalogAdapter.js";
import { catalogOption, createFakeCatalog, spellSummary } from "../../testSupport/catalogFixtures.js";
import { ChoiceFields, choicesFromDrafts, draftsFromChoices, type ChoiceDrafts } from "../ChoiceFields.js";
import { ChoiceChooser, StopSpellPicksContext, type ChoiceChooserProps } from "./ChoiceChooser.js";

beforeEach(installLayoutApis);

type Spy = { drafts: ChoiceDrafts };

/** One chooser with its draft kept the way a form keeps it; `spy.drafts` is what the form would save from. */
function Harness({ definition, answers = [], report, ...rest }: { definition: PcCatalogChoice; answers?: PcFeatureChoice[]; report: (drafts: ChoiceDrafts) => void } & Partial<ChoiceChooserProps>) {
  const [drafts, setDrafts] = useState<ChoiceDrafts>(() => draftsFromChoices([definition], answers));
  useEffect(() => report(drafts));
  return (
    <ChoiceChooser
      {...rest}
      definition={definition}
      draft={drafts[definition.key] ?? { picks: [] }}
      onChange={draft => setDrafts({ ...drafts, [definition.key]: draft })}
    />
  );
}

function renderChooser(definition: PcCatalogChoice, props: Partial<ChoiceChooserProps> & { answers?: PcFeatureChoice[]; catalog?: Parameters<typeof createFakeCatalog>[0] } = {}) {
  const spy: Spy = { drafts: {} };
  const { catalog: options, ...rest } = props;
  const catalog = createFakeCatalog(options);
  renderWithProviders(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><Harness definition={definition} report={drafts => { spy.drafts = drafts; }} {...rest} /></PcCatalogAdapterContext.Provider>,
    { user: testUser() },
  );
  return { spy, calls: catalog.calls, saved: (original: PcFeatureChoice[] = []) => choicesFromDrafts([definition], spy.drafts, original) };
}

test.each([
  ["Hunter", "XPHB", true], ["Demon Hunter", "XPHB", true], ["Ranger", "XPHB", false], ["Hunter", "TCE", false],
] as const)("%s choosing a %s companion keeps its form answer and sees when family decides", (name, source, family) => {
  const classId = "owner" as PcClassId;
  const origin = { name, catalogId: 71, choices: [], applied: name === "Hunter" ? [] : [`effect.ranger=${name}`] };
  const build: PcBuild = { ...emptyCaster.build, classes: [{ id: classId, level: 3, hitDie: 10, origin }] };
  const options = name === "Hunter" ? [catalogOption({ id: 71, kind: "class", name, source: "WoW", origin: "imported" })] : [];
  const owner = catalogOption({ id: 72, name: "Primal Companion", kind: "subclassFeature", source, origin: "imported" });
  const key = "branch.primal-companion";
  const answers = [{ key, selections: [{ key: "beast-of-the-land", label: "Land" }] }];
  const { saved } = renderChooser({ key, kind: "proficiency", label: "Form", count: 1,
    values: [{ value: "beast-of-the-land", label: "Land" }, { value: "beast-of-the-sky", label: "Sky" }] },
    { classId, build, owner, answers, catalog: { options } });
  expect(!!screen.queryByText(/pet family.*form.*summon/i)).toBe(family);
  expect(tile("Land")).toHaveAttribute("aria-pressed", "true");
  expect(saved(answers).choices).toEqual(answers);
});

const background: PcCatalogChoice = {
  kind: "weightedAbility", key: "abilities", label: "Ability score increases",
  values: [{ value: "int", label: "Intelligence" }, { value: "wis", label: "Wisdom" }, { value: "cha", label: "Charisma" }],
  distributions: [[2, 1], [1, 1, 1]],
};
const tile = (name: RegExp | string) => screen.getByRole("button", { name });

describe("the ability chooser", () => {
  test("the first press places +2 and the next +1; the saved answer is what the two selects used to give", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(background);
    expect(screen.getByText("Place +2")).toBeInTheDocument();
    await user.click(tile(/^Intelligence/));
    expect(tile("Intelligence, +2")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("Place +1")).toBeInTheDocument();
    await user.click(tile(/^Wisdom/));
    expect(tile("Wisdom, +1")).toHaveAttribute("aria-pressed", "true");
    expect(saved().choices).toEqual([{
      key: "abilities", distribution: [2, 1],
      selections: [{ key: "int", label: "Intelligence", weight: 2 }, { key: "wis", label: "Wisdom", weight: 1 }],
    }]);
  });

  test("with two of three abilities at the maximum every distribution can be placed, without a score above 20", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser({ ...background, ceiling: 20 }, { scores: { int: 20, wis: 20, cha: 14 } });
    // Charisma has room for the +2, so the others cannot waste it.
    expect(tile(/^Intelligence/)).toHaveAttribute("aria-disabled", "true");
    await user.click(tile(/^Charisma/));
    await user.click(tile(/^Wisdom/));
    expect(tile("Wisdom, +1, score 20 becomes 20")).toHaveAttribute("aria-pressed", "true");
    expect(saved().choices[0].selections.map(({ key, weight }) => [key, weight])).toEqual([["cha", 2], ["wis", 1]]);
    await user.click(tile("+1 / +1 / +1"));
    expect(tile("Intelligence, +1, score 20 becomes 20")).toHaveAttribute("aria-pressed", "true");
    expect(tile("Charisma, +1, score 14 becomes 15")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(/21/)).toBeNull();
  });

  test("an ability at the maximum stays unavailable while another has room", () => {
    renderChooser({ ...background, ceiling: 20 }, { scores: { int: 20, wis: 14, cha: 14 } });
    expect(tile(/^Intelligence/)).toHaveAttribute("aria-disabled", "true");
    expect(tile(/^Wisdom/)).not.toHaveAttribute("aria-disabled");
  });

  test("pressing a placed tile takes its weight back, and the next press places that weight again", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(background);
    await user.click(tile(/^Intelligence/));
    await user.click(tile(/^Wisdom/));
    await user.click(tile("Intelligence, +2"));
    expect(tile("Intelligence")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByText("Place +2")).toBeInTheDocument();
    await user.click(tile(/^Charisma/));
    expect(saved().choices[0].selections).toEqual([
      { key: "cha", label: "Charisma", weight: 2 }, { key: "wis", label: "Wisdom", weight: 1 },
    ]);
  });

  test("with every weight placed, pressing another offered ability moves the latest weight there, and the line says so", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(background);
    await user.click(tile(/^Intelligence/));
    await user.click(tile(/^Wisdom/));
    expect(screen.getByText("Intelligence +2, Wisdom +1. Press another ability to move +1")).toBeInTheDocument();
    await user.click(tile(/^Charisma/));
    expect(tile("Wisdom")).toHaveAttribute("aria-pressed", "false");
    expect(tile("Charisma, +1")).toHaveAttribute("aria-pressed", "true");
    expect(tile("Intelligence, +2")).toHaveAttribute("aria-pressed", "true");
    expect(saved().choices[0].selections).toEqual([{ key: "int", label: "Intelligence", weight: 2 }, { key: "cha", label: "Charisma", weight: 1 }]);
    // The weight placed last moves again: Charisma's +1 goes back to Wisdom.
    await user.click(tile(/^Wisdom/));
    expect(tile("Wisdom, +1")).toHaveAttribute("aria-pressed", "true");
    expect(tile("Charisma")).toHaveAttribute("aria-pressed", "false");
  });

  test("an ability the choice does not list shows as unavailable and cannot be pressed", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(background);
    const strength = tile(/^Strength/);
    expect(strength).toHaveAttribute("aria-disabled", "true");
    expect(strength).toHaveAccessibleDescription("Not offered by this choice");
    await user.click(strength);
    expect(strength).toHaveAttribute("aria-pressed", "false");
    expect(saved().choices).toEqual([]);
  });

  test("anyAbility offers all six", async () => {
    const user = userEvent.setup();
    renderChooser(background, { anyAbility: true });
    const strength = tile(/^Strength/);
    expect(strength).not.toHaveAttribute("aria-disabled");
    await user.click(strength);
    expect(tile("Strength, +2")).toHaveAttribute("aria-pressed", "true");
  });

  test("+1 / +1 / +1 over exactly three abilities places all three when it is chosen", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(background);
    await user.click(screen.getByRole("button", { name: "+1 / +1 / +1" }));
    for (const name of ["Intelligence, +1", "Wisdom, +1", "Charisma, +1"]) expect(tile(name)).toHaveAttribute("aria-pressed", "true");
    expect(saved().choices[0]).toMatchObject({ distribution: [1, 1, 1] });
    expect(saved().choices[0].selections.map(pick => pick.key)).toEqual(["int", "wis", "cha"]);
  });

  test("with the scores, each tile says what its ability becomes", async () => {
    const user = userEvent.setup();
    renderChooser(background, { scores: { int: 10, wis: 14, cha: 8 } });
    await user.click(tile(/^Intelligence/));
    expect(tile(/^Intelligence/)).toHaveAccessibleName(/score 10 becomes 12/);
    expect(tile(/^Wisdom/)).toHaveAccessibleName(/score 14/);
  });

  test("a choice of abilities without weights takes its count and switches at one", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser({
      kind: "ability", key: "pick", label: "Ability", count: 1, amount: 1,
      values: [{ value: "str", label: "Strength" }, { value: "dex", label: "Dexterity" }],
    });
    await user.click(tile(/^Strength/));
    await user.click(tile(/^Dexterity/));
    expect(tile(/^Strength/)).toHaveAttribute("aria-pressed", "false");
    expect(saved().choices).toEqual([{ key: "pick", selections: [{ key: "dex", label: "Dexterity" }] }]);
  });
});

describe("the chip chooser", () => {
  const skills: PcCatalogChoice = {
    kind: "skill", key: "skills", label: "Choose skill proficiencies", count: 2,
    values: [{ value: "acrobatics", label: "Acrobatics" }, { value: "stealth", label: "Stealth" }, { value: "arcana", label: "Arcana" }],
  };

  test("chips name their ability, count the picks and turn the rest off once the count is reached", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(skills);
    expect(screen.getByText("0 of 2 chosen")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Stealth · DEX" }));
    await user.click(screen.getByRole("button", { name: "Arcana · INT" }));
    expect(screen.getByText("2 of 2 chosen")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Acrobatics · DEX" })).toBeDisabled();
    // A chosen chip is pressed again to let it go.
    await user.click(screen.getByRole("button", { name: "Stealth · DEX" }));
    expect(screen.getByRole("button", { name: "Acrobatics · DEX" })).toBeEnabled();
    expect(saved().choices).toEqual([{ key: "skills", selections: [{ key: "arcana", label: "Arcana" }] }]);
  });

  test("with one to choose, pressing another switches", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser({ ...skills, count: 1 } as PcCatalogChoice);
    await user.click(screen.getByRole("button", { name: /^Stealth/ }));
    await user.click(screen.getByRole("button", { name: /^Arcana/ }));
    expect(screen.getByRole("button", { name: /^Stealth/ })).toHaveAttribute("aria-pressed", "false");
    expect(saved().choices).toEqual([{ key: "skills", selections: [{ key: "arcana", label: "Arcana" }] }]);
  });

  test("a long list can be filtered by name", async () => {
    const user = userEvent.setup();
    const values = Array.from({ length: 30 }, (_, index) => ({ value: `v${index}`, label: index === 7 ? "Lute" : `Value ${index}` }));
    renderChooser({ kind: "proficiency", key: "tool", label: "Tool", count: 1, values });
    await user.type(screen.getByRole("searchbox", { name: "Filter proficiencies by name" }), "lute");
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });
});

describe("the spell chooser", () => {
  const level1 = Array.from({ length: 18 }, (_, index) =>
    spellSummary(200 + index, `Spell ${String(index).padStart(2, "0")}`, 1, ["Cleric"], index % 2 === 0 ? { school: "evocation" } : { school: "abjuration", ritual: true }));
  const cantrips = [spellSummary(300, "Guidance", 0, ["Cleric"], { school: "divination", concentration: true })];
  const initiate: PcCatalogChoice = { kind: "spell", key: "spell", label: "Choose spells", count: 2, filter: { classes: ["Cleric"] } };

  test("same-name printings stay distinct through filters, preview, selection and removal without relabelling saved choices", async () => {
    const user = userEvent.setup();
    const first = spellSummary(304, "Guidance", 0, ["Cleric"], { source: "PHB", origin: "imported", school: "divination", concentration: false });
    const second = { ...first, id: 305, source: "XPHB", concentration: true };
    const { saved } = renderChooser(initiate, { catalog: { spells: [first, second, { ...first, id: 306, source: "TCE", name: "Legacy" }] } });
    const current = "Guidance (2024 PHB)";
    const legacy = "Guidance (2014 PHB)";
    expect((await screen.findAllByRole("checkbox")).map(row => row.getAttribute("aria-label"))).toEqual([current, legacy, "Legacy"]);
    await user.click(screen.getByRole("button", { name: legacy }));
    await user.click(screen.getByRole("button", { name: "Choose " + legacy }));
    expect(screen.getByRole("button", { name: "Remove " + legacy })).toHaveTextContent(legacy);
    await user.click(within(screen.getByRole("group", { name: "Show only" })).getByRole("button", { name: "Concentration" }));
    expect(screen.getByRole("checkbox", { name: current })).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: current })).toHaveAccessibleDescription(/Other printing selected/);
    expect(saved().choices[0].selections).toMatchObject([{ label: "Guidance", spellId: 304 }]);
    await user.click(screen.getByRole("button", { name: "Remove " + legacy }));
    expect(screen.queryByRole("checkbox", { name: legacy })).toBeNull();
    await user.click(screen.getByRole("checkbox", { name: current }));
    expect(screen.getByRole("checkbox", { name: current })).toBeChecked();
    expect(saved().choices[0].selections).toMatchObject([{ label: "Guidance", spellId: 305 }]);
  });

  test("every match is listed without typing, grouped by level, with its facts", async () => {
    renderChooser(initiate, { catalog: { spells: [...level1, ...cantrips] } });
    expect(await screen.findAllByRole("checkbox")).toHaveLength(19);
    expect(screen.getByRole("heading", { name: "Cantrips" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Level 1" })).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Guidance" })).toHaveAccessibleDescription(/Divination.*Concentration/);
  });

  test("one level is grouped by school, and the school and Ritual chips narrow the list", async () => {
    const user = userEvent.setup();
    renderChooser(initiate, { catalog: { spells: level1 } });
    expect(await screen.findByRole("heading", { name: "Abjuration" })).toBeInTheDocument();
    await user.click(within(screen.getByRole("group", { name: "School" })).getByRole("button", { name: "Evocation" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(9);
    await user.click(within(screen.getByRole("group", { name: "Show only" })).getByRole("button", { name: "Ritual" }));
    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
  });

  test("a row opens in place to the spell's text without choosing it, one at a time", async () => {
    const user = userEvent.setup();
    renderChooser(initiate, { catalog: { spells: level1 } });
    await user.click(await screen.findByRole("button", { name: "Spell 00" }));
    expect(await screen.findByText("Spell 00: the catalog's rules text.")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Spell 00" })).not.toBeChecked();
    await user.click(screen.getByRole("button", { name: "Spell 01" }));
    expect(await screen.findByText("Spell 01: the catalog's rules text.")).toBeInTheDocument();
    expect(screen.queryByText("Spell 00: the catalog's rules text.")).not.toBeInTheDocument();
  });

  test("choosing two fills the count, turns the rest off and shows the chosen as removable chips", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(initiate, { catalog: { spells: level1 } });
    await user.click(await screen.findByRole("checkbox", { name: "Spell 03" }));
    await user.click(screen.getByRole("checkbox", { name: "Spell 04" }));
    expect(screen.getByText("2 of 2 chosen")).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Spell 05" })).toBeDisabled();
    expect(saved().choices[0].selections.map(pick => pick.label)).toEqual(["Spell 03", "Spell 04"]);
    // Reading stays possible on a full list; the open row's Choose is off.
    await user.click(screen.getByRole("button", { name: "Spell 05" }));
    expect(screen.getByRole("button", { name: "Choose Spell 05" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Remove Spell 03" }));
    expect(screen.getByRole("checkbox", { name: "Spell 05" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Choose Spell 05" })).toBeEnabled();
  });

  test("a failed list shows the error with Retry and not also an empty-list line", async () => {
    const catalog = createFakeCatalog();
    const adapter = { ...catalog.adapter, useSpellSearch: () => ({ data: undefined, status: "error" as const, error: "down", retry: () => {} }) };
    renderWithProviders(
      <PcCatalogAdapterContext.Provider value={adapter}><Harness definition={initiate} report={() => {}} /></PcCatalogAdapterContext.Provider>,
      { user: testUser() },
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText("No spells match.")).not.toBeInTheDocument();
  });

  test("a pick the character already holds stays listed, whatever the filter says, and goes back as stored", async () => {
    const user = userEvent.setup();
    const held: PcFeatureChoice[] = [{ key: "spell", selections: [{ key: "server-key-9", label: "Spell 02", spellId: 202, acquired: undefined } as PcFeatureChoice["selections"][number]] }];
    const { saved } = renderChooser(initiate, { catalog: { spells: level1 }, answers: held });
    expect(await screen.findByRole("checkbox", { name: "Spell 02" })).toBeChecked();
    await user.type(screen.getByRole("searchbox", { name: "Filter spells by name" }), "spell 09");
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    await user.click(screen.getByRole("checkbox", { name: "Spell 09" }));
    expect(saved(held).choices[0].selections[0]).toBe(held[0].selections[0]);
    expect(saved(held).choices[0].selections).toHaveLength(2);
  });

  test("spells the character holds are not offered again", async () => {
    renderChooser(initiate, { catalog: { spells: level1 }, heldSpells: [200] });
    expect(await screen.findAllByRole("checkbox")).toHaveLength(17);
    expect(screen.queryByRole("checkbox", { name: "Spell 00" })).not.toBeInTheDocument();
  });
});

describe("the feat chooser", () => {
  test("lists the matching feats and opens one to its text without choosing it", async () => {
    const user = userEvent.setup();
    renderChooser({ kind: "feat", key: "feat", label: "Choose a feat", count: 1, filter: { families: ["O"] } });
    expect(await screen.findByRole("checkbox", { name: "Magic Initiate (Druid)" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Magic Initiate (Cleric)" }));
    const article = await screen.findByRole("article", { name: "Magic Initiate (Cleric)" });
    expect(within(article).getByText(/two cantrips and one level 1 spell/)).toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: "Magic Initiate (Cleric)" })).not.toBeChecked();
  });

  test("a choice of any feat lists the Epic Boons before the other families", async () => {
    const feat = (id: number, name: string, family: string) =>
      catalogOption({ id, kind: "feat", name, source: "XPHB", origin: "imported", edition: "2024", families: [family], sections: [{ text: name }] });
    renderChooser({ kind: "feat", key: "boon", label: "Epic Boon or another feat", count: 1, filter: { families: [] } },
      { catalog: { options: [feat(971, "Alert", "O"), feat(972, "Athlete", "G"), feat(973, "Boon of Fortitude", "EB")] } });
    expect((await screen.findAllByRole("checkbox")).map(box => box.getAttribute("aria-label"))).toEqual(["Boon of Fortitude", "Athlete", "Alert"]);
  });

  test("a feat choice with one family and one source asks for that family and source, so every match is listed without a pager", async () => {
    const generals = Array.from({ length: 120 }, (_, index) =>
      catalogOption({ id: 900 + index, kind: "feat", name: `General ${String(index).padStart(3, "0")}`, source: index < 30 ? "XPHB" : "PHB", origin: "imported", edition: "2024", families: ["G"], sections: [{ text: "x" }] }));
    const { calls } = renderChooser({ kind: "feat", key: "feat", label: "Choose a feat", count: 1, filter: { families: ["G"], sources: ["XPHB"] } }, { catalog: { options: generals } });
    expect(await screen.findAllByRole("checkbox")).toHaveLength(30);
    expect(calls.searches.at(-1)).toMatchObject({ kind: "feat", family: "G", source: "XPHB" });
    expect(screen.queryByRole("navigation", { name: "Choose a feat pages" })).not.toBeInTheDocument();
  });

  test("pressing two of three family chips narrows the list to those two (p4b-R6)", async () => {
    const user = userEvent.setup();
    const optional = (id: number, name: string, family: string) =>
      catalogOption({ id, kind: "optionalFeature", name, source: "XPHB", origin: "imported", edition: "2024", families: [family], sections: [{ text: name }] });
    renderChooser(
      { kind: "optionalFeature", key: "options", label: "Choose an option", count: 1, filter: { families: ["EI", "FS", "MV"] } },
      { catalog: { options: [optional(951, "Agonizing Blast", "EI"), optional(952, "Archery", "FS"), optional(953, "Ambush", "MV")] } },
    );
    expect(await screen.findAllByRole("checkbox")).toHaveLength(3);
    const families = within(screen.getByRole("group", { name: "Option family" }));
    await user.click(families.getByRole("button", { name: "Eldritch invocation" }));
    await user.click(families.getByRole("button", { name: "Fighting style" }));
    expect(screen.getAllByRole("checkbox").map(box => box.getAttribute("aria-label"))).toEqual(["Agonizing Blast", "Archery"]);
  });

  test("a GM is not offered a feat hidden from players, which a character's save would refuse (P5-U6)", async () => {
    const feat = (id: number, name: string, hidden: boolean) => catalogOption({
      id, kind: "feat", name, source: "homebrew", origin: "homebrew", families: ["O"], sections: [{ text: name }], placement: { campaignId: 1, hidden },
    });
    renderChooser({ kind: "feat", key: "feat", label: "Choose a feat", count: 1, filter: { families: ["O"] } },
      { catalog: { gm: true, options: [feat(961, "Open Gift", false), feat(962, "Sealed Gift", true)] } });
    expect(await screen.findByRole("checkbox", { name: "Open Gift" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Sealed Gift" })).not.toBeInTheDocument();
  });

  test("the row's Choose and Remove button inside the open row answers the choice", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser({ kind: "feat", key: "feat", label: "Choose a feat", count: 1, filter: { families: ["O"] } });
    await user.click(await screen.findByRole("button", { name: "Magic Initiate (Cleric)" }));
    await user.click(screen.getByRole("button", { name: "Choose Magic Initiate (Cleric)" }));
    expect(screen.getByRole("checkbox", { name: "Magic Initiate (Cleric)" })).toBeChecked();
    expect(saved().choices[0].selections.map(pick => pick.label)).toEqual(["Magic Initiate (Cleric)"]);
    await user.click(screen.getByRole("button", { name: "Remove Magic Initiate (Cleric) from your choices" }));
    expect(screen.getByRole("checkbox", { name: "Magic Initiate (Cleric)" })).not.toBeChecked();
  });
});

// 05-R4/R5: a Way of the Four Elements free discipline is the live ED family, less what the tradition grants outright
// (Elemental Attunement). A discipline added later (homebrew) is offered; one hidden from players and another family are not.
describe("a free discipline leaves out the granted one and keeps the rest of the family", () => {
  type Patch = { source?: string; family?: string; hidden?: boolean; origin?: "imported" | "homebrew" };
  const discipline = (id: number, name: string, { source = "PHB", family = "ED", hidden = false, origin = "imported" }: Patch = {}) => catalogOption({
    id, kind: "optionalFeature", name, source, origin, families: [family], sections: [{ text: name }], placement: { campaignId: 1, hidden },
  });
  const attunement = discipline(781, "Elemental Attunement");
  const options = [attunement, discipline(782, "Fangs of the Fire Snake"), discipline(783, "Water Whip"),
    discipline(784, "Mist Stance", { source: "homebrew", origin: "homebrew" }), discipline(785, "Gong of the Summit", { hidden: true }),
    discipline(786, "Parry", { family: "MV:B" })];
  const tradition = { references: [{ relation: "grant" as const, option: { id: 781, kind: "optionalFeature" as const, name: "Elemental Attunement", source: "PHB", origin: "imported" as const, families: ["ED"] }, level: 3 }] };
  const pickAt = (level: number): PcCatalogChoice =>
    ({ kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Elemental Disciplines", count: 1, filter: { families: ["ED"] }, level });
  const offered = () => screen.getAllByRole("checkbox").map(box => box.getAttribute("aria-label")).sort();

  test.each([3, 6])("at level %i it offers the later homebrew discipline, never Attunement, a hidden one or a maneuver, and saves the pick", async level => {
    const user = userEvent.setup();
    const { saved } = renderChooser(pickAt(level), { owner: tradition, catalog: { gm: true, options } });
    expect(await screen.findByRole("checkbox", { name: "Mist Stance" })).toBeInTheDocument();
    expect(offered()).toEqual(["Fangs of the Fire Snake", "Mist Stance", "Water Whip"]);
    await user.click(screen.getByRole("checkbox", { name: "Mist Stance" }));
    expect(saved().choices).toEqual([{ key: `optionalfeatureProgression-1-${level}`, selections: [{ key: "new-784", label: "Mist Stance", catalogId: 784 }] }]);
  });

  test("with Elemental Attunement the only discipline nothing is offered and the pick stays open", async () => {
    const { saved } = renderChooser(pickAt(6), { owner: tradition, catalog: { gm: true, options: [attunement] } });
    expect(await screen.findByText("No options match.")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    expect(saved().choices).toEqual([]);
  });

  test("without the owner (no grant to leave out) Attunement is offered like any discipline", async () => {
    renderChooser(pickAt(3), { catalog: { gm: true, options } });
    expect(await screen.findByRole("checkbox", { name: "Elemental Attunement" })).toBeInTheDocument();
  });

  test("a held pick stays chosen after a reload", async () => {
    renderChooser(pickAt(6), { owner: tradition, catalog: { gm: true, options },
      answers: [{ key: "optionalfeatureProgression-1-6", selections: [{ key: "pick-1", label: "Water Whip", catalogId: 783 }] }] });
    expect(await screen.findByRole("checkbox", { name: "Water Whip" })).toBeChecked();
  });
});

// 05-R1, owner decision on 05-Q1: the XPHB Battle Master's Maneuvers is the whole MV:B family at every level, the first
// included, whatever printing or book a maneuver comes from. Another family and a maneuver hidden from players are not offered.
describe("a Battle Master's Maneuvers offers the whole visible family", () => {
  const maneuver = (id: number, name: string, source: string, family = "MV:B", hidden = false) => catalogOption({
    id, kind: "optionalFeature", name, source, origin: "imported", families: [family], sections: [{ text: name }], placement: { campaignId: 1, hidden },
  });
  const options = [maneuver(971, "Parry", "XPHB"), maneuver(972, "Brace", "TCE"), maneuver(973, "Parry", "PHB"),
    maneuver(974, "Quick Toss", "TCE", "MV:B", true), maneuver(975, "Banishing Arrow", "XGE", "AS")];

  test.each([[3, 3], [7, 2]])("at level %i it offers Brace (TCE) and both Parry printings, not the hidden maneuver or an arcane shot", async (level, count) => {
    renderChooser({ kind: "optionalFeature", key: `optionalfeatureProgression-1-${level}`, label: "Maneuvers", count, filter: { families: ["MV:B"] }, level },
      { catalog: { gm: true, options } });
    expect(await screen.findByRole("checkbox", { name: "Brace" })).toBeInTheDocument();
    expect(screen.getAllByRole("checkbox").map(box => box.getAttribute("aria-label")).sort()).toEqual(["Brace", "Parry", "Parry"]);
  });
});

test("Kensei can designate an already proficient weapon as a Kensei type (XGE p34)", async () => {
  const user = userEvent.setup();
  const { saved } = renderChooser({
    kind: "proficiency", key: "kensei-ranged", label: "Ranged Kensei weapon", count: 1,
    values: [{ category: "weapon", value: "weapon:hand-crossbow", label: "Hand Crossbow" }],
  }, {
    held: { skills: new Set(), proficiencies: new Set(["hand crossbow"]) },
    owner: { references: [], metadata: { monkRule: "kenseiWeapons" } },
  });
  await user.click(tile("Hand Crossbow"));
  expect(saved().choices).toEqual([{ key: "kensei-ranged", selections: [{ key: "weapon:hand-crossbow", label: "Hand Crossbow" }] }]);
});

describe("a training substitute (15, policy 1)", () => {
  const substitute: PcCatalogChoice = {
    kind: "proficiency", key: "tool-instead", label: "Instead of Smith's Tools", count: 1, substituteFor: "tool-smith-s-tools",
    values: [
      { category: "tool", value: "tool:tinker-s-tools", label: "Tinker's Tools", eligibility: "untrained" },
      { category: "tool", value: "tool:potter-s-tools", label: "Potter's Tools", eligibility: "untrained" },
    ],
  };
  const holding = { ...emptyCaster.build, training: { armor: [], weapons: [], tools: ["Tinker's Tools"], languages: [] } };

  test("a value the character is already trained in is marked and cannot be taken; an untrained one can", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(substitute, { build: holding });
    const held = screen.getByRole("button", { name: /Tinker's Tools/ });
    expect(held).toBeDisabled();
    expect(held).toHaveTextContent("Already proficient");
    await user.click(screen.getByRole("button", { name: /Potter's Tools/ }));
    expect(saved().choices).toEqual([{ key: "tool-instead", selections: [{ key: "tool:potter-s-tools", label: "Potter's Tools" }] }]);
  });

  test("without the build every typed value is offered", () => {
    renderChooser(substitute);
    expect(screen.getByRole("button", { name: /Tinker's Tools/ })).toBeEnabled();
  });
});

describe("editing a saved substitute and other mixed choices (Q62)", () => {
  const substitute: PcCatalogChoice = {
    kind: "proficiency", key: "tool-instead", label: "Instead of Smith's Tools", count: 1, substituteFor: "tool-smith-s-tools",
    values: [
      { category: "tool", value: "tool:tinker-s-tools", label: "Tinker's Tools", eligibility: "untrained" },
      { category: "tool", value: "tool:potter-s-tools", label: "Potter's Tools", eligibility: "untrained" },
      { category: "tool", value: "tool:glassblower-s-tools", label: "Glassblower's Tools", eligibility: "untrained" },
    ],
  };
  const holding = { ...emptyCaster.build, training: { armor: [], weapons: [], tools: ["Tinker's Tools", "Glassblower's Tools"], languages: [] } };

  test("the saved pick stays pressable and every other held value is still refused", async () => {
    const user = userEvent.setup();
    const answers = [{ key: "tool-instead", selections: [{ key: "tool:tinker-s-tools", label: "Tinker's Tools" }] }];
    renderChooser(substitute, { build: holding, answers, saved: answers[0].selections });
    expect(screen.getByRole("button", { name: /Tinker's Tools/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /Tinker's Tools/ })).not.toHaveTextContent("Already proficient");
    expect(screen.getByRole("button", { name: /Glassblower's Tools/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Potter's Tools/ })).toBeEnabled();
    // Cleared and taken again, the saved pick is still its own, not a held value.
    await user.click(screen.getByRole("button", { name: /Tinker's Tools/ }));
    expect(screen.getByRole("button", { name: /Tinker's Tools/ })).toBeEnabled();
  });

  test("Skilled's mixed skill and tool values save each with its own key, up to the count", async () => {
    const user = userEvent.setup();
    const skilled: PcCatalogChoice = {
      kind: "proficiency", key: "skilled", label: "Choose proficiencies", count: 3,
      values: [
        { category: "skill", value: "skill:arcana", label: "Arcana" }, { category: "skill", value: "skill:stealth", label: "Stealth" },
        { category: "tool", value: "tool:thieves-tools", label: "Thieves' Tools" }, { category: "tool", value: "tool:lute", label: "Lute" },
      ],
    };
    const { saved } = renderChooser(skilled, { held: { skills: new Set(["arcana"]), proficiencies: new Set(["lute"]) } });
    expect(screen.getByRole("button", { name: /Lute/ })).toBeDisabled();
    // A held skill is refused in the same mixed list, and a held tool is not mistaken for one.
    expect(screen.getByRole("button", { name: /Arcana/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Thieves' Tools/ })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: /Stealth/ }));
    await user.click(screen.getByRole("button", { name: /Thieves' Tools/ }));
    expect(saved().choices[0].selections.map(pick => pick.key)).toEqual(["skill:stealth", "tool:thieves-tools"]);
  });

  test("two resistances of a defense choice save as two picks", async () => {
    const user = userEvent.setup();
    const resist: PcCatalogChoice = {
      kind: "proficiency", key: "resist-1", label: "Resistances", count: 2,
      values: [{ category: "resistances", value: "resistances:fire", label: "Fire" }, { category: "resistances", value: "resistances:cold", label: "Cold" }, { category: "resistances", value: "resistances:acid", label: "Acid" }],
    };
    const { saved } = renderChooser(resist);
    await user.click(screen.getByRole("button", { name: /Fire/ }));
    await user.click(screen.getByRole("button", { name: /Acid/ }));
    expect(saved().choices[0].selections.map(pick => pick.key)).toEqual(["resistances:fire", "resistances:acid"]);
  });

  test("a typed training answer saves one selection per real, distinct value under its own key, and a note stays one (09-R1, R2)", () => {
    const typed: PcCatalogChoice = { kind: "manual", key: "instruments", label: "Instruments", text: "Two.", training: { kind: "tool", count: 2 } };
    // Each value has its own stable key: the server refuses a repeated selection key, as the old shared "manual" key was.
    const drafts: ChoiceDrafts = { instruments: { picks: [], text: " Drum \n\nHorn\nDrum\nViol", dirty: true } };
    expect(choicesFromDrafts([typed], drafts).choices).toEqual([{ key: "instruments", selections: [{ key: "drum", label: "Drum" }, { key: "horn", label: "Horn" }] }]);
    // The quota counts real, distinct values: a repeat in another case does not use up a place.
    const repeated: ChoiceDrafts = { instruments: { picks: [], text: "Horn\nhorn\nViol", dirty: true } };
    expect(choicesFromDrafts([typed], repeated).choices).toEqual([{ key: "instruments", selections: [{ key: "horn", label: "Horn" }, { key: "viol", label: "Viol" }] }]);
    const note: PcCatalogChoice = { kind: "manual", key: "notes", label: "Notes", text: "A note." };
    expect(choicesFromDrafts([note], { notes: { picks: [], text: "one\ntwo", dirty: true } }).choices).toEqual([{ key: "notes", selections: [{ key: "manual", label: "one\ntwo" }] }]);
    expect(draftsFromChoices([typed], [{ key: "instruments", selections: [{ key: "drum", label: "Drum" }, { key: "horn", label: "Horn" }] }]).instruments.text).toBe("Drum\nHorn");
  });

  test("a typed answer that is no value of its destination is an error, not a silent drop", () => {
    const typed: PcCatalogChoice = { kind: "manual", key: "skills", label: "Skills", text: "Two.", training: { kind: "skill", count: 2 } };
    const result = choicesFromDrafts([typed], { skills: { picks: [], text: "Stealth\nUnderwater basket", dirty: true } });
    expect(result.errors.skills).toBe("Type a skill's name.");
    expect(result.choices).toEqual([]);
    expect(choicesFromDrafts([typed], { skills: { picks: [], text: "Stealth\nstealth\nArcana", dirty: true } }).choices)
      .toEqual([{ key: "skills", selections: [{ key: "stealth", label: "Stealth" }, { key: "arcana", label: "Arcana" }] }]);
  });
});

// 09-R5: a value that raises a skill or tool to Expertise is held only when the Expertise is, not the training it raises.
describe("a value that grants Expertise (09-R5)", () => {
  const arcana = { value: "skill:arcana", label: "Arcana", category: "skill" as const, rank: "expertise" as const };
  const history = { value: "skill:history", label: "History", category: "skill" as const, rank: "expertise" as const };
  const blessing: PcCatalogChoice = { kind: "skill", key: "blessing", label: "Blessings of Knowledge", count: 1, values: [arcana, history] };
  const trained = { ...emptyCaster.build, skills: { arcana: { rank: "proficient" as const } } };
  const heldSkills = { skills: new Set(["arcana"]), proficiencies: new Set<string>() };

  test("a trained skill stays pickable and is raised to Expertise; one already at Expertise is held", async () => {
    const user = userEvent.setup();
    const { saved } = renderChooser(blessing, { held: heldSkills, build: trained });
    expect(screen.getByRole("button", { name: /^Arcana/ })).toBeEnabled();
    expect(screen.getByRole("button", { name: /^Arcana/ })).not.toHaveTextContent(/Already/);
    await user.click(screen.getByRole("button", { name: /^Arcana/ }));
    expect(saved().choices[0].selections.map(pick => pick.key)).toEqual(["skill:arcana"]);
  });

  test("a skill the character already holds at Expertise is disabled, unless it is the answer being edited", () => {
    const expert = { ...emptyCaster.build, skills: { arcana: { rank: "expertise" as const } } };
    renderChooser(blessing, { held: heldSkills, build: expert });
    expect(screen.getByRole("button", { name: /^Arcana/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /^Arcana/ })).toHaveTextContent("Already expert");
    expect(screen.getByRole("button", { name: /^History/ })).toBeEnabled();
  });

  test("the saved pick of an edited answer stays selectable", () => {
    const expert = { ...emptyCaster.build, skills: { arcana: { rank: "expertise" as const } } };
    renderChooser(blessing, { held: { skills: new Set<string>(), proficiencies: new Set<string>() }, build: expert, saved: [{ key: "skill:arcana", label: "Arcana" }], answers: [{ key: "blessing", selections: [{ key: "skill:arcana", label: "Arcana" }] }] });
    expect(screen.getByRole("button", { name: /^Arcana/ })).toBeEnabled();
  });
});

describe("a held feature's spell packages are read by ID (12)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const pick = (id: string, label: string, filter: { levels: number[]; classes: string[] }): PcCatalogChoice => ({
    kind: "spell", key: `${id}-known-3`, label, count: 1, filter, level: 3, mode: "known", branch: pkg(id), spellGrant: { groupId: id },
  });
  const owner: PcCatalogOptionDetail = {
    ...catalogOption({ id: 7000, kind: "feat", name: "Studied", source: "XPHB", origin: "imported" }),
    metadata: {
      groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: "spells-1", label: "Spell package 1" }, { id: "spells-2", label: "Spell package 2" }] }],
      spellGroups: [{ id: "spells-1", label: "Spell package 1", branch: pkg("spells-1") }, { id: "spells-2", label: "Spell package 2", branch: pkg("spells-2") }],
    },
    choices: [pick("spells-1", "First list", { levels: [1], classes: ["Cleric"] }), pick("spells-2", "Second list", { levels: [1], classes: ["Wizard"] })],
  };
  const held = (selected: string | undefined) => reprojectSheet(nerisVoss, { build: {
    ...nerisVoss.build,
    features: nerisVoss.build.features.map(feature => feature.id === N.magicInitiate
      ? { ...feature, choices: selected ? [{ key: "branch.spell-package", selections: [{ key: selected, label: "A label that must not matter" }] }] : [] } : feature),
  } });
  const render = (sheet = held("spells-2")) => {
    const spells = [spellSummary(401, "Bless", 1, ["Cleric"]), spellSummary(402, "Shield", 1, ["Wizard"])];
    const catalog = createFakeCatalog({ spells });
    const value: ChoiceDrafts = {};
    return renderSheet(
      <PcCatalogAdapterContext.Provider value={catalog.adapter}>
        <ChoiceFields definitions={owner.choices} value={value} onChange={() => {}} owner={owner} feature={{ id: N.magicInitiate }} />
      </PcCatalogAdapterContext.Provider>,
      { sheet },
    );
  };

  test("only the selected package's spell choices are asked, whatever the packages are called", async () => {
    render();
    expect((await screen.findAllByRole("group", { name: /Second list/ })).length).toBeGreaterThan(0);
    expect(screen.queryAllByRole("group", { name: /First list/ })).toEqual([]);
    expect(await screen.findByRole("checkbox", { name: "Shield" })).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "Bless" })).not.toBeInTheDocument();
  });

  test("with no package selected none of them is asked", () => {
    render(held(undefined));
    expect(screen.queryAllByRole("group", { name: /list/ })).toEqual([]);
  });
});

describe("Cold Caster's \"a different cantrip\" package (Q72)", () => {
  const pkg = (id: string) => ({ groupId: "spell-package", alternativeId: id });
  const different: PcCatalogChoice = {
    kind: "spell", key: "spells-2-known-_-1", label: "Choose spells", count: 1, filter: { levels: [0], classes: ["Wizard"] },
    mode: "known", branch: pkg("spells-2"), spellGrant: { groupId: "spells-2" },
  };
  // The pinned FRHoF conversion: package 1 names Ray of Frost, package 2 asks for a Wizard cantrip.
  const coldCaster: PcCatalogOptionDetail = {
    ...catalogOption({ id: 7100, kind: "feat", name: "Cold Caster", source: "FRHoF", origin: "imported" }),
    metadata: {
      groups: [{ id: "spell-package", label: "Spell package", alternatives: [{ id: "spells-1", label: "Spell package 1" }, { id: "spells-2", label: "Spell package 2" }] }],
      spellGroups: [{ id: "spells-1", label: "Spell package 1", branch: pkg("spells-1") }, { id: "spells-2", label: "Spell package 2", branch: pkg("spells-2") }],
      spellSuggestions: [{ name: "ray of frost", source: "xphb", group: "Spell package 1", mode: "known", spellGrant: { groupId: "spells-1" } }],
    },
    choices: [different],
  };
  const spells = [spellSummary(501, "Ray of Frost", 0, ["Sorcerer", "Wizard"]), spellSummary(502, "Fire Bolt", 0, ["Sorcerer", "Wizard"]),
    spellSummary(503, "Mage Hand", 0, ["Wizard"])];

  test("an Illusionist choosing an extra cantrip can't take another printing of a known one", async () => {
    const substitute = { ...different, branch: { groupId: "granted-cantrip", alternativeId: "spells-other-cantrip" } };
    const both = ["XPHB", "PHB"].map((source, i) => spellSummary(510 + i, "Mage Hand", 0, ["Wizard"], { source, origin: "imported" }));
    renderChooser(substitute, { heldSpells: [510], catalog: { spells: [spells[1], ...both] } });
    expect(await screen.findByRole("checkbox", { name: "Fire Bolt" })).toBeEnabled();
    expect(screen.queryByRole("checkbox", { name: "Mage Hand (2024 PHB)" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Mage Hand (2014 PHB)" })).toBeDisabled();
  });

  test("the alternative leaves out Ray of Frost and offers the other Wizard cantrips", async () => {
    renderChooser(different, { owner: coldCaster, catalog: { spells } });
    expect(await screen.findByRole("checkbox", { name: "Fire Bolt" })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Mage Hand" })).toBeVisible();
    expect(screen.queryByRole("checkbox", { name: "Ray of Frost" })).not.toBeInTheDocument();
  });

  test("without the named sibling package the same choice offers Ray of Frost", async () => {
    renderChooser(different, { owner: { ...coldCaster, metadata: { ...coldCaster.metadata, spellSuggestions: [] } }, catalog: { spells } });
    expect(await screen.findByRole("checkbox", { name: "Ray of Frost" })).toBeVisible();
  });
});

describe("assignment options", () => {
  const step = catalogOption({ id: 881, name: "Ascendant Step", kind: "optionalFeature", source: "XPHB", origin: "imported", families: ["EI"] });
  const cloak = catalogOption({ ...step, id: 882, name: "Cloak of Flies", source: "XGE" });
  const invocation: PcCatalogChoice = {
    kind: "optionalFeature", key: "optionalfeatureProgression-1-2", label: "Invocations", count: 1,
    filter: { families: ["EI"], sources: ["XPHB", "XGE"] },
  };
  const hint = "Some options need prerequisites this character does not meet. Search by name to find them.";
  const eligibility = { classes: [], picks: [] };
  const renderPicker = (definition: PcCatalogChoice, useEligible: NonNullable<PcCatalogAdapter["useEligible"]>, draft: PcEligibilityDraft = eligibility) => {
    const { adapter } = createFakeCatalog({ options: [step, cloak] });
    let latest: ChoiceDrafts = {};
    renderWithProviders(
      <PcCatalogAdapterContext.Provider value={{ ...adapter, useEligible }}>
        <Harness definition={definition} eligibility={draft} report={drafts => { latest = drafts; }} />
      </PcCatalogAdapterContext.Provider>,
    );
    return () => choicesFromDrafts([definition], latest).choices;
  };

  test("two printings of a maneuver cannot be ticked together, and the list says why a known one is missing", async () => {
    const user = userEvent.setup();
    const newer = { ...step, families: ["MV:B" as const] };
    const older = { ...newer, id: step.id + 1000, source: "PHB" };
    const saved = renderPicker({ ...invocation, label: "Maneuvers", count: 3, filter: { families: ["MV:B"] } }, () => ({ status: "ready", retry: () => {},
      data: { rows: [newer, older], total: 2, limit: 100, offset: 0, unmetIds: [], unmetHidden: false } }),
    { classes: [], choice: { owner: "subclass:c1" as PcOriginRef, optionId: 1, key: "x" } });
    expect(screen.getByText("Maneuvers you already have, in any printing, are not listed.")).toBeVisible();
    const [first, second] = screen.getAllByRole("checkbox", { name: step.name });
    await user.click(first);
    expect(second).toBeDisabled();
    expect(second).toHaveAccessibleDescription(/Already chosen in another printing/);
    await user.click(first);
    expect(second).toBeEnabled();
    expect(saved()).toEqual([]);
  });

  test("a held option is read with the words and can still be chosen", async () => {
    const user = userEvent.setup();
    const saved = renderPicker(invocation, () => ({ status: "ready", retry: () => {},
      data: { rows: [step, cloak], total: 2, limit: 100, offset: 0, unmetIds: [], unmetHidden: false, takenIds: [step.id] } }));
    expect(screen.getByRole("checkbox", { name: step.name })).toHaveAccessibleDescription(/Already taken/);
    expect(screen.getByRole("checkbox", { name: cloak.name })).not.toHaveAccessibleDescription(/Already taken/);
    await user.click(screen.getByRole("checkbox", { name: step.name }));
    expect(saved()[0].selections[0].catalogId).toBe(step.id);
  });

  test("a repeatable option takes another copy while a pick is open, each with its own remove button", async () => {
    const user = userEvent.setup();
    const saved = renderPicker({ ...invocation, count: 3 }, () => ({ status: "ready", retry: () => {},
      data: { rows: [step, cloak], total: 2, limit: 100, offset: 0, unmetIds: [], unmetHidden: false, repeatableIds: [step.id] } }));
    const another = () => screen.queryByRole("button", { name: `Take another ${step.name}` });
    expect(another()).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: cloak.name }));
    expect(screen.queryByRole("button", { name: /^Take another/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: step.name }));
    await user.click(another()!);
    expect(saved()[0].selections.map(pick => pick.catalogId)).toEqual([cloak.id, step.id, step.id]);
    expect(new Set(saved()[0].selections.map(pick => pick.key)).size).toBe(3);
    // Full: no line, and the focus is on the new copy.
    expect(another()).not.toBeInTheDocument();
    expect(screen.getByRole("checkbox", { name: `${step.name} (1)` })).toBeChecked();
    expect(screen.getByRole("button", { name: `Remove ${step.name} (2) from your choices` })).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(saved()[0].selections.map(pick => pick.catalogId)).toEqual([cloak.id, step.id]);
    expect(another()).toHaveFocus();
  });

  test("focus stays in the picker while the offers are read again after each pick", async () => {
    const user = userEvent.setup();
    let reading = false;
    const listeners = new Set<() => void>();
    const read = (next: boolean) => act(() => {
      reading = next;
      listeners.forEach(listener => listener());
    });
    const useEligible: NonNullable<PcCatalogAdapter["useEligible"]> = () => {
      const pending = useSyncExternalStore(listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }, () => reading);
      // As the app's read does: nothing is offered while it is read again.
      return pending ? { status: "loading", retry: () => {}, data: undefined } : { status: "ready", retry: () => {},
        data: { rows: [step, cloak], total: 2, limit: 100, offset: 0, unmetIds: [], unmetHidden: false, repeatableIds: [step.id] } };
    };
    renderPicker({ ...invocation, count: 2 }, useEligible);
    const settle = () => {
      read(true);
      read(false);
    };
    const box = () => screen.getByRole("checkbox", { name: new RegExp(`^${step.name}`) });
    const another = () => screen.getByRole("button", { name: `Take another ${step.name}` });
    await user.click(box());
    settle();
    await user.click(another());
    settle();
    expect(screen.getByRole("button", { name: `Remove ${step.name} (2) from your choices` })).toHaveFocus();
    await user.keyboard("{Enter}");
    settle();
    expect(another()).toHaveFocus();
    await user.keyboard("{Enter}");
    settle();
    // The first copy's chip goes: its row stays, and offers another again.
    await user.click(screen.getByRole("button", { name: `Remove ${step.name} (1)` }));
    settle();
    expect(another()).toHaveFocus();
    // The last pick's chip goes: the row's checkbox takes the focus.
    await user.click(screen.getByRole("button", { name: `Remove ${step.name}` }));
    settle();
    expect(box()).toHaveFocus();
  });

  test("held copies are named by what each is for, and removing the first leaves the second", async () => {
    const user = userEvent.setup();
    const definition: PcCatalogChoice = { ...invocation, count: 2 };
    const selections = ["pick-1", "pick-2"].map(key => ({ key, label: step.name, catalogId: step.id }));
    const copy = (id: string, cantrip: string) => ({ id, name: step.name, category: "class", source: { name: step.name, catalogId: step.id },
      from: { ref: "class:w", choice: invocation.key }, choices: [{ key: "spell", selections: [{ key: "pick-1", label: cantrip }] }] });
    const build = { ...emptyCaster.build, classes: [{ id: "w", level: 2, origin: { name: "Warlock", catalogId: 7, choices: [{ key: invocation.key, selections }] } }],
      features: [copy("one", "Fire Bolt"), copy("two", "Ray of Frost")] } as unknown as PcBuild;
    const { adapter } = createFakeCatalog({ options: [step] });
    let latest: ChoiceDrafts = {};
    renderWithProviders(
      <PcCatalogAdapterContext.Provider value={{ ...adapter, useEligible: () => ({ status: "ready", retry: () => {},
        data: { rows: [step], total: 1, limit: 100, offset: 0, unmetIds: [], unmetHidden: false, repeatableIds: [step.id] } }) }}>
        <Harness definition={definition} build={build} answers={[{ key: invocation.key, selections }]}
          eligibility={{ ...eligibility, choice: { owner: "class:w" as never, optionId: 7, key: invocation.key } }} report={drafts => { latest = drafts; }} />
      </PcCatalogAdapterContext.Provider>,
    );
    expect(screen.getByRole("checkbox", { name: `${step.name} · Fire Bolt` })).toBeChecked();
    expect(screen.getByRole("button", { name: `Remove ${step.name} · Ray of Frost from your choices` })).toBeVisible();
    await user.click(screen.getByRole("button", { name: `Remove ${step.name} · Fire Bolt` }));
    expect(choicesFromDrafts([definition], latest).choices[0].selections).toEqual([selections[1]]);
  });

  test("the exchange line shows, and an optional rule's line only to a holder of its feature", () => {
    const definition: PcCatalogChoice = { ...invocation, allowances: [{ text: "Printed swap." }, { text: "Optional swap.", feature: "Versatility" }] };
    const holding = { ...emptyCaster.build, features: [{ id: "v", name: "Versatility", source: { name: "Versatility" }, category: "class", choices: [] }] } as unknown as PcBuild;
    const { unmount } = renderWithProviders(<Harness definition={definition} build={emptyCaster.build} report={() => {}} />);
    expect(screen.getByText("Printed swap.")).toBeVisible();
    unmount();
    renderWithProviders(<Harness definition={definition} build={holding} report={() => {}} />);
    expect(screen.getByText("Printed swap. Optional swap.")).toBeVisible();
  });

  test("a list question names the level that opens a row, marks one taken elsewhere, and says so of a typed name", async () => {
    const user = userEvent.setup();
    const plans: PcCatalogChoice = { kind: "proficiency", key: "branch.plan-1", label: "Plan 1", count: 1,
      values: Array.from({ length: 30 }, (_, index) => ({ value: `v${index}`, label: `Value ${index}`, level: index < 15 ? 2 : 6 })) };
    const { unmount } = renderWithProviders(<Harness definition={plans} taken={new Set(["v20"])} report={() => {}} />);
    await user.type(screen.getByRole("searchbox", { name: "Filter options by name" }), "value 20");
    await user.click(screen.getByRole("button", { name: "Value 20 · Level 6+ · Already taken" }));
    expect(screen.getByRole("button", { name: /^Value 20/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("status")).toHaveTextContent("1 of 1 chosen: Value 20");
    unmount();
    renderWithProviders(<Harness definition={{ kind: "manual", key: "plan-1-open", label: "The item", text: "Name the item." }} taken={new Set(["cast-off armor"])} report={() => {}} />);
    await user.type(screen.getByRole("textbox", { name: "Name the item." }), "Cast-Off  Armor");
    expect(screen.getByRole("status")).toHaveTextContent("Already taken");
  });

  test("only typed search reveals unmet options, and a chosen one stays tagged and removable after clearing", async () => {
    const user = userEvent.setup();
    const saved = renderPicker(invocation, request => {
      expect(request).not.toHaveProperty("match");
      const rows = request.includeUnmet ? [step] : [];
      return { status: "ready", retry: () => {}, data: { rows, total: rows.length, limit: 100, offset: 0,
        unmetIds: rows.map(row => row.id), unmetHidden: !request.includeUnmet } };
    });
    expect(screen.getByText(hint)).toBeVisible();
    await user.click(tile("XPHB"));
    expect(screen.queryByRole("checkbox", { name: step.name })).toBeNull();
    const filter = screen.getByRole("searchbox");
    await user.type(filter, "Step");
    expect(screen.queryByText(hint)).toBeNull();
    const pick = screen.getByRole("checkbox", { name: step.name });
    expect(pick).toHaveAccessibleDescription(/Prerequisite not met/);
    await user.click(tile(step.name));
    expect(screen.getAllByText("Prerequisite not met")).toHaveLength(2);
    await user.click(tile("Choose Ascendant Step"));
    expect(saved()[0].selections[0].catalogId).toBe(step.id);
    await user.clear(filter);
    expect(screen.getByText(hint)).toBeVisible();
    expect(screen.getByRole("checkbox", { name: step.name })).toHaveAccessibleDescription("Prerequisite not met");
    await user.click(tile("Remove Ascendant Step"));
    expect(screen.queryByRole("checkbox", { name: step.name })).toBeNull();
    expect(saved()).toEqual([]);
  });

  test("server totals drive paging and both allowed printings survive the exact family check", async () => {
    const user = userEvent.setup();
    renderPicker(invocation, ({ offset = 0, sources, families, choice, ids }) => {
      if (ids) return { data: undefined, status: "loading", retry: () => {} };
      const filtered = sources?.length === 1;
      expect(choice).toBeUndefined();
      expect(families).toEqual(["EI"]);
      expect(sources).toEqual(filtered ? ["XGE"] : ["XPHB", "XGE"]);
      const rows = filtered ? [cloak] : offset ? [step] : [step, cloak];
      return { status: "ready", retry: () => {}, data: { rows, total: filtered ? 1 : 101, limit: 100, offset, unmetIds: [], unmetHidden: false } };
    });
    for (const row of [step, cloak]) expect(screen.getByRole("checkbox", { name: row.name })).toBeVisible();
    await user.click(tile("Next page"));
    expect(screen.getByText("101–101 of 101")).toBeVisible();
    await user.click(tile("XGE"));
    expect(screen.getByRole("checkbox", { name: cloak.name })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
    await user.click(tile("XGE"));
    expect(screen.getByText("1–100 of 101")).toBeVisible();
  });

  test("editing a pick keeps its page and sends the other awards, including the same key on another owner", async () => {
    const user = userEvent.setup();
    const { adapter } = createFakeCatalog({ options: [step, cloak] });
    const choice = { owner: `class:${N.warlock}` as const, optionId: 42, key: invocation.key };
    const others = [
      { ...choice, key: "earlier", targetId: 40 },
      { ...choice, owner: `subclass:${N.warlock}` as const, optionId: 43, targetId: 41 },
    ];
    const useEligible: NonNullable<PcCatalogAdapter["useEligible"]> = ({ ids, offset = 0, picks }) => {
      if (ids) return { data: undefined, status: "loading", retry: () => {} };
      expect(picks).toEqual(others);
      return { status: "ready", retry: () => {}, data: { rows: offset ? [cloak] : [step], total: 101, limit: 100, offset, unmetIds: [], unmetHidden: false } };
    };
    const picker = (picked: boolean) => (
      <PcCatalogAdapterContext.Provider value={{ ...adapter, useEligible }}>
        <Harness definition={invocation} report={() => {}} eligibility={{ classes: [], choice,
          picks: picked ? [...others, { ...choice, targetId: cloak.id }] : others }} />
      </PcCatalogAdapterContext.Provider>
    );
    const { rerender } = renderWithProviders(picker(false));
    await user.click(tile("Next page"));
    await user.click(screen.getByRole("checkbox", { name: cloak.name }));
    rerender(picker(true));
    expect(screen.getByText("101–101 of 101")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: cloak.name })).toBeChecked();
  });

  test("a host without eligibility selects explicit links directly without searching the library", async () => {
    const user = userEvent.setup();
    const { calls, saved } = renderChooser(
      { kind: "catalog", key: "explicit", label: "Choose features", count: 1, options: [step] },
      { eligibility, catalog: { options: [cloak] } },
    );
    expect(calls.searches).toEqual([]);
    await user.click(screen.getByRole("button", { name: step.name }));
    expect(saved().choices[0].selections[0].catalogId).toBe(step.id);
  });

  test("explicit choices send only visible IDs and never restore a target omitted by the server", () => {
    renderPicker({ kind: "catalog", key: "explicit", label: "Choose features", count: 1, options: [step, { ...cloak, hidden: true }] }, request => {
      expect(request.ids).toEqual(request.includeUnmet ? [] : [step.id]);
      return { status: "ready", retry: () => {}, data: { rows: [], total: 0, limit: 100, offset: 0, unmetIds: [], unmetHidden: false } };
    });
    expect(screen.getByText("No options match.")).toBeVisible();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});

describe("a spell choice's filters", () => {
  const spells = [
    spellSummary(201, "Eldritch Blast", 0, ["Warlock"], { damageTypes: ["force"] }),
    spellSummary(202, "Chill Touch", 0, ["Warlock"], { damageTypes: ["necrotic"] }),
    spellSummary(203, "Fire Bolt", 0, ["Wizard"], { damageTypes: ["fire"] }),
    spellSummary(204, "Alarm", 1, ["Wizard"], { ritual: true }),
    spellSummary(205, "Fog Cloud", 1, ["Wizard"]),
  ];
  const choice = (filter: Extract<PcCatalogChoice, { kind: "spell" }>["filter"], label = "Choose spells"): PcCatalogChoice =>
    ({ kind: "spell", key: "spells", label, count: 1, filter });
  const offered = async () => (await screen.findAllByRole("checkbox")).map(box => box.getAttribute("aria-label")).sort();
  const sheetWith = (...spellIds: number[]) => ({ spellSources: [{ spells: spellIds.map(spellId => ({ spellId })) }] }) as unknown as PcBuild;

  test.each([
    ["ritual", { ritual: true as const }, ["Alarm"]],
    ["names, in any case", { names: ["fog cloud", "Unlisted"] }, ["Fog Cloud"]],
  ])("%s", async (_, filter, expected) => {
    renderChooser(choice(filter), { catalog: { spells } });
    expect(await offered()).toEqual(expected);
  });

  const known = choice({ levels: [0], classes: ["Warlock"], damageTypes: ["force", "necrotic", "fire"], known: true },
    "Choose a known damaging Warlock cantrip with a range of 10+ feet");

  test.each([
    ["the build holds it", { build: sheetWith(201, 203) }],
    ["the stop's picks hold it", { heldSpells: [201, 203] }],
  ])("known offers only a cantrip that fits and %s, under the printed condition", async (_, props) => {
    const user = userEvent.setup();
    const { saved } = renderChooser(known, { ...props, catalog: { spells } });
    expect(await offered()).toEqual(["Eldritch Blast"]);
    expect(screen.getByRole("group", { name: /range of 10\+ feet/ })).toBeInTheDocument();
    await user.click(screen.getByRole("checkbox", { name: "Eldritch Blast" }));
    expect(saved().choices[0].selections).toMatchObject([{ spellId: 201 }]);
  });

  // Spell Mastery (XPHB p. 167), on a Wizard who is also a Cleric.
  describe("a choice from the spellbook", () => {
    const WIZARD = "wizard" as PcClassId;
    const level1 = (id: number, name: string, castingUnit: "action" | "reaction" = "action") => spellSummary(id, name, 1, ["Wizard"], { castingUnit });
    const catalog = { spells: [level1(301, "Magic Missile"), level1(302, "Shield", "reaction"), level1(303, "Sleep"), level1(304, "Bless"), level1(305, "Thunderwave"), spellSummary(306, "Web", 2, ["Wizard"])] };
    const mastery: PcCatalogChoice = { kind: "spell", key: "spell-mastery-1", label: "Mastery", count: 1, filter: { levels: [1], inSpellbook: true, castingUnit: "action" } };
    const owner = catalogOption({ id: 50, kind: "classFeature", name: "Spell Mastery", source: "XPHB", origin: "imported", revision: 1,
      parent: { id: 31, kind: "class", name: "Wizard", source: "XPHB", origin: "imported" } });
    const book = (...ids: number[]) => ({
      classes: [{ id: WIZARD, origin: { name: "Wizard", catalogId: 31 } }, { id: "cleric", origin: { name: "Cleric", catalogId: 32 } }], features: [],
      spellSources: [
        { id: "a", classId: WIZARD, origin: { name: "Wizard" }, spells: [...ids.map(spellId => ({ spellId, inSpellbook: true })), { spellId: 303 }] },
        { id: "b", classId: "cleric", origin: { name: "Cleric" }, spells: [{ spellId: 304 }] },
      ],
    }) as unknown as PcBuild;

    test("offers only fitting spells written in that class's book, though the character holds them", async () => {
      const user = userEvent.setup();
      // 399 is in the book but hidden from this reader, so the catalog does not send it.
      const { saved } = renderChooser(mastery, { build: book(301, 302, 306, 399), heldSpells: [301, 302, 303, 304], owner, catalog });
      expect(await offered()).toEqual(["Magic Missile"]);
      await user.click(screen.getByRole("checkbox", { name: "Magic Missile" }));
      expect(saved().choices[0].selections).toMatchObject([{ spellId: 301 }]);
    });

    test.each([["the Wizard", WIZARD, ["Magic Missile", "Thunderwave"]], ["another class", "cleric" as PcClassId, ["Magic Missile"]]])(
      "takes the spells this level writes in the book of %s only where it is the choice's own", async (_, bookOf, expected) => {
        const fake = createFakeCatalog(catalog);
        renderWithProviders(
          <PcCatalogAdapterContext.Provider value={fake.adapter}>
            <StopSpellPicksContext.Provider value={{ ordinary: [305], free: [], bookOf }}>
              <Harness definition={mastery} report={() => {}} build={book(301)} owner={owner} />
            </StopSpellPicksContext.Provider>
          </PcCatalogAdapterContext.Provider>,
          { user: testUser() },
        );
        expect(await offered()).toEqual(expected);
      });

    test("says the book has nothing that fits, and stays open", async () => {
      const { saved } = renderChooser(mastery, { build: book(302), owner, catalog });
      expect(await screen.findByText("No spell in the spellbook fits yet.")).toBeInTheDocument();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(saved().choices).toEqual([]);
    });
  });

  test("ownList offers the spells on the casting list of any of the character's classes", async () => {
    const build = { spellSources: [], classes: [
      { origin: { name: "Wizard", catalogId: 31 }, rules: { spellcasting: { progression: "full" } } },
      { origin: { name: "Fighter", catalogId: 32 }, subclass: { name: "Eldritch Knight", catalogId: 33 }, rules: { subclassSpellcasting: { progression: "third" } } },
    ] } as unknown as PcBuild;
    renderChooser(choice({ ownList: true }), { build, catalog: { spells, spellLists: { 31: [204], 32: [202], 33: [205] } } });
    expect(await offered()).toEqual(["Alarm", "Fog Cloud"]);
  });

  describe("a choice with startsAs (SL-R1)", () => {
    const armsPhb = spellSummary(401, "Arms of Hadar", 1, ["Warlock"], { school: "conjuration", source: "PHB" });
    const armsXphb = spellSummary(402, "Arms of Hadar", 1, ["Warlock"], { school: "conjuration", source: "XPHB" });
    const charm = spellSummary(403, "Charm Person", 1, ["Sorcerer", "Warlock", "Wizard"], { school: "enchantment", source: "XPHB" });
    const sleep = spellSummary(404, "Sleep", 1, ["Sorcerer", "Wizard"], { school: "enchantment", source: "XPHB" });
    const calm = spellSummary(405, "Calm Emotions", 2, ["Bard", "Cleric"], { school: "enchantment", source: "XPHB" });
    const detect = spellSummary(406, "Detect Thoughts", 2, ["Sorcerer", "Wizard"], { school: "divination", source: "XPHB" });
    const suggestion = spellSummary(407, "Suggestion", 2, ["Sorcerer", "Warlock", "Wizard"], { school: "enchantment", source: "XPHB" });
    const presti = spellSummary(408, "Prestidigitation", 0, ["Wizard"], { school: "transmutation", source: "XPHB" });
    const mageHand = spellSummary(409, "Mage Hand", 0, ["Wizard"], { school: "conjuration", source: "XPHB" });
    const armsQuestion: PcCatalogChoice = {
      kind: "spell", key: "spells-1-known-1-1", label: "Psionic Spells · Level 1 spell", count: 1, level: 3, mode: "known",
      startsAs: { name: "Arms of Hadar", source: "PHB" },
      filter: { levels: [1], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["divination", "enchantment"] },
    };
    const calmQuestion: PcCatalogChoice = {
      kind: "spell", key: "spells-1-known-3-1", label: "Psionic Spells · Level 2 spell", count: 1, level: 3, mode: "known",
      startsAs: { name: "Calm Emotions", source: "PHB" },
      filter: { levels: [2], classes: ["Sorcerer", "Warlock", "Wizard"], schools: ["divination", "enchantment"] },
    };
    const detectQuestion: PcCatalogChoice = {
      ...calmQuestion, key: "spells-1-known-3-2", startsAs: { name: "Detect Thoughts", source: "PHB" },
    };
    const cantripQuestion: PcCatalogChoice = {
      kind: "spell", key: "cantrip", label: "High Elf Cantrip", count: 1, mode: "known",
      startsAs: { name: "Prestidigitation", source: "XPHB" },
      filter: { levels: [0], classes: ["Wizard"] },
    };

    test("offers Arms of Hadar (XPHB fallback when PHB absent) after an exchange to Charm Person, and lets the player put it back", async () => {
      const user = userEvent.setup();
      const answers: PcFeatureChoice[] = [{ key: armsQuestion.key, selections: [{ key: "pick-1", label: "Charm Person", spellId: 403 }] }];
      const { saved } = renderChooser(armsQuestion, { answers, catalog: { spells: [armsXphb, charm, sleep] } });
      expect(await offered()).toEqual(["Arms of Hadar", "Charm Person", "Sleep"]);
      await user.click(screen.getByRole("button", { name: "Remove Charm Person" }));
      await user.click(screen.getByRole("checkbox", { name: "Arms of Hadar" }));
      expect(saved(answers).choices[0].selections).toMatchObject([{ spellId: 402, label: "Arms of Hadar" }]);
    });

    test("prefers the exact PHB printing over XPHB when both are imported", async () => {
      const user = userEvent.setup();
      const { saved } = renderChooser(armsQuestion, { catalog: { spells: [armsPhb, armsXphb, sleep] } });
      expect(await offered()).toEqual(["Arms of Hadar (2014 PHB)", "Sleep"]);
      await user.click(screen.getByRole("checkbox", { name: "Arms of Hadar (2014 PHB)" }));
      expect(saved().choices[0].selections).toMatchObject([{ spellId: 401, label: "Arms of Hadar" }]);
    });

    test("offers an off-list startsAs spell (Calm Emotions) when deleted before import, and excludes it when already held elsewhere", async () => {
      renderChooser(calmQuestion, { catalog: { spells: [calm, detect, suggestion] } });
      expect(await offered()).toEqual(["Calm Emotions", "Detect Thoughts", "Suggestion"]);
    });

    test("does not offer startsAs when the character already holds that spell elsewhere", async () => {
      renderChooser(armsQuestion, { heldSpells: [402], catalog: { spells: [armsXphb, charm, sleep] } });
      expect(await offered()).toEqual(["Charm Person", "Sleep"]);
    });

    test("lists a startsAs spell only once when it also fits the filter, including a lineage cantrip", async () => {
      renderChooser(detectQuestion, { catalog: { spells: [detect, suggestion] } });
      expect(await offered()).toEqual(["Detect Thoughts", "Suggestion"]);
    });

    test("lineage starting cantrip stands once in its chooser", async () => {
      renderChooser(cantripQuestion, { catalog: { spells: [presti, mageHand] } });
      expect(await offered()).toEqual(["Mage Hand", "Prestidigitation"]);
    });

    test("SL-R6: skips a hidden PHB printing for a GM and offers the visible XPHB printing instead", async () => {
      const user = userEvent.setup();
      const hiddenPhb = { ...armsPhb, gm: { hidden: true } };
      const visibleXphb = { ...armsXphb, gm: { hidden: false } };
      const { saved } = renderChooser(armsQuestion, { catalog: { spells: [hiddenPhb, visibleXphb, sleep] } });
      expect(await offered()).toEqual(["Arms of Hadar (2024 PHB)", "Sleep"]);
      await user.click(screen.getByRole("checkbox", { name: "Arms of Hadar (2024 PHB)" }));
      expect(saved().choices[0].selections).toMatchObject([{ spellId: 402, label: "Arms of Hadar" }]);
    });
  });

  describe("classList offers only the owning class's spell list (P8B-R1)", () => {
    const xphbWarlock = catalogOption({ id: 501, kind: "class", name: "Warlock", source: "XPHB", origin: "imported" });
    const wowWarlock = catalogOption({ id: 502, kind: "class", name: "Warlock", source: "WoW", origin: "imported" });
    const wizard = catalogOption({ id: 503, kind: "class", name: "Wizard", source: "XPHB", origin: "imported" });
    const listedWithoutTag = spellSummary(601, "Soul Anchor", 6, [], { school: "necromancy" });
    const taggedNotListed = spellSummary(602, "Stray Hex", 6, ["Warlock"], { school: "enchantment" });
    const wizardOnly = spellSummary(603, "Globe of Invulnerability", 6, ["Wizard"], { school: "abjuration" });
    const wowListed = spellSummary(604, "Fel Conduit", 6, [], { school: "conjuration", source: "WoW" });
    const arcanumChoice: PcCatalogChoice = {
      kind: "spell", key: "mystic-arcanum-6", label: "Mystic Arcanum · Level 6 spell", count: 1, level: 11, mode: "innate",
      filter: { levels: [6], classList: true },
    };

    test("queries the owning Warlock's list, offers a listed spell without the Warlock tag, and hides tagged-off-list and multiclass spells", async () => {
      const user = userEvent.setup();
      const build = { spellSources: [], classes: [
        { id: "c-warlock" as PcClassId, level: 11, hitDie: 8, origin: { name: "Warlock", catalogId: xphbWarlock.id }, rules: { spellcasting: { progression: "pact" } } },
        { id: "c-wizard" as PcClassId, level: 11, hitDie: 6, origin: { name: "Wizard", catalogId: wizard.id }, rules: { spellcasting: { progression: "full" } } },
      ] } as unknown as PcBuild;
      const { saved, calls } = renderChooser(arcanumChoice, {
        owner: xphbWarlock, classId: "c-warlock" as PcClassId, build,
        catalog: {
          spells: [listedWithoutTag, taggedNotListed, wizardOnly, wowListed],
          spellLists: { [xphbWarlock.id]: [601], [wowWarlock.id]: [604], [wizard.id]: [603] },
        },
      });
      expect(await offered()).toEqual(["Soul Anchor"]);
      expect(calls.spellSearches.some(search => search.listOptionId === xphbWarlock.id)).toBe(true);
      await user.click(screen.getByRole("checkbox", { name: "Soul Anchor" }));
      expect(saved().choices[0].selections).toMatchObject([{ spellId: 601, label: "Soul Anchor" }]);
    });

    test("Warcraft Warlock reads its own class list, not the XPHB Warlock's", async () => {
      const build = { spellSources: [], classes: [
        { id: "c-wow" as PcClassId, level: 11, hitDie: 8, origin: { name: "Warlock", catalogId: wowWarlock.id }, rules: { spellcasting: { progression: "pact" } } },
      ] } as unknown as PcBuild;
      const { calls } = renderChooser(arcanumChoice, {
        owner: wowWarlock, classId: "c-wow" as PcClassId, build,
        catalog: {
          spells: [listedWithoutTag, taggedNotListed, wizardOnly, wowListed],
          spellLists: { [xphbWarlock.id]: [601], [wowWarlock.id]: [604], [wizard.id]: [603] },
        },
      });
      expect(await offered()).toEqual(["Fel Conduit"]);
      expect(calls.spellSearches.some(search => search.listOptionId === wowWarlock.id)).toBe(true);
    });

    test("P8B-R6: a hidden owning class offers no exchange to the GM and never discloses hidden status", async () => {
      const hiddenWarlock = catalogOption({
        ...xphbWarlock,
        placement: { campaignId: 1, hidden: true },
      });
      const build = { spellSources: [], classes: [
        { id: "c-warlock" as PcClassId, level: 11, hitDie: 8, origin: { name: "Warlock", catalogId: hiddenWarlock.id }, rules: { spellcasting: { progression: "pact" } } },
      ] } as unknown as PcBuild;
      const { calls } = renderChooser(arcanumChoice, {
        owner: hiddenWarlock, classId: "c-warlock" as PcClassId, build,
        answers: [{ key: "mystic-arcanum-6", selections: [{ key: "pick-1", label: "Soul Anchor", spellId: 601 }] }],
        catalog: {
          gm: true,
          spells: [listedWithoutTag, taggedNotListed],
          spellLists: { [hiddenWarlock.id]: [601] },
        },
      });
      expect(screen.getByText("No spell list is available for this class.")).toBeInTheDocument();
      expect(screen.queryByRole("checkbox")).toBeNull();
      expect(calls.spellSearches).toEqual([]);
      expect(document.body.textContent ?? "").not.toMatch(/hidden/i);
    });
  });
});
