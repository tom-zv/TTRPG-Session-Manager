import { useState } from "react";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice, PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild, PcFeature, PcOriginRef } from "shared/DTO/pcSheets/types.js";
import type { AcquireNode } from "../features/acquireDraft.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext, usePcCatalogAdapter, type PcCatalogAdapter, eligibilityDraft } from "../catalogAdapter.js";
import { changedAcquisitions, NO_ANSWERS, previewAcquire, type AcquireAnswers } from "../features/acquireDraft.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { RUNE_IDS, runeguardCatalog } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { StopShell, useDecisionFocus } from "./BuildShell.js";
import { choiceDecisions, choiceEligibility, choiceRowLabel, takenAnswers } from "./choiceDecisions.js";
import { summaryGist } from "./stopLines.js";
import { stopSummary, summaryGroups } from "./StopSummary.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const before: PcBuild = { ...emptyCaster.build, classes: [], startingClassId: undefined };
const after: PcBuild = {
  ...before, startingClassId: RUNE_IDS.classId,
  classes: [{ id: RUNE_IDS.classId, origin: { name: "Runeguard", book: "IRONVALE", catalogId: RUNE_IDS.runeguard, choices: [] }, level: 1, hitDie: 12 }],
};

const choices: PcCatalogChoice[] = [
  { kind: "skill", key: "skills", label: "Choose skill proficiencies", count: 2, values: [{ value: "athletics", label: "Athletics" }, { value: "religion", label: "Religion" }, { value: "insight", label: "Insight" }] },
  { kind: "weightedAbility", key: "abilities", label: "Ability score increases", values: [{ value: "str", label: "Strength" }, { value: "con", label: "Constitution" }, { value: "wis", label: "Wisdom" }], distributions: [[2, 1]] },
];

function Stop() {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const [answers, setAnswers] = useState(NO_ANSWERS);
  const focus = useDecisionFocus();
  const { preview } = useAcquirePreview(catalog, { build: after, entity: sheet.entity, previous: before }, changedAcquisitions(before, after), answers);
  return (
    <StopShell
      label="Level 1"
      heading="Level 1"
      decisions={choiceDecisions({ preview, answers, onAnswers: setAnswers })}
      focus={focus}
      summary={stopSummary(preview)}
      actions={null}
      onSubmit={() => {}}
    />
  );
}

function renderStop() {
  const options = runeguardCatalog().map(option => (option.id === RUNE_IDS.runeguard ? { ...option, choices } : option));
  const catalog = createFakeCatalog({ options });
  renderSheet(
    <PcCatalogAdapterContext.Provider value={catalog.adapter}><Stop /></PcCatalogAdapterContext.Provider>,
    { sheet: emptyCaster },
  );
}

test("each choice is one decision whose row says the answer in words and whose panel holds only its chooser", async () => {
  const user = userEvent.setup();
  renderStop();
  const rows = await screen.findAllByRole("button", { name: /Skill proficiencies \(2\)|Ability score increases/ });
  expect(rows).toHaveLength(2);
  const skills = screen.getByRole("button", { name: "Runeguard · Skill proficiencies (2)" });
  expect(skills).toHaveAccessibleDescription(/Not chosen/);
  expect(skills).toHaveAccessibleDescription(/To choose/);

  // The first open choice is in focus; its panel is the chooser, not the plan's lines.
  const panel = within(screen.getByRole("region", { name: "Runeguard · Skill proficiencies (2)" }));
  expect(panel.queryByText(/Hit Die/)).not.toBeInTheDocument();
  await user.click(panel.getByRole("button", { name: /^Athletics/ }));
  expect(skills).toHaveAccessibleDescription(/Athletics · 1 of 2/);
  await user.click(panel.getByRole("button", { name: /^Religion/ }));
  expect(skills).toHaveAccessibleDescription(/Athletics, Religion · 2 of 2/);
  expect(skills).toHaveAccessibleDescription(/Done/);

  await user.click(screen.getByRole("button", { name: "Ability score increases" }));
  const abilities = within(screen.getByRole("region", { name: "Ability score increases" }));
  await user.click(abilities.getByRole("button", { name: /^Strength/ }));
  await user.click(abilities.getByRole("button", { name: /^Wisdom/ }));
  expect(screen.getByRole("button", { name: "Ability score increases" })).toHaveAccessibleDescription(/Strength \+2, Wisdom \+1/);
});

