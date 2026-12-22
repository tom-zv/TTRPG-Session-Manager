import type { DnD5eEntityDetails } from "../domain/encounters/dnd5e/entity.js";

/** GM template inputs. The live roster owns per-instance overrides and PC carry. */
export interface EncounterPrepTemplate extends Pick<DnD5eEntityDetails, "templateId" | "name" | "role" | "source" | "hp" | "iconKey"> {
  tacticalRoles?: import("../domain/encounters/dnd5e/catalog.js").TacticalRole[];
  partyMember: boolean;
  cr: string | null;
  hpFormula: string | null;
  dexterity: number | null;
  /** Current total class level, unknown for an unavailable or unbuilt sheet. */
  pcLevel: number | null;
}

export interface EncounterPrep {
  campaignId: number;
  templates: EncounterPrepTemplate[];
}
