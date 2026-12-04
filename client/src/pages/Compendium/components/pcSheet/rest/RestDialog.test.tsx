import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const renderRest = (sheet: PcSheet) =>
  renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet });

// CON 6 (−2): a roll of 1 on a d6 would heal −1 without the 2024 minimum of 1 per die.
const frailNeris = reprojectSheet(nerisVoss, {
  entity: { ...nerisVoss.entity, abilityScores: { ...nerisVoss.entity.abilityScores, con: 6 } },
  currentHp: 36,
});

describe("Short rest", () => {
  test("applies the minimum per die, stops at maximum HP and sends exactly the previewed selection", async () => {
    const user = userEvent.setup();
    const { recorder } = renderRest(frailNeris);
    await user.click(screen.getByRole("button", { name: "Short rest" }));
    const dialog = screen.getByRole("dialog", { name: "Short rest" });
    expect(dialog).toHaveTextContent("Each die heals its roll −2 (Constitution), minimum 1 per die");

    await user.type(within(dialog).getByLabelText("Result for Wizard d6"), "1");
    await user.click(within(dialog).getByRole("button", { name: "Add Wizard d6 result" }));
    const changes = within(dialog).getByRole("region", { name: "Changes" });
    expect(changes).toHaveTextContent("Hit points: 36 → 37 of 40");

    await user.type(within(dialog).getByLabelText("Result for Warlock d8"), "8");
    await user.click(within(dialog).getByRole("button", { name: "Add Warlock d8 result" }));
    expect(changes).toHaveTextContent("Hit points: 36 → 40 of 40");
    expect(changes).toHaveTextContent("Pact Magic (level 1): 1 → 2 of 2");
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
});

describe("Long rest", () => {
  test("lists every change and confirms one command matching the preview", async () => {
    const user = userEvent.setup();
    const tired = reprojectSheet(nerisVoss, {
      play: { ...nerisVoss.play, spent: { ...nerisVoss.play.spent, [`hd:${NERIS_IDS.wizard}`]: 2 } },
    });
    const { recorder } = renderRest(tired);
    await user.click(screen.getByRole("button", { name: "Long rest" }));
    const dialog = screen.getByRole("dialog", { name: "Long rest" });
    const changes = within(within(dialog).getByRole("region", { name: "Changes" }).querySelector("ul") as HTMLElement)
      .getAllByRole("listitem").map(item => item.textContent);
    expect(changes).toEqual([
      "Hit points: 29 → 40 of 40",
      "Temporary HP: 4 → 0",
      "Magical Cunning: 0 → 1 of 1",
      "Wizard d6: 2 → 4 of 4",
      "Pact Magic (level 1): 1 → 2 of 2",
      "Level 1 spell slots: 3 → 4 of 4",
      "Level 2 spell slots: 1 → 3 of 3",
    ]);

    await user.click(within(dialog).getByRole("button", { name: "Finish long rest" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Long rest" })).not.toBeInTheDocument());
    expect(recorder.runs).toEqual([{ kind: "rest", rest: { kind: "long", completed: true }, expected: { build: 3, play: 12 } }]);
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
