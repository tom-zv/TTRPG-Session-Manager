import type { PcPlayState } from "shared/DTO/pcSheets/types.js";
import { settleArtificerField } from "shared/domain/encounters/dnd5e/artificer/benefits.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";

/** Private history only. Never copy a class, inventory row, or spell into the board operation. */
export interface ArtificerFieldChange {
  entityId: number;
  instanceId: number;
  amount: number;
}

/** A sheet command with its own board journal can replace the field without changing the amount. */
export function artificerFieldChange(
  entityId: number, instanceId: number, before: PcPlayState, after: PcPlayState | undefined,
): ArtificerFieldChange | undefined {
  const old = before.artificer;
  const next = after?.artificer;
  if (!old?.field || old.classId !== next?.classId || next.field || next.fieldOnReset !== old.field) return;
  return { entityId, instanceId, amount: old.field };
}

/** A positive GM correction and partial damage keep the source. A new accepted grant replaces it even on a tie. */
export function artificerBoardEffects(
  play: PcPlayState, member: DnD5eEntityState, events: readonly DnD5eEncounterEvent[],
) {
  const state = play.artificer;
  if (!state?.field) return;
  const spent = events.some(event => {
    if (event.type === "setTempHp") {
      return event.values.targetId === member.instanceId && (!event.values.correction || !event.values.tempHp);
    }
    return (event.type === "damage" || event.type === "seedPcVitals") &&
      event.values.targetId === member.instanceId && !member.tempHp;
  });
  if (!spent) return;
  const next = settleArtificerField(play, { live: true, replaced: true });
  const change = artificerFieldChange(member.templateId, member.instanceId, play, next);
  if (change) return { change, play: next };
}

/** The board can only spend the field the character brought in. Doffing or losing the suit cancels restoration. */
export function restoreArtificerField(play: PcPlayState, change: ArtificerFieldChange | undefined, redo: boolean) {
  const old = play.artificer;
  if (!old || !change || (redo ? old.field : old.fieldOnReset) !== change.amount) return play;
  if (redo) return settleArtificerField(play, { live: true, replaced: true });
  const state = { ...old, field: change.amount };
  delete state.fieldOnReset;
  return { ...play, artificer: state };
}

/** Reset discards board vitals. An ordinary release keeps the live source, including a corrected positive balance. */
export function releaseArtificerField(play: PcPlayState, reset: boolean) {
  const old = play.artificer;
  if (!old?.field && !old?.fieldOnReset) return play;
  if (old.field && play.tempHp > 0 && play.tempHp <= old.field) return play;
  const state = { ...old };
  if (reset && state.fieldOnReset) state.field = state.fieldOnReset;
  if (!play.tempHp) delete state.field;
  else if (state.field) state.field = Math.max(state.field, play.tempHp);
  delete state.fieldOnReset;
  return { ...play, artificer: state };
}
