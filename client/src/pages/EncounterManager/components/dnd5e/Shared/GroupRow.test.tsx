import { QueryClient } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { DnD5eEncounterActions } from "src/pages/EncounterManager/services/dnd5e/DnD5eEncounterActions.js";
import { installLayoutApis } from "src/test/fakes/matchMedia.js";
import { DnD5eEntityList } from "./DnD5eEntityList.js";

const member = (instanceId: number): DnD5eEntity => ({
  ...entity({ instanceId, templateId: 1, displayName: `Guard ${instanceId}` }),
  name: "Guard", role: "creature", createdAt: "", ac: 10 + instanceId, hp: 10,
  speeds: { walk: 30 }, size: "medium", alignment: "neutral", controllerUserIds: [],
  abilityScores: { str: 10, dex: 10, con: 10, int: 10, wis: 10, cha: 10 },
  source: "homebrew", imported: false, locallyEdited: false,
});

function board() {
  installLayoutApis();
  const transmit = vi.fn(async () => {});
  const select = vi.fn();
  const props = {
    entities: [member(4), member(7), member(9), { ...member(8), inReserve: true }],
    initiativeOrder: [4, 7, 9], rosterVersion: 12,
    groups: [{ id: 1, name: "Watch", memberIds: [4, 7], rollerId: 4, initiative: 20, initiativeEntered: true }],
    mode: "live" as const, actions: DnD5eEncounterActions.create(new QueryClient(), 1, transmit),
    actionSource: { kind: "unknown" as const }, selectedEntityId: 4, onSelectEntity: select,
  };
  const view = render(<DnD5eEntityList {...props} />);
  return { user: userEvent.setup(), transmit, select, props, ...view };
}

test("tiles change the inline target independently of a pin and discard the previous member's amount", async () => {
  const { user, transmit, select, props, rerender } = board();
  await user.click(screen.getByText("Tiles"));
  await user.click(screen.getByRole("button", { name: /^Guard 4 ·/ }));
  expect(select).toHaveBeenCalledWith(4);
  select.mockClear();
  rerender(<DnD5eEntityList {...props} isPinned />);
  await user.type(screen.getAllByLabelText("HP amount")[0], "6");
  await user.click(screen.getByRole("button", { name: /^Guard 7 ·/ }));
  expect(screen.getByText("17")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Heal Guard 4" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Heal Guard 7" }));
  expect(transmit).toHaveBeenCalledWith({ type: "heal", values: { targetId: 7, amount: 5, source: props.actionSource } });
  expect(select).toHaveBeenCalledWith(7);
  await user.click(screen.getByText("Collapse"));
  expect(screen.queryByText("Guard 7")).toBeNull();
  await user.click(screen.getByText("Rows"));
  expect(screen.getAllByLabelText("HP amount")).toHaveLength(3);
  expect(screen.queryByText("Guard 8")).toBeNull();
});

test("moving a group past an equal initiative sends the complete instance order and preserves the opened version", async () => {
  const { user, transmit, props, rerender } = board();
  await user.click(screen.getByLabelText("More actions for Guard 4"));
  await user.click(screen.getByRole("button", { name: "Edit combatant" }));
  await user.click(screen.getByRole("button", { name: "Group membership" }));
  rerender(<DnD5eEntityList {...props} rosterVersion={13} />);
  await user.click(screen.getByText("Move group later in tie"));
  expect(transmit).toHaveBeenCalledWith({ type: "roster", values: {
    expectedVersion: 12, command: { type: "order", initiativeOrder: [9, 4, 7] },
  } });
});

test.each(["Enter", "blur", "untouched blur"])("a newer group roll cancels the old draft on %s", async finish => {
  const { user, transmit, props, rerender } = board();
  await user.dblClick(screen.getAllByRole("button", { name: "20" })[0]);
  if (finish !== "untouched blur") await user.keyboard("{Control>}a{/Control}15");
  const entities = props.entities.map(m => m.instanceId === 4 || m.instanceId === 7 ? { ...m, initiative: 18 } : m);
  rerender(<DnD5eEntityList {...props} entities={entities} rosterVersion={13}
    groups={[{ ...props.groups[0], initiative: 18 }]} />);
  if (finish === "Enter") await user.keyboard("{Enter}");
  else await user.tab();
  expect(transmit).not.toHaveBeenCalled();
  await user.dblClick(screen.getAllByRole("button", { name: "18" })[0]);
  await user.keyboard("{Control>}a{/Control}16{Enter}");
  expect(transmit).toHaveBeenCalledWith({ type: "roster", values: {
    expectedVersion: 13, command: { type: "initiative", instanceId: 4, initiative: 16 },
  } });
});
