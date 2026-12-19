import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { useCombatTargets } from "./useCombatTargets.js";

const members = [{ ...entity({ instanceId: 0, templateId: 1 }) }] as never;

function setup() {
  const heading = { current: null };
  return renderHook(() => useCombatTargets({
    scope: "board", phase: "running", members, version: 5, actionSource: { kind: "unknown" }, heading,
  }));
}

test("a sender that throws leaves the draft to review, like one that answers false", async () => {
  const { result } = setup();
  act(() => result.current.begin("damage", 0, "3"));
  await act(async () => { await result.current.submit(async () => { throw new Error("socket gone"); }); });
  expect(result.current.draft).toMatchObject({ failed: true, ids: [0], input: "3" });
  expect(result.current.draft?.unconfirmed).toBeFalsy();
});

test("a synchronous throw is handled the same way", async () => {
  const { result } = setup();
  act(() => result.current.begin("damage", 0, "3"));
  await act(async () => { await result.current.submit(() => { throw new Error("boom"); }); });
  expect(result.current.draft?.failed).toBe(true);
});
