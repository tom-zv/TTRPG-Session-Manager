import { act, renderHook } from "@testing-library/react";
import { expect, test } from "vitest";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import { useCombatTargets } from "./useCombatTargets.js";

const members = [{ ...entity({ instanceId: 0, templateId: 1 }) }] as never;

function setup() {
  const heading = { current: null };
  return renderHook(() => useCombatTargets({
    scope: "board", phase: "running", members, seen: { version: 5, play: 5 }, actionSource: { kind: "unknown" }, heading,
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

test("a draft holds through private versions and is sent for the newest, and any other change leaves it on its own", async () => {
  const heading = { current: null };
  const { result, rerender } = renderHook(({ seen }) => useCombatTargets({
    scope: "board", phase: "running", members, seen, actionSource: { kind: "unknown" }, heading,
  }), { initialProps: { seen: { version: 5, play: 5 } } });
  const sent: number[] = [];
  const send = async (_: number[], version: number) => { sent.push(version); return false; };
  act(() => result.current.begin("setTempHp", 0, "3"));
  rerender({ seen: { version: 7, play: 5 } });
  expect(result.current.outdated).toBe(false);
  await act(() => result.current.submit(send));
  act(() => result.current.review());
  rerender({ seen: { version: 9, play: 6 } });
  expect(result.current.outdated).toBe(true);
  await act(() => result.current.submit(send));
  expect(sent).toEqual([7, 7]);
});
