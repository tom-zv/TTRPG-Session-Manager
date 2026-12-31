import type { PcCatalogFeatureValue, PcCatalogValueTerm } from "shared/DTO/pcCatalog/types.js";
import type { PcOrigin } from "shared/DTO/pcSheets/types.js";
import { PC_EFFECT_MARK } from "shared/DTO/pcSheets/types.js";
import { PC_HIT_DICE } from "./pcClassRules.js";
import { ABILITY_KEYS } from "./playerCharacter.js";

/**
 * A feature's values (`featureValues`), one `effect.value=<json>` mark each, server-owned as its dice are
 * (`pcFeatureDice.ts`): written on link and Update, gone with their origin. `pcFeatureValues.ts` reads them.
 */
export const PC_FEATURE_VALUE_MARK = `${PC_EFFECT_MARK}value=`;

export const PC_FEATURE_VALUES_MAX = 8;
/** An `applied` entry's own limit (`PC_LIMITS.label`), which the mark of one value must fit. */
const MARK_MAX = 512;
const LABEL_MAX = 60;
const MAX_LEVEL = 20;

type Check = (value: unknown) => boolean;
const integer = (min: number, max: number): Check => value => Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
const oneOf = (...values: readonly unknown[]): Check => value => values.includes(value);
const optional = (check: Check): Check => value => value === undefined || check(value);
const name: Check = value => typeof value === "string" && value.length <= LABEL_MAX && value.trim().length > 0;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const shaped = (value: unknown, fields: Record<string, Check>): boolean => isRecord(value)
  && Object.keys(value).every(key => Object.hasOwn(fields, key))
  && Object.entries(fields).every(([key, check]) => check(value[key]));

const byLevel = (fields: Record<string, Check>): Check => value => Array.isArray(value) && value.length >= 1 && value.length <= MAX_LEVEL
  && value.every(step => shaped(step, { level: integer(1, MAX_LEVEL), ...fields }))
  && value.every((step: { level: number }, index) => index === 0 || step.level > (value[index - 1] as { level: number }).level);

const abilities: Check = value => Array.isArray(value) && value.length >= 1 && value.length <= ABILITY_KEYS.length
  && value.every(oneOf(...ABILITY_KEYS)) && new Set(value).size === value.length;
const terms: readonly PcCatalogValueTerm[] = [...ABILITY_KEYS, "proficiency", "classLevel", "characterLevel"];
const by = oneOf("classLevel", "characterLevel");
const label = optional(name);

const SHAPES: Record<PcCatalogFeatureValue["kind"], Record<string, Check>> = {
  dice: {
    label, by, steps: byLevel({ count: integer(1, 20), faces: optional(oneOf(...PC_HIT_DICE)) }), facesFrom: optional(oneOf("martialArts")),
    count: optional(oneOf(...ABILITY_KEYS, "proficiency")), plus: optional(oneOf(...terms)), upgrade: optional(oneOf(true)),
  },
  number: { label, by, steps: byLevel({ value: integer(0, 999) }) },
  dc: { label, spell: optional(oneOf(true)), abilities, answeredBy: optional(name), from: optional(integer(1, MAX_LEVEL)) },
  attack: { label, abilities, answeredBy: optional(name), from: optional(integer(1, MAX_LEVEL)) },
};

export const pcFeatureValueMark = (value: PcCatalogFeatureValue): string => PC_FEATURE_VALUE_MARK + JSON.stringify(value);

/** The die is in every step or comes from a column, never both. An upgrade finds the value it changes by its label. */
const isDieSourced = ({ steps, facesFrom, by: level, upgrade, label: named }: Record<string, unknown>): boolean =>
  (steps as Array<{ faces?: number }>).every(step => (step.faces === undefined) === (facesFrom !== undefined))
  && (facesFrom === undefined || (level === "classLevel" && upgrade === undefined))
  && (upgrade === undefined || named !== undefined);

export function isPcFeatureValue(value: unknown): value is PcCatalogFeatureValue {
  if (!isRecord(value) || typeof value.kind !== "string" || !Object.hasOwn(SHAPES, value.kind)) return false;
  const { kind, ...rest } = value;
  return shaped(rest, SHAPES[kind as PcCatalogFeatureValue["kind"]]) && (kind !== "dice" || isDieSourced(rest))
    && pcFeatureValueMark(value as PcCatalogFeatureValue).length <= MARK_MAX;
}

/** The values an origin's marks hold. A malformed or out-of-bounds mark reads as none. */
export function pcMarkedValues(origin: Pick<PcOrigin, "applied">): PcCatalogFeatureValue[] {
  return (origin.applied ?? []).flatMap(mark => {
    if (!mark.startsWith(PC_FEATURE_VALUE_MARK) || mark.length > MARK_MAX) return [];
    let value: unknown;
    try {
      value = JSON.parse(mark.slice(PC_FEATURE_VALUE_MARK.length));
    } catch {
      return [];
    }
    return isPcFeatureValue(value) ? [value] : [];
  });
}

/** Whether a value reads the level of one class, so its owner needs the link to that class. */
export const pcValueFollowsClass = (value: PcCatalogFeatureValue): boolean =>
  (value.kind === "dice" && (value.by === "classLevel" || value.plus === "classLevel")) || (value.kind === "number" && value.by === "classLevel");