// Skill Expert as the 5etools import gives it (XPHB): a skill pick, an Expertise pick and an increase.
const SKILLS = ["arcana", "athletics", "history", "insight"].map(value => ({ value, label: value[0].toUpperCase() + value.slice(1) }));
const skillExpert: PcCatalogOptionDetail = {
  id: 90, kind: "feat", name: "Skill Expert", source: "XPHB", origin: "imported", sections: [{ text: "Skill Expert rules." }], metadata: {}, references: [],
  choices: [
    { key: "skill-1", label: "Choose skill proficiencies", kind: "skill", count: 1, values: SKILLS },
    { key: "expertise-1", label: "Choose skills for Expertise", kind: "expertise", count: 1, values: SKILLS },
  ],
};
const expertBuild: PcBuild = { ...emptyCaster.build, skills: { arcana: { rank: "proficient" } } };
const picked: AcquireAnswers = {
  ticks: {},
  choices: { "90": { "skill-1": { picks: [{ key: "athletics", label: "Athletics" }], dirty: true }, "expertise-1": { picks: [{ key: "athletics", label: "Athletics" }], dirty: true } } },
};
const proficiencyLine = previewAcquire({ build: expertBuild, entity: emptyCaster.entity }, [{ optionId: 90 }], picked, { options: new Map([[90, skillExpert]]), failed: new Set() })
  .nodes[0].lines.find(view => view.line.apply?.kind === "skill" && !view.line.apply.rank)?.id ?? "";

/** The feat's rows, with the tick of its own proficiency line as a stop's summary gives it. */
function ExpertStop() {
  const { sheet } = usePcSheetAdapter();
  const catalog = usePcCatalogAdapter();
  const [answers, setAnswers] = useState<AcquireAnswers>({ ...picked, ticks: { [proficiencyLine]: true } });
  const focus = useDecisionFocus();
  const { preview } = useAcquirePreview(catalog, { build: expertBuild, entity: sheet.entity }, [{ optionId: 90 }], answers);
  return (
    <>
      <label>
        <input type="checkbox" checked={answers.ticks[proficiencyLine] ?? false}
          onChange={event => setAnswers({ ...answers, ticks: { ...answers.ticks, [proficiencyLine]: event.target.checked } })} />
        Athletics proficiency
      </label>
      <StopShell label="Level 4" heading="Level 4" decisions={choiceDecisions({ preview, answers, onAnswers: setAnswers })} focus={focus} actions={null} onSubmit={() => {}} />
    </>
  );
}

test("an Expertise pick whose proficiency is unticked reopens its row and keeps the pick; ticking it again closes the row (P5-U2)", async () => {
  const user = userEvent.setup();
  const catalog = createFakeCatalog({ options: [skillExpert] });
  renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><ExpertStop /></PcCatalogAdapterContext.Provider>, { sheet: emptyCaster });
  const row = await screen.findByRole("button", { name: "Choose skills for Expertise" });
  expect(row).toHaveAccessibleDescription(/Athletics/);
  expect(row).toHaveAccessibleDescription(/Done/);

  await user.click(screen.getByRole("checkbox", { name: "Athletics proficiency" }));
  expect(row).toHaveAccessibleDescription(/To choose/);
  expect(row).toHaveAccessibleDescription(/Athletics · Check this choice/);
  await user.click(row);
  expect(within(screen.getByRole("region", { name: "Choose skills for Expertise" })).getByRole("alert")).toHaveTextContent(/tick it again/i);

  await user.click(screen.getByRole("checkbox", { name: "Athletics proficiency" }));
  expect(row).toHaveAccessibleDescription(/Done/);
  expect(row).not.toHaveAccessibleDescription(/Check this choice/);
});

