import type { PcDruidBeastChoice, PcDruidPlay } from "shared/DTO/pcSheets/druid.js";
import type { PcInventoryRow, PcItemPoolId, PcPlayState, PcPoolView } from "shared/DTO/pcSheets/types.js";

export type GuardianRank = 1 | 2 | 3;

export function guardianRank(importKey: unknown): GuardianRank | undefined {
  switch (importKey) {
    case "named:hide of the feral guardian (dormant)|egw": return 1;
    case "named:hide of the feral guardian (awakened)|egw": return 2;
    case "named:hide of the feral guardian (exalted)|egw": return 3;
  }
}

export function wornGuardian(items: readonly PcInventoryRow[], state?: PcDruidPlay) {
  return items.find(row => row.itemId !== undefined && row.rules?.feralGuardian && row.copy?.attuned
    && row.equipped && !state?.dropped?.includes(row.rowId));
}

/** Keep the existing item pool, including its pre-link name key, when turning the spell into a form action. */
export function guardianPool(row: PcInventoryRow, play: PcPlayState): PcPoolView {
  const effect = row.rules?.effects?.find(effect => effect.kind === "spell" && effect.name.toLowerCase() === "polymorph");
  const spellId = effect?.kind === "spell" ? effect.spellId : undefined;
  const nameKey: PcItemPoolId = `item:${row.rowId}:polymorph`;
  const id: PcItemPoolId = spellId === undefined ? nameKey : `item:${row.rowId}:#${spellId}`;
  const spent = play.spent[id] ?? play.spent[nameKey] ?? 0;
  return { id, ...(id !== nameKey && { legacyId: nameKey }), kind: "item", label: "Feral Guardian · Polymorph",
    source: { name: row.name }, current: Math.max(0, 1 - spent), spent, capacity: 1, recovery: [{ on: "dawn", kind: "manual" }] };
}

/** The vestige names two exceptions to the normal Beast requirement. Never broaden Wild Shape. */
export function guardianForm(form: Pick<PcDruidBeastChoice, "name" | "source" | "creatureType" | "cr">, rank: GuardianRank, level: number) {
  if (form.cr > level) return;
  const { name, source, creatureType } = form;
  if (name === "Giant Owl" && source === "XMM" && creatureType === "celestial") return "Giant Owl";
  if (rank >= 2 && name === "Polar Bear" && source === "XMM" && creatureType === "beast") return "Cave Bear";
  if (rank >= 3 && name === "Guardian Wolf" && source === "EGW" && creatureType === "monstrosity") return "Guardian Wolf";
}

export function guardianSnapshot(state: PcDruidPlay) {
  return state.shape?.form === "guardian" && state.shape.guardianAt === state.guardian?.at ? state.guardian?.beast : undefined;
}

export function guardianBonus(items: readonly PcInventoryRow[], state?: PcDruidPlay) {
  return state?.shape ? wornGuardian(items, state)?.rules?.feralGuardian ?? 0 : 0;
}

/** Ending concentration uncovers an earlier, still-running shape. A zero-HP ending may end it too. */
export function endGuardian(state: Pick<PcDruidPlay, "shape" | "covered">) {
  if (state.shape?.form !== "guardian") return;
  if (state.covered) state.shape = state.covered;
  else delete state.shape;
  delete state.covered;
}
