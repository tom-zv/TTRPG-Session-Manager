import { describe, expect, test } from "vitest";
import { planReversal, previewReversal } from "./planReversal.js";
import { monkReversals } from "../../../../../tests/fixtures/monkReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

test("Undo of a public adoption after a Build save leaves the same private casting for the next turn", () => {
  const s = monkReversals({ links: true });
  const [, cast] = [...s.moves(s.start, 0)].find(([name]) => name === "cast")!;
  const [, linked] = [...s.moves(cast, 1)].find(([name]) => name === "Darkness")!;
  const stand = linked.boardMonks!.get(100)!;
  stand.buildRevision++;
  const offer = previewReversal(linked, "undo", linked.history.at(-1)!.operationId);
  if (!offer.ok) throw new Error(offer.reason);
  expect(JSON.stringify(offer.preview)).not.toMatch(/keptFields|boardLink|monk\//);
  const plan = planReversal(linked, offer.preview);
  if (!plan.ok) throw new Error(plan.reason);
  const after = s.apply({ ...linked, state: plan.restored }, plan);
  s.check(after);
  expect(s.fields(after)).toEqual(s.fields(cast));
  const [, turn] = [...s.moves(after, 2)].find(([name]) => name === "turn")!;
  expect(turn.boardMonks!.get(100)!.state?.effects).toMatchObject([{ key: "darkness", rounds: 99 }]);
});

// Both cast branches keep the opening move so it can be undone. Count that shared prefix only once.
describe.each([
  { label: "Monk turns, Deflect and Darkness saves", links: false, casts: 1144, turnOrHit: 550, openings: { flurry: 512, deflect: 698 } },
  { label: "Public spell links and recasts", links: true, casts: 1035, turnOrHit: 407, openings: { Darkness: 605, Fly: 605 } },
])("$label", ({ links, casts, turnOrHit, openings }) => {
  test.each([
    { opening: "cast", next: "turn or hit", sequences: turnOrHit },
    { opening: "cast", next: "other moves", sequences: casts - turnOrHit + 1 },
    ...Object.entries(openings).map(([opening, sequences]) => ({ opening, next: "any move", sequences })),
  ])("sequences starting with $opening then $next survive Rewind and reordered replay", ({ opening, next, sequences }) => {
    const scenario = monkReversals({ links });
    const result = checkReversalSequences({
      ...scenario,
      moves(state, step) {
        const moves = scenario.moves(state, step);
        if (step === 0) return [...moves].filter(([name]) => name === opening);
        if (step !== 1 || opening !== "cast") return moves;
        return [...moves].filter(([name]) => (name === "turn" || name === "hit") === (next === "turn or hit"));
      },
    }, 5);
    expect(result.sequences).toBe(sequences);
    expect(result.compared).toBeGreaterThan(1000);
    expect(result.redone).toBe(result.compared);
    expect(result.swappedUndo).toBeGreaterThan(0);
    expect(result.swappedRedo).toBeGreaterThan(0);
  }, 15_000);
});
