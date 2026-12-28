import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { countedBoundary, scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot, isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { endPaladinTurn, startPaladinTurn } from "shared/domain/encounters/dnd5e/pcPaladin/clock.js";
import { onPaladinConditions } from "shared/domain/encounters/dnd5e/pcPaladin/state.js";
import { releaseBloodMaximum } from "shared/domain/encounters/dnd5e/pcPaladin/vampiric.js";
import { concentrationId } from "./monkBoard.js";
import { pcBuriedTurns } from "./pcBuriedTurns.js";
import { paladinDamageSave } from "shared/domain/encounters/dnd5e/pcPaladin/turn.js";

type Member = Pick<DnD5eEntityState, "instanceId" | "currentHp" | "maxHp" | "tempHp" | "conditions" | "exhaustion" | "deathSaveFailures">;
type Turn = { outgoing: readonly number[]; incoming: readonly number[]; extra?: boolean; round?: number };

/** Reordering a group can leave its turn intact. Losing its last member can start another creature's
 * turn without a Next command. Use the same boundaries as the board's ongoing effects. */
export function paladinBoundary(before: RosterState, after: RosterState, applied: readonly DnD5eEncounterEvent[]): Turn | undefined {
  if (!applied.length || after.phase !== "running" || applied.some(event => event.type === "restoreCombat")) return;
  const advance = applied.some(event => event.type === "nextTurn");
  const type = applied.some(event => event.type === "startCombat") ? "start" : "roster";
  if (!advance && !scheduledBoundaries(before, { type, after }).length) return;
  const incoming = currentSlot(after);
  return { outgoing: currentSlot(before)?.memberIds ?? [], incoming: incoming?.memberIds ?? [],
    extra: !!incoming && isExtraTurn(incoming.id), round: after.currentRound };
}

/** Only the authority's bound copy reaches this point. An incoming slot can also be the outgoing one.
 * A board damage event names the amount after prevention, including what temporary HP absorbed. */
export function paladinBoardEffects(
  play: PcPlayState, member: Member, applied: readonly DnD5eEncounterEvent[], turn: Turn | undefined, revision: number,
  board?: { before: RosterState; after: RosterState },
) {
  if (!play.paladin) return play;
  const { instanceId, currentHp, maxHp, deathSaveFailures } = member;
  const exhaustion = member.exhaustion ?? play.exhaustion;
  const dead = deathSaveFailures >= 3 || exhaustion >= 6 || member.conditions?.some(condition => /^dead$/i.test(condition.name));
  const state = { ...play.paladin };
  const clock = board && pcBuriedTurns(board.before, board.after, instanceId, !!turn, state.buried);
  if (turn) {
    const slot = board && currentSlot(board.before);
    const outgoing = slot && board && clock
      ? countedBoundary({ board: board.before, slot, boundary: "end" }, state.buried).slot.memberIds : turn.outgoing;
    if (outgoing.includes(instanceId)) endPaladinTurn(state);
    const starts = clock?.starts ?? (turn.incoming.includes(instanceId)
      ? [{ round: turn.round, extra: turn.extra, buried: false, passed: false }] : []);
    for (const start of starts) {
      startPaladinTurn(state, revision, start.extra, start.round, start.buried);
      if (!start.buried && state.effects?.elder && !dead && currentHp < maxHp) {
        state.last = { rule: "elder", title: "Regeneration", lines: [`Regain ${Math.min(10, maxHp - currentHp)} HP on the board`] };
      }
      if (start.passed) endPaladinTurn(state);
    }
    if (state.turn && !starts.some(start => !start.buried)) state.offTurn = true;
  }
  if (clock?.buried.length) state.buried = clock.buried;
  else if (board) delete state.buried;
  const focus = state.spells?.find(row => row.focus);
  const prior = board && concentrationId(board.before, instanceId);
  const current = board && concentrationId(board.after, instanceId);
  if (focus && board && (focus.boardLink !== undefined || current !== prior && current !== undefined)) {
    if (focus.boardLink !== undefined) {
      if (current !== focus.boardLink) state.spells = state.spells?.filter(row => row !== focus);
    } else {
      const name = board.after.effects?.applications.find(row => row.id === current)?.snapshot.name;
      if (current !== 0 && name?.trim().toLowerCase() !== focus.name.split(" · ")[0].toLowerCase()) {
        state.spells = state.spells?.filter(row => row !== focus);
      } else state.spells = state.spells?.map(row => row === focus ? { ...row, boardLink: current } : row);
    }
  } else if (focus && board?.after.settings.automation.concentrationChecks !== false) {
    for (const event of applied) {
      if (event.type === "damage" && event.values.targetId === instanceId) paladinDamageSave(state, event.values.amount);
    }
  }
  const conditions = dead || currentHp === 0 ? [{ name: "Unconscious" }] : member.conditions ?? [];
  return releaseBloodMaximum(play, onPaladinConditions({ ...play, paladin: state }, conditions), maxHp);
}
