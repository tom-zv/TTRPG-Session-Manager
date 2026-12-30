import { expect, test } from "vitest";
import { withTargets, withoutDeparted, type Draft } from "./combatDraft.js";

test("a cure follows only the selected recipient while a Use draft is open or parked", () => {
  const cure = { applicationId: 9, revision: 2, recipientId: 10, condition: "deafened" } as const;
  const draft: Draft = { opening: 1, action: "use", seen: { version: 2, play: 2 }, input: "",
    use: { cure }, ids: [5], listed: [5, 6] };
  const pick = (target: number) => withTargets(draft, { ids: [target] }, new Map(), true);
  expect(pick(5).use?.cure).toEqual(cure);
  expect(pick(6).use?.cure).toBeUndefined();
  expect(withoutDeparted(draft, id => id === 5, true).use?.cure).toBeUndefined();
  expect(withoutDeparted(draft, id => id === 6, true).use?.cure).toEqual(cure);
});
