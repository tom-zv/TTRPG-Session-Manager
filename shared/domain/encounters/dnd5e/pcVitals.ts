import type { PcAbility, PcArmorFormula, PcArmorId } from "shared/DTO/pcSheets/types.js";

function formula(
  id: string, label: string, base: number, abilities: PcAbility[],
  shield: PcArmorFormula["shield"] = "allowed", armor: PcArmorFormula["armor"] = "none",
): PcArmorFormula {
  return { id: `formula:${id}` as PcArmorId, label, base, abilities, armor, shield };
}

// An accepted mark contains only the ID, even when the viewer cannot read the catalog
// option. Import and calculation share its definition. Changed rules need a new ID.
export const PC_ARMOR_FORMULAS = {
  barbarian: formula("barbarian", "Unarmored Defense (Barbarian)", 10, ["dex", "con"]),
  monk: formula("monk", "Unarmored Defense (Monk)", 10, ["dex", "wis"], "forbidden"),
  draconic2014: formula("draconic-2014", "Draconic Resilience (2014)", 13, ["dex"]),
  draconic2024: formula("draconic-2024", "Draconic Resilience (2024)", 10, ["dex", "cha"]),
  dance: formula("dance", "Dazzling Footwork", 10, ["dex", "cha"], "forbidden"),
  autognome: formula("autognome", "Armored Casing", 13, ["dex"]),
  thriKreen: formula("thri-kreen", "Chameleon Carapace", 13, ["dex"]),
  goblin: formula("goblin", "Grit", 11, ["dex"]),
  tortle: formula("tortle", "Natural Armor (Tortle)", 17, [], "allowed", "cannotWear"),
  tortleTtp: formula("tortle-ttp", "Natural Armor (Tortle)", 17, [], "allowed", "any"),
};

const formulas = new Map<string, PcArmorFormula>(Object.values(PC_ARMOR_FORMULAS).map(entry => [entry.id, entry]));
export const pcArmorFormula = (id: string): PcArmorFormula | undefined => formulas.get(id);
