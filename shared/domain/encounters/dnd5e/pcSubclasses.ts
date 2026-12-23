import type { PcCatalogReference } from "shared/DTO/pcCatalog/types.js";

/**
 * The classes whose subclasses a class also offers: a World of Warcraft class prints that it uses another
 * class's rules and lists its subclasses. The link is a mention marked `grantsSubclass`.
 */
export const pcSubclassLenders = (references: readonly PcCatalogReference[] = []): number[] =>
  references.flatMap(reference => reference.relation === "mention" && reference.grantsSubclass ? [reference.option.id] : []);

/** Whether a class takes the subclasses of the class `parentId`: its own, or one lent to it. */
export const pcTakesSubclass = (classId: number, lenders: readonly number[], parentId: number) =>
  parentId === classId || lenders.includes(parentId);
