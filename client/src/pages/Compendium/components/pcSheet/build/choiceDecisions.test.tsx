import { useState } from "react";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcCatalogChoice } from "shared/DTO/pcCatalog/types.js";
import type { PcBuild } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { PcCatalogAdapterContext, usePcCatalogAdapter } from "../catalogAdapter.js";
import { changedAcquisitions, NO_ANSWERS } from "../features/acquireDraft.js";
import { useAcquirePreview } from "../features/useAcquirePreview.js";
import { RUNE_IDS, runeguardCatalog } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { emptyCaster } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { StopShell, useDecisionFocus } from "./BuildShell.js";
import { choiceDecisions, choiceRowLabel } from "./choiceDecisions.js";
import { stopSummary } from "./StopSummary.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const before: PcBuild = { ...emptyCaster.build, classes: [], startingClassId: undefined };
const after: PcBuild = {
  ...before, startingClassId: RUNE_IDS.classId,
  classes: [{ id: RUNE_IDS.classId, origin: { name: "Runeguard", book: "IRONVALE", catalogId: RUNE_IDS.runeguard }, level: 1, hitDie: 12 }],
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
    expect(choiceRowLabel(tools("background-tool-1-musicalInstrument", 1), "Entertainer")).toBe("Entertainer · Musical instrument");
    expect(choiceRowLabel(tools("background-tool-1-musicalInstrument", 3), "Musician")).toBe("Musician · Musical instruments (3)");
    expect(choiceRowLabel({ ...spells([1], 1), label: "Ward effect" }, "Rune")).toBe("Ward effect");
  });
});
