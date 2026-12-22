import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcClassId, PcFeature, PcFeatureId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { usePcSheetAdapter } from "../adapter.js";
import { openDecisions } from "../build/buildStatus.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { reprojectSheet } from "../testSupport/fixtures.js";
import { acquireAsServer, realCatalog, realOption, realOptions, realSheet } from "../testSupport/realShapes.js";
import { renderSheet, saveLocally } from "../testSupport/renderSheet.js";
import { useFeatureEditing } from "./FeatureEditing.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

// F3-R2: a held feature's Expertise edited in Features offers only skills the character is proficient in, and a new
// pick is raised through the feature's own plan line in the same save, as at a stop: no answer that applied no rank.

const CLASS = "class-1" as PcClassId;
const EXPERTISE = realOption("classFeature", "Expertise");
const FEATURE = "feature-expertise" as PcFeatureId;

/** The real Human Entertainer Bard at Bard 2, its Expertise feature held with its choice still open. */
function bardTwo(): PcSheet {
  const sheet = realSheet("humanBard");
  const expertise: PcFeature = {
    id: FEATURE, name: EXPERTISE.name, source: { name: EXPERTISE.name, book: "XPHB", catalogId: EXPERTISE.id, catalogRevision: 1 },
    category: "class", classId: CLASS, level: 2, acquiredAtLevel: 2, choices: [], paragraphs: [],
  };
  return reprojectSheet(sheet, { build: {
    ...sheet.build, classes: sheet.build.classes.map(entry => ({ ...entry, level: 2 })), features: [...sheet.build.features, expertise],
    levels: [...sheet.build.levels ?? [], { level: 2, classId: CLASS, hp: { method: "average", value: 5 }, spells: [] }],
  } });
}

function Controls() {
  const { sheet } = usePcSheetAdapter();
  const { edit, choices, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.id === FEATURE)!, () => {});
  return <>{edit}{choices}{panel}</>;
}

/** The sheet with the Features controls, saved as the server saves: the acquire's lines applied after the answer is stored. */
function renderBard() {
  const options = realOptions();
  const stored: { sheet?: PcSheet } = {};
  const { recorder } = renderSheet(
    <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: realCatalog() }).adapter}><Controls /></PcCatalogAdapterContext.Provider>,
    { sheet: bardTwo(), saveBuild: (change, current) => {
      const outcome = saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], options) });
      if (outcome.kind === "ok") stored.sheet = outcome.sheet;
      return outcome;
    } },
  );
  return { options, stored, recorder };
}