test("the stop's summary is a closed disclosure under the rows, each line once, with no inputs", async () => {
  const user = userEvent.setup();
  renderStop();
  const summary = await screen.findByText(/^What this adds/);
  const box = summary.closest("details");
  expect(box).not.toHaveAttribute("open");
  const [rows] = screen.getAllByRole("list");
  expect(rows.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await user.click(summary);
  const proficiencies = within(screen.getByRole("region", { name: "Proficiencies" }));
  expect(proficiencies.getAllByText("CON saving throws")).toHaveLength(1);
  expect(within(box as HTMLElement).queryByRole("button")).not.toBeInTheDocument();
  expect(within(box as HTMLElement).queryByRole("checkbox")).not.toBeInTheDocument();
  expect(within(screen.getByRole("region", { name: "Features" })).getByText("Rune Sight")).toBeInTheDocument();
});

describe("choiceRowLabel", () => {
  const spells = (levels: number[], count: number): PcCatalogChoice => ({ kind: "spell", key: "s", label: "Choose spells", count, filter: { levels } });
  test("names what is picked and from where, so two rows never read alike", () => {
    expect(choiceRowLabel(spells([0], 2), "Magic Initiate")).toBe("Magic Initiate · Cantrips (2)");
    expect(choiceRowLabel(spells([1], 1), "Magic Initiate")).toBe("Magic Initiate · Level 1 spell");
    const tools = (key: string, count: number): PcCatalogChoice => ({ kind: "proficiency", key, label: "Choose tool proficiencies", count, values: [] });
    // The importer's real keys (pc-catalog-converter: `${phase}-tool-${n}-${upstream name}`).
    expect(choiceRowLabel(tools("tool-1-anyMusicalInstrument", 1), "Entertainer")).toBe("Entertainer · Musical instrument");
    expect(choiceRowLabel(tools("starting-tool-1-anyMusicalInstrument", 3), "Bard")).toBe("Bard · Musical instruments (3)");
    expect(choiceRowLabel(tools("tool-1-anyArtisansTool", 1), "Guild Artisan")).toBe("Guild Artisan · Artisan's tool");
    expect(choiceRowLabel(tools("tool-1-anyArtisansTool", 2), "Guild Artisan")).toBe("Guild Artisan · Artisan's tools (2)");
    expect(choiceRowLabel(tools("tool-1-anyGamingSet", 1), "Soldier")).toBe("Soldier · Gaming set");
    expect(choiceRowLabel(tools("tool-1-anyGamingSet", 2), "Soldier")).toBe("Soldier · Gaming sets (2)");
    const languages = (count: number): PcCatalogChoice => ({ kind: "proficiency", key: "language-1-anyStandard", label: "Choose language proficiencies", count, values: [] });
    expect(choiceRowLabel(languages(1), "Acolyte")).toBe("Acolyte · Standard language");
    expect(choiceRowLabel(languages(2), "Entertainer")).toBe("Entertainer · Standard languages (2)");
    expect(choiceRowLabel({ ...tools("tool-1-anyFooBar", 1), label: "Choose tool proficiencies" }, "X")).toBe("X · Foo bar");
    expect(choiceRowLabel({ ...tools("tool-1-anyGamingSet", 1), label: "Pick a game" }, "Soldier")).toBe("Pick a game");
    expect(choiceRowLabel({ ...spells([1], 1), label: "Ward effect" }, "Rune")).toBe("Ward effect");
  });

  test("a lineage, feat or feature choice and a typed proficiency name their source too (P5-U7, P5-U11)", () => {
    expect(choiceRowLabel({ kind: "lineage", key: "lineage", label: "Choose a lineage", count: 1, options: [] }, "Elf")).toBe("Elf · Lineage");
    expect(choiceRowLabel({ kind: "feat", key: "feats-1", label: "Choose feats", count: 1, filter: { families: ["O"] } }, "Human")).toBe("Human · Feat");
    expect(choiceRowLabel({ kind: "catalog", key: "options-3", label: "Choose features", count: 2, options: [] }, "Path")).toBe("Path · Features (2)");
    // The Monk's light martial weapons, as the importer keeps them (`starting-weapon-1-all`, label "All").
    expect(choiceRowLabel({ kind: "manual", key: "starting-weapon-1-all", label: "All", text: "Choose all (weapon)." }, "Monk")).toBe("Monk · Weapon proficiencies");
    expect(choiceRowLabel({ kind: "manual", key: "feats-1-any", label: "Choose feats", text: "Choose feats using the option's rules." }, "Custom Lineage")).toBe("Choose feats");
    expect(choiceRowLabel({ kind: "feat", key: "gift", label: "Species feat", count: 1, filter: { families: ["O"] } }, "Elf")).toBe("Species feat");
  });
});

test("the closed summary's count leaves out the class's spell list line", () => {
  expect(summaryGist([
    { label: "Spells", lines: ["Vicious Mockery", "Healing Word"] },
    { label: "Spell lists", lines: ["Bard spells"] },
  ], 1)).toBe("1 cantrip, 1 spell");
});

describe("defenses in a stop's summary (03-H09)", () => {
  const warded: PcCatalogOptionDetail = {
    id: 4401, kind: "species", name: "Warded", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: "Warded." }], references: [], choices: [],
    metadata: { defenses: [{ category: "resistances", value: "fire", grantId: "resistances-fire" }, { category: "immunities", value: "poison", conditionNote: "while raging", grantId: "immunities-poison" }] },
  };

  test("a fixed resistance and a conditional immunity are listed with the speed and senses", () => {
    const preview = previewAcquire({ build: { ...emptyCaster.build, species: undefined }, entity: emptyCaster.entity }, [{ optionId: warded.id }], NO_ANSWERS,
      { options: new Map([[warded.id, warded]]), failed: new Set<number>() });
    const lines = summaryGroups(preview).find(group => group.label === "Speed, senses and defenses")?.lines ?? [];
    expect(lines).toHaveLength(2);
    expect(lines.join("|")).toMatch(/fire/i);
    expect(lines.join("|")).toMatch(/poison.*while raging|while raging.*poison/i);
  });
});

