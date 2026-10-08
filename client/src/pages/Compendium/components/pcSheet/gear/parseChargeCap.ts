import { INVENTORY_LIMITS } from "shared/domain/encounters/dnd5e/inventory.js";

/** Reads the "max charges" text: empty means no cap; otherwise a whole number from 1 to the limit. */
export function parseChargeCap(text: string): number | undefined | { error: string } {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < 1 || value > INVENTORY_LIMITS.charges) {
    return { error: `Max charges must be a whole number from 1 to ${INVENTORY_LIMITS.charges}.` };
  }
  return value;
}
