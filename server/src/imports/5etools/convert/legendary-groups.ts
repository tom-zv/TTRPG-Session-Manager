import { TEMPLATE_COPY_PROFILE, resolveCopies, type UpstreamRecord } from "./copy.js";
import { asString, isRecord } from "./primitives.js";
import type { FiveEToolsMonster } from "./types.js";

// Lair actions, regional effects and mythic encounter advice stand in bestiary/legendarygroups.json,
// one group per kind of creature. A creature names its group by name and source.

/** The parts of a group a book prints, in reading order. The converter reads them off the creature. */
const GROUP_TEXT = ["lairActions", "regionalEffects", "mythicEncounter"] as const;

export type GroupStatus = "none" | "added" | "empty" | "missing";

export interface LegendaryGroups {
  /** The creature with its group's text, and what became of the group it names. */
  attach(monster: FiveEToolsMonster): { monster: FiveEToolsMonster; status: GroupStatus; message?: string };
}

const keyOf = (record: UpstreamRecord) => `${String(record.name)}|${String(record.source)}`;

/**
 * `json` is bestiary/legendarygroups.json, or undefined when the run was given none. A group's
 * `_versions` belong to generated creatures the import leaves out, so they are no groups here.
 */
export function readLegendaryGroups(json: unknown): LegendaryGroups {
  if (json !== undefined && !(isRecord(json) && Array.isArray(json.legendaryGroup) && json.legendaryGroup.every(isRecord))) {
    throw new Error("The legendary group file has no \"legendaryGroup\" list.");
  }
  const list = json === undefined ? [] : json.legendaryGroup as UpstreamRecord[];
  // Read as empty, a malformed group would replace a creature's stored text with nothing.
  for (const group of list) {
    if (!asString(group.name) || !asString(group.source)) throw new Error("A legendary group has no name or source.");
    const part = GROUP_TEXT.find(field => group[field] !== undefined && !Array.isArray(group[field]));
    if (part) throw new Error(`Legendary group "${keyOf(group)}" has no list in "${part}".`);
  }
  // Groups copy each other and keep the same fields out of a copy as templates do.
  const { records, failures } = resolveCopies(list, keyOf, TEMPLATE_COPY_PROFILE);
  const groups = new Map<string, UpstreamRecord>();
  for (const record of records) if (record && !groups.has(keyOf(record))) groups.set(keyOf(record), record);
  const failed = new Map(failures.map(failure => [keyOf(list[failure.index]), failure.error]));

  return {
    attach(monster) {
      const named = monster.legendaryGroup;
      if (!isRecord(named) || !asString(named.name)) return { monster, status: "none" };
      const key = keyOf(named);
      const group = groups.get(key);
      if (!group) {
        const message = json === undefined ? `Legendary group "${key}" was not supplied, so its lair and regional text is missing.`
          : failed.get(key) ?? `Legendary group "${key}" is not in the legendary group file.`;
        return { monster, status: "missing", message };
      }
      const printed = GROUP_TEXT.filter(part => Array.isArray(group[part]) && group[part].length > 0);
      if (printed.length === 0) return { monster, status: "empty", message: `Legendary group "${key}" has no printed text.` };
      const text = Object.fromEntries(printed.map(part => [part, structuredClone(group[part])]));
      // Text the creature brings itself wins, so nothing is printed twice.
      return { monster: { ...text, ...monster }, status: "added" };
    },
  };
}
