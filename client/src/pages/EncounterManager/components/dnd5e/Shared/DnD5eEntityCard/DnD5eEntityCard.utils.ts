import { importedAsWords, parseRichTextBlocks, stripInlineTags } from "shared/domain/dnd5e/richText.js";
import type {
  ConditionImmunity,
  DamageModifier,
  DnD5eEntityDetails,
  EntityAction,
  EntitySpellcasting,
  EntityTrait,
  SpellcastingLevel,
  SpellFrequency,
  SpellFrequencyGroup,
} from "shared/domain/encounters/dnd5e/entity.js";
import { scoreModifier } from "shared/domain/dnd5e/scoreModifier.js";
import {
  ABILITY_KEYS,
  ABILITY_LABELS,
  formatSignedNumber,
  formatSignedValue,
  titleCase,
} from "../dnd5eUtils.js";
import { capitalize } from "src/utils/text.js";
import type { AbilityKey } from "../dnd5eUtils.js";
export {
  ABILITY_FULL_NAMES,
  ABILITY_KEYS,
  ABILITY_LABELS,
  formatSignedNumber,
  formatSignedValue,
  titleCase,
} from "../dnd5eUtils.js";
export type { AbilityKey } from "../dnd5eUtils.js";

/** Where an entry lives in the entity, so an editor can change the source row it was built from. */
export type EntryOrigin = { list: "traits" | "actions" | "spellcasting"; index: number };

export type EntityCardEntry =
  | {
      kind: "trait";
      key: string;
      name: string;
      description: string;
      sortOrder: number;
      source: EntryOrigin;
    }
  | {
      kind: "action";
      key: string;
      name: string;
      description: string;
      sortOrder: number;
      source: EntryOrigin;
    }
  | {
      kind: "spellcasting";
      key: string;
      spellcasting: EntitySpellcasting;
      sortOrder: number;
      source: EntryOrigin;
    };

export type EntityCardSection = {
  key: string;
  title: string;
  entries: EntityCardEntry[];
};

export const SECTION_ORDER: readonly string[] = [
  "trait",
  "spellcasting",
  "action",
  "bonus action",
  "reaction",
  "legendary",
  "mythic",
  "lair",
  "regional",
  "villain",
];

const SECTION_TITLES: Record<string, string> = {
  trait: "Traits",
  spellcasting: "Spellcasting",
  action: "Actions",
  "bonus action": "Bonus Actions",
  reaction: "Reactions",
  legendary: "Legendary Actions",
  mythic: "Mythic Actions",
  lair: "Lair Actions",
  regional: "Regional Effects",
  villain: "Villain Actions",
};

export const formatCreatureSummary = (entity: DnD5eEntityDetails): string => {
  const typeName = entity.creatureType || entity.role;
  const typeTags =
    entity.typeTags && entity.typeTags.length > 0
      ? ` (${entity.typeTags.join(", ")})`
      : "";
  const typeLine = [
    entity.printedDetails?.size ?? capitalize(entity.size),
    typeName ? `${titleCase(typeName)}${typeTags}` : undefined,
  ]
    .filter(Boolean)
    .join(" ");

  return [typeLine, entity.alignment].filter(Boolean).join(", ");
};

// Each of these reads the printed line (shared/domain/encounters/dnd5e/printedDetails.ts) where the
// book says more than the number: "11 (16 with barkskin)", or a rule a number cannot hold.

export const formatAc = (entity: DnD5eEntityDetails): string => entity.printedDetails?.ac ?? String(entity.ac);

export const formatInitiative = (entity: DnD5eEntityDetails): string =>
  entity.printedDetails?.initiative ?? formatSignedNumber(scoreModifier(entity.abilityScores.dex));

export const formatCr = (entity: DnD5eEntityDetails): string => entity.printedDetails?.cr ?? (entity.cr || "—");

export const formatSpeedLine = (entity: DnD5eEntityDetails): string =>
  entity.printedDetails?.speed ?? formatSpeeds(entity.speeds);

/** The speed line in the books' order, walking first. A stored record keeps its speeds in no useful order. */
export const formatPrintedSpeedLine = ({ speeds, printedDetails }: DnD5eEntityDetails): string =>
  printedDetails?.speed ?? formatSpeeds(speeds?.walk === undefined ? speeds : { walk: speeds.walk, ...speeds });

