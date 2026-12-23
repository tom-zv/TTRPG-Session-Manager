import type { DnD5eEntityDB } from "src/api/compendium/entities/dnd5e/types.js";
import type { FiveEToolsMonster } from "./types.js";
import { ALIGNMENT_NAMES, MONSTER_TEXT_OPTIONS, SIZE_NAMES } from "./constants.js";
import { asArray, asNumber, asString, fitField, isRecord, parseFirstNumber, titleCase, unique } from "./primitives.js";
import { render5eToolsText, renderEntry, type RenderOptions } from "./text-renderer.js";

export function normalizeImageUrl(monster: FiveEToolsMonster, warnings: string[]): string | undefined {
  const url = asString(monster.tokenUrl) ?? asString(monster.imageUrl) ?? asString(monster.image_url);
  return url ? fitField(url, 256, `${monster.name ?? "monster"} image_url`, warnings) : undefined;
}

export function normalizeCreatureType(value: unknown): string | undefined {
  if (typeof value === "string") return value.toLowerCase();
  if (!isRecord(value)) return undefined;
  // A summon's type is its caster's choice: "celestial, fiend or undead".
  const choices = isRecord(value.type) ? asArray(value.type.choose).flatMap(choice => asString(choice)?.toLowerCase() ?? []) : [];
  return choices.length > 0 ? joinChoices(choices) : asString(value.type)?.toLowerCase();
}

const joinChoices = (choices: string[]) =>
  choices.length < 2 ? choices.join("") : `${choices.slice(0, -1).join(", ")} or ${choices.at(-1)}`;

export function normalizeTypeTags(value: unknown): string[] | undefined {
  if (!isRecord(value)) return undefined;

  const tags: string[] = [];
  for (const tag of asArray(value.tags)) {
    if (typeof tag === "string") {
      tags.push(render5eToolsText(tag));
    } else if (isRecord(tag)) {
      const rendered = asString(tag.tag) ?? asString(tag.type) ?? asString(tag.name);
      // "Water" genasi. A hidden prefix is upstream's own sorting, not printed.
      const prefix = tag.prefixHidden === true ? undefined : asString(tag.prefix);
      if (rendered) tags.push(render5eToolsText(prefix ? `${prefix} ${rendered}` : rendered));
    }
  }

  const swarmSize = asString(value.swarmSize);
  if (swarmSize) tags.push(`swarm:${normalizeSize([swarmSize])}`);

  return tags.length > 0 ? unique(tags) : undefined;
}

export function normalizeCr(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (isRecord(value)) return asString(value.cr) ?? (asNumber(value.cr) !== undefined ? String(value.cr) : undefined);
  return undefined;
}

export function normalizeAc(value: unknown): number {
  for (const entry of asArray(value)) {
    const ac = extractAc(entry);
    if (ac !== undefined) return ac;
  }

  return extractAc(value) ?? 10;
}

// dnd5e.entities.hp_formula
const HP_FORMULA_LENGTH = 255;

/** Hit points printed as a plain number without dice ("40"), which upstream keeps as text. */
export function fixedHitPoints(value: unknown): number | undefined {
  const text = isRecord(value) ? asString(value.special) : undefined;
  return text !== undefined && /^\d+$/.test(text.trim()) ? Number(text) : undefined;
}

export function normalizeHp(value: unknown, warnings: string[] = []): { average: number; formula?: string } {
  if (typeof value === "number") return { average: value };

  if (isRecord(value)) {
    const fixed = fixedHitPoints(value);
    if (fixed !== undefined) return { average: fixed };
    const average = asNumber(value.average) ?? 1;
    // Summoned creatures give rules text instead ("5 + five times your Ranger level ...").
    const text = asString(value.formula) ?? asString(value.special);
    const formula = text ? fitField(render5eToolsText(text), HP_FORMULA_LENGTH, "hp formula", warnings) : undefined;
    return { average, formula };
  }

  return { average: 1 };
}

export function normalizeSpeeds(value: unknown): Record<string, number> {
  if (typeof value === "number") return { walk: value };
  if (typeof value === "string") return { walk: parseFirstNumber(value) ?? 30 };
  if (!isRecord(value)) return { walk: 30 };

  const speeds: Record<string, number> = {};
  for (const [speedType, speedValue] of Object.entries(value)) {
    if (speedType === "canHover" || speedType === "alternate") continue;

    if (typeof speedValue === "number") {
      speeds[speedType] = speedValue;
    } else if (typeof speedValue === "string") {
      const parsed = parseFirstNumber(speedValue);
      if (parsed !== undefined) speeds[speedType] = parsed;
    } else if (isRecord(speedValue)) {
      const parsed = asNumber(speedValue.number) ?? parseFirstNumber(asString(speedValue.condition));
      if (parsed !== undefined) speeds[speedType] = parsed;
    }
  }

  return Object.keys(speeds).length > 0 ? speeds : { walk: 30 };
}

