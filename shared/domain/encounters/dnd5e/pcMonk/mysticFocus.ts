import type { PcBuild, PcPlayState, PcPoolId, PcPoolView, PcSheet } from "shared/DTO/pcSheets/types.js";
import { classCasting, spellcastingSlots } from "../pcClassRules.js";
import { pcCreatedSlots, pcSlotConversion, pcSlotPoolId } from "../pcSlotConversion.js";
import { pcPoolSpent } from "../pcSheet.js";
import { setSpentCount } from "../pcPoolCounts.js";

type Held = Pick<PcBuild, "classes" | "features" | "pools">;

/** AU p. 12. The existing conversion mark holds the printed costs and minimum Monk levels. */
export function mysticFocus(build: Held, poolId?: PcPoolId) {
  const matches = build.pools.filter(pool => pool.resourceKey === "focus-points" && (!poolId || pool.id === poolId));
  if (matches.length !== 1) return;
  const focus = matches[0];
  const conversion = pcSlotConversion(build, focus.id);
  if (conversion?.slot === "recover") return { id: focus.id, costs: conversion.costs };
}

/** Even with full HP and Focus, initiative can offer a useful exchange. Ignore spent counts from lost levels. */
export function hasMysticSlot(build: Held, play: PcPlayState, poolId: PcPoolId): boolean {
  const rule = mysticFocus(build, poolId);
  if (!rule) return false;
  const { slots } = spellcastingSlots(build.classes);
  const created = pcCreatedSlots(build, play);
  return [...rule.costs.keys()].some(level => (slots[level - 1] || created.get(level)) && pcPoolSpent(play.spent, pcSlotPoolId(level)) > 0)
    || build.classes.some(entry => {
      const pact = classCasting(entry).pact;
      return !!pact && pact.slots > 0 && rule.costs.has(pact.slotLevel) && pcPoolSpent(play.spent, `pact:${entry.id}`) > 0;
    });
}

/** Read the balances after other recovery, including Pact Magic, Arcane Recovery and the initiative snapshot. */
export function mysticSlots(sheet: PcSheet, spent: PcPlayState["spent"], poolId?: PcPoolId) {
  const rule = mysticFocus(sheet.build, poolId);
  const focus = rule && sheet.calculated.pools.find(pool => pool.id === rule.id);
  if (!focus || !rule || focus.unlimited) return [];
  const used = Math.min(focus.capacity, pcPoolSpent(spent, focus.id));
  return sheet.calculated.pools.flatMap(slot => {
    if ((slot.kind !== "slot" && slot.kind !== "pact") || !slot.slotLevel) return [];
    const points = rule.costs.get(slot.slotLevel);
    const expended = Math.min(slot.capacity, pcPoolSpent(spent, slot.id));
    if (!points || !expended || used + points > focus.capacity) return [];
    return [{ slot, focus, points, used, expended }];
  });
}

/** One optional exchange on a completed short rest or on acceptance of this Monk's Uncanny Metabolism. */
export function recoverMysticSlot(sheet: PcSheet, spent: PcPlayState["spent"], slotId: PcPoolId, focusId?: PcPoolId): boolean {
  const pick = mysticSlots(sheet, spent, focusId).find(({ slot }) => slot.id === slotId);
  if (!pick) return false;
  spent[pick.focus.id] = pick.used + pick.points;
  setSpentCount(spent, slotId, pick.expended - 1);
  return true;
}

export function mysticSlotLabel(slot: PcPoolView, points: number): string {
  return `${slot.kind === "pact" ? "Pact Magic" : "Spell"} slot · level ${slot.slotLevel} · ${points} Focus`;
}

/** The exchange happens after the refill. Show both steps even when the net change is a loss. */
export function mysticSlotBalance({ slot, focus, used, points, expended }: ReturnType<typeof mysticSlots>[number]) {
  const refilled = focus.capacity - used;
  const start = focus.current === refilled ? "" : focus.current + " → ";
  const remaining = slot.capacity - expended;
  const label = slot.kind === "pact" ? "Pact Magic" : `Level ${slot.slotLevel} slots`;
  return `Focus ${start}${refilled} → ${refilled - points} · ${label} ${remaining} → ${remaining + 1}`;
}