export const formatHp = (entity: DnD5eEntityDetails): string =>
  entity.printedDetails?.hp ?? formatHpNumbers(entity);

const formatHpNumbers = (entity: DnD5eEntityDetails): string =>
  entity.hpFormula ? `${entity.hp} (${entity.hpFormula})` : String(entity.hp);

export const formatSpeeds = (speeds: DnD5eEntityDetails["speeds"] | undefined): string => {
  if (!speeds || Object.keys(speeds).length === 0) return "—";

  return Object.entries(speeds)
    .map(([type, value]) => {
      const prefix = type === "walk" ? "" : `${titleCase(type)} `;
      return `${prefix}${value} ft.`;
    })
    .join(", ");
};

const withNotes = (name: string, { conditionNote, sourceLabel }: Pick<DamageModifier, "conditionNote" | "sourceLabel">) => {
  const notes = [conditionNote, sourceLabel].filter(Boolean);
  return notes.length ? `${name} (${notes.join(", ")})` : name;
};
const formatDamageModifier = (modifier: DamageModifier) => withNotes(modifier.damageType, modifier);
const formatConditionImmunity = (immunity: ConditionImmunity) => withNotes(immunity.conditionName, immunity);

const formatRecordEntries = (record: Record<string, string> | undefined): string[] => {
  if (!record) return [];

  const abilityIndex = new Map(ABILITY_KEYS.map((ability, index) => [ability, index]));

  return Object.entries(record)
    .sort(([left], [right]) => {
      const leftAbilityIndex = abilityIndex.get(left as AbilityKey);
      const rightAbilityIndex = abilityIndex.get(right as AbilityKey);
      if (leftAbilityIndex !== undefined || rightAbilityIndex !== undefined) {
        return (leftAbilityIndex ?? Number.MAX_SAFE_INTEGER) - (rightAbilityIndex ?? Number.MAX_SAFE_INTEGER);
      }

      return left.localeCompare(right);
    })
    .map(([key, value]) => {
      const label = ABILITY_LABELS[key as AbilityKey] ?? titleCase(key);
      return `${label} ${formatSignedValue(value)}`;
    });
};

export type EntityInfoLine = { label: string; items: string[] };

/**
 * The stat block's label/value lines. The ability table shows the six standard saves. Gear is words,
 * unless the host links its {@item} references (`gearLinks`).
 */
export const buildEntityInfoLines = (entity: DnD5eEntityDetails, { gearLinks = false } = {}): EntityInfoLine[] => {
  const senses = [
    ...(entity.senses ?? []),
    ...(entity.passivePerception ? [`passive Perception ${entity.passivePerception}`] : []),
  ];

  const otherSaves = Object.fromEntries(Object.entries(entity.saves ?? {})
    .filter(([key]) => !Object.hasOwn(ABILITY_LABELS, key)));

  const { gear, proficiencyBonus } = entity.printedDetails ?? {};

  return [
    { label: "Other Saving Throws", items: formatRecordEntries(otherSaves) },
    { label: "Skills", items: formatRecordEntries(entity.skills) },
    { label: "Vulnerabilities", items: entity.vulnerabilities?.map(formatDamageModifier) ?? [] },
    { label: "Resistances", items: entity.resistances?.map(formatDamageModifier) ?? [] },
    { label: "Immunities", items: entity.immunities?.map(formatDamageModifier) ?? [] },
    { label: "Condition Immunities", items: entity.conditionImmunities?.map(formatConditionImmunity) ?? [] },
    { label: "Gear", items: gear ? [gearLinks ? gear : stripInlineTags(gear)] : [] },
    { label: "Senses", items: senses },
    { label: "Languages", items: entity.languages ?? [] },
    { label: "Proficiency Bonus", items: proficiencyBonus ? [proficiencyBonus] : [] },
  ].filter(line => line.items.length > 0);
};

export const formatSpellLevel = (level: number): string => {
  if (level === 0) return "Cantrips";
  return `${level}${getOrdinalSuffix(level)} level`;
};

