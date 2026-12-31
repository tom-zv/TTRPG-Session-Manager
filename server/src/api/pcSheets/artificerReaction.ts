import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { type ArtificerCharge, reverseArtificerCharges } from "./artificerCharges.js";

/** The owner's reaction can remove one of several companions, spend a charge or pay with a stamped pool. */
export interface ArtificerReaction {
  build: number;
  /** Absent for a charge that anybody's item paid. */
  classId?: ArtificerState["classId"];
  charge?: ArtificerCharge;
  companions?: { before: ArtificerState["companions"]; after: ArtificerState["companions"] };
}

export function artificerReaction(before: PcPlayState, after: PcPlayState, build: number, charge?: ArtificerCharge): ArtificerReaction {
  const was = before.artificer?.companions;
  const now = after.artificer;
  if (!now) throw new Error("Missing Artificer reaction.");
  return {
    build, classId: now.classId, ...(charge && { charge }),
    ...(!sameJson(was, now.companions) && { companions: { before: was, after: now.companions } }),
  };
}

export interface ArtificerStand {
  buildRevision: number;
  state?: ArtificerState;
  items: PcInventoryRow[];
}

/** Check private costs in correction order. Never revive a replaced companion or overwrite a later item's count. */
export function canRestoreWorkshop(stand: ArtificerStand, changes: readonly ArtificerReaction[], redo: boolean) {
  let held = stand.state?.companions;
  const charges: ArtificerCharge[] = [];
  for (const { build, classId, charge, companions } of changes) {
    if (build !== stand.buildRevision || (classId && stand.state && stand.state.classId !== classId)) return false;
    if (charge) charges.push(charge);
    if (!companions) continue;
    if (!sameJson(held, redo ? companions.before : companions.after)) return false;
    held = redo ? companions.after : companions.before;
  }
  return !!reverseArtificerCharges(stand.items, charges, redo);
}

/** Actions are already in reversal order. Keep all unrelated workshop state. */
export function restoreCompanions(play: PcPlayState, build: number, changes: readonly ArtificerReaction[], redo: boolean): PcPlayState {
  for (const { build: at, classId, companions } of changes) {
    const state = play.artificer;
    if (at !== build || !companions || !classId || (state && state.classId !== classId)) continue;
    play = { ...play, artificer: { ...state, classId, companions: redo ? companions.after : companions.before } };
  }
  return play;
}