describe("F3-R2: Expertise edited in Features", () => {
  test("offers only proficient skills, and the save raises the picks it adds, which closes the feature's open decision", async () => {
    const user = userEvent.setup();
    const { options, stored, recorder } = renderBard();
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const form = within(screen.getByRole("form", { name: "Edit choices for Expertise" }));
    // Proficient: Persuasion (Human), Acrobatics and Performance (Entertainer), Deception, Insight and Stealth (Bard).
    expect(form.queryByRole("button", { name: /^Athletics/ })).not.toBeInTheDocument();
    expect(form.queryByRole("button", { name: /^Arcana/ })).not.toBeInTheDocument();
    await user.click(form.getByRole("button", { name: /^Deception/ }));
    await user.click(form.getByRole("button", { name: /^Stealth/ }));
    await user.click(form.getByRole("button", { name: "Save choices" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{
      optionId: EXPERTISE.id, featureId: FEATURE, classId: "class-1",
      selections: [{ key: "expertise-1", rank: "expertise", selections: [expect.objectContaining({ key: "deception" }), expect.objectContaining({ key: "stealth" })] }],
      keys: [`${EXPERTISE.id}:skill:choice.expertise-1.deception`, `${EXPERTISE.id}:skill:choice.expertise-1.stealth`],
    }]);
    const saved = stored.sheet!;
    expect([saved.build.skills.deception?.rank, saved.build.skills.stealth?.rank, saved.build.skills.persuasion?.rank]).toEqual(["expertise", "expertise", "proficient"]);
    const found = openDecisions(saved.build, saved.entity, { options, failed: new Set() });
    expect(found.decisions.filter(decision => "source" in decision && decision.source === "Expertise")).toEqual([]);
  });

  // 10r7-R2: the Edit feature panel's own Edit choices follows the same rule as Edit choices.
  test("Edit feature's choices offer only proficient skills, and its save raises the pick it adds, which closes the open decision", async () => {
    const user = userEvent.setup();
    const { options, stored, recorder } = renderBard();
    await user.click(await screen.findByRole("button", { name: "Edit feature" }));
    const dialog = within(screen.getByRole("dialog", { name: "Edit feature · Expertise" }));
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    expect(dialog.queryByRole("button", { name: /^Athletics/ })).not.toBeInTheDocument();
    await user.click(dialog.getByRole("button", { name: /^Insight/ }));
    await user.click(dialog.getByRole("button", { name: /^Persuasion/ }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual([{
      optionId: EXPERTISE.id, featureId: FEATURE, classId: "class-1",
      selections: [{ key: "expertise-1", rank: "expertise", selections: [expect.objectContaining({ key: "insight" }), expect.objectContaining({ key: "persuasion" })] }],
      keys: [`${EXPERTISE.id}:skill:choice.expertise-1.insight`, `${EXPERTISE.id}:skill:choice.expertise-1.persuasion`],
    }]);
    const saved = stored.sheet!;
    expect([saved.build.skills.insight?.rank, saved.build.skills.persuasion?.rank, saved.build.skills.deception?.rank]).toEqual(["expertise", "expertise", "proficient"]);
    const found = openDecisions(saved.build, saved.entity, { options, failed: new Set() });
    expect(found.decisions.filter(decision => "source" in decision && decision.source === "Expertise")).toEqual([]);
  });
});

// 02-R5/R6: a changed skill or tool answer in Features is acquired with its new pick's line, so the save grants and judges
// it like Expertise; the server releases what the replaced pick gave (pcAcquireTraining.int.test.ts).
describe("02-R5: a changed proficiency answer edited in Features", () => {
  const SKILLED = realOption("feat", "Skilled");
  const SKILLED_FEATURE = "feature-skilled" as PcFeatureId;
  const pick = (skill: string) => ({ key: `skill:${skill}`, label: skill[0].toUpperCase() + skill.slice(1) });

  function withSkilled(): PcSheet {
    const sheet = realSheet("humanBard");
    const skilled: PcFeature = {
      id: SKILLED_FEATURE, name: SKILLED.name, source: { name: SKILLED.name, book: "XPHB", catalogId: SKILLED.id, catalogRevision: 1 },
      category: "feat", level: 1, acquiredAtLevel: 1, paragraphs: [],
      choices: [{ key: "skill-tool-language-1", selections: [pick("arcana"), pick("athletics"), pick("history")] }],
    };
    return reprojectSheet(sheet, { build: {
      ...sheet.build, features: [...sheet.build.features, skilled],
      skills: { ...sheet.build.skills, arcana: { rank: "proficient" }, athletics: { rank: "proficient" }, history: { rank: "proficient" } },
    } });
  }

  function SkilledControls() {
    const { sheet } = usePcSheetAdapter();
    const { edit, choices, panel } = useFeatureEditing(sheet.build.features.find(feature => feature.id === SKILLED_FEATURE)!, () => {});
    return <>{edit}{choices}{panel}</>;
  }

  function renderSkilled() {
    const options = realOptions();
    const stored: { sheet?: PcSheet } = {};
    const { recorder } = renderSheet(
      <PcCatalogAdapterContext.Provider value={createFakeCatalog({ options: realCatalog() }).adapter}><SkilledControls /></PcCatalogAdapterContext.Provider>,
      { sheet: withSkilled(), saveBuild: (change, current) => {
        const outcome = saveLocally(current, { ...change, build: acquireAsServer(change.build, current.entity, change.acquire ?? [], options) });
        if (outcome.kind === "ok") stored.sheet = outcome.sheet;
        return outcome;
      } },
    );
    return { stored, recorder };
  }

  const medicineAcquire = () => [{
    optionId: SKILLED.id, featureId: SKILLED_FEATURE,
    selections: [{ key: "skill-tool-language-1", selections: [
      expect.objectContaining({ key: "skill:arcana" }), expect.objectContaining({ key: "skill:athletics" }), expect.objectContaining({ key: "skill:medicine" }),
    ] }],
    keys: [`${SKILLED.id}:skill:choice.skill-tool-language-1.skill:medicine`],
  }];

  test("replacing History with Medicine sends the new pick's line, and the save grants Medicine", async () => {
    const user = userEvent.setup();
    const { stored, recorder } = renderSkilled();
    await user.click(await screen.findByRole("button", { name: "Edit choices" }));
    const form = within(screen.getByRole("form", { name: "Edit choices for Skilled" }));
    await user.click(form.getByRole("button", { name: /^History/ }));
    await user.click(form.getByRole("button", { name: /^Medicine/ }));
    await user.click(form.getByRole("button", { name: "Save choices" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual(medicineAcquire());
    expect(stored.sheet!.build.skills.medicine?.rank).toBe("proficient");
  });

  // 02-R13: the Edit feature panel's own choices send the same acquisition, so the server also releases History there.
  test("replacing History with Medicine in Edit feature sends the same acquisition, and the save grants Medicine", async () => {
    const user = userEvent.setup();
    const { stored, recorder } = renderSkilled();
    await user.click(await screen.findByRole("button", { name: "Edit feature" }));
    const dialog = within(screen.getByRole("dialog", { name: "Edit feature · Skilled" }));
    await user.click(await dialog.findByRole("button", { name: "Edit choices" }));
    await user.click(dialog.getByRole("button", { name: /^History/ }));
    await user.click(dialog.getByRole("button", { name: /^Medicine/ }));
    await user.click(dialog.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].acquire).toEqual(medicineAcquire());
    expect(stored.sheet!.build.features.find(feature => feature.id === SKILLED_FEATURE)?.choices[0].selections.map(selection => selection.key))
      .toEqual(["skill:arcana", "skill:athletics", "skill:medicine"]);
    expect(stored.sheet!.build.skills.medicine?.rank).toBe("proficient");
  });
});
