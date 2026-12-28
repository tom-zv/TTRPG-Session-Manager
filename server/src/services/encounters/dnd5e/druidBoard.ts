import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { RosterState } from "shared/domain/encounters/dnd5e/combat/rosterTypes.js";
import { scheduledBoundaries } from "shared/domain/encounters/dnd5e/combat/timing.js";
import { currentSlot, isExtraTurn } from "shared/domain/encounters/dnd5e/combat/turnSlots.js";
import { linked } from "shared/domain/encounters/dnd5e/combat/applications.js";
import { druidConcentration, druidDamage, endDruidConcentration } from "shared/domain/encounters/dnd5e/pcDruid/concentration.js";
import { advanceDruidTurn, healingChangesOnTurn, retainDruidClocks } from "shared/domain/encounters/dnd5e/pcDruid/timing.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import { afterDruidVitals, afterLiveDruidVitals } from "shared/domain/encounters/dnd5e/pcDruid/recovery.js";
import type { PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";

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
  if (reset && play?.druid && (shape?.form === "guardian" || shape?.form === "fluid")) {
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

type ConcentrationBoard = { before?: RosterState["effects"]; after?: RosterState["effects"]; checks?: boolean };

// Linked and manually tracked spells already have public board checks. Distinguish a replacement from an edit.
function concentrationId(effects: RosterState["effects"], instanceId: number) {
  if (effects?.manualConcentration.includes(instanceId)) return 0;
  return effects?.applications.find(app => app.source === instanceId &&
    app.recipients.some(recipient => !recipient.dormant && linked(app, recipient)))?.id;
}

/** Resolve duration and turn limits on the bound copy. This observes events after their other consequences. */
export function druidBoardEffects(
  play: PcPlayState, member: DnD5eEntityState, events: readonly DnD5eEncounterEvent[], turn?: DruidTurn,
  board?: ConcentrationBoard,
) {
  const replaced = events.some(event => event.type === "setTempHp" && event.values.targetId === member.instanceId && !event.values.correction);
  let next = afterLiveDruidVitals(play, {
    currentHp: member.currentHp, maxHp: member.maxHp, tempHp: member.tempHp ?? 0, conditions: [], exhaustion: member.exhaustion ?? play.exhaustion,
  }, member, replaced);
  if (next.druid && druidConcentration(next.druid)) {
    const prior = concentrationId(board?.before, member.instanceId);
    if (prior !== undefined && prior !== concentrationId(board?.after, member.instanceId)) {
      next = endDruidConcentration(next);
    } else if (!member.isConcentrating && board?.checks !== false) {
      for (const event of events) if (event.type === "damage" && event.values.targetId === member.instanceId) {
        next = druidDamage(next, event.values.amount);
      }
    }
  }
  if (!turn || !next.druid) return next;
  const own = turn.memberIds.includes(member.instanceId);
  const old = next.druid;
  if (!old.step && !old.lunar && !old.strikes?.wrath?.lastTurn && (!own || !(old.strikes?.starfall || old.strikes?.wrath
    || old.primalStrike || old.resurgenceUsed || old.shape?.spell === "roar"
    || healingChangesOnTurn(old) || old.beastUses?.some(use => use.actor === "form" && use.wait)
    || turn.countRound && old.clocks?.some(clock => clock.countedRound !== turn.round)))) return next;
  const druid = { ...old };
  advanceDruidTurn(druid, own, turn.countRound ? 1 : 0, turn.round);
  return { ...next, druid };
}
