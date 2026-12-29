import type { PcCatalogOptionSummary, PcCatalogReference } from "shared/DTO/pcCatalog/types.js";

/** WoW pp16–17. Only the printed subclass under this exact class can be fixed at creation. */
export const demonHunterSubclass = (option: PcCatalogOptionSummary) =>
  option.kind === "subclass" && option.origin === "imported" && option.name === "Demon Hunter" && option.source === "WoW";

export const directDemonHunter = (option: PcCatalogOptionSummary, parentId: number | undefined) =>
  parentId !== undefined && option.parent?.id === parentId && demonHunterSubclass(option);

/**
 * The classes whose subclasses a class also offers: a World of Warcraft class prints that it uses another
 * class's rules and lists its subclasses. The link is a mention marked `grantsSubclass`.
 */
export const pcSubclassLenders = (references: readonly PcCatalogReference[] = []): number[] =>
  references.flatMap(reference => reference.relation === "mention" && reference.grantsSubclass ? [reference.option.id] : []);

/**
 * The class level a subclass arrives at: the first feature marked as granting it, else the class's
 * `subclassEntryLevel`. Reads a draft's links or a stored class's (whose links carry `option`).
 */
export function pcSubclassLevel(references: ReadonlyArray<{ relation: string; level?: number; grantsSubclass?: boolean }>, subclassEntryLevel?: number): number | undefined {
  const marked = references.flatMap(({ relation, level, grantsSubclass }) =>
    relation === "progression" && grantsSubclass && level !== undefined ? [level] : []);
  return marked.length > 0 ? Math.min(...marked) : subclassEntryLevel;
}

/** Whether a class takes the subclasses of the class `parentId`: its own, or one lent to it. */
export const pcTakesSubclass = (classId: number, lenders: readonly number[], parentId: number) =>
  parentId === classId || lenders.includes(parentId);
