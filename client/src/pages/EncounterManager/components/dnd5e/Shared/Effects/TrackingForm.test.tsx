import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { changeEffects } from "shared/domain/encounters/dnd5e/combat/applications.js";
import type { EffectsState } from "shared/domain/encounters/dnd5e/combat/effectsState.js";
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
    targets: { members: rest, seen: { version: 3, play: 3 } }, members, effects, viewer: { isGm: true, userId: 1, campaignId: 1 },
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
  const board = { targets: { members: rest, seen: { version: 3, play: 3 } }, members: [{ ...dragon, inGrave: true }, ...rest], effects,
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

/** Dragon breathes on Guard and concentrates on something else as well. */
function edited() {
  const roster = normalizeRoster(state(3));
  const names = ["Dragon", "Seren", "Guard"];
  const members = roster.entityStates.map((member, id) => ({ ...member, name: names[id] }));
  const apply = (effects: EffectsState, name: string, concentration = true) => changeEffects(effects, roster, { type: "apply",
    source: 0, targets: [{ instanceId: 2 }], preset: { name, concentration }, concentration: "replace" })!;
  const breath = apply(normalizeEffects(roster), "Breath", false);
  const send = vi.fn();
  /** The GM's form, or a player's when `hidden` is given: the creature they cannot see, or null for none. */
  const show = (effects: EffectsState, version = 3, hidden?: number | null) => {
    const seen = members.filter(m => m.instanceId !== hidden);
    return <TrackingForm app={effects.applications[0]} send={send} cancel={vi.fn()} board={{ targets: { members: seen, version, seen: { version, play: version } },
      members: seen, effects, viewer: { isGm: hidden === undefined, userId: 1, campaignId: 1 } } as unknown as Board} />;
  };
  return { roster, apply, breath, send, show, user: userEvent.setup() };
}
const saveButton = () => screen.getByRole("button", { name: "Save tracking" });

test("a source the user did not touch follows the effect and is not sent as a change", async () => {
  const { roster, breath, send, show, user } = edited();
  const view = render(show(breath));
  await user.type(screen.getByLabelText("Reference"), "page 9");
  const app = breath.applications[0];
  view.rerender(show(changeEffects(breath, roster, { type: "edit", applicationId: app.id, revision: app.revision, source: 1 })!));
  expect(screen.getByLabelText("Application source")).toHaveDisplayValue("Seren");
  await user.click(saveButton());
  expect(send).toHaveBeenCalledWith({ type: "edit", applicationId: app.id, revision: app.revision + 1, overrides: { reference: "page 9" } });
});

test("a replacement chosen against one concentration must be chosen again once another took its place", async () => {
  const { apply, breath, send, show, user } = edited();
  const hold = apply(breath, "Hold");
  const view = render(show(hold));
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  expect(screen.getByText("Replacing ends Hold on Guard.")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Replace concentration" }));
  expect(saveButton()).toBeEnabled();
  const fog = apply(hold, "Fog");
  view.rerender(show(fog));
  expect(screen.getByRole("alert")).toHaveTextContent("Concentration changed. Choose again.");
  expect(saveButton()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Replace concentration" }));
  await user.click(saveButton());
  const now = fog.applications[1];
  expect(send).toHaveBeenCalledWith(expect.objectContaining({ concentration: "replace",
    replaces: { source: 0, manual: false, applications: [{ id: now.id, recipients: now.recipients.map(r => r.id) }] } }));
});

test("a replacement chosen for one source does not follow the effect to another that concentrates just the same", async () => {
  const { roster, breath, send, show, user } = edited();
  const legacy = { ...breath, manualConcentration: [0, 1] };
  const view = render(show(legacy));
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  await user.click(screen.getByRole("button", { name: "Replace concentration" }));
  const app = legacy.applications[0];
  view.rerender(show(changeEffects(legacy, roster, { type: "edit", applicationId: app.id, revision: app.revision, source: 1 })!, 4));
  expect(screen.getByRole("alert")).toHaveTextContent("Source changed. Choose again.");
  expect(saveButton()).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "Replace concentration" }));
  await user.click(saveButton());
  expect(send).toHaveBeenCalledWith({ type: "edit", applicationId: app.id, revision: app.revision + 1, overrides: { concentration: true },
    concentration: "replace", replaces: { source: 1, manual: true, applications: [] } });
});

test.each([true, false])("a player's replacement names nothing and lasts for one board only (other target hidden %s)", async hide => {
  const { apply, roster, breath, send, show, user } = edited();
  const hold = apply(breath, "Hold");
  const bound = changeEffects(hold, roster, { type: "apply", source: 0, targets: [{ instanceId: 1 }],
    preset: { name: "Trapped", endsWhen: ["sourceConcentrationEnds"] } })!;
  const board = (effects: EffectsState, version: number) => show(effects, version, hide ? 1 : null);
  const view = render(board(hold, 3));
  await user.selectOptions(screen.getByLabelText("Concentration"), "true");
  expect(screen.queryByText(/Replacing ends/)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Replace concentration" }));
  expect(saveButton()).toBeEnabled();
  for (const [effects, version] of [[bound, 4], [hold, 5]] as const) {
    view.rerender(board(effects, version));
    expect(screen.getByRole("alert")).toHaveTextContent("Choose how to handle concentration.");
    expect(saveButton()).toBeDisabled();
  }
  await user.click(screen.getByRole("button", { name: "Replace concentration" }));
  await user.click(saveButton());
  expect(send).toHaveBeenCalledWith({ type: "edit", applicationId: 1, revision: 1, overrides: { concentration: true }, concentration: "replace" });
});