describe("a typed training decision is done only with its count of real values (Q39)", () => {
  const typedOption = (training: { kind: "tool" | "skill"; count: number }): PcCatalogOptionDetail => ({
    id: 4501, kind: "species", name: "Minstrel", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: "Songs." }], references: [], metadata: {},
    choices: [{ kind: "manual", key: "instruments", label: "Instruments", text: "Type them.", training }],
  });
  const rowFor = (option: PcCatalogOptionDetail, text: string) => {
    const preview = previewAcquire({ build: { ...emptyCaster.build, species: undefined }, entity: emptyCaster.entity }, [{ optionId: option.id }],
      { ticks: {}, choices: { [`${option.id}`]: { instruments: { picks: [], text, dirty: true } } } }, { options: new Map([[option.id, option]]), failed: new Set<number>() });
    return choiceDecisions({ preview, answers: NO_ANSWERS, onAnswers: () => {} })[0];
  };

  test("one of two typed values stays open and says so, two close it", () => {
    const two = typedOption({ kind: "tool", count: 2 });
    expect(rowFor(two, "Drum")).toMatchObject({ state: "open", answer: "Drum · 1 of 2" });
    expect(rowFor(two, "Drum\nHorn")).toMatchObject({ state: "done", answer: "Drum, Horn · 2 of 2" });
  });

  test("Horn, horn and Viol read as two values; a line that is no skill is named and never closes the row (09-R1)", () => {
    expect(rowFor(typedOption({ kind: "tool", count: 2 }), "Horn\nhorn\nViol")).toMatchObject({ state: "done", answer: "Horn, Viol · 2 of 2" });
    expect(rowFor(typedOption({ kind: "tool", count: 2 }), "Horn\nhorn")).toMatchObject({ state: "open", answer: "Horn · 1 of 2" });
    expect(rowFor(typedOption({ kind: "skill", count: 2 }), "Stealth\nBasket weaving")).toMatchObject({ state: "open", answer: "Stealth · Type a skill's name. · 1 of 2 · Check this choice" });
  });

  test("a count-one answer closes with one value, and an unknown skill never closes", () => {
    expect(rowFor(typedOption({ kind: "tool", count: 1 }), "Lute")).toMatchObject({ state: "done", answer: "Lute" });
    expect(rowFor(typedOption({ kind: "skill", count: 1 }), "Basket weaving").state).toBe("open");
    expect(rowFor(typedOption({ kind: "skill", count: 1 }), "Stealth").state).toBe("done");
  });
});