export function normalizeSize(value: unknown): DnD5eEntityDB["size"] {
  const first = asArray(value)[0] ?? value;
  if (typeof first !== "string") return "medium";
  return SIZE_NAMES[first.toUpperCase()] ?? first.toLowerCase() as DnD5eEntityDB["size"];
}

// dnd5e.entities.alignment
const ALIGNMENT_LENGTH = 64;

/** The printed alignment line: "typically neutral evil", "chaotic good (chaotic evil when fully possessed)". */
export function printedAlignment(monster: FiveEToolsMonster, warnings: string[]): string {
  const prefix = asString(monster.alignmentPrefix)?.trim().toLowerCase();
  const alignment = normalizeAlignment(monster.alignment);
  return fitField(prefix ? `${prefix} ${alignment}` : alignment, ALIGNMENT_LENGTH, "alignment", warnings);
}

export function normalizeAlignment(value: unknown): string {
  if (!value) return "unaligned";

  if (Array.isArray(value) && value.every(item => typeof item === "string")) {
    const mapped = value.map(item => ALIGNMENT_NAMES[item] ?? item.toLowerCase());
    return mapped.join(" ");
  }

  if (Array.isArray(value)) {
    return value.map(item => normalizeAlignment(item)).join(" or ");
  }

  if (isRecord(value)) {
    const chance = asNumber(value.chance);
    const special = asString(value.special);
    const alignment = special ? render5eToolsText(special) : normalizeAlignment(value.alignment);
    const note = chance !== undefined ? `${chance}%` : render5eToolsText(asString(value.note) ?? "");
    return note ? `${alignment} (${note})` : alignment;
  }

  if (typeof value === "string") return ALIGNMENT_NAMES[value] ?? value.toLowerCase();

  return "unaligned";
}

export function normalizeStringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;

  const entries = Object.entries(value).flatMap(([key, recordValue]): Array<[string, string]> => {
    const text = asString(recordValue);
    if (text !== undefined) return [[key, render5eToolsText(text)]];
    // "Deception +5, Perception +4, plus one of the following: Arcana +7, History +7, ..."
    return asArray(recordValue).flatMap((choice): Array<[string, string]> => isRecord(choice) && isRecord(choice.oneOf)
      ? [["plus one of the following", Object.entries(choice.oneOf).map(([name, bonus]) => `${titleCase(name)} ${String(bonus)}`).join(", ")]]
      : []);
  });

  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

export function normalizeStringArray(value: unknown, options: RenderOptions = {}): string[] | undefined {
  const values = asArray(value)
    .map(item => {
      if (typeof item === "string") return render5eToolsText(item, options);
      if (typeof item === "number") return String(item);
      if (isRecord(item)) return renderEntry(item, options);
      return undefined;
    })
    .filter((item): item is string => Boolean(item));

  return values.length > 0 ? values : undefined;
}

// Uses outside the lair. The lair's own count is a line of the header.
export function normalizeLegendaryActionCount(monster: FiveEToolsMonster, legendaryActions: unknown[]): number {
  return asNumber(monster.legendaryActions)
    ?? (legendaryActions.length > 0 || monster.legendaryActionsLair !== undefined ? 3 : 0);
}

/**
 * The lines above the legendary actions. The card prints the count itself only without a header, so a
 * lair count brings the base count along: "Legendary Action Uses: 3 (4 in Lair)".
 */
export function normalizeLegendaryHeader(monster: FiveEToolsMonster, count: number): string[] | undefined {
  const header = normalizeStringArray(monster.legendaryHeader, MONSTER_TEXT_OPTIONS) ?? [];
  const inLair = asNumber(monster.legendaryActionsLair);
  if (inLair !== undefined) {
    const where = render5eToolsText(asString(monster.legendaryActionsLairCondition) ?? "in Lair");
    header.unshift(`Legendary Action Uses: ${count} (${inLair} ${where})`);
  }
  return header.length > 0 ? header : undefined;
}

function extractAc(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (isRecord(value)) return asNumber(value.ac);
  return undefined;
}
