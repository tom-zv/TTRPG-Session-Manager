import { expect, test } from "vitest";
import { DnD5eEventProcessor } from "../events/EventProcessor.js";
import { entity, state } from "../testSupport.js";
import { normalizeRoster } from "./roster.js";
import { scheduledBoundaries } from "./timing.js";
import { advanceTurn, currentSlot, turnToken } from "./turnSlots.js";

test.each([
  { position: "middle", hasSuccessor: true },
  { position: "last", hasSuccessor: false },
])("a partial wave inserted at the $position slot replays once before regular initiative resumes", ({ hasSuccessor }) => {
  // Elara (10), grouped reserves (18), a normal arrival (16) and optional flanking turns (7 and 20).
  const rolls = [10, 18, 18, 18, 16, ...(hasSuccessor ? [7, 20] : [])];
  let board = normalizeRoster(state(rolls.length, {
    entityStates: rolls.map((initiative, instanceId) => entity({ instanceId, initiative })),
    phase: "setup", currentRound: 0,
  }));
  const replay = DnD5eEventProcessor.applyEvent;
  replay(board, { type: "rosterChange", values: { type: "group", name: "Wave", memberIds: [1, 2, 3], rollerId: 1 } });
  replay(board, { type: "rosterChange", values: { type: "park", memberIds: [1, 2, 3] } });
  replay(board, { type: "rosterChange", values: { type: "park", memberIds: [4] } });
  replay(board, { type: "startCombat", values: {} });
  if (hasSuccessor) replay(board, { type: "nextTurn", values: {} });
  replay(board, { type: "rosterChange", values: { type: "deploy", memberIds: [4], timing: "normal", hidden: false } });
  replay(board, { type: "rosterChange", values: { type: "deploy", memberIds: [1, 2], timing: "actNext", hidden: false } });

  function advance(round: number, members: number[]) {
    const grant = turnToken(board, "fight")!;
    const accepted = advanceTurn(board, "fight", grant)!;
    const boundaries = scheduledBoundaries(board, { type: "advance", turn: accepted });
    expect(boundaries.map(event => [event.boundary, event.slot.memberIds, event.board.currentRound])).toEqual([
      ["end", currentSlot(board)!.memberIds, board.currentRound], ["start", members, round],
    ]);
    replay(board, { type: "nextTurn", values: {} });
    board = normalizeRoster(board);
    expect(board).toEqual(accepted.state);
    expect(advanceTurn(board, "fight", grant)).toBeNull();
  }

  expect(currentSlot(board)?.memberIds).toEqual([0]);
  advance(1, [1, 2]);
  if (hasSuccessor) {
    advance(1, [5]);
    advance(2, [6]);
  }
  advance(2, [1, 2]);
  advance(2, [4]);
  advance(2, [0]);
});
