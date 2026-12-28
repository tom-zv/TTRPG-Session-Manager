import { act, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcFeatureId, PcManualPoolId, PcSheet } from "shared/DTO/pcSheets/types.js";
import { WIZARD_MARK } from "shared/domain/encounters/dnd5e/pcWizard/features.js";
import { knight, step } from "shared/domain/encounters/dnd5e/pcPaladin/fixtures.testSupport.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import type { PcCommandOutcome } from "../adapter.js";
import { applyLocally, deferred, renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const renderRest = (sheet: PcSheet, rollDie?: (sides: number) => number) =>
  renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet, rollDie });

/** The preview's rows as read on screen, e.g. "Hit points 36 → 37 / 40". */
const changeLines = (dialog: HTMLElement) =>
  within(within(dialog).getByRole("region", { name: "Changes" })).queryAllByRole("listitem").map(item => {
    const copy = item.cloneNode(true) as HTMLElement;
    copy.querySelectorAll(".visually-hidden").forEach(node => node.remove());
    return (copy.textContent ?? "").replace(/\s+/g, " ").trim();
  });

// CON 6 (−2): a roll of 1 on a d6 would heal −1 without the 2024 minimum of 1 per die.
const frailNeris = reprojectSheet(nerisVoss, {
  entity: { ...nerisVoss.entity, abilityScores: { ...nerisVoss.entity.abilityScores, con: 6 } },
  currentHp: 36,
});

