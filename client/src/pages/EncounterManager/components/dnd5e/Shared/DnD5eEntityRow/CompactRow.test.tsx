import { QueryClient } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity as entityState } from "shared/domain/encounters/dnd5e/testSupport.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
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

function mountRow(entity: DnD5eEntity, hpDisplay: "exact" | "status" | "hidden" = "exact") {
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
      guardSelfDamage={false}
      canMutate={hpDisplay === "exact"}
      canAdjustHp
      hpDisplay={hpDisplay}
    />
  );
  return { user: userEvent.setup(), transmit, select, pin };
}

test("keyboard inspection and pinning stay separate from inline edits", async () => {
  const displayName = "Bram of the Northern Isles and the Long Winter";
  const { user, select, pin, transmit } = mountRow({ ...bram, displayName });
  expect(screen.getByTitle(displayName)).toHaveTextContent(displayName);
  await user.tab();
  await user.keyboard("{Enter} ");
  expect(select.mock.calls).toEqual([[bram.instanceId], [bram.instanceId]]);
  select.mockClear();
  await user.click(screen.getByLabelText(/^Current HP/));
  await user.click(screen.getByLabelText("HP amount"));
  await user.keyboard("{Enter}");
  expect(transmit).toHaveBeenCalledWith(expect.objectContaining({ type: "damage" }));
  expect(select).not.toHaveBeenCalled();
  expect(pin).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Pin entity" }));
  expect(pin).toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});

test("a dying NPC's pip changes saves without selecting the row", async () => {
  const { user, transmit, select } = mountRow({
    ...bram, role: "npc", currentHp: 0, settings: { combat: { deathSaves: true } },
  });
  await user.click(screen.getByRole("button", { name: /set successes to 1/i }));
  expect(transmit).toHaveBeenCalledWith(expect.objectContaining({ type: "setDeathSaves" }));
  expect(select).not.toHaveBeenCalled();
});

test.each(["status", "hidden"] as const)("a %s creature reveals only allowed feedback", async (display) => {
  const { user } = mountRow({ ...bram, role: "creature", currentHp: 0, tempHp: 3 }, display);
  expect(Boolean(screen.queryByText("Down"))).toBe(display === "status");
  expect(screen.queryByText("AC")).toBeNull();
  expect(screen.queryByText("Temp")).toBeNull();
  expect(screen.queryByLabelText(/^Current HP/)).toBeNull();
  await user.click(screen.getByLabelText("Deal damage to Bram"));
  expect(await screen.findByText("Dealt 5 damage to Bram.")).toBeVisible();
});
