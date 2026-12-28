import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { settleArtificerField } from "shared/domain/encounters/dnd5e/artificer/benefits.js";
import { artificerOf, wornArcaneArmor } from "shared/domain/encounters/dnd5e/artificer/rules.js";
import type { DnD5eEntityState } from "shared/domain/encounters/dnd5e/entity.js";
import type { DnD5eEncounterEvent } from "shared/domain/encounters/dnd5e/events/types.js";
import type { PcSheetRow } from "src/api/pcSheets/pcSheetModel.js";

/** Private history only. Never copy a class, inventory row, or spell into the board operation. */
type Balance = Pick<ArtificerState, "field" | "fieldOnReset" | "last">;
export type ArtificerFieldChange = { entityId: number; instanceId: number; buildRevision?: number } & (
  | { amount: number } // Older events could only spend the opening grant.
  | { classId: ArtificerState["classId"]; armor: ArtificerState["armor"]; before: Balance; after: Balance }
);

const balance = ({ field, fieldOnReset, last }: ArtificerState): Balance => ({ field, fieldOnReset, last });
const matches = (left: Balance, right: Balance) => left.field === right.field && left.fieldOnReset === right.fieldOnReset;

/** Doffing keeps the suit's designation. Check that the character can still use it. */
export function wearsGuardian({ build, play }: PcSheetRow, items: readonly PcInventoryRow[]) {
  const state = play?.artificer;
  const owner = state && build && artificerOf(build);
  return owner?.model === "Guardian" && state?.classId === owner.id && !!wornArcaneArmor(owner, state, items);
}

/** A sheet command with its own board journal can replace the field without changing the amount. */
export function artificerFieldChange(
  entityId: number, instanceId: number, before: PcPlayState, after: PcPlayState | undefined,
  buildRevision: number, raised = false,
): ArtificerFieldChange | undefined {
  const old = before.artificer;
  const next = after?.artificer;
  if (!old || !next || old.classId !== next.classId || old.armor !== next.armor
    || next.fieldOnReset === undefined || (!raised && matches(old, next))) return;
  return { entityId, instanceId, buildRevision, classId: old.classId, armor: old.armor, before: balance(old), after: balance(next) };
}

/** A positive GM correction and partial damage keep the source. A new accepted grant replaces it even on a tie. */
export function artificerBoardEffects(
  play: PcPlayState, member: DnD5eEntityState, events: readonly DnD5eEncounterEvent[], buildRevision: number,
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
  const change = artificerFieldChange(member.templateId, member.instanceId, play, next, buildRevision);
  if (change) return { change, play: next };
}

/** Test the whole private balance, including its independent opening owner. A later display message is unrelated. */
function replayField(old: ArtificerState, change: ArtificerFieldChange, redo: boolean) {
  const legacy = "amount" in change;
  if (!legacy && (old.classId !== change.classId || old.armor !== change.armor)) return;
  const before: Balance = legacy ? { field: change.amount } : change.before;
  const after: Balance = legacy ? { fieldOnReset: change.amount } : change.after;
  const [from, to] = redo ? [before, after] : [after, before];
  if (!matches(old, from)) return;
  const state = { ...old };
  delete state.field;
  delete state.fieldOnReset;
  if (to.field) state.field = to.field;
  if (to.fieldOnReset !== undefined) state.fieldOnReset = to.fieldOnReset;
  if (old.last === from.last && !legacy) {
    if (to.last) state.last = to.last;
    else delete state.last;
  }
  return state;
}

/** A rewind can include spending, replacing and raising several Fields. Keep a newer edit across the whole range. */
export function replayFields(current: ArtificerState, changes: readonly ArtificerFieldChange[], redo: boolean) {
  for (const change of changes) {
    const restored = replayField(current, change, redo);
    if (!restored) return;
    current = restored;
  }
  return current;
}

/** Apply the approved changes after any reaction on this sheet, preserving unrelated workshop state. */
export function restoreArtificerFields(play: PcPlayState, changes: readonly ArtificerFieldChange[], redo: boolean) {
  const old = play.artificer;
  if (!old || !changes.length) return play;
  const state = replayFields(old, changes, redo);
  return !state || (matches(old, state) && old.last === state.last) ? play : { ...play, artificer: state };
}

/** Reset discards board vitals. An ordinary release keeps the live source, including a corrected positive balance. */
export function releaseArtificerField(play: PcPlayState, reset: boolean) {
  const old = play.artificer;
  if (!old || (!old.field && old.fieldOnReset === undefined)) return play;
  const field = reset && old.fieldOnReset !== undefined ? old.fieldOnReset : old.field;
  const held = play.tempHp && field ? Math.max(field, play.tempHp) : undefined;
  if (old.fieldOnReset === undefined && held === old.field) return play;
  const state = { ...old };
  if (held) state.field = held;
  else delete state.field;
  delete state.fieldOnReset;
  return { ...play, artificer: state };
}