describe("Short rest", () => {
  test("Play explains combat recovery but the rest preview excludes it and locked choices", async () => {
    const user = userEvent.setup();
    const id = "ward" as PcManualPoolId;
    renderRest(reprojectSheet(nerisVoss, {
      build: { ...nerisVoss.build, pools: [...nerisVoss.build.pools, {
        id, label: "Ward", source: { name: "Wizard" }, capacity: 4,
        scaling: { kind: "fixed", amount: 4, classId: NERIS_IDS.wizard },
        recovery: [{ on: "initiative", kind: "floor", amount: 3, fromLevel: 4 },
          { on: "short", kind: "choice", amount: 2, fromLevel: 5 }],
      }] },
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [id]: 4 } },
    }));
    expect(screen.getByRole("region", { name: "Limited uses" })).toHaveTextContent(/Refill to 3 at combat start/);
    await user.click(screen.getByRole("button", { name: "Short rest" }));
    const dialog = screen.getByRole("dialog", { name: "Short rest" });
    expect(dialog).not.toHaveTextContent(/Ward|combat start|Choose recoveries/);
  });

  test("applies the minimum per die, stops at maximum HP and sends exactly the previewed selection", async () => {
    const user = userEvent.setup();
    const { recorder } = renderRest(frailNeris);
    await user.click(screen.getByRole("button", { name: "Short rest" }));
    const dialog = screen.getByRole("dialog", { name: "Short rest" });
    expect(dialog).toHaveTextContent("Each die heals its roll −2 (Constitution), minimum 1 per die");

    await user.type(within(dialog).getByLabelText("Result for Wizard d6"), "1");
    await user.click(within(dialog).getByRole("button", { name: "Add Wizard d6 result" }));
    expect(changeLines(dialog)).toContain("Hit points 36 → 37 / 40");

    await user.type(within(dialog).getByLabelText("Result for Warlock d8"), "8");
    await user.click(within(dialog).getByRole("button", { name: "Add Warlock d8 result" }));
    expect(changeLines(dialog)).toContain("Hit points 36 → 40 / 40");
    expect(changeLines(dialog)).toContain("Pact Magic (level 1) 1 → 2 / 2");
    expect(within(dialog).getByText(/At maximum HP/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText("Result for Wizard d6")).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Add Wizard d6 result" })).toBeDisabled();

    await user.click(within(dialog).getByRole("button", { name: "Finish short rest" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Short rest" })).not.toBeInTheDocument());
    expect(recorder.runs).toEqual([{
      kind: "rest",
      rest: {
        kind: "short", completed: true,
        hitDice: [{ poolId: `hd:${NERIS_IDS.wizard}`, roll: 1 }, { poolId: `hd:${NERIS_IDS.warlock}`, roll: 8 }],
      },
      expected: { build: 3, play: 12 },
    }]);
    expect(screen.getByRole("button", { name: /hit points 40 \/ 40/i })).toBeInTheDocument();
  });

  test("cancelling sends nothing and returns focus to Short rest", async () => {
    const user = userEvent.setup();
    const { recorder } = renderRest(nerisVoss);
    const shortRest = screen.getByRole("button", { name: "Short rest" });
    await user.click(shortRest);
    const dialog = screen.getByRole("dialog", { name: "Short rest" });
    await user.type(within(dialog).getByLabelText("Result for Wizard d6"), "4");
    await user.click(within(dialog).getByRole("button", { name: "Add Wizard d6 result" }));
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "Short rest" })).not.toBeInTheDocument();
    await waitFor(() => expect(shortRest).toHaveFocus());
    expect(recorder.runs).toEqual([]);
  });

  test("the attuned Grimoire boosts the Wizard 4 budget to three slot levels regardless of Warlock levels", async () => {
    const user = userEvent.setup();
    renderRest(reprojectSheet(nerisVoss, { inventory: [{
      name: "+3 Arcane Grimoire", itemId: 314, rowId: "book", quantity: 1,
      rules: { wizardBook: "arcaneGrimoire", requiresAttunement: true }, copy: { attuned: true },
    }] }));
    await user.click(screen.getByRole("button", { name: "Short rest" }));
    const arcane = screen.getByRole("group", { name: "Arcane Recovery (once per long rest)" });
    expect(arcane).toHaveTextContent("includes +1 from Arcane Grimoire");
    await user.type(within(arcane).getByLabelText(/Level 1 spell slots/), "1");
    await user.type(within(arcane).getByLabelText(/Level 2 spell slots/), "1");
    expect(arcane).toHaveTextContent("3 of 3 slot levels");
    expect(changeLines(screen.getByRole("dialog", { name: "Short rest" }))).toContain("Level 2 spell slots 1 → 2 / 3");
  });

  test("Roll dN adds a rolled result, and Arcane Recovery sends the chosen slots with the rest", async () => {
    const user = userEvent.setup();
    const { recorder } = renderRest(nerisVoss, sides => sides - 1);
    await user.click(screen.getByRole("button", { name: "Short rest" }));
    const dialog = screen.getByRole("dialog", { name: "Short rest" });

    await user.click(within(dialog).getByRole("button", { name: "Roll d6 for Wizard d6" }));
    expect(within(within(dialog).getByRole("list", { name: "Hit Dice results" })).getByRole("listitem")).toHaveTextContent("d6 5");

    const arcane = within(dialog).getByRole("group", { name: "Arcane Recovery (once per long rest)" });
    await user.clear(within(arcane).getByLabelText(/Level 1 spell slots/));
    await user.type(within(arcane).getByLabelText(/Level 1 spell slots/), "1");
    expect(changeLines(dialog)).toContain("Level 1 spell slots 3 → 4 / 4");

    await user.click(within(dialog).getByRole("button", { name: "Finish short rest" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Short rest" })).not.toBeInTheDocument());
    expect(recorder.runs).toEqual([{
      kind: "rest",
      rest: {
        kind: "short", completed: true,
        hitDice: [{ poolId: `hd:${NERIS_IDS.wizard}`, roll: 5 }],
        arcaneRecovery: { classId: NERIS_IDS.wizard, slots: [{ poolId: "slot:1", amount: 1 }] },
      },
      expected: { build: 3, play: 12 },
    }]);
  });
});

describe("Long rest", () => {
  test("shows the loss of a Crown challenge unless the player confirms a conscious rest", async () => {
    const user = userEvent.setup();
    const sheet = step(knight(3, "crown"), { kind: "group", rule: "challenge", confirmed: true, targets: [{ name: "Orc", feet: 20 }] });
    const { recorder } = renderRest(sheet);
    await user.click(screen.getByRole("button", { name: "Long rest" }));
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    expect(changeLines(dialog)).toContain("Champion Challenge ends Sleep incapacitates you");
    await user.click(within(dialog).getByLabelText(/stay conscious throughout/));
    expect(changeLines(dialog)).not.toContain("Champion Challenge ends Sleep incapacitates you");
    await user.click(within(dialog).getByRole("button", { name: "Finish long rest" }));
    await waitFor(() => expect(recorder.runs[0]).toMatchObject({ kind: "rest", rest: { kind: "long", paladinAwake: true } }));
  });

  test("points a Death Knight to Runeforging after a Long Rest", async () => {
    const user = userEvent.setup();
    renderRest(knight(3, "ebon"));
    await user.click(screen.getByRole("button", { name: "Long rest" }));
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    expect(changeLines(dialog)).toContain("Runeforging Inscribe a melee weapon");
    expect(changeLines(dialog)).toContain("Change choices Replace one prepared Paladin spell");
  });

  test("lists every change and confirms one command matching the preview", async () => {
    const user = userEvent.setup();
    const tired = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [`hd:${NERIS_IDS.wizard}`]: 2 } },
    });
    const { recorder } = renderRest(tired);
    await user.click(screen.getByRole("button", { name: "Long rest" }));
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    expect(changeLines(dialog)).toEqual([
      "Hit points 29 → 40 / 40",
      "Temporary HP 4 → 0",
      "Magical Cunning 0 → 1 / 1",
      "Wizard d6 2 → 4 / 4",
      "Pact Magic (level 1) 1 → 2 / 2",
      "Level 1 spell slots 3 → 4 / 4",
      "Level 2 spell slots 1 → 3 / 3",
    ]);
    // Accessible text reads "to" rather than an arrow.
    expect(within(dialog).getAllByRole("listitem")[0]).toHaveTextContent(/29\s*→?\s*to\s*40/);

    await user.click(within(dialog).getByRole("button", { name: "Finish long rest" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Long rest" })).not.toBeInTheDocument());
    expect(recorder.runs).toEqual([{ kind: "rest", rest: { kind: "long", completed: true, dawn: true }, expected: { build: 3, play: 12 } }]);
  });
});

test("a long rest shows created slots ending and the level's normal count", async () => {
  const user = userEvent.setup();
  renderRest(reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build, features: [...nerisVoss.build.features, { id: "font" as PcFeatureId, name: "Font of Magic", category: "class", choices: [], paragraphs: [],
      classId: NERIS_IDS.wizard, source: { name: "Font of Magic", applied: ["effect.slotConversion=sorcery-points:create:2,3,5"] } }] },
    play: { ...nerisVoss.play, createdSlots: { "slot:1": 2, "slot:3": 1 } },
  }));
  await user.click(screen.getByRole("button", { name: "Long rest" }));
  const lines = changeLines(screen.getByRole("dialog", { name: "Long rest" }));
  expect(lines).toContain("Level 1 spell slots 5 → 4 / 4");
  expect(lines).toContain("Created slots end Level 1 spell slots (2)");
  // The class has no level 3 slots, so nothing is left to count.
  expect(lines).toContain("Created slots end Level 3 spell slots (1)");
  expect(lines.filter(line => line.startsWith("Level 3"))).toEqual([]);
});

