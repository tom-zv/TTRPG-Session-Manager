import { expect, test } from "vitest";
import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { AddedResult } from "shared/domain/encounters/dnd5e/useAction/types.js";
import { answersOf, openProposal } from "./useDraft.js";

const target = (instanceId: number) => ({ instanceId, templateId: instanceId });
const damage = (id: number): AddedResult => ({ kind: "damage", target: target(id), damageType: "fire", amount: 5 });

test("a request opens and goes back with the same result as often as it was added", () => {
  const added = [damage(1), damage(1), damage(2)];
  const proposal: ActionProposal = { useId: "22222222-2222-4222-8222-222222222222", revision: 1, status: "pending", controllerRevision: 0, name: "Oddity", castLevel: 1,
    intent: { runId: "11111111-1111-4111-8111-111111111111", actor: target(9), source: { kind: "feature", featureId: "f" as never }, payment: { kind: "none" }, rows: [], totals: [], effect: null, added } };
  for (const gm of [true, false]) {
    const { use } = openProposal(proposal, gm);
    expect(use.added.map(group => group.targets)).toEqual([[1, 2], [1]]);
    const { answers } = answersOf(use, { cast: { steps: [] }, scale: { level: 1, castLevel: 1, characterLevel: 1, modifier: 0 }, steps: [], effect: null,
      memberOf: target, endsFor: () => [], outcomeOf: () => undefined });
    expect(answers.added.toSorted((a, b) => a.target.instanceId - b.target.instanceId)).toEqual(added);
  }
});
