import type { DnD5eEncounter } from "shared/domain/encounters/dnd5e/encounter.js";
import { reviewAdded, type AddedPc, type AdditionReceipt } from "./partyAdditions.js";

/** What the removal review knows about the latest party addition. */
export type PartyRecord =
  /** The accepted operation named these copies. */
  | { attribution: "exact"; receipt: AdditionReceipt }
  /** The request was accepted but its operation never reached this page, so the GM chooses every PC. */
  | { attribution: "unknown"; encounterId: number };

/**
 * The review of the latest party addition. Exact copies come from the operation that addition
 * caused, never from comparing boards, so another GM's addition cannot be credited to this one.
 * Without that operation the GM chooses each PC and none is preselected.
 */
export function usePartyAdditions(encounter: DnD5eEncounter | null | undefined, record: PartyRecord | undefined) {
  if (!encounter || !record) return { attribution: undefined, review: [] as AddedPc[] };
  const board = encounter.id;
  if (record.attribution === "exact") {
    if (record.receipt.encounterId !== board) return { attribution: undefined, review: [] as AddedPc[] };
    const present = new Set(encounter.entities.map(member => member.instanceId));
    return { attribution: "exact" as const,
      review: reviewAdded(encounter, record.receipt.ids.filter(id => present.has(id)), record.receipt.added) };
  }
  if (record.encounterId !== board) return { attribution: undefined, review: [] as AddedPc[] };
  return { attribution: "unknown" as const,
    review: reviewAdded(encounter, encounter.entities.filter(member => (member.affiliation ?? member.role) === "party" && member.role === "pc")
      .map(member => member.instanceId), new Map()) };
}
