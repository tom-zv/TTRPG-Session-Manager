import { screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, test } from "vitest";
import type { PcClassId, PcManualPoolId, PcPoolDefinition, PcSheet } from "shared/DTO/pcSheets/types.js";
import { installLayoutApis, installMatchMedia } from "src/test/fakes/matchMedia.js";
import { PcSheetFrame } from "../PcSheetFrame.js";
import { NERIS_IDS, nerisVoss, reprojectSheet } from "../testSupport/fixtures.js";
import { renderSheet } from "../testSupport/renderSheet.js";

beforeEach(() => {
  installMatchMedia(1280);
  installLayoutApis();
});

const poolId = (id: string) => id as PcManualPoolId;
const pool = (id: string, label: string, capacity: number, recovery: PcPoolDefinition["recovery"], more: Partial<PcPoolDefinition> = {}): PcPoolDefinition =>
  ({ id: poolId(id), label, capacity, source: { name: label }, recovery, ...more });
const ofWizard = (amount: number, resourceKey: string): Partial<PcPoolDefinition> =>
  ({ resourceKey, scaling: { kind: "fixed", amount, classId: NERIS_IDS.wizard as PcClassId } });

const withPools = (pools: PcPoolDefinition[], spent: Record<string, number>, sheet = nerisVoss) => reprojectSheet(sheet, {
  build: { ...sheet.build, pools: [...sheet.build.pools, ...pools] },
  play: { ...sheet.play, spent: { ...sheet.play.spent, ...spent } },
});

async function openRest(sheet: PcSheet, name: "Short rest" | "Long rest") {
  const user = userEvent.setup();
  const { recorder } = renderSheet(<PcSheetFrame layout="wide" tab="play" onTabChange={() => {}} />, { sheet });
  await user.click(screen.getByRole("button", { name }));
  return { user, recorder, dialog: screen.getByRole("dialog", { name }) };
}

const summary = (dialog: HTMLElement) => within(dialog).queryByText(/^Stays spent · \d+$/);
const text = (node: HTMLElement) => (node.textContent ?? "").replace(/\s+/g, " ").trim();
const row = (dialog: HTMLElement, label: string) => {
  const list = within(dialog).getByRole("list", { name: "Stays spent" });
  const found = within(list).queryAllByRole("listitem").find(item => text(item).startsWith(label));
  return found && text(found).slice(label.length);
};

