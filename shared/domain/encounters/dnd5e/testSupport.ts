import type { PcClass, PcLevelRecord } from 'shared/DTO/pcSheets/types.js';
import type { DnD5eEncounterState } from './encounter.js';
import type { DnD5eEntityState } from './entity.js';
import type { DnD5eEncounterEvent } from './events/types.js';
import { resolveEncounterSettings } from './settings.js';
import type { RosterState, SlotId } from './combat/rosterTypes.js';
import { flipSpend, isSpent, spend } from './combat/turnSpends.js';
import { placeTurns, reconcileTurns, turnSlots } from './combat/turnSlots.js';

export const entity = (overrides: Partial<DnD5eEntityState> = {}): DnD5eEntityState => ({
  templateId: 100, instanceId: 0, inGrave: false, hidden: false,
  maxHp: 10, currentHp: 10, tempHp: 0, initiative: 20,
  isConcentrating: false, lastStart: 0, deathSaveSuccesses: 0,
  deathSaveFailures: 0, conditions: [], ...overrides,
});

export const state = (count = 3, overrides: Partial<DnD5eEncounterState> = {}): DnD5eEncounterState => ({
  id: 12, system: 'dnd5e', version: 0, phase: 'running', currentRound: 1, currentTurn: 0,
  settings: resolveEncounterSettings(), nextInstanceId: count,
  initiativeOrder: Array.from({ length: count }, (_, i) => i),
  entityStates: Array.from({ length: count }, (_, i) => entity({ instanceId: i, templateId: 100 + i, initiative: 20 - i })),
  ...overrides,
});

/** A second turn for one combatant, placed by the same transition any other new turn goes through. */
export const withExtraTurn = (board: RosterState, instanceId: number, initiative: number | null): RosterState => {
  const draft = structuredClone(board);
  draft.roster.extraTurns = [...draft.roster.extraTurns ?? [],
    { instanceId, initiative: initiative ?? 0, initiativeEntered: initiative !== null }];
  return reconcileTurns(board, draft);
};
export const withoutExtraTurn = (board: RosterState, instanceId: number): RosterState => {
  const draft = structuredClone(board);
  draft.roster.extraTurns = draft.roster.extraTurns?.filter(turn => turn.instanceId !== instanceId);
  return reconcileTurns(board, draft);
};
/** A deliberate order of positions, main and extra apart, as a tie reversal would store it. */
export const orderTurns = (board: RosterState, ids: SlotId[]): RosterState => {
  const slots = new Map(turnSlots(board).map(slot => [slot.id, slot]));
  return placeTurns(board, ids.map(id => slots.get(id)!));
};

export const damage = (targetId: number, amount = 10): DnD5eEncounterEvent =>
  ({ type: 'damage', values: { targetId, amount } });
export const bury = (targetId: number): DnD5eEncounterEvent =>
  ({ type: 'moveToGrave', values: { targetId } });
export const add = (overrides: Partial<Extract<DnD5eEncounterEvent, { type: 'addEntity' }>['values']> = {}): DnD5eEncounterEvent =>
  ({ type: 'addEntity', values: { templateId: 7, name: 'Goblin', hp: 10, ...overrides } });

/** A fixture that took each class in order, with no spell or HP answers. */
export const classRecords = (...classes: Pick<PcClass, "id" | "level">[]): PcLevelRecord[] =>
  classes.flatMap(entry => Array.from({ length: entry.level }, () => entry.id))
    .map((classId, index) => ({ level: index + 1, classId, spells: [] }));

type Spendable = Pick<DnD5eEncounterState, "entityStates" | "spends">;
const memberOf = (board: Spendable, instanceId: number) => board.entityStates.find(row => row.instanceId === instanceId)!;

export const reactionSpent = (board: Spendable, instanceId: number) => isSpent(board, memberOf(board, instanceId), "reaction");
/** The reaction marked or cleared by someone who sees this board. */
export const reactionMark = (board: Spendable, instanceId: number, used = true) =>
  ({ type: "setSpend", values: { ...flipSpend(board, memberOf(board, instanceId), "reaction"), used } }) satisfies DnD5eEncounterEvent;
/** What a use of a reaction names as seen. */
export const reactionSeen = (board: Spendable, instanceId: number) => reactionMark(board, instanceId).values.seen;
/** The board with these reactions spent. */
export const spentReactions = <T extends Spendable>(board: T, ...ids: number[]): T =>
  ({ ...board, spends: ids.reduce((spends, id) => spend({ spends }, memberOf(board, id), "reaction"), board.spends ?? {}) });
