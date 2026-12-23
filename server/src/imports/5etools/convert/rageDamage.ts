import type { UpstreamRecord } from "./copy.js";
import { isRecord } from "./primitives.js";

// Rage's text sends the reader to a class table the catalog does not store, so the feature repeats the column its damage
// bonus is in. The bonus holds only while raging, so it stays text. The WoW Shaman copies the XPHB Barbarian and refers to
// its Rage, hence "of this class".
const COLUMN = "Rage Damage";
const OWNERS: Readonly<Record<string, string>> = {
  "classFeature:rage|barbarian|xphb|1|xphb": "class:barbarian|xphb",
  "classFeature:rage|barbarian|phb|1|phb": "class:barbarian|phb",
};

/**
 * The level at which each printed bonus starts, from one `{ type: "bonus", value }` cell per class level. None without the
 * column, `undefined` when a cell has another shape.
 */
function bonusSteps(owner: UpstreamRecord | undefined): [level: number, bonus: number][] | undefined {
  const groups: unknown[] = Array.isArray(owner?.classTableGroups) ? owner.classTableGroups : [];
  const group = groups.filter(isRecord).find(entry => Array.isArray(entry.colLabels) && entry.colLabels.includes(COLUMN));
  if (!group || !Array.isArray(group.rows)) return [];
  const index = (group.colLabels as unknown[]).indexOf(COLUMN);
  const steps: [number, number][] = [];
  for (const [row, cells] of group.rows.entries()) {
    const cell: unknown = Array.isArray(cells) ? cells[index] : undefined;
    if (!isRecord(cell) || cell.type !== "bonus" || typeof cell.value !== "number") return undefined;
    if (cell.value !== steps.at(-1)?.[1]) steps.push([row + 1, cell.value]);
  }
  return steps;
}

/** The entry with the Rage Damage column, for the two Rage features. */
export function rageDamageEntries(key: string, classOf: (key: string) => UpstreamRecord | undefined, unsupported: (message: string) => void): unknown[] {
  const owner = OWNERS[key];
  if (!owner) return [];
  const steps = bonusSteps(classOf(owner));
  if (!steps) unsupported(`Unsupported "${COLUMN}" column stays out of the text.`);
  if (!steps?.length) return [];
  const list = steps.map(([level, bonus]) => `+${bonus} from level ${level}`);
  return [{ type: "entries", name: "Rage Damage by level", entries: [`${list.slice(0, -1).join(", ")}${list.length > 1 ? " and " : ""}${list.at(-1)} of this class.`] }];
}
