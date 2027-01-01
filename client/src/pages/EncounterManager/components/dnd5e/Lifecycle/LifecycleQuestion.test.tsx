import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import type { LifecycleReview, LifecycleVitals } from "shared/domain/encounters/dnd5e/lifecycle.js";
import { LifecycleQuestion } from "./LifecycleQuestion.js";

const vitals = (currentHp: number, maxHp: number): LifecycleVitals => ({ currentHp, maxHp, tempHp: 0, exhaustion: 0, conditions: [] });
const ask = (sheet: Pick<LifecycleReview["sheets"][number], "stored" | "live" | "board">) => {
  const facts: LifecycleReview = { action: "endCombat", encounterId: 7, campaignId: 1, name: "Ford", phase: "running", runId: "run", selected: null,
    sheets: [{ entityId: 1, instanceId: 0, name: "Seren", ...sheet }], review: "x" };
  render(<LifecycleQuestion action="endCombat" name="Ford" facts={facts} onCancel={() => {}} onConfirm={() => {}} />);
  return screen.getByText("Seren").closest("li")!;
};

test("the end of a fight says what becomes of Hit Points above the own maximum", () => {
  const row = ask({ stored: vitals(40, 75), live: vitals(75, 75), board: { currentHp: 78, fullHp: 80 } });
  expect(row).toHaveTextContent("78 / 80 → 75 / 75 HP");
  expect(row).not.toHaveTextContent("Maximum");
});

test("the end of a fight names a maximum other than the one the character came with", () => {
  const row = ask({ stored: vitals(40, 75), live: vitals(30, 68) });
  expect(row).toHaveTextContent("30 / 68 HP");
  expect(row).toHaveTextContent("Maximum 75 → 68");
});
