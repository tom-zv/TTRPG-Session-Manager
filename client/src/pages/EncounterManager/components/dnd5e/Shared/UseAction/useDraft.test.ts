import { expect, test } from "vitest";
import type { ActionProposal } from "shared/DTO/actionProposals.js";
import type { AddedResult } from "shared/domain/encounters/dnd5e/useAction/types.js";
import type { UseRules } from "shared/domain/dnd5e/useRules.js";
import { resolveUse } from "shared/domain/encounters/dnd5e/useAction/resolve.js";
import { withRulings } from "./rulings.js";
import { answersOf, asksTotal, newDraft, openProposal, settleDraft, type RowDraft } from "./useDraft.js";

const target = (instanceId: number) => ({ instanceId, templateId: instanceId });
const damage = (id: number): AddedResult => ({ kind: "damage", target: target(id), damageType: "fire", amount: 5 });

test("a request opens and goes back with the same result as often as it was added", () => {
  const added = [damage(1), damage(1), damage(2)];
  const proposal: ActionProposal = { useId: "22222222-2222-4222-8222-222222222222", revision: 1, status: "pending", controllerRevision: 0, name: "Oddity", castLevel: 1,
    intent: { runId: "11111111-1111-4111-8111-111111111111", actor: target(9), source: { kind: "feature", featureId: "f" as never, use: "a", option: { id: 1, revision: 1 } }, payment: { kind: "none" }, rows: [], totals: [], effect: null, added } };
  for (const gm of [true, false]) {
    const { use } = openProposal(proposal, gm);
    // Nothing was ticked along with it, which is an answer too.
    expect(use.with).toEqual([]);
    expect(use.added.map(group => group.targets)).toEqual([[1, 2], [1]]);
    const { answers } = answersOf(use, { rules: { steps: [] }, scale: { level: 1, castLevel: 1, characterLevel: 1, modifier: 0 }, steps: [], effect: null,
      memberOf: target, endsFor: () => [], outcomeOf: () => undefined });
    expect(answers.added.toSorted((a, b) => a.target.instanceId - b.target.instanceId)).toEqual(added);
  }
});

test("a request on the caster and with two added hits opens with each at its own targets", () => {
  const rules: UseRules = { steps: [{ targets: { who: "self" }, test: null, results: [{ on: "always", kind: "effect" }] }], effect: { duration: { kind: "manual" } } };
  const { use, ids } = openProposal({ useId: "22222222-2222-4222-8222-222222222222", revision: 1, status: "pending", controllerRevision: 0, name: "Ward", castLevel: 1,
    intent: { runId: "11111111-1111-4111-8111-111111111111", actor: target(9), source: { kind: "feature", featureId: "f" as never, use: "a", option: { id: 1, revision: 1 } }, payment: { kind: "none" },
      rows: [{ step: 0, target: target(9) }], totals: [], effect: { kind: "own" }, added: [damage(2), damage(2)] } }, true);
  const settled = settleDraft(use, ids, { rules, scale: { level: 1, castLevel: 1, characterLevel: 1, modifier: 0 }, steps: [0], actorId: 9, outcomeOf: row => row.outcome });
  expect(settled).toMatchObject({ active: -1, rows: [{ target: 9 }], added: [{ targets: [2] }, { targets: [2] }] });
});

test("a hit adds a save for the same Heightened target, without carrying the GM's attack mode", () => {
  const targets = { who: "creatures", count: null } as const;
  const rows: RowDraft[] = [{ step: 0, target: 2, mark: "heightened", mode: "higher", outcome: "landed" }];
  const draft = settleDraft({ ...newDraft(), rows }, [2], {
    rules: { marks: [{ mark: "heightened", name: "Heightened Spell", limit: 1 }], steps: [
      { targets, test: { kind: "attack", reach: "ranged" }, results: [] },
      { targets, test: { kind: "save", ability: "con" }, results: [] },
    ] },
    scale: { level: 1, castLevel: 1, characterLevel: 1, modifier: 0 }, steps: [0, 1], actorId: 9, outcomeOf: row => row.outcome,
  });
  expect(draft.rows[1]).toEqual({ step: 1, target: 2, mark: "heightened" });
});

