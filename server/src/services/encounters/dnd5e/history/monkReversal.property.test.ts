import { describe, expect, test } from "vitest";
import { planReversal, previewReversal } from "./planReversal.js";
import { monkReversals } from "../../../../../tests/fixtures/monkReversals.js";
import { checkReversalSequences } from "../../../../../tests/support/reversalSequences.js";

const quick = process.env.TEST_QUICK === "1";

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

// Keep the opening in every branch so Rewind can still cross it. The four groups
// share that one prefix, and partition all longer paths by their second move.
function splitOpening(opening: string, counts: Record<"cast" | "turn" | "hit" | "other moves", [sequences: number, minimum: number]>) {
  return Object.entries(counts).map(([next, [sequences, minimum]]) => ({ opening, next, sequences, minimum }));
}

function wholeOpening(opening: string, sequences: number) {
  return { opening, next: "any move", sequences, minimum: quick ? 151 : 1001 };
}

describe.each([
  { label: "Monk turns, Deflect and Darkness saves", links: false, cases: [
    ...splitOpening("cast", quick
      ? { cast: [40, 44], turn: [40, 82], hit: [59, 112], "other moves": [76, 118] }
      : { cast: [213, 356], turn: [213, 555], hit: [338, 815], "other moves": [383, 806] }),
    ...splitOpening("deflect", quick
      ? { cast: [39, 65], turn: [32, 93], hit: [31, 77], "other moves": [45, 59] }
      : { cast: [201, 434], turn: [156, 528], hit: [145, 435], "other moves": [199, 377] }),
    wholeOpening("flurry", quick ? 107 : 512),
  ] },
  { label: "Public spell links and recasts", links: true, cases: [
    ...splitOpening("cast", quick
      ? { cast: [40, 47], turn: [40, 86], hit: [40, 86], "other moves": [86, 162] }
      : { cast: [204, 381], turn: [204, 584], hit: [204, 584], "other moves": [426, 1107] }),
    wholeOpening("Darkness", quick ? 119 : 605),
    wholeOpening("Fly", quick ? 119 : 605),
  ] },
])("$label", ({ links, cases }) => {
  test.each(cases)("sequences starting with $opening then $next survive Rewind and reordered replay", ({ opening, next, sequences, minimum }) => {
    const scenario = monkReversals({ links });
    const result = checkReversalSequences({
      ...scenario,
      moves(state, step) {
        const moves = scenario.moves(state, step);
        if (step === 0) return [...moves].filter(([name]) => name === opening);
        if (step !== 1 || next === "any move") return moves;
        return [...moves].filter(([name]) => {
          const group = name === "turn" || name === "hit" || name === "cast" ? name : "other moves";
          return group === next;
        });
      },
    }, quick ? 4 : 5);
    expect(result.sequences).toBe(sequences);
    expect(result.compared).toBeGreaterThanOrEqual(minimum);
    expect(result.redone).toBe(result.compared);
    expect(result.swappedUndo).toBeGreaterThan(0);
    expect(result.swappedRedo).toBeGreaterThan(0);
  }, 15_000);
});
