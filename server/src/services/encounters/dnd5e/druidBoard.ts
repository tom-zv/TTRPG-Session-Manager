import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import type { EffectSlice } from "shared/domain/encounters/dnd5e/combat/applicationEvents.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot, isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { linked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { druidConcentration, druidDamage, endDruidConcentration } from "shared/domain/encounters/dnd5e/pcDruid/concentration.js";
import { advanceDruidTurn, healingChangesOnTurn, retainDruidClocks } from "shared/domain/encounters/dnd5e/pcDruid/timing.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { afterDruidVitals, afterLiveDruidVitals } from "shared/domain/encounters/dnd5e/pcDruid/recovery.js";
import type { PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";
import { sameJson } from "shared/domain/sameJson.js";
import { pcBuriedTurns } from "./pcBuriedTurns.js";

/** Ignore private answers, timers and resource counts. Only the body and
 * equipment in use can change the visible armor of an existing copy. */
export function druidBoardArmor(row: PcSheetRow) {
  const state = row.play?.druid;
  if (!state?.shape && !state?.tree && !state?.dropped?.length) return;
  const { shape, tree, dropped } = state;
  return [row.binding, shape?.form, shape?.fluidAt, shape?.guardianAt, shape?.worn, tree, dropped];
}

/** Only the source of the HP is reset. A board reset never refunds Wild Shape or any other resource. */
export function bindSymbiosis(row: PcSheetRow, bound: boolean, reset: boolean) {
  const { play, symbiosisOnReset, sporeClocksOnReset } = row;
  const stored = bound && play?.tempHp ? play.druid?.symbiosis : undefined;
  const times = stored && play?.druid?.clocks?.filter(clock => clock.effect === "spores" || clock.effect === "cube");
  if (times?.length) row.sporeClocksOnReset = times;
  else delete row.sporeClocksOnReset;
  if (stored) row.symbiosisOnReset = stored;
  else delete row.symbiosisOnReset;
  if (reset && play?.druid && play.druid.symbiosis !== symbiosisOnReset) {
    const druid = { ...play.druid };
    // An actual Wild Shape also ends Symbiotic Entity, even when the player keeps the temporary HP.
    const wildShape = druid.shape && druid.shape.form !== "fluid" && druid.shape.form !== "guardian";
    if (symbiosisOnReset && play.tempHp && !wildShape) {
      druid.symbiosis = symbiosisOnReset;
      const others = druid.clocks?.filter(clock => clock.effect !== "spores" && clock.effect !== "cube");
      const saved = (effect: "spores" | "cube", rounds: number) => sporeClocksOnReset?.find(row => row.effect === effect) ?? { effect, rounds };
      druid.clocks = [...others ?? [], saved("spores", 100)];
      if (symbiosisOnReset === "cube") druid.clocks.push(saved("cube", 10));
    } else delete druid.symbiosis;
    retainDruidClocks(druid);
    row.play = { ...play, druid };
  }
  return stored !== symbiosisOnReset || row.play !== play || row.sporeClocksOnReset !== sporeClocksOnReset;
}

/** A casting made during combat cannot claim the stored HP that come back on Reset. */
export function bindGuardian(row: PcSheetRow, bound: boolean, reset: boolean) {
  const { play, guardianOnReset } = row;
  const shape = play?.druid?.shape;
  const stored = bound && play?.tempHp && shape?.guardianTemp ? shape.guardianAt : undefined;
  if (stored) row.guardianOnReset = stored;
  else delete row.guardianOnReset;
  if (reset && play && guardianOnReset && (shape?.form !== "guardian" || shape.guardianAt !== guardianOnReset)) {
    // Stored HP still belong to the opening casting, even if the Hide has been used again since.
    row.play = afterDruidVitals({ ...play, tempHp: 0 }, false, true);
  } else if (reset && play?.druid && (shape?.form === "guardian" || shape?.form === "fluid")) {
    if (!play.tempHp) row.play = afterDruidVitals(play, false, true);
    else if (shape.form === "guardian") {
      const next = { ...shape };
      if (guardianOnReset && guardianOnReset === shape.guardianAt) next.guardianTemp = true;
      else delete next.guardianTemp;
      row.play = { ...play, druid: { ...play.druid, shape: next } };
    }
  }
  return stored !== guardianOnReset || row.play !== play;
}

interface DruidTurn {
  memberIds: readonly number[];
  countRound: boolean;
  round: number;
}

/** A roster edit can open the next turn. Losing only a representative of a group cannot. */
export function druidBoundary(before: RosterState, after: RosterState, applied: readonly DnD5eEncounterEvent[]): DruidTurn | undefined {
  if (after.phase !== "running" || !applied.length || applied.some(event => event.type === "restoreCombat")) return;
  const type = applied.some(event => event.type === "startCombat") ? "start" : "roster";
  if (!applied.some(event => event.type === "nextTurn") && !scheduledBoundaries(before, { type, after }).length) return;
  const slot = currentSlot(after);
  return { memberIds: slot?.memberIds ?? [], round: after.currentRound,
    countRound: !!slot && after.currentRound > 1 && !isExtraTurn(slot.id) };
}

type DruidBoard = { before: RosterState; after: RosterState };

// Linked and manually tracked spells already have public board checks. Distinguish a replacement from an edit.
export function concentrationId(effects: EffectSlice | undefined, instanceId: number) {
  if (effects?.manualConcentration.includes(instanceId)) return 0;
  return effects?.applications.find(app => app.source === instanceId &&
    app.recipients.some(recipient => !recipient.dormant && linked(app, recipient)))?.id;
}

export function replacesTempHp(events: readonly DnD5eEncounterEvent[], instanceId: number) {
  return events.some(event => event.type === "setTempHp" && event.values.targetId === instanceId && !event.values.correction);
}

/** Resolve duration and turn limits on the bound copy. This observes events after their other consequences. */
export function druidBoardEffects(
  play: PcPlayState, member: DnD5eEntityState, events: readonly DnD5eEncounterEvent[], turn?: DruidTurn,
  board?: DruidBoard,
) {
  const replaced = replacesTempHp(events, member.instanceId);
  let next = afterLiveDruidVitals(play, {
    currentHp: member.currentHp, maxHp: member.maxHp, tempHp: member.tempHp ?? 0, conditions: [], exhaustion: member.exhaustion ?? play.exhaustion,
  }, member, replaced);
  const held = next.druid && druidConcentration(next.druid);
  if (next.druid && held) {
    const prior = concentrationId(board?.before.phase === "running" ? board.before.effects : undefined, member.instanceId);
    const current = concentrationId(board?.after.effects, member.instanceId);
    if (held.boardLink !== undefined && held.boardLink !== current) {
      next = endDruidConcentration(next);
    } else if (current !== undefined && prior !== current) {
      // A recast gets a fresh identity. An application already on the board cannot claim it.
      const druid = { ...next.druid };
      if ("form" in held) druid.shape = { ...held, boardLink: current };
      else druid.call = { ...held, boardLink: current };
      next = { ...next, druid };
    } else if (held.boardLink === undefined && board?.after.settings.automation.concentrationChecks !== false) {
      for (const event of events) if (event.type === "damage" && event.values.targetId === member.instanceId) {
        next = druidDamage(next, event.values.amount);
      }
    }
  }
  const old = next.druid;
  if (!old) return next;
  if (board && (old.buried || member.inGrave && (old.clocks?.length || old.strikes))) {
    const clock = pcBuriedTurns(board.before, board.after, member.instanceId, !!turn, old.buried);
    if (clock) {
      const druid = { ...old };
      for (const start of clock.starts) {
        advanceDruidTurn(druid, start.buried ? "missed" : true, !start.extra && start.round > 1 ? 1 : 0, start.round);
        // A surviving group's actual turn has yet to finish.
        if (start.passed) advanceDruidTurn(druid, false, 0);
      }
      if (turn && !clock.starts.length) advanceDruidTurn(druid, false, 0);
      if (clock.buried.length && (druid.clocks?.length || druid.strikes)) druid.buried = clock.buried;
      else delete druid.buried;
      return sameJson(old, druid) ? next : { ...next, druid };
    }
  }
  if (!turn) return next;
  const own = turn.memberIds.includes(member.instanceId);
  if (!old.step && !old.lunar && !old.strikes?.wrath?.lastTurn && (!own || !(old.strikes?.starfall || old.strikes?.wrath
    || old.primalStrike || old.resurgenceUsed || old.shape?.spell === "roar"
    || healingChangesOnTurn(old) || old.beastUses?.some(use => use.actor === "form" && use.wait)
    || turn.countRound && old.clocks?.some(clock => clock.countedRound !== turn.round)))) return next;
  const druid = { ...old };
  advanceDruidTurn(druid, own, turn.countRound ? 1 : 0, turn.round);
  return { ...next, druid };
}
