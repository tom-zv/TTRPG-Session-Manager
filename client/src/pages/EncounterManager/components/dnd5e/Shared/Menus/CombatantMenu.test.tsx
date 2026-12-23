import { QueryClient } from "@tanstack/react-query";
import { screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { http } from "msw";
import { expect, test, vi } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { json } from "src/test/msw/handlers.js";
import { server } from "src/test/msw/server.js";
import { renderWithProviders } from "src/test/render.js";
import { rosterSlots } from "../GroupRow.js";
import { CombatantMenu } from "./CombatantMenu.js";

const member = (role: DnD5eEntity["role"]): DnD5eEntity => ({
  ...entity({ instanceId: 1, templateId: 5, displayName: "Wolf 1", displayNameSource: "automatic" }),
  name: "Wolf", role, createdAt: "", ac: 12, hp: 11, speeds: { walk: 40 }, size: "medium", alignment: "neutral",
  controllerUserIds: [], abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  source: "homebrew", imported: false, locallyEdited: false,
});

function open(role: DnD5eEntity["role"], saved?: DnD5eEntity["publicIdentity"]) {
  installLayoutApis();
  server.use(http.get("/api/users", () => json({ users: [] })));
  const wolf = { ...member(role), publicIdentity: saved };
  const transmit = vi.fn(async () => {});
  const actions = DnD5eEncounterActions.create(new QueryClient(), 1, transmit);
  const anchor = document.createElement("div");
  const trigger = document.createElement("button");
  document.body.append(anchor, trigger);
  renderWithProviders(<CombatantMenu id="menu" entity={wolf} actions={actions} showMoveToGrave={false}
    roster={{ version: 4, slots: rosterSlots([wolf]), index: 0, share: vi.fn() }}
    anchorRef={{ current: anchor }} triggerRef={{ current: trigger }} onClose={() => undefined} />);
  return { user: userEvent.setup(), transmit };
}

// Prep and any board without targets or pins: only what can be done there is offered.
test("without a board the menu offers Hide and Edit, and Edit keeps the all-copies settings for an NPC", async () => {
  const { user } = open("npc");
  const dialog = screen.getByRole("dialog", { name: "Actions for Wolf 1" });
  expect(within(dialog).getAllByRole("button").map(button => button.textContent)).toEqual(["Hide from players", "Edit combatant"]);
  await user.click(within(dialog).getByRole("button", { name: "Edit combatant" }));
  expect(screen.getByLabelText("Public name")).toBeVisible();
  expect(screen.getByRole("region", { name: "All copies of Wolf" })).toHaveTextContent(/also changes other encounters/);
  expect(screen.getByRole("switch", { name: /death saves/i })).toBeVisible();
});

test("a PC cannot be disguised, but a nickname is still a public name", async () => {
  const { user, transmit } = open("pc");
  await user.click(screen.getByRole("button", { name: "Edit combatant" }));
  await user.type(screen.getByLabelText("Public name"), "!");
  expect(screen.queryByRole("checkbox", { name: /Disguise creature/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(transmit).toHaveBeenCalledWith({ type: "roster", values: { expectedVersion: 4, command: { type: "identity", instanceId: 1, name: "Wolf 1!" } } });
});

test.each([
  ["a copy that was never disguised", undefined],
  ["a revealed copy that keeps this icon for the Library", { disguised: false, icon: "GiChest" }],
])("a public name and the chosen disguise icon are saved together on just this copy: %s", async (_name, saved) => {
  const { user, transmit } = open("creature", saved);
  await user.click(screen.getByRole("button", { name: "Edit combatant" }));
  await user.clear(screen.getByLabelText("Public name"));
  await user.type(screen.getByLabelText("Public name"), "Chest");
  // Nothing shows as chosen that the save would not keep.
  expect(screen.getByRole("button", { name: "Chest" })).toHaveAttribute("aria-pressed", "false");
  await user.click(screen.getByRole("button", { name: "Chest" }));
  expect(screen.getByRole("button", { name: "Chest", pressed: true })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save" }));
  expect(transmit).toHaveBeenCalledWith({ type: "roster", values: { expectedVersion: 4, command: {
    type: "identity", instanceId: 1, name: "Chest", icon: "GiChest",
  } } });
});
