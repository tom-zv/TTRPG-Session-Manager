import type { PcCatalogChoice, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import type { UpstreamRecord } from "./copy.js";
import { isRecord } from "./primitives.js";

type MasteryChoice = Extract<PcCatalogChoice, { mastery?: true }>;

/** Reference vocabulary only. The same kinds are available to every owner. */
export function masteryKinds(itemsBase: unknown): PcCatalogValue[] {
  if (!isRecord(itemsBase) || !Array.isArray(itemsBase.baseitem)) return [];
  const kinds = new Map<string, PcCatalogValue>();
  for (const item of itemsBase.baseitem) {
    if (!isRecord(item) || item.source !== "XPHB" || typeof item.name !== "string" ||
        (item.weaponCategory !== "simple" && item.weaponCategory !== "martial") ||
        (item.rarity !== undefined && item.rarity !== "none") ||
        !Array.isArray(item.mastery) || !item.mastery.some(entry => typeof entry === "string" && entry.trim())) continue;
    const name = item.name.trim();
    if (!name) continue;
    const label = name === "Staff" || name === "Wooden Staff" ? "Quarterstaff" : name;
    const value = `weapon:${pcTrainingKey(label)}`;
    kinds.set(value, { label, value });
  }
  return [...kinds.values()].sort((a, b) => a.value.localeCompare(b.value));
}

/** Append to existing choices. Reject a bad progression as a whole, including its earlier levels. */
export function masteryAwards(key: string, raw: UpstreamRecord, values: PcCatalogValue[]): {
  choices: MasteryChoice[];
  diagnostic?: string;
} {
  const feat = key === "feat:weapon master|xphb";
  const totals = raw.itemMasteriesProgression;
  if (!feat && (!key.startsWith("class:") || totals === undefined)) return { choices: [] };
  const missing = { choices: [], diagnostic: "Missing or insufficient weapon mastery vocabulary." };
  if (!values.length || values.length > 100) return missing;
  const base = { kind: "proficiency", mastery: true, label: "Weapon Mastery", values } as const;
  if (feat) return { choices: [{ ...base, key: "weapon-mastery", count: 1 }] };

  const invalid = { choices: [], diagnostic: "Unsupported weapon mastery progression." };
  if (!isRecord(totals) || !Object.keys(totals).length) return invalid;
  const choices: MasteryChoice[] = [];
  let previous = 0;
  // Integer property names enumerate in level order.
  for (const [gate, total] of Object.entries(totals)) {
    if (!/^([1-9]|1[0-9]|20)$/.test(gate) || typeof total !== "number" ||
        !Number.isInteger(total) || total < 1 || total < previous) return invalid;
    if (total > values.length) return missing;
    if (total > previous) {
      choices.push({ ...base, key: `weapon-mastery-${gate}`, level: Number(gate), count: total - previous });
    }
    previous = total;
  }
  return { choices };
}
