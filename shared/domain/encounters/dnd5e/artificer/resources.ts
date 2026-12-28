import type { ArtificerState } from "shared/DTO/pcSheets/artificer.js";
import type { PcBuild, PcInventoryRow, PcPlayState, PcPoolView, PcRestKind, PcSheet } from "shared/DTO/pcSheets/types.js";
import { artificerOf, artificerState } from "./rules.js";

/** The created slot is spendable normally, but has a different owner from Flexible Casting. */
export function withDrainedSlot(build: PcBuild, play: PcPlayState, slots: ReadonlyMap<number, number>) {
  const level = play.artificer?.drainedSlot;
  if (level !== 1 && level !== 2) return slots;
  const owner = artificerOf(build);
  if (!owner?.has("Magic Item Tinker") || play.artificer?.classId !== owner.id) return slots;
  return new Map(slots).set(level, (slots.get(level) ?? 0) + 1);
}

/** Adjust only calculated pools. Never replace an owner's manual counters or the saved catalog snapshots. */
export function artificerRecovery(build: PcBuild, play: PcPlayState, attuned: number, pools: Omit<PcPoolView, "spent" | "current">[]) {
  const owner = artificerOf(build);
  if (!owner) return;
  for (const held of build.pools) {
    if (held.scaling?.classId !== owner.id || !owner.feature(held.source.name)?.poolIds?.includes(held.id)) continue;
    const pool = pools.find(p => p.id === held.id);
    if (!pool) continue;
    if (held.resourceKey === "spell-storing-item" && play.artificer?.stored) {
      pool.recovery = [{ on: "manual", kind: "manual", description: "Store a new spell to reset uses" }];
    }
    if (held.resourceKey === "flash-of-genius" && attuned && owner.has("Soul of Artifice")) {
      pool.recovery = [...pool.recovery.filter(rule => rule.on !== "short"), { on: "short", kind: "all" }];
    }
  }
}

/** Refer to the individual object, even if two carried copies have the same printing and label. */
export function trimGear(state: ArtificerState, items: readonly PcInventoryRow[]) {
  const remains = (id: string) => items.some(item => item.rowId === id);
  if (state.stored && !remains(state.stored.rowId)) delete state.stored;
  if (state.firearm && !remains(state.firearm)) delete state.firearm;
  if (state.armor && !remains(state.armor)) state.armor = null;
  if (state.refueled) state.refueled = state.refueled.filter(remains);
  if (state.litWeapons) state.litWeapons = state.litWeapons.filter(remains);
  const held = (entry: { rowId: string; itemId: number }) => items.some(row => row.rowId === entry.rowId && row.itemId === entry.itemId);
  if (state.toolForms) state.toolForms = state.toolForms.filter(held);
  if (state.toolUses) state.toolUses = state.toolUses.filter(held);
}

export function restArtificer(
  sheet: PcSheet, rested: PcPlayState, recharged: PcInventoryRow[] | undefined, kind: PcRestKind, dawn: boolean,
) {
  const owner = artificerOf(sheet.build);
  if (!owner) return recharged;
  const state = { ...artificerState(sheet, owner), rest: kind };
  rested.artificer = state;
  delete state.modelChanged;
  delete state.last;
  delete state.joltUsed;
  delete state.turnBonuses;
  delete state.cast;
  delete state.stature;
  delete state.struck;
  delete state.flight;
  state.effects = kind === "short" && owner.level >= 15 && state.effects?.includes("Resilience") ? ["Resilience"] : undefined;
  if (state.stored) state.stored = { ...state.stored, usedThisTurn: undefined };
  if (state.toolUses) {
    if (dawn) delete state.toolUses;
    else state.toolUses = state.toolUses.map(({ grant, ...spent }) => grant && kind === "short" && grant.hours > 1
      ? { ...spent, grant: { ...grant, hours: grant.hours - 1 } } : spent);
  }
  if (kind === "short") {
    state.companions = state.companions?.filter(ally => ally.kind !== "cannon");
    return recharged;
  }
  delete state.drainedSlot;
  delete state.cantripChanged;
  delete state.storedToday;
  delete state.carved;
  delete state.made;
  delete state.mapped;
  delete state.builtDefender;
  delete state.field;
  delete state.fieldOnReset;
  if (dawn) delete state.refueled;
  // A long rest outlasts a cannon. A defender or homunculus that is still alive can rest with its maker.
  if (state.companions) state.companions = state.companions.flatMap(ally => {
    if (ally.kind === "cannon" || ally.kind === "companion") return [];
    if (ally.hp <= 0) return [ally];
    const dice = ally.kind === "defender" ? owner.level : ally.spellLevel ?? 2;
    return [{ ...ally, hp: 5 + dice * 5, repairs: 0, hitDiceSpent: 0, tempHp: 0 }];
  });
  const items = recharged ?? sheet.inventory.items;
  const kept = items.filter(row => row.copy?.artificer?.kind !== "elixir" && row.copy?.artificer?.kind !== "tinker");
  trimGear(state, kept);
  return kept.length === items.length ? recharged : kept;
}