test("a ruling stands when only the names behind a defense change", () => {
  const rules: UseRules = { steps: [{ targets: { who: "creatures", count: { base: 1 } }, test: null, results: [{ on: "always", kind: "damage", damageTypes: ["slashing"], amount: { flat: { base: 9 } } }] }] };
  const ruled = (rows: RowDraft[], kind: string, sources: string[]) => {
    const preview = { recipients: [{ recipient: target(2), facts: { targetId: 2, status: "known", defenses: [{ damageType: "slashing", kind, sources }] } }] } as never;
    const use = { ...newDraft(), rows };
    const from = answersOf(use, { rules, scale: { level: 1, castLevel: 1, characterLevel: 1, modifier: 0 }, steps: [0], effect: null, memberOf: target, endsFor: () => [], outcomeOf: () => undefined });
    const resolved = resolveUse(rules, { runId: "", actor: target(9), source: { kind: "feature", featureId: "f" as never, use: "a", option: { id: 1, revision: 1 } }, payment: { kind: "none" }, ...from.answers });
    if (!resolved.ok) throw new Error(resolved.message);
    return withRulings(use, from, resolved.steps, 1, preview);
  };
  const row: RowDraft = { step: 0, target: 2 };
  const { basis } = ruled([row], "resistance", ["Rage", "Stoneskin"]);
  const held = [{ ...row, ruling: { text: "3", on: basis.rows[0] } }];
  expect(ruled(held, "resistance", ["Rage"]).rowRuling(0)).toBe("3");
  expect(ruled(held, "immunity", ["Rage"]).rowRuling(0)).toBe("");
});

test("one ruling covers all darts on a target, and none when their number changes", () => {
  const rules: UseRules = { steps: [{ targets: { who: "creatures", count: { base: 3 }, repeat: true }, test: null,
    results: [{ on: "always", kind: "damage", damageTypes: ["force"], amount: { flat: { base: 4 } } }] }] };
  const preview = { recipients: [{ recipient: target(2), facts: { targetId: 2, status: "known", defenses: [] } }] } as never;
  const ruled = (rows: RowDraft[]) => {
    const use = { ...newDraft(), rows };
    const from = answersOf(use, { rules, scale: { level: 1, castLevel: 1, characterLevel: 1, modifier: 0 }, steps: [0], effect: null, memberOf: target, endsFor: () => [], outcomeOf: () => undefined });
    const resolved = resolveUse(rules, { runId: "", actor: target(9), source: { kind: "feature", featureId: "f" as never, use: "a", option: { id: 1, revision: 1 } }, payment: { kind: "none" }, ...from.answers });
    if (!resolved.ok) throw new Error(resolved.message);
    return withRulings(use, from, resolved.steps, 1, preview);
  };
  const dart: RowDraft = { step: 0, target: 2 };
  // The first dart does nothing, so the next one carries the amount.
  const darts = [{ ...dart, results: { 0: { applies: false } } }, dart, dart];
  const on = ruled(darts).basis.rows[0];
  const three = darts.map(row => ({ ...row, ruling: { text: "5", on } }));
  expect(ruled(three).answers.rows.map(row => row.finalDamage)).toEqual([undefined, 5, 0]);
  const two = ruled(three.slice(0, 2));
  expect(two.answers.rows.map(row => row.finalDamage)).toEqual([undefined, undefined]);
  expect(two.rowRuling(0)).toBe("");
});

test("the amount of a result with a condition is asked for once somebody meets it, and goes with that target alone", () => {
  const step: UseRules["steps"][number] = { targets: { who: "creatures", count: null }, test: { kind: "save", ability: "wis" },
    results: [{ on: "landed", if: "it has more than 20 Hit Points", kind: "damage", damageTypes: ["psychic"], amount: { dice: { base: 4, sides: 8 } } }] };
  const rows: RowDraft[] = [{ step: 0, target: 1, outcome: "landed" }, { step: 0, target: 2, outcome: "landed" }];
  const met = [rows[0], { ...rows[1], results: { 0: { applies: true } } }];
  expect([rows, met].map(all => asksTotal(step, 0, all, row => row.outcome))).toEqual([false, true]);
  const { answers } = answersOf({ ...newDraft(), rows: met }, { rules: { steps: [step] }, scale: { level: 0, castLevel: 0, characterLevel: 0, modifier: 0 }, steps: [0], effect: null,
    memberOf: target, endsFor: () => [], outcomeOf: row => row.outcome });
  expect(answers.rows.map(row => row.results)).toEqual([undefined, [{ result: 0, applies: true }]]);
});
