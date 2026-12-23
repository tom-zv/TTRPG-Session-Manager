import { isDeepStrictEqual } from "node:util";
import type { PcCatalogChoice, PcCatalogValue } from "shared/DTO/pcCatalog/types.js";
import { pcTrainingKey } from "shared/domain/encounters/dnd5e/pcTraining.js";
import type { UpstreamRecord } from "./copy.js";
import { isRecord } from "./primitives.js";

type MasteryChoice = Extract<PcCatalogChoice, { mastery?: true }>;

/** Reference vocabulary only. The same kinds are available to every owner. */
export function masteryKinds(itemsBase: unknown, meleeOnly = false): PcCatalogValue[] {
  if (!isRecord(itemsBase) || !Array.isArray(itemsBase.baseitem)) return [];
  const kinds = new Map<string, PcCatalogValue>();
  for (const item of itemsBase.baseitem) {
    if (!isRecord(item) || item.source !== "XPHB" || typeof item.name !== "string" ||
        (item.weaponCategory !== "simple" && item.weaponCategory !== "martial") ||
        (item.rarity !== undefined && item.rarity !== "none") ||
        (meleeOnly && (typeof item.type !== "string" || item.type.split("|")[0] !== "M")) ||
        !Array.isArray(item.mastery) || !item.mastery.some(entry => typeof entry === "string" && entry.trim())) continue;
    const name = item.name.trim();
    if (!name) continue;
    const label = name === "Staff" || name === "Wooden Staff" ? "Quarterstaff" : name;
    const value = `weapon:${pcTrainingKey(label)}`;
    kinds.set(value, { label, value, weaponCategory: item.weaponCategory });
  }
  return [...kinds.values()].sort((a, b) => a.value.localeCompare(b.value));
}

/** Append to existing choices. Reject a bad progression as a whole, including its earlier levels. */
/**
 * Classes whose Weapon Mastery prints melee weapons only: Barbarian (XPHB p. 52), and the WoW Shaman, which copies it
 * (WoW p. 59). Fighter prints any weapon; Paladin, Ranger and Rogue any they are proficient with.
 */
const MELEE_MASTERY: ReadonlySet<string> = new Set(["class:barbarian|xphb", "class:shaman|wow"]);

export function masteryAwards(key: string, raw: UpstreamRecord, every: PcCatalogValue[], melee = every): {
  choices: MasteryChoice[];
  diagnostic?: string;
} {
  const feat = key === "feat:weapon master|xphb";
  const totals = raw.itemMasteriesProgression;
  if (!feat && (!key.startsWith("class:") || totals === undefined)) return { choices: [] };
  const values = MELEE_MASTERY.has(key) ? melee : every;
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

const schools = [
  ["Abjurer", "XPHB", "A", "abjuration"],
  ["Diviner", "XPHB", "D", "divination"],
  ["Evoker", "XPHB", "V", "evocation"],
  ["Illusionist", "XPHB", "I", "illusion"],
  ["Conjurer", "AU", "C", "conjuration"],
  ["Enchanter", "AU", "E", "enchantment"],
  ["Necromancer", "AU", "N", "necromancy"],
  ["Transmuter", "AU", "T", "transmutation"],
] as const;

interface SchoolAwards {
  choices: Extract<PcCatalogChoice, { kind: "spell" }>[];
  additionalSpells: UpstreamRecord[];
  superseded: { featureKey: string; choiceKey: string };
}

/** Look up resolved rows by catalog key. On any mismatch leave both owners to ordinary conversion. */
export function schoolAwards(
  key: string, resolved: (key: string) => UpstreamRecord | undefined,
): SchoolAwards | undefined {
  const copy = key === "subclass:evoker|mage|wow|wow";
  const originalKey = copy ? "subclass:evoker|wizard|xphb|xphb" : key;
  const match = schools.find(([name, source]) => originalKey === "subclass:" + `${name}|Wizard|XPHB|${source}`.toLowerCase());
  if (!match) return;
  const [name, source, code, school] = match;
  const raw = resolved(key);
  if (!raw || !Array.isArray(raw.additionalSpells) || raw.additionalSpells.length !== 1) return;
  const [group] = raw.additionalSpells;
  if (!isRecord(group) || !isRecord(group.known)) return;
  if (copy) {
    const original = resolved(originalKey);
    if (!isDeepStrictEqual(raw.additionalSpells, original?.additionalSpells) ||
        !isDeepStrictEqual(raw.subclassFeatures, original?.subclassFeatures)) return;
  }

  // The subclass points to a level-three feature, which in turn refers to Savant.
  const title = school[0].toUpperCase() + school.slice(1) + " Savant";
  const suffix = `|Wizard|XPHB|${name}|${source}|3`;
  const uid = (label: string) => label + suffix + (source === "AU" ? "|AU" : "");
  const featureKey = (label: string) => "subclassFeature:" + (label + suffix + "|" + source).toLowerCase();
  if (!Array.isArray(raw.subclassFeatures) || !raw.subclassFeatures.includes(uid(name))) return;
  const intro = resolved(featureKey(name));
  if (!Array.isArray(intro?.entries) || !intro.entries.some(entry =>
    isRecord(entry) && entry.type === "refSubclassFeature" && entry.subclassFeature === uid(title))) return;
  const savant = resolved(featureKey(title));
  const first = Array.isArray(savant?.entries) ? savant.entries[0] : undefined;
  const firstFilter = typeof first === "string" && /^choose two \{@filter [^|{}]+\|spells\|([^{}]+)}/i.exec(first)?.[1];
  if (savant?.additionalSpells !== undefined || firstFilter !== `level=0;1;2|class=Wizard|school=${code}`) return;

  const known = { ...group.known };
  const choices: SchoolAwards["choices"] = [];
  for (let level = 3; level <= 17; level += 2) {
    const entries = known[level];
    if (!Array.isArray(entries)) return;
    const levels = Array.from({ length: (level + 1) / 2 }, (_, i) => i + 1);
    const expression = `level=0;${levels.join(";")}|class=Wizard|school=${code}`;
    const count = level === 3 ? 2 : 1;
    const remaining = entries.filter(entry => !isRecord(entry) || entry.choose !== expression || Object.keys(entry).length !== 1);
    if (entries.length - remaining.length !== count) return;
    if (remaining.length) known[level] = remaining;
    else delete known[level];
    choices.push({
      kind: "spell", destination: "book", key: `savant-${level}`, label: title, level, count,
      filter: { classes: ["Wizard"], schools: [school], levels },
    });
  }
  const rest = { ...group };
  if (Object.keys(known).length) rest.known = known;
  else delete rest.known;
  return {
    choices, additionalSpells: Object.keys(rest).length ? [rest] : [],
    superseded: { featureKey: featureKey(title), choiceKey: "spell-rule-1-1" },
  };
}