export const formatSpellLevelLabel = (level: SpellcastingLevel): string => {
  const levels = level.lowerLevel != null && level.lowerLevel < level.level
    ? `${level.lowerLevel}${getOrdinalSuffix(level.lowerLevel)}–${level.level}${getOrdinalSuffix(level.level)} level`
    : formatSpellLevel(level.level);
  if (level.slots == null) return levels;
  return `${levels} (${level.slots} slot${level.slots === 1 ? "" : "s"})`;
};

const FREQUENCY_PERIODS: Partial<Record<SpellFrequency, string>> = {
  rest: "rest",
  restLong: "long rest",
  daily: "day",
  weekly: "week",
  monthly: "month",
  yearly: "year",
};

// "At will", "2/day each", "1/long rest", "Recharge 5–6", "3 charges each", "Ritual"
export const formatSpellFrequencyGroup = ({ frequency, count, each }: SpellFrequencyGroup): string => {
  const eachSuffix = each ? " each" : "";
  const period = FREQUENCY_PERIODS[frequency];
  if (period) return count != null ? `${count}/${period}${eachSuffix}` : `Per ${period}`;

  switch (frequency) {
    case "will":
      return "At will";
    case "constant":
      return "Constant";
    case "ritual":
      return "Ritual";
    case "recharge":
      return count == null || count >= 6 ? "Recharge 6" : `Recharge ${count}–6`;
    case "charges":
      return count != null ? `${count} charge${count === 1 ? "" : "s"}${eachSuffix}` : "Charges";
    case "legendary":
      return "Legendary action";
    default:
      return titleCase(frequency);
  }
};

/** What the entry sections are built from: an entity, or an editor's draft of its lists. */
export type EntitySectionSource = Pick<DnD5eEntityDetails, "traits" | "actions" | "spellcasting" | "legendaryHeader" | "legendaryActionCount">;

export const buildEntitySections = (entity: EntitySectionSource): EntityCardSection[] => {
  const groups = new Map<string, EntityCardEntry[]>();
  const firstSeen = new Map<string, number>();
  let seenIndex = 0;

  const addEntry = (sectionKey: string, entry: EntityCardEntry): void => {
    if (!groups.has(sectionKey)) {
      groups.set(sectionKey, []);
      firstSeen.set(sectionKey, seenIndex++);
    }

    groups.get(sectionKey)!.push(entry);
  };

  entity.traits?.forEach((trait, index) => {
    addEntry("trait", traitToEntry(trait, index));
  });

  entity.actions?.forEach((action, index) => {
    addEntry(normalizeEntrySection(action.actionType), actionToEntry(action, index));
  });

  entity.spellcasting?.forEach((spellcasting, index) => {
    addEntry(normalizeSpellcastingSection(spellcasting.displayAs), {
      kind: "spellcasting",
      key: `spellcasting-${index}-${spellcasting.name}`,
      spellcasting,
      sortOrder: Number.MAX_SAFE_INTEGER - 1000 + index,
      source: { list: "spellcasting", index },
    });
  });

  if (
    (entity.legendaryHeader?.length || entity.legendaryActionCount) &&
    !groups.has("legendary")
  ) {
    groups.set("legendary", []);
    firstSeen.set("legendary", seenIndex++);
  }

  return Array.from(groups.entries())
    .sort(([left], [right]) => {
      const leftOrder = getSectionSortOrder(left);
      const rightOrder = getSectionSortOrder(right);
      if (leftOrder !== rightOrder) return leftOrder - rightOrder;
      return (firstSeen.get(left) ?? 0) - (firstSeen.get(right) ?? 0);
    })
    .map(([sectionKey, entries]) => ({
      key: sectionKey,
      title: getSectionTitle(sectionKey),
      entries: [...entries].sort((left, right) => left.sortOrder - right.sortOrder),
    }));
};

/** One part of an entry's text: running text, or the source of a list or a table. */
export type EntryPart = { type: "text" | "block"; text: string };

/** An entry's paragraphs, lists and tables. Text without any of them is one part, line breaks included. */
export const entryParts = (description: string): EntryPart[] =>
  description.split(/\r?\n\s*\r?\n/).filter(part => part.trim()).map(text => ({
    type: parseRichTextBlocks(text)[0]?.type === "paragraph" ? "text" : "block", text,
  }));

