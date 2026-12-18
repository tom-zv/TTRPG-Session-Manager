import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { normalizeEffects } from "shared/domain/encounters/dnd5e/combat/legacyConditions.js";
import { normalizeRoster } from "shared/domain/encounters/dnd5e/combat/roster.js";
import { state } from "shared/domain/encounters/dnd5e/testSupport.js";
import { TrackingForm } from "./TrackingForm.js";
import type { Board } from "./useEffectPicker.js";

test("a dead source is named as dead and stays selectable, unlike one that left the encounter", async () => {
  const roster = normalizeRoster(state(3));
  const effects = changeEffects(normalizeEffects(roster), roster, { type: "apply", source: 0,
    targets: [{ instanceId: 1 }], preset: { name: "Breath", conditions: [{ name: "paralyzed" }] } })!;
  const [dragon, ...rest] = roster.entityStates.map((member, id) => ({ ...member, name: ["Dragon", "Seren", "Guard"][id] }));
  const board = (members: object[]) => ({
    targets: { members: rest }, members, effects, viewer: { isGm: true, userId: 1, campaignId: 1 },
  }) as unknown as Board;
  const props = { app: effects.applications[0], send: vi.fn(), cancel: vi.fn() };
  const { rerender } = render(<TrackingForm {...props} board={board([{ ...dragon, inGrave: true }, ...rest])} />);
  const source = screen.getByLabelText("Application source");
  expect(source).toHaveDisplayValue("Dragon (dead)");
  expect(screen.queryByText("Unavailable source")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  const user = userEvent.setup();
  await user.selectOptions(source, "Guard");
  expect(screen.getByRole("button", { name: "Save tracking" })).toBeEnabled();
  await user.selectOptions(source, "Dragon (dead)");
  expect(screen.getByRole("button", { name: "Save tracking" })).toBeDisabled();
  rerender(<TrackingForm {...props} board={board(rest)} />);
  expect(source).toHaveDisplayValue("Unavailable source");
});

test("a displayed dead source cannot take new concentration, while other edits still save", async () => {
  const roster = normalizeRoster(state(3));
  const effects = changeEffects(normalizeEffects(roster), roster, { type: "apply", source: 0,
    targets: [{ instanceId: 1 }], preset: { name: "Breath", conditions: [{ name: "paralyzed" }] } })!;
  const [dragon, ...rest] = roster.entityStates.map((member, id) => ({ ...member, name: ["Dragon", "Seren", "Guard"][id] }));
  const board = { targets: { members: rest }, members: [{ ...dragon, inGrave: true }, ...rest], effects,
    viewer: { isGm: false, userId: 2, campaignId: 1 } } as unknown as Board;
  const send = vi.fn();
  const user = userEvent.setup();
  render(<TrackingForm board={board} app={effects.applications[0]} send={send} cancel={vi.fn()} />);
  await user.selectOptions(screen.getByLabelText("Concentration"), "Required");
  expect(screen.getByRole("alert")).toHaveTextContent("Concentration needs a source in play");
  expect(screen.getByRole("button", { name: "Save tracking" })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText("Concentration"), "Use base concentration");
  await user.type(screen.getByLabelText("Reference"), "page 9");
  await user.click(screen.getByRole("button", { name: "Save tracking" }));
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ type: "edit", overrides: { reference: "page 9" } }));
});
