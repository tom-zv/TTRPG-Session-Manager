import type { DnD5eEntityState } from "../../entity.js";
import { DnD5eEventProcessor } from "../../events/EventProcessor.js";
import { entity, state } from "../../testSupport.js";
import { placeChange } from "../openingOrder.js";
import { applyRosterChange } from "../roster.js";
import type { RosterChange } from "../rosterTypes.js";
import type { SharingFacts } from "../rosterSharing.js";
import { rosterState } from "../rosterReplay.js";
import type { RosterState } from "../rosterTypes.js";
import { currentSlot, replayTurn } from "../turnSlots.js";

export const ELARA = 100, ORIN = 101, SCOUT = 102, RIDER = 103, HOUND = 104, ROOK = 105;
export const [elara, orin, east1, east2, east3, east4, rider1, rider2, hound1, hound2, rook, hawk] = Array.from({ length: 12 }, (_, id) => id);

const fact = (name: string, dexterity: number | null, role: "pc" | "creature" = "creature") => ({ name, dexterity, role, source: "MM" });
export const reserveFacts: SharingFacts = new Map([
  [ELARA, fact("Elara", 14, "pc")], [ORIN, fact("Orin", 10, "pc")], [SCOUT, fact("Scout", 14)],
  [RIDER, fact("Rider", 12)], [HOUND, fact("Hound", 15)], [ROOK, fact("Rook", 12, "pc")],
]);

/**
 * Elara at 10 and Orin at 6 fight. Four scouts (18, the third hidden), two riders (15), two hounds without a
 * score, the player character Rook and a lone scout at 8 wait in reserve.
 */
export function reservePrep(): RosterState {
  const member = (instanceId: number, templateId: number, score: number | null, copyNumber: number, extra: Partial<DnD5eEntityState> = {}) =>
    entity({ instanceId, templateId, copyNumber, initiative: score ?? 0, initiativeEntered: score !== null, inReserve: true, currentHp: 5 + instanceId, maxHp: 30, ...extra });
  const members = [
    member(elara, ELARA, 10, 1, { inReserve: false }), member(orin, ORIN, 6, 1, { inReserve: false }),
    member(east1, SCOUT, 18, 1, { privateLabel: "Lookout" }), member(east2, SCOUT, 18, 2), member(east3, SCOUT, 18, 3, { hidden: true }), member(east4, SCOUT, 18, 4),
    member(rider1, RIDER, 15, 1), member(rider2, RIDER, 15, 2), member(hound1, HOUND, null, 1), member(hound2, HOUND, null, 2),
    member(rook, ROOK, null, 1), member(hawk, SCOUT, 8, 5),
  ];
  let board = rosterState(state(members.length, { phase: "setup", currentRound: 0, entityStates: members, initiativeOrder: [elara, orin] }));
  for (const [name, memberIds] of [["East gate scouts", [east1, east2, east3, east4]], ["Watch riders", [rider1, rider2]], ["Bridge hounds", [hound1, hound2]]] as const) {
    board = applyRosterChange(board, { type: "group", memberIds: [...memberIds], name, rollerId: memberIds[0] })!;
  }
  return board;
}

/** Applies one change with the place the server would record for it. */
export const settle = (board: RosterState, change: RosterChange) => applyRosterChange(board, placeChange(board, change, reserveFacts))!;
export const advance = (board: RosterState) => replayTurn(board)!.state;

/** Round 3 with Elara acting, `riders` queued behind that turn when asked. */
export function reserveFight({ riders = false } = {}): RosterState {
  const draft = structuredClone(reservePrep());
  DnD5eEventProcessor.applyEvent(draft, { type: "startCombat", values: { blanksLast: true } });
  let board = rosterState(draft);
  while (board.currentRound < 3 || currentSlot(board)?.memberIds[0] !== elara) board = advance(board);
  return riders ? settle(board, { type: "deploy", memberIds: [rider1, rider2], timing: "actNext" }) : board;
}
