import { useState } from "react";
import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcCatalogAdapterContext } from "../catalogAdapter.js";
import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";
import { RUNE_IDS, runeguard, runeguardCatalog, runeguardTamsin, runeSight, runeWard, runicSurge } from "../testSupport/acquireFixtures.js";
import { createFakeCatalog } from "../testSupport/catalogFixtures.js";
import { reprojectSheet, withGrantedLevel } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";
import { BuildChip } from "./BuildChip.js";
import { BuildView } from "./BuildView.js";

beforeEach(() => {
  installLayoutApis();
  installMatchMedia(1280);
});

let nextId = 3900;
const own = (sheet: PcSheet): PcSheet => reprojectSheet(sheet, { entity: { ...sheet.entity, templateId: ++nextId } });
/** Tamsin, Runeguard 3, with level 4 granted. */
const ready = () => own(withGrantedLevel(runeguardTamsin, 4));

function BuildHost() {
  const [open, setOpen] = useState(false);
  if (open) return <BuildView onClose={() => setOpen(false)} layout="wide" />;
  return <><button type="button" onClick={() => setOpen(true)}>Build</button><BuildChip onOpen={() => setOpen(true)} /></>;
}

function renderBuild(sheet: PcSheet = ready(), options: PcCatalogOptionDetail[] = runeguardCatalog()) {
  const catalog = createFakeCatalog({ options });
  return renderSheet(<PcCatalogAdapterContext.Provider value={catalog.adapter}><BuildHost /></PcCatalogAdapterContext.Provider>, { sheet });
}

type User = ReturnType<typeof userEvent.setup>;
async function openStop(user: User, level = 4) {
  await user.click(screen.getByRole("button", { name: /^Level up\b/ }));
  return within(await screen.findByRole("form", { name: `Level ${level}` }));
}
const runicSurgeKey = `${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runicSurge}`;

