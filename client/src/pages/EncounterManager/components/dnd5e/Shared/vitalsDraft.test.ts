import { expect, test } from "vitest";
import { entity } from "shared/domain/encounters/dnd5e/testSupport.js";
import type { DnD5eEntity } from "shared/domain/encounters/dnd5e/entity.js";
import { hasLapsed, planVitals, vitalsKey } from "./vitalsDraft.js";

const aided = (more: Partial<DnD5eEntity> = {}) => ({ ...entity({ instanceId: 1, currentHp: 17, maxHp: 75 }), fullHp: 80, ...more }) as DnD5eEntity;

test("more current Hit Points than the maximum in use stop there, unless the own maximum is raised too", () => {
  const member = aided();
  const [stops] = planVitals("setCurrentHp", "90", [member], {}).rows;
  expect(stops).toMatchObject({ after: 80, excess: 10, sent: true });
  expect(stops.raisedTo).toBeUndefined();
  const choices = { 1: { at: vitalsKey(member), raise: true } };
  expect(planVitals("setCurrentHp", "90", [member], { choices }).rows[0]).toMatchObject({ after: 90, raisedTo: 85 });
  // The answer was for that balance. On another one it is asked again.
  const moved = aided({ maxHp: 70, fullHp: 75 });
  expect(hasLapsed(choices[1], moved)).toBe(true);
  expect(planVitals("setCurrentHp", "90", [moved], { choices }).rows[0]).toMatchObject({ after: 75, raisedTo: undefined });
  expect(planVitals("setCurrentHp", "80", [member], {}).rows[0]).toMatchObject({ after: 80, excess: 0 });
});

test("healing fills up to the maximum in use", () => {
  expect(planVitals("heal", "100", [aided()], {}).rows[0]).toMatchObject({ after: 80, over: 37, excess: 0 });
});
