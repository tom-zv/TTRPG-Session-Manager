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

// Keep the opening move inside each depth-five search so it can be undone too.
describe.each([
  { label: "Monk turns, Deflect and Darkness saves", links: false, openings: { cast: 1144, flurry: 512, deflect: 698 } },
  { label: "Public spell links and recasts", links: true, openings: { cast: 1035, Darkness: 605, Fly: 605 } },
])("$label", ({ links, openings }) => {
  test.each(Object.entries(openings))("sequences starting with %s survive Rewind and reordered replay", (opening, sequences) => {
    const scenario = monkReversals({ links });
    const result = checkReversalSequences({
      ...scenario,
      moves(state, step) {
        const moves = scenario.moves(state, step);
        return step === 0 ? [...moves].filter(([name]) => name === opening) : moves;
      },
    }, 5);
    expect(result.sequences).toBe(sequences);
    expect(result.compared).toBeGreaterThan(1000);
    expect(result.redone).toBe(result.compared);
    expect(result.swappedUndo).toBeGreaterThan(0);
    expect(result.swappedRedo).toBeGreaterThan(0);
  }, 15_000);
});
