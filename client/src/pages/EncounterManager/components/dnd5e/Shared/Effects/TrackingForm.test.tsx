import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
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
      members: seen, basis: { entities: seen }, effects, viewer: { isGm: hidden === undefined, userId: 1, campaignId: 1 } } as unknown as Board} />;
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

const timing = () => screen.getByLabelText(/^Damage timing/);

test("a damage timing is only ever chosen by the GM: another edit sends none, and choosing the one it has sends none either", async () => {
  const { breath, send, show, user } = edited();
  render(show(breath));
  expect(timing()).toHaveDisplayValue("No timing");
  await user.type(screen.getByLabelText("Reference"), "page 9");
  await user.selectOptions(timing(), "End of Dragon’s turn");
  await user.selectOptions(timing(), "No timing");
  await user.click(saveButton());
  expect(send.mock.lastCall![0]).toMatchObject({ type: "edit", overrides: { reference: "page 9" } });
  expect(send.mock.lastCall![0].overrides.damageTiming).toBeUndefined();
});

test("a timing is set, kept by another edit, and switched off", async () => {
  const { roster, breath, send, show, user } = edited();
  const view = render(show(breath));
  await user.selectOptions(timing(), "Start of each target’s turn");
  await user.click(saveButton());
  const command = send.mock.lastCall![0];
  expect(command).toMatchObject({ overrides: { damageTiming: { anchor: "target", boundary: "start" } } });
  const next = changeEffects(breath, roster, command)!;
  expect(next.applications[0].snapshot.damageTiming).toEqual({ anchor: "target", boundary: "start" });
  view.unmount();
  const again = render(show(next));
  expect(timing()).toHaveDisplayValue("Start of each target’s turn");
  await user.type(screen.getByLabelText("Reference"), "page 9");
  await user.click(saveButton());
  const kept = changeEffects(next, roster, send.mock.lastCall![0])!;
  expect(kept.applications[0].snapshot.damageTiming).toEqual({ anchor: "target", boundary: "start" });
  again.unmount();
  render(show(kept));
  await user.selectOptions(timing(), "No timing");
  await user.click(saveButton());
  expect(send.mock.lastCall![0]).toMatchObject({ overrides: { damageTiming: null } });
  expect(changeEffects(kept, roster, send.mock.lastCall![0])!.applications[0].snapshot.damageTiming).toBeUndefined();
});

test("the GM gives a running effect a change to a number, another edit sends none, and taking it back leaves nothing", async () => {
  const { roster, breath, send, show, user } = edited();
  render(show(breath));
  await user.click(screen.getByRole("button", { name: "Add a change" }));
  await user.clear(screen.getByLabelText("Number"));
  expect(saveButton()).toBeDisabled();
  await user.type(screen.getByLabelText("Number"), "-2");
  await user.click(saveButton());
  const command = send.mock.lastCall![0];
  expect(command).toMatchObject({ type: "edit", overrides: { changes: [{ kind: "add", to: "ac", amount: -2 }] } });
  expect(changeEffects(breath, roster, command)!.applications[0].snapshot.changes).toEqual([{ kind: "add", to: "ac", amount: -2 }]);
  await user.click(screen.getByRole("button", { name: "Remove AC −2" }));
  await user.type(screen.getByLabelText("Reference"), "page 9");
  await user.click(saveButton());
  expect(send.mock.lastCall![0].overrides.changes).toBeUndefined();
});

test("without a creature as source only the targets' own turns can be chosen, and a player is offered nothing", async () => {
  const { breath, show, user } = edited();
  const view = render(show(breath));
  await user.selectOptions(timing(), "End of Dragon’s turn");
  await user.click(screen.getByRole("button", { name: "Set manual tracking" }));
  expect(timing()).toHaveDisplayValue("No timing");
  expect(screen.getByRole("option", { name: "End of the source’s turn" })).toBeDisabled();
  expect(screen.getByRole("option", { name: "End of each target’s turn" })).toBeEnabled();
  view.unmount();
  render(show(breath, 3, null));
  expect(screen.queryByLabelText(/^Damage timing/)).toBeNull();
});

describe("an effect with a damage timing on its source's turn", () => {
  const anchored = () => {
    const { roster, breath, ...rest } = edited();
    const [app] = breath.applications;
    return { ...rest, roster, app, timed: changeEffects(breath, roster, { type: "edit", applicationId: app.id, revision: app.revision,
      overrides: { damageTiming: { anchor: "source", boundary: "start" } } })! };
  };

  test.each([["the button", "manual"], ["Manual", "manual"], ["Environment", "environment"]])(
    "is taken off its source by a player through %s, with no word of the timing in the form or the request", async (way, source) => {
      const { roster, timed, send, show, user } = anchored();
      render(show(timed, 3, null));
      if (way === "the button") await user.click(screen.getByRole("button", { name: "Set manual tracking" }));
      else await user.selectOptions(screen.getByLabelText("Application source"), way);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.body).not.toHaveTextContent(/timing.*damage|damage timing/i);
      await user.click(saveButton());
      const command = send.mock.lastCall![0];
      expect(command).toMatchObject({ type: "edit", source });
      expect(command.overrides).not.toHaveProperty("damageTiming");
      expect(changeEffects(timed, roster, command)!.applications[0].snapshot).not.toHaveProperty("damageTiming");
    });

  test("shows the GM No timing once the source is no combatant, and its own again when one is back", async () => {
    const { timed, send, show, user } = anchored();
    render(show(timed));
    const source = screen.getByLabelText("Application source");
    expect(timing()).toHaveDisplayValue("Start of Dragon’s turn");
    await user.selectOptions(timing(), "End of Dragon’s turn");
    await user.selectOptions(source, "Environment");
    expect(timing()).toHaveDisplayValue("No timing");
    await user.selectOptions(source, "Seren");
    expect(timing()).toHaveDisplayValue("End of Seren’s turn");
    await user.selectOptions(source, "Environment");
    await user.click(saveButton());
    expect(send.mock.lastCall![0]).toMatchObject({ source: "environment" });
    expect(send.mock.lastCall![0].overrides).not.toHaveProperty("damageTiming");
  });
});
