import type { ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { activeGear } from "../pcDruid/projection.js";
import { requireAction, type ActionPlan, type Workshop } from "./draft.js";

type Power = Extract<ArtificerAction, { type: "sharpener" | "repel" | "dazzle" | "dazzlingLight" | "windingPath" }>;
export type SpendCharge = (rowId: string) => ActionPlan;

/** These Eberron items need a wearing or holding control even if their use has no passive numerical modifier. */
export function wearablePower(row: PcInventoryRow) {
  const item = row.item;
  if (item?.source !== "EFA" || item.hidden) return;
  switch (item.name) {
    case "Mind Sharpener": return "sharpener";
    case "Repulsion Shield": return "repel";
    case "Boots of the Winding Path": return "windingPath";
    case "Helm of Awareness": return "helm";
    case "Spell-Refueling Ring": return "refuel";
  }
  if (item.name.startsWith("Dazzling ")) return "dazzle";
}

const plans = {
  sharpener: "mind-sharpener", repel: "repulsion-shield", dazzle: "dazzling-weapon", dazzlingLight: "dazzling-weapon",
  windingPath: "boots-of-the-winding-path",
};

export function itemPower(draft: Workshop, action: Power, spendCharge: SpendCharge) {
  const { rowId, type } = action;
  const row = draft.row(rowId);
  const item = draft.options.artificer?.items.find(item => item.id === row.itemId && item.source === "EFA" && item.plans.includes(plans[type]));
  requireAction(item && activeGear(draft.sheet).includes(row) && row.equipped && (type === "repel" || row.copy?.attuned), "Equip the printed item and complete any required attunement first.");
  const { state } = draft;
  if (type === "windingPath") {
    requireAction(action.occupiedThisTurn && action.distance >= 1 && action.distance <= 15, "Choose a visible, unoccupied space you occupied this turn.");
    state.last = `Boots of the Winding Path · Teleport ${action.distance} ft. as a Bonus Action.`;
    return;
  }
  if (type === "dazzlingLight") {
    const lit = new Set(state.litWeapons);
    if (action.lit) lit.add(rowId);
    else lit.delete(rowId);
    state.litWeapons = [...lit];
    state.last = `${row.name} · ${action.lit ? "Bright Light 30 ft., then Dim Light 30 ft." : "Light extinguished."}`;
    return;
  }
  const spent = spendCharge(rowId);
  if ("ok" in spent) return spent;
  requireAction(spent.change.items, "This item needs a charge.", "resource");
  draft.items = spent.change.items;
  switch (type) {
    case "sharpener":
      requireAction(action.failedConcentration, "This reaction needs a failed Constitution save to maintain Concentration.");
      state.last = "Mind Sharpener · Concentration save succeeds instead.";
      break;
    case "repel":
      requireAction(action.hit && action.distance >= 1 && action.distance <= 15, "Use this reaction after a qualifying melee hit within 5 feet.");
      state.last = `Repulsion Shield · Push ${action.target} straight away ${action.distance} ft.`;
      break;
    case "dazzle": {
      requireAction(action.hit, "Use this reaction immediately after an attack hits you.");
      const effect = "Blinded until the end of its next turn";
      const outcome = action.save === undefined ? `DC 15 Constitution save or ${effect}` : action.save >= 15 ? "Save succeeds" : effect;
      state.last = `${item.name} · ${action.target} · ${outcome}.`;
      break;
    }
  }
}
