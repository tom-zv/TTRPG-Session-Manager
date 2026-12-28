import type { PcInventoryRowId } from "./types.js";

/** Withdrawn vials last until this character casts the spell again, even after the cauldron is gone. */
export interface PcCauldron {
  /** Omitted from a player's view when the previously chosen item is unavailable. */
  potionId?: number;
  remaining: number;
  /** An ally can take a vial directly. This is a hand-off record on the caster, not a write to another sheet. */
  allies: string[];
}

export type PcCauldronAction =
  | { type: "withdraw"; ally?: string }
  | { type: "give"; rowId: PcInventoryRowId; ally: string }
  | { type: "consumed"; index: number }
  | { type: "expire" };

export interface CauldronPotion {
  id: number;
  name: string;
  source: string;
  rarity: string;
  category?: string;
}