describe("While a rest is being recorded", () => {
  function pendingRest(sheet = frailNeris) {
    const pending = deferred<PcCommandOutcome>();
    const { recorder } = renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, {
      sheet, run: () => pending.promise,
    });
    return { recorder, settle: (answer = applyLocally(sheet, recorder.runs[0])) => act(async () => pending.resolve(answer)) };
  }

  test("Escape and a keyboard reopen keep the new Long rest focused while the Short rest updates its preview once", async () => {
    const user = userEvent.setup();
    const { recorder, settle } = pendingRest();
    const short = screen.getByRole("button", { name: "Short rest" });
    await user.click(short);
    await user.type(screen.getByLabelText("Result for Wizard d6"), "1{Enter}");
    await user.click(screen.getByRole("button", { name: "Finish short rest" }));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(short).toHaveFocus());
    await user.tab();
    await user.keyboard("{Enter}");
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    const dawn = within(dialog).getByLabelText(/lasts past dawn/);
    await user.click(dawn);
    const finish = within(dialog).getByRole("button", { name: "Finish long rest" });
    expect(finish).toBeDisabled();
    expect(changeLines(dialog)).toContain("Hit points 36 → 40 / 40");

    await settle();
    expect(dialog).toBeInTheDocument();
    expect(dawn).toHaveFocus();
    expect(dawn).not.toBeChecked();
    expect(finish).toBeEnabled();
    expect(changeLines(dialog)).toContain("Hit points 37 → 40 / 40");
    expect(await screen.findByText(/Short rest complete.*37 of 40/)).toBeInTheDocument();
    expect(recorder.runs).toHaveLength(1);
  });

  test("a further choice in the submitted dialog survives success without opening the spellbook", async () => {
    const user = userEvent.setup();
    const sheet = structuredClone(frailNeris);
    sheet.build.classes[0].origin.applied = [WIZARD_MARK + "wizard"];
    const { recorder, settle } = pendingRest(sheet);
    await user.click(screen.getByRole("button", { name: "Long rest" }));
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    await user.click(within(dialog).getByLabelText(/Open spellbook/));
    await user.click(within(dialog).getByRole("button", { name: "Finish long rest" }));
    const dawn = within(dialog).getByLabelText(/lasts past dawn/);
    await user.click(dawn);
    await settle();
    expect(dawn).toHaveFocus();
    expect(dawn).not.toBeChecked();
    expect(changeLines(dialog)).not.toContain("Hit points 36 → 40 / 40");
    expect(recorder.runs).toMatchObject([{ rest: { kind: "long", dawn: true } }]);
  });

  async function reopenLongRest() {
    const user = userEvent.setup();
    const { recorder, settle } = pendingRest();
    const open = screen.getByRole("button", { name: "Long rest" });
    await user.click(open);
    await user.click(screen.getByRole("button", { name: "Finish long rest" }));
    await user.click(screen.getByRole("button", { name: "Close preview" }));
    await user.click(open);
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    const dawn = within(dialog).getByLabelText(/lasts past dawn/);
    await user.click(dawn);
    return { user, recorder, settle, dialog, dawn, finish: within(dialog).getByRole("button", { name: "Finish long rest" }) };
  }

  test("a late conflict updates the new preview without pinning the old rejection to it", async () => {
    const { recorder, settle, dialog, dawn, finish } = await reopenLongRest();
    await settle({ kind: "conflict", sheet: reprojectSheet(frailNeris, { currentHp: 30 }), reason: "Hit points changed" });
    expect(dialog).not.toHaveTextContent("Hit points changed");
    expect(dawn).toHaveFocus();
    expect(finish).toBeEnabled();
    expect(changeLines(dialog)).toContain("Hit points 30 → 40 / 40");
    expect(recorder.runs).toHaveLength(1);
  });

  test("a late failure still requires a sheet refresh without attaching the error to the new rest", async () => {
    const { user, recorder, settle, dialog, dawn, finish } = await reopenLongRest();
    await settle({ kind: "failed", message: "Lost connection", retryable: true });
    expect(dialog).not.toHaveTextContent("Lost connection");
    expect(dawn).toHaveFocus();
    expect(finish).toBeDisabled();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Refresh sheet" }));
    expect(recorder.refreshes).toBe(1);
    expect(recorder.runs).toHaveLength(1);
  });
});

