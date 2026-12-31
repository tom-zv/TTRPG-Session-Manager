import type { ArtificerAction } from "shared/DTO/pcSheets/artificer.js";
import type { PcInventoryRow } from "shared/DTO/pcSheets/types.js";
import { activeGear } from "../pcDruid/projection.js";
import { requireAction, type ActionPlan, type Workshop } from "./draft.js";

type Power = Extract<ArtificerAction, { type: "sharpener" | "repel" | "dazzle" }>;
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
  sharpener: "mind-sharpener", repel: "repulsion-shield", dazzle: "dazzling-weapon",
};

export function itemPower(draft: Workshop, action: Power, spendCharge: SpendCharge) {
  const { rowId, type } = action;
  const row = draft.row(rowId);
  const item = draft.options.artificer?.items.find(item => item.id === row.itemId && item.source === "EFA" && item.plans.includes(plans[type]));
  requireAction(item && activeGear(draft.sheet).includes(row) && row.equipped && (type === "repel" || row.copy?.attuned), "Equip the printed item and complete any required attunement first.");
  const spent = spendCharge(rowId);
  if ("ok" in spent) return spent;
  requireAction(spent.change.items, "This item needs a charge.", "resource");
  draft.items = spent.change.items;
}
