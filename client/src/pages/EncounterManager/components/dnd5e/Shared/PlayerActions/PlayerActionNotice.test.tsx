import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import type { HpDisplay } from "shared/domain/encounters/dnd5e/view.js";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { PlayerActionNotice, PlayerActionNoticeProvider, useAnnounce } from "./PlayerActionNotice.js";

const hale = { ...entity({ instanceId: 6, templateId: 204, maxHp: 20, currentHp: 12 }), name: "Hale" } as DnD5eEntity;

function Sender() {
  const announce = useAnnounce();
  return <button type="button" onClick={() => announce?.([{ id: 6, kind: "damage", amount: 8, from: 20, to: 12 }], "board-a")}>send</button>;
}

function Board({ display, scope }: { display: HpDisplay; scope: string }) {
  return <PlayerActionNoticeProvider>
    <Sender />
    <PlayerActionNotice visible={[hale]} hpDisplayFor={() => display} scope={scope} />
  </PlayerActionNoticeProvider>;
}

test("a notice is worded from the current display, so exact text never outlives exact HP", () => {
  const view = render(<Board display="exact" scope="board-a" />);
  act(() => screen.getByRole("button", { name: "send" }).click());
  expect(screen.getByRole("status")).toHaveTextContent("Hale 20 → 12 HP");
  // The same notice and the same combatant ID, with HP no longer exact.
  view.rerender(<Board display="status" scope="board-a" />);
  expect(screen.getByRole("status")).toHaveTextContent("Sent 8 damage to Hale.");
  expect(screen.getByRole("status")).not.toHaveTextContent("→");
});

test("a notice from another board is never shown", () => {
  const view = render(<Board display="exact" scope="board-a" />);
  act(() => screen.getByRole("button", { name: "send" }).click());
  view.rerender(<Board display="exact" scope="board-b" />);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("more than three results are counted, and none is named", () => {
  const members = [1, 2, 3, 4].map(id => ({ ...hale, instanceId: id, name: `Hale ${id}` }) as DnD5eEntity);
  function SendAll() {
    const announce = useAnnounce();
    return <button type="button" onClick={() => announce?.(members.map(({ instanceId }) => ({ id: instanceId, kind: "heal", amount: 5 })), "board-a")}>all</button>;
  }
  const shown = (visible: DnD5eEntity[]) => <PlayerActionNoticeProvider>
    <SendAll />
    <PlayerActionNotice visible={visible} hpDisplayFor={() => "exact"} scope="board-a" />
  </PlayerActionNoticeProvider>;
  const view = render(shown(members));
  act(() => screen.getByRole("button", { name: "all" }).click());
  expect(screen.getByRole("status")).toHaveTextContent(/^Sent 5 healing to 4 targets\.$/);
  // Someone who is hidden takes the whole line along.
  view.rerender(shown(members.slice(1)));
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});
