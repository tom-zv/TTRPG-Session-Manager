import { restoreCombat, type CombatRestore } from "shared/domain/encounters/dnd5e/combat/restore.js";
import type { CreditBoard } from "shared/domain/encounters/dnd5e/combat/credit.js";
import { rosterState } from "shared/domain/encounters/dnd5e/combat/rosterReplay.js";
import type { RosterMember, RosterState, TurnGroup } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { DnD5eEncounterState } from "shared/domain/encounters/dnd5e/encounter.js";
import type { ActionChange, ActionRecord } from "./actionRecord.js";

/**
 * The board as it stood before these latest operations, given oldest first, apart from IDs and grants
 * already allocated. Null when the board does not match what the operations recorded.
 */
export function rosterBefore(state: RosterState, latest: readonly ActionRecord[]): RosterState | null {
  let board: DnD5eEncounterState | null = state;
  const undo = (steps: CombatRestore["steps"], direction: CombatRestore["direction"]) => {
    board = board && restoreCombat(board, { direction, steps, advanceTurn: false });
  };
  for (const { appliedEvents, changes } of [...latest].reverse()) {
    // A reversal has no changes of its own. Its event holds the steps it took.
    const [event] = appliedEvents;
    if (event?.type === "restoreCombat") {
      const { steps, direction } = event.values;
      undo([...steps].reverse(), direction === "before" ? "after" : "before");
    } else undo([changes], "before");
  }
  return board && rosterState(board);
}

interface Board {
  members: Map<number, RosterMember>;
  groups: readonly TurnGroup[];
}

function rewrite(board: Board, change: ActionChange, side: "before" | "after") {
  const other = side === "before" ? "after" : "before";
  if (change.scope === "board") {
    const { roster } = change[side];
    if (roster) board.groups = roster.groups;
  } else if (change.scope === "entity") {
    const { instanceId } = change;
    const to = change[side];
    if (!to) board.members.delete(instanceId);
    else if (!change[other]) board.members.set(instanceId, to as RosterMember);
    else {
      const member: Partial<RosterMember> = { ...board.members.get(instanceId) };
      for (const key of Object.keys(change[other])) delete member[key as keyof RosterMember];
      board.members.set(instanceId, { ...member, ...to } as RosterMember);
    }
  }
}

const read = ({ members, groups }: Board): CreditBoard => ({ members: [...members.values()], groups });

/**
 * Who was in the fight, and in which group, just before and just after one operation. Read backwards
 * from the current board through the run's complete history. Null for an operation the run did not
 * record, as in a fight from before actions were kept: nothing then says who stood where.
 */
export function boardAt(
  state: DnD5eEncounterState, history: readonly ActionRecord[], version: number,
): { before: CreditBoard; after: CreditBoard } | null {
  if (!history.some(action => action.version === version)) return null;
  const current = rosterState(state);
  const board: Board = {
    members: new Map(current.entityStates.map(member => [member.instanceId, member])), groups: current.roster.groups,
  };
  const byId = new Map(history.map(action => [action.operationId, action]));
  let after: CreditBoard | undefined;
  for (const action of [...history].sort((a, b) => b.version - a.version)) {
    if (action.version < version) break;
    if (action.version === version) after = read(board);
    if (!action.reversal) {
      for (const change of [...action.changes].reverse()) rewrite(board, change, "before");
      continue;
    }
    // A reversal stores no changes of its own. Take back what it did to its targets, listed oldest first.
    const targets = action.reversal.targets.map(target => byId.get(target.operationId)!);
    if (action.reversal.kind === "redo") {
      for (const target of targets.reverse()) for (const change of [...target.changes].reverse()) rewrite(board, change, "before");
    } else for (const target of targets) for (const change of target.changes) rewrite(board, change, "after");
  }
  return after ? { before: read(board), after } : null;
}