describe("Stays spent", () => {
  const sorcery = [
    pool("points", "Sorcery Points", 4, [{ on: "long", kind: "all" }, { on: "short", kind: "optional", allowance: "restoration", levelFactor: 0.5 }], ofWizard(4, "points")),
    pool("restoration", "Sorcerous Restoration", 1, [{ on: "long", kind: "all" }], ofWizard(1, "restoration")),
    pool("omens", "Omens", 3, []),
  ];

  test("starts collapsed, follows an optional recovery and leaves the rest as previewed", async () => {
    const { user, recorder, dialog } = await openRest(withPools(sorcery, { points: 4, omens: 2 }), "Short rest");
    const before = Number(summary(dialog)!.textContent!.split("· ")[1]);
    expect(within(dialog).queryByRole("list", { name: "Stays spent" })).not.toBeInTheDocument();

    await user.click(summary(dialog)!);
    expect(row(dialog, "Magical Cunning")).toBe("All on long rest 0 / 1");
    expect(row(dialog, "Sorcery Points")).toBe("Available above: Sorcerous Restoration · All on long rest 0 / 4");
    expect(row(dialog, "Omens")).toBe("Tracked by hand · no automatic recovery 1 / 3");
    // Pact Magic refills on this rest, and an unspent counter has nothing to explain.
    expect(row(dialog, "Pact Magic")).toBeUndefined();
    expect(row(dialog, "Sorcerous Restoration")).toBeUndefined();

    const choice = within(dialog).getByRole("checkbox", { name: /Use Sorcerous Restoration/ });
    await user.click(choice);
    expect(row(dialog, "Sorcery Points")).toBeUndefined();
    expect(summary(dialog)).toHaveTextContent(`Stays spent · ${before - 1}`);
    await user.click(choice);
    expect(row(dialog, "Sorcery Points")).toContain("Available above");
    expect(recorder.runs).toEqual([]);

    await user.click(within(dialog).getByRole("button", { name: "Finish short rest" }));
    await waitFor(() => expect(recorder.runs).toEqual([{ kind: "rest", rest: { kind: "short", completed: true }, expected: { build: 3, play: 12 } }]));
  });

  test("a used allowance leaves only the long rest", async () => {
    const { user, dialog } = await openRest(withPools(sorcery, { points: 4, restoration: 1 }), "Short rest");
    await user.click(summary(dialog)!);
    expect(row(dialog, "Sorcery Points")).toBe("All on long rest 0 / 4");
    expect(row(dialog, "Sorcerous Restoration")).toBe("All on long rest 0 / 1");
  });

  test("Arcane Recovery is offered only while its budget lasts", async () => {
    const { user, dialog } = await openRest(nerisVoss, "Short rest");
    await user.click(summary(dialog)!);
    expect(row(dialog, "Level 1 spell slots")).toContain("Available above: Arcane Recovery · All on long rest");
    await user.type(within(dialog).getByLabelText(/Level 2 spell slots/), "1");
    expect(row(dialog, "Level 2 spell slots")).toBeUndefined();
    expect(row(dialog, "Level 1 spell slots")).toBe("All on long rest 3 / 4");
  });

  test("names a chosen amount with its condition, and combat start", async () => {
    const { user, dialog } = await openRest(withPools([
      pool("ward", "Ward", 4, [{ on: "short", kind: "choice", amount: 2, condition: "in sunlight" }, { on: "initiative", kind: "floor", amount: 3 }]),
    ], { ward: 3 }), "Short rest");
    await user.click(summary(dialog)!);
    expect(row(dialog, "Ward")).toBe("Available above: Choose recoveries (in sunlight) · Refill to 3 at combat start 1 / 4");
  });

  test("a long rest lists what waits for dawn, a short rest or the player", async () => {
    const { user, dialog } = await openRest(withPools([
      pool("dawn", "Dawn Charm", 1, [{ on: "dawn", kind: "manual" }]),
      pool("breath", "Breath", 1, [{ on: "short", kind: "all" }]),
      pool("moon", "Moon Gift", 1, [{ on: "manual", kind: "manual", description: "At the new moon" }]),
      pool("late", "Late Gift", 1, [{ on: "long", kind: "all", fromLevel: 15 }], ofWizard(1, "late")),
    ], { dawn: 1, breath: 1, moon: 1, late: 1 }), "Long rest");
    await user.click(summary(dialog)!);
    expect(summary(dialog)).toHaveTextContent("Stays spent · 3");
    expect(row(dialog, "Breath")).toBe("All on short rest 0 / 1");
    expect(row(dialog, "Moon Gift")).toBe("No automatic recovery · At the new moon 0 / 1");
    expect(row(dialog, "Late Gift")).toBe("All on long rest from class level 15 0 / 1");

    await user.click(within(dialog).getByLabelText("The rest lasts past dawn"));
    expect(row(dialog, "Dawn Charm")).toBe("Available above: The rest lasts past dawn 0 / 1");
  });

  test("is absent when nothing stays spent", async () => {
    const { dialog } = await openRest(nerisVoss, "Long rest");
    expect(summary(dialog)).not.toBeInTheDocument();
  });

  test("says that item charges are not in the list", async () => {
    const { user, dialog } = await openRest(reprojectSheet(nerisVoss, {
      inventory: [{ name: "Wand", itemId: 9, rowId: "wand", quantity: 1, copy: { charges: { current: 1, max: 7 } } }],
    }), "Short rest");
    await user.click(summary(dialog)!);
    expect(dialog).toHaveTextContent("Item charges are not listed.");
  });
});
