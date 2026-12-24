import type { PcCatalogMetadata, PcCatalogTableColumn } from "shared/DTO/pcCatalog/types.js";
import { PC_CATALOG_LIMITS } from "shared/DTO/pcCatalog/validation.js";
import type { UpstreamRecord } from "./copy.js";
import { asArray, asString, isRecord } from "./primitives.js";
import { render5eToolsText } from "./text-renderer.js";

// The class table's printed columns that no rule of the option holds: Rage Damage, Sneak Attack, Invocations. They are
// kept as the words the book prints, for the class's page. A column the rules hold is read from them, so an edited class
// never shows two answers.

/** A cell in the book's words. A level without the benefit prints a dash. */
function printedCell(cell: unknown): string | undefined {
  if (isRecord(cell)) {
    if (cell.type === "bonus" && typeof cell.value === "number") return cell.value === 0 ? "—" : `+${cell.value}`;
    if (cell.type === "bonusSpeed" && typeof cell.value === "number") return cell.value === 0 ? "—" : `+${cell.value} ft.`;
    if (cell.type !== "dice") return undefined;
    const dice = asArray(cell.toRoll).filter(isRecord).map(({ number, faces }) => typeof number === "number" && typeof faces === "number" ? `${number}d${faces}` : undefined);
    return dice.length && dice.every(Boolean) ? dice.join(" + ") : undefined;
  }
  if (typeof cell !== "number" && typeof cell !== "string") return undefined;
  const words = render5eToolsText(String(cell)).trim();
  return words === "0" || words === "" ? "—" : words;
}

/** Whether the option's rules already give this column's values. */
function heldByRules(label: string, cells: readonly unknown[], metadata: PcCatalogMetadata): boolean {
  const { spellcasting, resources, unarmoredMovementByLevel } = metadata;
  if (/^cantrips(?: known)?$/i.test(label)) return spellcasting?.cantripsByLevel !== undefined;
  if (/^(?:prepared spells|spells (?:known|prepared))$/i.test(label)) return spellcasting !== undefined && spellcasting.preparation !== "none";
  if (/^(?:spell slots|slot level)$/i.test(label)) return spellcasting?.progression === "pact";
  if (cells.every(cell => isRecord(cell) && cell.type === "bonusSpeed")) return unarmoredMovementByLevel !== undefined;
  return resources?.some(resource => resource.label.toLowerCase() === label.toLowerCase()) ?? false;
}

/** The columns to store for a class or subclass whose rules are read. A column of another shape is reported and left out. */
export function classTableColumns(
  raw: UpstreamRecord, kind: "class" | "subclass", metadata: PcCatalogMetadata, unsupported: (message: string) => void,
): PcCatalogTableColumn[] | undefined {
  const columns: PcCatalogTableColumn[] = [];
  for (const group of asArray(raw[kind === "class" ? "classTableGroups" : "subclassTableGroups"]).filter(isRecord)) {
    // Slots by spell level: `rowsSpellProgression`, or plain rows on the Spellcaster Sidekick.
    if (!Array.isArray(group.colLabels) || !Array.isArray(group.rows) || /spell slots/i.test(asString(group.title) ?? "")) continue;
    const rows: unknown[] = group.rows;
    for (const [at, printed] of (group.colLabels as unknown[]).entries()) {
      const label = render5eToolsText(asString(printed) ?? "").trim();
      const cells = rows.map(row => Array.isArray(row) ? row[at] as unknown : undefined);
      if (heldByRules(label, cells, metadata)) continue;
      const words = cells.map(printedCell);
      if (!label || words.length !== PC_CATALOG_LIMITS.level || !words.every(word => word !== undefined)) {
        unsupported(`Class table column "${label}" is not read.`);
        continue;
      }
      columns.push({ label, cells: words });
    }
  }
  return columns.length ? columns : undefined;
}