const traitToEntry = (trait: EntityTrait, index: number): EntityCardEntry => ({
  kind: "trait",
  key: `trait-${index}-${trait.name}`,
  name: trait.name,
  description: trait.description,
  sortOrder: trait.sortOrder ?? index,
  source: { list: "traits", index },
});

const actionToEntry = (action: EntityAction, index: number): EntityCardEntry => ({
  kind: "action",
  key: `action-${index}-${action.actionType}-${action.name}`,
  name: action.name,
  description: action.description,
  sortOrder: action.sortOrder ?? index,
  source: { list: "actions", index },
});

const normalizeSpellcastingSection = (displayAs: string | undefined): string =>
  displayAs ? normalizeEntrySection(displayAs) : "spellcasting";

/** The section key an action type or display value belongs to: "Bonus Actions" and "bonus" are "bonus action". */
export const normalizeEntrySection = (value: string | undefined): string => {
  const normalized = value?.trim().toLowerCase();
  if (!normalized) return "action";

  switch (normalized) {
    case "trait":
    case "traits":
      return "trait";
    case "action":
    case "actions":
      return "action";
    case "bonus":
    case "bonus action":
    case "bonus actions":
      return "bonus action";
    case "reaction":
    case "reactions":
      return "reaction";
    case "legendary":
    case "legendary action":
    case "legendary actions":
      return "legendary";
    case "mythic":
    case "mythic action":
    case "mythic actions":
      return "mythic";
    case "lair":
    case "lair action":
    case "lair actions":
      return "lair";
    case "regional":
    case "regional effect":
    case "regional effects":
      return "regional";
    case "villain":
    case "villain action":
    case "villain actions":
      return "villain";
    case "spellcasting":
      return "spellcasting";
    default:
      return normalized;
  }
};

export const getSectionTitle = (sectionKey: string): string =>
  SECTION_TITLES[sectionKey] ?? titleCase(sectionKey);

const getSectionSortOrder = (sectionKey: string): number => {
  const order = SECTION_ORDER.indexOf(sectionKey);
  return order >= 0 ? order : Number.MAX_SAFE_INTEGER;
};

const getOrdinalSuffix = (num: number): string => {
  const ones = num % 10;
  const tens = num % 100;
  if (ones === 1 && tens !== 11) return "st";
  if (ones === 2 && tens !== 12) return "nd";
  if (ones === 3 && tens !== 13) return "rd";
  return "th";
};

/**
 * Below this much section text (traits, actions, spellcasting…), two columns would leave the card
 * mostly empty, so it keeps its single-column shape however wide the panel is. A Mage (about 650)
 * already runs past the side panel's height in one column; a creature with one or two attacks
 * stays well under.
 */
export const WIDE_CARD_MIN_SECTION_CHARS = 500;

/**
 * A text as the card's width is measured: an imported mention counts as the words it shows, not as its
 * longer tag. A creature or class feature named in a hand-written block counts as written.
 */
const measuredText = ({ origin }: Pick<DnD5eEntityDetails, "origin">, text: string): string =>
  importedAsWords(text, { records: origin === "imported" });

/**
 * Characters of text across the stat block's sections: entry names, descriptions and spell names.
 */
const entitySectionTextLength = (entity: DnD5eEntityDetails): number =>
  buildEntitySections(entity).reduce(
    (total, section) =>
      total +
      section.entries.reduce((sum, entry) => {
        if (entry.kind !== "spellcasting") return sum + entry.name.length + measuredText(entity, entry.description).length;
        const { name, descriptions = [], levels = [], frequencyGroups = [] } = entry.spellcasting;
        const spells = [...levels, ...frequencyGroups].flatMap(group => group.spells);
        return (
          sum +
          name.length +
          descriptions.reduce((length, text) => length + measuredText(entity, text).length, 0) +
          spells.reduce((length, spell) => length + spell.name.length + 2, 0)
        );
      }, 0),
    0
  );

/** Whether the sections hold enough text to fill the two-column wide card. */
export const fillsWideCard = (entity: DnD5eEntityDetails): boolean =>
  entitySectionTextLength(entity) >= WIDE_CARD_MIN_SECTION_CHARS;
