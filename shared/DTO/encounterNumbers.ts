import type { StatCard } from "shared/domain/dnd5e/armorClass.js";

/**
 * What a character's private sheet and the board make together, for each character in sight in a running fight. The total is
 * everybody's. What it is made of reaches the GM and who may read that sheet.
 */
export interface EncounterNumbers {
  members: { instanceId: number; ac: number; card?: StatCard }[];
}
