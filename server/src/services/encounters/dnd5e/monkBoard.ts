import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { linked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot, isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { advanceMonkTurn, monkConcentration, retireMonkEffects } from "shared/domain/encounters/dnd5e/pcMonk/state.js";
import { endMonkConcentration, monkDamage, monkSpellName } from "shared/domain/encounters/dnd5e/pcMonk/concentration.js";
import { pcBuriedTurns } from "./pcBuriedTurns.js";
import { sameJson } from "shared/domain/sameJson.js";

interface MonkTurn {
  memberIds: readonly number[];
  countRound: boolean;
  round: number;
}

/** Losing the last member of an acting group can start a turn without an advance request.
 * A timed effect already present in setup gets its first full round, as in effectClock. */
export function monkBoundary(before: RosterState, after: RosterState, applied: readonly DnD5eEncounterEvent[]): MonkTurn | undefined {
  if (after.phase !== "running" || !applied.length || applied.some(event => event.type === "restoreCombat")) return;
  const type = applied.some(event => event.type === "startCombat") ? "start" : "roster";
  if (!applied.some(event => event.type === "nextTurn") && !scheduledBoundaries(before, { type, after }).length) return;
  const slot = currentSlot(after);
  return { memberIds: slot?.memberIds ?? [], round: after.currentRound,
    countRound: !!slot && after.currentRound > 1 && !isExtraTurn(slot.id) };
}

// A public effect can switch to a different spell without changing the member's boolean flag.
export function concentrationId(board: Pick<RosterState, "phase" | "effects">, id: number) {
  if (board.phase !== "running") return;
  if (board.effects?.manualConcentration.includes(id)) return 0;
  return board.effects?.applications.find(app => app.source === id && app.recipients.some(row => !row.dormant && linked(app, row)))?.id;
}

/** Observe only the bound member after the actual event. Extra turns end per-turn effects
 * but do not count another six seconds against a duration measured in minutes. */
export function monkBoardEffects(
  play: PcPlayState, member: DnD5eEntityState, turn?: MonkTurn,
  board?: { before: RosterState; after: RosterState; applied?: readonly DnD5eEncounterEvent[] },
) {
  let next = retireMonkEffects(play, {
    conditions: member.conditions ?? [], exhaustion: member.exhaustion ?? play.exhaustion,
    currentHp: member.deathSaveFailures >= 3 ? 0 : member.currentHp,
  });
  const held = next.monk?.effects.find(monkConcentration);
  if (board && next.monk && held) {
    const prior = concentrationId(board.before, member.instanceId);
    const current = concentrationId(board.after, member.instanceId);
    // A public application already present at cast time cannot own a later recast.
    // Before casting identities were recorded, an existing board flag was the link.
    const link = held.boardLink ?? (held.castAt === undefined ? prior : undefined);
    if (link !== undefined && link !== current) {
      next = endMonkConcentration(next);
    } else if (current !== undefined && current !== prior) {
      const name = board.after.effects?.applications.find(app => app.id === current)?.snapshot.name;
      if (current !== 0 && name?.trim().toLowerCase() !== monkSpellName(held).trim().toLowerCase()) {
        next = endMonkConcentration(next);
      } else {
        const effects = next.monk.effects.map(effect => effect === held ? { ...effect, boardLink: current } : effect);
        next = { ...next, monk: { ...next.monk, effects } };
      }
    } else if (link === undefined && board.after.settings.automation.concentrationChecks !== false) {
      // An earlier public spell's save cannot cover this casting.
      for (const event of board.applied ?? []) {
        if (event.type === "damage" && event.values.targetId === member.instanceId) next = monkDamage(next, event.values.amount);
      }
    }
  }
  if (!next.monk?.effects.length) return next;
  const record = next.monk.effects.find(effect => effect.buried)?.buried;
  const clock = board && (record || member.inGrave)
    ? pcBuriedTurns(board.before, board.after, member.instanceId, !!turn, record) : undefined;
  if (!clock && !turn) return next;
  const state = { ...next.monk };
  const own = clock ? clock.starts.some(start => !start.buried) : turn?.memberIds.includes(member.instanceId);
  if (clock) {
    for (const start of clock.starts) {
      advanceMonkTurn(state, true, !start.extra && start.round > 1, start.round);
      if (start.buried) state.effects = state.effects.filter(effect => effect.key !== "mist-self");
      if (start.passed) advanceMonkTurn(state, false);
    }
    if (turn && !own && !clock.starts.length) advanceMonkTurn(state, false);
    state.effects = state.effects.map(effect => {
      if (clock.buried.length && (effect.rounds || effect.duration === "start" || effect.duration === "next" || effect.key === "mist-self")) {
        return { ...effect, buried: clock.buried };
      }
      if (!effect.buried) return effect;
      const next = { ...effect };
      delete next.buried;
      return next;
    });
  } else if (turn) advanceMonkTurn(state, !!own, turn.countRound, turn.round);
  // The live board owns temporary HP. At this point the mist can no longer reduce a hit.
  if (own && state.effects.some(effect => effect.key === "mist-self")) {
    state.effects = state.effects.filter(effect => effect.key !== "cocoonDue").map(effect => effect.key === "mist-self" ? {
      ...effect, key: "cocoonDue", locked: undefined, label: `Life Cocoon · apply ${effect.amount} temporary HP on the board`,
    } : effect);
  }
  return sameJson(state.effects, next.monk.effects) ? next : { ...next, monk: state };
}