describe("a rule set aside at a stop", () => {
  test("unticking what a level gives and confirming saves without its key and with one ruleAside note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);

    await user.click(stop.getByRole("button", { name: "Leave something out…" }));
    await user.click(stop.getByRole("checkbox", { name: /Runic Surge/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    expect(save.acquire?.flatMap(request => request.keys) ?? []).not.toContain(runicSurgeKey);
    expect(save.build.offPath).toEqual([{ decision: `level:4:line:${runicSurgeKey}`, kind: "ruleAside", label: expect.stringContaining("Runic Surge") }]);
  });

  test("the stop then shows 1 off path and 0 open, and Back to path adds the line and drops the note; cancelling sends nothing", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Leave something out…" }));
    await user.click(stop.getByRole("checkbox", { name: /Runic Surge/ }));
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const list = await screen.findByRole("region", { name: "Off the path" });
    expect(within(list).getByText(/Runic Surge set aside/)).toBeVisible();
    // The header chip and the stop on the track both count it.
    expect(screen.getAllByText("1 off path")).toHaveLength(2);
    expect(screen.queryByText(/\d+ open/)).not.toBeInTheDocument();

    await user.click(within(list).getByRole("button", { name: /^Back to path for/ }));
    const question = within(await screen.findByRole("dialog", { name: "Back to the path" }));
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(recorder.saves).toHaveLength(1);

    await user.click(within(list).getByRole("button", { name: /^Back to path for/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Back to the path" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    const [, back] = recorder.saves;
    expect(back.acquire).toEqual([{ optionId: RUNE_IDS.runeguard, classId: RUNE_IDS.classId, keys: [runicSurgeKey] }]);
    expect(back.build.offPath).toBeUndefined();
  });

  test("an answer typed as a total is stored with a typedValue note on hp, and Derive restores the sum of the records", async () => {
    const user = userEvent.setup();
    // Levels 1–3 with recorded hit points, so the sum is derivable: 3 levels of (6 + 0 CON).
    const sheet = ready();
    const built = reprojectSheet(sheet, { build: { ...sheet.build, levels: [1, 2, 3].map(level => ({ level, classId: RUNE_IDS.classId, hp: { method: "average" as const, value: 6 } })) } });
    const { recorder } = renderBuild(built);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    expect(recorder.saves[0].entity).toEqual({ hp: 40 });
    expect(recorder.saves[0].build.offPath).toEqual([{ decision: "hp", kind: "typedValue", label: expect.stringContaining("40") }]);
    // The new record has hit points of its own, so every level has one and the sum can be derived.
    expect(recorder.saves[0].build.levels?.at(-1)?.hp?.method).toBe("manual");

    const list = await screen.findByRole("region", { name: "Off the path" });
    await user.click(within(list).getByRole("button", { name: /^Derive\b/ }));
    await user.click(within(await screen.findByRole("dialog", { name: "Derive maximum hit points" })).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(2));
    expect(recorder.saves[1].build.offPath).toBeUndefined();
    expect(recorder.saves[1].entity?.hp).toEqual(expect.any(Number));
  });

  test("Derive is not offered while a level has no recorded hit points", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild();
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Type a total" }));
    await user.type(stop.getByRole("spinbutton", { name: "Maximum hit points" }), "40");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const list = await screen.findByRole("region", { name: "Off the path" });
    expect(within(list).queryByRole("button", { name: /^Derive\b/ })).not.toBeInTheDocument();
    expect(within(list).getByText("Re-walk levels to derive it.")).toBeVisible();
  });
});

const LUCKY = 301;
const talentSurge: PcCatalogOptionDetail = {
  ...runicSurge,
  choices: [{ kind: "feat", key: "talent", label: "Rune talent", count: 1, filter: { families: ["T"] } }],
};
const lucky: PcCatalogOptionDetail = {
  id: LUCKY, kind: "feat", name: "Lucky", source: "XPHB", origin: "imported", edition: "2024", families: ["O"], revision: 1,
  sections: [{ text: "Lucky: you have luck points." }], metadata: {}, choices: [], references: [],
};

describe("a choice answered from outside its list", () => {
  test("Pick outside this list acquires the feat as its own feature, leaves the choice unanswered and stores an outsideList note", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(ready(), [runeguard, runeSight, runeWard, talentSurge, lucky]);
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "This adds" }));
    await user.click(await stop.findByRole("button", { name: "Pick outside this list for Rune talent" }));
    const picker = within(await stop.findByRole("region", { name: /^Pick outside this list/ }));
    await user.click(await picker.findByRole("option", { name: /^Lucky\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Lucky" }));
    expect(await stop.findByText("Outside the list: Lucky")).toBeVisible();

    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    const taken = save.build.features.find(feature => feature.source.catalogId === LUCKY);
    expect(taken).toMatchObject({ name: "Lucky", category: "feat", acquiredAtLevel: 4 });
    // A feat with no plan lines of its own needs no request: the feature in the build is the acquisition.
    expect(save.acquire?.some(request => request.optionId === LUCKY) ?? false).toBe(false);
    const talent = save.build.offPath?.find(note => note.kind === "outsideList");
    expect(talent).toMatchObject({ decision: expect.stringContaining(":choice.talent"), label: expect.stringContaining("Lucky") });
    expect(save.build.offPath).toHaveLength(1);
    // The choice itself has no answer: the sent acquire for Runeguard carries no selections.
    expect(save.acquire?.find(request => request.optionId === RUNE_IDS.runeguard)?.selections).toBeUndefined();
  });
});

describe("a class that is not in the Compendium", () => {
  /** Tamsin whose class and Rune Sight were typed by hand, with no records. */
  const typedClass = () => {
    const { build } = runeguardTamsin;
    const typed = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: {
        ...build,
        classes: [{ ...build.classes[0], origin: { name: "Runeguard" } }],
        features: [{ ...build.features[0], source: { name: "Rune Sight" } }],
        pools: [], spellSources: [],
      },
    });
    return typed;
  };

  test("it is a mark with a way to link it; the plan offers what the character lacks and leaves a same-named hand-typed feature unticked", async () => {
    const user = userEvent.setup();
    const { recorder } = renderBuild(typedClass());
    await user.click(screen.getByRole("button", { name: /off the path/ }));
    const list = await screen.findByRole("region", { name: "Off the path" });
    expect(within(list).getByText(/Class: Runeguard \(typed\)/)).toBeVisible();

    await user.click(within(list).getByRole("button", { name: /^Link to a Compendium entry/ }));
    const picker = within(await screen.findByRole("dialog", { name: "Link class to the Compendium" }));
    await user.click(await picker.findByRole("option", { name: /^Runeguard\b/ }));
    await user.click(await picker.findByRole("button", { name: "Select Runeguard" }));

    const plan = within(await screen.findByRole("dialog", { name: "Link class to the Compendium" }));
    // The unticked line opens the tick list by itself.
    expect(await plan.findByRole("checkbox", { name: /Rune Sight/ })).not.toBeChecked();
    expect(plan.getByRole("checkbox", { name: /Rune Ward/ })).toBeChecked();
    await user.click(plan.getByRole("button", { name: "Link and confirm" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));

    const [save] = recorder.saves;
    expect(save.build.classes[0].origin).toMatchObject({ catalogId: RUNE_IDS.runeguard });
    const keys = save.acquire?.flatMap(request => request.keys) ?? [];
    expect(keys).toContain(`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeWard}`);
    expect(keys).not.toContain(`${RUNE_IDS.runeguard}:feature:${RUNE_IDS.runeSight}`);
    // The typed Rune Sight stays: nothing is held twice.
    expect(save.build.features.map(feature => feature.name)).toContain("Rune Sight");
  });
});

describe("a typed class takes a level by hand", () => {
  test("its Level stop asks for the hit points and names what the level gives, saved with the level", async () => {
    const user = userEvent.setup();
    const { build } = runeguardTamsin;
    const typed = reprojectSheet(runeguardTamsin, {
      entity: { ...runeguardTamsin.entity, templateId: ++nextId },
      build: { ...build, classes: [{ ...build.classes[0], origin: { name: "Homebrew Knight" } }], features: [], pools: [], spellSources: [] },
    });
    const { recorder } = renderBuild(reprojectSheet(typed, { play: { ...typed.play, grantedLevel: 4 } }));
    const stop = await openStop(user);
    await user.click(stop.getByRole("button", { name: "This adds" }));
    expect(stop.getByText(/not in the Compendium, so nothing is added for you/)).toBeVisible();
    await user.type(stop.getByRole("textbox", { name: "Feature this level gives" }), "Extra Attack");
    await user.click(stop.getByRole("button", { name: "Add what this level gives you" }));
    await user.click(stop.getByRole("button", { name: "Hit points" }));
    await user.click(stop.getByRole("radio", { name: "Roll" }));
    await user.type(stop.getByRole("spinbutton", { name: /Hit points rolled/ }), "7");
    await user.click(stop.getByRole("button", { name: "Confirm Level 4" }));
    await waitFor(() => expect(recorder.saves).toHaveLength(1));
    const [save] = recorder.saves;
    expect(save.build.features).toEqual([expect.objectContaining({ name: "Extra Attack", acquiredAtLevel: 4, category: "class" })]);
    expect(save.build.levels?.at(-1)).toMatchObject({ level: 4, hp: { method: "manual", value: 7 } });
    expect(save.acquire).toBeUndefined();
  });
});
