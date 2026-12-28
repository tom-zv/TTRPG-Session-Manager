import type { PcCatalogOptionDetail } from "shared/DTO/pcCatalog/types.js";

export const EVIL_ALIGNMENTS = ["Lawful Evil", "Neutral Evil", "Chaotic Evil"] as const;
export const OTHER_ALIGNMENTS = ["Lawful Good", "Neutral Good", "Chaotic Good", "Lawful Neutral", "Neutral", "Chaotic Neutral"] as const;
const alignments = [...EVIL_ALIGNMENTS, ...OTHER_ALIGNMENTS];

/** Story allows free text. Require an exact standard alignment or its usual abbreviation at this decision. */
export function oathAlignment(text?: string) {
  const value = text?.trim().replace(/\s+/g, " ").toLowerCase();
  if (value === "true neutral" || value === "tn") return "Neutral";
  return alignments.find(name => name.toLowerCase() === value || name.split(" ").map(word => word[0]).join("").toLowerCase() === value);
}

export function oathChoice(option: PcCatalogOptionDetail | null | undefined, level?: number) {
  if (option?.kind !== "subclass" || option.origin !== "imported" || !option.metadata.paladin) return;
  if (option.metadata.paladin === "supersededOath") return "This oath was replaced. Choose its 2024 printing for this Paladin.";
  if (option.metadata.paladin === "ebon") return;
  if (level !== undefined && level < 3) return "A Paladin chooses a Sacred Oath at Paladin level 3.";
}

export function needsOathApproval(option?: PcCatalogOptionDetail | null) {
  return option?.kind === "subclass" && option.origin === "imported" && option.metadata.paladin === "oathbreaker";
}
