import type { StatCard } from "shared/domain/dnd5e/armorClass.js";

/**
 * What a character's private sheet and the board make together, for each character in sight in a running fight. The total is
 * everybody's. What it is made of reaches the GM and who may read that sheet.
 */
export interface EncounterNumbers {
  /** Only the outward lines of other bearers, for creatures this seat runs. */
  nearby?: Record<number, import("shared/domain/encounters/dnd5e/combat/changesNow.js").BoardChange[]>;
  members: { instanceId: number; ac: number; card?: StatCard;
    speeds: Record<string, number>; speedCard?: import("shared/domain/dnd5e/speed.js").SpeedCard;
    /** For the GM: the one copy that the sheet belongs to in this fight. Its Hit Points go home. */
    bound?: true; rolls?: import("shared/domain/encounters/dnd5e/combat/rollsNow.js").BoardRolls }[];
}
