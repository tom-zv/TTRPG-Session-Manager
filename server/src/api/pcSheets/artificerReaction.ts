import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcInventoryRow, PcPlayState } from "shared/DTO/pcSheets/types.js";
import { sameJson } from "shared/domain/sameJson.js";
import { type ArtificerCharge, reverseArtificerCharges } from "./artificerCharges.js";

type Decision = Pick<ArtificerState, "classId" | "cast" | "last">;
export interface ArtificerReaction {
  build: number;
  before?: Decision;
  after: Decision;
  owner?: { charge?: ArtificerCharge; companions?: { before: ArtificerState["companions"]; after: ArtificerState["companions"] } };
}

function decision({ classId, cast, last }: ArtificerState): Decision {
  return { classId, cast, last };
}

/** Private reaction history. Include an at-will or retained-slot cast even when no pool moved. */
export function artificerReaction(before: PcPlayState, after: PcPlayState, build: number): ArtificerReaction | undefined {
  if (!after.artificer?.cast || sameJson(before.artificer?.cast, after.artificer.cast)) return;
  return { build, before: before.artificer && decision(before.artificer), after: decision(after.artificer) };
}

/** The owner's reaction can remove one of several companions, spend a charge or pay with a stamped pool. */
export function ownerReaction(before: PcPlayState, after: PcPlayState, build: number, charge?: ArtificerCharge): ArtificerReaction {
  const was = before.artificer;
  const now = after.artificer;
  if (!now) throw new Error("Missing Artificer reaction.");
  return {
    build, before: was && { classId: was.classId, last: was.last }, after: { classId: now.classId, last: now.last },
    owner: {
      ...(charge && { charge }),
      ...(!sameJson(was?.companions, now.companions) && { companions: { before: was?.companions, after: now.companions } }),
    },
  };
}

export type FieldGear = Pick<PcDruidPlay, "shape" | "dropped">;

export interface ArtificerStand {
  buildRevision: number;
  state?: ArtificerState;
  wearsGuardian?: boolean;
  canRaiseField?: (gear: FieldGear) => boolean;
  items: PcInventoryRow[];
}

/** Check private costs in correction order. Never revive a replaced companion or overwrite a later item's count. */
export function canRestoreWorkshop(stand: ArtificerStand, changes: readonly ArtificerReaction[], redo: boolean) {
  let companions = stand.state?.companions;
  let cast = stand.state?.cast;
  const charges: ArtificerCharge[] = [];
  for (const { owner, build, before, after } of changes) {
    if (build !== stand.buildRevision || (stand.state && stand.state.classId !== after.classId)) return false;
    if (!owner) {
      if (!sameJson(cast, (redo ? before : after)?.cast)) return false;
      cast = (redo ? after : before)?.cast;
      continue;
    }
    if (owner.charge) charges.push(owner.charge);
    if (owner.companions) {
      if (!sameJson(companions, redo ? owner.companions.before : owner.companions.after)) return false;
      companions = redo ? owner.companions.after : owner.companions.before;
    }
  }
  return !!reverseArtificerCharges(stand.items, charges, redo);
}

/** Actions are already in reversal order. Keep a newer cast, independently updated messages and all unrelated workshop state. */
export function restoreArtificerReactions(play: PcPlayState, build: number, changes: readonly ArtificerReaction[], redo: boolean) {
  for (const change of changes) {
    if (change.build !== build) continue;
    const from = redo ? change.before : change.after;
    const to = redo ? change.after : change.before;
    const state = play.artificer;
    if (state && state.classId !== change.after.classId) continue;
    const restored: ArtificerState = { ...state, classId: change.after.classId };
    if (change.owner) {
      const { companions } = change.owner;
      if (companions) restored.companions = redo ? companions.after : companions.before;
    } else {
      if (!sameJson(state?.cast, from?.cast)) continue;
      if (to?.cast) restored.cast = to.cast;
      else delete restored.cast;
    }
    if (state?.last === from?.last) {
      if (to?.last) restored.last = to.last;
      else delete restored.last;
    }
    play = { ...play };
    if (!to && Object.keys(restored).length === 1) delete play.artificer;
    else play.artificer = restored;
  }
  return play;
}