describe("a defense choice's row reads its picks and stays open until the count is met (03-H09, Q62)", () => {
  const resist: PcCatalogOptionDetail = {
    id: 4502, kind: "species", name: "Warded", source: "IRONVALE", origin: "homebrew", revision: 1, sections: [{ text: "Warded." }], references: [], metadata: {},
    choices: [{ kind: "proficiency", key: "resist-1", label: "Resistances", count: 2, values: [
      { category: "resistances", value: "resistances:fire", label: "Fire" }, { category: "resistances", value: "resistances:cold", label: "Cold" }, { category: "resistances", value: "resistances:acid", label: "Acid" },
    ] }],
  };
  const rowWith = (...keys: string[]) => choiceDecisions({
    preview: previewAcquire({ build: { ...emptyCaster.build, species: undefined }, entity: emptyCaster.entity }, [{ optionId: resist.id }],
      { ticks: {}, choices: { [`${resist.id}`]: { "resist-1": { picks: keys.map(key => ({ key: `resistances:${key}`, label: key[0].toUpperCase() + key.slice(1) })), dirty: true } } } },
      { options: new Map([[resist.id, resist]]), failed: new Set<number>() }),
    answers: NO_ANSWERS, onAnswers: () => {},
  })[0];

  test("one resistance of two is open, two are done", () => {
    expect(rowWith("fire")).toMatchObject({ state: "open", answer: "Fire · 1 of 2" });
    expect(rowWith("fire", "acid")).toMatchObject({ state: "done", answer: "Fire, Acid · 2 of 2" });
  });
});

test("a later discipline receives the earlier pending answer and the pending level without HP or spell data", () => {
  const classId = RUNE_IDS.classId;
  const key = (level: number) => `optionalfeatureProgression-1-${level}`;
  const option: PcCatalogOptionDetail = {
    id: 420, kind: "subclass", name: "Four Elements", source: "PHB", origin: "imported", metadata: {}, sections: [], references: [],
    choices: [3, 6].map(level => ({ kind: "optionalFeature", label: "Disciplines", level, count: 1, key: key(level), filter: { families: ["ED"] } })),
  };
  const build: PcBuild = {
    ...after, classes: [{ ...after.classes[0], level: 6, subclass: { name: option.name, catalogId: option.id, choices: [] } }],
    levels: [1, 2, 3, 4, 5].map(level => ({ level, classId, spells: [7], hp: { method: "average", value: 5 } })),
  };
  const answers = { ticks: {}, choices: { [`420@${classId}`]: { [key(3)]: {
    dirty: true, picks: [{ key: "new-444", label: "Fangs", catalogId: 444 }],
  } } } };
  const preview = previewAcquire({ build, entity: emptyCaster.entity }, [{ optionId: 420, classId }], answers,
    { options: new Map([[420, option]]), failed: new Set([444]) });
  const decisions = choiceDecisions({ preview, answers, onAnswers: () => {} });
  const { adapter } = createFakeCatalog();
  const useEligible: NonNullable<PcCatalogAdapter["useEligible"]> = (request, settings) => {
    if (settings?.enabled === false) return { data: undefined, status: "loading", retry: () => {} };
    const owner = { owner: `subclass:${classId}`, optionId: 420 };
    expect(request.choice).toEqual({ ...owner, key: key(6) });
    expect(request.classes).toEqual([{ id: classId, catalogId: RUNE_IDS.runeguard, subclassId: 420, level: 6 }]);
    expect(request.levels).toEqual([1, 2, 3, 4, 5, 6].map(level => ({ level, classId })));
    expect(request.picks).toContainEqual({ ...owner, key: key(3), targetId: 444 });
    return { status: "ready", retry: () => {}, data: { rows: [], total: 0, offset: 0, limit: 100, unmetIds: [], unmetHidden: false } };
  };
  renderSheet(<PcCatalogAdapterContext.Provider value={{ ...adapter, useEligible }}>
    {decisions.find(row => row.key.endsWith(key(6)))?.workspace}
  </PcCatalogAdapterContext.Provider>, { sheet: emptyCaster });
  expect(screen.getByText("No options match.")).toBeVisible();
  expect(eligibilityDraft({ ...build, levels: undefined })).not.toHaveProperty("levels");
});