describe("Rest conflicts (06-R2)", () => {
  test("a rejected rest says it was not applied and shows the reason and current hit points", async () => {
    const user = userEvent.setup();
    const elsewhere = reprojectSheet(nerisVoss, { currentHp: 33, revisions: { ...nerisVoss.revisions, play: 13 } });
    renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, {
      sheet: nerisVoss,
      run: () => ({ kind: "conflict", sheet: elsewhere, reason: "The character has changed." }),
    });
    await user.click(screen.getByRole("button", { name: "Long rest" }));
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    await user.click(within(dialog).getByRole("button", { name: "Finish long rest" }));
    const note = await within(dialog).findByText(/changed elsewhere/i);
    expect(note).toHaveTextContent("not applied");
    expect(note).toHaveTextContent("The character has changed.");
    expect(note).toHaveTextContent("Hit points 33 of 40.");
    expect(note).not.toHaveTextContent(/complete/i);
  });
});

describe("Optional short-rest recovery", () => {
  const points = "points" as PcManualPoolId;
  const use = "restore" as PcManualPoolId;
  const source = { name: "Sorcerous Restoration" };
  const classId = NERIS_IDS.wizard;
  const character = (spent: number, paid = 0) => reprojectSheet(nerisVoss, {
    build: { ...nerisVoss.build, pools: [...nerisVoss.build.pools,
      { id: points, source, label: "Sorcery Points", capacity: 4, scaling: { kind: "fixed", amount: 4, classId },
        recovery: [{ on: "short", kind: "optional", allowance: "restore", levelFactor: 0.5 }] },
      { id: use, source, label: source.name, capacity: 1, resourceKey: "restore",
        scaling: { kind: "fixed", amount: 1, classId }, recovery: [{ on: "long", kind: "all" }] },
    ] },
    play: { ...nerisVoss.play, spent: { [points]: spent, [use]: paid } },
  });

  test.each([false, true])("preview and submit agree when selected is %s", async selected => {
    const user = userEvent.setup();
    const { recorder } = renderRest(character(3));
    await user.click(screen.getByRole("button", { name: "Short rest" }));
    const dialog = screen.getByRole("dialog");
    const choice = within(dialog).getByRole("checkbox", { name: /Sorcerous Restoration.*2 Sorcery Points/ });
    expect(choice).not.toBeChecked();
    expect(changeLines(dialog).join()).not.toMatch(/Sorcer/);
    if (selected) await user.click(choice);
    expect(changeLines(dialog).filter(line => line.startsWith("Sorcer"))).toEqual(selected
      ? ["Sorcery Points 1 → 3 / 4", "Sorcerous Restoration 1 → 0 / 1"]
      : []);
    await user.click(within(dialog).getByRole("button", { name: "Finish short rest" }));
    expect(recorder.runs).toEqual([{ kind: "rest", expected: { build: 3, play: 12 },
      rest: { kind: "short", completed: true, ...(selected && { optional: [use] }) } }]);
  });

  test.each([[0, 0, /Nothing to recover/], [3, 1, /Already used/]] as const)(
    "explains why recovery is disabled with %i points spent and %i uses spent", async (spent, paid, reason) => {
      const user = userEvent.setup();
      renderRest(character(spent, paid));
      await user.click(screen.getByRole("button", { name: "Short rest" }));
      expect(screen.getByRole("checkbox", { name: reason })).toBeDisabled();
    },
  );
});
