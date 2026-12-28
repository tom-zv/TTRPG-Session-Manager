import type { PcCalculatedSheet, PcClassId, PcPlayState } from "shared/DTO/pcSheets/types.js";
import type { PcDruid } from "./rules.js";

export const INNERVATE_SLOT = "slot:innervate";
export const INNERVATE_LABEL = "Innervate (level 4)";

/** All castings share one payment. Entries stay in order so Undo can distinguish the caster's own grant from gifts. */
export function gainInnervate(play: PcPlayState, at: number, classId?: PcClassId) {
  return [...play.innervate ?? [], { at, ...(classId && { classId }) }];
}

export function unusedInnervate(play: PcPlayState) {
  return (play.innervate ?? []).slice(play.spent[INNERVATE_SLOT] ?? 0);
}

export function releaseInnervate(play: PcPlayState, at: number) {
  if (!unusedInnervate(play).some(grant => grant.at === at && !grant.classId)) return;
  const next = { ...play, innervate: play.innervate?.filter(grant => grant.at !== at) };
  if (!next.innervate?.length) delete next.innervate;
  return next;
}

/** A lost caster level can retire a self-cast slot. Received magic doesn't require any particular class. */
export function reconcileInnervate(play: PcPlayState, druid?: PcDruid): PcPlayState {
  if (!play.innervate) return play;
  const paid = play.spent[INNERVATE_SLOT] ?? 0;
  let spent = 0;
  const innervate = play.innervate.filter((grant, index) => {
    if (grant.classId && (!druid?.warcraft || druid.level < 9 || grant.classId !== druid.entry.id)) return false;
    if (index < paid) spent++;
    return true;
  });
  if (play.innervate.length === innervate.length) return play;
  const next: PcPlayState = { ...play, innervate, spent: { ...play.spent } };
  if (!innervate.length) delete next.innervate;
  if (spent) next.spent[INNERVATE_SLOT] = spent;
  else delete next.spent[INNERVATE_SLOT];
  return next;
}

/** A spent slot is gone, even when the recipient can recover ordinary slots. Spell Recall restores its own debit. */
export function withInnervate(sheet: PcCalculatedSheet, play: PcPlayState) {
  const capacity = play.innervate?.length ?? 0;
  const spent = play.spent[INNERVATE_SLOT] ?? 0;
  if (spent < capacity) sheet.pools.push({
    id: INNERVATE_SLOT, kind: "manual", label: INNERVATE_LABEL, source: { name: "Innervate", book: "WoW" },
    slotLevel: 4, slotFor: sheet.spells.filter(row => row.prepared && row.eligible && !["companion", "dreams"].includes(row.druidGrant ?? "")
      && row.level >= 1 && row.level <= 4).map(row => row.id),
    capacity, spent, current: capacity - spent, recovery: [],
  });
  return sheet;
}