describe("what a second take is aimed at", () => {
  const feature = (id: string, name: string, catalogId: number, patch: Partial<PcFeature> = {}) =>
    ({ id, name, source: { name, catalogId }, category: "feat", choices: [], paragraphs: [], ...patch }) as PcFeature;
  const node = (option: object) => ({ id: "1@mine", option: { id: 1, kind: "optionalFeature", choices: [], metadata: {}, ...option } }) as unknown as AcquireNode;
  const cantrip = { kind: "spell", key: "cantrip", label: "Cantrip", count: 1, filter: {} } as PcCatalogChoice;

  test("the cantrip another copy of a repeatable option is on, and no copy's own", () => {
    const on = (spellId: number) => [{ key: "cantrip", selections: [{ key: "a", label: "Eldritch Blast", spellId }] }];
    const build = { ...before, features: [feature("other", "Agonizing Blast", 2, { choices: on(7) }), feature("mine", "Agonizing Blast", 1, { choices: on(8) })] };
    const name = "Agonizing Blast";
    expect(takenAnswers(build, node({ name, metadata: { repeatable: true } }), cantrip)).toEqual(new Set([7, "eldritch blast"]));
    expect(takenAnswers(build, node({ name }), cantrip)).toBeUndefined();
  });

  test("a school another take of the feat holds, not another feat's package of that name", () => {
    const school = (key: string) => [{ key: "branch.spell-package", selections: [{ key, label: key }] }];
    const build = { ...before, features: [feature("mine", "Boon", 1, { choices: school("illusion") }), feature("other", "Boon", 1, { choices: school("abjuration") }),
      feature("else", "Initiate", 3, { choices: school("evocation") })] };
    const boon = node({ name: "Boon", kind: "feat", metadata: { groups: [{ id: "spell-package", label: "Spell package", distinct: true, alternatives: [] }] },
      choices: [{ kind: "spell", key: "s", label: "s", count: 1, filter: {}, branch: { groupId: "spell-package", alternativeId: "abjuration" } }] });
    expect(takenAnswers(build, boon, { kind: "proficiency", key: "branch.spell-package", label: "", count: 1, values: [] })).toEqual(new Set(["abjuration"]));
  });

  test("a plan or a typed item that another option's question of the same list holds", () => {
    const answer = (key: string, picked: string, label = picked) => ({ key, selections: [{ key: picked, label }] });
    const build = { ...before, features: [
      feature("other", "Plans", 2, { choices: [answer("branch.plan-1", "shield"), answer("branch.plan-2", "open"), answer("plan-2-open", "manual", "Cast-Off  Armor"), answer("branch.planet-1", "mars")] }),
      feature("mine", "Armor", 1, { choices: [answer("branch.plan-armor", "mail")] }),
    ] };
    const armor = node({ kind: "subclassFeature", metadata: { groups: [{ id: "plan-armor", label: "Armor plan", list: "plan", alternatives: [] }] },
      choices: [{ kind: "manual", key: "plan-armor-open", label: "", text: "", branch: { groupId: "plan-armor", alternativeId: "open" } }] });
    expect(takenAnswers(build, armor, { kind: "proficiency", key: "branch.plan-armor", label: "", count: 1, values: [] })).toEqual(new Set(["shield"]));
    expect(takenAnswers(build, armor, armor.option.choices[0])).toEqual(new Set(["cast-off armor"]));
  });

  test("what the character holds is sent without the answer being chosen, a saved style included", () => {
    const style = [{ key: "style", selections: [{ key: "s", label: "Defense", catalogId: 9 }] }];
    const build = { ...before, features: [
      feature("feat", "Initiate", 5, { choices: style }),
      feature("own", "Alert", 6, { from: { ref: "class:rune" as PcOriginRef, choice: "feat" } }),
      feature("under", "Lesson", 7, { from: { ref: "feature:own" as PcOriginRef, choice: "lesson" } }),
    ] };
    expect(eligibilityDraft(build).held?.map(option => option.id).sort()).toEqual([5, 6, 7, 9]);
    expect(eligibilityDraft(build, { owner: "class:rune" as PcOriginRef, optionId: 1, key: "feat" }).held?.map(option => option.id).sort()).toEqual([5, 9]);
    expect(eligibilityDraft(build, { owner: "feature:feat" as PcOriginRef, optionId: 5, key: "style" }).held?.map(option => option.id).sort()).toEqual([5, 6, 7]);
  });

  // Both nodes ask for the same option, so each must be judged against its own copy, not the last one.
  test("two copies taken in one stop each leave their own pick unmarked and see the other's", () => {
    const option = (id: number, name: string, patch: Partial<PcCatalogOptionDetail> = {}): PcCatalogOptionDetail =>
      ({ id, name, kind: "optionalFeature", source: "XPHB", origin: "imported", sections: [], metadata: { repeatable: true }, choices: [], references: [], ...patch });
    const feats = [option(3, "Alert", { kind: "feat", families: ["O"], metadata: {} }), option(4, "Healer", { kind: "feat", families: ["O"], metadata: {} })];
    const lesson: PcCatalogChoice = { kind: "feat", key: "lesson", label: "Origin feat", count: 1, filter: { families: ["O"] } };
    const invocation = option(2, "Invocation", { families: ["EI"], choices: [cantrip, lesson] });
    const caster = option(1, "Caster", { kind: "class", metadata: {}, choices: [1, 2].map(level =>
      ({ kind: "optionalFeature", key: `inv-${level}`, label: "Invocations", count: 1, level, filter: { families: ["EI"] } })) });
    const catalog = { options: new Map([caster, invocation, ...feats].map(entry => [entry.id, entry])), failed: new Set<number>() };
    const base: PcBuild = { ...after, features: [], spellSources: [],
      classes: [{ ...after.classes[0], level: 2, origin: { name: "Caster", catalogId: 1, choices: [] } }] };
    const picked = (label: string, extra: object) => ({ picks: [{ key: label, label, ...extra }], dirty: true });
    const root = `1@${RUNE_IDS.classId}`;
    const take = (at: number, spell: string, spellId: number, feat: PcCatalogOptionDetail) =>
      ({ [`${root}>1:feature:choice.inv-${at}.2`]: { cantrip: picked(spell, { spellId }), lesson: picked(feat.name, { catalogId: feat.id }) } });
    const answers: AcquireAnswers = { ticks: {}, choices: {
      [root]: { "inv-1": picked("Invocation", { catalogId: 2 }), "inv-2": picked("Invocation", { catalogId: 2 }) },
      ...take(1, "Eldritch Blast", 7, feats[0]), ...take(2, "Chill Touch", 8, feats[1]),
    } };
    const marks = (given: AcquireAnswers) => {
      const { build, nodes } = previewAcquire({ build: base, entity: emptyCaster.entity }, [{ optionId: 1, classId: RUNE_IDS.classId }], given, catalog);
      return nodes.filter(entry => entry.option.id === 2).map(entry => ({
        spells: [...takenAnswers(build, entry, cantrip) ?? []],
        feats: choiceEligibility(build, entry, lesson)!.held!.map(held => held.id).filter(id => id > 2),
      }));
    };
    expect(marks(answers)).toEqual([
      { spells: [8, "chill touch"], feats: [4] }, { spells: [7, "eldritch blast"], feats: [3] },
    ]);
    // Taken once, nothing of its own is held against it.
    expect(marks({ ticks: {}, choices: { ...take(1, "Eldritch Blast", 7, feats[0]), [root]: { "inv-1": answers.choices[root]["inv-1"] } } }))
      .toEqual([{ spells: [], feats: [] }]);
  });
});
