import { QueryClient } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { creatureArmor } from "shared/domain/encounters/dnd5e/combat/armorNow.js";
import { entity as entityState } from "shared/domain/encounters/dnd5e/testSupport.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import type { CombatTargets } from "../../../../hooks/useCombatTargets.js";
import { DnD5eEntityRow } from "./DnD5eEntityRow.js";

const bram: DnD5eEntity = {
  ...entityState({ templateId: 11 }),
  name: "Bram",
  createdAt: "2026-01-01T00:00:00.000Z",
  role: "pc",
  ac: 16,
  hp: 33,
  speeds: { walk: 30 },
  size: "medium",
  alignment: "neutral",
  abilityScores: { str: 10, dex: 14, con: 12, int: 8, wis: 10, cha: 10 },
  source: "homebrew",
  imported: false,
  locallyEdited: false,
  controllerUserIds: [],
};

function mountRow(entity: DnD5eEntity, targets?: CombatTargets) {
  const transmit = vi.fn(async () => {});
  const select = vi.fn();
  const pin = vi.fn();
  render(
    <DnD5eEntityRow
      entity={entity}
      isActive
      isSelected
      mode="live"
      actions={DnD5eEncounterActions.create(new QueryClient(), 1, transmit)}
      onRemove={vi.fn()}
      onSelect={select}
      onTogglePin={pin}
      actionSource={{ kind: "unknown" }}
      targets={targets}
      canAdjustHp
    />
  );
  return { user: userEvent.setup(), transmit, select, pin };
}

test("keyboard inspection and pinning stay separate from HP edits", async () => {
  const displayName = "Bram of the Northern Isles and the Long Winter";
  const begin = vi.fn();
  const targets = { ids: [], members: [], begin, toggle: vi.fn(), draft: undefined } as unknown as CombatTargets;
  const { user, select, pin } = mountRow({ ...bram, displayName }, targets);
  expect(screen.getByTitle(displayName)).toHaveTextContent(displayName);
  await user.tab();
  await user.keyboard("{Enter} ");
  expect(select.mock.calls).toEqual([[bram.instanceId], [bram.instanceId]]);
  select.mockClear();
  await user.click(screen.getByRole("button", { name: `Deal damage to ${displayName}` }));
  expect(begin).toHaveBeenCalledWith("damage", bram.instanceId, "", undefined);
  expect(select).not.toHaveBeenCalled();
  expect(pin).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Pin entity" }));
  expect(pin).toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});

test("while the GM cannot edit, damage and heal stand disabled and no amount field appears", () => {
  mountRow(bram);
  expect(screen.getByRole("button", { name: "Deal damage to Bram" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Heal Bram" })).toBeDisabled();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("a dying NPC's pip changes saves without selecting the row", async () => {
  const { user, transmit, select } = mountRow({
    ...bram, role: "npc", currentHp: 0, settings: { combat: { deathSaves: true } },
  });
  await user.click(screen.getByRole("button", { name: /set successes to 1/i }));
  expect(transmit).toHaveBeenCalledWith(expect.objectContaining({ type: "setDeathSaves" }));
  expect(select).not.toHaveBeenCalled();
});

test("the GM types an Armor Class for this fight in its card, and goes back to the calculated one", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const card = creatureArmor(bram, [], 19);
  const { user, transmit, select } = mountRow({ ...bram, ac: card.total, typedAc: 19, armorCard: card });
  await user.click(screen.getByRole("button", { name: "Armor Class 19" }));
  expect(screen.getByText(/calculated 16/)).toBeVisible();
  await user.type(screen.getByRole("textbox", { name: "Armor Class for this fight" }), "21{Enter}");
  expect(transmit).toHaveBeenLastCalledWith({ type: "setArmorClass", values: { targetId: bram.instanceId, ac: 21 } });
  await user.click(screen.getByRole("button", { name: "Use calculated" }));
  expect(transmit).toHaveBeenLastCalledWith({ type: "setArmorClass", values: { targetId: bram.instanceId, ac: null } });
  expect(select).not.toHaveBeenCalled();
});

test.each([true, undefined])("the own maximum is said to stay on the sheet for the one copy that the sheet belongs to (%s)", async ownsSheet => {
  render(<DnD5eEntityRow entity={{ ...bram, ...(ownsSheet && { ownsSheet }) }} isActive isSelected mode="live" gmView canMutate
    actions={DnD5eEncounterActions.create(new QueryClient(), 1, vi.fn(async () => {}))} onRemove={vi.fn()} onSelect={vi.fn()} actionSource={{ kind: "unknown" }} canAdjustHp />);
  await userEvent.click(screen.getByRole("button", { name: /maximum Hit Points$/ }));
  expect(screen.getByLabelText("Own maximum Hit Points")).toBeInTheDocument();
  expect(screen.queryAllByText("Stays on their sheet after the fight.")).toHaveLength(ownsSheet ? 1 : 0);
});
